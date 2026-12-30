import type { GiftItem, GuestbookEntry } from '../data/weddingData';
import type { RsvpRecord } from './weddingStore';
import {
  EVENTLEDGER_DEFAULT_BASE_URL,
  parseEventLedgerContextFromSearch,
  sanitizeIdentifier,
  sanitizeText,
  type EventLedgerContext,
} from './eventLedgerShared';

const INVITATIONS_API_BASE = '/api/v1/invitations';
const RSVP_MANAGE_TOKEN_KEY = 'el_wi_rsvp_manage_token';
const GIFT_TOKENS_KEY = 'el_wi_gift_tokens';

export interface EventLedgerPublicConfig {
  provider: string;
  baseUrl: string;
  liveConfigured: boolean;
  webhookConfigured: boolean;
  tenantConfigured: boolean;
  eventIdConfigured: boolean;
  defaultTenant: string | null;
  defaultEventId: string | null;
}

export interface SyncResult {
  synced: boolean;
  ok: boolean;
  conflict: boolean;
  status: number;
  mode: string;
  manageToken?: string;
}

type ContextListener = (ctx: EventLedgerContext) => void;

let context: EventLedgerContext = {
  tenant: '',
  eventId: '',
  inviteToken: '',
  guestName: '',
  guestEmail: '',
};

let verifiedParentOrigin: string | null = null;
let explicitHostMode = false;
let explicitHostToken: string | null = null;
const listeners = new Set<ContextListener>();

export function getEventLedgerContext(): EventLedgerContext {
  return { ...context };
}

export function isHostStaffMode(): boolean {
  return explicitHostMode;
}

export function onEventLedgerContextChange(cb: ContextListener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function notifyContextListeners() {
  const snapshot = getEventLedgerContext();
  listeners.forEach((cb) => cb(snapshot));
}

// AUD-FE-001: Trust strictly the exact same origin (never wildcard *.events-ye.services).
function isTrustedOrigin(origin: string): boolean {
  if (!origin || origin === 'null') return false;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return origin === window.location.origin;
  }
  return origin === EVENTLEDGER_DEFAULT_BASE_URL;
}

function readGiftTokens(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(GIFT_TOKENS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function getGiftManageToken(giftId: string): string | null {
  const tokens = readGiftTokens();
  return tokens[giftId] || null;
}

function saveGiftManageToken(giftId: string, token: string): void {
  if (typeof window === 'undefined' || !giftId || !token) return;
  try {
    const tokens = readGiftTokens();
    tokens[giftId] = token;
    window.localStorage.setItem(GIFT_TOKENS_KEY, JSON.stringify(tokens));
  } catch {
    // ignore storage errors
  }
}

function clearGiftManageToken(giftId: string): void {
  if (typeof window === 'undefined' || !giftId) return;
  try {
    const tokens = readGiftTokens();
    delete tokens[giftId];
    window.localStorage.setItem(GIFT_TOKENS_KEY, JSON.stringify(tokens));
  } catch {
    // ignore storage errors
  }
}

export function getRsvpManageToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(RSVP_MANAGE_TOKEN_KEY);
  } catch {
    return null;
  }
}

function saveRsvpManageToken(token: string): void {
  if (typeof window === 'undefined' || !token) return;
  try {
    window.localStorage.setItem(RSVP_MANAGE_TOKEN_KEY, token);
  } catch {
    // ignore storage errors
  }
}

function buildHeaders(includeJsonContentType = false): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (includeJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }
  if (context.tenant) {
    headers['X-Tenant-Slug'] = context.tenant;
  }
  // AUD-FE-001: Never auto-read PLATFORM/STAFF ERP JWTs from localStorage.
  // Only attach a token if explicitly handed to this frame via verified same-origin parent init.
  if (explicitHostToken) {
    headers['Authorization'] = `Bearer ${explicitHostToken}`;
  }
  return headers;
}

function postToParent(type: string, detail?: Record<string, unknown>): void {
  if (typeof window === 'undefined' || window.parent === window) return;
  const targetOrigin = verifiedParentOrigin || window.location.origin;
  if (!isTrustedOrigin(targetOrigin)) return;
  try {
    // AUD-FE-001: Do not echo inviteToken back via postMessage.
    window.parent.postMessage(
      {
        source: 'wedding-invitation',
        type,
        tenant: context.tenant,
        eventId: context.eventId,
        ...(detail ? { detail } : {}),
      },
      targetOrigin
    );
  } catch {
    // Ignore frame post errors when embedded outside EventLedger
  }
}

function buildContextQuery(): string {
  const params = new URLSearchParams();
  if (context.tenant) params.set('tenant', context.tenant);
  if (context.eventId) params.set('eventId', context.eventId);
  const str = params.toString();
  return str ? `?${str}` : '';
}

export async function initEventLedgerBridge(): Promise<EventLedgerPublicConfig | null> {
  if (typeof window === 'undefined') return null;

  context = parseEventLedgerContextFromSearch(window.location.search);

  // AUD-FE-001: Require both exact window.location.origin AND event.source === window.parent.
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window.parent) return;
    if (!isTrustedOrigin(event.origin)) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;
    const msg = data as Record<string, unknown>;
    if (msg.type !== 'eventledger:init') return;

    verifiedParentOrigin = event.origin;
    if (msg.hostMode === true) {
      explicitHostMode = true;
    }
    if (typeof msg.hostAccessToken === 'string' && msg.hostAccessToken.trim()) {
      explicitHostToken = msg.hostAccessToken.trim();
      explicitHostMode = true;
    }
    context = {
      tenant: sanitizeIdentifier(msg.tenant) || context.tenant,
      eventId: sanitizeIdentifier(msg.eventId) || context.eventId,
      inviteToken: sanitizeIdentifier(msg.inviteToken) || context.inviteToken,
      guestName: sanitizeText(msg.guestName, 120) || context.guestName,
      guestEmail: sanitizeText(msg.guestEmail, 160) || context.guestEmail,
    };
    notifyContextListeners();
  });

  let publicConfig: EventLedgerPublicConfig | null = null;
  try {
    const res = await fetch(`${INVITATIONS_API_BASE}/config${buildContextQuery()}`, {
      headers: buildHeaders(false),
    });
    if (res.ok) {
      publicConfig = (await res.json()) as EventLedgerPublicConfig;
      if (!context.tenant && publicConfig.defaultTenant) {
        context.tenant = sanitizeIdentifier(publicConfig.defaultTenant);
      }
      if (!context.eventId && publicConfig.defaultEventId) {
        context.eventId = sanitizeIdentifier(publicConfig.defaultEventId);
      }
    }
  } catch {
    // Standalone/offline mode
  }

  postToParent('eventledger:ready', {
    liveConfigured: Boolean(publicConfig?.liveConfigured),
  });

  return publicConfig;
}

export async function syncRsvpToEventLedger(record: RsvpRecord): Promise<SyncResult> {
  postToParent('eventledger:rsvp', {
    choice: record.choice,
    guests: record.guests,
  });

  try {
    const manageToken = getRsvpManageToken();
    const res = await fetch(`${INVITATIONS_API_BASE}/rsvp`, {
      method: 'POST',
      headers: buildHeaders(true),
      body: JSON.stringify({
        tenant: context.tenant,
        eventId: context.eventId,
        inviteToken: context.inviteToken,
        ...(manageToken ? { manageToken } : {}),
        record,
      }),
    });
    if (res.status === 409) {
      return { synced: false, ok: false, conflict: true, status: 409, mode: 'conflict' };
    }
    if (!res.ok) {
      return { synced: false, ok: false, conflict: false, status: res.status, mode: 'local' };
    }
    const data = (await res.json()) as { synced?: boolean; mode?: string; manageToken?: string };
    if (data.manageToken) {
      saveRsvpManageToken(data.manageToken);
    }
    return {
      synced: Boolean(data.synced),
      ok: true,
      conflict: false,
      status: res.status,
      mode: data.mode || 'local',
      manageToken: data.manageToken,
    };
  } catch {
    return { synced: false, ok: false, conflict: false, status: 0, mode: 'local' };
  }
}

export async function fetchEventLedgerRegistry(): Promise<GiftItem[] | null> {
  try {
    const res = await fetch(`${INVITATIONS_API_BASE}/registry${buildContextQuery()}`, {
      headers: buildHeaders(false),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { synced?: boolean; items?: GiftItem[] | null };
    return data.synced && Array.isArray(data.items) ? data.items : null;
  } catch {
    return null;
  }
}

export async function syncRegistryReserve(
  giftId: string,
  guestName: string,
  guestNote: string,
  meta?: { title?: string; category?: string; priceLabel?: string; imageUrl?: string }
): Promise<SyncResult> {
  postToParent('eventledger:registry', { action: 'reserve', giftId });
  try {
    const res = await fetch(`${INVITATIONS_API_BASE}/registry/reserve`, {
      method: 'POST',
      headers: buildHeaders(true),
      body: JSON.stringify({
        tenant: context.tenant,
        eventId: context.eventId,
        inviteToken: context.inviteToken,
        giftId,
        guestName,
        guestNote,
        ...(meta || {}),
      }),
    });
    if (res.status === 409) {
      return { synced: false, ok: false, conflict: true, status: 409, mode: 'conflict' };
    }
    if (!res.ok) {
      return { synced: false, ok: false, conflict: false, status: res.status, mode: 'local' };
    }
    const data = (await res.json()) as { synced?: boolean; manageToken?: string };
    if (data.manageToken) {
      saveGiftManageToken(giftId, data.manageToken);
    }
    return {
      synced: Boolean(data.synced),
      ok: true,
      conflict: false,
      status: res.status,
      mode: data.synced ? 'live' : 'local',
      manageToken: data.manageToken,
    };
  } catch {
    return { synced: false, ok: false, conflict: false, status: 0, mode: 'local' };
  }
}

export async function syncRegistryRelease(giftId: string): Promise<SyncResult> {
  postToParent('eventledger:registry', { action: 'release', giftId });
  try {
    const manageToken = getGiftManageToken(giftId);
    const res = await fetch(`${INVITATIONS_API_BASE}/registry/release`, {
      method: 'POST',
      headers: buildHeaders(true),
      body: JSON.stringify({
        tenant: context.tenant,
        eventId: context.eventId,
        inviteToken: context.inviteToken,
        ...(manageToken ? { manageToken } : {}),
        giftId,
      }),
    });
    if (res.ok) {
      clearGiftManageToken(giftId);
      return { synced: true, ok: true, conflict: false, status: res.status, mode: 'live' };
    }
    return {
      synced: false,
      ok: false,
      conflict: res.status === 409,
      status: res.status,
      mode: res.status === 401 || res.status === 403 ? 'unauthorized' : 'local',
    };
  } catch {
    return { synced: false, ok: false, conflict: false, status: 0, mode: 'local' };
  }
}

export async function fetchEventLedgerGuestbook(): Promise<GuestbookEntry[] | null> {
  try {
    const res = await fetch(`${INVITATIONS_API_BASE}/guestbook${buildContextQuery()}`, {
      headers: buildHeaders(false),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { synced?: boolean; entries?: GuestbookEntry[] | null };
    return data.synced && Array.isArray(data.entries) ? data.entries : null;
  } catch {
    return null;
  }
}

export async function syncGuestbookCreate(entry: GuestbookEntry): Promise<SyncResult> {
  postToParent('eventledger:guestbook', { action: 'create', id: entry.id });
  try {
    const res = await fetch(`${INVITATIONS_API_BASE}/guestbook`, {
      method: 'POST',
      headers: buildHeaders(true),
      body: JSON.stringify({
        tenant: context.tenant,
        eventId: context.eventId,
        inviteToken: context.inviteToken,
        entry,
      }),
    });
    return {
      synced: res.ok,
      ok: res.ok,
      conflict: res.status === 409,
      status: res.status,
      mode: res.ok ? 'live' : 'local',
    };
  } catch {
    return { synced: false, ok: false, conflict: false, status: 0, mode: 'local' };
  }
}

export async function syncGuestbookDelete(entryId: string): Promise<SyncResult> {
  postToParent('eventledger:guestbook', { action: 'delete', id: entryId });
  try {
    const res = await fetch(
      `${INVITATIONS_API_BASE}/guestbook/${encodeURIComponent(entryId)}${buildContextQuery()}`,
      {
        method: 'DELETE',
        headers: buildHeaders(false),
      }
    );
    return {
      synced: res.ok,
      ok: res.ok,
      conflict: res.status === 409,
      status: res.status,
      mode: res.ok ? 'live' : 'local',
    };
  } catch {
    return { synced: false, ok: false, conflict: false, status: 0, mode: 'local' };
  }
}

export async function fetchEventLedgerRsvps(): Promise<RsvpRecord[] | null> {
  try {
    const res = await fetch(`${INVITATIONS_API_BASE}/rsvp${buildContextQuery()}`, {
      headers: buildHeaders(false),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { synced?: boolean; rsvps?: RsvpRecord[] | null };
    return data.synced && Array.isArray(data.rsvps) ? data.rsvps : null;
  } catch {
    return null;
  }
}

export async function syncGuestCheckIn(passCode: string, checkedIn: boolean): Promise<void> {
  postToParent('eventledger:checkin', { passCode, checkedIn });
  try {
    await fetch(`${INVITATIONS_API_BASE}/rsvp/checkin`, {
      method: 'POST',
      headers: buildHeaders(true),
      body: JSON.stringify({
        tenant: context.tenant,
        eventId: context.eventId,
        inviteToken: context.inviteToken,
        passCode,
        checkedIn,
      }),
    });
  } catch {
    // Local check-in remains saved
  }
}

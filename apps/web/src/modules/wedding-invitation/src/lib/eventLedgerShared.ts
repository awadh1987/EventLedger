export const EVENTLEDGER_DEFAULT_BASE_URL = 'https://events-ye.services';
export const EVENTLEDGER_SCHEMA_VERSION = 'eventledger.invitation.v1';

export interface EventLedgerContext {
  tenant: string;
  eventId: string;
  inviteToken: string;
  guestName: string;
  guestEmail: string;
}

export interface EventLedgerEnvelope<T> {
  schemaVersion: string;
  source: 'wedding-invitation';
  eventType:
    | 'rsvp.submitted'
    | 'guest.checkin'
    | 'registry.reserved'
    | 'registry.released'
    | 'guestbook.created'
    | 'guestbook.deleted';
  tenant: string;
  eventId: string;
  inviteToken: string;
  submittedAt: string;
  data: T;
}

const SAFE_ID_RE = /^[a-zA-Z0-9._-]{1,80}$/;

export function sanitizeIdentifier(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || !SAFE_ID_RE.test(trimmed)) return '';
  return trimmed;
}

export function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

/**
 * Strictly validates that an outbound EventLedger URL targets
 * https://events-ye.services or a direct HTTPS subdomain (*.events-ye.services),
 * blocking non-HTTPS schemes, embedded credentials, loopback, and private/metadata IPs.
 */
export function isAllowedEventLedgerUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;

    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.startsWith('169.254.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }

    if (host === 'events-ye.services') return true;
    if (host.endsWith('.events-ye.services')) {
      const prefix = host.slice(0, -'.events-ye.services'.length);
      return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(
        prefix
      );
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Verifies postMessage origins from EventLedger embeds.
 */
export function isAllowedEventLedgerOrigin(origin: string): boolean {
  if (!origin || origin === 'null') return false;
  return isAllowedEventLedgerUrl(origin);
}

/**
 * Validates and resolves an EventLedger API endpoint path against an allowlisted base URL.
 */
export function buildEventLedgerEndpoint(
  baseUrl: string,
  pathTemplate: string,
  params?: { tenant?: string; eventId?: string; inviteToken?: string }
): string | null {
  if (!isAllowedEventLedgerUrl(baseUrl)) return null;
  const cleanPath = pathTemplate.trim();
  if (!cleanPath.startsWith('/') || cleanPath.startsWith('//') || cleanPath.includes('..')) {
    return null;
  }

  try {
    const base = new URL(baseUrl.trim());
    const target = new URL(cleanPath, base.origin);
    if (!isAllowedEventLedgerUrl(target.toString())) return null;

    if (params?.tenant) {
      const safeTenant = sanitizeIdentifier(params.tenant);
      if (safeTenant) target.searchParams.set('tenant', safeTenant);
    }
    if (params?.eventId) {
      const safeEvent = sanitizeIdentifier(params.eventId);
      if (safeEvent) target.searchParams.set('eventId', safeEvent);
    }
    if (params?.inviteToken) {
      const safeInvite = sanitizeIdentifier(params.inviteToken);
      if (safeInvite) target.searchParams.set('invite', safeInvite);
    }
    return target.toString();
  } catch {
    return null;
  }
}

export function buildEventLedgerEnvelope<T>(
  eventType: EventLedgerEnvelope<T>['eventType'],
  data: T,
  ctx: Partial<Pick<EventLedgerContext, 'tenant' | 'eventId' | 'inviteToken'>>
): EventLedgerEnvelope<T> {
  return {
    schemaVersion: EVENTLEDGER_SCHEMA_VERSION,
    source: 'wedding-invitation',
    eventType,
    tenant: sanitizeIdentifier(ctx.tenant),
    eventId: sanitizeIdentifier(ctx.eventId),
    inviteToken: sanitizeIdentifier(ctx.inviteToken),
    submittedAt: new Date().toISOString(),
    data,
  };
}

export function parseEventLedgerContextFromSearch(search: string): EventLedgerContext {
  const params = new URLSearchParams(search);
  return {
    tenant: sanitizeIdentifier(params.get('tenant')),
    eventId: sanitizeIdentifier(params.get('eventId') || params.get('event')),
    inviteToken: sanitizeIdentifier(params.get('invite') || params.get('token')),
    guestName: sanitizeText(params.get('guest'), 120),
    guestEmail: sanitizeText(params.get('email'), 160),
  };
}

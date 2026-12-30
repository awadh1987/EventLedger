import { EVENTLEDGER_DEFAULT_BASE_URL, isAllowedEventLedgerOrigin, parseEventLedgerContextFromSearch, sanitizeIdentifier, sanitizeText, } from './eventLedgerShared.js';
const INVITATIONS_API_BASE = '/api/v1/invitations';
let context = {
    tenant: '',
    eventId: '',
    inviteToken: '',
    guestName: '',
    guestEmail: '',
};
let verifiedParentOrigin = null;
const listeners = new Set();
export function getEventLedgerContext() {
    return { ...context };
}
export function onEventLedgerContextChange(cb) {
    listeners.add(cb);
    return () => listeners.delete(cb);
}
function notifyContextListeners() {
    const snapshot = getEventLedgerContext();
    listeners.forEach((cb) => cb(snapshot));
}
function isTrustedOrigin(origin) {
    if (!origin || origin === 'null')
        return false;
    if (typeof window !== 'undefined' && origin === window.location.origin) {
        return true;
    }
    return isAllowedEventLedgerOrigin(origin);
}
function readStoredAuthToken() {
    if (typeof window === 'undefined')
        return null;
    try {
        const scope = (context.tenant || '').trim().toLowerCase();
        const candidates = [
            ...(scope ? [`el_session:${scope}:STAFF`, `el_session:${scope}:CLIENT`] : []),
            'el_session:platform:PLATFORM',
        ];
        for (const key of candidates) {
            const raw = window.localStorage.getItem(key);
            if (!raw)
                continue;
            const parsed = JSON.parse(raw);
            if (parsed?.token)
                return parsed.token;
        }
        if (scope) {
            for (let i = 0; i < window.localStorage.length; i += 1) {
                const key = window.localStorage.key(i);
                if (key && key.startsWith(`el_session:${scope}:`)) {
                    const raw = window.localStorage.getItem(key);
                    if (!raw)
                        continue;
                    const parsed = JSON.parse(raw);
                    if (parsed?.token)
                        return parsed.token;
                }
            }
        }
        return (window.localStorage.getItem('el_access_token') ||
            window.localStorage.getItem('eventledger_token') ||
            null);
    }
    catch {
        return null;
    }
}
function buildHeaders(includeJsonContentType = false) {
    const headers = {
        Accept: 'application/json',
    };
    if (includeJsonContentType) {
        headers['Content-Type'] = 'application/json';
    }
    if (context.tenant) {
        headers['X-Tenant-Slug'] = context.tenant;
    }
    const token = readStoredAuthToken();
    if (token) {
        headers['Authorization'] = `Bearer ${token}`;
    }
    return headers;
}
function postToParent(type, detail) {
    if (typeof window === 'undefined' || window.parent === window)
        return;
    const targetOrigin = verifiedParentOrigin || window.location.origin || EVENTLEDGER_DEFAULT_BASE_URL;
    if (!isTrustedOrigin(targetOrigin))
        return;
    try {
        window.parent.postMessage({
            source: 'wedding-invitation',
            type,
            tenant: context.tenant,
            eventId: context.eventId,
            inviteToken: context.inviteToken,
            ...(detail ? { detail } : {}),
        }, targetOrigin);
    }
    catch {
        // Ignore cross-origin frame post errors when embedded outside EventLedger
    }
}
function buildContextQuery() {
    const params = new URLSearchParams();
    if (context.tenant)
        params.set('tenant', context.tenant);
    if (context.eventId)
        params.set('eventId', context.eventId);
    if (context.inviteToken)
        params.set('invite', context.inviteToken);
    const str = params.toString();
    return str ? `?${str}` : '';
}
export async function initEventLedgerBridge() {
    if (typeof window === 'undefined')
        return null;
    context = parseEventLedgerContextFromSearch(window.location.search);
    // Listen for origin-verified EventLedger embed initialization messages
    window.addEventListener('message', (event) => {
        if (!isTrustedOrigin(event.origin))
            return;
        const data = event.data;
        if (!data || typeof data !== 'object')
            return;
        if (data.type !== 'eventledger:init')
            return;
        verifiedParentOrigin = event.origin;
        const msg = data;
        context = {
            tenant: sanitizeIdentifier(msg.tenant) || context.tenant,
            eventId: sanitizeIdentifier(msg.eventId) || context.eventId,
            inviteToken: sanitizeIdentifier(msg.inviteToken) || context.inviteToken,
            guestName: sanitizeText(msg.guestName, 120) || context.guestName,
            guestEmail: sanitizeText(msg.guestEmail, 160) || context.guestEmail,
        };
        notifyContextListeners();
    });
    let publicConfig = null;
    try {
        const res = await fetch(`${INVITATIONS_API_BASE}/config${buildContextQuery()}`, {
            headers: buildHeaders(false),
        });
        if (res.ok) {
            publicConfig = (await res.json());
            if (!context.tenant && publicConfig.defaultTenant) {
                context.tenant = sanitizeIdentifier(publicConfig.defaultTenant);
            }
            if (!context.eventId && publicConfig.defaultEventId) {
                context.eventId = sanitizeIdentifier(publicConfig.defaultEventId);
            }
        }
    }
    catch {
        // Standalone/offline mode
    }
    postToParent('eventledger:ready', {
        liveConfigured: Boolean(publicConfig?.liveConfigured),
    });
    return publicConfig;
}
export async function syncRsvpToEventLedger(record) {
    postToParent('eventledger:rsvp', {
        choice: record.choice,
        guests: record.guests,
    });
    try {
        const res = await fetch(`${INVITATIONS_API_BASE}/rsvp`, {
            method: 'POST',
            headers: buildHeaders(true),
            body: JSON.stringify({
                tenant: context.tenant,
                eventId: context.eventId,
                inviteToken: context.inviteToken,
                record,
            }),
        });
        if (!res.ok)
            return { synced: false, mode: 'local' };
        const data = (await res.json());
        return { synced: Boolean(data.synced), mode: data.mode || 'local' };
    }
    catch {
        return { synced: false, mode: 'local' };
    }
}
export async function fetchEventLedgerRegistry() {
    try {
        const res = await fetch(`${INVITATIONS_API_BASE}/registry${buildContextQuery()}`, {
            headers: buildHeaders(false),
        });
        if (!res.ok)
            return null;
        const data = (await res.json());
        return data.synced && Array.isArray(data.items) ? data.items : null;
    }
    catch {
        return null;
    }
}
export async function syncRegistryReserve(giftId, guestName, guestNote) {
    postToParent('eventledger:registry', { action: 'reserve', giftId });
    try {
        await fetch(`${INVITATIONS_API_BASE}/registry/reserve`, {
            method: 'POST',
            headers: buildHeaders(true),
            body: JSON.stringify({
                tenant: context.tenant,
                eventId: context.eventId,
                inviteToken: context.inviteToken,
                giftId,
                guestName,
                guestNote,
            }),
        });
    }
    catch {
        // Local reservation remains saved
    }
}
export async function syncRegistryRelease(giftId) {
    postToParent('eventledger:registry', { action: 'release', giftId });
    try {
        await fetch(`${INVITATIONS_API_BASE}/registry/release`, {
            method: 'POST',
            headers: buildHeaders(true),
            body: JSON.stringify({
                tenant: context.tenant,
                eventId: context.eventId,
                inviteToken: context.inviteToken,
                giftId,
            }),
        });
    }
    catch {
        // Local release remains saved
    }
}
export async function fetchEventLedgerGuestbook() {
    try {
        const res = await fetch(`${INVITATIONS_API_BASE}/guestbook${buildContextQuery()}`, {
            headers: buildHeaders(false),
        });
        if (!res.ok)
            return null;
        const data = (await res.json());
        return data.synced && Array.isArray(data.entries) ? data.entries : null;
    }
    catch {
        return null;
    }
}
export async function syncGuestbookCreate(entry) {
    postToParent('eventledger:guestbook', { action: 'create', id: entry.id });
    try {
        await fetch(`${INVITATIONS_API_BASE}/guestbook`, {
            method: 'POST',
            headers: buildHeaders(true),
            body: JSON.stringify({
                tenant: context.tenant,
                eventId: context.eventId,
                inviteToken: context.inviteToken,
                entry,
            }),
        });
    }
    catch {
        // Local entry remains saved
    }
}
export async function syncGuestbookDelete(entryId) {
    postToParent('eventledger:guestbook', { action: 'delete', id: entryId });
    try {
        await fetch(`${INVITATIONS_API_BASE}/guestbook/${encodeURIComponent(entryId)}${buildContextQuery()}`, {
            method: 'DELETE',
            headers: buildHeaders(false),
        });
    }
    catch {
        // Local deletion remains saved
    }
}
export async function fetchEventLedgerRsvps() {
    try {
        const res = await fetch(`${INVITATIONS_API_BASE}/rsvp${buildContextQuery()}`, {
            headers: buildHeaders(false),
        });
        if (!res.ok)
            return null;
        const data = (await res.json());
        return data.synced && Array.isArray(data.rsvps) ? data.rsvps : null;
    }
    catch {
        return null;
    }
}
export async function syncGuestCheckIn(passCode, checkedIn) {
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
    }
    catch {
        // Local check-in remains saved
    }
}

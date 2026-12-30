import { beginActionProgress } from './action-progress';
import type { AuthUser, PortalRealm } from './types';

const TOKEN_KEY = 'el_access_token';
const ALT_TOKEN_KEY = 'eventledger_token';
const SLUG_KEY = 'el_tenant_slug';
const ALT_SLUG_KEY = 'eventledger_tenant_slug';
const USER_KEY = 'el_auth_user';
const ALT_USER_KEY = 'eventledger_user';
const NATIVE_WS_KEY = 'el_native_workspace';
const SESSION_PREFIX = 'el_session:';

function safeStorageGet(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage errors in restricted WebViews
  }
}

function safeStorageRemove(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore storage errors in restricted WebViews
  }
}

function safeDispatchWindowEvent(name: string, detail?: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(name, detail !== undefined ? { detail } : undefined));
  } catch {
    // ignore event dispatch failures
  }
}

export interface StoredSession {
  token: string;
  user: AuthUser;
  realm: PortalRealm;
  tenantSlug: string;
}

export function deriveUserRealm(user: Pick<AuthUser, 'user_type' | 'realm'> | null | undefined): PortalRealm {
  if (user?.realm === 'PLATFORM' || user?.realm === 'STAFF' || user?.realm === 'CLIENT') {
    return user.realm;
  }
  if (user?.user_type === 'SUPER_ADMIN') return 'PLATFORM';
  if (user?.user_type === 'INTERNAL_STAFF') return 'STAFF';
  return 'CLIENT';
}

export function resolveRouteRealm(pathnameOverride?: string): PortalRealm | null {
  const p = pathnameOverride ?? (typeof window !== 'undefined' ? window.location.pathname : '');
  const rel = (p || '').replace(/^\/(?:ar|en)(?:\/t\/[a-z0-9-]+)?/i, '') || '/';
  if (rel.startsWith('/admin')) return 'PLATFORM';
  if (rel.startsWith('/erp') || rel.startsWith('/gate') || rel.startsWith('/staff-login')) return 'STAFF';
  if (rel.startsWith('/portal') || rel.startsWith('/login')) return 'CLIENT';
  return null;
}

function sessionStorageKey(scopeSlug: string | null | undefined, realm: PortalRealm): string {
  const scope = realm === 'PLATFORM' ? 'platform' : (scopeSlug || '').trim().toLowerCase() || 'default';
  return `${SESSION_PREFIX}${scope}:${realm}`;
}

function migrateLegacySessionOnce(): void {
  if (typeof window === 'undefined') return;
  try {
    const legacyToken = localStorage.getItem(TOKEN_KEY) || localStorage.getItem(ALT_TOKEN_KEY);
    const legacyUserRaw = localStorage.getItem(USER_KEY) || localStorage.getItem(ALT_USER_KEY);
    if (legacyToken && legacyUserRaw) {
      const parsed = JSON.parse(legacyUserRaw) as AuthUser;
      const realm = deriveUserRealm(parsed);
      const slug =
        realm === 'PLATFORM'
          ? 'platform'
          : (parsed.tenant_slug || localStorage.getItem(SLUG_KEY) || localStorage.getItem(ALT_SLUG_KEY) || '').toLowerCase();
      if (realm === 'PLATFORM' || slug) {
        const key = sessionStorageKey(slug, realm);
        if (!localStorage.getItem(key)) {
          localStorage.setItem(
            key,
            JSON.stringify({
              token: legacyToken,
              user: { ...parsed, realm },
              realm,
              tenantSlug: realm === 'PLATFORM' ? '' : slug,
            } satisfies StoredSession)
          );
        }
      }
    }
    if (legacyToken || legacyUserRaw) {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(ALT_TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
      localStorage.removeItem(ALT_USER_KEY);
    }
  } catch {
    // ignore migration parse failure
  }
}

function readPartitionedSession(scopeSlug: string | null | undefined, realm: PortalRealm): StoredSession | null {
  if (typeof window === 'undefined') return null;
  migrateLegacySessionOnce();
  if (realm !== 'PLATFORM' && !(scopeSlug || '').trim()) return null;
  try {
    const raw = localStorage.getItem(sessionStorageKey(scopeSlug, realm));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredSession;
    if (!parsed?.token || !parsed?.user) return null;
    return {
      ...parsed,
      realm: parsed.realm || realm,
      tenantSlug: parsed.tenantSlug || parsed.user.tenant_slug || '',
    };
  } catch {
    return null;
  }
}

export function writePartitionedSession(token: string, user: AuthUser, slug?: string | null): StoredSession {
  const realm = deriveUserRealm(user);
  const resolvedSlug =
    realm === 'PLATFORM'
      ? ''
      : (slug || user.tenant_slug || getExplicitTenantSlugFromLocation() || getTenantSlug() || '').trim().toLowerCase();
  const normalizedUser: AuthUser = {
    ...user,
    realm,
    tenant_slug: realm === 'PLATFORM' ? null : resolvedSlug || user.tenant_slug || null,
  };
  const payload: StoredSession = {
    token,
    user: normalizedUser,
    realm,
    tenantSlug: resolvedSlug,
  };
  if (typeof window !== 'undefined') {
    migrateLegacySessionOnce();
    localStorage.setItem(sessionStorageKey(resolvedSlug, realm), JSON.stringify(payload));
    if (realm !== 'PLATFORM' && resolvedSlug) {
      setTenantSlug(resolvedSlug);
    } else if (realm === 'PLATFORM') {
      setTenantSlug(null);
    }
  }
  return payload;
}

export function hasSessionForContext(slug: string | null | undefined, realm: PortalRealm): boolean {
  return Boolean(readPartitionedSession(slug, realm));
}

export function hasAnyPartitionedSession(): boolean {
  if (typeof window === 'undefined') return false;
  migrateLegacySessionOnce();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(SESSION_PREFIX) && localStorage.getItem(k)) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function formatApiErrorDetail(detail: unknown, fallback = 'Request failed'): string {
  if (typeof detail === 'string') {
    const clean = detail.trim();
    return clean || fallback;
  }
  if (Array.isArray(detail)) {
    const parts = detail
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object') {
          const obj = item as { loc?: unknown[]; msg?: unknown; message?: unknown };
          const msg = obj.msg ?? obj.message;
          const locParts = Array.isArray(obj.loc)
            ? obj.loc.filter((seg) => !['body', 'query', 'path'].includes(String(seg))).map(String)
            : [];
          if (msg) {
            return locParts.length > 0 ? `${locParts.join('.')}: ${String(msg)}` : String(msg);
          }
        }
        return '';
      })
      .filter(Boolean);
    if (parts.length > 0) return parts.join(' · ');
    return fallback;
  }
  if (detail && typeof detail === 'object') {
    const obj = detail as { message?: unknown; conflicts?: unknown[]; detail?: unknown };
    if (obj.detail !== undefined && obj.detail !== detail) {
      return formatApiErrorDetail(obj.detail, fallback);
    }
    const baseMsg = obj.message ? String(obj.message) : '';
    if (Array.isArray(obj.conflicts) && obj.conflicts.length > 0) {
      const conflictSummary = obj.conflicts
        .slice(0, 3)
        .map((c) => {
          if (!c || typeof c !== 'object') return String(c);
          const co = c as { event_code?: unknown; start_time?: unknown; end_time?: unknown };
          if (co.event_code) {
            return `${String(co.event_code)}${co.start_time ? ` (${String(co.start_time).slice(0, 16).replace('T', ' ')})` : ''}`;
          }
          return JSON.stringify(c);
        })
        .join(', ');
      return baseMsg ? `${baseMsg}: ${conflictSummary}` : conflictSummary;
    }
    if (baseMsg) return baseMsg;
    return JSON.stringify(detail);
  }
  return fallback;
}

export function createIdempotencyKey(prefix = 'idem'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export class ApiError extends Error {
  status: number;
  detail: unknown;

  constructor(status: number, detail: unknown) {
    super(formatApiErrorDetail(detail, `HTTP ${status}`));
    this.status = status;
    this.detail = detail;
  }
}

export interface NativeWorkspaceConfig {
  apiOrigin: string;
  slug: string;
}

export function isNativeRuntime(): boolean {
  if (process.env.NEXT_PUBLIC_BUILD_TARGET === 'NATIVE') return true;
  if (typeof window === 'undefined') return false;
  const w = window as unknown as Record<string, unknown>;
  return Boolean(w.__TAURI_INTERNALS__ || w.Capacitor);
}

export function getNativeWorkspace(): NativeWorkspaceConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(NATIVE_WS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as NativeWorkspaceConfig;
    if (parsed?.apiOrigin && parsed?.slug) return parsed;
  } catch {
    return null;
  }
  return null;
}

export function setNativeWorkspace(cfg: NativeWorkspaceConfig | null): void {
  if (typeof window === 'undefined') return;
  const prevSlug = safeStorageGet(SLUG_KEY) || '';
  if (!cfg) {
    safeStorageRemove(NATIVE_WS_KEY);
    safeStorageRemove(SLUG_KEY);
    safeStorageRemove(ALT_SLUG_KEY);
    if (prevSlug) {
      safeDispatchWindowEvent('el:tenant-slug-changed', { slug: null });
    }
  } else {
    const clean = String(cfg?.slug || '').trim().toLowerCase();
    safeStorageSet(NATIVE_WS_KEY, JSON.stringify({ ...cfg, slug: clean }));
    if (clean) {
      safeStorageSet(SLUG_KEY, clean);
      safeStorageSet(ALT_SLUG_KEY, clean);
    } else {
      safeStorageRemove(SLUG_KEY);
      safeStorageRemove(ALT_SLUG_KEY);
    }
    if (prevSlug !== clean) {
      safeDispatchWindowEvent('el:tenant-slug-changed', { slug: clean || null });
    }
  }
}

function isArabicUiContext(): boolean {
  if (typeof window !== 'undefined') {
    const p = (window.location.pathname || '').toLowerCase();
    if (p.startsWith('/en')) return false;
    if (p.startsWith('/ar')) return true;
    const lang = (document.documentElement?.lang || '').toLowerCase();
    if (lang.startsWith('en')) return false;
  }
  return true;
}

function looksLikeHtmlPayload(text: string, contentType: string): boolean {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml+xml')) {
    return true;
  }
  const trimmed = (text || '').trimStart();
  return /^(?:<!doctype\s+html\b|<html\b|<head\b|<body\b)/i.test(trimmed);
}

function htmlResponseErrorMessage(status: number): string {
  const ar = isArabicUiContext();
  if (status >= 500 || status === 0) {
    return ar
      ? 'الخدمة مشغولة أو يجري تحديث الخادم حالياً. أعد المحاولة بعد لحظات.'
      : 'Service is temporarily unavailable or updating. Please try again in a moment.';
  }
  return ar
    ? 'تعذر الاتصال بنقطة الخادم المطلوبة (استجابة غير متوقعة من الخادم).'
    : 'Unexpected HTML response from server while calling API endpoint.';
}

async function parseErrorDetailFromResponse(res: Response, fallback: string): Promise<unknown> {
  const ct = res.headers?.get?.('content-type') || '';
  try {
    const raw = await res.text();
    const trimmed = (raw || '').trim();
    if (!trimmed) return fallback;
    if (looksLikeHtmlPayload(trimmed, ct)) {
      return htmlResponseErrorMessage(res.status);
    }
    try {
      const json = JSON.parse(trimmed) as { detail?: unknown };
      return json?.detail ?? json;
    } catch {
      return trimmed.length <= 280 ? trimmed : fallback;
    }
  } catch {
    return fallback;
  }
}

async function parseJsonResponseOrThrow<T>(res: Response): Promise<T> {
  const ct = res.headers?.get?.('content-type') || '';
  const raw = await res.text();
  const trimmed = (raw || '').trim();
  if (res.status === 204 || !trimmed) {
    return {} as T;
  }
  if (looksLikeHtmlPayload(trimmed, ct)) {
    throw new ApiError(res.status >= 400 ? res.status : 502, htmlResponseErrorMessage(res.status >= 400 ? res.status : 502));
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new ApiError(res.status >= 400 ? res.status : 502, htmlResponseErrorMessage(res.status >= 400 ? res.status : 502));
  }
}

function isEmbeddedWebViewOrigin(): boolean {
  if (isNativeRuntime()) return true;
  if (typeof window === 'undefined') return false;
  const host = (window.location.hostname || '').toLowerCase();
  const proto = (window.location.protocol || '').toLowerCase();
  const port = window.location.port || '';
  if (proto === 'capacitor:' || proto === 'tauri:' || proto === 'file:') {
    return true;
  }
  if (host === 'tauri.localhost' || (isNativeBuild() && (host === 'localhost' || host === '127.0.0.1'))) {
    return true;
  }
  return host === 'localhost' && (!port || port === '80' || port === '443');
}

export function getApiOrigin(): string {
  const native = getNativeWorkspace();
  if (native?.apiOrigin && /^https?:\/\//i.test(native.apiOrigin)) {
    return native.apiOrigin.replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '');
  }
  const custom = safeStorageGet('eventledger_api_base_url');
  const embedded = isEmbeddedWebViewOrigin();
  if (custom && /^https?:\/\//i.test(custom)) {
    const cleanCustom = custom.replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '');
    let allowed = false;
    try {
      const parsed = new URL(cleanCustom);
      const h = parsed.hostname.toLowerCase();
      const onLocal = typeof window !== 'undefined' && /^(?:localhost|127\.0\.0\.1)$/i.test(window.location.hostname);
      if (embedded) {
        allowed = !/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::(?:80|443))?$/i.test(cleanCustom);
      } else if (
        parsed.protocol === 'https:' &&
        (h === 'events-ye.services' || h.endsWith('.events-ye.services'))
      ) {
        allowed = true;
      } else if (onLocal && (h === 'localhost' || h === '127.0.0.1')) {
        allowed = true;
      }
    } catch {
      allowed = false;
    }
    if (allowed) {
      return cleanCustom;
    }
  }
  const rootDomain =
    (process.env.NEXT_PUBLIC_ROOT_DOMAIN || 'events-ye.services')
      .replace(/^https?:\/\//i, '')
      .split('/')[0]
      .split(':')[0]
      .trim() || 'events-ye.services';
  const rawEnv = (process.env.NEXT_PUBLIC_API_URL || '').trim();
  const strippedEnv = rawEnv.replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '');
  const hasAbsoluteEnv = /^https?:\/\//i.test(strippedEnv);

  // In Capacitor/Tauri native runtimes, a relative NEXT_PUBLIC_API_URL (e.g. "/api/v1") must NEVER
  // collapse to "" and hit https://localhost/api/v1/... (which serves index.html <!DOCTYPE>).
  if (embedded) {
    if (hasAbsoluteEnv && !/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(strippedEnv)) {
      return strippedEnv;
    }
    return `https://${rootDomain}`;
  }

  if (rawEnv) {
    return strippedEnv;
  }
  if (typeof window !== 'undefined' && window.location.hostname) {
    const host = window.location.hostname.toLowerCase();
    if (host !== 'localhost' && host !== '127.0.0.1') {
      return window.location.origin.replace(/\/+$/, '');
    }
  }
  return 'http://localhost:8000';
}

export function getApiBaseUrl(): string {
  return `${getApiOrigin()}/api/v1`;
}

export function isApexOrLocalPlatformHost(): boolean {
  if (typeof window === 'undefined') return true;
  const host = window.location.hostname.split(':')[0].toLowerCase();
  const rootDomain = (process.env.NEXT_PUBLIC_ROOT_DOMAIN || 'events-ye.services').split(':')[0].toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === 'tauri.localhost' ||
    host === 'www.localhost' ||
    host === 'admin.localhost' ||
    host === 'api.localhost' ||
    /^\d+\.\d+\.\d+\.\d+$/.test(host) ||
    host === rootDomain ||
    host === `www.${rootDomain}` ||
    host === `admin.${rootDomain}`
  ) {
    return true;
  }
  return false;
}

export function getExplicitTenantSlugFromLocation(pathnameOverride?: string): string | null {
  const pathCandidates = [
    pathnameOverride,
    typeof window !== 'undefined' ? window.location.pathname : undefined,
  ];
  for (const candidate of pathCandidates) {
    if (!candidate) continue;
    const pathMatch = candidate.match(/^\/(?:(?:ar|en)\/)?t\/([a-z0-9-]+)/i);
    if (pathMatch?.[1]) return pathMatch[1].toLowerCase();
  }

  if (typeof window === 'undefined') return null;

  const native = getNativeWorkspace();
  if (native?.slug) return native.slug.toLowerCase();

  const host = window.location.hostname.split(':')[0].toLowerCase();
  const rootDomain = (process.env.NEXT_PUBLIC_ROOT_DOMAIN || 'events-ye.services').split(':')[0].toLowerCase();
  if (host.endsWith(`.${rootDomain}`)) {
    const sub = host.slice(0, -(rootDomain.length + 1));
    if (sub && sub !== 'www' && sub !== 'admin' && sub !== 'api') return sub;
  }
  if (host.endsWith('.localhost')) {
    const sub = host.slice(0, -'.localhost'.length);
    if (sub && sub !== 'tauri' && sub !== 'www' && sub !== 'admin' && sub !== 'api') return sub;
  }
  return null;
}

export function getTenantSlug(): string | null {
  if (typeof window === 'undefined') return process.env.NEXT_PUBLIC_DEFAULT_TENANT_SLUG || null;

  const explicit = getExplicitTenantSlugFromLocation();
  if (explicit) return explicit;

  const pathname = window.location.pathname || '/';
  if (isApexOrLocalPlatformHost()) {
    if (/^\/(?:(?:ar|en)\/)?admin(?:\/|$)/i.test(pathname)) {
      return null;
    }
    if (/^\/(?:(?:ar|en)\/)?(?:saas-portal|onboarding)(?:\/|$)/i.test(pathname)) {
      return safeStorageGet(SLUG_KEY)?.toLowerCase() || safeStorageGet(ALT_SLUG_KEY)?.toLowerCase() || null;
    }
  }

  const stored = safeStorageGet(SLUG_KEY) || safeStorageGet(ALT_SLUG_KEY);
  if (stored) return stored.toLowerCase();

  return process.env.NEXT_PUBLIC_DEFAULT_TENANT_SLUG || null;
}

export function getActiveTenantSlug(): string {
  return getTenantSlug() || '';
}

export function setTenantSlug(slug: string | null): void {
  if (typeof window === 'undefined') return;
  const prev = (safeStorageGet(SLUG_KEY) || '').trim().toLowerCase();
  if (slug) {
    const clean = String(slug).trim().toLowerCase();
    safeStorageSet(SLUG_KEY, clean);
    safeStorageSet(ALT_SLUG_KEY, clean);
    if (prev !== clean) {
      safeDispatchWindowEvent('el:tenant-slug-changed', { slug: clean });
    }
  } else {
    safeStorageRemove(SLUG_KEY);
    safeStorageRemove(ALT_SLUG_KEY);
    if (prev) {
      safeDispatchWindowEvent('el:tenant-slug-changed', { slug: null });
    }
  }
}

export function getActiveSession(
  explicitSlug?: string | null,
  realmOverride?: PortalRealm | null,
  pathnameOverride?: string
): StoredSession | null {
  if (typeof window === 'undefined') return null;
  const p = pathnameOverride ?? window.location.pathname ?? '/';
  const routeRealm = realmOverride ?? resolveRouteRealm(p);
  const pathOrHostSlug = getExplicitTenantSlugFromLocation(p);
  const resolvedSlug = (explicitSlug ?? pathOrHostSlug ?? getTenantSlug() ?? '').trim().toLowerCase();

  if (routeRealm === 'PLATFORM') {
    return readPartitionedSession('platform', 'PLATFORM');
  }
  if (routeRealm === 'STAFF') {
    if (!resolvedSlug) return null;
    return readPartitionedSession(resolvedSlug, 'STAFF');
  }
  if (routeRealm === 'CLIENT') {
    if (!resolvedSlug) return null;
    return readPartitionedSession(resolvedSlug, 'CLIENT');
  }

  // Non-realm-pinned routes: saas-portal, onboarding, public /, /venue
  const rel = p.replace(/^\/(?:ar|en)(?:\/t\/[a-z0-9-]+)?/i, '') || '/';
  if (rel.startsWith('/saas-portal') || rel.startsWith('/onboarding')) {
    if (pathOrHostSlug) {
      return readPartitionedSession(pathOrHostSlug, 'STAFF');
    }
    const plat = readPartitionedSession('platform', 'PLATFORM');
    if (plat) return plat;
    const saved = (localStorage.getItem(SLUG_KEY) || localStorage.getItem(ALT_SLUG_KEY) || '').trim().toLowerCase();
    return saved ? readPartitionedSession(saved, 'STAFF') : null;
  }

  if (pathOrHostSlug) {
    return readPartitionedSession(pathOrHostSlug, 'CLIENT') || readPartitionedSession(pathOrHostSlug, 'STAFF');
  }

  if (isApexOrLocalPlatformHost()) {
    return readPartitionedSession('platform', 'PLATFORM');
  }

  return null;
}

export function getAccessToken(
  explicitSlug?: string | null,
  realmOverride?: PortalRealm | null,
  pathnameOverride?: string
): string | null {
  return getActiveSession(explicitSlug, realmOverride, pathnameOverride)?.token ?? null;
}

export function setAccessToken(
  token: string | null,
  user?: AuthUser | null,
  slug?: string | null,
  realmOverride?: PortalRealm | null
): void {
  if (typeof window === 'undefined') return;
  if (token && user) {
    writePartitionedSession(token, user, slug);
    return;
  }
  if (!token) {
    const active = getActiveSession(slug, realmOverride);
    const targetRealm = realmOverride ?? active?.realm ?? resolveRouteRealm();
    const targetSlug = slug ?? active?.tenantSlug ?? getExplicitTenantSlugFromLocation() ?? getTenantSlug();
    if (targetRealm) {
      localStorage.removeItem(sessionStorageKey(targetSlug, targetRealm));
    }
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(ALT_TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem(ALT_USER_KEY);
  }
}

const PROTECTED_APP_PATH_RE =
  /^(?:\/(?:ar|en)(?:\/t\/[a-z0-9-]+)?)?\/(?:erp(?:\/|$)|gate(?:\/|$)|admin(?:\/|$)|portal\/dashboard(?:\/|$)|portal\/events(?:\/|$))/i;

export function isProtectedAppPath(pathname: string): boolean {
  const bare = (pathname || '').split('?')[0].split('#')[0];
  return PROTECTED_APP_PATH_RE.test(bare);
}

export function clearAuthStorage(
  keepSlug?: string | null,
  opts?: { clearAll?: boolean; realm?: PortalRealm | null; targetSlug?: string | null }
): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(ALT_TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
  localStorage.removeItem(ALT_USER_KEY);
  localStorage.removeItem('el_client_avatar');

  // AUD-FE-002: Clear residual invitation/guest PII keys on logout.
  const wiKeys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && (k.startsWith('el_wi_') || k.startsWith('arwa_zaid_') || k.startsWith('wedding_') || k.startsWith('eventledger_guest_'))) {
      wiKeys.push(k);
    }
  }
  for (const k of wiKeys) localStorage.removeItem(k);

  if (opts?.clearAll) {
    const keysToDelete: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (
        k &&
        (k.startsWith(SESSION_PREFIX) ||
          k.startsWith('el_gate_offline_') ||
          k.startsWith('el_agent_offline_queue') ||
          k.startsWith('el_agent_hidden_token'))
      ) {
        keysToDelete.push(k);
      }
    }
    for (const k of keysToDelete) localStorage.removeItem(k);
    try {
      const sKeys: string[] = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k && (k.startsWith('el_agent_hidden_session') || k.startsWith('el_gate_autolog_session'))) sKeys.push(k);
      }
      for (const k of sKeys) sessionStorage.removeItem(k);
    } catch {
      // ignore storage errors
    }
  } else {
    const active = getActiveSession(opts?.targetSlug, opts?.realm);
    const targetRealm = opts?.realm ?? active?.realm ?? resolveRouteRealm();
    const targetSlug = opts?.targetSlug ?? active?.tenantSlug ?? getExplicitTenantSlugFromLocation() ?? getTenantSlug();
    if (targetRealm) {
      localStorage.removeItem(sessionStorageKey(targetSlug, targetRealm));
      const scopeId = targetRealm === 'PLATFORM' ? 'platform' : (targetSlug || 'default').trim().toLowerCase();
      localStorage.removeItem(`el_agent_offline_queue:${scopeId}:${targetRealm}`);
      localStorage.removeItem(`el_agent_hidden_token:${scopeId}:${targetRealm}`);
      try {
        sessionStorage.removeItem(`el_agent_hidden_session:${scopeId}:${targetRealm}`);
      } catch {
        // ignore storage errors
      }
    }
    if (targetRealm === 'STAFF' && targetSlug) {
      localStorage.removeItem(`el_gate_offline_manifest:${targetSlug}`);
      localStorage.removeItem(`el_gate_offline_queue:${targetSlug}`);
      try {
        sessionStorage.removeItem(`el_gate_autolog_session:${targetSlug}`);
      } catch {
        // ignore storage errors
      }
    }
    localStorage.removeItem('el_gate_offline_manifest');
    localStorage.removeItem('el_gate_offline_queue');
  }

  if (keepSlug && keepSlug.trim()) {
    const clean = keepSlug.trim().toLowerCase();
    localStorage.setItem(SLUG_KEY, clean);
    localStorage.setItem(ALT_SLUG_KEY, clean);
  } else {
    localStorage.removeItem(SLUG_KEY);
    localStorage.removeItem(ALT_SLUG_KEY);
  }
  try {
    const rawStack = sessionStorage.getItem('el_nav_stack');
    if (rawStack) {
      const parsed = JSON.parse(rawStack);
      if (Array.isArray(parsed)) {
        const sanitized = parsed.filter((entry) => typeof entry === 'string' && !isProtectedAppPath(entry));
        sessionStorage.setItem('el_nav_stack', JSON.stringify(sanitized));
      }
    }
  } catch {
    // ignore storage errors
  }
}

export function notifyBackendLogoutBestEffort(explicitSlug?: string | null, realmOverride?: PortalRealm | null): void {
  if (typeof window === 'undefined') return;
  const session = getActiveSession(explicitSlug, realmOverride);
  if (!session?.token) return;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${session.token}`,
    'X-Portal-Realm': session.realm,
  };
  const slug = session.realm === 'PLATFORM' ? '' : session.tenantSlug || getTenantSlug() || '';
  if (slug) {
    headers['X-Tenant-Slug'] = slug;
  }
  (async () => {
    const __m = String('POST').toUpperCase();
    const __stop = typeof window !== 'undefined' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(__m)
      ? beginActionProgress({
          titleAr: 'جاري تنفيذ العملية...',
          titleEn: 'Running action...',
          detailAr: 'جاري حفظ البيانات وإرسال التحديثات',
          detailEn: 'Saving changes and sending updates',
        })
      : null;
    try { return await fetch(`${getApiBaseUrl()}/auth/logout`, {
    method: 'POST',
    headers,
    keepalive: true,
  }); } finally { __stop?.(); }
  })().catch(() => undefined);
}

export function isNativeBuild(): boolean {
  return process.env.NEXT_PUBLIC_BUILD_TARGET === 'NATIVE';
}

export function tenantPath(locale: string, slug: string | null | undefined, routePath: string): string {
  const cleanRoute = routePath.startsWith('/') ? routePath : `/${routePath}`;
  if (isNativeBuild() || !slug) {
    return `/${locale}${cleanRoute}`;
  }
  return `/${locale}/t/${slug.toLowerCase()}${cleanRoute}`;
}

export function dynamicHref(locale: string, basePath: string, id: string, explicitSlug?: string | null): string {
  const cleanBase = basePath.startsWith('/') ? basePath : `/${basePath}`;
  if (isNativeBuild()) {
    return `/${locale}${cleanBase}/_?id=${encodeURIComponent(id)}`;
  }
  const slug = explicitSlug ?? getTenantSlug();
  if (slug) {
    return `/${locale}/t/${slug.toLowerCase()}${cleanBase}/${encodeURIComponent(id)}`;
  }
  return `/${locale}${cleanBase}/${encodeURIComponent(id)}`;
}

export interface FetchOptions {
  method?: string;
  body?: unknown;
  formData?: FormData;
  headers?: HeadersInit;
  idempotencyKey?: string;
  slugOverride?: string;
  originOverride?: string;
  realmOverride?: PortalRealm;
  skipAuth?: boolean;
  silentProgress?: boolean;
  cache?: RequestCache;
  signal?: AbortSignal;
}

export async function apiFetch<T = any>(
  path: string,
  opts: FetchOptions = {},
  explicitSlug?: string
): Promise<T> {
  const origin = (opts.originOverride || getApiOrigin()).replace(/\/+$/, '');

  let url: string;
  if (path.startsWith('http://') || path.startsWith('https://')) {
    url = path;
  } else {
    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    if (
      cleanPath.startsWith('/api/') ||
      cleanPath === '/health' ||
      cleanPath.startsWith('/health?') ||
      cleanPath.startsWith('/uploads/') ||
      cleanPath.startsWith('/media/')
    ) {
      url = `${origin}${cleanPath}`;
    } else {
      url = `${origin}/api/v1${cleanPath}`;
    }
  }

  const headers = new Headers(opts.headers || {});

  if (opts.idempotencyKey && !headers.has('X-Idempotency-Key')) {
    headers.set('X-Idempotency-Key', opts.idempotencyKey);
  }

  const resolvedSlug = explicitSlug ?? opts.slugOverride ?? getTenantSlug();
  const activeSession = opts.skipAuth ? null : getActiveSession(resolvedSlug, opts.realmOverride);
  const realm = opts.realmOverride ?? activeSession?.realm ?? resolveRouteRealm();

  if (realm === 'PLATFORM') {
    headers.delete('X-Tenant-Slug');
  } else {
    const effectiveHeaderSlug = explicitSlug ?? opts.slugOverride ?? activeSession?.tenantSlug ?? resolvedSlug;
    if (effectiveHeaderSlug && !headers.has('X-Tenant-Slug')) {
      headers.set('X-Tenant-Slug', effectiveHeaderSlug);
    }
  }

  if (realm && !headers.has('X-Portal-Realm') && !opts.skipAuth) {
    headers.set('X-Portal-Realm', realm);
  }

  const token = opts.skipAuth ? null : activeSession?.token ?? null;
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  let body: BodyInit | undefined;
  if (opts.formData) {
    body = opts.formData;
  } else if (opts.body instanceof FormData) {
    body = opts.body;
  } else if (typeof opts.body === 'string') {
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    body = opts.body;
  } else if (opts.body !== undefined) {
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    body = JSON.stringify(opts.body);
  }

  const __elApiMethod = String(opts.method || (body ? 'POST' : 'GET')).toUpperCase();
  const __elApiStop =
    typeof window !== 'undefined' && !opts.silentProgress && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(__elApiMethod)
      ? beginActionProgress({
          titleAr: 'جاري تنفيذ العملية...',
          titleEn: 'Running action...',
          detailAr: 'جاري حفظ البيانات وإرسال التحديثات',
          detailEn: 'Saving changes and sending updates',
          delayMs: 0,
        })
      : null;
  let res: Response;
  try {
    res = await fetch(url, {
    method: opts.method || (body ? 'POST' : 'GET'),
    headers,
    body,
    cache: opts.cache,
    signal: opts.signal,
  });
  } finally {
    __elApiStop?.();
  }

  if (!res.ok) {
    if (
      res.status === 401 &&
      !opts.skipAuth &&
      Boolean(token) &&
      typeof window !== 'undefined' &&
      !url.includes('/api/v1/auth/login') &&
      !url.includes('/api/v1/auth/otp-') &&
      !url.includes('/api/v1/auth/change-password') &&
      !url.includes('/api/v1/auth/logout')
    ) {
      window.dispatchEvent(new CustomEvent('el:session-expired'));
    }
    const detail = await parseErrorDetailFromResponse(res, res.statusText || `HTTP ${res.status}`);
    throw new ApiError(res.status, detail);
  }
  return await parseJsonResponseOrThrow<T>(res);
}

export function localizedVenueName(rawName: string | null | undefined, locale: 'ar' | 'en'): string {
  const cleaned = (rawName || '')
    .replace(/\s*\(\/[a-z0-9_-]*\)\s*$/i, '')
    .replace(/^[\s|/]+|[\s|/]+$/g, '')
    .trim();
  if (!cleaned) return '';
  const hasPipe = cleaned.includes('|');
  const rawParts = hasPipe
    ? cleaned.split('|')
    : /[\u0600-\u06FF]/.test(cleaned) && /[A-Za-z]/.test(cleaned) && cleaned.includes(' / ')
      ? cleaned.split(/\s+\/\s+/)
      : [cleaned];
  const parts = rawParts.map((p) => p.trim()).filter(Boolean);
  if (parts.length > 1) {
    if (locale === 'ar') {
      const arPart = parts.find((p) => /[\u0600-\u06FF]/.test(p));
      if (arPart) return arPart;
    } else {
      const enPart = parts.find((p) => /[A-Za-z]/.test(p) && !/[\u0600-\u06FF]/.test(p));
      if (enPart) return enPart;
    }
    return parts[0];
  }
  return parts[0] || cleaned;
}

export function localizedVenueCity(
  venue:
    | {
        city_ar?: string | null;
        city_en?: string | null;
        address_ar?: string | null;
        address_en?: string | null;
      }
    | null
    | undefined,
  locale: 'ar' | 'en',
): string {
  if (!venue) return '';
  const primary = locale === 'ar' ? venue.city_ar || venue.city_en : venue.city_en || venue.city_ar;
  if (primary && primary.trim()) return localizedVenueName(primary, locale) || primary.trim();
  const fallback = locale === 'ar' ? venue.address_ar || venue.address_en : venue.address_en || venue.address_ar;
  return fallback && fallback.trim() ? localizedVenueName(fallback, locale) || fallback.trim() : '';
}

export function formatVenueDisplayLabel(
  venue:
    | {
        name?: string | null;
        city_ar?: string | null;
        city_en?: string | null;
        address_ar?: string | null;
        address_en?: string | null;
      }
    | null
    | undefined,
  locale: 'ar' | 'en',
): string {
  if (!venue) return '';
  const name = localizedVenueName(venue.name, locale);
  const city = localizedVenueCity(venue, locale);
  if (name && city) return `${name} — ${city}`;
  return name || city;
}

export async function downloadAuthorizedFile(
  path: string,
  filename: string,
  explicitSlug?: string,
  realmOverride?: PortalRealm
): Promise<void> {
  const origin = getApiOrigin();
  const headers: Record<string, string> = {};
  const session = getActiveSession(explicitSlug, realmOverride);
  const realm = realmOverride ?? session?.realm ?? resolveRouteRealm();
  const slug = realm === 'PLATFORM' ? '' : explicitSlug ?? session?.tenantSlug ?? getTenantSlug() ?? '';
  if (slug) headers['X-Tenant-Slug'] = slug;
  if (realm) headers['X-Portal-Realm'] = realm;
  if (session?.token) headers['Authorization'] = `Bearer ${session.token}`;

  let cleanPath = path.startsWith('/') ? path : `/${path}`;
  if (!cleanPath.startsWith('/api/') && !cleanPath.startsWith('/uploads/') && !cleanPath.startsWith('/media/')) {
    cleanPath = `/api/v1${cleanPath}`;
  }
  const res = await fetch(`${origin}${cleanPath}`, { headers });
  if (!res.ok) {
    const detail = await parseErrorDetailFromResponse(res, res.statusText || 'Download failed');
    throw new ApiError(res.status, detail);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function agentStreamEvents(
  path: string,
  body: unknown,
  onEvent: (eventName: string, payload: Record<string, unknown>) => void,
  opts?: {
    signal?: AbortSignal;
    slugOverride?: string;
    realmOverride?: PortalRealm;
  }
): Promise<void> {
  const origin = getApiOrigin().replace(/\/+$/, '');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const url = cleanPath.startsWith('/api/') ? `${origin}${cleanPath}` : `${origin}/api/v1${cleanPath}`;

  const resolvedSlug = opts?.slugOverride ?? getTenantSlug();
  const session = getActiveSession(resolvedSlug, opts?.realmOverride);
  const realm = opts?.realmOverride ?? session?.realm ?? resolveRouteRealm();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (realm) headers['X-Portal-Realm'] = realm;
  if (realm !== 'PLATFORM') {
    const slug = opts?.slugOverride ?? session?.tenantSlug ?? resolvedSlug ?? '';
    if (slug) headers['X-Tenant-Slug'] = slug;
  }
  if (session?.token) {
    headers['Authorization'] = `Bearer ${session.token}`;
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: opts?.signal,
  });

  if (!res.ok) {
    if (res.status === 401 && session?.token && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('el:session-expired'));
    }
    const detail = await parseErrorDetailFromResponse(res, res.statusText || `HTTP ${res.status}`);
    throw new ApiError(res.status, detail);
  }

  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (!ct.includes('text/event-stream') || !res.body) {
    const json = await parseJsonResponseOrThrow<Record<string, unknown>>(res);
    if (json && typeof json === 'object') {
      if (json.voice_meta) {
        onEvent('voice_meta', json);
      } else {
        onEvent('meta', json);
      }
      if (Array.isArray(json.voice_clauses)) {
        for (const pkt of json.voice_clauses) {
          onEvent('audio_clause', (pkt || {}) as Record<string, unknown>);
        }
      } else if (Array.isArray(json.clauses)) {
        json.clauses.forEach((c, idx) => onEvent('clause', { index: idx, text: c }));
      }
      if (json.screen_data) onEvent('screen_block', { data: json.screen_data });
      if (json.pending_action) onEvent('action_proposal', { action: json.pending_action });
      onEvent('done', { assistant_message: json.assistant_message });
    }
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatchBlock = (rawBlock: string) => {
    const lines = rawBlock.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length === 0) return;
    const rawData = dataLines.join('\n');
    try {
      const parsed = JSON.parse(rawData) as Record<string, unknown>;
      onEvent(eventName, parsed);
    } catch {
      onEvent(eventName, { text: rawData });
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let sepIdx = buffer.indexOf('\n\n');
    while (sepIdx !== -1) {
      const block = buffer.slice(0, sepIdx).trim();
      buffer = buffer.slice(sepIdx + 2);
      if (block) dispatchBlock(block);
      sepIdx = buffer.indexOf('\n\n');
    }
  }
  const trailing = buffer.trim();
  if (trailing) {
    dispatchBlock(trailing);
  }
}

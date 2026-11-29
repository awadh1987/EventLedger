import { beginActionProgress } from './action-progress';
const TOKEN_KEY = 'el_access_token';
const ALT_TOKEN_KEY = 'eventledger_token';
const SLUG_KEY = 'el_tenant_slug';
const ALT_SLUG_KEY = 'eventledger_tenant_slug';
const USER_KEY = 'el_auth_user';
const ALT_USER_KEY = 'eventledger_user';
const NATIVE_WS_KEY = 'el_native_workspace';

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
  if (!cfg) {
    localStorage.removeItem(NATIVE_WS_KEY);
    localStorage.removeItem(SLUG_KEY);
    localStorage.removeItem(ALT_SLUG_KEY);
  } else {
    localStorage.setItem(NATIVE_WS_KEY, JSON.stringify(cfg));
    localStorage.setItem(SLUG_KEY, cfg.slug);
    localStorage.setItem(ALT_SLUG_KEY, cfg.slug);
  }
}

export function getApiOrigin(): string {
  const native = getNativeWorkspace();
  if (native?.apiOrigin) return native.apiOrigin.replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '');
  if (typeof window !== 'undefined') {
    const custom = localStorage.getItem('eventledger_api_base_url');
    if (custom) return custom.replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '');
  }
  return (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000')
    .replace(/\/api\/v1\/?$/, '')
    .replace(/\/+$/, '');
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
  const p = pathnameOverride ?? (typeof window !== 'undefined' ? window.location.pathname : '');
  const pathMatch = p.match(/^\/(?:(?:ar|en)\/)?t\/([a-z0-9-]+)/i);
  if (pathMatch?.[1]) return pathMatch[1].toLowerCase();

  if (typeof window === 'undefined') return null;

  const native = getNativeWorkspace();
  if (native?.slug) return native.slug.toLowerCase();

  const host = window.location.hostname.split(':')[0].toLowerCase();
  const rootDomain = (process.env.NEXT_PUBLIC_ROOT_DOMAIN || 'events-ye.services').split(':')[0].toLowerCase();
  if (host.endsWith(`.${rootDomain}`)) {
    const sub = host.slice(0, -(rootDomain.length + 1));
    if (sub && sub !== 'www' && sub !== 'admin' && sub !== 'api') return sub;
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
    try {
      const rawUser = localStorage.getItem(USER_KEY) || localStorage.getItem(ALT_USER_KEY);
      if (rawUser) {
        const parsed = JSON.parse(rawUser) as { user_type?: string };
        if (parsed?.user_type === 'SUPER_ADMIN') {
          return null;
        }
      }
    } catch {
      // ignore storage parse failure
    }
    if (/^\/(?:(?:ar|en)\/)?(?:saas-portal|onboarding)(?:\/|$)/i.test(pathname)) {
      return localStorage.getItem(SLUG_KEY)?.toLowerCase() || localStorage.getItem(ALT_SLUG_KEY)?.toLowerCase() || null;
    }
  }

  const stored = localStorage.getItem(SLUG_KEY) || localStorage.getItem(ALT_SLUG_KEY);
  if (stored) return stored.toLowerCase();

  return process.env.NEXT_PUBLIC_DEFAULT_TENANT_SLUG || null;
}

export function getActiveTenantSlug(): string {
  return getTenantSlug() || '';
}

export function setTenantSlug(slug: string | null): void {
  if (typeof window === 'undefined') return;
  if (slug) {
    const clean = slug.trim().toLowerCase();
    localStorage.setItem(SLUG_KEY, clean);
    localStorage.setItem(ALT_SLUG_KEY, clean);
  } else {
    localStorage.removeItem(SLUG_KEY);
    localStorage.removeItem(ALT_SLUG_KEY);
  }
}

export function getAccessToken(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(TOKEN_KEY) || localStorage.getItem(ALT_TOKEN_KEY);
}

export function setAccessToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(ALT_TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(ALT_TOKEN_KEY);
  }
}

const PROTECTED_APP_PATH_RE =
  /^(?:\/(?:ar|en)(?:\/t\/[a-z0-9-]+)?)?\/(?:erp(?:\/|$)|gate(?:\/|$)|admin(?:\/|$)|portal\/dashboard(?:\/|$)|portal\/events(?:\/|$))/i;

export function isProtectedAppPath(pathname: string): boolean {
  const bare = (pathname || '').split('?')[0].split('#')[0];
  return PROTECTED_APP_PATH_RE.test(bare);
}

export function clearAuthStorage(keepSlug?: string | null): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(ALT_TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
  localStorage.removeItem(ALT_USER_KEY);
  localStorage.removeItem('el_gate_offline_manifest');
  localStorage.removeItem('el_gate_offline_queue');
  localStorage.removeItem('el_client_avatar');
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

export function notifyBackendLogoutBestEffort(): void {
  if (typeof window === 'undefined') return;
  const token = getAccessToken();
  if (!token) return;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  const slug = getTenantSlug();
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
  skipAuth?: boolean;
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
      cleanPath.startsWith('/uploads/')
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

  const slug = explicitSlug ?? opts.slugOverride ?? getTenantSlug();
  if (slug && !headers.has('X-Tenant-Slug')) {
    headers.set('X-Tenant-Slug', slug);
  }

  const token = opts.skipAuth ? null : getAccessToken();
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
    typeof window !== 'undefined' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(__elApiMethod)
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
    let detail: unknown = res.statusText;
    try {
      const json = await res.json();
      detail = json?.detail ?? json;
    } catch {
      // ignore json parse failure
    }
    throw new ApiError(res.status, detail);
  }
  return (await res.json()) as T;
}

export function localizedVenueName(rawName: string | null | undefined, locale: 'ar' | 'en'): string {
  const raw = (rawName || '').trim();
  if (!raw) return '';
  const parts = raw
    .split('|')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length > 1) {
    if (locale === 'ar') {
      const arPart = parts.find((p) => /[\u0600-\u06FF]/.test(p));
      if (arPart) return arPart;
    } else {
      const enPart = parts.find((p) => /[A-Za-z]/.test(p) && !/[\u0600-\u06FF]/.test(p));
      if (enPart) return enPart;
    }
  }
  return raw;
}

export async function downloadAuthorizedFile(path: string, filename: string): Promise<void> {
  const origin = getApiOrigin();
  const headers: Record<string, string> = {};
  const slug = getTenantSlug();
  if (slug) headers['X-Tenant-Slug'] = slug;
  const token = getAccessToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;

  let cleanPath = path.startsWith('/') ? path : `/${path}`;
  if (!cleanPath.startsWith('/api/') && !cleanPath.startsWith('/uploads/') && !cleanPath.startsWith('/media/')) {
    cleanPath = `/api/v1${cleanPath}`;
  }
  const res = await fetch(`${origin}${cleanPath}`, { headers });
  if (!res.ok) {
    let detail: unknown = res.statusText || 'Download failed';
    try {
      const json = await res.json();
      detail = json?.detail ?? json;
    } catch {
      // keep default error
    }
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

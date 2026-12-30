import { getNativeWorkspace, isNativeRuntime } from './api';

export const PROD_ORIGIN = 'https://events-ye.services';

const VIDEO_EXT_RE = /\.(?:mp4|webm|mov|m4v)$/i;
const YOUTUBE_VIMEO_RE = /(?:youtube\.com|youtu\.be|vimeo\.com)/i;
const BROKEN_SCREENSHOT_RE = /^(?:\/)?Screenshot(?:\s+|%20|_)\d{4}-\d{2}/i;
const LOCALHOST_MEDIA_RE = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(\/(?:media|uploads)\/.*)$/i;
const STATIC_ASSET_PREFIXES = ['/images/', '/brand/', '/favicon'];
const LEADING_SLASHLESS_ASSET_RE = /^(?:(?:media|uploads|brand|images)\/.+|favicon\.[a-z0-9]+(?:[?#].*)?)$/i;
const PLATFORM_BRAND_ASSET_PATHS = new Set([
  '/favicon.svg',
  '/brand/eventledger-logo.svg',
  '/brand/eventledger-logo-light.svg',
  '/brand/eventledger-icon-512.png',
  '/brand/eventledger-icon-192.png',
  '/brand/apple-touch-icon.png',
]);

export function normalizeMediaInput(raw?: string | null): string {
  const clean = (raw || '').trim();
  if (!clean || BROKEN_SCREENSHOT_RE.test(clean)) return '';
  if (LEADING_SLASHLESS_ASSET_RE.test(clean)) {
    return `/${clean}`;
  }
  return clean;
}

/**
 * Resolve the remote origin for backend-served /media/ and /uploads/ URLs.
 * In Capacitor/Tauri WebViews where window.location is https://localhost or capacitor://localhost,
 * relative /media/... links would fail unless resolved against the workspace or production API origin.
 */
export function resolveMediaOrigin(): string {
  const native = getNativeWorkspace();
  if (native?.apiOrigin && /^https?:\/\//i.test(native.apiOrigin)) {
    return native.apiOrigin.replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '');
  }

  if (typeof window !== 'undefined') {
    try {
      const custom = localStorage.getItem('eventledger_api_base_url');
      if (custom && /^https?:\/\//i.test(custom)) {
        const cleanCustom = custom.replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '');
        const parsed = new URL(cleanCustom);
        const h = parsed.hostname.toLowerCase();
        const isWebView = isNativeRuntime() || window.location.protocol === 'capacitor:' || window.location.protocol === 'tauri:';
        const isLocalHost = /^(?:localhost|127\.0\.0\.1)$/i.test(window.location.hostname);
        if (
          isWebView ||
          (parsed.protocol === 'https:' && (h === 'events-ye.services' || h.endsWith('.events-ye.services'))) ||
          (isLocalHost && (h === 'localhost' || h === '127.0.0.1'))
        ) {
          return cleanCustom;
        }
      }
    } catch {
      // ignore storage errors
    }

    const host = window.location.hostname.toLowerCase();
    const proto = window.location.protocol.toLowerCase();
    const port = window.location.port;
    const isWebViewLocal =
      isNativeRuntime() ||
      proto === 'capacitor:' ||
      proto === 'tauri:' ||
      (host === 'localhost' && (!port || port === '80' || port === '443'));

    const envUrl = (process.env.NEXT_PUBLIC_API_URL || '').replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '');

    if (isWebViewLocal) {
      if (envUrl && /^https?:\/\//i.test(envUrl) && !/localhost|127\.0\.0\.1/i.test(envUrl)) {
        return envUrl;
      }
      return PROD_ORIGIN;
    }

    if (envUrl && /^https?:\/\//i.test(envUrl) && (!/localhost|127\.0\.0\.1/i.test(envUrl) || host === 'localhost' || host === '127.0.0.1')) {
      return envUrl;
    }

    if (host && host !== 'localhost' && host !== '127.0.0.1') {
      return window.location.origin.replace(/\/+$/, '');
    }

    return 'http://localhost:8000';
  }

  const ssrEnv = (process.env.NEXT_PUBLIC_API_URL || '').replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '');
  return ssrEnv || PROD_ORIGIN;
}

export function isValidMediaReference(raw?: string | null): boolean {
  const clean = normalizeMediaInput(raw);
  if (!clean) return false;
  return (
    clean.startsWith('/') ||
    clean.startsWith('http://') ||
    clean.startsWith('https://') ||
    clean.startsWith('data:image/') ||
    clean.startsWith('blob:')
  );
}

export function classifyMediaType(rawUrl?: string | null, declared?: string | null): 'youtube' | 'video' | 'image' {
  const clean = (rawUrl || '').trim();
  const basePath = clean.toLowerCase().split(/[?#]/, 1)[0];
  if (declared === 'youtube' || YOUTUBE_VIMEO_RE.test(basePath)) {
    return 'youtube';
  }
  if (VIDEO_EXT_RE.test(basePath) || declared === 'video') {
    return 'video';
  }
  return 'image';
}

export function resolveMediaUrl(rawUrl?: string | null, fallback?: string | null): string | null {
  const clean = normalizeMediaInput(rawUrl);
  if (!isValidMediaReference(clean)) {
    return fallback ?? null;
  }

  const origin = resolveMediaOrigin();
  const localhostMatch = clean.match(LOCALHOST_MEDIA_RE);
  if (localhostMatch && origin && !/localhost|127\.0\.0\.1/i.test(origin)) {
    return `${origin}${localhostMatch[1]}`;
  }

  if (clean.startsWith('http://') || clean.startsWith('https://') || clean.startsWith('data:image/') || clean.startsWith('blob:')) {
    return clean;
  }

  if (STATIC_ASSET_PREFIXES.some((prefix) => clean.startsWith(prefix))) {
    return clean;
  }

  const normalizedPath = clean.startsWith('/') ? clean : `/${clean}`;
  if (normalizedPath.startsWith('/media/') || normalizedPath.startsWith('/uploads/')) {
    return `${origin}${normalizedPath}`;
  }

  return `${origin}${normalizedPath}`;
}

export function isPlatformDefaultBrandAsset(url?: string | null): boolean {
  const clean = normalizeMediaInput(url);
  if (!clean) return false;
  let pathOnly = clean.split(/[?#]/, 1)[0].toLowerCase();
  if (pathOnly.startsWith('http://') || pathOnly.startsWith('https://')) {
    try {
      pathOnly = new URL(pathOnly).pathname.toLowerCase();
    } catch {
      return false;
    }
  }
  return PLATFORM_BRAND_ASSET_PATHS.has(pathOnly);
}

export function resolveCustomBrandAssetUrl(rawUrl?: string | null): string | null {
  const clean = normalizeMediaInput(rawUrl);
  if (!clean || isPlatformDefaultBrandAsset(clean)) {
    return null;
  }
  const resolved = resolveMediaUrl(clean);
  if (!resolved || isPlatformDefaultBrandAsset(resolved)) {
    return null;
  }
  return resolved;
}

export function toYoutubeEmbedUrl(url: string): string {
  const ytMatch = url.match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{6,})/);
  if (ytMatch) return `https://www.youtube.com/embed/${ytMatch[1]}`;
  const vimeoMatch = url.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  if (vimeoMatch) return `https://player.vimeo.com/video/${vimeoMatch[1]}`;
  return url;
}

export const ALLOWED_AVATAR_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;
export const ALLOWED_AVATAR_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.gif'] as const;
export const MAX_AVATAR_FILE_BYTES = 5 * 1024 * 1024;

export function validateAvatarFile(file: File, locale: 'ar' | 'en'): { valid: boolean; error?: string } {
  const isRtl = locale === 'ar';
  if (!file || file.size <= 0) {
    return {
      valid: false,
      error: isRtl ? 'ملف الصورة فارغ أو غير صالح.' : 'Selected image file is empty or invalid.',
    };
  }
  if (file.size > MAX_AVATAR_FILE_BYTES) {
    return {
      valid: false,
      error: isRtl
        ? 'حجم الصورة يتجاوز الحد الأقصى المسموح به (5 ميجابايت).'
        : 'Image size exceeds the 5 MB limit.',
    };
  }
  const type = (file.type || '').toLowerCase().split(';', 1)[0].trim();
  const extMatch = (file.name || '').toLowerCase().match(/\.[a-z0-9]+$/);
  const ext = extMatch ? extMatch[0] : '';
  const mimeOk = ALLOWED_AVATAR_MIME_TYPES.includes(type as (typeof ALLOWED_AVATAR_MIME_TYPES)[number]);
  const extOk = !ext || ALLOWED_AVATAR_EXTENSIONS.includes(ext as (typeof ALLOWED_AVATAR_EXTENSIONS)[number]);
  if (!mimeOk || !extOk) {
    return {
      valid: false,
      error: isRtl
        ? 'صيغة الصورة غير مدعومة. الصيغ المسموحة: JPG أو PNG أو WebP أو GIF.'
        : 'Unsupported image format. Please upload JPG, PNG, WebP, or GIF.',
    };
  }
  return { valid: true };
}

export function getUserInitials(fullName?: string | null, fallback = 'U'): string {
  const clean = (fullName || '').trim();
  if (!clean) return fallback;
  if (/[\u0600-\u06FF]/.test(clean)) {
    return clean.charAt(0);
  }
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0].charAt(0)}${words[words.length - 1].charAt(0)}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

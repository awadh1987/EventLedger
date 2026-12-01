'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { usePathname } from 'next/navigation';
import { ThemeProvider as NextThemesProvider } from 'next-themes';
import {
  apiFetch,
  getExplicitTenantSlugFromLocation,
  getTenantSlug,
  isApexOrLocalPlatformHost,
  isNativeRuntime,
  setTenantSlug,
} from '@/lib/api';
import { resolveCustomBrandAssetUrl } from '@/lib/media';
import type { BrandingTokens, PublicTenant } from '@/lib/types';

export interface ThemeTokensState {
  surfaceLight: string;
  surfaceDark: string;
  cardLight: string;
  cardDark: string;
  borderLight: string;
  borderDark: string;
  buttonTextColor: string;
  cardRadius: string;
}

export interface BrandThemePreset {
  id: string;
  labelAr: string;
  labelEn: string;
  primaryColor: string;
  accentColor: string;
  spotlightColor: string;
  defaultTheme: 'LIGHT' | 'DARK' | 'SYSTEM';
  tokens: ThemeTokensState;
}

export const BRAND_THEME_PRESETS: BrandThemePreset[] = [
  {
    id: 'OBSIDIAN_GOLD',
    labelAr: 'السبج الذهبي الفاخر',
    labelEn: 'Obsidian Gold',
    primaryColor: '#D4AF37',
    accentColor: '#0F172A',
    spotlightColor: 'rgba(212, 175, 55, 0.18)',
    defaultTheme: 'DARK',
    tokens: {
      surfaceLight: '#F8FAFC',
      surfaceDark: '#020617',
      cardLight: '#FFFFFF',
      cardDark: '#0F172A',
      borderLight: '#E2E8F0',
      borderDark: '#1E293B',
      buttonTextColor: '#020617',
      cardRadius: '0.75rem',
    },
  },
  {
    id: 'ROYAL_IVORY',
    labelAr: 'العاج الملكي الفاتح',
    labelEn: 'Royal Ivory',
    primaryColor: '#B48327',
    accentColor: '#1E293B',
    spotlightColor: 'rgba(180, 131, 39, 0.14)',
    defaultTheme: 'LIGHT',
    tokens: {
      surfaceLight: '#FAF8F5',
      surfaceDark: '#0C0A09',
      cardLight: '#FFFFFF',
      cardDark: '#1C1917',
      borderLight: '#E7E5E4',
      borderDark: '#292524',
      buttonTextColor: '#FFFFFF',
      cardRadius: '0.875rem',
    },
  },
  {
    id: 'EMERALD_PALACE',
    labelAr: 'قصر الزمرد',
    labelEn: 'Emerald Palace',
    primaryColor: '#10B981',
    accentColor: '#064E3B',
    spotlightColor: 'rgba(16, 185, 129, 0.18)',
    defaultTheme: 'DARK',
    tokens: {
      surfaceLight: '#F0FDF4',
      surfaceDark: '#022C22',
      cardLight: '#FFFFFF',
      cardDark: '#064E3B',
      borderLight: '#D1FAE5',
      borderDark: '#065F46',
      buttonTextColor: '#022C22',
      cardRadius: '0.75rem',
    },
  },
  {
    id: 'SAPPHIRE_EXECUTIVE',
    labelAr: 'الياقوت التنفيذي',
    labelEn: 'Sapphire Executive',
    primaryColor: '#38BDF8',
    accentColor: '#0C4A6E',
    spotlightColor: 'rgba(56, 189, 248, 0.18)',
    defaultTheme: 'DARK',
    tokens: {
      surfaceLight: '#F0F9FF',
      surfaceDark: '#082F49',
      cardLight: '#FFFFFF',
      cardDark: '#0F172A',
      borderLight: '#BAE6FD',
      borderDark: '#1E3A5F',
      buttonTextColor: '#082F49',
      cardRadius: '0.625rem',
    },
  },
  {
    id: 'CRIMSON_VELVET',
    labelAr: 'المخمل القرمزي',
    labelEn: 'Crimson Velvet',
    primaryColor: '#F43F5E',
    accentColor: '#4C0519',
    spotlightColor: 'rgba(244, 63, 94, 0.18)',
    defaultTheme: 'DARK',
    tokens: {
      surfaceLight: '#FFF1F2',
      surfaceDark: '#19040B',
      cardLight: '#FFFFFF',
      cardDark: '#2A0813',
      borderLight: '#FFE4E6',
      borderDark: '#4C0519',
      buttonTextColor: '#FFFFFF',
      cardRadius: '0.875rem',
    },
  },
];

export interface TenantBrandingConfig {
  id: string;
  venueName: string;
  slug: string;
  currency: string;
  taxRate: number;
  logoLightUrl?: string | null;
  logoDarkUrl?: string | null;
  faviconUrl?: string | null;
  ownerAvatarUrl?: string | null;
  primaryColor: string;
  accentColor: string;
  defaultTheme: 'LIGHT' | 'DARK' | 'SYSTEM';
  enableSpotlight: boolean;
  spotlightColor: string;
  themePreset: string;
  tokens: ThemeTokensState;
}

export type BrandingScope = 'PLATFORM' | 'TENANT';

interface TenantBrandingContextValue extends TenantBrandingConfig {
  scope: BrandingScope;
  refreshBranding: () => Promise<void>;
  applyBranding: (next: Partial<TenantBrandingConfig>) => void;
}

export const PLATFORM_TITLE = 'EventLedger — Venue & Conference Enterprise ERP';
export const PLATFORM_FAVICON = '/favicon.svg';
export const PLATFORM_ICON_PNG = '/brand/eventledger-icon-512.png';
export const PLATFORM_APPLE_ICON = '/brand/apple-touch-icon.png';
export const PLATFORM_LOGO = '/brand/eventledger-logo.svg';
export const PLATFORM_LOGO_LIGHT = '/brand/eventledger-logo-light.svg';

function colorToRgbTriplet(rawColor: string, fallback = '212, 175, 55'): string {
  const c = (rawColor || '').trim();
  const hex6 = c.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i);
  if (hex6) {
    return `${parseInt(hex6[1], 16)}, ${parseInt(hex6[2], 16)}, ${parseInt(hex6[3], 16)}`;
  }
  const hex3 = c.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i);
  if (hex3) {
    return `${parseInt(hex3[1] + hex3[1], 16)}, ${parseInt(hex3[2] + hex3[2], 16)}, ${parseInt(hex3[3] + hex3[3], 16)}`;
  }
  const rgbMatch = c.match(/rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i);
  if (rgbMatch) {
    return `${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]}`;
  }
  return fallback;
}

function cleanTenantTabTitle(venueName: string, slug: string): string {
  const parts = (venueName || '')
    .split(/[|—–\-]/)
    .map((p) => p.trim())
    .filter(Boolean);
  const latinPart = parts.find((p) => /[A-Za-z]/.test(p) && !/[\u0600-\u06FF]/.test(p));
  if (latinPart) return latinPart;

  const stripped = (venueName || '')
    .replace(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]+/g, ' ')
    .replace(/[|—–\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (stripped && /[A-Za-z0-9]/.test(stripped)) return stripped;

  const cleanSlug = (slug || '').trim();
  if (cleanSlug) {
    return cleanSlug
      .split('-')
      .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
      .join(' ');
  }
  return 'EventLedger';
}

function inferIconMimeType(iconUrl: string): string {
  const bare = (iconUrl || '').split(/[?#]/, 1)[0].toLowerCase();
  if (bare.endsWith('.svg')) return 'image/svg+xml';
  if (bare.endsWith('.ico')) return 'image/x-icon';
  if (bare.endsWith('.jpg') || bare.endsWith('.jpeg')) return 'image/jpeg';
  if (bare.endsWith('.webp')) return 'image/webp';
  if (bare.endsWith('.gif')) return 'image/gif';
  return 'image/png';
}

interface DesiredIconLink {
  rel: 'icon' | 'shortcut icon' | 'apple-touch-icon';
  href: string;
  type: string;
  sizes?: string;
}

const PLATFORM_ICON_LINKS: DesiredIconLink[] = [
  { rel: 'icon', type: 'image/svg+xml', href: PLATFORM_FAVICON },
  { rel: 'icon', type: 'image/png', sizes: '512x512', href: PLATFORM_ICON_PNG },
  { rel: 'shortcut icon', type: 'image/png', href: PLATFORM_ICON_PNG },
  { rel: 'apple-touch-icon', type: 'image/png', sizes: '180x180', href: PLATFORM_APPLE_ICON },
];

function syncDocumentTitleAndIcons(title: string, customIconUrl: string | null) {
  if (typeof document === 'undefined') return;
  try {
    if (title && document.title !== title) {
      document.title = title;
    }
    if (isNativeRuntime()) return;
    if (!document.head) return;

    const existing = Array.from(
      document.head.querySelectorAll<HTMLLinkElement>(
        "link[rel='icon'], link[rel='shortcut icon'], link[rel='apple-touch-icon']"
      )
    );

    if (customIconUrl) {
      const mime = inferIconMimeType(customIconUrl);
      if (existing.length === 0) {
        const el = document.createElement('link');
        el.rel = 'icon';
        el.setAttribute('data-el-dynamic-icon', 'true');
        el.setAttribute('type', mime);
        el.setAttribute('href', customIconUrl);
        document.head.appendChild(el);
        return;
      }
      for (const el of existing) {
        if (!el.hasAttribute('data-el-orig-href')) {
          el.setAttribute('data-el-orig-href', el.getAttribute('href') || '');
          el.setAttribute('data-el-orig-type', el.getAttribute('type') || '');
          el.setAttribute('data-el-orig-sizes', el.hasAttribute('sizes') ? el.getAttribute('sizes') || '' : '__none__');
        }
        if (el.getAttribute('type') !== mime) el.setAttribute('type', mime);
        if (el.getAttribute('href') !== customIconUrl) el.setAttribute('href', customIconUrl);
        el.removeAttribute('sizes');
      }
      return;
    }

    const injected = Array.from(document.head.querySelectorAll<HTMLLinkElement>("link[data-el-dynamic-icon='true']"));
    for (const el of injected) {
      el.remove();
    }
    for (const el of existing) {
      if (el.hasAttribute('data-el-dynamic-icon')) continue;
      if (el.hasAttribute('data-el-orig-href')) {
        const origHref = el.getAttribute('data-el-orig-href') || '';
        const origType = el.getAttribute('data-el-orig-type') || '';
        const origSizes = el.getAttribute('data-el-orig-sizes') || '__none__';
        if (origHref) el.setAttribute('href', origHref);
        if (origType) el.setAttribute('type', origType);
        else el.removeAttribute('type');
        if (origSizes === '__none__') el.removeAttribute('sizes');
        else el.setAttribute('sizes', origSizes);
        el.removeAttribute('data-el-orig-href');
        el.removeAttribute('data-el-orig-type');
        el.removeAttribute('data-el-orig-sizes');
      }
    }
  } catch {
    // Ignore head DOM sync errors in restricted WebViews
  }
}

const DEFAULT_TOKENS: ThemeTokensState = { ...BRAND_THEME_PRESETS[0].tokens };

export const DEFAULT_BRANDING: TenantBrandingConfig = {
  id: '',
  venueName: 'EventLedger',
  slug: '',
  currency: 'YER',
  taxRate: 5,
  primaryColor: '#D4AF37',
  accentColor: '#0F172A',
  defaultTheme: 'DARK',
  enableSpotlight: true,
  spotlightColor: 'rgba(212, 175, 55, 0.18)',
  logoLightUrl: null,
  logoDarkUrl: null,
  faviconUrl: PLATFORM_FAVICON,
  ownerAvatarUrl: null,
  themePreset: 'OBSIDIAN_GOLD',
  tokens: DEFAULT_TOKENS,
};

const BrandingContext = createContext<TenantBrandingContextValue>({
  ...DEFAULT_BRANDING,
  scope: 'PLATFORM',
  refreshBranding: async () => undefined,
  applyBranding: () => undefined,
});

export function useTenantBranding() {
  return useContext(BrandingContext);
}

/** Root platform routes: /ar, /en, /saas-portal, /onboarding, /admin, /login, /staff-login (with optional locale prefix). */
const PLATFORM_ROOT_RE = /^\/(?:(?:ar|en)\/?|(?:(?:ar|en)\/)?(?:saas-portal|onboarding|admin|login|staff-login)(?:\/.*)?)$/i;
const TENANT_PATH_RE = /^\/(?:ar|en)\/t\/([a-z0-9-]+)/i;

interface PublicTenantBySlug {
  id: string;
  name: string;
  slug: string;
  currency: string;
  tax_rate: number;
  branding: {
    primaryColor?: string;
    accentColor?: string;
    defaultTheme?: string;
    enableSpotlight?: boolean;
    spotlightColor?: string;
    themePreset?: string;
    tokens?: Partial<BrandingTokens>;
    ownerAvatarUrl?: string | null;
    logoLightUrl?: string | null;
    logoDarkUrl?: string | null;
    faviconUrl?: string | null;
  };
}

function normalizeTheme(v: string | undefined): 'LIGHT' | 'DARK' | 'SYSTEM' {
  return v === 'LIGHT' || v === 'DARK' || v === 'SYSTEM' ? v : 'SYSTEM';
}

function toTokensState(raw?: Partial<BrandingTokens> | null): ThemeTokensState {
  return {
    surfaceLight: raw?.surface_light || DEFAULT_TOKENS.surfaceLight,
    surfaceDark: raw?.surface_dark || DEFAULT_TOKENS.surfaceDark,
    cardLight: raw?.card_light || DEFAULT_TOKENS.cardLight,
    cardDark: raw?.card_dark || DEFAULT_TOKENS.cardDark,
    borderLight: raw?.border_light || DEFAULT_TOKENS.borderLight,
    borderDark: raw?.border_dark || DEFAULT_TOKENS.borderDark,
    buttonTextColor: raw?.button_text_color || DEFAULT_TOKENS.buttonTextColor,
    cardRadius: raw?.card_radius || DEFAULT_TOKENS.cardRadius,
  };
}

export function ThemeBrandingProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || '/';
  const [config, setConfig] = useState<TenantBrandingConfig>(DEFAULT_BRANDING);
  const [mounted, setMounted] = useState(false);
  const [locationRevision, setLocationRevision] = useState(0);

  useEffect(() => {
    setMounted(true);
    const bump = () => setLocationRevision((n) => n + 1);
    window.addEventListener('popstate', bump);
    window.addEventListener('el:navchange', bump);
    window.addEventListener('el:tenant-slug-changed', bump);
    return () => {
      window.removeEventListener('popstate', bump);
      window.removeEventListener('el:navchange', bump);
      window.removeEventListener('el:tenant-slug-changed', bump);
    };
  }, []);

  const effectivePath = useMemo(() => {
    if (mounted && typeof window !== 'undefined') {
      const winPath = window.location.pathname || '/';
      if (/^\/(?:(?:ar|en)\/)?t\/[a-z0-9-]+/i.test(winPath)) {
        return winPath;
      }
    }
    return pathname;
  }, [mounted, pathname, locationRevision]);

  const isAdminRouteOrHost = useMemo(() => {
    if (/^\/(?:(?:ar|en)\/)?admin(?:\/|$)/i.test(effectivePath)) return true;
    if (!mounted || typeof window === 'undefined') return false;
    const host = window.location.hostname.split(':')[0].toLowerCase();
    const rootDomain = (process.env.NEXT_PUBLIC_ROOT_DOMAIN || 'events-ye.services').split(':')[0].toLowerCase();
    return host === `admin.${rootDomain}` || host.startsWith('admin.');
  }, [effectivePath, mounted, locationRevision]);

  const explicitSlug = mounted || /^\/(?:(?:ar|en)\/)?t\/([a-z0-9-]+)/i.test(effectivePath)
    ? getExplicitTenantSlugFromLocation(effectivePath)
    : null;
  const tenantSlugFromPath = effectivePath.match(TENANT_PATH_RE)?.[1]?.toLowerCase() ?? null;
  const resolvedExplicitSlug = explicitSlug ?? tenantSlugFromPath;
  const isCustomDomainHost =
    mounted && !isAdminRouteOrHost && !resolvedExplicitSlug && !isApexOrLocalPlatformHost();
  const isPlatformRoot =
    isAdminRouteOrHost ||
    (!resolvedExplicitSlug && !isCustomDomainHost && isApexOrLocalPlatformHost() && PLATFORM_ROOT_RE.test(effectivePath));
  const storedSlug =
    mounted && !isPlatformRoot && !resolvedExplicitSlug && !isCustomDomainHost ? getTenantSlug() : null;
  const scope: BrandingScope =
    !isPlatformRoot && Boolean(resolvedExplicitSlug || (isCustomDomainHost && config.id) || storedSlug || config.id)
      ? 'TENANT'
      : 'PLATFORM';

  const loadBranding = useCallback(
    async (signal?: AbortSignal) => {
      if (isPlatformRoot) {
        setConfig(DEFAULT_BRANDING);
        return;
      }
      try {
        if (resolvedExplicitSlug) {
          const data = await apiFetch<PublicTenantBySlug>(
            `/api/v1/public/tenants/${resolvedExplicitSlug}`,
            { skipAuth: true, signal },
            resolvedExplicitSlug
          );
          if (signal?.aborted) return;
          const b = data?.branding ?? ({} as Partial<PublicTenant['branding']>);
          setConfig({
            id: data.id,
            venueName: data.name,
            slug: data.slug,
            currency: data.currency,
            taxRate: data.tax_rate,
            primaryColor: b.primaryColor || DEFAULT_BRANDING.primaryColor,
            accentColor: b.accentColor || DEFAULT_BRANDING.accentColor,
            spotlightColor: b.spotlightColor || DEFAULT_BRANDING.spotlightColor,
            defaultTheme: normalizeTheme(b.defaultTheme),
            enableSpotlight: b.enableSpotlight ?? true,
            logoLightUrl: resolveCustomBrandAssetUrl(b.logoLightUrl),
            logoDarkUrl: resolveCustomBrandAssetUrl(b.logoDarkUrl),
            faviconUrl: resolveCustomBrandAssetUrl(b.faviconUrl) || PLATFORM_FAVICON,
            ownerAvatarUrl: resolveCustomBrandAssetUrl(b.ownerAvatarUrl),
            themePreset: b.themePreset || b.tokens?.theme_preset || 'OBSIDIAN_GOLD',
            tokens: toTokensState(b.tokens),
          });
          return;
        }
        if (isCustomDomainHost) {
          const data = await apiFetch<PublicTenant>('/api/v1/public/tenant', { skipAuth: true, signal });
          if (signal?.aborted) return;
          if (data.slug) {
            setTenantSlug(data.slug);
          }
          const b = data?.branding ?? ({} as Partial<PublicTenant['branding']>);
          setConfig({
            id: data.id,
            venueName: data.name,
            slug: data.slug,
            currency: data.currency,
            taxRate: data.tax_rate,
            primaryColor: b.primary_color || DEFAULT_BRANDING.primaryColor,
            accentColor: b.accent_color || DEFAULT_BRANDING.accentColor,
            spotlightColor: b.spotlight_color || DEFAULT_BRANDING.spotlightColor,
            defaultTheme: normalizeTheme(b.default_theme),
            enableSpotlight: b.enable_spotlight ?? true,
            logoLightUrl: resolveCustomBrandAssetUrl(b.logo_light_url),
            logoDarkUrl: resolveCustomBrandAssetUrl(b.logo_dark_url),
            faviconUrl: resolveCustomBrandAssetUrl(b.favicon_url) || PLATFORM_FAVICON,
            ownerAvatarUrl: resolveCustomBrandAssetUrl(b.owner_avatar_url),
            themePreset: b.theme_preset || b.tokens?.theme_preset || 'OBSIDIAN_GOLD',
            tokens: toTokensState(b.tokens),
          });
          return;
        }
        if (storedSlug) {
          const data = await apiFetch<PublicTenantBySlug>(
            `/api/v1/public/tenants/${storedSlug}`,
            { skipAuth: true, signal },
            storedSlug
          );
          if (signal?.aborted) return;
          const b = data.branding ?? {};
          setConfig({
            id: data.id,
            venueName: data.name,
            slug: data.slug,
            currency: data.currency,
            taxRate: data.tax_rate,
            primaryColor: b.primaryColor || DEFAULT_BRANDING.primaryColor,
            accentColor: b.accentColor || DEFAULT_BRANDING.accentColor,
            spotlightColor: b.spotlightColor || DEFAULT_BRANDING.spotlightColor,
            defaultTheme: normalizeTheme(b.defaultTheme),
            enableSpotlight: b.enableSpotlight ?? true,
            logoLightUrl: resolveCustomBrandAssetUrl(b.logoLightUrl),
            logoDarkUrl: resolveCustomBrandAssetUrl(b.logoDarkUrl),
            faviconUrl: resolveCustomBrandAssetUrl(b.faviconUrl) || PLATFORM_FAVICON,
            ownerAvatarUrl: resolveCustomBrandAssetUrl(b.ownerAvatarUrl),
            themePreset: b.themePreset || b.tokens?.theme_preset || 'OBSIDIAN_GOLD',
            tokens: toTokensState(b.tokens),
          });
          return;
        }
        setConfig(DEFAULT_BRANDING);
      } catch {
        if (signal?.aborted) return;
        setConfig(DEFAULT_BRANDING);
      }
    },
    [isCustomDomainHost, isPlatformRoot, resolvedExplicitSlug, storedSlug]
  );

  const refreshBranding = useCallback(async () => {
    await loadBranding();
  }, [loadBranding]);

  const applyBranding = useCallback((next: Partial<TenantBrandingConfig>) => {
    setConfig((prev) => ({
      ...prev,
      ...next,
      logoLightUrl:
        next.logoLightUrl !== undefined ? resolveCustomBrandAssetUrl(next.logoLightUrl) : prev.logoLightUrl,
      logoDarkUrl:
        next.logoDarkUrl !== undefined ? resolveCustomBrandAssetUrl(next.logoDarkUrl) : prev.logoDarkUrl,
      faviconUrl:
        next.faviconUrl !== undefined
          ? resolveCustomBrandAssetUrl(next.faviconUrl) || PLATFORM_FAVICON
          : prev.faviconUrl,
      ownerAvatarUrl:
        next.ownerAvatarUrl !== undefined ? resolveCustomBrandAssetUrl(next.ownerAvatarUrl) : prev.ownerAvatarUrl,
      tokens: next.tokens ? { ...prev.tokens, ...next.tokens } : prev.tokens,
    }));
  }, []);

  useEffect(() => {
    if (!mounted) return;
    if (isPlatformRoot) {
      setConfig(DEFAULT_BRANDING);
      return;
    }
    const ctrl = new AbortController();
    loadBranding(ctrl.signal);
    return () => ctrl.abort();
  }, [effectivePath, isPlatformRoot, loadBranding, mounted]);

  useEffect(() => {
    try {
      const root = document.documentElement;
      const tok = config.tokens || DEFAULT_TOKENS;
      root.style.setProperty('--brand-primary', config.primaryColor || DEFAULT_BRANDING.primaryColor);
      root.style.setProperty('--brand-primary-rgb', colorToRgbTriplet(config.primaryColor));
      root.style.setProperty('--brand-accent', config.accentColor || DEFAULT_BRANDING.accentColor);
      root.style.setProperty('--brand-glow', config.spotlightColor || DEFAULT_BRANDING.spotlightColor);
      root.style.setProperty('--brand-btn-text', tok.buttonTextColor);
      root.style.setProperty('--brand-radius', tok.cardRadius);
      root.style.setProperty('--brand-surface-light', tok.surfaceLight);
      root.style.setProperty('--brand-surface-dark', tok.surfaceDark);
      root.style.setProperty('--brand-card-light', tok.cardLight);
      root.style.setProperty('--brand-card-dark', tok.cardDark);
      root.style.setProperty('--brand-border-light', tok.borderLight);
      root.style.setProperty('--brand-border-dark', tok.borderDark);
    } catch {
      // ignore CSS custom property write errors
    }

    const isTenantBrand = scope === 'TENANT' && Boolean(config.id);
    const targetTitle = isTenantBrand ? cleanTenantTabTitle(config.venueName, config.slug) : PLATFORM_TITLE;
    const customTenantIcon = isTenantBrand
      ? resolveCustomBrandAssetUrl(config.faviconUrl) ||
        resolveCustomBrandAssetUrl(config.logoLightUrl) ||
        resolveCustomBrandAssetUrl(config.logoDarkUrl)
      : null;

    syncDocumentTitleAndIcons(targetTitle, customTenantIcon);
    const tId = window.setTimeout(() => syncDocumentTitleAndIcons(targetTitle, customTenantIcon), 60);
    return () => window.clearTimeout(tId);
  }, [config, effectivePath, scope]);

  const value = useMemo<TenantBrandingContextValue>(
    () => ({ ...config, scope, refreshBranding, applyBranding }),
    [config, scope, refreshBranding, applyBranding]
  );

  return (
    <BrandingContext.Provider value={value}>
      <NextThemesProvider attribute="class" defaultTheme={(config.defaultTheme || 'DARK').toLowerCase()} enableSystem>
        {children}
      </NextThemesProvider>
    </BrandingContext.Provider>
  );
}

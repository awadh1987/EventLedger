'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  apiFetch,
  clearAuthStorage,
  getAccessToken,
  getActiveTenantSlug,
  isNativeBuild,
  isProtectedAppPath,
  notifyBackendLogoutBestEffort,
  setAccessToken,
  setTenantSlug,
  tenantPath,
} from '@/lib/api';
import type { AuthUser } from '@/lib/types';

const KNOWN_SLUGS_KEY = 'el_known_slugs';
const USER_CACHE_KEY = 'el_auth_user';

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  isAuthenticated: boolean;
  tenantSlug: string;
  knownSlugs: string[];
  switchWorkspace: (nextSlug: string, locale?: string) => void;
  refreshUser: () => Promise<void>;
  setSession: (token: string, user: AuthUser, slug?: string) => void;
  loginSession: (token: string, user: AuthUser, slug?: string) => void;
  logout: (redirectLocale?: string) => void;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  loading: true,
  isAuthenticated: false,
  tenantSlug: '',
  knownSlugs: [],
  switchWorkspace: () => undefined,
  refreshUser: async () => undefined,
  setSession: () => undefined,
  loginSession: () => undefined,
  logout: () => undefined,
});

export function useAuth() {
  return useContext(AuthContext);
}

export function useAuthSession() {
  return useContext(AuthContext);
}

function loadKnownSlugs(currentSlug: string): string[] {
  if (typeof window === 'undefined') return currentSlug ? [currentSlug] : [];
  try {
    const raw = localStorage.getItem(KNOWN_SLUGS_KEY);
    const parsed = raw ? (JSON.parse(raw) as string[]) : [];
    const merged = Array.from(new Set([...parsed, currentSlug].filter(Boolean)));
    localStorage.setItem(KNOWN_SLUGS_KEY, JSON.stringify(merged));
    return merged;
  } catch {
    return currentSlug ? [currentSlug] : [];
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || '/ar';
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [tenantSlug, setTenantSlugState] = useState('');
  const [knownSlugs, setKnownSlugs] = useState<string[]>([]);

  useEffect(() => {
    const pathMatch = pathname.match(/^\/(?:(?:ar|en)\/)?t\/([a-z0-9-]+)/i);
    if (pathMatch?.[1]) {
      const pathSlug = pathMatch[1].toLowerCase();
      setTenantSlug(pathSlug);
      setTenantSlugState(pathSlug);
      setKnownSlugs(loadKnownSlugs(pathSlug));
    } else {
      const active = getActiveTenantSlug();
      setTenantSlugState(active);
      setKnownSlugs(loadKnownSlugs(active));
    }
  }, [pathname]);

  const refreshUser = useCallback(async () => {
    const token = getAccessToken();
    if (!token) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      const me = await apiFetch<AuthUser>('/api/v1/auth/me');
      setUser(me);
      const hasPathSlug = /^\/(?:(?:ar|en)\/)?t\/([a-z0-9-]+)/i.test(pathname);
      if (me.tenant_slug && !hasPathSlug) {
        setTenantSlug(me.tenant_slug);
        setTenantSlugState(me.tenant_slug);
      }
      if (typeof window !== 'undefined') {
        localStorage.setItem(USER_CACHE_KEY, JSON.stringify(me));
      }
    } catch {
      setAccessToken(null);
      if (typeof window !== 'undefined') {
        localStorage.removeItem(USER_CACHE_KEY);
      }
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, [pathname]);

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  const setSession = useCallback((token: string, nextUser: AuthUser, slug?: string) => {
    setAccessToken(token);
    if (slug) {
      const clean = slug.trim().toLowerCase();
      setTenantSlug(clean);
      setTenantSlugState(clean);
      setKnownSlugs(loadKnownSlugs(clean));
    }
    if (typeof window !== 'undefined') {
      localStorage.setItem(USER_CACHE_KEY, JSON.stringify(nextUser));
    }
    setUser(nextUser);
  }, [pathname]);

  const switchWorkspace = useCallback(
    (nextSlug: string, locale?: string) => {
      const clean = nextSlug.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
      if (!clean) return;
      setTenantSlug(clean);
      setTenantSlugState(clean);
      setKnownSlugs(loadKnownSlugs(clean));

      const detectedLocale = locale || pathname.match(/^\/(ar|en)(?=\/|$)/)?.[1] || 'ar';
      if (isNativeBuild()) {
        router.push(`/${detectedLocale}/venue`);
        return;
      }
      const hasTenantPrefix = /^\/(ar|en)\/t\/[a-z0-9-]+(\/.*)?$/i.test(pathname);
      if (hasTenantPrefix) {
        const nextPath = pathname.replace(/^\/(ar|en)\/t\/[a-z0-9-]+/i, `/${detectedLocale}/t/${clean}`);
        router.push(nextPath);
      } else {
        router.push(`/${detectedLocale}/t/${clean}/venue`);
      }
    },
    [pathname, router]
  );

  const logout = useCallback(
    (redirectLocale?: string) => {
      const currentPath = typeof window !== 'undefined' ? window.location.pathname : pathname;
      const detectedLocale = (redirectLocale || currentPath.match(/^\/(ar|en)(?=\/|$)/)?.[1] || 'ar') as
        | 'ar'
        | 'en';
      const isAdminPath = /^\/(?:ar|en)\/admin(?:\/|$)/i.test(currentPath);
      const pathSlug =
        currentPath.match(/^\/(?:(?:ar|en)\/)?t\/([a-z0-9-]+)/i)?.[1]?.toLowerCase() ||
        (!isAdminPath ? tenantSlug : '') ||
        '';
      const wasStaffOrSuper =
        user?.user_type === 'INTERNAL_STAFF' || user?.user_type === 'SUPER_ADMIN';

      notifyBackendLogoutBestEffort();
      clearAuthStorage(!isAdminPath && pathSlug ? pathSlug : null);
      setUser(null);
      setLoading(false);

      let target: string;
      if (!isAdminPath && pathSlug) {
        setTenantSlugState(pathSlug);
        target = tenantPath(detectedLocale, pathSlug, '/venue');
      } else if (isAdminPath || wasStaffOrSuper) {
        setTenantSlugState('');
        target = `/${detectedLocale}/staff-login`;
      } else {
        setTenantSlugState('');
        target = `/${detectedLocale}/login`;
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('el:logout', { detail: { target } }));
        try {
          window.history.replaceState(null, '', target);
        } catch {
          // ignore history replace restrictions
        }
      }
      router.replace(target);
    },
    [pathname, router, tenantSlug, user?.user_type]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const resolveLoginForPath = (p: string): string => {
      const loc = p.match(/^\/(ar|en)(?=\/|$)/)?.[1] || 'ar';
      const slugMatch = p.match(/^\/(?:(?:ar|en)\/)?t\/([a-z0-9-]+)/i)?.[1]?.toLowerCase() || '';
      const rel = p.replace(/^\/(?:ar|en)(?:\/t\/[a-z0-9-]+)?/i, '') || '/';
      if (rel.startsWith('/admin')) return `/${loc}/staff-login`;
      if (rel.startsWith('/erp') || rel.startsWith('/gate')) return tenantPath(loc, slugMatch, '/staff-login');
      return tenantPath(loc, slugMatch, '/portal/login');
    };

    const handleExpired = () => {
      const p = window.location.pathname || pathname;
      const slugMatch = p.match(/^\/(?:(?:ar|en)\/)?t\/([a-z0-9-]+)/i)?.[1]?.toLowerCase() || null;
      clearAuthStorage(slugMatch);
      setUser(null);
      setLoading(false);
      if (isProtectedAppPath(p)) {
        const dest = resolveLoginForPath(p);
        window.dispatchEvent(new CustomEvent('el:logout', { detail: { target: dest } }));
        router.replace(dest);
      }
    };

    const handleStorage = (e: StorageEvent) => {
      if (e.key === 'el_access_token' && !e.newValue) {
        setUser(null);
        setLoading(false);
        const p = window.location.pathname || pathname;
        if (isProtectedAppPath(p)) {
          router.replace(resolveLoginForPath(p));
        }
      }
    };

    const handlePageShow = (e: PageTransitionEvent) => {
      const p = window.location.pathname || pathname;
      if (e.persisted && !getAccessToken() && isProtectedAppPath(p)) {
        window.location.replace(resolveLoginForPath(p));
      }
    };

    window.addEventListener('el:session-expired', handleExpired);
    window.addEventListener('storage', handleStorage);
    window.addEventListener('pageshow', handlePageShow);
    return () => {
      window.removeEventListener('el:session-expired', handleExpired);
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [pathname, router]);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isAuthenticated: Boolean(user),
        tenantSlug,
        knownSlugs,
        switchWorkspace,
        refreshUser,
        setSession,
        loginSession: setSession,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

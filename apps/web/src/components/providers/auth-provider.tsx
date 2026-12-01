'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  apiFetch,
  clearAuthStorage,
  deriveUserRealm,
  getActiveSession,
  getActiveTenantSlug,
  getExplicitTenantSlugFromLocation,
  isNativeBuild,
  isNativeRuntime,
  isProtectedAppPath,
  notifyBackendLogoutBestEffort,
  resolveRouteRealm,
  setAccessToken,
  setTenantSlug,
  tenantPath,
  writePartitionedSession,
} from '@/lib/api';
import type { AuthUser, PortalRealm } from '@/lib/types';

const KNOWN_SLUGS_KEY = 'el_known_slugs';

interface AuthContextValue {
  user: AuthUser | null;
  realm: PortalRealm | null;
  loading: boolean;
  isAuthenticated: boolean;
  tenantSlug: string;
  knownSlugs: string[];
  switchWorkspace: (nextSlug: string, locale?: string) => void;
  refreshUser: () => Promise<void>;
  setSession: (token: string, user: AuthUser, slug?: string) => void;
  loginSession: (token: string, user: AuthUser, slug?: string) => void;
  updateUserSnapshot: (patch: Partial<AuthUser>) => void;
  logout: (redirectLocale?: string) => void;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  realm: null,
  loading: true,
  isAuthenticated: false,
  tenantSlug: '',
  knownSlugs: [],
  switchWorkspace: () => undefined,
  refreshUser: async () => undefined,
  setSession: () => undefined,
  loginSession: () => undefined,
  updateUserSnapshot: () => undefined,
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
  const [realm, setRealm] = useState<PortalRealm | null>(null);
  const [loading, setLoading] = useState(true);
  const [tenantSlug, setTenantSlugState] = useState('');
  const [knownSlugs, setKnownSlugs] = useState<string[]>([]);

  useEffect(() => {
    const explicitSlug = getExplicitTenantSlugFromLocation(pathname);
    if (explicitSlug) {
      setTenantSlug(explicitSlug);
      setTenantSlugState(explicitSlug);
      setKnownSlugs(loadKnownSlugs(explicitSlug));
    } else if (/^\/(?:(?:ar|en)\/)?admin(?:\/|$)/i.test(pathname)) {
      setTenantSlugState('');
    } else {
      const active = getActiveTenantSlug();
      setTenantSlugState(active);
      setKnownSlugs(loadKnownSlugs(active));
    }
  }, [pathname]);

  const refreshUser = useCallback(async () => {
    const explicitSlug = getExplicitTenantSlugFromLocation(pathname);
    const session = getActiveSession(explicitSlug, undefined, pathname);
    if (!session?.token) {
      setUser(null);
      setRealm(resolveRouteRealm(pathname));
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const me = await apiFetch<AuthUser>(
        '/api/v1/auth/me',
        { realmOverride: session.realm },
        session.realm === 'PLATFORM' ? undefined : session.tenantSlug || explicitSlug || undefined
      );
      const effectiveRealm = deriveUserRealm(me);
      const enrichedUser: AuthUser = { ...me, realm: effectiveRealm };
      writePartitionedSession(session.token, enrichedUser, session.tenantSlug || me.tenant_slug);
      setUser(enrichedUser);
      setRealm(effectiveRealm);

      const hasPathSlug = Boolean(explicitSlug);
      if (enrichedUser.tenant_slug && !hasPathSlug && effectiveRealm !== 'PLATFORM') {
        setTenantSlug(enrichedUser.tenant_slug);
        setTenantSlugState(enrichedUser.tenant_slug);
      }
    } catch {
      setAccessToken(null, null, session.tenantSlug || explicitSlug || null, session.realm);
      setUser(null);
      setRealm(resolveRouteRealm(pathname));
    } finally {
      setLoading(false);
    }
  }, [pathname]);

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  const setSession = useCallback(
    (token: string, nextUser: AuthUser, slug?: string) => {
      const saved = writePartitionedSession(token, nextUser, slug);
      if (saved.tenantSlug) {
        setTenantSlugState(saved.tenantSlug);
        setKnownSlugs(loadKnownSlugs(saved.tenantSlug));
      } else if (saved.realm === 'PLATFORM') {
        setTenantSlugState('');
      }
      setUser(saved.user);
      setRealm(saved.realm);
      setLoading(false);
    },
    []
  );

  const updateUserSnapshot = useCallback(
    (patch: Partial<AuthUser>) => {
      setUser((prev) => {
        if (!prev) return prev;
        const nextRealm = deriveUserRealm({ ...prev, ...patch });
        const nextUser: AuthUser = { ...prev, ...patch, realm: nextRealm };
        const explicitSlug =
          typeof window !== 'undefined' ? getExplicitTenantSlugFromLocation(pathname) : null;
        const session = getActiveSession(explicitSlug || nextUser.tenant_slug, nextRealm, pathname);
        if (session?.token) {
          writePartitionedSession(session.token, nextUser, session.tenantSlug || nextUser.tenant_slug);
        }
        return nextUser;
      });
    },
    [pathname]
  );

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
      const detectedLocale = (redirectLocale || currentPath.match(/^\/(ar|en)(?=\/|$)/)?.[1] || 'ar') as 'ar' | 'en';
      const rel = currentPath.replace(/^\/(?:ar|en)(?:\/t\/[a-z0-9-]+)?/i, '') || '/';
      const isAdminPath = rel.startsWith('/admin');
      const isPortalPath = rel.startsWith('/portal');
      const isErpOrGate = rel.startsWith('/erp') || rel.startsWith('/gate');

      const pathSlug =
        getExplicitTenantSlugFromLocation(currentPath) || (!isAdminPath ? user?.tenant_slug || tenantSlug : '') || '';
      const activeRealm = realm ?? (user ? deriveUserRealm(user) : resolveRouteRealm(currentPath));

      notifyBackendLogoutBestEffort(pathSlug || null, activeRealm);
      clearAuthStorage(!isAdminPath && pathSlug ? pathSlug : null, {
        realm: activeRealm,
        targetSlug: pathSlug || null,
      });
      setUser(null);
      setRealm(resolveRouteRealm(currentPath));
      setLoading(false);

      let target: string;
      if (isAdminPath || activeRealm === 'PLATFORM') {
        setTenantSlugState('');
        target = `/${detectedLocale}/staff-login`;
      } else if (isErpOrGate || activeRealm === 'STAFF') {
        target = pathSlug ? tenantPath(detectedLocale, pathSlug, '/staff-login') : `/${detectedLocale}/staff-login`;
      } else if (isPortalPath || activeRealm === 'CLIENT') {
        target = pathSlug ? tenantPath(detectedLocale, pathSlug, '/portal/login') : `/${detectedLocale}/login`;
      } else if (pathSlug) {
        setTenantSlugState(pathSlug);
        target = tenantPath(detectedLocale, pathSlug, '/venue');
      } else {
        setTenantSlugState('');
        target = `/${detectedLocale}`;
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
    [pathname, realm, router, tenantSlug, user]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const resolveLoginForPath = (p: string): string => {
      const loc = p.match(/^\/(ar|en)(?=\/|$)/)?.[1] || 'ar';
      const slugMatch = getExplicitTenantSlugFromLocation(p) || '';
      const rel = p.replace(/^\/(?:ar|en)(?:\/t\/[a-z0-9-]+)?/i, '') || '/';
      if (rel.startsWith('/admin')) return `/${loc}/staff-login?next=${encodeURIComponent(`/${loc}/admin`)}`;
      if (rel.startsWith('/erp') || rel.startsWith('/gate')) return tenantPath(loc, slugMatch, '/staff-login');
      return tenantPath(loc, slugMatch, '/portal/login');
    };

    const handleExpired = () => {
      const p = window.location.pathname || pathname;
      const slugMatch = getExplicitTenantSlugFromLocation(p);
      const rRealm = resolveRouteRealm(p);
      clearAuthStorage(slugMatch, { realm: rRealm, targetSlug: slugMatch });
      setUser(null);
      setLoading(false);
      if (isProtectedAppPath(p)) {
        const dest = resolveLoginForPath(p);
        window.dispatchEvent(new CustomEvent('el:logout', { detail: { target: dest } }));
        router.replace(dest);
      }
    };

    const handleStorage = (e: StorageEvent) => {
      if ((e.key?.startsWith('el_session:') || e.key === 'el_access_token') && !e.newValue) {
        const p = window.location.pathname || pathname;
        const active = getActiveSession(getExplicitTenantSlugFromLocation(p), undefined, p);
        if (!active) {
          setUser(null);
          setLoading(false);
          if (isProtectedAppPath(p)) {
            router.replace(resolveLoginForPath(p));
          }
        }
      }
    };

    const handlePageShow = (e: PageTransitionEvent) => {
      const p = window.location.pathname || pathname;
      const active = getActiveSession(getExplicitTenantSlugFromLocation(p), undefined, p);
      if (e.persisted && !active && isProtectedAppPath(p)) {
        const dest = resolveLoginForPath(p);
        if (isNativeRuntime()) {
          router.replace(dest);
        } else {
          window.location.replace(dest);
        }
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
        realm,
        loading,
        isAuthenticated: Boolean(user),
        tenantSlug,
        knownSlugs,
        switchWorkspace,
        refreshUser,
        setSession,
        loginSession: setSession,
        updateUserSnapshot,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

'use client';

import React, { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useAuthSession } from '@/components/providers/auth-provider';
import { useTenantBranding } from '@/components/providers/theme-branding-provider';
import { BackButton } from '@/components/ui/BackButton';
import { localizedVenueName, tenantPath } from '@/lib/api';
import { resolveTenantSlug } from '@/lib/tenant-slug';

type Props = {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
};

/**
 * Shared inner workspace page container. Navigation sidebar is provided by
 * WorkspaceSidebar in [locale]/layout.tsx so pages avoid duplicate sidebars.
 */
export default function ErpWorkspaceShell({ title, subtitle, children }: Props) {
  const pathname = usePathname() || '';
  const router = useRouter();
  const branding = useTenantBranding();
  const { user, realm, loading, tenantSlug } = useAuthSession();

  const locale: 'ar' | 'en' = pathname.startsWith('/en') ? 'en' : 'ar';
  const isRtl = locale === 'ar';
  const slugMatch = pathname.match(/\/t\/([^/]+)/);
  const slug = slugMatch?.[1]?.toLowerCase() || tenantSlug || resolveTenantSlug();
  const venueName = localizedVenueName(branding.venueName, locale) || slug;
  const authorized = Boolean(
    user &&
      realm === 'STAFF' &&
      user.user_type === 'INTERNAL_STAFF' &&
      (!slug || !user.tenant_slug || user.tenant_slug === slug)
  );

  useEffect(() => {
    if (loading || authorized) return;
    const nextUrl = encodeURIComponent(pathname || tenantPath(locale, slug, '/erp/dashboard'));
    router.replace(`${tenantPath(locale, slug, '/staff-login')}?next=${nextUrl}`);
  }, [authorized, loading, locale, pathname, router, slug]);

  if (loading || !authorized) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--surface-bg)] px-4 text-xs text-slate-500" dir={isRtl ? 'rtl' : 'ltr'}>
        {isRtl ? 'جاري التحقق من صلاحيات جلسة نظام القاعة...' : 'Verifying venue staff session...'}
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full max-w-full min-w-0 overflow-x-clip bg-[var(--surface-bg)] text-slate-900 dark:text-slate-100" dir={isRtl ? 'rtl' : 'ltr'}>
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        <main className="min-w-0 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4 dark:border-slate-800">
            <div className="min-w-0 space-y-1 text-start">
              {venueName && (
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  {venueName} {slug ? `· /${slug}` : ''}
                </div>
              )}
              <h1 className="text-xl font-bold text-[var(--brand-primary,#D4AF37)] sm:text-2xl">{title}</h1>
              {subtitle && <p className="text-xs text-slate-600 dark:text-slate-400 sm:text-sm">{subtitle}</p>}
            </div>
            <BackButton locale={locale} compact />
          </div>

          <div className="space-y-6">{children}</div>
        </main>
      </div>
    </div>
  );
}

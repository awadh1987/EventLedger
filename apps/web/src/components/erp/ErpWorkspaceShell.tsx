'use client';

import React from 'react';
import { usePathname } from 'next/navigation';
import { useTenantBranding } from '@/components/providers/theme-branding-provider';
import { BackButton } from '@/components/ui/BackButton';
import { localizedVenueName } from '@/lib/api';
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
  const branding = useTenantBranding();

  const locale: 'ar' | 'en' = pathname.startsWith('/en') ? 'en' : 'ar';
  const isRtl = locale === 'ar';
  const slugMatch = pathname.match(/\/t\/([^/]+)/);
  const slug = slugMatch?.[1]?.toLowerCase() || resolveTenantSlug();
  const venueName = localizedVenueName(branding.venueName, locale) || slug;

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

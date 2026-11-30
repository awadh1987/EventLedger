'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, Building2, LayoutDashboard, ShieldCheck, Sparkles, Store } from 'lucide-react';
import { useAuthSession } from '@/components/providers/auth-provider';
import { SpotlightCard, SpotlightHeading } from '@/components/ui/spotlight-elements';
import { apiFetch, hasSessionForContext, localizedVenueCity, localizedVenueName, tenantPath } from '@/lib/api';

interface PublicTenantCardItem {
  id: string;
  name: string;
  slug: string;
  currency: string;
  city_ar?: string | null;
  city_en?: string | null;
  halls_count: number;
}

const FALLBACK_TENANTS: PublicTenantCardItem[] = [
  {
    id: 'fallback-qasralomara',
    name: 'قصر الأمراء للمؤتمرات والمناسبات | Qasr Alomara',
    slug: 'qasralomara',
    currency: 'YER',
    halls_count: 1,
  },
];

export function PlatformWorkspaceSelectorCard({
  locale,
  mode,
  targetSubPath = '/erp/dashboard',
}: {
  locale: 'ar' | 'en';
  mode: 'SAAS_PORTAL' | 'ERP_GUARD';
  targetSubPath?: string;
}) {
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);
  const { user, switchWorkspace } = useAuthSession();

  const [tenants, setTenants] = useState<PublicTenantCardItem[]>(FALLBACK_TENANTS);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    apiFetch<{ tenants?: PublicTenantCardItem[] }>('/api/v1/public/tenants', { skipAuth: true })
      .then((res) => {
        if (!alive) return;
        if (Array.isArray(res?.tenants) && res.tenants.length > 0) {
          setTenants(res.tenants);
        }
        setLoaded(true);
      })
      .catch(() => {
        if (alive) setLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const cleanTargetSub = targetSubPath && targetSubPath.startsWith('/') ? targetSubPath : '/erp/dashboard';
  const normalizedTarget = cleanTargetSub === '/gate' ? '/gate' : cleanTargetSub.startsWith('/erp') ? cleanTargetSub : '/erp/dashboard';
  const isStaffFor = (slug: string) => hasSessionForContext(slug, 'STAFF');
  const isSuperAdmin = hasSessionForContext(null, 'PLATFORM') || user?.user_type === 'SUPER_ADMIN';

  return (
    <SpotlightCard className="space-y-5 border-[var(--brand-primary,#D4AF37)]/30 text-start">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-3 py-1 text-[11px] font-bold text-amber-600 dark:text-amber-300">
            <ShieldCheck className="h-3.5 w-3.5" />
            {mode === 'SAAS_PORTAL'
              ? tr('وضع إدارة المنصة — اختر مساحة عمل منشأة', 'Platform Mode — Select a Tenant Workspace')
              : tr('يلزم تحديد مساحة عمل القاعة', 'Tenant Workspace Selection Required')}
          </span>
          <SpotlightHeading as="h2" className="text-start text-lg sm:text-xl">
            {mode === 'SAAS_PORTAL'
              ? tr('وضع إدارة المنصة / اختيار مساحة عمل منشأة', 'Platform Mode / Select a Tenant Workspace')
              : tr('اختر مساحة عمل القاعة أو عد إلى لوحة مدير المنصة (/admin)', 'Select a Tenant Workspace or Return to Platform Admin (/admin)')}
          </SpotlightHeading>
          <p className="max-w-2xl text-xs text-slate-600 dark:text-slate-300">
            {mode === 'SAAS_PORTAL'
              ? tr(
                'أنت تتصفح بوابة المنصة على النطاق الجذري دون تحديد منشأة. اختر إحدى مساحات العمل النشطة لإدارة قاعتها وهويتها في ERP، أو استخدم الباقات والتفعيل الفوري أدناه.',
                'You are viewing SaaS Control Plane on the platform apex without an active tenant workspace. Select an active venue workspace below or manage tenants in Super Admin Console.'
              )
              : tr(
                'مسارات ERP تابعة لكل منشأة على حدة عبر بادئة /t/{slug}. اختر المنشأة المطلوبة لفتح نظامها أو عد مباشرة إلى لوحة تحكم مدير المنصة.',
                'ERP workspace routes require an active tenant slug (/t/{slug}/...). Choose a registered venue below or return to the Platform Super Admin Console.'
              )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isSuperAdmin ? (
            <Link
              href={`/${locale}/admin`}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-4 py-2 text-xs font-bold text-slate-950 shadow-sm"
            >
              <ShieldCheck className="h-4 w-4" />
              <span>{tr('لوحة تحكم مدير المنصة (/admin)', 'Platform Super Admin (/admin)')}</span>
            </Link>
          ) : (
            <Link
              href={`/${locale}/staff-login`}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-4 py-2 text-xs font-bold text-slate-950 shadow-sm"
            >
              <span>{tr('تسجيل دخول المالك / الموظف', 'Venue Owner / Staff Sign In')}</span>
            </Link>
          )}
          {mode === 'SAAS_PORTAL' && (
            <a
              href="#onboarding"
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              <Sparkles className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
              <span>{tr('تسجيل منشأة جديدة', 'Onboard New Venue')}</span>
            </a>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {tenants.map((t) => {
          const staffAuthenticated = isStaffFor(t.slug);
          const erpHref = staffAuthenticated
            ? tenantPath(locale, t.slug, normalizedTarget)
            : tenantPath(locale, t.slug, '/staff-login');
          const storefrontHref = tenantPath(locale, t.slug, '/venue');
          return (
            <div
              key={t.slug}
              className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200 bg-white/90 p-4 transition-colors hover:border-[var(--brand-primary,#D4AF37)]/55 hover:bg-amber-500/[0.03] dark:border-slate-800 dark:bg-slate-900/80 dark:hover:bg-[var(--brand-primary,#D4AF37)]/[0.04]"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <Building2 className="h-4 w-4 shrink-0 text-[var(--brand-primary,#D4AF37)]" />
                    <span className="break-words text-sm font-bold text-slate-900 dark:text-white">
                      {localizedVenueName(t.name, locale) || t.name}
                    </span>
                  </div>
                  <div dir="ltr" className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    {localizedVenueCity(t, locale) ? `${localizedVenueCity(t, locale)} · ` : ''}/t/{t.slug} · {t.currency}
                  </div>
                </div>
                <span className="shrink-0 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-600 dark:text-emerald-300">
                  {loaded ? tr('نشط', 'ACTIVE') : '...'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href={erpHref}
                  onClick={() => switchWorkspace(t.slug, locale)}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 py-1.5 text-xs font-bold text-slate-950"
                >
                  <LayoutDashboard className="h-3.5 w-3.5" />
                  <span>{staffAuthenticated ? tr('فتح نظام ERP', 'Open ERP Workspace') : tr('دخول موظفي القاعة', 'Staff Sign In')}</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
                <Link
                  href={storefrontHref}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700 dark:text-slate-200"
                >
                  <Store className="h-3.5 w-3.5" />
                  <span>{tr('واجهة الحجز', 'Storefront')}</span>
                </Link>
              </div>
            </div>
          );
        })}
      </div>
    </SpotlightCard>
  );
}

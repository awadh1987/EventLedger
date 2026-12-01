'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  BookOpen,
  Building2,
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Database,
  Film,
  FileText,
  Globe,
  Home,
  LayoutDashboard,
  Layers,
  ListChecks,
  Loader2,
  Lock,
  LogOut,
  MessageSquare,
  Palette,
  QrCode,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  UserCog,
  Users,
  UtensilsCrossed,
  Wallet,
  X,
} from 'lucide-react';
import { AppHeader } from '@/components/layout/AppHeader';
import { useNavigationHistory } from '@/components/navigation/NavigationHistoryProvider';
import { useAuthSession } from '@/components/providers/auth-provider';
import { useTenantBranding, PLATFORM_ICON_PNG } from '@/components/providers/theme-branding-provider';
import { PlatformWorkspaceSelectorCard } from '@/components/workspace/PlatformWorkspaceSelectorCard';
import { getAccessToken, getExplicitTenantSlugFromLocation, isNativeRuntime, localizedVenueName, tenantPath } from '@/lib/api';
import { resolveCustomBrandAssetUrl } from '@/lib/media';

type SidebarSection = {
  id: string;
  labelAr: string;
  labelEn: string;
  collapsible?: boolean;
  defaultExpanded?: boolean;
  groupIcon?: React.ComponentType<{ className?: string }>;
  items: {
    key: string;
    href: string;
    tabParam?: string;
    labelAr: string;
    labelEn: string;
    icon: React.ComponentType<{ className?: string }>;
  }[];
};

const SIDEBAR_GROUPS_KEY = 'el_sidebar_groups';

const WORKSPACE_ROUTE_RE = /^\/(?:(?:ar|en)(?:\/t\/[a-z0-9-]+)?)?\/(?:erp|portal\/dashboard|portal\/events|gate|admin)(?:\/|$)/i;

export function WorkspaceSidebar({
  locale,
  children,
}: {
  locale: 'ar' | 'en';
  children: React.ReactNode;
}) {
  const pathname = usePathname() || `/${locale}`;
  const router = useRouter();
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);

  const { user, loading, logout, tenantSlug } = useAuthSession();
  const branding = useTenantBranding();
  const { currentSearch, sidebarCollapsed, toggleSidebarCollapsed, mobileDrawerOpen, setMobileDrawerOpen } =
    useNavigationHistory();

  const [mounted, setMounted] = useState(false);
  const [sidebarLogoFailed, setSidebarLogoFailed] = useState(false);
  useEffect(() => {
    setMounted(true);
  }, []);

  const relPath = pathname.replace(/^\/(?:ar|en)(?:\/t\/[a-z0-9-]+)?/i, '') || '/';

  const sidebarBrandLogo = useMemo(() => {
    if (relPath.startsWith('/admin')) return null;
    return (
      resolveCustomBrandAssetUrl(branding.logoDarkUrl) ||
      resolveCustomBrandAssetUrl(branding.logoLightUrl) ||
      resolveCustomBrandAssetUrl(branding.faviconUrl)
    );
  }, [branding.faviconUrl, branding.logoDarkUrl, branding.logoLightUrl, relPath]);

  useEffect(() => {
    setSidebarLogoFailed(false);
  }, [sidebarBrandLogo]);

  const isWorkspaceRoute = WORKSPACE_ROUTE_RE.test(pathname);
  const explicitSlug = mounted
    ? getExplicitTenantSlugFromLocation(pathname)
    : pathname.match(/^\/(?:ar|en)\/t\/([a-z0-9-]+)/i)?.[1]?.toLowerCase() ?? null;
  const effectiveSlug =
    explicitSlug || user?.tenant_slug || (user?.user_type !== 'SUPER_ADMIN' ? tenantSlug : '') || '';
  const activeTabParam = useMemo(() => {
    if (!currentSearch) return '';
    return new URLSearchParams(currentSearch).get('tab') || '';
  }, [currentSearch]);

  const workspaceScope: 'ADMIN' | 'PORTAL' | 'ERP' = relPath.startsWith('/admin')
    ? 'ADMIN'
    : relPath.startsWith('/portal')
      ? 'PORTAL'
      : 'ERP';

  const unauthRedirectHref = useMemo(() => {
    if (workspaceScope === 'ADMIN') {
      return `/${locale}/staff-login?next=${encodeURIComponent(`/${locale}/admin`)}`;
    }
    if (workspaceScope === 'ERP') return tenantPath(locale, effectiveSlug, '/staff-login');
    return tenantPath(locale, effectiveSlug, '/portal/login');
  }, [effectiveSlug, locale, workspaceScope]);

  const isRoleAuthorized = useMemo(() => {
    if (!user) return false;
    if (workspaceScope === 'ADMIN') return user.user_type === 'SUPER_ADMIN';
    if (workspaceScope === 'ERP') {
      return (
        user.user_type === 'INTERNAL_STAFF' &&
        Boolean(effectiveSlug) &&
        (user.tenant_slug || '').toLowerCase() === effectiveSlug.toLowerCase()
      );
    }
    const isClientUser =
      user.user_type === 'CLIENT_PRIMARY' ||
      user.user_type === 'CLIENT_DELEGATE' ||
      user.user_type === 'EXTERNAL_VENDOR';
    return isClientUser && (!effectiveSlug || (user.tenant_slug || '').toLowerCase() === effectiveSlug.toLowerCase());
  }, [effectiveSlug, user, workspaceScope]);

  const roleMismatchHref = useMemo(() => {
    if (!user) return unauthRedirectHref;
    const targetSlug = effectiveSlug || user.tenant_slug || '';
    if (workspaceScope === 'ADMIN') {
      return `/${locale}/staff-login?next=${encodeURIComponent(`/${locale}/admin`)}`;
    }
    if (workspaceScope === 'ERP') {
      return tenantPath(locale, targetSlug, '/staff-login');
    }
    return tenantPath(locale, targetSlug, '/portal/login');
  }, [effectiveSlug, locale, unauthRedirectHref, user, workspaceScope]);

  useEffect(() => {
    if (!isWorkspaceRoute || !mounted) return;
    const targetRealm = workspaceScope === 'ADMIN' ? 'PLATFORM' : workspaceScope === 'ERP' ? 'STAFF' : 'CLIENT';
    const hasToken = Boolean(getAccessToken(effectiveSlug || null, targetRealm, pathname));
    if (!hasToken || (!loading && !user)) {
      router.replace(unauthRedirectHref);
      return;
    }
    if (!loading && user && !isRoleAuthorized) {
      router.replace(roleMismatchHref);
    }
  }, [effectiveSlug, isRoleAuthorized, isWorkspaceRoute, loading, mounted, pathname, roleMismatchHref, router, unauthRedirectHref, user, workspaceScope]);

  useEffect(() => {
    if (!isWorkspaceRoute || typeof window === 'undefined') return;
    const targetRealm = workspaceScope === 'ADMIN' ? 'PLATFORM' : workspaceScope === 'ERP' ? 'STAFF' : 'CLIENT';
    const enforceTokenOnHistory = () => {
      if (!getAccessToken(effectiveSlug || null, targetRealm, window.location.pathname)) {
        if (isNativeRuntime()) {
          router.replace(unauthRedirectHref);
        } else {
          window.location.replace(unauthRedirectHref);
        }
      }
    };
    window.addEventListener('popstate', enforceTokenOnHistory);
    window.addEventListener('pageshow', enforceTokenOnHistory);
    return () => {
      window.removeEventListener('popstate', enforceTokenOnHistory);
      window.removeEventListener('pageshow', enforceTokenOnHistory);
    };
  }, [effectiveSlug, isWorkspaceRoute, router, unauthRedirectHref, workspaceScope]);

  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileDrawerOpen, setMobileDrawerOpen]);

  const sections: SidebarSection[] = useMemo(() => {
    if (relPath.startsWith('/admin')) {
      return [
        {
          id: 'platform-core',
          labelAr: 'إدارة المنصة الأساسية',
          labelEn: 'Platform Control',
          collapsible: false,
          items: [
            { key: 'admin-tenants', href: `/${locale}/admin?tab=TENANTS`, tabParam: 'TENANTS', labelAr: 'دليل المنشآت', labelEn: 'Registered Venues', icon: Building2 },
            { key: 'admin-gov', href: `/${locale}/admin?tab=GOVERNANCE`, tabParam: 'GOVERNANCE', labelAr: 'اعتمادات الحوكمة', labelEn: 'Governance Queue', icon: ShieldCheck },
            { key: 'admin-users', href: `/${locale}/admin?tab=USERS`, tabParam: 'USERS', labelAr: 'مستخدمو المنصة', labelEn: 'Platform Users', icon: Users },
            { key: 'admin-payments', href: `/${locale}/admin?tab=PAYMENTS`, tabParam: 'PAYMENTS', labelAr: 'طرق الدفع وفوترة المنصة', labelEn: 'Platform Payments & Billing', icon: Wallet },
            { key: 'admin-backups', href: `/${locale}/admin?tab=BACKUPS`, tabParam: 'BACKUPS', labelAr: 'النسخ الاحتياطي والتعافي', labelEn: 'Backups & Recovery', icon: Database },
          ],
        },
        {
          id: 'platform-admin-more',
          labelAr: 'التواصل والتدقيق والحساب',
          labelEn: 'Comms, Audit & Profile',
          collapsible: true,
          defaultExpanded: false,
          groupIcon: ShieldAlert,
          items: [
            { key: 'admin-comms', href: `/${locale}/admin?tab=COMMUNICATIONS`, tabParam: 'COMMUNICATIONS', labelAr: 'قنوات التواصل والسجلات', labelEn: 'Platform Comms & Logs', icon: MessageSquare },
            { key: 'admin-audit', href: `/${locale}/admin?tab=AUDIT_LOGS`, tabParam: 'AUDIT_LOGS', labelAr: 'سجل التدقيق السيادي', labelEn: 'Platform Audit Logs', icon: ShieldAlert },
            { key: 'admin-profile', href: `/${locale}/admin?tab=PROFILE`, tabParam: 'PROFILE', labelAr: 'ملفي الشخصي والأمان', labelEn: 'My Profile & Security', icon: UserCog },
            { key: 'saas-onboard', href: `/${locale}/onboarding`, labelAr: 'تسجيل وتفعيل منشأة جديدة', labelEn: 'Tenant Onboarding', icon: Sparkles },
            { key: 'saas-home', href: `/${locale}`, labelAr: 'الصفحة الرئيسية', labelEn: 'Platform Home', icon: Home },
          ],
        },
      ];
    }

    if (relPath.startsWith('/portal')) {
      return [
        {
          id: 'portal-main',
          labelAr: 'بوابة العميل',
          labelEn: 'Client Portal',
          collapsible: false,
          items: [
            { key: 'p-events', href: tenantPath(locale, effectiveSlug, '/portal/dashboard?tab=EVENTS_APPROVALS'), tabParam: 'EVENTS_APPROVALS', labelAr: 'الفعاليات والاعتمادات', labelEn: 'Events & Approvals', icon: Calendar },
            { key: 'p-invoices', href: tenantPath(locale, effectiveSlug, '/portal/dashboard?tab=INVOICES_PAYMENTS'), tabParam: 'INVOICES_PAYMENTS', labelAr: 'الفواتير والدفعات', labelEn: 'Invoices & Payments', icon: Wallet },
            { key: 'p-passes', href: tenantPath(locale, effectiveSlug, '/portal/dashboard?tab=PASSES_AUDIT'), tabParam: 'PASSES_AUDIT', labelAr: 'تصاريح VIP والتدقيق', labelEn: 'VIP Passes & Audit', icon: QrCode },
            { key: 'p-profile', href: tenantPath(locale, effectiveSlug, '/portal/dashboard?tab=PROFILE_VAULT'), tabParam: 'PROFILE_VAULT', labelAr: 'الملف وحساب الاسترداد', labelEn: 'Profile & Vault', icon: UserCog },
          ],
        },
        {
          id: 'portal-more',
          labelAr: 'التفويض وحجز القاعات',
          labelEn: 'Delegation & Storefront',
          collapsible: true,
          defaultExpanded: false,
          groupIcon: Users,
          items: [
            { key: 'p-delegation', href: tenantPath(locale, effectiveSlug, '/portal/dashboard?tab=DELEGATION'), tabParam: 'DELEGATION', labelAr: 'تفويض الفريق', labelEn: 'Delegation', icon: Users },
            { key: 'p-venue', href: tenantPath(locale, effectiveSlug, '/venue'), labelAr: 'حجز قاعة جديدة', labelEn: 'Reserve a Hall', icon: Building2 },
          ],
        },
      ];
    }

    // Default: ERP & Gate workspace (pinned high-frequency items + collapsible administrative groups)
    return [
      {
        id: 'erp-daily',
        labelAr: 'المهام اليومية',
        labelEn: 'Daily Operations',
        collapsible: false,
        items: [
          { key: 'e-schedule', href: tenantPath(locale, effectiveSlug, '/erp/dashboard?tab=SCHEDULE'), tabParam: 'SCHEDULE', labelAr: 'الجدول والتقويم', labelEn: 'Schedule & Calendar', icon: LayoutDashboard },
          { key: 'e-holds', href: tenantPath(locale, effectiveSlug, '/erp/settings/holds'), labelAr: 'التحكم بالحجوزات المؤقتة', labelEn: 'Hold Control Panel', icon: Clock },
          { key: 'e-clients', href: tenantPath(locale, effectiveSlug, '/erp/dashboard?tab=CLIENTS'), tabParam: 'CLIENTS', labelAr: 'حسابات العملاء', labelEn: 'Client Accounts', icon: Users },
          { key: 'e-invoicing', href: tenantPath(locale, effectiveSlug, '/erp/dashboard?tab=INVOICING'), tabParam: 'INVOICING', labelAr: 'الفوترة والدفعات', labelEn: 'Invoicing & Payments', icon: FileText },
          { key: 'e-gate', href: tenantPath(locale, effectiveSlug, '/gate'), labelAr: 'ماسح البوابة الأمنية', labelEn: 'Security Gate QR', icon: Lock },
        ],
      },
      {
        id: 'erp-ops-group',
        labelAr: 'التشغيل والقاعات والحوكمة',
        labelEn: 'Operations, Halls & Governance',
        collapsible: true,
        defaultExpanded: false,
        groupIcon: ClipboardCheck,
        items: [
          { key: 'e-ops-tab', href: tenantPath(locale, effectiveSlug, '/erp/dashboard?tab=OPERATIONS'), tabParam: 'OPERATIONS', labelAr: 'مراقبة التشغيل والـ BEO', labelEn: 'Operations Control', icon: ClipboardCheck },
          { key: 'e-beo', href: tenantPath(locale, effectiveSlug, '/erp/ops/beo'), labelAr: 'أمر التشغيل الحي BEO', labelEn: 'Live Kitchen/Ops BEO', icon: UtensilsCrossed },
          { key: 'e-security', href: tenantPath(locale, effectiveSlug, '/erp/dashboard?tab=SECURITY'), tabParam: 'SECURITY', labelAr: 'الأمن وإغلاق التشغيل', labelEn: 'Events & Halls Security', icon: ShieldCheck },
          { key: 'e-catalog', href: tenantPath(locale, effectiveSlug, '/erp/dashboard?tab=CATALOG'), tabParam: 'CATALOG', labelAr: 'الأصناف والقاعات', labelEn: 'Catalog & Halls', icon: Layers },
          { key: 'e-gov', href: tenantPath(locale, effectiveSlug, '/erp/dashboard?tab=GOVERNANCE'), tabParam: 'GOVERNANCE', labelAr: 'الحوكمة والاعتمادات', labelEn: 'Governance Queue', icon: ShieldCheck },
          { key: 'e-store', href: tenantPath(locale, effectiveSlug, '/venue'), labelAr: 'الواجهة العامة للقاعة', labelEn: 'Public Storefront', icon: Building2 },
        ],
      },
      {
        id: 'erp-finance-group',
        labelAr: 'المحاسبة والحسابات البنكية',
        labelEn: 'Accounting & Treasury',
        collapsible: true,
        defaultExpanded: false,
        groupIcon: BookOpen,
        items: [
          { key: 'e-ledger', href: tenantPath(locale, effectiveSlug, '/erp/finance/ledger'), labelAr: 'دفتر الأستاذ العام', labelEn: 'General Ledger', icon: BookOpen },
          { key: 'e-payments', href: tenantPath(locale, effectiveSlug, '/erp/settings/payments'), labelAr: 'الحسابات البنكية وطرق الدفع', labelEn: 'Bank Accounts & Wallets', icon: Wallet },
        ],
      },
      {
        id: 'erp-settings-group',
        labelAr: 'الإعدادات والصلاحيات والهوية',
        labelEn: 'Settings, RBAC & Branding',
        collapsible: true,
        defaultExpanded: false,
        groupIcon: SlidersHorizontal,
        items: [
          { key: 'e-users', href: tenantPath(locale, effectiveSlug, '/erp/settings/users'), labelAr: 'المستخدمون والصلاحيات', labelEn: 'Users & RBAC', icon: UserCog },
          { key: 'e-comms', href: tenantPath(locale, effectiveSlug, '/erp/settings/communications'), labelAr: 'الواتساب والرسائل والبريد', labelEn: 'WhatsApp, SMS & Email', icon: MessageSquare },
          { key: 'e-branding', href: tenantPath(locale, effectiveSlug, '/erp/settings/branding'), labelAr: 'استوديو الهوية والثيمات والـ GPS', labelEn: 'Branding, Themes & GPS', icon: Palette },
          { key: 'e-media', href: tenantPath(locale, effectiveSlug, '/erp/settings/media'), labelAr: 'معرض الصور والفيديو', labelEn: 'Media & Gallery', icon: SlidersHorizontal },
          { key: 'e-agenda', href: tenantPath(locale, effectiveSlug, '/erp/settings/agenda'), labelAr: 'الأجندة العامة والخصوصية', labelEn: 'Public Agenda & Privacy', icon: Globe },
          { key: 'e-backups', href: tenantPath(locale, effectiveSlug, '/erp/settings/backups'), labelAr: 'النسخ الاحتياطي والاستعادة', labelEn: 'Backups & Restore', icon: Database },
          { key: 'e-lookups', href: tenantPath(locale, effectiveSlug, '/erp/settings/lookups'), labelAr: 'القوائم المرجعية', labelEn: 'System Lookups', icon: ListChecks },
          { key: 'e-profile', href: tenantPath(locale, effectiveSlug, '/erp/settings/profile'), labelAr: 'ملفي الشخصي والأمان', labelEn: 'My Profile & Security', icon: UserCog },
        ],
      },
    ];
  }, [effectiveSlug, locale, relPath]);

  const isItemActive = useCallback(
    (href: string, tabParam?: string) => {
      const bareHref = href.split('?')[0];
      const relTarget = bareHref.replace(/^\/(?:ar|en)(?:\/t\/[a-z0-9-]+)?/i, '') || '/';
      if (tabParam) {
        if (relPath !== relTarget) return false;
        if (activeTabParam) return activeTabParam === tabParam;
        return tabParam === 'SCHEDULE' || tabParam === 'TENANTS' || tabParam === 'EVENTS_APPROVALS';
      }
      return relPath === relTarget || relPath.startsWith(`${relTarget}/`);
    },
    [activeTabParam, relPath]
  );

  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const raw = sessionStorage.getItem(SIDEBAR_GROUPS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, boolean>;
        if (parsed && typeof parsed === 'object') {
          setExpandedGroups(parsed);
        }
      }
    } catch {
      // ignore storage read errors
    }
  }, []);

  useEffect(() => {
    setExpandedGroups((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const sec of sections) {
        if (!sec.collapsible) continue;
        const hasActive = sec.items.some((item) => isItemActive(item.href, item.tabParam));
        if (hasActive && !next[sec.id]) {
          next[sec.id] = true;
          changed = true;
        }
      }
      if (changed && typeof window !== 'undefined') {
        try {
          sessionStorage.setItem(SIDEBAR_GROUPS_KEY, JSON.stringify(next));
        } catch {
          // ignore storage quota errors
        }
      }
      return changed ? next : prev;
    });
  }, [sections, isItemActive]);

  const toggleGroup = useCallback((groupId: string) => {
    setExpandedGroups((prev) => {
      const next = { ...prev, [groupId]: !prev[groupId] };
      if (typeof window !== 'undefined') {
        try {
          sessionStorage.setItem(SIDEBAR_GROUPS_KEY, JSON.stringify(next));
        } catch {
          // ignore storage quota errors
        }
      }
      return next;
    });
  }, []);

  if (!isWorkspaceRoute) {
    return <>{children}</>;
  }

  const targetRealm = workspaceScope === 'ADMIN' ? 'PLATFORM' : workspaceScope === 'ERP' ? 'STAFF' : 'CLIENT';
  const hasToken = mounted && Boolean(getAccessToken(effectiveSlug || null, targetRealm, pathname));
  if (!mounted || !hasToken || loading || !user || !isRoleAuthorized) {
    const isChecking = mounted && hasToken && loading;
    const redirectTarget = user && !isRoleAuthorized ? roleMismatchHref : unauthRedirectHref;
    return (
      <div
        dir={isRtl ? 'rtl' : 'ltr'}
        className="flex min-h-screen items-center justify-center bg-slate-50 p-6 text-slate-900 dark:bg-slate-950 dark:text-white"
      >
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-lg dark:border-slate-800 dark:bg-slate-900">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/15 text-[var(--brand-primary,#D4AF37)]">
            {isChecking ? <Loader2 className="h-6 w-6 animate-spin" /> : <Lock className="h-6 w-6" />}
          </div>
          <h2 className="text-base font-bold">
            {isChecking
              ? tr('جاري التحقق من الجلسة والصلاحيات...', 'Verifying workspace session...')
              : user && !isRoleAuthorized
                ? tr('صلاحية غير مطابقة — جاري التحويل...', 'Workspace role mismatch — redirecting...')
                : tr('تسجيل الدخول مطلوب — جاري التحويل...', 'Sign in required — redirecting...')}
          </h2>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
            {tr(
              'هذه المساحة محمية ولا يمكن تصفحها بدون جلسة مصرح بها.',
              'This workspace is protected and requires an authorized active session.'
            )}
          </p>
          {!isChecking && (
            <Link
              href={redirectTarget}
              className="mt-4 inline-flex min-h-[40px] items-center justify-center rounded-lg bg-[var(--brand-primary,#D4AF37)] px-4 text-xs font-bold text-slate-950"
            >
              {workspaceScope === 'ADMIN'
                ? tr('تسجيل دخول مدير المنصة', 'Sign in as Super Admin')
                : workspaceScope === 'ERP'
                  ? tr('تسجيل دخول موظفي القاعة', 'Sign in as Venue Staff')
                  : tr('تسجيل دخول بوابة العميل', 'Sign in to Client Portal')}
            </Link>
          )}
        </div>
      </div>
    );
  }

  if (workspaceScope === 'ERP' && !effectiveSlug) {
    return (
      <div dir={isRtl ? 'rtl' : 'ltr'} className="min-h-screen overflow-x-clip bg-slate-50 pb-16 dark:bg-slate-950">
        <AppHeader locale={locale} />
        <main className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
          <PlatformWorkspaceSelectorCard locale={locale} mode="ERP_GUARD" targetSubPath={relPath} />
        </main>
      </div>
    );
  }

  const navigateItem = (href: string) => {
    setMobileDrawerOpen(false);
    router.push(href);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('el:navchange', { detail: { href } }));
    }
  };

  const CollapseChevron = isRtl
    ? sidebarCollapsed
      ? ChevronLeft
      : ChevronRight
    : sidebarCollapsed
      ? ChevronRight
      : ChevronLeft;

  const renderSectionItems = (sec: SidebarSection, collapsed: boolean) => (
    <div id={`sidebar-group-${sec.id}`} className="space-y-0.5">
      {sec.items.map((item) => {
        const Icon = item.icon;
        const active = isItemActive(item.href, item.tabParam);
        return (
          <Link
            key={item.key}
            href={item.href}
            onClick={(e) => {
              if (item.tabParam && relPath === item.href.split('?')[0].replace(/^\/(?:ar|en)(?:\/t\/[a-z0-9-]+)?/i, '')) {
                e.preventDefault();
                navigateItem(item.href);
              } else {
                setMobileDrawerOpen(false);
              }
            }}
            title={collapsed ? tr(item.labelAr, item.labelEn) : undefined}
            className={`flex min-h-[36px] items-center gap-2.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors duration-150 motion-reduce:transition-none ${
              collapsed ? 'justify-center' : ''
            } ${
              active
                ? 'border-[var(--brand-primary,#D4AF37)] bg-[var(--brand-primary,#D4AF37)] font-bold text-slate-950 shadow-sm'
                : 'border-transparent text-slate-700 hover:border-[var(--brand-border-subtle,rgba(212,175,55,0.28))] hover:bg-[var(--brand-primary,#D4AF37)]/[0.06] hover:text-slate-950 dark:text-slate-300 dark:hover:text-white'
            }`}
          >
            <Icon className="h-4 w-4 shrink-0" />
            {!collapsed && <span className="truncate">{tr(item.labelAr, item.labelEn)}</span>}
          </Link>
        );
      })}
    </div>
  );

  const renderNavBody = (collapsed: boolean) => (
    <div className="flex h-full min-h-0 flex-col">
      {/* Pinned Top Workspace Header */}
      <div className="shrink-0 p-3 pb-2">
        <div
          className={`flex items-center gap-2.5 rounded-xl border border-slate-200/80 bg-slate-50/90 p-2.5 dark:border-slate-800 dark:bg-slate-900/90 ${
            collapsed ? 'justify-center' : ''
          }`}
        >
          {sidebarBrandLogo && !sidebarLogoFailed ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={sidebarBrandLogo}
              alt={localizedVenueName(branding.venueName, locale) || 'Venue'}
              onError={() => setSidebarLogoFailed(true)}
              className="h-9 w-9 shrink-0 rounded-lg object-contain"
            />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={PLATFORM_ICON_PNG}
              alt="EventLedger"
              className="h-9 w-9 shrink-0 rounded-lg object-contain"
            />
          )}
          {!collapsed && (
            <div className="min-w-0 flex-1 text-start">
              <div className="whitespace-normal break-words text-xs font-bold leading-snug text-slate-900 dark:text-white">
                {relPath.startsWith('/admin')
                  ? tr('إدارة منصة EventLedger', 'EventLedger Platform')
                  : localizedVenueName(branding.venueName, locale) || branding.venueName}
              </div>
              <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                {user?.full_name || (effectiveSlug ? `/${effectiveSlug}` : tr('بوابة العمل', 'Workspace'))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Scrollable Navigation Hierarchy */}
      <nav className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-2" aria-label={tr('قائمة لوحة التحكم', 'Workspace sidebar')}>
        {sections.map((sec) => {
          const hasActive = sec.items.some((it) => isItemActive(it.href, it.tabParam));
          const isCollapsible = Boolean(sec.collapsible) && !collapsed;
          const isExpanded = !isCollapsible ? true : Boolean(expandedGroups[sec.id] ?? sec.defaultExpanded ?? hasActive);
          const GroupIcon = sec.groupIcon;

          return (
            <div key={sec.id} className="space-y-1">
              {collapsed ? (
                <div className="my-1 border-t border-slate-200/70 pt-1 dark:border-slate-800/80" />
              ) : isCollapsible ? (
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  aria-controls={`sidebar-group-${sec.id}`}
                  onClick={() => toggleGroup(sec.id)}
                  className={`flex min-h-[34px] w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition-colors duration-150 motion-reduce:transition-none ${
                    hasActive
                      ? 'border-[var(--brand-primary,#D4AF37)]/40 bg-[var(--brand-primary,#D4AF37)]/[0.08] text-slate-900 dark:text-white'
                      : 'border-transparent text-slate-500 hover:border-[var(--brand-border-subtle,rgba(212,175,55,0.28))] hover:bg-[var(--brand-primary,#D4AF37)]/[0.05] hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {GroupIcon && <GroupIcon className="h-3.5 w-3.5 shrink-0 text-[var(--brand-primary,#D4AF37)]" />}
                    <span className="truncate">{tr(sec.labelAr, sec.labelEn)}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {hasActive && !isExpanded && (
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--brand-primary,#D4AF37)]" />
                    )}
                    <ChevronDown
                      className={`h-3.5 w-3.5 transition-transform duration-200 motion-reduce:transition-none ${
                        isExpanded ? 'rotate-0' : isRtl ? 'rotate-90' : '-rotate-90'
                      }`}
                    />
                  </span>
                </button>
              ) : (
                <div className="px-2.5 pb-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  {tr(sec.labelAr, sec.labelEn)}
                </div>
              )}

              {(!isCollapsible || isExpanded) && renderSectionItems(sec, collapsed)}
            </div>
          );
        })}
      </nav>

      {/* Anchored Non-Scrolling Bottom Controls: Platform Link, Sign Out & Collapse Toggle */}
      <div className="shrink-0 space-y-2 border-t border-slate-200/80 bg-white/95 p-3 dark:border-slate-800 dark:bg-slate-950/95">
        {workspaceScope !== 'ADMIN' && (
          <Link
            href={`/${locale}`}
            onClick={() => setMobileDrawerOpen(false)}
            title={collapsed ? tr('منصة إيفنت ليدجر الرئيسية (EventLedger)', 'EventLedger SaaS Platform') : undefined}
            className={`flex min-h-[36px] w-full items-center gap-2 rounded-lg border border-[var(--brand-primary,#D4AF37)]/40 bg-[var(--brand-primary,#D4AF37)]/10 px-2.5 text-xs font-bold text-[#9A7B16] transition hover:border-[var(--brand-primary,#D4AF37)] hover:bg-[var(--brand-primary,#D4AF37)]/20 dark:text-[#D4AF37] ${
              collapsed ? 'justify-center' : ''
            }`}
          >
            <Sparkles className="h-4 w-4 shrink-0" />
            {!collapsed && <span className="truncate">{tr('منصة إيفنت ليدجر', 'EventLedger')}</span>}
          </Link>
        )}

        <button
          type="button"
          onClick={() => {
            setMobileDrawerOpen(false);
            logout(locale);
          }}
          title={collapsed ? tr('تسجيل الخروج', 'Sign Out') : undefined}
          className={`flex min-h-[38px] w-full items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 text-xs font-semibold text-rose-600 transition hover:bg-rose-500/20 dark:text-rose-300 ${
            collapsed ? 'justify-center' : ''
          }`}
        >
          <LogOut className="h-4 w-4 shrink-0" />
          {!collapsed && <span>{tr('تسجيل الخروج', 'Sign Out')}</span>}
        </button>

        <button
          type="button"
          onClick={toggleSidebarCollapsed}
          className="hidden min-h-[36px] w-full items-center justify-center gap-2 rounded-lg border border-slate-200 px-2.5 text-xs font-semibold text-slate-600 transition hover:border-[var(--brand-primary,#D4AF37)] hover:bg-[var(--brand-primary,#D4AF37)]/[0.06] dark:border-slate-800 dark:text-slate-300 lg:flex"
        >
          <CollapseChevron className="h-4 w-4" />
          {!collapsed && <span>{tr('طي القائمة', 'Collapse Sidebar')}</span>}
        </button>
      </div>
    </div>
  );

  return (
    <div dir={isRtl ? 'rtl' : 'ltr'} className="flex min-h-screen w-full max-w-full min-w-0 overflow-x-clip bg-[var(--surface-bg)]">
      {/* Desktop Sticky Collapsible Rail */}
      <aside
        className={`hidden shrink-0 border-e border-slate-200/80 bg-white/95 transition-all duration-200 motion-reduce:transition-none dark:border-slate-800 dark:bg-slate-950/95 lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col lg:overflow-hidden ${
          sidebarCollapsed ? 'lg:w-16' : 'lg:w-64'
        }`}
      >
        {renderNavBody(sidebarCollapsed)}
      </aside>

      {/* Mobile / Tablet Slide-Over Drawer */}
      {mobileDrawerOpen && (
        <div className="fixed inset-0 z-[60] flex lg:hidden">
          <button
            type="button"
            aria-label="Close drawer backdrop"
            onClick={() => setMobileDrawerOpen(false)}
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-sm"
          />
          <aside className="relative z-10 flex h-full w-72 max-w-[calc(100vw-2.5rem)] min-w-0 flex-col overflow-hidden border-e border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950">
            <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
              <span className="min-w-0 truncate text-xs font-bold text-[var(--brand-primary,#D4AF37)]">
                {tr('التنقل السريع', 'Workspace Navigation')}
              </span>
              <button
                type="button"
                onClick={() => setMobileDrawerOpen(false)}
                aria-label={tr('إغلاق القائمة', 'Close menu')}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:text-slate-900 dark:border-slate-700 dark:text-slate-400 dark:hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-hidden">{renderNavBody(false)}</div>
          </aside>
        </div>
      )}

      <div className="min-w-0 flex-1 overflow-x-clip">{children}</div>
    </div>
  );
}

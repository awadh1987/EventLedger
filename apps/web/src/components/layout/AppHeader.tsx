'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { useTheme } from 'next-themes';
import {
  Bell,
  ChevronDown,
  Globe,
  KeyRound,
  LogIn,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings2,
  Sparkles,
  Sun,
  UserCheck,
  X,
} from 'lucide-react';
import { useAgentDock } from '@/components/agent/AgentDockProvider';
import { useNavigationHistory } from '@/components/navigation/NavigationHistoryProvider';
import { useAuthSession } from '@/components/providers/auth-provider';
import { useTenantBranding, PLATFORM_ICON_PNG, PLATFORM_LOGO, PLATFORM_LOGO_LIGHT } from '@/components/providers/theme-branding-provider';
import { UserAvatar } from '@/components/profile/UserAvatar';
import { UserProfileQuickModal } from '@/components/profile/UserProfileQuickModal';
import { BackButton } from '@/components/ui/BackButton';
import { MotionModeToggle } from '@/components/ui/SlideMotion';
import { apiFetch, deriveUserRealm, getAccessToken, getExplicitTenantSlugFromLocation, localizedVenueName, resolveRouteRealm, tenantPath } from '@/lib/api';
import { resolveCustomBrandAssetUrl } from '@/lib/media';

interface NavTab {
  key: string;
  href: string;
  labelAr: string;
  labelEn: string;
  match?: RegExp;
  hash?: string;
}

const TENANT_PATH_RE = /^\/(?:ar|en)\/t\/[a-z0-9-]+/i;
const WORKSPACE_PATH_RE = /^\/(?:ar|en)\/(?:venue|portal|erp|gate|staff-login)(?:\/|$)/i;
const SIDEBAR_ROUTE_RE = /^\/(?:(?:ar|en)(?:\/t\/[a-z0-9-]+)?)?\/(?:erp|portal\/dashboard|portal\/events|gate|admin)(?:\/|$)/i;

export function AppHeader({ locale: propLocale, title }: { locale?: 'ar' | 'en'; title?: string }) {
  const [mounted, setMounted] = useState(false);
  const [hash, setHash] = useState('');
  const [quickJumpOpen, setQuickJumpOpen] = useState(false);
  const [quickQuery, setQuickQuery] = useState('');
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [quickProfileSection, setQuickProfileSection] = useState<'PROFILE' | 'PASSWORD' | null>(null);
  const [pendingAlerts, setPendingAlerts] = useState<
    { id: string; title: string; subtitle?: string; badge?: string; href: string; isRead?: boolean }[]
  >([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const notifTriggerRef = useRef<HTMLButtonElement>(null);
  const notifPanelRef = useRef<HTMLDivElement>(null);
  const profileTriggerRef = useRef<HTMLButtonElement>(null);
  const profileMenuRef = useRef<HTMLDivElement>(null);

  const params = useParams<{ locale?: string }>();
  const locale: 'ar' | 'en' = propLocale || (params?.locale === 'en' ? 'en' : 'ar');
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);

  const router = useRouter();
  const pathname = usePathname() || `/${locale}`;
  const { resolvedTheme, setTheme } = useTheme();
  const branding = useTenantBranding();
  const { user, realm, tenantSlug, logout } = useAuthSession();
  const { currentSearch, sidebarCollapsed, toggleSidebarCollapsed, setMobileDrawerOpen } = useNavigationHistory();
  const { isLauncherHidden, restoreLauncherAndOpen } = useAgentDock();

  useEffect(() => {
    setMounted(true);
    const sync = () => setHash(window.location.hash);
    sync();
    window.addEventListener('hashchange', sync);
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setNotifOpen(false);
        setProfileMenuOpen(false);
        setQuickJumpOpen((prev) => !prev);
      } else if (e.key === 'Escape') {
        setNotifOpen(false);
        setProfileMenuOpen(false);
        setQuickJumpOpen(false);
      }
    };
    const onNavChange = () => {
      setNotifOpen(false);
      setProfileMenuOpen(false);
      setQuickJumpOpen(false);
    };
    const onCloseTopLayer = (e: Event) => {
      if (notifOpen || quickJumpOpen || profileMenuOpen) {
        e.preventDefault();
        setNotifOpen(false);
        setProfileMenuOpen(false);
        setQuickJumpOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('el:navchange', onNavChange);
    window.addEventListener('el:close-top-layer', onCloseTopLayer);
    return () => {
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('el:navchange', onNavChange);
      window.removeEventListener('el:close-top-layer', onCloseTopLayer);
    };
  }, [notifOpen, profileMenuOpen, quickJumpOpen]);

  useEffect(() => {
    setNotifOpen(false);
    setProfileMenuOpen(false);
    setQuickJumpOpen(false);
  }, [pathname, currentSearch]);

  useEffect(() => {
    if (!notifOpen && !profileMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (
        notifTriggerRef.current?.contains(target) ||
        notifPanelRef.current?.contains(target) ||
        profileTriggerRef.current?.contains(target) ||
        profileMenuRef.current?.contains(target)
      ) {
        return;
      }
      setNotifOpen(false);
      setProfileMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [notifOpen, profileMenuOpen]);

  const explicitSlug = mounted ? getExplicitTenantSlugFromLocation(pathname) : pathname.match(/^\/(?:ar|en)\/t\/([a-z0-9-]+)/i)?.[1]?.toLowerCase() ?? null;
  const activeTenantSlug =
    explicitSlug ||
    (branding.scope === 'TENANT' ? branding.slug : '') ||
    user?.tenant_slug ||
    (user?.user_type !== 'SUPER_ADMIN' ? tenantSlug : '') ||
    '';
  const activeUserRealm = user ? deriveUserRealm(user) : realm ?? resolveRouteRealm(pathname);

  useEffect(() => {
    const token = user
      ? getAccessToken(user.tenant_slug || activeTenantSlug || null, deriveUserRealm(user), pathname)
      : null;
    if (!mounted || !user || !token) {
      setPendingAlerts([]);
      setUnreadCount(0);
      return;
    }
    if (explicitSlug && user.tenant_slug && explicitSlug !== user.tenant_slug.toLowerCase()) {
      setPendingAlerts([]);
      setUnreadCount(0);
      return;
    }
    let alive = true;
    const uRealm = deriveUserRealm(user);
    const resolvedSlug = uRealm === 'PLATFORM' ? undefined : user.tenant_slug || activeTenantSlug || undefined;
    const baseHref =
      user.user_type === 'SUPER_ADMIN'
        ? `/${locale}/admin?tab=GOVERNANCE`
        : user.user_type === 'INTERNAL_STAFF' && resolvedSlug
          ? tenantPath(locale, resolvedSlug, '/erp/dashboard?tab=GOVERNANCE')
          : tenantPath(locale, resolvedSlug, '/portal/dashboard');
    const canFetchApprovals = Boolean(resolvedSlug && uRealm === 'STAFF');
    const canFetchGov = uRealm !== 'CLIENT' || user.user_type === 'CLIENT_PRIMARY';
    Promise.allSettled([
      apiFetch<{ unread_count: number; items: { id: string; title: string; content: string; channel: string; delivery_status: string; is_read: boolean }[] }>(
        '/api/v1/notifications?limit=8',
        { realmOverride: uRealm },
        resolvedSlug
      ),
      canFetchApprovals
        ? apiFetch<{ id: string; draft_type?: string; event_code?: string }[]>(
            '/api/v1/approvals?status=PENDING',
            { realmOverride: uRealm },
            resolvedSlug
          )
        : Promise.resolve([] as { id: string; draft_type?: string; event_code?: string }[]),
      canFetchGov
        ? apiFetch<{ id: string; request_title?: string; status?: string }[]>(
            '/api/v1/governance/change-requests?status=PENDING',
            { realmOverride: uRealm },
            resolvedSlug
          )
        : Promise.resolve([] as { id: string; request_title?: string; status?: string }[]),
    ]).then(([notifRes, appsRes, govRes]) => {
      if (!alive) return;
      const items: { id: string; title: string; subtitle?: string; badge?: string; href: string; isRead?: boolean }[] = [];
      let unread = 0;
      if (notifRes.status === 'fulfilled' && notifRes.value && Array.isArray(notifRes.value.items)) {
        unread += notifRes.value.unread_count || 0;
        for (const n of notifRes.value.items.slice(0, 5)) {
          items.push({
            id: `nt-${n.id}`,
            title: n.title,
            subtitle: n.content,
            badge: `${n.channel} · ${n.delivery_status}`,
            href:
              user.user_type === 'INTERNAL_STAFF' && resolvedSlug
                ? tenantPath(locale, resolvedSlug, '/erp/dashboard?tab=INVOICING')
                : baseHref,
            isRead: n.is_read,
          });
        }
      }
      if (appsRes.status === 'fulfilled' && Array.isArray(appsRes.value)) {
        unread += appsRes.value.length;
        for (const a of appsRes.value.slice(0, 3)) {
          items.push({ id: `ap-${a.id}`, title: `${a.event_code || ''} ${a.draft_type || 'Approval'}`.trim(), href: baseHref });
        }
      }
      if (govRes.status === 'fulfilled' && Array.isArray(govRes.value)) {
        unread += govRes.value.length;
        for (const g of govRes.value.slice(0, 3)) {
          items.push({ id: `gv-${g.id}`, title: g.request_title || 'Governance Request', href: baseHref });
        }
      }
      setPendingAlerts(items);
      setUnreadCount(unread);
    });
    return () => {
      alive = false;
    };
  }, [activeTenantSlug, explicitSlug, locale, mounted, pathname, user]);

  const targetLocale = isRtl ? 'en' : 'ar';
  const switchedPath = `${pathname.replace(/^\/(ar|en)(?=\/|$)/, `/${targetLocale}`)}${currentSearch || ''}`;

  const isPlatformOnlyRoute = /^\/(?:ar|en)\/(?:admin|saas-portal|onboarding)(?:\/|$)/i.test(pathname);
  const isTenantCtx =
    !isPlatformOnlyRoute &&
    (Boolean(explicitSlug) ||
      TENANT_PATH_RE.test(pathname) ||
      (branding.scope === 'TENANT' && Boolean(activeTenantSlug)) ||
      (WORKSPACE_PATH_RE.test(pathname) && Boolean(activeTenantSlug)));
  const slug = isTenantCtx ? activeTenantSlug : null;
  const isStaff = user?.user_type === 'INTERNAL_STAFF' || user?.user_type === 'SUPER_ADMIN';
  const hasSidebar = SIDEBAR_ROUTE_RE.test(pathname);

  const relPath = pathname.replace(/^\/(?:ar|en)(?:\/t\/[a-z0-9-]+)?/i, '') || '/';
  const isVenueHome = /^\/venue\/?$/i.test(relPath);
  const showBackButton = relPath !== '/' && relPath !== '' && !isVenueHome;
  const base = `/${locale}`;

  let tabs: NavTab[];
  if (!isTenantCtx) {
    tabs = [
      { key: 'calendar', href: `${base}#booking-calendar`, labelAr: 'تقويم الحجز لثلاثة أشهر', labelEn: '3-Month Booking Calendar', hash: '#booking-calendar' },
      { key: 'venues', href: `${base}#venues`, labelAr: 'القاعات النشطة', labelEn: 'Active Venues', hash: '#venues' },
      { key: 'experience', href: `${base}#experience`, labelAr: 'لماذا إيفنت ليدجر', labelEn: 'Why EventLedger', hash: '#experience' },
    ];
  } else {
    tabs = [
      { key: 'store', href: tenantPath(locale, slug, '/venue'), labelAr: 'واجهة الحجز', labelEn: 'Booking Storefront', match: /^\/venue(\/|$)/ },
      { key: 'portal', href: tenantPath(locale, slug, '/portal/dashboard'), labelAr: 'بوابة العميل', labelEn: 'Client Portal', match: /^\/portal(\/|$)/ },
      ...(isStaff
        ? [{ key: 'erp', href: tenantPath(locale, slug, '/erp/dashboard'), labelAr: 'لوحة التحكم ERP', labelEn: 'ERP Control Panel', match: /^\/(erp|gate)(\/|$)/ }]
        : []),
    ];
  }

  const quickDestinations = useMemo(() => {
    const list: { labelAr: string; labelEn: string; href: string; action?: () => void }[] = [];
    if (mounted && user) {
      list.push({
        labelAr: isLauncherHidden
          ? 'إظهار وفتح مساعد القاعة الذكي (Ctrl+Shift+A)'
          : 'فتح مساعد القاعة الذكي (Ctrl+Shift+A)',
        labelEn: isLauncherHidden
          ? 'Show & Open Smart Hall Assistant (Ctrl+Shift+A)'
          : 'Open Smart Hall Assistant (Ctrl+Shift+A)',
        href: '#ai-assistant',
        action: () => {
          void restoreLauncherAndOpen();
        },
      });
    }
    if (!isTenantCtx) {
      list.push(
        { labelAr: 'الصفحة الرئيسية للمنصة', labelEn: 'Platform Home', href: `/${locale}` },
        { labelAr: 'تسجيل منشأة جديدة', labelEn: 'SaaS Venue Onboarding', href: `/${locale}/saas-portal` },
      );
    } else {
      list.push({
        labelAr: 'منصة إيفنت ليدجر الرئيسية والباقات (EventLedger)',
        labelEn: 'EventLedger SaaS Platform & Plans',
        href: `/${locale}`,
      });
    }
    if (slug || user?.tenant_slug) {
      const s = slug || user?.tenant_slug;
      list.push(
        { labelAr: 'واجهة الحجز العامة', labelEn: 'Venue Booking Storefront', href: tenantPath(locale, s, '/venue') },
        { labelAr: 'لوحة العميل وبوابة الفعاليات', labelEn: 'Client Portal Dashboard', href: tenantPath(locale, s, '/portal/dashboard') },
      );
      if (isStaff) {
        list.push(
          { labelAr: 'لوحة التحكم ERP', labelEn: 'ERP Control Panel', href: tenantPath(locale, s, '/erp/dashboard') },
          { labelAr: 'دفتر الأستاذ والمحاسبة', labelEn: 'General Ledger & Trial Balance', href: tenantPath(locale, s, '/erp/finance/ledger') },
          { labelAr: 'أمر التشغيل الحي BEO', labelEn: 'Live Kitchen & Ops BEO', href: tenantPath(locale, s, '/erp/ops/beo') },
          { labelAr: 'المستخدمون والصلاحيات RBAC', labelEn: 'Users & RBAC', href: tenantPath(locale, s, '/erp/settings/users') },
          { labelAr: 'التحكم بالحجوزات المؤقتة', labelEn: 'Hold Control Panel', href: tenantPath(locale, s, '/erp/settings/holds') },
          { labelAr: 'الأجندة العامة والخصوصية', labelEn: 'Public Agenda & Privacy', href: tenantPath(locale, s, '/erp/settings/agenda') },
          { labelAr: 'النسخ الاحتياطي والاستعادة', labelEn: 'Backups & Safe Restore', href: tenantPath(locale, s, '/erp/settings/backups') },
          { labelAr: 'الحسابات البنكية وطرق الدفع', labelEn: 'Bank Accounts & Wallets', href: tenantPath(locale, s, '/erp/settings/payments') },
          { labelAr: 'الواتساب والرسائل والبريد وسجل التسليم', labelEn: 'WhatsApp, SMS, Email & Comms Logs', href: tenantPath(locale, s, '/erp/settings/communications') },
          { labelAr: 'استوديو الهوية البصرية والثيمات والـ GPS', labelEn: 'Branding, Themes & GPS Studio', href: tenantPath(locale, s, '/erp/settings/branding') },
          { labelAr: 'إدارة صور وفيديوهات القاعات', labelEn: 'Media & Gallery Manager', href: tenantPath(locale, s, '/erp/settings/media') },
          { labelAr: 'القوائم المرجعية SystemLookups', labelEn: 'System Lookups', href: tenantPath(locale, s, '/erp/settings/lookups') },
          { labelAr: 'ملفي الشخصي والأمان', labelEn: 'My Profile & Security', href: tenantPath(locale, s, '/erp/settings/profile') },
          { labelAr: 'البوابة الأمنية QR', labelEn: 'Security Gate QR', href: tenantPath(locale, s, '/gate') },
        );
      }
    }
    if (!isTenantCtx && user?.user_type === 'SUPER_ADMIN') {
      list.push(
        { labelAr: 'إدارة المنصة Super Admin', labelEn: 'Platform Super Admin Console', href: `/${locale}/admin` },
        { labelAr: 'النسخ الاحتياطي والتعافي (المنصة)', labelEn: 'Platform Backups & Disaster Recovery', href: `/${locale}/admin?tab=BACKUPS` },
        { labelAr: 'ملفي الشخصي والأمان (Super Admin)', labelEn: 'Platform Admin Profile & Security', href: `/${locale}/admin?tab=PROFILE` },
      );
    }
    const q = quickQuery.trim().toLowerCase();
    return q
      ? list.filter((it) => it.labelAr.toLowerCase().includes(q) || it.labelEn.toLowerCase().includes(q) || it.href.toLowerCase().includes(q))
      : list;
  }, [isLauncherHidden, isStaff, isTenantCtx, locale, mounted, quickQuery, restoreLauncherAndOpen, slug, user]);

  const dedicatedProfileHref =
    activeUserRealm === 'PLATFORM'
      ? `/${locale}/admin?tab=PROFILE`
      : activeUserRealm === 'STAFF'
        ? tenantPath(locale, activeTenantSlug, '/erp/settings/profile')
        : tenantPath(locale, activeTenantSlug, '/portal/dashboard?tab=PROFILE_VAULT');

  const isActive = (tab: NavTab): boolean => {
    if (tab.hash) return relPath === '/' && mounted && hash === tab.hash;
    if (tab.match) return tab.match.test(relPath);
    return false;
  };

  const tenantName = localizedVenueName(branding.venueName, locale) || branding.venueName;
  const rawLogoSrc = resolvedTheme === 'dark' ? branding.logoDarkUrl || branding.logoLightUrl : branding.logoLightUrl || branding.logoDarkUrl;
  const logoSrc = resolveCustomBrandAssetUrl(rawLogoSrc) || resolveCustomBrandAssetUrl(branding.faviconUrl);
  const [logoFailed, setLogoFailed] = React.useState(false);
  React.useEffect(() => {
    setLogoFailed(false);
  }, [logoSrc]);
  const platformLogoSrc = mounted && resolvedTheme === 'light' ? PLATFORM_LOGO_LIGHT : PLATFORM_LOGO;

  const brandHref = isTenantCtx ? tenantPath(locale, slug, '/venue') : base;
  const brandLabel = title
    ? localizedVenueName(title, locale) || title
    : isTenantCtx
      ? tenantName
      : tr('إيفنت ليدجر', 'EventLedger');

  const ctaHref = tenantPath(locale, slug, '/venue');
  const ctaLabel = isStaff ? tr('+ حجز جديد', '+ New Booking') : tr('احجز قاعة', 'Reserve a Hall');
  const signInHref = isTenantCtx ? tenantPath(locale, slug, '/portal/login') : `${base}/login`;
  const signUpHref = isTenantCtx ? `${tenantPath(locale, slug, '/portal/login')}?tab=register` : `${base}/login?tab=register`;

  const tabClass = (active: boolean) =>
    `whitespace-nowrap border-b-2 px-1 py-5 text-xs transition ${active
      ? 'border-[var(--brand-primary)] font-semibold text-slate-900 dark:text-white'
      : 'border-transparent font-medium text-slate-600 hover:text-[var(--brand-primary,#D4AF37)] dark:text-slate-300'
    }`;

  const renderTabs = (extra = '') =>
    tabs.map((tab) => {
      const active = isActive(tab);
      return (
        <Link key={tab.key} href={tab.href} aria-current={active ? 'page' : undefined} className={`${tabClass(active)} ${extra}`}>
          {isRtl ? tab.labelAr : tab.labelEn}
        </Link>
      );
    });

  return (
    <>
    <header
      dir={isRtl ? 'rtl' : 'ltr'}
      className="sticky top-0 z-40 w-full max-w-full border-b border-slate-200/80 bg-white/90 backdrop-blur-md dark:border-slate-800 dark:bg-slate-950/90"
    >
      <div className="mx-auto flex min-h-[60px] max-w-7xl flex-nowrap items-center justify-between gap-1.5 px-2.5 py-2 sm:min-h-[64px] sm:gap-3 sm:px-6">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
          {hasSidebar && (
            <>
              <button
                type="button"
                onClick={() => setMobileDrawerOpen(true)}
                aria-label={tr('فتح القائمة', 'Open navigation drawer')}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-300 bg-slate-100 text-slate-700 hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 sm:h-9 sm:w-9 lg:hidden"
              >
                <Menu className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={toggleSidebarCollapsed}
                aria-label={tr('تبديل القائمة الجانبية', 'Toggle sidebar')}
                className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-300 bg-slate-100 text-slate-700 hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 lg:inline-flex"
              >
                {sidebarCollapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
              </button>
            </>
          )}

          {showBackButton && <BackButton locale={locale} compact />}

          <Link href={brandHref} className="flex min-w-0 shrink items-center gap-1.5 font-bold sm:gap-2">
            {!isTenantCtx ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={platformLogoSrc}
                alt="EventLedger"
                className="h-7 w-auto max-w-[116px] object-contain sm:h-8 sm:max-w-[150px]"
              />
            ) : mounted && logoSrc && !logoFailed ? (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={logoSrc}
                  alt={tenantName}
                  onError={() => setLogoFailed(true)}
                  className="h-7 w-auto max-w-[64px] shrink-0 rounded-md object-contain sm:h-8 sm:max-w-[96px]"
                />
                <span className="max-w-[110px] truncate text-start text-xs font-bold leading-snug text-slate-900 dark:text-white sm:max-w-[220px] sm:text-sm md:max-w-[300px] md:text-base">{brandLabel}</span>
              </>
            ) : (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={PLATFORM_ICON_PNG}
                  alt={mounted ? tenantName || 'EventLedger' : 'EventLedger'}
                  className="h-7 w-7 shrink-0 rounded-lg object-contain sm:h-8 sm:w-8"
                />
                <span className="max-w-[112px] truncate text-start text-xs font-bold leading-snug text-slate-900 dark:text-white sm:max-w-[220px] sm:text-sm md:max-w-[300px] md:text-base">
                  {mounted ? brandLabel : 'EventLedger'}
                </span>
              </>
            )}
          </Link>
        </div>

        <nav className="hidden items-stretch gap-5 lg:flex" aria-label="Primary">
          {renderTabs()}
          {isTenantCtx && (
            <Link
              href={base}
              title={tr('الانتقال إلى منصة إيفنت ليدجر الرئيسية والباقات', 'EventLedger SaaS Platform & Plans')}
              className="my-auto inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--brand-primary,#D4AF37)]/45 bg-[var(--brand-primary,#D4AF37)]/10 px-2.5 py-1 text-[11px] font-bold text-[#9A7B16] transition hover:border-[var(--brand-primary,#D4AF37)] hover:bg-[var(--brand-primary,#D4AF37)]/20 dark:text-[#D4AF37]"
            >
              <Sparkles className="h-3 w-3 shrink-0" />
              <span>{tr('إيفنت ليدجر', 'EventLedger')}</span>
            </Link>
          )}
        </nav>

        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <button
            type="button"
            onClick={() => {
              setNotifOpen(false);
              setQuickJumpOpen(true);
            }}
            aria-label={tr('انتقال سريع', 'Quick jump navigation')}
            title={tr('انتقال سريع (Ctrl+K)', 'Quick jump (Ctrl+K)')}
            className={`${hasSidebar ? 'hidden sm:inline-flex' : 'inline-flex'} h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-100 px-2 text-xs font-medium text-slate-600 transition hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 sm:h-9 sm:px-2.5`}
          >
            <Search className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">{tr('انتقال سريع', 'Quick Jump')}</span>
          </button>

          {mounted && user && (
            <div className="relative">
              <button
                ref={notifTriggerRef}
                type="button"
                aria-expanded={notifOpen}
                onClick={() => {
                  setQuickJumpOpen(false);
                  setNotifOpen((prev) => !prev);
                }}
                aria-label={tr('الإشعارات والاعتمادات', 'Notifications & Approvals')}
                className="relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-300 bg-slate-100 text-slate-700 transition hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 sm:h-9 sm:w-9"
              >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                  <span className="absolute -end-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">
                    {unreadCount}
                  </span>
                )}
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
            aria-label="Toggle theme"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-300 bg-slate-100 text-slate-700 transition hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 sm:h-9 sm:w-9"
          >
            {mounted ? (
              resolvedTheme === 'dark' ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4 text-slate-700" />
            ) : (
              <span className="h-4 w-4" />
            )}
          </button>

          <MotionModeToggle locale={locale} />

          <Link
            href={switchedPath}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-slate-100 px-2 text-[11px] font-semibold text-slate-700 transition hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 sm:h-9 sm:gap-1.5 sm:px-2.5 sm:text-xs"
          >
            <Globe className="h-3.5 w-3.5" />
            <span>{isRtl ? 'EN' : 'عربي'}</span>
          </Link>

          {isTenantCtx && (
            <Link
              href={ctaHref}
              className="hidden h-9 shrink-0 items-center rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 text-xs font-bold text-slate-950 shadow transition hover:opacity-90 xl:inline-flex"
            >
              {ctaLabel}
            </Link>
          )}

          {mounted && user ? (
            <button
              ref={profileTriggerRef}
              type="button"
              aria-expanded={profileMenuOpen}
              aria-haspopup="menu"
              onClick={() => {
                setNotifOpen(false);
                setQuickJumpOpen(false);
                setProfileMenuOpen((prev) => !prev);
              }}
              aria-label={tr('قائمة الملف الشخصي والحساب', 'User profile menu')}
              className="flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-100 p-0.5 pe-1.5 text-xs transition hover:border-[var(--brand-primary,#D4AF37)] hover:bg-[var(--brand-primary,#D4AF37)]/[0.06] dark:border-slate-800 dark:bg-slate-900 sm:gap-2 sm:p-1 sm:pe-2"
            >
              <UserAvatar user={user} size="xs" />
              <span
                dir="ltr"
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                  activeUserRealm === 'PLATFORM'
                    ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                    : activeUserRealm === 'STAFF'
                      ? 'bg-sky-500/20 text-sky-700 dark:text-sky-300'
                      : 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                }`}
              >
                {activeUserRealm === 'PLATFORM' ? (
                  'ADMIN'
                ) : activeUserRealm === 'STAFF' ? (
                  <>
                    {tr('موظف', 'STAFF')}
                    {user.tenant_slug ? <span className="hidden md:inline"> · /{user.tenant_slug}</span> : null}
                  </>
                ) : (
                  <>
                    {tr('عميل', 'CLIENT')}
                    {user.tenant_slug ? <span className="hidden md:inline"> · /{user.tenant_slug}</span> : null}
                  </>
                )}
              </span>
              <span className="hidden max-w-[100px] truncate font-semibold text-slate-800 dark:text-slate-200 md:inline">
                {user.full_name}
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 shrink-0 text-slate-500 transition-transform duration-150 ${
                  profileMenuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>
          ) : (
            <div className="flex items-center gap-1 sm:gap-1.5">
              <Link
                href={signInHref}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 px-2 text-xs font-semibold text-slate-800 transition hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700 dark:text-white sm:h-9 sm:px-2.5"
              >
                <LogIn className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{tr('تسجيل الدخول', 'Sign In')}</span>
              </Link>
              <Link
                href={signUpHref}
                className="hidden h-9 shrink-0 items-center rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 text-xs font-bold text-slate-950 shadow transition hover:opacity-90 sm:inline-flex"
              >
                {tr('إنشاء حساب', 'Create Account')}
              </Link>
            </div>
          )}
        </div>
      </div>

      {/* Mobile / tablet tab strip */}
      <nav className="flex gap-5 overflow-x-auto border-t border-slate-200/60 px-4 dark:border-slate-800/60 lg:hidden" aria-label="Primary mobile">
        {renderTabs('!py-3')}
        {isTenantCtx && (
          <Link
            href={base}
            title={tr('منصة إيفنت ليدجر الرئيسية', 'EventLedger SaaS Platform')}
            className="my-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--brand-primary,#D4AF37)]/45 bg-[var(--brand-primary,#D4AF37)]/10 px-2.5 py-1 text-[11px] font-bold text-[#9A7B16] dark:text-[#D4AF37]"
          >
            <Sparkles className="h-3 w-3 shrink-0" />
            <span>{tr('إيفنت ليدجر', 'EventLedger')}</span>
          </Link>
        )}
      </nav>
    </header>

    {/* Viewport-Clamped User Profile Menu Popover */}
    {mounted && user && profileMenuOpen && (
      <div
        ref={profileMenuRef}
        dir={isRtl ? 'rtl' : 'ltr'}
        role="menu"
        aria-label={tr('قائمة الحساب', 'Account menu')}
        className="fixed inset-x-2 top-[4.25rem] z-[65] w-auto max-w-[calc(100vw-1rem)] rounded-xl border border-slate-200 bg-white p-3 text-start text-xs shadow-2xl dark:border-slate-800 dark:bg-slate-900 sm:inset-x-auto sm:end-6 sm:w-72"
      >
        <div className="flex items-center gap-3 border-b border-slate-200 pb-3 dark:border-slate-800">
          <UserAvatar user={user} size="md" />
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="truncate text-sm font-bold text-slate-900 dark:text-white">{user.full_name}</div>
            <div dir="ltr" className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
              {user.phone || user.email || '-'}
            </div>
            <div className="text-[10px] font-bold text-[var(--brand-primary,#D4AF37)]">
              {activeUserRealm === 'PLATFORM'
                ? tr('مدير المنصة', 'Platform Super Admin')
                : activeUserRealm === 'STAFF'
                  ? `${tr('موظف القاعة', 'Tenant Staff')}${user.staff_role ? ` · ${user.staff_role}` : ''}`
                  : tr('عميل البوابة', 'Portal Client')}
            </div>
          </div>
        </div>

        <div className="mt-2 space-y-1">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setProfileMenuOpen(false);
              setQuickProfileSection('PROFILE');
            }}
            className="flex min-h-[38px] w-full items-center gap-2 rounded-lg px-2.5 text-start font-semibold text-slate-700 hover:bg-[var(--brand-primary,#D4AF37)]/[0.08] hover:text-slate-950 dark:text-slate-200 dark:hover:text-white"
          >
            <UserCheck className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
            <span>{tr('الملف الشخصي السريع والصورة', 'Quick Profile & Picture')}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setProfileMenuOpen(false);
              setQuickProfileSection('PASSWORD');
            }}
            className="flex min-h-[38px] w-full items-center gap-2 rounded-lg px-2.5 text-start font-semibold text-slate-700 hover:bg-[var(--brand-primary,#D4AF37)]/[0.08] hover:text-slate-950 dark:text-slate-200 dark:hover:text-white"
          >
            <KeyRound className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
            <span>{tr('تغيير / استعادة كلمة المرور', 'Change / Reset Password')}</span>
          </button>

          <Link
            href={dedicatedProfileHref}
            role="menuitem"
            onClick={() => setProfileMenuOpen(false)}
            className="flex min-h-[38px] w-full items-center gap-2 rounded-lg px-2.5 text-start font-semibold text-slate-700 hover:bg-[var(--brand-primary,#D4AF37)]/[0.08] hover:text-slate-950 dark:text-slate-200 dark:hover:text-white"
          >
            <Settings2 className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
            <span>{tr('إعدادات الحساب الكاملة', 'Dedicated Profile Settings')}</span>
          </Link>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setProfileMenuOpen(false);
              void restoreLauncherAndOpen();
            }}
            className="flex min-h-[38px] w-full items-center justify-between gap-2 rounded-lg px-2.5 text-start font-semibold text-slate-700 hover:bg-[var(--brand-primary,#D4AF37)]/[0.08] hover:text-slate-950 dark:text-slate-200 dark:hover:text-white"
          >
            <span className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
              <span>
                {isLauncherHidden
                  ? tr('إظهار مساعد القاعة الذكي', 'Show Smart Hall Assistant')
                  : tr('فتح مساعد القاعة الذكي (Ctrl+Shift+A)', 'Open Smart Hall Assistant (Ctrl+Shift+A)')}
              </span>
            </span>
            {isLauncherHidden && (
              <span className="rounded bg-[var(--brand-primary,#D4AF37)]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#D4AF37]">
                {tr('مخفي', 'Hidden')}
              </span>
            )}
          </button>
        </div>

        <div className="mt-2 border-t border-slate-200 pt-2 dark:border-slate-800">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setProfileMenuOpen(false);
              logout(locale);
            }}
            className="flex min-h-[38px] w-full items-center gap-2 rounded-lg px-2.5 text-start font-bold text-rose-600 hover:bg-rose-500/10 dark:text-rose-400"
          >
            <LogOut className="h-4 w-4" />
            <span>{tr('تسجيل الخروج', 'Sign Out')}</span>
          </button>
        </div>
      </div>
    )}

    {mounted && user && (
      <UserProfileQuickModal
        open={Boolean(quickProfileSection)}
        onClose={() => setQuickProfileSection(null)}
        locale={locale}
        initialSection={quickProfileSection || 'PROFILE'}
        dedicatedProfileHref={dedicatedProfileHref}
      />
    )}

    {/* Viewport-Clamped Notifications Popover (rendered outside backdrop-blur header) */}
    {mounted && user && notifOpen && (
      <div
        ref={notifPanelRef}
        dir={isRtl ? 'rtl' : 'ltr'}
        role="region"
        aria-label={tr('الإشعارات والتنبيهات', 'Notifications & Alerts')}
        className="fixed inset-x-2 top-[4.25rem] z-[65] max-h-[min(24rem,calc(100vh-5.5rem))] w-auto max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-slate-200 bg-white p-3 text-start text-xs shadow-2xl dark:border-slate-800 dark:bg-slate-900 sm:inset-x-auto sm:end-6 sm:w-80"
      >
        <div className="mb-2 flex items-center justify-between gap-2 font-bold">
          <span className="min-w-0 truncate">{tr('الإشعارات والتنبيهات', 'Notifications & Alerts')}</span>
          <div className="flex shrink-0 items-center gap-2">
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={async () => {
                  await apiFetch('/api/v1/notifications/read-all', { method: 'POST' }).catch(() => null);
                  setUnreadCount(0);
                  setPendingAlerts((prev) => prev.map((it) => ({ ...it, isRead: true })));
                }}
                className="text-[10px] font-semibold text-[var(--brand-primary,#D4AF37)] underline"
              >
                {tr('تحديد الكل كمقروء', 'Mark read')}
              </button>
            )}
            <button
              type="button"
              onClick={() => setNotifOpen(false)}
              aria-label={tr('إغلاق الإشعارات', 'Close notifications')}
              className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        {pendingAlerts.length === 0 ? (
          <p className="text-slate-500">{tr('لا توجد إشعارات معلقة حالياً.', 'No pending notifications.')}</p>
        ) : (
          <div className="space-y-1.5">
            {pendingAlerts.map((item) => (
              <Link
                key={item.id}
                href={item.href}
                onClick={() => setNotifOpen(false)}
                className={`block min-w-0 break-words rounded-lg border px-2.5 py-2 hover:border-[var(--brand-primary,#D4AF37)] ${
                  item.isRead === false
                    ? 'border-amber-500/40 bg-amber-500/5'
                    : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="break-words font-bold">{item.title}</div>
                {item.subtitle && <div className="mt-0.5 line-clamp-2 break-words text-[11px] text-slate-500">{item.subtitle}</div>}
                {item.badge && <div className="mt-0.5 font-mono text-[10px] text-emerald-500">{item.badge}</div>}
              </Link>
            ))}
          </div>
        )}
      </div>
    )}

    {/* Quick Jump Palette Modal */}
    {quickJumpOpen && (
      <div
        dir={isRtl ? 'rtl' : 'ltr'}
        role="dialog"
        aria-modal="true"
        aria-label={tr('انتقال سريع', 'Quick jump navigation')}
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            setQuickJumpOpen(false);
            setQuickQuery('');
          }
        }}
        className="fixed inset-0 z-[70] flex items-start justify-center overflow-y-auto bg-slate-950/70 px-3 pb-6 pt-16 backdrop-blur-sm sm:p-4 sm:pt-20"
      >
        <div className="max-h-[calc(100vh-5.5rem)] w-full max-w-[calc(100vw-1rem)] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-4 text-start shadow-2xl dark:border-slate-800 dark:bg-slate-900 sm:max-w-lg">
          <div className="flex items-center gap-2 border-b border-slate-200 pb-3 dark:border-slate-800">
            <Search className="h-4 w-4 shrink-0 text-slate-400" />
            <input
              autoFocus
              value={quickQuery}
              onChange={(e) => setQuickQuery(e.target.value)}
              placeholder={tr('ابحث للانتقال إلى أي صفحة أو لوحة...', 'Jump to any workspace route or tool...')}
              className="min-w-0 w-full bg-transparent text-sm outline-none"
            />
            <button
              type="button"
              onClick={() => {
                setQuickJumpOpen(false);
                setQuickQuery('');
              }}
              aria-label={tr('إغلاق', 'Close')}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-400 hover:text-slate-700 dark:border-slate-700 dark:hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-3 max-h-72 space-y-1 overflow-y-auto">
            {quickDestinations.map((dest) => (
              <button
                key={dest.href}
                type="button"
                onClick={() => {
                  setQuickJumpOpen(false);
                  setQuickQuery('');
                  if (dest.action) {
                    dest.action();
                  } else {
                    router.push(dest.href);
                  }
                }}
                className="flex w-full min-w-0 items-center justify-between gap-2 rounded-lg px-3 py-2 text-start text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <span className="min-w-0 truncate">{tr(dest.labelAr, dest.labelEn)}</span>
                <span dir="ltr" className="max-w-[45%] shrink-0 truncate font-mono text-[10px] text-slate-400">
                  {dest.href}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    )}
    </>
  );
}

'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, usePathname, useRouter } from 'next/navigation';
import {
  ArrowUpRight,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  FileDown,
  Landmark,
  MessageSquare,
  Palette,
  Plus,
  Shield,
  ShieldCheck,
  Sparkles,
  Wallet,
} from 'lucide-react';
import { AppHeader } from '@/components/layout/AppHeader';
import { useAuthSession } from '@/components/providers/auth-provider';
import { useAutoDismiss } from '@/hooks/useAutoDismiss';
import { BackButton } from '@/components/ui/BackButton';
import { SpotlightCard, SpotlightHeading } from '@/components/ui/spotlight-elements';
import { NativeAppDownloadsSection } from '@/components/downloads/NativeAppDownloadsSection';
import { PlatformWorkspaceSelectorCard } from '@/components/workspace/PlatformWorkspaceSelectorCard';
import { apiFetch, downloadAuthorizedFile, getExplicitTenantSlugFromLocation, setTenantSlug, tenantPath } from '@/lib/api';
import { clampNumber, sanitizePhoneInput, sanitizeSlugInput, validatePhoneClient } from '@/lib/validation';
import type { AuthUser, HallInfo, PaymentMethodRecord, PlanInfo, PlatformInvoiceRecord, SubscriptionTier } from '@/lib/types';

const CURRENCY_RATES: Record<'USD' | 'SAR' | 'YER', { symbol: string; mult: number }> = {
  USD: { symbol: '$', mult: 1 },
  SAR: { symbol: 'SAR ', mult: 3.75 },
  YER: { symbol: 'YER ', mult: 530 },
};

const TIERS: {
  code: SubscriptionTier;
  nameAr: string;
  nameEn: string;
  baseUsd: number;
  featuresAr: string[];
  featuresEn: string[];
}[] = [
  {
    code: 'BASIC',
    nameAr: 'الباقة الأساسية',
    nameEn: 'Basic',
    baseUsd: 79,
    featuresAr: ['قاعة واحدة وتقويم ذكي', 'بوابة عملاء ومخطط قاعة', 'فواتير PDF ثنائية اللغة'],
    featuresEn: ['1 Hall & smart calendar', 'Client portal & floor plan', 'Bilingual PDF invoices'],
  },
  {
    code: 'PRO',
    nameAr: 'الباقة الاحترافية',
    nameEn: 'Pro',
    baseUsd: 199,
    featuresAr: ['قاعة رئيسية متكاملة وتسعير فترات', 'محاسبة قيد مزدوج وميزان مراجعة', 'ربط واتساب وأمر تشغيل BEO'],
    featuresEn: ['Full single-hall & slot pricing', 'Double-entry ledger & trial balance', 'WhatsApp sync & live BEO'],
  },
  {
    code: 'ENTERPRISE',
    nameAr: 'باقة المؤسسات',
    nameEn: 'Enterprise',
    baseUsd: 499,
    featuresAr: [
      'نطاق CNAME مخصص وهوية بيضاء كاملة',
      'تطبيق ويندوز .exe وأندرويد .apk أوفلاين',
      'سجل تدقيق غير قابل للتعديل ودعم مخصص',
    ],
    featuresEn: [
      'Custom CNAME domain & white-label',
      'Offline Windows .exe & Android .apk',
      'Immutable audit vault & priority SLA',
    ],
  },
];

interface TenantOverview {
  id: string;
  name: string;
  slug: string;
  currency: string;
  subscription_tier: string;
  subscription_status: string;
  max_halls: number;
  halls_count: number;
  monthly_whatsapp_quota: number;
  whatsapp_used_this_month: number;
}

interface BrandingPayload {
  primary_color: string;
  accent_color: string;
  spotlight_color: string;
  default_theme: string;
  enable_spotlight: boolean;
  logo_light_url: string | null;
  logo_dark_url: string | null;
  favicon_url: string | null;
  hero_tagline_ar: string | null;
  hero_tagline_en: string | null;
}

const inputCls =
  'min-h-[42px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950';
const labelCls = 'mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300';

export default function SaasOwnerPortalPage() {
  const params = useParams<{ locale?: string }>();
  const locale: 'ar' | 'en' = params?.locale === 'en' ? 'en' : 'ar';
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);

  const { user, isAuthenticated, tenantSlug, loginSession } = useAuthSession();
  const pathname = usePathname() || `/${locale}/saas-portal`;
  const router = useRouter();
  const venueNameRef = useRef<HTMLInputElement>(null);
  const isOwnerOrStaff = user?.user_type === 'INTERNAL_STAFF' || user?.user_type === 'SUPER_ADMIN';
  const explicitSlug = getExplicitTenantSlugFromLocation(pathname);
  const effectiveWorkspaceSlug =
    explicitSlug || user?.tenant_slug || (user?.user_type !== 'SUPER_ADMIN' ? tenantSlug : '') || '';
  const hasActiveTenantWorkspace = Boolean(isAuthenticated && isOwnerOrStaff && effectiveWorkspaceSlug);

  const [displayCurrency, setDisplayCurrency] = useState<'USD' | 'SAR' | 'YER'>('USD');
  const [livePlans, setLivePlans] = useState<PlanInfo[]>([]);
  const [slugAvailable, setSlugAvailable] = useState<boolean | null>(null);
  const [platformMethods, setPlatformMethods] = useState<PaymentMethodRecord[]>([]);
  const [platformBillingNote, setPlatformBillingNote] = useState<{ ar: string; en: string } | null>(null);
  const [tenantBillingInvoices, setTenantBillingInvoices] = useState<PlatformInvoiceRecord[]>([]);
  const [copiedPlatformCode, setCopiedPlatformCode] = useState<string | null>(null);
  const [regForm, setRegForm] = useState({
    venue_name: '',
    slug: '',
    owner_name: '',
    owner_phone: '',
    owner_email: '',
    owner_password: '',
    currency: 'YER',
    subscription_tier: 'PRO' as SubscriptionTier,
    registration_mode: 'trial_30d' as 'trial_30d' | 'paid_permanent',
    billing_cycle: 'monthly' as 'monthly' | 'yearly',
    default_currency: 'YER' as 'YER' | 'SAR' | 'USD',
    selected_platform_payment_method: '',
    payment_transfer_reference: '',
  });
  const [regBusy, setRegBusy] = useState(false);
  const [regError, setRegError] = useState<string | null>(null);

  const [overview, setOverview] = useState<TenantOverview | null>(null);
  const [halls, setHalls] = useState<HallInfo[]>([]);
  const [branding, setBranding] = useState<BrandingPayload>({
    primary_color: '#D4AF37',
    accent_color: '#0F172A',
    spotlight_color: 'rgba(212, 175, 55, 0.18)',
    default_theme: 'DARK',
    enable_spotlight: true,
    logo_light_url: '',
    logo_dark_url: '',
    favicon_url: '',
    hero_tagline_ar: '',
    hero_tagline_en: '',
  });
  const [hallForm, setHallForm] = useState({
    name: '',
    name_ar: '',
    capacity_banquet: 300,
    capacity_theater: 500,
    base_price: 750000,
    cleaning_buffer_minutes: 120,
    combinable_with_hall_id: '',
  });
  const [editingHallId, setEditingHallId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useAutoDismiss(statusMsg, () => setStatusMsg(null), 4000);

  const rate = CURRENCY_RATES[displayCurrency];

  const calculatedPermanentFee = React.useMemo(() => {
    const liveMatch = livePlans.find((p) => p.tier === regForm.subscription_tier);
    const tierDef = TIERS.find((t) => t.code === regForm.subscription_tier) || TIERS[1];
    const billCur = regForm.default_currency;
    let monthlyAmt: number;
    if (liveMatch?.prices && typeof liveMatch.prices[billCur] === 'number') {
      monthlyAmt = Number(liveMatch.prices[billCur]);
    } else {
      monthlyAmt = Math.round(tierDef.baseUsd * CURRENCY_RATES[billCur].mult);
    }
    return regForm.billing_cycle === 'yearly' ? monthlyAmt * 10 : monthlyAmt;
  }, [livePlans, regForm.subscription_tier, regForm.default_currency, regForm.billing_cycle]);

  useEffect(() => {
    let alive = true;
    apiFetch<PlanInfo[]>(`/api/v1/public/plans?currency=${displayCurrency}`, { skipAuth: true })
      .then((plans) => {
        if (alive && Array.isArray(plans) && plans.length > 0) setLivePlans(plans);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [displayCurrency]);

  useEffect(() => {
    const clean = regForm.slug.toLowerCase().replace(/[^a-z0-9-]/g, '');
    if (clean.length < 3) {
      setSlugAvailable(null);
      return;
    }
    const timer = setTimeout(() => {
      apiFetch<{ available: boolean }>(`/api/v1/public/tenants/check-slug?slug=${encodeURIComponent(clean)}`, {
        skipAuth: true,
      })
        .then((res) => setSlugAvailable(res.available))
        .catch(() => setSlugAvailable(null));
    }, 350);
    return () => clearTimeout(timer);
  }, [regForm.slug]);

  const loadOwnerWorkspace = useCallback(async () => {
    if (!hasActiveTenantWorkspace) {
      setOverview(null);
      setHalls([]);
      setTenantBillingInvoices([]);
      setErrorMsg(null);
      return;
    }
    try {
      const [ov, hl, br, pb] = await Promise.all([
        apiFetch<TenantOverview>('/api/v1/tenant/overview', {}, effectiveWorkspaceSlug),
        apiFetch<HallInfo[]>('/api/v1/venue/halls', {}, effectiveWorkspaceSlug),
        apiFetch<BrandingPayload>('/api/v1/tenant/branding', {}, effectiveWorkspaceSlug),
        apiFetch<{ invoices: PlatformInvoiceRecord[] }>('/api/v1/tenant/platform-billing', {}, effectiveWorkspaceSlug).catch(
          () => null
        ),
      ]);
      setOverview(ov);
      setHalls(hl);
      if (pb?.invoices) setTenantBillingInvoices(pb.invoices);
      setBranding({
        ...br,
        logo_light_url: br.logo_light_url || '',
        logo_dark_url: br.logo_dark_url || '',
        favicon_url: br.favicon_url || '',
        hero_tagline_ar: br.hero_tagline_ar || '',
        hero_tagline_en: br.hero_tagline_en || '',
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : tr('تعذر تحميل بيانات المنشأة', 'Failed to load workspace'));
    }
  }, [effectiveWorkspaceSlug, hasActiveTenantWorkspace]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    loadOwnerWorkspace();
  }, [loadOwnerWorkspace]);

  useEffect(() => {
    apiFetch<{ methods: PaymentMethodRecord[]; billing_note_ar?: string; billing_note_en?: string }>(
      '/api/v1/public/platform/payment-methods',
      { skipAuth: true }
    )
      .then((res) => {
        const list = res.methods || [];
        setPlatformMethods(list);
        if (res.billing_note_ar || res.billing_note_en) {
          setPlatformBillingNote({ ar: res.billing_note_ar || '', en: res.billing_note_en || '' });
        }
        if (list.length > 0) {
          setRegForm((prev) => ({
            ...prev,
            selected_platform_payment_method: prev.selected_platform_payment_method || list[0].code,
          }));
        }
      })
      .catch(() => undefined);
  }, []);

  const handleRegisterVenue = async (e: React.FormEvent) => {
    e.preventDefault();
    const phoneCheck = validatePhoneClient(regForm.owner_phone, locale);
    if (!phoneCheck.valid) {
      setRegError(phoneCheck.error || tr('رقم الجوال غير صالح', 'Invalid owner phone number'));
      return;
    }
    const cleanSlug = sanitizeSlugInput(regForm.slug);
    if (cleanSlug.length < 3 || cleanSlug.startsWith('-') || cleanSlug.endsWith('-')) {
      setRegError(tr('المعرف (Slug) غير صالح (3–40 حرفاً إنجليزياً وأرقاماً).', 'Invalid subdomain slug (3–40 lowercase chars/digits/internal hyphens).'));
      return;
    }
    setRegBusy(true);
    setRegError(null);
    try {
      const isPaid = regForm.registration_mode === 'paid_permanent';
      const tierMap: Record<SubscriptionTier, string> = {
        BASIC: 'starter',
        PRO: 'pro',
        ENTERPRISE: 'enterprise',
      };
      const res = await apiFetch<{ slug: string; access_token: string; user: AuthUser }>(
        '/api/v1/public/tenants/register',
        {
          method: 'POST',
          skipAuth: true,
          body: {
            ...regForm,
            venue_name: regForm.venue_name.trim(),
            owner_name: regForm.owner_name.trim(),
            owner_phone: phoneCheck.normalized,
            slug: cleanSlug,
            owner_email: regForm.owner_email.trim() || null,
            preferred_lang: locale,
            registration_mode: regForm.registration_mode,
            plan_tier: tierMap[regForm.subscription_tier] || 'pro',
            billing_cycle: isPaid ? regForm.billing_cycle : 'monthly',
            default_currency: isPaid ? regForm.default_currency : regForm.currency === 'AED' ? 'USD' : regForm.currency,
            billing_currency: isPaid ? regForm.default_currency : displayCurrency,
            payment_method: isPaid ? regForm.selected_platform_payment_method || 'kuraimi' : null,
            selected_platform_payment_method: isPaid ? regForm.selected_platform_payment_method || 'KURAIMI' : null,
            payment_reference: isPaid ? regForm.payment_transfer_reference.trim() || null : null,
            payment_transfer_reference: isPaid ? regForm.payment_transfer_reference.trim() || null : null,
            ...(isPaid ? { payment_amount: calculatedPermanentFee } : {}),
          },
        }
      );
      loginSession(res.access_token, res.user, res.slug);
      setTenantSlug(res.slug);
      router.push(tenantPath(locale, res.slug, '/erp/dashboard'));
    } catch (err) {
      setRegError(err instanceof Error ? err.message : tr('فشل إنشاء المنشأة', 'Failed to register venue'));
      setRegBusy(false);
    }
  };

  const handleSaveHall = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const payload = {
        name: hallForm.name.trim(),
        name_ar: hallForm.name_ar.trim(),
        capacity_banquet: clampNumber(hallForm.capacity_banquet, 1, 50000),
        capacity_theater: clampNumber(hallForm.capacity_theater, 1, 50000),
        base_price: clampNumber(hallForm.base_price, 0),
        cleaning_buffer_minutes: clampNumber(hallForm.cleaning_buffer_minutes, 0, 1440),
        combinable_with_hall_id: hallForm.combinable_with_hall_id || null,
      };
      if (editingHallId) {
        await apiFetch(`/api/v1/venue/halls/${editingHallId}`, { method: 'PATCH', body: payload });
        setStatusMsg(tr('تم تحديث بيانات القاعة بنجاح.', 'Hall updated successfully.'));
      } else {
        await apiFetch('/api/v1/venue/halls', { method: 'POST', body: payload });
        setStatusMsg(tr('تمت إضافة القاعة بنجاح.', 'Hall added successfully.'));
      }
      setEditingHallId(null);
      setHallForm({
        name: '',
        name_ar: '',
        capacity_banquet: 300,
        capacity_theater: 500,
        base_price: 750000,
        cleaning_buffer_minutes: 120,
        combinable_with_hall_id: '',
      });
      await loadOwnerWorkspace();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : tr('فشل حفظ القاعة', 'Failed to save hall'));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      await apiFetch('/api/v1/tenant/branding', {
        method: 'PUT',
        body: {
          ...branding,
          logo_light_url: branding.logo_light_url?.trim() || null,
          logo_dark_url: branding.logo_dark_url?.trim() || null,
          favicon_url: branding.favicon_url?.trim() || null,
          hero_tagline_ar: branding.hero_tagline_ar?.trim() || null,
          hero_tagline_en: branding.hero_tagline_en?.trim() || null,
        },
      });
      setStatusMsg(tr('تم حفظ إعدادات الهوية البصرية.', 'White-label branding saved.'));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : tr('فشل حفظ الهوية البصرية', 'Failed to save branding'));
    } finally {
      setBusy(false);
    }
  };

  const activeSlug = overview?.slug || effectiveWorkspaceSlug || '';
  const waPct = overview?.monthly_whatsapp_quota
    ? Math.min(100, Math.round((overview.whatsapp_used_this_month / overview.monthly_whatsapp_quota) * 100))
    : 0;

  return (
    <div dir={isRtl ? 'rtl' : 'ltr'} className="min-h-screen w-full max-w-full min-w-0 overflow-x-clip bg-slate-50 dark:bg-slate-950">
      <AppHeader locale={locale} />

      <main className="mx-auto max-w-6xl min-w-0 space-y-12 px-4 py-10 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-4 text-start">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-3 py-1 text-xs font-bold text-amber-500">
              <Sparkles className="h-3.5 w-3.5" />
              {tr('بوابة عملاء إيفنت ليدجر (لملاك القاعات)', 'EventLedger Client Portal — Venue Owners')}
            </span>
            <SpotlightHeading as="h1" className="mt-2 text-2xl sm:text-4xl">
              {overview ? overview.name : tr('إدارة المنشآت والباقات والتفعيل الفوري', 'SaaS Venue Control Plane & Self-Onboarding')}
            </SpotlightHeading>
          </div>

          {hasActiveTenantWorkspace ? (
            <div className="flex flex-wrap gap-2">
              <Link
                href={tenantPath(locale, activeSlug, '/erp/dashboard')}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-4 py-2 text-xs font-bold text-slate-950"
              >
                <span>{tr('الدخول إلى نظام ERP', 'Open ERP Dashboard')}</span>
                <ArrowUpRight className="h-4 w-4" />
              </Link>
              <Link
                href={tenantPath(locale, activeSlug, '/venue')}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <span>{tr('معاينة واجهة الحجز', 'Open Public Storefront')}</span>
                <ArrowUpRight className="h-4 w-4" />
              </Link>
            </div>
          ) : isAuthenticated && user?.user_type === 'SUPER_ADMIN' ? (
            <div className="flex flex-wrap gap-2">
              <Link
                href={`/${locale}/admin`}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-4 py-2 text-xs font-bold text-slate-950"
              >
                <ShieldCheck className="h-4 w-4" />
                <span>{tr('لوحة تحكم مدير المنصة (/admin)', 'Platform Super Admin (/admin)')}</span>
              </Link>
              <button
                type="button"
                onClick={() => {
                  document.getElementById('onboarding')?.scrollIntoView({ behavior: 'smooth' });
                  setTimeout(() => venueNameRef.current?.focus(), 350);
                }}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Plus className="h-4 w-4" />
                <span>{tr('تفعيل منشأة جديدة', 'Onboard New Venue')}</span>
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  document.getElementById('onboarding')?.scrollIntoView({ behavior: 'smooth' });
                  setTimeout(() => venueNameRef.current?.focus(), 350);
                }}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-5 py-2 text-xs font-bold text-slate-950 shadow"
              >
                <Plus className="h-4 w-4" />
                <span>{tr('إنشاء حساب جديد لصالتك', 'Create Venue Account (Sign Up)')}</span>
              </button>
              <Link
                href={`/${locale}/staff-login`}
                className="inline-flex min-h-[42px] items-center rounded-xl border border-slate-300 bg-white px-5 py-2 text-xs font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                {tr('تسجيل دخول ملاك القاعات', 'Venue Owner Sign In')}
              </Link>
            </div>
          )}
        </div>

        {statusMsg && (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{statusMsg}</span>
          </div>
        )}
        {errorMsg && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-500">{errorMsg}</div>
        )}

        {/* Section A: Authenticated Venue Owner Control Plane */}
        {hasActiveTenantWorkspace ? (
          <section className="space-y-6">
            {overview && (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <SpotlightCard className="space-y-1 text-start">
                  <div className="text-xs text-slate-500">{tr('باقة الاشتراك', 'Subscription Tier')}</div>
                  <div className="font-mono text-xl font-extrabold text-[var(--brand-primary,#D4AF37)]">
                    {overview.subscription_tier} · {overview.subscription_status}
                  </div>
                  <div dir="ltr" className="font-mono text-xs text-slate-500">
                    /{overview.slug} ({overview.currency})
                  </div>
                </SpotlightCard>

                <SpotlightCard className="space-y-1 text-start">
                  <div className="text-xs text-slate-500">{tr('القاعات المستخدمة', 'Halls Provisioned')}</div>
                  <div className="font-mono text-xl font-extrabold">
                    {overview.halls_count} / {overview.max_halls}
                  </div>
                  <div className="text-xs text-slate-500">{tr('الحد الأقصى للباقة', 'Plan hall limit')}</div>
                </SpotlightCard>

                <SpotlightCard className="space-y-2 text-start">
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span className="inline-flex items-center gap-1">
                      <MessageSquare className="h-3.5 w-3.5" />
                      {tr('استهلاك واتساب الشهري', 'Monthly WhatsApp Quota')}
                    </span>
                    <span dir="ltr" className="font-mono font-bold">
                      {overview.whatsapp_used_this_month} / {overview.monthly_whatsapp_quota}
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                    <div className="h-full bg-[var(--brand-primary,#D4AF37)]" style={{ width: `${waPct}%` }} />
                  </div>
                </SpotlightCard>
              </div>
            )}

            <SpotlightCard className="space-y-5 text-start">
              <SpotlightHeading as="h2" className="flex items-center gap-2 text-lg">
                <Building2 className="h-5 w-5 text-[var(--brand-primary,#D4AF37)]" />
                <span>{tr('إدارة القاعة الرئيسية وتسعيرها', 'Primary Hall & Slot Capacity Manager')}</span>
              </SpotlightHeading>

              {halls.length > 0 && (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {halls.map((h) => (
                    <div
                      key={h.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-800"
                    >
                      <div>
                        <div className="font-bold">
                          {h.name_ar} / {h.name}
                        </div>
                        <div className="text-slate-500">
                          {tr('مآدب', 'Banquet')}: {h.capacity_banquet} · {tr('مسرح', 'Theater')}: {h.capacity_theater} ·{' '}
                          {tr('تنظيف', 'Buffer')}: {h.cleaning_buffer_minutes}m
                        </div>
                        <div dir="ltr" className="font-mono font-semibold text-amber-500">
                          {Number(h.base_price).toLocaleString()} {overview?.currency || 'YER'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingHallId(h.id);
                          setHallForm({
                            name: h.name,
                            name_ar: h.name_ar,
                            capacity_banquet: h.capacity_banquet,
                            capacity_theater: h.capacity_theater,
                            base_price: h.base_price,
                            cleaning_buffer_minutes: h.cleaning_buffer_minutes,
                            combinable_with_hall_id: h.combinable_with_hall_id || '',
                          });
                        }}
                        className="rounded-lg border border-slate-300 px-3 py-1.5 font-semibold hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700"
                      >
                        {tr('تعديل', 'Edit')}
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {halls.length >= (overview?.max_halls || 1) && !editingHallId ? (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-slate-600 dark:text-slate-300">
                  {tr(
                    `حد القاعات المسموح (${halls.length} / ${overview?.max_halls || 1}). اضغط «تعديل» لتحديث القاعات الحالية أو اطلب الترقية من ERP.`,
                    `Hall limit reached (${halls.length} / ${overview?.max_halls || 1}). Click Edit above or upgrade your plan in ERP.`
                  )}
                </div>
              ) : (
              <form onSubmit={handleSaveHall} className="grid grid-cols-1 gap-4 border-t border-slate-200 pt-4 dark:border-slate-800 sm:grid-cols-2 lg:grid-cols-3">
                <div>
                  <label className={labelCls}>{tr('اسم القاعة (إنجليزي)', 'Hall Name (EN)')}</label>
                  <input required className={inputCls} value={hallForm.name} onChange={(e) => setHallForm({ ...hallForm, name: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>{tr('اسم القاعة (عربي)', 'Hall Name (AR)')}</label>
                  <input required className={inputCls} value={hallForm.name_ar} onChange={(e) => setHallForm({ ...hallForm, name_ar: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>{tr('السعر الأساسي', 'Base Price')}</label>
                  <input type="number" min={0} required className={inputCls} value={hallForm.base_price} onChange={(e) => setHallForm({ ...hallForm, base_price: Number(e.target.value) })} />
                </div>
                <div>
                  <label className={labelCls}>{tr('سعة المآدب', 'Banquet Capacity')}</label>
                  <input type="number" min={10} required className={inputCls} value={hallForm.capacity_banquet} onChange={(e) => setHallForm({ ...hallForm, capacity_banquet: Number(e.target.value) })} />
                </div>
                <div>
                  <label className={labelCls}>{tr('سعة المسرح', 'Theater Capacity')}</label>
                  <input type="number" min={10} required className={inputCls} value={hallForm.capacity_theater} onChange={(e) => setHallForm({ ...hallForm, capacity_theater: Number(e.target.value) })} />
                </div>
                <div>
                  <label className={labelCls}>{tr('هامش التنظيف (دقيقة)', 'Cleaning Buffer (min)')}</label>
                  <input type="number" min={0} required className={inputCls} value={hallForm.cleaning_buffer_minutes} onChange={(e) => setHallForm({ ...hallForm, cleaning_buffer_minutes: Number(e.target.value) })} />
                </div>
                {halls.length > 1 && (
                  <div className="sm:col-span-2">
                    <label className={labelCls}>{tr('قابلة للدمج مع القاعة', 'Combinable Partition Hall')}</label>
                    <select className={inputCls} value={hallForm.combinable_with_hall_id} onChange={(e) => setHallForm({ ...hallForm, combinable_with_hall_id: e.target.value })}>
                      <option value="">{tr('لا يوجد دمج', 'None')}</option>
                      {halls
                        .filter((h) => h.id !== editingHallId)
                        .map((h) => (
                          <option key={h.id} value={h.id}>
                            {isRtl ? h.name_ar : h.name}
                          </option>
                        ))}
                    </select>
                  </div>
                )}
                <div className="flex items-end gap-2">
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-4 py-2 text-xs font-bold text-slate-950 disabled:opacity-50"
                  >
                    <Plus className="h-4 w-4" />
                    <span>{editingHallId ? tr('حفظ التعديل', 'Update Hall') : tr('إنشاء القاعة الرئيسية', 'Create Primary Hall')}</span>
                  </button>
                  {editingHallId && (
                    <BackButton
                      locale={locale}
                      showLabel
                      labelAr="رجوع"
                      labelEn="Back"
                      onClick={() => setEditingHallId(null)}
                      className="!min-h-[42px] px-3"
                    />
                  )}
                </div>
              </form>
              )}
            </SpotlightCard>

            <SpotlightCard className="space-y-4 text-start">
              <SpotlightHeading as="h2" className="flex items-center gap-2 text-lg">
                <Palette className="h-5 w-5 text-[var(--brand-primary,#D4AF37)]" />
                <span>{tr('الهوية البصرية البيضاء (Logos, Favicon & Colors)', 'White-Label Branding & Favicon Customizer')}</span>
              </SpotlightHeading>
              <form onSubmit={handleSaveBranding} className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <div>
                  <label className={labelCls}>{tr('اللون الأساسي', 'Primary Color')}</label>
                  <input type="color" className="h-10 w-full cursor-pointer rounded border border-slate-300" value={branding.primary_color} onChange={(e) => setBranding({ ...branding, primary_color: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>{tr('اللون الثانوي', 'Accent Color')}</label>
                  <input type="color" className="h-10 w-full cursor-pointer rounded border border-slate-300" value={branding.accent_color} onChange={(e) => setBranding({ ...branding, accent_color: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>{tr('لون التوهج (Spotlight)', 'Spotlight Glow')}</label>
                  <input dir="ltr" className={inputCls} value={branding.spotlight_color} onChange={(e) => setBranding({ ...branding, spotlight_color: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>{tr('رابط الشعار (الوضع الفاتح)', 'Light Logo URL')}</label>
                  <input dir="ltr" className={inputCls} value={branding.logo_light_url || ''} onChange={(e) => setBranding({ ...branding, logo_light_url: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>{tr('رابط الشعار (الوضع الداكن)', 'Dark Logo URL')}</label>
                  <input dir="ltr" className={inputCls} value={branding.logo_dark_url || ''} onChange={(e) => setBranding({ ...branding, logo_dark_url: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>{tr('رابط الأيقونة (Favicon URL)', 'Favicon URL')}</label>
                  <input dir="ltr" className={inputCls} value={branding.favicon_url || ''} onChange={(e) => setBranding({ ...branding, favicon_url: e.target.value })} />
                </div>
                <div className="sm:col-span-3">
                  <button type="submit" disabled={busy} className="min-h-[42px] rounded-lg bg-[var(--brand-primary,#D4AF37)] px-6 py-2 text-xs font-bold text-slate-950 disabled:opacity-50">
                    {tr('حفظ الهوية البصرية', 'Save White-Label Branding')}
                  </button>
                </div>
              </form>
            </SpotlightCard>

            {tenantBillingInvoices.length > 0 && (
              <SpotlightCard className="space-y-3 text-start">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <SpotlightHeading as="h2" className="flex items-center gap-2 text-lg">
                    <Wallet className="h-5 w-5 text-[var(--brand-primary,#D4AF37)]" />
                    <span>{tr('فواتير اشتراك منصة إيفنت ليدجر', 'EventLedger Subscription Invoices')}</span>
                  </SpotlightHeading>
                  <Link
                    href={tenantPath(locale, activeSlug, '/erp/settings/payments')}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold dark:border-slate-700"
                  >
                    {tr('إدارة السداد من ERP', 'Manage in ERP Payments')}
                  </Link>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {tenantBillingInvoices.map((inv) => (
                    <div key={inv.id} className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-800">
                      <div>
                        <div dir="ltr" className="font-mono font-bold">{inv.invoice_number} · {inv.amount} {inv.currency}</div>
                        <div className="text-[11px] text-slate-500">{inv.subscription_tier} · {inv.status}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          downloadAuthorizedFile(
                            `/api/v1/exports/platform-invoices/${inv.id}/pdf?locale=${locale}`,
                            `${inv.invoice_number}-${locale}.pdf`
                          )
                        }
                        className="inline-flex items-center gap-1 rounded border border-slate-300 px-2.5 py-1.5 font-semibold dark:border-slate-700"
                      >
                        <FileDown className="h-3.5 w-3.5" />
                        <span>PDF</span>
                      </button>
                    </div>
                  ))}
                </div>
              </SpotlightCard>
            )}
          </section>
        ) : (
          <PlatformWorkspaceSelectorCard locale={locale} mode="SAAS_PORTAL" />
        )}

        {/* Section B: Multi-Currency SaaS Subscription Tiers */}
        <section id="pricing" className="scroll-mt-20 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <SpotlightHeading as="h2" className="text-start text-2xl">
              {tr('باقات الاشتراك للمنشآت والقاعات', 'SaaS Subscription Tiers')}
            </SpotlightHeading>
            <div className="flex items-center gap-1 rounded-xl border border-slate-300 bg-white p-1 dark:border-slate-800 dark:bg-slate-900">
              {(['USD', 'SAR', 'YER'] as const).map((curr) => (
                <button
                  key={curr}
                  type="button"
                  onClick={() => setDisplayCurrency(curr)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    displayCurrency === curr ? 'bg-[var(--brand-primary,#D4AF37)] text-slate-950' : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {curr}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
            {TIERS.map((tier) => {
              const live = livePlans.find((p) => p.tier === tier.code);
              const selected = regForm.subscription_tier === tier.code;
              const amount =
                live?.price_monthly != null
                  ? `${rate.symbol}${Math.round(live.price_monthly).toLocaleString()}`
                  : `${rate.symbol}${Math.round(tier.baseUsd * rate.mult).toLocaleString()}`;
              const tierTitle = live ? (isRtl ? live.name_ar : live.name_en) : isRtl ? tier.nameAr : tier.nameEn;
              const tierFeats = live
                ? isRtl
                  ? live.features_ar
                  : live.features_en
                : isRtl
                  ? tier.featuresAr
                  : tier.featuresEn;
              return (
                <SpotlightCard
                  key={tier.code}
                  className={`flex flex-col justify-between text-start ${
                    selected ? 'border-[var(--brand-primary,#D4AF37)] ring-1 ring-[var(--brand-primary,#D4AF37)]' : ''
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-lg font-bold">{tierTitle}</span>
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-amber-500 dark:bg-slate-800">
                        {tier.code}
                      </span>
                    </div>
                    <div dir="ltr" className="mt-4 text-start font-mono text-3xl font-extrabold text-[var(--brand-primary,#D4AF37)]">
                      {amount}
                      <span className="text-xs font-normal text-slate-500">{tr(' / شهرياً', ' / mo')}</span>
                    </div>
                    {live && (
                      <div className="mt-2 flex flex-wrap gap-1.5 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                        <span className="rounded bg-slate-100 px-2 py-0.5 dark:bg-slate-800">
                          {tr(`حتى ${live.max_halls} قاعات`, `Up to ${live.max_halls} halls`)}
                        </span>
                        <span className="rounded bg-slate-100 px-2 py-0.5 dark:bg-slate-800">
                          {tr(
                            `${live.monthly_whatsapp_quota ?? 500} رسالة واتساب`,
                            `${live.monthly_whatsapp_quota ?? 500} WhatsApp/mo`
                          )}
                        </span>
                      </div>
                    )}
                    <ul className="mt-5 space-y-2.5 text-xs text-slate-600 dark:text-slate-300">
                      {tierFeats.map((feat) => (
                        <li key={feat} className="flex items-center gap-2">
                          <Check className="h-4 w-4 shrink-0 text-emerald-500" />
                          <span>{feat}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setRegForm({ ...regForm, subscription_tier: tier.code, currency: displayCurrency });
                      document.getElementById('onboarding')?.scrollIntoView({ behavior: 'smooth' });
                    }}
                    className={`mt-6 min-h-[44px] w-full rounded-xl py-2.5 text-xs font-bold transition ${
                      selected
                        ? 'bg-[var(--brand-primary,#D4AF37)] text-slate-950'
                        : 'border border-slate-300 bg-slate-50 text-slate-800 hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200'
                    }`}
                  >
                    {selected ? tr('✔ الباقة المختارة', '✔ Selected Plan') : tr('اختيار الباقة', 'Select Plan')}
                  </button>
                </SpotlightCard>
              );
            })}
          </div>
        </section>

        {/* Section C: Native Windows .exe & Android .apk Download Cards */}
        <NativeAppDownloadsSection locale={locale} mode="PLATFORM" tenantSlug={effectiveWorkspaceSlug || null} />

        {/* Section D: Create Venue Account (Sign Up) at Bottom */}
        <section id="onboarding" className="scroll-mt-20 grid grid-cols-1 gap-8 lg:grid-cols-5">
          <div className="space-y-4 text-start lg:col-span-2">
            <SpotlightHeading as="h2" className="text-start text-2xl">
              {tr('التفعيل الفوري لمنصة الصالة', 'Instant Venue Self-Onboarding')}
            </SpotlightHeading>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              {tr(
                'يقوم النظام تلقائياً بتجهيز النطاق الفرعي، دليل الحسابات المزدوج، إعدادات المحاسبة، وحساب المالك.',
                'Automatically provisions your subdomain, default double-entry Chart of Accounts, AccountingConfig, and OWNER account.'
              )}
            </p>
            <div
              data-testid="trial-30d-banner"
              className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-900 dark:text-emerald-200 space-y-1"
            >
              <p className="font-bold">
                {regForm.registration_mode === 'paid_permanent'
                  ? tr(
                      'اشتراك دائم ودفع مباشر — تفعيل فوري بدون انتهاء تجريبي',
                      'Permanent Direct Registration & Payment — No Trial Expiry'
                    )
                  : tr(
                      'فترة تجريبية مجانية لمدة شهر واحد (30 يوماً) — بدون دفع مسبق',
                      '1-Month (30-Day) Free Trial Included — Zero Upfront Payment'
                    )}
              </p>
              <p className="text-[11px] opacity-90">
                {regForm.registration_mode === 'paid_permanent'
                  ? tr(
                      'اختر الباقة ودورة الفوترة والعملة ووسيلة الدفع (كريمي / تحويل بنكي / نقدي) مع إمكانية إدخال رقم مرجع الحوالة.',
                      'Choose your plan tier, billing cycle, currency, and payment method (Kuraimi / Bank Transfer / Cash) with optional transfer reference.'
                    )
                  : tr(
                      'يبدأ حساب الصالة بتجربة مجانية 30 يوماً؛ وعند انتهاء المدة دون سداد يُعلّق الحساب مؤقتاً (SUSPENDED) حتى تأكيد الدفع.',
                      'Includes a 30-day free trial; if unpaid after 30 days, access pauses (SUSPENDED) until payment is confirmed.'
                    )}
              </p>
            </div>
            <div className="space-y-2 text-xs text-slate-600 dark:text-slate-300">
              <div className="flex items-center gap-2">
                <Building2 className="h-4 w-4 shrink-0 text-amber-500" />
                <span dir="ltr">{`https://${regForm.slug || 'your-venue'}.${(process.env.NEXT_PUBLIC_ROOT_DOMAIN || 'events-ye.services').split(':')[0]}`}</span>
              </div>
              <div className="flex items-center gap-2">
                <Shield className="h-4 w-4 shrink-0 text-emerald-500" />
                <span>{tr('عزل كامل لبيانات كل منشأة وقاعة', 'Strict per-organization isolated workspace database')}</span>
              </div>
            </div>

            {platformMethods.length > 0 && (
              <div className="space-y-2.5 rounded-2xl border border-amber-500/30 bg-amber-500/5 p-3.5 text-xs">
                <div className="flex items-center gap-2 font-bold text-amber-600 dark:text-amber-300">
                  <Landmark className="h-4 w-4 shrink-0" />
                  <span>{tr('حسابات وطرق السداد الرسمية لمنصة إيفنت ليدجر', 'Official EventLedger Platform Payment Channels')}</span>
                </div>
                {platformBillingNote && (
                  <p className="text-[11px] text-slate-600 dark:text-slate-300">
                    {isRtl ? platformBillingNote.ar : platformBillingNote.en}
                  </p>
                )}
                <div className="space-y-2">
                  {platformMethods.map((pm) => {
                    const num = pm.account_number || pm.iban || pm.merchant_code || '';
                    return (
                      <div key={pm.code} className="rounded-xl border border-slate-200 bg-white/80 p-2.5 dark:border-slate-800 dark:bg-slate-900/80">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold">{isRtl ? pm.label_ar : pm.label_en}</span>
                          <span className="font-mono text-[10px] text-slate-500">{pm.currency || 'USD'}</span>
                        </div>
                        {num && (
                          <div dir="ltr" className="mt-1 flex items-center justify-between gap-2 font-mono text-[11px]">
                            <span>{num}</span>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await navigator.clipboard.writeText(num);
                                  setCopiedPlatformCode(pm.code);
                                  setTimeout(() => setCopiedPlatformCode(null), 1500);
                                } catch {
                                  /* ignore */
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded border border-slate-300 px-1.5 py-0.5 text-[10px] dark:border-slate-700"
                            >
                              {copiedPlatformCode === pm.code ? <Check className="h-2.5 w-2.5 text-emerald-500" /> : <Copy className="h-2.5 w-2.5" />}
                              <span>{copiedPlatformCode === pm.code ? tr('نُسخ', 'Copied') : tr('نسخ', 'Copy')}</span>
                            </button>
                          </div>
                        )}
                        {pm.iban && <div dir="ltr" className="font-mono text-[10px] text-slate-500">IBAN: {pm.iban}</div>}
                        {pm.merchant_code && <div dir="ltr" className="font-mono text-[10px] text-slate-500">Merchant: {pm.merchant_code}</div>}
                        {(isRtl ? pm.instructions_ar : pm.instructions_en) && (
                          <p className="mt-1 text-[10px] text-slate-500">{isRtl ? pm.instructions_ar : pm.instructions_en}</p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <SpotlightCard className="text-start lg:col-span-3">
            <form onSubmit={handleRegisterVenue} className="space-y-4">
              {/* Dual-Mode Registration Switch: 30-Day Free Trial vs Permanent Direct Payment */}
              <div className="space-y-2">
                <span className={labelCls}>{tr('اختر مسار التسجيل والتفعيل', 'Choose Registration & Activation Mode')}</span>
                <div className="grid gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    data-testid="reg-mode-trial-30d"
                    onClick={() => setRegForm({ ...regForm, registration_mode: 'trial_30d' })}
                    className={`rounded-xl border-2 p-3 text-start transition ${
                      regForm.registration_mode === 'trial_30d'
                        ? 'border-emerald-500 bg-emerald-500/10'
                        : 'border-slate-200 hover:border-emerald-500/50 dark:border-slate-800'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-900 dark:text-white">
                        {tr('تجربة مجانية 30 يوماً', '30-Day Free Trial')}
                      </span>
                      <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-600 tabular-nums dark:text-emerald-300">
                        {tr('0 رسوم الآن', '0 Upfront')}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-300">
                      {tr('تفعيل فوري لمدة 30 يوماً بدون دفع مسبق.', 'Instant 30-day workspace activation with zero upfront fee.')}
                    </p>
                  </button>

                  <button
                    type="button"
                    data-testid="reg-mode-paid-permanent"
                    onClick={() => setRegForm({ ...regForm, registration_mode: 'paid_permanent' })}
                    className={`rounded-xl border-2 p-3 text-start transition ${
                      regForm.registration_mode === 'paid_permanent'
                        ? 'border-amber-500 bg-amber-500/10'
                        : 'border-slate-200 hover:border-amber-500/50 dark:border-slate-800'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-900 dark:text-white">
                        {tr('اشتراك دائم ودفع مباشر', 'Permanent Registration & Direct Payment')}
                      </span>
                      <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-300">
                        {tr('دائم', 'Permanent')}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-300">
                      {tr('اختر الباقة والفوترة والعملة ووسيلة الدفع وسجل المرجع.', 'Select plan tier, billing cycle, currency, payment method & reference.')}
                    </p>
                  </button>
                </div>
              </div>

              {regForm.registration_mode === 'paid_permanent' && (
                <div
                  data-testid="paid-permanent-config"
                  className="space-y-3 rounded-xl border border-amber-500/35 bg-amber-500/5 p-3.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2 dark:border-slate-800">
                    <span className="font-bold text-slate-900 dark:text-white">
                      {tr('إعدادات الباقة والدفع المباشر', 'Plan & Direct Payment Configuration')}
                    </span>
                    <span
                      data-testid="calculated-plan-fee"
                      dir="ltr"
                      className="font-mono text-sm font-extrabold text-amber-600 tabular-nums dark:text-amber-300"
                    >
                      {`${CURRENCY_RATES[regForm.default_currency].symbol}${calculatedPermanentFee.toLocaleString('en-US')} ${regForm.default_currency}`}
                    </span>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-3">
                    <div>
                      <label className={labelCls}>{tr('الباقة', 'Plan Tier')}</label>
                      <select
                        className={inputCls}
                        value={regForm.subscription_tier}
                        onChange={(e) => setRegForm({ ...regForm, subscription_tier: e.target.value as SubscriptionTier })}
                      >
                        <option value="BASIC">{tr('الأساسية (Starter / Basic)', 'Starter / Basic')}</option>
                        <option value="PRO">{tr('الاحترافية (Pro)', 'Pro')}</option>
                        <option value="ENTERPRISE">{tr('المؤسسات (Enterprise)', 'Enterprise')}</option>
                      </select>
                    </div>
                    <div>
                      <label className={labelCls}>{tr('دورة الفوترة', 'Billing Cycle')}</label>
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() => setRegForm({ ...regForm, billing_cycle: 'monthly' })}
                          className={`min-h-[42px] rounded-lg border text-xs font-bold ${
                            regForm.billing_cycle === 'monthly'
                              ? 'border-amber-500 bg-amber-500 text-slate-950'
                              : 'border-slate-300 dark:border-slate-700'
                          }`}
                        >
                          {tr('شهري', 'Monthly')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setRegForm({ ...regForm, billing_cycle: 'yearly' })}
                          className={`min-h-[42px] rounded-lg border text-xs font-bold ${
                            regForm.billing_cycle === 'yearly'
                              ? 'border-amber-500 bg-amber-500 text-slate-950'
                              : 'border-slate-300 dark:border-slate-700'
                          }`}
                        >
                          {tr('سنوي', 'Annual')}
                        </button>
                      </div>
                    </div>
                    <div>
                      <label className={labelCls}>{tr('عملة الفوترة', 'Billing Currency')}</label>
                      <select
                        className={inputCls}
                        value={regForm.default_currency}
                        onChange={(e) =>
                          setRegForm({
                            ...regForm,
                            default_currency: e.target.value as 'YER' | 'SAR' | 'USD',
                            currency: e.target.value,
                          })
                        }
                      >
                        <option value="YER">YER</option>
                        <option value="SAR">SAR</option>
                        <option value="USD">USD</option>
                      </select>
                    </div>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs">
                <span>{tr('الباقة المختارة:', 'Selected Subscription Tier:')}</span>
                <strong className="font-mono text-amber-500">{regForm.subscription_tier}</strong>
              </div>
              {regError && <p className="rounded-lg bg-rose-500/10 p-2.5 text-xs text-rose-500">{regError}</p>}
              <div>
                <label className={labelCls}>{tr('اسم المنشأة / القاعة', 'Venue Name')}</label>
                <input ref={venueNameRef} required minLength={2} maxLength={120} className={inputCls} value={regForm.venue_name} onChange={(e) => setRegForm({ ...regForm, venue_name: e.target.value })} />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className={labelCls}>{tr('المعرف (Subdomain Slug)', 'Subdomain Slug')}</label>
                  <input
                    required
                    dir="ltr"
                    minLength={3}
                    maxLength={40}
                    className={`${inputCls} font-mono`}
                    value={regForm.slug}
                    onChange={(e) => setRegForm({ ...regForm, slug: sanitizeSlugInput(e.target.value) })}
                  />
                  {slugAvailable !== null && (
                    <p className={`mt-1 text-[11px] ${slugAvailable ? 'text-emerald-500' : 'text-rose-500'}`}>
                      {slugAvailable ? tr('النطاق متاح', 'Slug available') : tr('النطاق محجوز أو غير صالح', 'Slug unavailable')}
                    </p>
                  )}
                </div>
                <div>
                  <label className={labelCls}>{tr('العملة', 'Currency')}</label>
                  <select className={inputCls} value={regForm.currency} onChange={(e) => setRegForm({ ...regForm, currency: e.target.value })}>
                    <option value="YER">YER</option>
                    <option value="SAR">SAR</option>
                    <option value="USD">USD</option>
                    <option value="AED">AED</option>
                  </select>
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className={labelCls}>{tr('اسم المالك', 'Owner Full Name')}</label>
                  <input required minLength={2} maxLength={120} className={inputCls} value={regForm.owner_name} onChange={(e) => setRegForm({ ...regForm, owner_name: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>{tr('الجوال / واتساب', 'Owner Phone')}</label>
                  <input
                    required
                    dir="ltr"
                    type="tel"
                    inputMode="tel"
                    maxLength={16}
                    placeholder="+967770000000"
                    className={inputCls}
                    value={regForm.owner_phone}
                    onChange={(e) => setRegForm({ ...regForm, owner_phone: sanitizePhoneInput(e.target.value) })}
                  />
                  {regForm.owner_phone.trim().length > 0 && !validatePhoneClient(regForm.owner_phone, locale).valid && (
                    <p className="mt-1 text-[11px] text-rose-500">{validatePhoneClient(regForm.owner_phone, locale).error}</p>
                  )}
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className={labelCls}>{tr('البريد الإلكتروني', 'Owner Email')}</label>
                  <input type="email" dir="ltr" maxLength={160} className={inputCls} value={regForm.owner_email} onChange={(e) => setRegForm({ ...regForm, owner_email: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>{tr('كلمة المرور', 'Password')}</label>
                  <input type="password" required minLength={8} className={inputCls} value={regForm.owner_password} onChange={(e) => setRegForm({ ...regForm, owner_password: e.target.value })} />
                </div>
              </div>
              {regForm.registration_mode === 'paid_permanent' && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className={labelCls}>{tr('وسيلة سداد اشتراك المنصة', 'Platform Payment Channel')}</label>
                    <select
                      className={inputCls}
                      value={regForm.selected_platform_payment_method || 'kuraimi'}
                      onChange={(e) => setRegForm({ ...regForm, selected_platform_payment_method: e.target.value })}
                    >
                      <option value="kuraimi">{tr('بنك الكريمي (Kuraimi)', 'Kuraimi Bank')}</option>
                      <option value="bank_transfer">{tr('تحويل بنكي (Bank Transfer)', 'Bank Transfer')}</option>
                      <option value="cash">{tr('نقدي مباشر (Cash)', 'Cash')}</option>
                      {platformMethods
                        .filter((pm) => !['kuraimi', 'bank_transfer', 'cash'].includes(pm.code.toLowerCase()))
                        .map((pm) => (
                          <option key={pm.code} value={pm.code}>
                            {isRtl ? pm.label_ar : pm.label_en}
                          </option>
                        ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>{tr('مرجع الحوالة (اختياري الآن)', 'Transfer Reference (optional now)')}</label>
                    <input
                      dir="ltr"
                      data-testid="payment-reference-input"
                      className={inputCls}
                      value={regForm.payment_transfer_reference}
                      onChange={(e) => setRegForm({ ...regForm, payment_transfer_reference: e.target.value })}
                      placeholder="REF-2026..."
                    />
                  </div>
                </div>
              )}
              <button
                type="submit"
                disabled={regBusy}
                className="min-h-[44px] w-full rounded-xl bg-[var(--brand-primary,#D4AF37)] py-3 text-sm font-bold text-slate-950 shadow transition hover:opacity-90 disabled:opacity-50"
              >
                {regBusy
                  ? tr('جاري إنشاء المنشأة...', 'Provisioning Venue...')
                  : regForm.registration_mode === 'paid_permanent'
                    ? tr('تأكيد الدفع وتفعيل المنشأة الدائمة', 'Confirm Payment & Launch Permanent Venue')
                    : tr('تفعيل التجربة المجانية 30 يوماً والدخول إلى ERP', 'Start 30-Day Free Trial & Launch ERP')}
              </button>
            </form>
          </SpotlightCard>
        </section>
      </main>
    </div>
  );
}

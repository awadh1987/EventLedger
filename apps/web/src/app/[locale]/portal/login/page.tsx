'use client';

import React, { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { KeyRound, Loader2, MessageSquare, RefreshCw, UserRound, X } from 'lucide-react';
import { apiFetch, createIdempotencyKey, setTenantSlug, tenantPath } from '@/lib/api';
import { sanitizePhoneInput, validatePhoneClient } from '@/lib/validation';
import { useActionLock } from '@/hooks/useActionLock';
import { useAutoDismiss } from '@/hooks/useAutoDismiss';
import { useAuth } from '@/components/providers/auth-provider';
import { useTenantBranding } from '@/components/providers/theme-branding-provider';
import { AppHeader } from '@/components/layout/AppHeader';
import { BackButton } from '@/components/ui/BackButton';
import { SpotlightCard, SpotlightHeading } from '@/components/ui/spotlight-elements';
import type { AuthUser } from '@/lib/types';

type Tab = 'SIGN_IN' | 'REGISTER' | 'RESET';

interface AuthResponse {
  status: string;
  access_token?: string;
  user?: AuthUser;
  dev_otp?: string;
  otp_channel?: string;
  delivery_status?: string;
  masked_phone?: string;
  masked_destination?: string;
  resend_cooldown_seconds?: number;
}

const showDemo = process.env.NEXT_PUBLIC_ENABLE_DEMO === 'true';
const DEMO_CLIENT = {
  id: process.env.NEXT_PUBLIC_DEMO_CLIENT_ID || '',
  pw: process.env.NEXT_PUBLIC_DEMO_CLIENT_PW || '',
};

const inputCls =
  'min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950';
const labelCls = 'mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400';
const btnCls =
  'min-h-[44px] w-full rounded-lg bg-[var(--brand-primary,#D4AF37)] py-2.5 text-sm font-bold text-slate-950 disabled:opacity-60';

function ClientPortalLoginInner() {
  const params = useParams<{ locale: string }>();
  const locale: 'ar' | 'en' = params?.locale === 'en' ? 'en' : 'ar';
  const isRtl = locale === 'ar';
  const router = useRouter();
  const pathname = usePathname() || '/';
  const searchParams = useSearchParams();
  const { loginSession, tenantSlug } = useAuth();
  const branding = useTenantBranding();
  const tr = (ar: string, en: string) => (isRtl ? ar : en);

  const hasSlugInPath = /^\/(?:ar|en)\/t\/([a-z0-9-]+)/i.test(pathname);
  const [venues, setVenues] = useState<{ name: string; slug: string }[]>([]);
  const [selectedSlug, setSelectedSlug] = useState<string>(tenantSlug || '');

  useEffect(() => {
    setSelectedSlug(tenantSlug || '');
  }, [tenantSlug]);

  useEffect(() => {
    if (hasSlugInPath) return;
    let alive = true;
    apiFetch<{ tenants: { name: string; slug: string }[] }>('/api/v1/public/tenants', { skipAuth: true })
      .then((res) => {
        if (!alive || !res.tenants?.length) return;
        setVenues(res.tenants);
        setSelectedSlug((prev) => (res.tenants.some((v) => v.slug === prev) ? prev : res.tenants[0].slug));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [hasSlugInPath]);

  const effectiveSlug = hasSlugInPath ? tenantSlug : selectedSlug;

  const initialTab: Tab = searchParams.get('tab') === 'register' ? 'REGISTER' : 'SIGN_IN';
  const [tab, setTab] = useState<Tab>(initialTab);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [clientCategory, setClientCategory] = useState<'INDIVIDUAL_B2C' | 'CORPORATE_B2B'>('INDIVIDUAL_B2C');
  const [companyName, setCompanyName] = useState('');
  const [taxId, setTaxId] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [twoFaRequired, setTwoFaRequired] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [otpChannel, setOtpChannel] = useState<string>('WHATSAPP');
  const [otpDeliveryStatus, setOtpDeliveryStatus] = useState<string>('');
  const [maskedDestination, setMaskedDestination] = useState<string>('');
  const [resendCooldown, setResendCooldown] = useState<number>(0);
  const [newPassword, setNewPassword] = useState('');
  const [devOtp, setDevOtp] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [bookingCode, setBookingCode] = useState<string | null>(null);
  const { busy, isBusy, runLocked } = useActionLock();
  const isSubmitting = loading || busy;

  useAutoDismiss(info, () => setInfo(null), 4000, Boolean(info && !twoFaRequired && !otpSent));

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = window.setTimeout(() => setResendCooldown((prev) => Math.max(0, prev - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [resendCooldown]);

  useEffect(() => {
    if (searchParams.get('tab') === 'register') setTab('REGISTER');
  }, [searchParams]);

  useEffect(() => {
    const code = searchParams.get('booking');
    try {
      const raw = localStorage.getItem('el_pending_booking');
      const pending = raw ? (JSON.parse(raw) as { booking_code?: string; client_phone?: string }) : null;
      if (code || pending?.booking_code) {
        setBookingCode(code || pending?.booking_code || null);
      }
      if (pending?.client_phone) {
        setIdentifier((prev) => prev || pending.client_phone || '');
      }
    } catch {
      if (code) setBookingCode(code);
    }
  }, [searchParams]);

  const switchTab = (next: Tab) => {
    setTab(next);
    setTwoFaRequired(false);
    setOtpSent(false);
    setOtpCode('');
    setDevOtp(null);
    setError(null);
    setInfo(null);
  };

  const finish = (token: string, user: AuthUser): boolean => {
    if (user.user_type === 'SUPER_ADMIN' || user.user_type === 'INTERNAL_STAFF') {
      setError(
        tr(
          'هذا حساب موظف. استخدم تسجيل دخول الموظفين والملاك.',
          'This is a staff account. Please use the Venue Staff & Owner sign-in.'
        )
      );
      return false;
    }
    const targetSlug = user.tenant_slug || effectiveSlug;
    loginSession(token, user, targetSlug);
    router.replace(tenantPath(locale, targetSlug, '/portal/dashboard'));
    return true;
  };

  const run = async (fn: () => Promise<void>) => {
    await runLocked('portal-auth', async () => {
      setError(null);
      setInfo(null);
      setLoading(true);
      try {
        await fn();
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('حدث خطأ', 'Something went wrong'));
      } finally {
        setLoading(false);
      }
    });
  };

  const onSignIn = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const res = await apiFetch<AuthResponse>(
        '/api/v1/auth/login',
        {
          method: 'POST',
          body: { identifier: identifier.trim(), password },
          skipAuth: true,
        },
        effectiveSlug
      );
      if (res.status === 'OTP_REQUIRED') {
        setTwoFaRequired(true);
        setOtpCode('');
        setOtpChannel((res.otp_channel || 'WHATSAPP').toUpperCase());
        setOtpDeliveryStatus(res.delivery_status || 'SIMULATED_FALLBACK');
        setMaskedDestination(res.masked_destination || res.masked_phone || '');
        setResendCooldown(Math.max(15, res.resend_cooldown_seconds || 30));
        if (res.dev_otp) setDevOtp(res.dev_otp);
        const dest = res.masked_destination || res.masked_phone || '';
        setInfo(
          tr(
            `تم إرسال رمز التحقق الثنائي (OTP) عبر واتساب${dest ? ` إلى ${dest}` : ''}. أدخله لإكمال تسجيل الدخول.`,
            `A 2FA verification code (OTP) has been dispatched via WhatsApp${dest ? ` to ${dest}` : ''}. Enter it to complete sign-in.`
          )
        );
      } else if (res.access_token && res.user) {
        finish(res.access_token, res.user);
      }
    });
  };

  const onResend2faOtp = () => {
    if (resendCooldown > 0) return;
    return runLocked('portal-resend-2fa', async () => {
      setError(null);
      try {
        const res = await apiFetch<AuthResponse>(
          '/api/v1/auth/otp-request',
          {
            method: 'POST',
            body: { identifier: identifier.trim(), password, purpose: '2FA' },
            skipAuth: true,
            idempotencyKey: createIdempotencyKey('portal2fa'),
          },
          effectiveSlug
        );
        setOtpChannel((res.otp_channel || 'WHATSAPP').toUpperCase());
        setOtpDeliveryStatus(res.delivery_status || 'SIMULATED_FALLBACK');
        setMaskedDestination(res.masked_destination || res.masked_phone || '');
        setResendCooldown(Math.max(15, res.resend_cooldown_seconds || 30));
        setDevOtp(res.dev_otp ?? null);
        setInfo(
          tr(
            `تمت إعادة إرسال رمز التحقق عبر ${res.otp_channel || 'WHATSAPP'}.`,
            `Verification code re-sent via ${res.otp_channel || 'WHATSAPP'}.`
          )
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر إعادة الإرسال', 'Resend failed'));
      }
    });
  };

  const onVerify2faOtp = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const res = await apiFetch<AuthResponse>(
        '/api/v1/auth/otp-login',
        {
          method: 'POST',
          body: { identifier: identifier.trim(), otp_code: otpCode.trim() },
          skipAuth: true,
        },
        effectiveSlug
      );
      if (res.access_token && res.user) {
        finish(res.access_token, res.user);
      }
    });
  };

  const onRegister = (e: React.FormEvent) => {
    e.preventDefault();
    const phoneCheck = validatePhoneClient(phone, locale);
    if (!phoneCheck.valid) {
      setError(phoneCheck.error || tr('رقم الجوال غير صالح', 'Invalid phone number'));
      return;
    }
    void run(async () => {
      const res = await apiFetch<AuthResponse>(
        '/api/v1/auth/register-client',
        {
          method: 'POST',
          body: {
            full_name: fullName.trim(),
            phone: phoneCheck.normalized,
            email: email.trim() || null,
            password,
            client_category: clientCategory,
            company_name: clientCategory === 'CORPORATE_B2B' ? companyName.trim() || null : null,
            tax_id: clientCategory === 'CORPORATE_B2B' ? taxId.trim() || null : null,
          },
          skipAuth: true,
        },
        effectiveSlug
      );
      if (res.access_token && res.user) finish(res.access_token, res.user);
    });
  };

  const dispatchResetOtp = async () => {
    const res = await apiFetch<AuthResponse>(
      '/api/v1/auth/otp-request',
      {
        method: 'POST',
        body: { identifier: identifier.trim(), purpose: 'PASSWORD_RESET' },
        skipAuth: true,
        idempotencyKey: createIdempotencyKey('portalrst'),
      },
      effectiveSlug
    );
    setOtpSent(true);
    setOtpChannel((res.otp_channel || 'WHATSAPP').toUpperCase());
    setOtpDeliveryStatus(res.delivery_status || 'SIMULATED_FALLBACK');
    setMaskedDestination(res.masked_destination || res.masked_phone || '');
    setResendCooldown(Math.max(15, res.resend_cooldown_seconds || 30));
    setDevOtp(res.dev_otp ?? null);
    setInfo(
      tr(
        `تم إرسال رمز التحقق عبر ${res.otp_channel || 'WHATSAPP'} (${res.delivery_status || 'SENT'}).`,
        `Verification code dispatched via ${res.otp_channel || 'WHATSAPP'} (${res.delivery_status || 'SENT'}).`
      )
    );
  };

  const onRequestOtp = (e: React.FormEvent) => {
    e.preventDefault();
    void run(dispatchResetOtp);
  };

  const onResetPassword = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await apiFetch<{ status: string }>(
        '/api/v1/auth/reset-password',
        {
          method: 'POST',
          body: { identifier: identifier.trim(), otp_code: otpCode.trim(), new_password: newPassword },
          skipAuth: true,
        },
        effectiveSlug
      );
      setOtpSent(false);
      setOtpCode('');
      setNewPassword('');
      setDevOtp(null);
      setTab('SIGN_IN');
      setPassword('');
      setInfo(tr('تم تغيير كلمة المرور. سجّل الدخول الآن.', 'Password updated. You can sign in now.'));
    });
  };

  const tabs: { key: Tab; label: string }[] = [
    { key: 'SIGN_IN', label: tr('دخول العميل', 'Client Sign In') },
    { key: 'REGISTER', label: tr('إنشاء حساب عميل', 'New Client Registration') },
    { key: 'RESET', label: tr('نسيت كلمة المرور / OTP', 'Forgot Password / OTP Reset') },
  ];

  const handlePortalStepBack = () => {
    if (isSubmitting) return;
    setError(null);
    if (tab === 'SIGN_IN' && twoFaRequired) {
      setTwoFaRequired(false);
      setOtpCode('');
      setDevOtp(null);
      setInfo(null);
      return;
    }
    if (tab === 'RESET' && otpSent) {
      setOtpSent(false);
      setOtpCode('');
      setDevOtp(null);
      setInfo(null);
      return;
    }
    switchTab('SIGN_IN');
  };

  const hasSubStep = (tab === 'SIGN_IN' && twoFaRequired) || tab === 'REGISTER' || tab === 'RESET';

  return (
    <div dir={isRtl ? 'rtl' : 'ltr'} className="min-h-screen w-full max-w-full min-w-0 overflow-x-clip bg-slate-50 dark:bg-slate-950">
      <AppHeader locale={locale} />
      <main className="mx-auto flex w-full max-w-md min-w-0 flex-col gap-4 px-3 py-8 sm:px-4 sm:py-12">
        <SpotlightCard className="space-y-5 p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <UserRound className="h-6 w-6 shrink-0 text-[var(--brand-primary,#D4AF37)]" />
              <SpotlightHeading as="h1" className="text-lg sm:text-xl">
                {tr('بوابة العميل', 'Client Portal')}
                {hasSlugInPath ? ` — ${branding.venueName}` : ''}
              </SpotlightHeading>
            </div>
            {hasSubStep && (
              <BackButton
                locale={locale}
                showLabel
                compact
                disabled={isSubmitting}
                labelAr="رجوع"
                labelEn="Back"
                onClick={handlePortalStepBack}
              />
            )}
          </div>

          {!hasSlugInPath && venues.length > 0 && (
            <div>
              <label className={labelCls} htmlFor="cp-venue">
                {tr('اختر القاعة / المنشأة', 'Select Venue Workspace')}
              </label>
              <select
                id="cp-venue"
                value={selectedSlug}
                onChange={(e) => {
                  setSelectedSlug(e.target.value);
                  setTenantSlug(e.target.value);
                }}
                className={inputCls}
              >
                <option value="">{tr('دخول موحد عبر إيفنت ليدجر (تلقائي)', 'Unified EventLedger Sign In (Auto-Detect)')}</option>
                {venues.map((v) => (
                  <option key={v.slug} value={v.slug}>
                    {v.name} (/{v.slug})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div role="tablist" className="flex gap-1 border-b border-slate-200 dark:border-slate-800">
            {tabs.map((tb) => (
              <button
                key={tb.key}
                type="button"
                role="tab"
                aria-selected={tab === tb.key}
                onClick={() => switchTab(tb.key)}
                className={`-mb-px flex-1 border-b-2 px-1 py-2 text-[11px] leading-tight transition ${
                  tab === tb.key
                    ? 'border-[var(--brand-primary)] font-semibold text-slate-900 dark:text-white'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                {tb.label}
              </button>
            ))}
          </div>

          {bookingCode && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-600 dark:text-amber-300">
              {tr(
                `تم تسجيل حجزك (${bookingCode}). سجّل الدخول برقم جوالك وكلمة المرور أو اطلب رمز OTP.`,
                `Booking ${bookingCode} is reserved. Sign in with your phone and password or request an OTP.`
              )}
            </div>
          )}
          {info && (
            <div className="flex items-start justify-between gap-2 rounded-lg bg-emerald-500/10 p-2.5 text-xs text-emerald-600 dark:text-emerald-300">
              <span className="min-w-0 flex-1 break-words">{info}</span>
              <button type="button" onClick={() => setInfo(null)} aria-label={tr('إغلاق', 'Dismiss')} className="shrink-0 p-0.5">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          {error && (
            <div role="alert" className="flex items-start justify-between gap-2 rounded-lg bg-red-500/10 p-2.5 text-xs text-red-500">
              <span className="min-w-0 flex-1 break-words">{error}</span>
              <button type="button" onClick={() => setError(null)} aria-label={tr('إغلاق', 'Dismiss')} className="shrink-0 p-0.5">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {tab === 'SIGN_IN' && !twoFaRequired && (
            <form onSubmit={onSignIn} className="space-y-4">
              <div>
                <label className={labelCls} htmlFor="cp-id">
                  {tr('البريد الإلكتروني أو رقم الجوال', 'Email or Phone')}
                </label>
                <input id="cp-id" dir="ltr" disabled={isSubmitting} required value={identifier} onChange={(e) => setIdentifier(e.target.value)} className={inputCls} />
              </div>
              <div>
                <label className={labelCls} htmlFor="cp-pw">
                  {tr('كلمة المرور', 'Password')}
                </label>
                <input id="cp-pw" type="password" disabled={isSubmitting} required value={password} onChange={(e) => setPassword(e.target.value)} className={inputCls} />
              </div>
              <button type="submit" disabled={isSubmitting} className={`${btnCls} inline-flex items-center justify-center gap-1.5`}>
                {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{isSubmitting ? tr('جارٍ الدخول...', 'Signing in...') : tr('دخول', 'Sign In')}</span>
              </button>
              {showDemo && DEMO_CLIENT.id && DEMO_CLIENT.pw && (
                <button
                  type="button"
                  onClick={() => {
                    setIdentifier(DEMO_CLIENT.id);
                    setPassword(DEMO_CLIENT.pw);
                  }}
                  className="flex w-full items-center justify-center gap-1 rounded border border-slate-200 px-2 py-1.5 text-[11px] hover:border-[var(--brand-primary)] dark:border-slate-800"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  {tr('تعبئة عميل تجريبي', 'Fill demo client')} ({DEMO_CLIENT.id})
                </button>
              )}
            </form>
          )}

          {tab === 'SIGN_IN' && twoFaRequired && (
            <form onSubmit={onVerify2faOtp} className="space-y-4">
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-start text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-bold text-emerald-700 dark:text-emerald-300">
                    <MessageSquare className="h-4 w-4" />
                    {otpChannel === 'WHATSAPP'
                      ? tr('التحقق عبر واتساب (WhatsApp 2FA)', 'WhatsApp 2FA Verification')
                      : `${otpChannel} 2FA`}
                  </span>
                  {otpDeliveryStatus && (
                    <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                      {otpDeliveryStatus}
                    </span>
                  )}
                </div>
                {maskedDestination && (
                  <div dir="ltr" className="mt-1.5 inline-block rounded bg-white/80 px-2 py-0.5 font-mono text-[11px] font-bold text-slate-800 dark:bg-slate-900 dark:text-slate-100">
                    {maskedDestination}
                  </div>
                )}
              </div>
              {devOtp && (
                <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-500">
                  {tr('رمز التطوير', 'Dev OTP')}: {devOtp}
                </div>
              )}
              <div>
                <label className={labelCls} htmlFor="cp-2fa-otp">
                  {tr('رمز التحقق الثنائي عبر واتساب (6 أرقام)', 'WhatsApp 2FA OTP Code (6 digits)')}
                </label>
                <input
                  id="cp-2fa-otp"
                  dir="ltr"
                  required
                  maxLength={6}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                  className={`${inputCls} text-center font-mono text-lg tracking-widest`}
                />
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                <button type="submit" disabled={isSubmitting} className={`${btnCls} inline-flex flex-1 items-center justify-center gap-1.5`}>
                  {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>{isSubmitting ? tr('جارٍ التحقق...', 'Verifying...') : tr('تأكيد ودخول البوابة', 'Verify WhatsApp OTP')}</span>
                </button>
                <button
                  type="button"
                  disabled={resendCooldown > 0 || isSubmitting || isBusy('portal-resend-2fa')}
                  onClick={() => void onResend2faOtp()}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200"
                >
                  {isBusy('portal-resend-2fa') ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {resendCooldown > 0
                      ? tr(`إعادة إرسال (${resendCooldown}ث)`, `Resend (${resendCooldown}s)`)
                      : tr('إعادة إرسال واتساب', 'Resend WhatsApp')}
                  </span>
                </button>
                <BackButton
                  locale={locale}
                  showLabel
                  disabled={isSubmitting}
                  labelAr="رجوع"
                  labelEn="Back"
                  onClick={handlePortalStepBack}
                  className="!min-h-[44px] px-3"
                />
              </div>
            </form>
          )}

          {tab === 'REGISTER' && (
            <form onSubmit={onRegister} className="space-y-3.5">
              <div>
                <label className={labelCls}>{tr('نوع الحساب', 'Client Type')}</label>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setClientCategory('INDIVIDUAL_B2C')}
                    className={`min-h-[40px] rounded-lg border text-xs font-semibold ${
                      clientCategory === 'INDIVIDUAL_B2C'
                        ? 'border-[var(--brand-primary)] bg-[var(--brand-primary)]/15 text-slate-900 dark:text-white'
                        : 'border-slate-300 dark:border-slate-700'
                    }`}
                  >
                    {tr('أفراد (B2C)', 'Individual (B2C)')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setClientCategory('CORPORATE_B2B')}
                    className={`min-h-[40px] rounded-lg border text-xs font-semibold ${
                      clientCategory === 'CORPORATE_B2B'
                        ? 'border-[var(--brand-primary)] bg-[var(--brand-primary)]/15 text-slate-900 dark:text-white'
                        : 'border-slate-300 dark:border-slate-700'
                    }`}
                  >
                    {tr('شركات (B2B)', 'Corporate (B2B)')}
                  </button>
                </div>
              </div>

              {clientCategory === 'CORPORATE_B2B' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className={labelCls} htmlFor="cp-company">
                      {tr('اسم الشركة', 'Company Name')}
                    </label>
                    <input id="cp-company" required value={companyName} onChange={(e) => setCompanyName(e.target.value)} className={inputCls} />
                  </div>
                  <div>
                    <label className={labelCls} htmlFor="cp-tax">
                      {tr('الرقم الضريبي / السجل', 'Tax / CR ID')}
                    </label>
                    <input id="cp-tax" dir="ltr" required value={taxId} onChange={(e) => setTaxId(e.target.value)} className={inputCls} />
                  </div>
                </div>
              )}

              <div>
                <label className={labelCls} htmlFor="cp-name">
                  {tr('الاسم الكامل', 'Full Name')}
                </label>
                <input id="cp-name" required minLength={2} value={fullName} onChange={(e) => setFullName(e.target.value)} className={inputCls} />
              </div>
              <div>
                <label className={labelCls} htmlFor="cp-phone">
                  {tr('الجوال / واتساب', 'Phone / WhatsApp')}
                </label>
                <input
                  id="cp-phone"
                  dir="ltr"
                  type="tel"
                  inputMode="tel"
                  maxLength={16}
                  required
                  disabled={isSubmitting}
                  value={phone}
                  onChange={(e) => setPhone(sanitizePhoneInput(e.target.value))}
                  placeholder="+967770000000"
                  className={inputCls}
                />
                {phone.trim().length > 0 && !validatePhoneClient(phone, locale).valid && (
                  <p className="mt-1 text-[10px] text-rose-500">{validatePhoneClient(phone, locale).error}</p>
                )}
              </div>
              <div>
                <label className={labelCls} htmlFor="cp-email">
                  {tr('البريد الإلكتروني (اختياري)', 'Email (optional)')}
                </label>
                <input id="cp-email" type="email" maxLength={160} dir="ltr" disabled={isSubmitting} value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} />
              </div>
              <div>
                <label className={labelCls} htmlFor="cp-newpw">
                  {tr('كلمة المرور (8 أحرف على الأقل)', 'Password (min 8 characters)')}
                </label>
                <input id="cp-newpw" type="password" required minLength={8} disabled={isSubmitting} value={password} onChange={(e) => setPassword(e.target.value)} className={inputCls} />
              </div>
              <button type="submit" disabled={isSubmitting} className={`${btnCls} inline-flex items-center justify-center gap-1.5`}>
                {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{isSubmitting ? tr('جارٍ التسجيل...', 'Creating Account...') : tr('إنشاء حساب والدخول للبوابة', 'Create Account & Enter Portal')}</span>
              </button>
            </form>
          )}

          {tab === 'RESET' && (
            <form onSubmit={otpSent ? onResetPassword : onRequestOtp} className="space-y-4">
              <div>
                <label className={labelCls} htmlFor="cp-rid">
                  {tr('البريد الإلكتروني أو رقم الجوال', 'Email or Phone')}
                </label>
                <input id="cp-rid" dir="ltr" required value={identifier} onChange={(e) => setIdentifier(e.target.value)} className={inputCls} />
              </div>
              {otpSent && (
                <>
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-start text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-bold text-emerald-700 dark:text-emerald-300">
                        <MessageSquare className="h-4 w-4" />
                        {otpChannel === 'WHATSAPP'
                          ? tr('رمز استعادة عبر واتساب (WhatsApp OTP)', 'WhatsApp Reset OTP')
                          : `${otpChannel} OTP`}
                      </span>
                      {otpDeliveryStatus && (
                        <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                          {otpDeliveryStatus}
                        </span>
                      )}
                    </div>
                    {maskedDestination && (
                      <div dir="ltr" className="mt-1.5 inline-block rounded bg-white/80 px-2 py-0.5 font-mono text-[11px] font-bold text-slate-800 dark:bg-slate-900 dark:text-slate-100">
                        {maskedDestination}
                      </div>
                    )}
                  </div>
                  {devOtp && (
                    <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-500">
                      {tr('رمز التطوير', 'Dev OTP')}: {devOtp}
                    </div>
                  )}
                  <div>
                    <label className={labelCls} htmlFor="cp-otp">
                      {tr('رمز التحقق عبر واتساب (6 أرقام)', 'WhatsApp OTP Code (6 digits)')}
                    </label>
                    <input
                      id="cp-otp"
                      dir="ltr"
                      required
                      maxLength={6}
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      className={`${inputCls} text-center font-mono text-lg tracking-widest`}
                    />
                  </div>
                  <div>
                    <label className={labelCls} htmlFor="cp-rpw">
                      {tr('كلمة المرور الجديدة', 'New Password')}
                    </label>
                    <input id="cp-rpw" type="password" required minLength={8} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className={inputCls} />
                  </div>
                </>
              )}
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                <button type="submit" disabled={isSubmitting} className={`${btnCls} inline-flex flex-1 items-center justify-center gap-1.5`}>
                  {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>{otpSent ? tr('تعيين كلمة المرور', 'Reset Password') : tr('إرسال رمز واتساب OTP', 'Send WhatsApp OTP')}</span>
                </button>
                {otpSent && (
                  <button
                    type="button"
                    disabled={resendCooldown > 0 || isSubmitting || isBusy('portal-resend-reset')}
                    onClick={() => void runLocked('portal-resend-reset', async () => { setError(null); try { await dispatchResetOtp(); } catch (err) { setError(err instanceof Error ? err.message : tr('تعذر إعادة الإرسال', 'Resend failed')); } })}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>
                      {resendCooldown > 0
                        ? tr(`إعادة إرسال (${resendCooldown}ث)`, `Resend (${resendCooldown}s)`)
                        : tr('إعادة إرسال', 'Resend')}
                    </span>
                  </button>
                )}
                <BackButton
                  locale={locale}
                  showLabel
                  disabled={isSubmitting}
                  labelAr={otpSent ? 'تعديل الرقم/البريد' : 'رجوع للدخول'}
                  labelEn={otpSent ? 'Edit ID' : 'Back to Sign In'}
                  onClick={handlePortalStepBack}
                  className="!min-h-[44px] px-3"
                />
              </div>
            </form>
          )}

          <Link
            href={tenantPath(locale, effectiveSlug, '/staff-login')}
            className="block border-t border-slate-200 pt-3 text-center text-xs font-medium text-[var(--brand-primary,#D4AF37)] hover:underline dark:border-slate-800"
          >
            {tr('موظف أو مالك قاعة؟ ادخل من هنا ›', 'Venue staff or owner? Sign in here ›')}
          </Link>
        </SpotlightCard>
      </main>
    </div>
  );
}

export default function ClientPortalLoginPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-slate-50 dark:bg-slate-950" />}>
      <ClientPortalLoginInner />
    </Suspense>
  );
}

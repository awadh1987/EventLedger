'use client';

import React, { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Eye, EyeOff, KeyRound, Loader2, MessageSquare, RefreshCw, Server, ShieldCheck, X } from 'lucide-react';
import {
  apiFetch,
  createIdempotencyKey,
  getActiveTenantSlug,
  getApiOrigin,
  getExplicitTenantSlugFromLocation,
  isNativeRuntime,
  localizedVenueName,
  setTenantSlug,
  tenantPath,
} from '@/lib/api';
import { useActionLock } from '@/hooks/useActionLock';
import { useAutoDismiss } from '@/hooks/useAutoDismiss';
import { useAuth } from '@/components/providers/auth-provider';
import { AppHeader } from '@/components/layout/AppHeader';
import { BackButton } from '@/components/ui/BackButton';
import { SpotlightCard, SpotlightHeading } from '@/components/ui/spotlight-elements';
import { WorkspaceConnectScreen } from '@/components/native/WorkspaceConnectScreen';
import type { AuthUser } from '@/lib/types';

function StaffLoginInner() {
  const params = useParams<{ locale: string }>();
  const pathname = usePathname() || '/';
  const searchParams = useSearchParams();
  const locale = params?.locale === 'en' ? 'en' : 'ar';
  const isRtl = locale === 'ar';
  const router = useRouter();
  const { setSession } = useAuth();
  const { busy, isBusy, runLocked } = useActionLock();
  const explicitSlug = getExplicitTenantSlugFromLocation(pathname);

  const rawNext = searchParams.get('next') || '';
  const safeNext = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '';

  const showDemo = process.env.NEXT_PUBLIC_ENABLE_DEMO === 'true';
  const demoAccounts: { label: string; id: string; pw: string }[] = (() => {
    if (!showDemo || !process.env.NEXT_PUBLIC_DEMO_STAFF_ACCOUNTS) return [];
    try {
      const parsed = JSON.parse(process.env.NEXT_PUBLIC_DEMO_STAFF_ACCOUNTS);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  })();
  const [showConnect, setShowConnect] = useState(false);
  const [nativeApp, setNativeApp] = useState(false);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [otpStep, setOtpStep] = useState(false);
  const [resetMode, setResetMode] = useState(false);
  const [resetOtpSent, setResetOtpSent] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpChannel, setOtpChannel] = useState<'WHATSAPP' | 'SMS' | 'EMAIL'>('WHATSAPP');
  const [otpDeliveryStatus, setOtpDeliveryStatus] = useState<string>('');
  const [maskedDestination, setMaskedDestination] = useState<string>('');
  const [resendCooldown, setResendCooldown] = useState<number>(0);
  const [devOtpHint, setDevOtpHint] = useState<string | null>(null);
  const [otpNotice, setOtpNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loginTenantSlug, setLoginTenantSlug] = useState<string>(explicitSlug || '');
  const [workspaceChoices, setWorkspaceChoices] = useState<
    { tenant_id: string; tenant_slug: string; tenant_name: string; user_type: string }[]
  >([]);
  const isSubmitting = loading || busy;

  useAutoDismiss(otpNotice, () => setOtpNotice(null), 4000, Boolean(otpNotice && !otpStep && !resetMode));

  useEffect(() => {
    setNativeApp(isNativeRuntime());
  }, []);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = window.setTimeout(() => setResendCooldown((prev) => Math.max(0, prev - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [resendCooldown]);

  if (showConnect) {
    return (
      <WorkspaceConnectScreen
        locale={locale}
        onConnected={(cfg) => {
          setLoginTenantSlug(cfg.slug || '');
          setWorkspaceChoices([]);
          setError(null);
          setShowConnect(false);
        }}
        onCancel={() => setShowConnect(false)}
      />
    );
  }

  const isStaffUser = (u: AuthUser) => u.user_type === 'SUPER_ADMIN' || u.user_type === 'INTERNAL_STAFF';

  const routeAfterLogin = (u: AuthUser) => {
    const slug = u.tenant_slug || getActiveTenantSlug();
    if (u.user_type === 'SUPER_ADMIN') {
      const dest = safeNext && /^\/(?:ar|en)\/admin(?:\/|$|\?)/.test(safeNext) ? safeNext : `/${locale}/admin`;
      router.replace(dest);
    } else if (u.staff_role === 'SECURITY') {
      router.replace(tenantPath(locale, slug, '/gate'));
    } else if (safeNext && !/^\/(?:ar|en)\/admin(?:\/|$|\?)/.test(safeNext)) {
      router.replace(safeNext);
    } else {
      router.replace(tenantPath(locale, slug, '/erp/dashboard'));
    }
  };

  const acceptStaffSession = (token: string, u: AuthUser): boolean => {
    if (!isStaffUser(u)) {
      setError(
        isRtl
          ? 'هذه البوابة لموظفي القاعات والملاك فقط. استخدم بوابة العميل لتسجيل الدخول.'
          : 'This sign-in is for venue staff, owners and platform admins only. Please use the Client Portal sign-in.'
      );
      return false;
    }
    if (u.user_type === 'SUPER_ADMIN') {
      setTenantSlug(null);
      setSession(token, u, undefined);
    } else {
      const slug = u.tenant_slug || loginTenantSlug || explicitSlug || getActiveTenantSlug();
      setSession(token, u, slug || undefined);
    }
    routeAfterLogin(u);
    return true;
  };

  const applyOtpDispatchMeta = (res: {
    otp_channel?: string;
    delivery_status?: string;
    masked_destination?: string;
    masked_phone?: string;
    resend_cooldown_seconds?: number;
    dev_otp?: string;
  }) => {
    const ch = (res.otp_channel || 'WHATSAPP').toUpperCase();
    setOtpChannel(ch === 'SMS' || ch === 'EMAIL' ? ch : 'WHATSAPP');
    setOtpDeliveryStatus(res.delivery_status || 'SIMULATED_FALLBACK');
    setMaskedDestination(res.masked_destination || res.masked_phone || '');
    setResendCooldown(Math.max(15, res.resend_cooldown_seconds || 30));
    setDevOtpHint(res.dev_otp || null);
  };

  const submitLoginWithSlug = async (slugOverride?: string) => {
    await runLocked('staff-password-login', async () => {
      setError(null);
      setLoading(true);
      const targetSlug = (slugOverride ?? (loginTenantSlug || explicitSlug || '')).trim();
      try {
        const res = await apiFetch<{
          status: string;
          access_token?: string;
          user?: AuthUser;
          workspaces?: {
            tenant_id: string;
            tenant_slug: string;
            tenant_name: string;
            user_type: string;
          }[];
          dev_otp?: string;
          otp_channel?: string;
          delivery_status?: string;
          masked_destination?: string;
          masked_phone?: string;
          resend_cooldown_seconds?: number;
        }>(
          '/api/v1/auth/login',
          {
            method: 'POST',
            body: {
              identifier: identifier.trim(),
              password,
              ...(targetSlug ? { tenant_slug: targetSlug } : {}),
            },
            skipAuth: true,
          },
          targetSlug
        );
        if (res.status === 'WORKSPACE_SELECTION_REQUIRED') {
          setWorkspaceChoices(res.workspaces || []);
          setOtpNotice(
            isRtl
              ? 'هذا الحساب مرتبط بأكثر من منشأة. اختر المنشأة التي تريد الدخول إليها.'
              : 'This account belongs to multiple venues. Choose the workspace to sign in.'
          );
          return;
        }
        setWorkspaceChoices([]);
        if (targetSlug) setLoginTenantSlug(targetSlug);
        if (res.status === 'OTP_REQUIRED') {
          setOtpStep(true);
          setOtpCode('');
          applyOtpDispatchMeta(res);
          const dest = res.masked_destination || res.masked_phone || '';
          setOtpNotice(
            isRtl
              ? `تم إرسال رمز التحقق الثنائي عبر واتساب (2FA)${dest ? ` إلى ${dest}` : ''}.`
              : `2FA OTP verification code dispatched via WhatsApp${dest ? ` to ${dest}` : ''}.`
          );
        } else if (res.access_token && res.user) {
          acceptStaffSession(res.access_token, res.user);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Login failed');
      } finally {
        setLoading(false);
      }
    });
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitLoginWithSlug();
  };

  const handleResend2faOtp = () => {
    if (resendCooldown > 0) return;
    return runLocked('staff-resend-2fa', async () => {
      setError(null);
      const targetSlug = (loginTenantSlug || explicitSlug || '').trim();
      try {
        const res = await apiFetch<{
          dev_otp?: string;
          otp_channel?: string;
          delivery_status?: string;
          masked_destination?: string;
          masked_phone?: string;
          resend_cooldown_seconds?: number;
        }>(
          '/api/v1/auth/otp-request',
          {
            method: 'POST',
            body: {
              identifier: identifier.trim(),
              password,
              purpose: '2FA',
              ...(targetSlug ? { tenant_slug: targetSlug } : {}),
            },
            skipAuth: true,
            idempotencyKey: createIdempotencyKey('staff2fa'),
          },
          targetSlug
        );
        applyOtpDispatchMeta(res);
        setOtpNotice(
          isRtl
            ? `تم إعادة إرسال رمز التحقق الثنائي عبر ${res.otp_channel || 'WHATSAPP'}.`
            : `2FA verification code re-sent via ${res.otp_channel || 'WHATSAPP'}.`
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Resend failed');
      }
    });
  };

  const handleRequestResetOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    await runLocked('staff-reset-request', async () => {
      setError(null);
      setOtpNotice(null);
      setLoading(true);
      const targetSlug = (loginTenantSlug || explicitSlug || '').trim();
      try {
        const res = await apiFetch<{ dev_otp?: string; otp_channel?: string; delivery_status?: string }>(
          '/api/v1/auth/otp-request',
          {
            method: 'POST',
            body: {
              identifier: identifier.trim(),
              purpose: 'PASSWORD_RESET',
              ...(targetSlug ? { tenant_slug: targetSlug } : {}),
            },
            skipAuth: true,
          },
          targetSlug
        );
        setResetOtpSent(true);
        if (res.dev_otp) setDevOtpHint(res.dev_otp);
        setOtpNotice(
          isRtl
            ? `تم إرسال رمز استعادة كلمة المرور عبر ${res.otp_channel || 'WHATSAPP'}.`
            : `Password reset OTP dispatched via ${res.otp_channel || 'WHATSAPP'}.`
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : 'OTP request failed');
      } finally {
        setLoading(false);
      }
    });
  };

  const handleConfirmResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    await runLocked('staff-reset-confirm', async () => {
      setError(null);
      setOtpNotice(null);
      setLoading(true);
      const targetSlug = (loginTenantSlug || explicitSlug || '').trim();
      try {
        await apiFetch(
          '/api/v1/auth/reset-password',
          {
            method: 'POST',
            body: {
              identifier: identifier.trim(),
              otp_code: otpCode.trim(),
              new_password: newPassword,
              ...(targetSlug ? { tenant_slug: targetSlug } : {}),
            },
            skipAuth: true,
          },
          targetSlug
        );
        setResetMode(false);
        setResetOtpSent(false);
        setOtpCode('');
        setNewPassword('');
        setDevOtpHint(null);
        setOtpNotice(
          isRtl
            ? 'تم تحديث كلمة المرور بنجاح. يمكنك تسجيل الدخول الآن.'
            : 'Password reset successfully. Sign in with your new password.'
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Reset failed');
      } finally {
        setLoading(false);
      }
    });
  };

  const handleOtpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await runLocked('staff-otp-verify', async () => {
      setError(null);
      setLoading(true);
      const targetSlug = (loginTenantSlug || explicitSlug || '').trim();
      try {
        const res = await apiFetch<{ access_token: string; user: AuthUser }>(
          '/api/v1/auth/otp-login',
          {
            method: 'POST',
            body: {
              identifier: identifier.trim(),
              otp_code: otpCode.trim(),
              ...(targetSlug ? { tenant_slug: targetSlug } : {}),
            },
            skipAuth: true,
          },
          targetSlug
        );
        acceptStaffSession(res.access_token, res.user);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Invalid OTP');
      } finally {
        setLoading(false);
      }
    });
  };

  const handleStepBack = () => {
    if (isSubmitting) return;
    setError(null);
    if (otpStep) {
      setOtpStep(false);
      setOtpCode('');
      setDevOtpHint(null);
      setOtpNotice(null);
      return;
    }
    if (resetMode && resetOtpSent) {
      setResetOtpSent(false);
      setOtpCode('');
      setDevOtpHint(null);
      setOtpNotice(null);
      return;
    }
    if (resetMode) {
      setResetMode(false);
      setOtpNotice(null);
    }
  };

  return (
    <div dir={isRtl ? 'rtl' : 'ltr'} className="min-h-screen w-full max-w-full min-w-0 overflow-x-clip bg-slate-50 dark:bg-slate-950">
      <AppHeader locale={locale} />
      <main className="mx-auto flex w-full max-w-md min-w-0 flex-col gap-4 px-3 py-8 sm:px-4 sm:py-12">
        <SpotlightCard className="space-y-5 p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <ShieldCheck className="h-6 w-6 shrink-0 text-[var(--brand-primary,#D4AF37)]" />
              <SpotlightHeading as="h1" className="text-lg sm:text-xl">
                {otpStep
                  ? isRtl
                    ? 'التحقق الثنائي (OTP)'
                    : 'Two-Factor Verification'
                  : resetMode
                    ? isRtl
                      ? 'استعادة كلمة المرور (OTP)'
                      : 'Reset Password (OTP)'
                    : isRtl
                      ? 'دخول الموظفين والملاك'
                      : 'Venue Staff & Owner Sign In'}
              </SpotlightHeading>
            </div>
            {(otpStep || resetMode) && (
              <BackButton
                locale={locale}
                showLabel
                compact
                disabled={isSubmitting}
                labelAr={isRtl ? 'رجوع' : 'Back'}
                labelEn="Back"
                onClick={handleStepBack}
              />
            )}
          </div>

          {otpNotice && (
            <div className="flex items-start justify-between gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-2.5 text-xs text-emerald-600 dark:text-emerald-300">
              <span className="min-w-0 flex-1 break-words">{otpNotice}</span>
              <button
                type="button"
                onClick={() => setOtpNotice(null)}
                aria-label={isRtl ? 'إغلاق التنبيه' : 'Dismiss notice'}
                className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {workspaceChoices.length > 0 && (
            <div className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
              <div className="font-bold text-amber-700 dark:text-amber-300">
                {isRtl ? 'اختر المنشأة المطلوب تسجيل الدخول إليها:' : 'Select the venue workspace to sign in:'}
              </div>
              <div className="flex flex-col gap-1.5">
                {workspaceChoices.map((ws) => (
                  <button
                    key={ws.tenant_id}
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => {
                      setLoginTenantSlug(ws.tenant_slug);
                      void submitLoginWithSlug(ws.tenant_slug);
                    }}
                    className="flex min-h-[38px] items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-white/90 px-3 py-1.5 text-start font-semibold text-slate-900 hover:border-[var(--brand-primary,#D4AF37)] dark:bg-slate-900 dark:text-white"
                  >
                    <span className="min-w-0 truncate">{localizedVenueName(ws.tenant_name, locale) || ws.tenant_name}</span>
                    <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-300">
                      {isRtl ? 'فتح القاعة' : 'Open Venue'}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {resetMode ? (
            <form onSubmit={resetOtpSent ? handleConfirmResetPassword : handleRequestResetOtp} className="space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                  {isRtl ? 'البريد الإلكتروني أو رقم الجوال' : 'Email or Phone'}
                </label>
                <input
                  dir="ltr"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  disabled={isSubmitting}
                  required
                  className="min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              {resetOtpSent && (
                <>
                  {devOtpHint && (
                    <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-400">
                      {isRtl ? `رمز التطوير: ${devOtpHint}` : `Dev OTP: ${devOtpHint}`}
                    </div>
                  )}
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                      {isRtl ? 'رمز التحقق via واتساب (6 أرقام)' : 'WhatsApp OTP Code (6 digits)'}
                    </label>
                    <input
                      dir="ltr"
                      inputMode="numeric"
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      disabled={isSubmitting}
                      required
                      maxLength={6}
                      className="min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-center font-mono text-lg tracking-widest dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                      {isRtl ? 'كلمة المرور الجديدة' : 'New Password'}
                    </label>
                    <input
                      type="password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      disabled={isSubmitting}
                      required
                      minLength={8}
                      className="min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                </>
              )}
              {error && (
                <div role="alert" className="flex items-start justify-between gap-2 rounded-lg bg-red-500/10 p-2.5 text-xs text-red-500">
                  <span className="min-w-0 flex-1 break-words">{error}</span>
                  <button type="button" onClick={() => setError(null)} aria-label={isRtl ? 'إغلاق' : 'Dismiss'} className="shrink-0 p-0.5">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
              <div className="flex flex-col gap-2 sm:flex-row">
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] py-2.5 text-sm font-bold text-slate-950 disabled:opacity-60"
                >
                  {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>
                    {resetOtpSent
                      ? isRtl ? 'تعيين كلمة المرور' : 'Reset Password'
                      : isRtl ? 'إرسال رمز واتساب OTP' : 'Send WhatsApp OTP'}
                  </span>
                </button>
                <BackButton
                  locale={locale}
                  showLabel
                  disabled={isSubmitting}
                  labelAr={resetOtpSent ? 'تعديل الرقم/البريد' : 'رجوع للدخول'}
                  labelEn={resetOtpSent ? 'Edit ID' : 'Back to Sign In'}
                  onClick={handleStepBack}
                  className="!min-h-[44px] px-3"
                />
              </div>
            </form>
          ) : !otpStep ? (
            <form onSubmit={handlePasswordSubmit} className="space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                  {isRtl ? 'البريد الإلكتروني أو رقم الجوال' : 'Email or Phone'}
                </label>
                <input
                  dir="ltr"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  disabled={isSubmitting}
                  placeholder="owner@your-venue.com"
                  required
                  className="min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                  {isRtl ? 'كلمة المرور' : 'Password'}
                </label>
                <div dir="ltr" className="relative">
                  <input
                    dir="ltr"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={isSubmitting}
                    required
                    className="min-h-[44px] w-full rounded-lg border border-slate-300 bg-white py-2 pl-3 pr-10 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? (isRtl ? 'إخفاء كلمة المرور' : 'Hide password') : isRtl ? 'إظهار كلمة المرور' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              {error && (
                <div role="alert" className="flex items-start justify-between gap-2 rounded-lg bg-red-500/10 p-2.5 text-xs text-red-500">
                  <span className="min-w-0 flex-1 break-words">{error}</span>
                  <button type="button" onClick={() => setError(null)} aria-label={isRtl ? 'إغلاق' : 'Dismiss'} className="shrink-0 p-0.5">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
              <button
                type="submit"
                disabled={isSubmitting}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] py-2.5 text-sm font-bold text-slate-950 disabled:opacity-60"
              >
                {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{isSubmitting ? (isRtl ? 'جارٍ الدخول...' : 'Signing in...') : isRtl ? 'دخول' : 'Sign In'}</span>
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => {
                  setResetMode(true);
                  setError(null);
                }}
                className="block w-full text-center text-xs font-semibold text-slate-500 hover:text-[var(--brand-primary,#D4AF37)] disabled:opacity-50"
              >
                {isRtl ? 'نسيت كلمة المرور؟ استعادة عبر واتساب OTP' : 'Forgot password? Reset via WhatsApp OTP'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleOtpSubmit} className="space-y-4">
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-start text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-bold text-emerald-700 dark:text-emerald-300">
                    <MessageSquare className="h-4 w-4 shrink-0" />
                    {otpChannel === 'WHATSAPP'
                      ? isRtl ? 'التحقق عبر واتساب (WhatsApp 2FA)' : 'WhatsApp 2FA Verification'
                      : `${otpChannel} Verification`}
                  </span>
                  {otpDeliveryStatus && (
                    <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                      {otpDeliveryStatus}
                    </span>
                  )}
                </div>
                <p className="mt-1.5 text-slate-600 dark:text-slate-300">
                  {isRtl
                    ? 'تم إرسال رمز التحقق المكوّن من 6 أرقام عبر واتساب. صالح لمدة 5 دقائق.'
                    : 'Your 6-digit verification code was dispatched via WhatsApp and expires in 5 minutes.'}
                </p>
                {maskedDestination && (
                  <div dir="ltr" className="mt-1.5 inline-block rounded bg-white/80 px-2 py-0.5 font-mono text-[11px] font-bold text-slate-800 dark:bg-slate-900 dark:text-slate-100">
                    {maskedDestination}
                  </div>
                )}
              </div>

              {devOtpHint && (
                <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-500 dark:text-amber-300">
                  {isRtl ? `رمز التطوير: ${devOtpHint}` : `Dev OTP: ${devOtpHint}`}
                </div>
              )}
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                  {isRtl ? 'رمز التحقق عبر واتساب (6 أرقام)' : 'WhatsApp 2FA OTP Code (6 digits)'}
                </label>
                <input
                  dir="ltr"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                  disabled={isSubmitting}
                  required
                  maxLength={6}
                  className="min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-center font-mono text-lg tracking-widest dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              {error && (
                <div role="alert" className="flex items-start justify-between gap-2 rounded-lg bg-red-500/10 p-2.5 text-xs text-red-500">
                  <span className="min-w-0 flex-1 break-words">{error}</span>
                  <button type="button" onClick={() => setError(null)} aria-label={isRtl ? 'إغلاق' : 'Dismiss'} className="shrink-0 p-0.5">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-4 py-2.5 text-sm font-bold text-slate-950 disabled:opacity-60"
                >
                  {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>{isSubmitting ? (isRtl ? 'جارٍ التحقق...' : 'Verifying...') : isRtl ? 'تأكيد الرمز' : 'Verify OTP'}</span>
                </button>
                <button
                  type="button"
                  disabled={resendCooldown > 0 || isSubmitting || isBusy('staff-resend-2fa')}
                  onClick={() => void handleResend2faOtp()}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200"
                >
                  {isBusy('staff-resend-2fa') ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {resendCooldown > 0
                      ? isRtl ? `إعادة إرسال (${resendCooldown}ث)` : `Resend (${resendCooldown}s)`
                      : isRtl ? 'إعادة إرسال واتساب' : 'Resend WhatsApp'}
                  </span>
                </button>
                <BackButton
                  locale={locale}
                  showLabel
                  disabled={isSubmitting}
                  labelAr="رجوع"
                  labelEn="Back"
                  onClick={handleStepBack}
                  className="!min-h-[44px] px-3"
                />
              </div>
            </form>
          )}

          <div className="border-t border-slate-200 pt-3 dark:border-slate-800">
            {showDemo && demoAccounts.length > 0 && (
              <>
                <p className="mb-2 flex items-center gap-1 text-[11px] font-semibold text-slate-500">
                  <KeyRound className="h-3.5 w-3.5" />
                  {isRtl ? 'حسابات التجربة السريعة:' : 'Quick Demo Accounts:'}
                </p>
                <div className="mb-3 grid grid-cols-1 gap-1.5 text-[11px] sm:grid-cols-2">
                  {demoAccounts.map((acc) => (
                    <button
                      key={acc.label}
                      type="button"
                      onClick={() => {
                        setIdentifier(acc.id);
                        setPassword(acc.pw);
                      }}
                      className="rounded border border-slate-200 px-2 py-1.5 text-start hover:border-[var(--brand-primary)] dark:border-slate-800"
                    >
                      {acc.label}
                    </button>
                  ))}
                </div>
              </>
            )}
            <Link
              href={
                explicitSlug
                  ? tenantPath(locale, explicitSlug, '/portal/login')
                  : `/${locale}/portal/login`
              }
              className="block text-center text-xs font-medium text-[var(--brand-primary,#D4AF37)] hover:underline"
            >
              {isRtl ? 'هل أنت عميل؟ سجّل الدخول من بوابة العميل ›' : 'Are you a client? Go to the Client Portal sign-in ›'}
            </Link>
            {nativeApp && (
              <div className="mt-3 space-y-1.5">
                <div dir="ltr" className="truncate rounded-md bg-slate-100 px-2.5 py-1 text-center font-mono text-[10px] text-slate-500 dark:bg-slate-900 dark:text-slate-400">
                  {getApiOrigin()}
                  {loginTenantSlug ? ` · /${loginTenantSlug}` : ''}
                </div>
                <button
                  type="button"
                  onClick={() => setShowConnect(true)}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-[11px] font-medium text-slate-500 transition hover:border-[var(--brand-primary,#D4AF37)] hover:text-slate-800 dark:border-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                >
                  <Server className="h-3.5 w-3.5" />
                  <span>{isRtl ? 'إعدادات الخادم / الشبكة المحلية (LAN)' : 'Server & LAN Connection Settings'}</span>
                </button>
              </div>
            )}
          </div>
        </SpotlightCard>
      </main>
    </div>
  );
}

export default function StaffLoginPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-slate-50 dark:bg-slate-950" />}>
      <StaffLoginInner />
    </Suspense>
  );
}

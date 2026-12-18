'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  MessageSquare,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { useAgentDock } from '@/components/agent/AgentDockProvider';
import { useAuthSession } from '@/components/providers/auth-provider';
import { UserAvatar } from '@/components/profile/UserAvatar';
import { SpotlightCard, SpotlightHeading } from '@/components/ui/spotlight-elements';
import { useActionLock } from '@/hooks/useActionLock';
import { useAutoDismiss } from '@/hooks/useAutoDismiss';
import { apiFetch, createIdempotencyKey, deriveUserRealm } from '@/lib/api';
import { validateAvatarFile } from '@/lib/media';
import type { AuthUser } from '@/lib/types';

type PasswordMode = 'CURRENT' | 'OTP';

export function UserProfileSettingsPanel({
  locale,
  compact = false,
  initialSection = 'PROFILE',
  onDone,
}: {
  locale: 'ar' | 'en';
  compact?: boolean;
  initialSection?: 'PROFILE' | 'PASSWORD';
  onDone?: () => void;
}) {
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);
  const { user, tenantSlug, updateUserSnapshot } = useAuthSession();
  const { isLauncherHidden, hideMode, hideLauncher, restoreLauncherAndOpen } = useAgentDock();
  const { busy, isBusy, runLocked } = useActionLock();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const activeRealm = deriveUserRealm(user);
  const effectiveSlug = activeRealm === 'PLATFORM' ? undefined : user?.tenant_slug || tenantSlug || undefined;

  const [compactTab, setCompactTab] = useState<'PROFILE' | 'PASSWORD'>(initialSection);
  const [fullName, setFullName] = useState(user?.full_name || '');
  const [preferredLang, setPreferredLang] = useState<'ar' | 'en'>(user?.preferred_lang === 'en' ? 'en' : 'ar');
  const [is2faEnabled, setIs2faEnabled] = useState(Boolean(user?.is_2fa_enabled));
  const [localPreview, setLocalPreview] = useState<string | null>(null);

  // Password Change / OTP Recovery state
  const [pwMode, setPwMode] = useState<PasswordMode>('CURRENT');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  // OTP Self-Reset state
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [otpNewPassword, setOtpNewPassword] = useState('');
  const [otpConfirmPassword, setOtpConfirmPassword] = useState('');
  const [otpChannel, setOtpChannel] = useState('WHATSAPP');
  const [maskedDest, setMaskedDest] = useState('');
  const [devOtpHint, setDevOtpHint] = useState<string | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useAutoDismiss(notice, () => setNotice(null), 4500);

  useEffect(() => {
    setCompactTab(initialSection);
  }, [initialSection]);

  useEffect(() => {
    if (!user) return;
    setFullName(user.full_name || '');
    setPreferredLang(user.preferred_lang === 'en' ? 'en' : 'ar');
    setIs2faEnabled(Boolean(user.is_2fa_enabled));
  }, [user]);

  useEffect(() => {
    return () => {
      if (localPreview && localPreview.startsWith('blob:')) {
        URL.revokeObjectURL(localPreview);
      }
    };
  }, [localPreview]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = window.setTimeout(() => setResendCooldown((prev) => Math.max(0, prev - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [resendCooldown]);

  const inputCls =
    'min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950';

  const handleAvatarSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !user) return;

    setError(null);
    const check = validateAvatarFile(file, locale);
    if (!check.valid) {
      setError(check.error || tr('ملف الصورة غير صالح.', 'Invalid image file.'));
      return;
    }

    const previewObjectUrl = URL.createObjectURL(file);
    setLocalPreview((prev) => {
      if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
      return previewObjectUrl;
    });

    await runLocked('profile-avatar-upload', async () => {
      try {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('persist', 'true');
        const res = await apiFetch<{ url: string }>(
          '/api/v1/auth/me/avatar',
          {
            method: 'POST',
            formData: fd,
            realmOverride: activeRealm,
          },
          effectiveSlug
        );
        updateUserSnapshot({ avatar_url: res.url });
        setLocalPreview((prev) => {
          if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
          return null;
        });
        setNotice(tr('تم رفع وحفظ الصورة الشخصية بنجاح.', 'Profile photo uploaded and saved.'));
      } catch (err) {
        setLocalPreview((prev) => {
          if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
          return null;
        });
        setError(err instanceof Error ? err.message : tr('فشل رفع الصورة الشخصية.', 'Avatar upload failed.'));
      }
    });
  };

  const handleRemoveAvatar = () =>
    runLocked('profile-avatar-remove', async () => {
      setError(null);
      try {
        const res = await apiFetch<{ status: string; user: AuthUser }>(
          '/api/v1/auth/me',
          {
            method: 'PATCH',
            body: { avatar_url: '' },
            realmOverride: activeRealm,
          },
          effectiveSlug
        );
        updateUserSnapshot(res.user);
        setNotice(tr('تمت إزالة الصورة الشخصية.', 'Profile photo removed.'));
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر إزالة الصورة.', 'Failed to remove avatar.'));
      }
    });

  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    return runLocked('profile-save', async () => {
      setError(null);
      try {
        const res = await apiFetch<{ status: string; user: AuthUser }>(
          '/api/v1/auth/me',
          {
            method: 'PATCH',
            body: {
              full_name: fullName.trim(),
              preferred_lang: preferredLang,
              is_2fa_enabled: is2faEnabled,
            },
            realmOverride: activeRealm,
          },
          effectiveSlug
        );
        updateUserSnapshot(res.user);
        setNotice(tr('تم تحديث بيانات الحساب والأمان بنجاح.', 'Account profile & security settings saved.'));
        onDone?.();
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('فشل حفظ بيانات الحساب.', 'Failed to save profile.'));
      }
    });
  };

  const handleChangePassword = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPassword.length < 8) {
      setError(tr('كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل.', 'New password must be at least 8 characters.'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(tr('كلمتا المرور غير متطابقتين.', 'New passwords do not match.'));
      return;
    }
    if (newPassword === currentPassword) {
      setError(tr('كلمة المرور الجديدة يجب أن تختلف عن الحالية.', 'New password must differ from current password.'));
      return;
    }
    return runLocked('profile-change-pw', async () => {
      try {
        await apiFetch(
          '/api/v1/auth/change-password',
          {
            method: 'POST',
            body: { current_password: currentPassword, new_password: newPassword },
            realmOverride: activeRealm,
          },
          effectiveSlug
        );
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        setNotice(tr('تم تحديث كلمة المرور بنجاح.', 'Password updated successfully.'));
        onDone?.();
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر تحديث كلمة المرور.', 'Password update failed.'));
      }
    });
  };

  const handleRequestRecoveryOtp = () => {
    const ident = (user?.phone || user?.email || '').trim();
    if (!ident) {
      setError(tr('لا يوجد رقم جوال أو بريد لإرسال رمز التحقق.', 'No phone or email found on this account.'));
      return;
    }
    return runLocked('profile-otp-request', async () => {
      setError(null);
      try {
        const res = await apiFetch<{
          otp_channel?: string;
          masked_destination?: string;
          masked_phone?: string;
          resend_cooldown_seconds?: number;
          dev_otp?: string;
        }>(
          '/api/v1/auth/otp-request',
          {
            method: 'POST',
            body: {
              identifier: ident,
              purpose: 'PASSWORD_RESET',
              ...(effectiveSlug ? { tenant_slug: effectiveSlug } : {}),
            },
            skipAuth: true,
            idempotencyKey: createIdempotencyKey('selfrst'),
          },
          effectiveSlug
        );
        setOtpSent(true);
        setOtpChannel((res.otp_channel || 'WHATSAPP').toUpperCase());
        setMaskedDest(res.masked_destination || res.masked_phone || ident);
        setResendCooldown(Math.max(15, res.resend_cooldown_seconds || 30));
        setDevOtpHint(res.dev_otp || null);
        setNotice(
          tr(
            `تم إرسال رمز التحقق لإعادة تعيين كلمة المرور عبر ${res.otp_channel || 'WHATSAPP'}.`,
            `Verification code dispatched via ${res.otp_channel || 'WHATSAPP'}.`
          )
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر إرسال رمز التحقق.', 'Failed to dispatch OTP.'));
      }
    });
  };

  const handleConfirmRecoveryOtp = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (otpNewPassword.length < 8) {
      setError(tr('كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل.', 'New password must be at least 8 characters.'));
      return;
    }
    if (otpNewPassword !== otpConfirmPassword) {
      setError(tr('كلمتا المرور غير متطابقتين.', 'Passwords do not match.'));
      return;
    }
    const ident = (user?.phone || user?.email || '').trim();
    return runLocked('profile-otp-reset', async () => {
      try {
        await apiFetch(
          '/api/v1/auth/reset-password',
          {
            method: 'POST',
            body: {
              identifier: ident,
              otp_code: otpCode.trim(),
              new_password: otpNewPassword,
              ...(effectiveSlug ? { tenant_slug: effectiveSlug } : {}),
            },
            skipAuth: true,
          },
          effectiveSlug
        );
        setOtpSent(false);
        setOtpCode('');
        setOtpNewPassword('');
        setOtpConfirmPassword('');
        setDevOtpHint(null);
        setNotice(tr('تمت إعادة تعيين كلمة المرور عبر رمز التحقق بنجاح.', 'Password reset via OTP completed.'));
        onDone?.();
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('رمز التحقق غير صحيح أو منتهي الصلاحية.', 'Invalid or expired OTP.'));
      }
    });
  };

  if (!user) return null;

  const realmLabel =
    activeRealm === 'PLATFORM'
      ? tr('إدارة منصة EventLedger', 'EventLedger Platform Admin')
      : activeRealm === 'STAFF'
        ? tr('موظف / مالك مساحة العمل', 'Workspace Staff / Owner')
        : tr('حساب عميل البوابة', 'Client Portal Account');

  const showProfileCard = !compact || compactTab === 'PROFILE';
  const showPasswordCard = !compact || compactTab === 'PASSWORD';

  return (
    <div dir={isRtl ? 'rtl' : 'ltr'} className="space-y-4 text-start">
      {compact && (
        <div role="tablist" className="flex gap-1 border-b border-slate-200 dark:border-slate-800">
          <button
            type="button"
            role="tab"
            aria-selected={compactTab === 'PROFILE'}
            onClick={() => setCompactTab('PROFILE')}
            className={`-mb-px flex-1 border-b-2 px-3 py-2 text-xs transition ${
              compactTab === 'PROFILE'
                ? 'border-[var(--brand-primary,#D4AF37)] font-bold text-slate-900 dark:text-white'
                : 'border-transparent font-medium text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            {tr('الصورة والملف الشخصي', 'Avatar & Profile')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={compactTab === 'PASSWORD'}
            onClick={() => setCompactTab('PASSWORD')}
            className={`-mb-px flex-1 border-b-2 px-3 py-2 text-xs transition ${
              compactTab === 'PASSWORD'
                ? 'border-[var(--brand-primary,#D4AF37)] font-bold text-slate-900 dark:text-white'
                : 'border-transparent font-medium text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            {tr('كلمة المرور والأمان', 'Password & Security')}
          </button>
        </div>
      )}

      {notice && (
        <div className="flex items-start justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{notice}</span>
          </div>
          <button type="button" onClick={() => setNotice(null)} aria-label={tr('إغلاق', 'Dismiss')} className="shrink-0 p-0.5">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {error && (
        <div role="alert" className="flex items-start justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs font-semibold text-rose-700 dark:text-rose-300">
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label={tr('إغلاق', 'Dismiss')} className="shrink-0 p-0.5">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className={compact ? 'space-y-4' : 'grid gap-6 lg:grid-cols-12'}>
        {showProfileCard && (
          <SpotlightCard className={`space-y-4 ${compact ? '' : 'lg:col-span-7'}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SpotlightHeading as="h2" className="flex items-center gap-2 text-base sm:text-lg">
                <UserCheck className="h-5 w-5 text-[var(--brand-primary,#D4AF37)]" />
                <span>{tr('الملف الشخصي وصورة الحساب', 'Account Profile & Avatar')}</span>
              </SpotlightHeading>
              <span className="rounded-full border border-[var(--brand-primary,#D4AF37)]/40 bg-[var(--brand-primary,#D4AF37)]/10 px-2.5 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-300">
                {realmLabel}
                {user.staff_role ? ` · ${user.staff_role}` : ''}
              </span>
            </div>

            {/* Avatar Upload Row */}
            <div className="flex flex-wrap items-center gap-4 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
              <UserAvatar user={user} previewUrl={localPreview} fullName={fullName} size="xl" />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="text-xs font-bold text-slate-900 dark:text-white">{user.full_name}</div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {tr('الصيغ المسموحة: JPG, PNG, WebP, GIF (بحد أقصى 5 ميجا).', 'Allowed formats: JPG, PNG, WebP, GIF (max 5 MB).')}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 text-xs font-bold text-slate-950 disabled:opacity-50"
                  >
                    {isBusy('profile-avatar-upload') ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Camera className="h-3.5 w-3.5" />
                    )}
                    <span>{tr('رفع وحفظ الصورة', 'Upload & Save Photo')}</span>
                  </button>
                  {user.avatar_url && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleRemoveAvatar}
                      className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-rose-500/40 px-3 text-xs font-semibold text-rose-600 hover:bg-rose-500/10 disabled:opacity-50 dark:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>{tr('إزالة', 'Remove')}</span>
                    </button>
                  )}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    onChange={handleAvatarSelected}
                    className="hidden"
                  />
                </div>
              </div>
            </div>

            <form onSubmit={handleSaveProfile} className="space-y-3 text-xs">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-semibold text-slate-600 dark:text-slate-300">
                    {tr('الاسم الكامل', 'Full Name')}
                  </label>
                  <input
                    required
                    minLength={2}
                    maxLength={120}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-600 dark:text-slate-300">
                    {tr('اللغة المفضلة', 'Preferred Language')}
                  </label>
                  <select
                    value={preferredLang}
                    onChange={(e) => setPreferredLang(e.target.value === 'en' ? 'en' : 'ar')}
                    className={inputCls}
                  >
                    <option value="ar">{tr('العربية', 'Arabic')}</option>
                    <option value="en">{tr('الإنجليزية', 'English')}</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-600 dark:text-slate-300">
                    {tr('رقم الجوال / واتساب', 'Phone / WhatsApp')}
                  </label>
                  <input dir="ltr" disabled value={user.phone || '-'} className={`${inputCls} font-mono opacity-75`} />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-600 dark:text-slate-300">
                    {tr('البريد الإلكتروني', 'Email Address')}
                  </label>
                  <input dir="ltr" disabled value={user.email || '-'} className={`${inputCls} opacity-75`} />
                </div>
              </div>

              <label className="flex min-h-[42px] cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-800">
                <span className="flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-200">
                  <ShieldCheck className="h-4 w-4 text-emerald-500" />
                  <span>{tr('تفعيل التحقق الثنائي عبر واتساب (2FA)', 'Enable WhatsApp 2FA Verification')}</span>
                </span>
                <input
                  type="checkbox"
                  checked={is2faEnabled}
                  onChange={(e) => setIs2faEnabled(e.target.checked)}
                />
              </label>

              {activeRealm === 'CLIENT' && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {tr(
                    'رقم الجوال والبريد الإلكتروني وحساب الاسترداد محمية وتتطلب طلب حوكمة رسمي لتعديلها.',
                    'Verified phone, email, and refund vault details are protected and updated via Governance requests.'
                  )}
                </p>
              )}

              <button
                type="submit"
                disabled={busy}
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-5 text-xs font-bold text-slate-950 disabled:opacity-50"
              >
                {isBusy('profile-save') ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                <span>{tr('حفظ تعديلات الحساب', 'Save Profile Changes')}</span>
              </button>
            </form>
          </SpotlightCard>
        )}

        {showPasswordCard && (
          <SpotlightCard className={`space-y-4 ${compact ? '' : 'lg:col-span-5'}`}>
            <SpotlightHeading as="h2" className="flex items-center gap-2 text-base sm:text-lg">
              <KeyRound className="h-5 w-5 text-[var(--brand-primary,#D4AF37)]" />
              <span>{tr('تغيير وإعادة تعيين كلمة المرور', 'Password Self-Reset & Security')}</span>
            </SpotlightHeading>

            <div role="tablist" className="flex gap-1 border-b border-slate-200 dark:border-slate-800">
              <button
                type="button"
                role="tab"
                aria-selected={pwMode === 'CURRENT'}
                onClick={() => setPwMode('CURRENT')}
                className={`-mb-px flex-1 border-b-2 px-2 py-2 text-[11px] transition ${
                  pwMode === 'CURRENT'
                    ? 'border-[var(--brand-primary,#D4AF37)] font-bold text-slate-900 dark:text-white'
                    : 'border-transparent font-medium text-slate-500'
                }`}
              >
                {tr('بكلمة المرور الحالية', 'With Current Password')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={pwMode === 'OTP'}
                onClick={() => setPwMode('OTP')}
                className={`-mb-px flex-1 border-b-2 px-2 py-2 text-[11px] transition ${
                  pwMode === 'OTP'
                    ? 'border-[var(--brand-primary,#D4AF37)] font-bold text-slate-900 dark:text-white'
                    : 'border-transparent font-medium text-slate-500'
                }`}
              >
                {tr('عبر رمز التحقق OTP', 'Via Verification OTP')}
              </button>
            </div>

            {pwMode === 'CURRENT' ? (
              <form onSubmit={handleChangePassword} className="space-y-3 text-xs">
                <div>
                  <label className="mb-1 block font-semibold text-slate-600 dark:text-slate-300">
                    {tr('كلمة المرور الحالية', 'Current Password')}
                  </label>
                  <input
                    type="password"
                    required
                    disabled={busy}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-600 dark:text-slate-300">
                    {tr('كلمة المرور الجديدة (8 أحرف على الأقل)', 'New Password (min 8 characters)')}
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    disabled={busy}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-600 dark:text-slate-300">
                    {tr('تأكيد كلمة المرور الجديدة', 'Confirm New Password')}
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    disabled={busy}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--brand-primary,#D4AF37)] bg-[var(--brand-primary,#D4AF37)]/10 px-4 font-bold text-amber-700 hover:bg-[var(--brand-primary,#D4AF37)] hover:text-slate-950 disabled:opacity-50 dark:text-[var(--brand-primary,#D4AF37)]"
                >
                  {isBusy('profile-change-pw') && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{tr('تحديث كلمة المرور', 'Update Password')}</span>
                </button>
              </form>
            ) : (
              <form onSubmit={handleConfirmRecoveryOtp} className="space-y-3 text-xs">
                <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                  {tr(
                    'سيتم إرسال رمز تحقق (OTP) إلى رقم الجوال أو البريد الموثق في حسابك لإعادة تعيين كلمة المرور بأمان.',
                    'Dispatch a verification OTP to your registered phone or email to reset your password safely.'
                  )}
                </p>
                {otpSent && (
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-[11px]">
                    <div className="flex items-center gap-1.5 font-bold text-emerald-700 dark:text-emerald-300">
                      <MessageSquare className="h-3.5 w-3.5" />
                      <span>
                        {otpChannel} · <span dir="ltr" className="font-mono">{maskedDest}</span>
                      </span>
                    </div>
                    {devOtpHint && (
                      <div dir="ltr" className="mt-1 font-mono font-bold text-amber-600 dark:text-amber-300">
                        Dev OTP: {devOtpHint}
                      </div>
                    )}
                  </div>
                )}

                {!otpSent ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleRequestRecoveryOtp}
                    className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-4 font-bold text-slate-950 disabled:opacity-50"
                  >
                    {isBusy('profile-otp-request') ? <Loader2 className="h-4 w-4 animate-spin" /> : <MessageSquare className="h-4 w-4" />}
                    <span>{tr('إرسال رمز التحقق OTP لحسابي', 'Send Recovery OTP Code')}</span>
                  </button>
                ) : (
                  <>
                    <div>
                      <label className="mb-1 block font-semibold text-slate-600 dark:text-slate-300">
                        {tr('رمز التحقق (6 أرقام)', 'Verification OTP (6 digits)')}
                      </label>
                      <input
                        dir="ltr"
                        required
                        maxLength={6}
                        inputMode="numeric"
                        value={otpCode}
                        onChange={(e) => setOtpCode(e.target.value)}
                        className={`${inputCls} text-center font-mono text-base tracking-widest`}
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-semibold text-slate-600 dark:text-slate-300">
                        {tr('كلمة المرور الجديدة', 'New Password')}
                      </label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        value={otpNewPassword}
                        onChange={(e) => setOtpNewPassword(e.target.value)}
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-semibold text-slate-600 dark:text-slate-300">
                        {tr('تأكيد كلمة المرور الجديدة', 'Confirm New Password')}
                      </label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        value={otpConfirmPassword}
                        onChange={(e) => setOtpConfirmPassword(e.target.value)}
                        className={inputCls}
                      />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="submit"
                        disabled={busy}
                        className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-4 font-bold text-slate-950 disabled:opacity-50"
                      >
                        {isBusy('profile-otp-reset') && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        <span>{tr('تعيين كلمة المرور', 'Reset Password')}</span>
                      </button>
                      <button
                        type="button"
                        disabled={resendCooldown > 0 || busy}
                        onClick={handleRequestRecoveryOtp}
                        className="inline-flex min-h-[40px] items-center gap-1 rounded-lg border border-slate-300 px-3 font-semibold disabled:opacity-50 dark:border-slate-700"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>
                          {resendCooldown > 0 ? `${resendCooldown}s` : tr('إعادة إرسال', 'Resend')}
                        </span>
                      </button>
                    </div>
                  </>
                )}
              </form>
            )}
          </SpotlightCard>
        )}

        {showProfileCard && (
          <SpotlightCard className={`space-y-3 ${compact ? '' : 'lg:col-span-12'}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SpotlightHeading as="h2" className="flex items-center gap-2 text-base sm:text-lg">
                <Sparkles className="h-5 w-5 text-[var(--brand-primary,#D4AF37)]" />
                <span>{tr('مساعد القاعة الذكي وأيقونة الوصول السريع', 'Smart Hall Assistant & Launcher Visibility')}</span>
              </SpotlightHeading>
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${
                  isLauncherHidden
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                    : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                }`}
              >
                {isLauncherHidden
                  ? hideMode === 'HIDDEN_SESSION'
                    ? tr('مخفي حتى الدخول القادم', 'Hidden Until Next Login')
                    : tr('مخفي بالكامل', 'Completely Hidden')
                  : tr('ظاهر على الشاشة', 'Visible on Screen')}
              </span>
            </div>

            <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              {tr(
                'تحكم بظهور أيقونة المساعد الصوتي والكتابي على الشاشة أو استعدها فوراً. الاختصار السريع: Ctrl+Shift+A.',
                'Show or hide the floating AI assistant button anytime, or restore it immediately here or via Ctrl+Shift+A.'
              )}
            </p>

            <div className="flex flex-wrap gap-2 text-xs">
              <button
                type="button"
                onClick={() => {
                  onDone?.();
                  void restoreLauncherAndOpen();
                }}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-4 font-bold text-slate-950 hover:opacity-90"
              >
                <Eye className="h-4 w-4" />
                <span>
                  {isLauncherHidden
                    ? tr('إظهار وفتح مساعد القاعة الذكي', 'Show & Open Smart Hall Assistant')
                    : tr('فتح مساعد القاعة الذكي الآن', 'Open Smart Hall Assistant Now')}
                </span>
              </button>

              <button
                type="button"
                onClick={() => void hideLauncher('HIDDEN_SESSION')}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 px-3 font-semibold text-slate-700 hover:border-amber-500 dark:border-slate-700 dark:text-slate-200"
              >
                <EyeOff className="h-3.5 w-3.5" />
                <span>{tr('إخفاء حتى الدخول القادم', 'Hide Until Next Login')}</span>
              </button>

              <button
                type="button"
                onClick={() => void hideLauncher('HIDDEN_ALWAYS')}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-rose-500/30 px-3 font-semibold text-rose-600 hover:bg-rose-500/10 dark:text-rose-400"
              >
                <EyeOff className="h-3.5 w-3.5" />
                <span>{tr('إخفاء الأيقونة بالكامل', 'Hide Completely')}</span>
              </button>
            </div>
          </SpotlightCard>
        )}
      </div>
    </div>
  );
}

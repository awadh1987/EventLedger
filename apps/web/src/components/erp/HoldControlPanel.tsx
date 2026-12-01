'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Loader2,
  Lock,
  PlusCircle,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  X,
} from 'lucide-react';
import { useAuthSession } from '@/components/providers/auth-provider';
import { SpotlightCard, SpotlightHeading } from '@/components/ui/spotlight-elements';
import { useActionLock } from '@/hooks/useActionLock';
import { useAutoDismiss } from '@/hooks/useAutoDismiss';
import { apiFetch } from '@/lib/api';
import { DEFAULT_HOLD_POLICY, formatHoldCountdown, isProvisionalHoldStatus } from '@/lib/hold-policy';
import type { HoldPolicy } from '@/lib/types';

export interface ActiveHoldEventRow {
  id: string;
  event_code: string;
  title?: string | null;
  client_name?: string;
  client_phone?: string;
  hall_name?: string;
  hall_name_ar?: string;
  start_time: string;
  status: string;
  hold_expires_at?: string | null;
  paid_amount?: number;
  total_amount?: number;
}

interface Props {
  locale: 'ar' | 'en';
  events?: ActiveHoldEventRow[];
  onRefresh?: () => Promise<void> | void;
}

export function HoldControlPanel({ locale, events, onRefresh }: Props) {
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);
  const { user, tenantSlug } = useAuthSession();
  const canEditPolicy = user?.staff_role === 'OWNER' || user?.staff_role === 'ADMIN';
  const { busy, isBusy, runLocked } = useActionLock();

  const [policy, setPolicy] = useState<HoldPolicy>(DEFAULT_HOLD_POLICY);
  const [loadedEvents, setLoadedEvents] = useState<ActiveHoldEventRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [extendHoursByEvent, setExtendHoursByEvent] = useState<Record<string, number>>({});

  useAutoDismiss(notice, () => setNotice(null), 4000);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [pol, evRes] = await Promise.all([
        apiFetch<HoldPolicy>('/api/v1/erp/settings/hold-policy', {}, tenantSlug || undefined),
        events === undefined
          ? apiFetch<ActiveHoldEventRow[]>('/api/v1/bookings/events', {}, tenantSlug || undefined).catch(() => [])
          : Promise.resolve(events),
      ]);
      if (pol) setPolicy({ ...DEFAULT_HOLD_POLICY, ...pol });
      if (events === undefined) setLoadedEvents(Array.isArray(evRes) ? evRes : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('تعذر تحميل سياسة الحجوزات المؤقتة', 'Failed to load hold policy'));
    } finally {
      setLoading(false);
    }
  }, [events, tenantSlug]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeHallsHoldList = useMemo(() => {
    const src = events !== undefined ? events : loadedEvents;
    return src.filter((ev) => isProvisionalHoldStatus(ev.status));
  }, [events, loadedEvents]);

  const handleSavePolicy = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditPolicy) return;
    return runLocked('save-hold-policy', async () => {
      setError(null);
      try {
        const res = await apiFetch<{ status: string; hold_policy: HoldPolicy }>(
          '/api/v1/erp/settings/hold-policy',
          {
            method: 'PUT',
            body: policy,
          },
          tenantSlug || undefined
        );
        if (res.hold_policy) setPolicy({ ...DEFAULT_HOLD_POLICY, ...res.hold_policy });
        setNotice(tr('تم تحديث ضوابط الحجوزات المؤقتة بنجاح.', 'Temporary hold controls saved.'));
        await onRefresh?.();
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر حفظ السياسة', 'Failed to update hold policy'));
      }
    });
  };

  const handleReleaseHold = (eventId: string) =>
    runLocked(`release:${eventId}`, async () => {
      setError(null);
      try {
        await apiFetch(
          `/api/v1/erp/bookings/${eventId}/release-hold`,
          { method: 'POST', body: {} },
          tenantSlug || undefined
        );
        setNotice(tr('تم فك الحجز المؤقت وإتاحة الموعد فوراً.', 'Provisional hold released immediately.'));
        await (onRefresh ? onRefresh() : loadData());
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر فك الحجز المؤقت', 'Release failed'));
      }
    });

  const handleExtendHold = (eventId: string) =>
    runLocked(`extend:${eventId}`, async () => {
      setError(null);
      const extra = Math.min(24, Math.max(1, extendHoursByEvent[eventId] || 6));
      try {
        await apiFetch(
          `/api/v1/erp/bookings/${eventId}/extend-hold`,
          { method: 'POST', body: { extra_hours: extra, reason: 'Manual manager extension' } },
          tenantSlug || undefined
        );
        setNotice(tr(`تم تمديد مهلة الحجز المؤقت بمقدار ${extra} ساعات.`, `Hold extended by ${extra}h.`));
        await (onRefresh ? onRefresh() : loadData());
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر تمديد المهلة', 'Extend failed'));
      }
    });

  const numInputCls =
    'min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-mono dark:border-slate-700 dark:bg-slate-950 disabled:opacity-60';

  return (
    <div className="space-y-6 text-start" dir={isRtl ? 'rtl' : 'ltr'}>
      {notice && (
        <div className="flex items-start justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
          <span className="min-w-0 flex-1 break-words">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label={tr('إغلاق', 'Dismiss')} className="shrink-0 p-0.5">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {error && (
        <div role="alert" className="flex items-start justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs font-semibold text-rose-700 dark:text-rose-300">
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label={tr('إغلاق', 'Dismiss')} className="shrink-0 p-0.5">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Policy Settings Form */}
      <SpotlightCard className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3 dark:border-slate-800">
          <div>
            <SpotlightHeading as="h2" className="text-lg">
              {tr('لوحة التحكم بالحجوزات المؤقتة والحماية من الوهمي', 'Temporary Hold Policy & Anti-Abuse Control')}
            </SpotlightHeading>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {tr(
                'يمتلك المالك والمدير العام كامل الصلاحية لتعطيل الحجوزات المؤقتة نهائياً أو تقييد مدتها والتحقق عبر OTP والعربون.',
                'Owners & Admins have full authority to disable provisional holds completely or enforce strict duration, OTP, IP & deposit limits.'
              )}
            </p>
          </div>
          {!canEditPolicy && (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-3 py-1 text-[11px] font-bold text-amber-600 dark:text-amber-300">
              <Lock className="h-3.5 w-3.5" />
              {tr('للقراءة فقط — يتطلب صلاحية OWNER / ADMIN', 'Read-only · OWNER / ADMIN required')}
            </span>
          )}
        </div>

        {loading ? (
          <div className="flex items-center gap-2 py-6 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>{tr('جارٍ تحميل ضوابط الحجز المؤقت...', 'Loading hold controls...')}</span>
          </div>
        ) : (
          <form onSubmit={handleSavePolicy} className="space-y-5">
            {/* Master Kill-Switch */}
            <div
              className={`rounded-2xl border p-4 transition ${
                policy.holds_enabled
                  ? 'border-emerald-500/40 bg-emerald-500/5'
                  : 'border-rose-500/50 bg-rose-500/10'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  {policy.holds_enabled ? (
                    <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-500" />
                  ) : (
                    <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-rose-500" />
                  )}
                  <div className="space-y-1 text-xs">
                    <div className="text-sm font-bold text-slate-900 dark:text-white">
                      {policy.holds_enabled
                        ? tr('السماح بالحجوزات المؤقتة (مُفعّل)', 'Allow Temporary Unpaid Holds (ENABLED)')
                        : tr('الحجوزات المؤقتة متوقفة كلياً — يتطلب دفع عربون فوري', 'Temporary Holds DISABLED — Immediate Deposit Required')}
                    </div>
                    <p className="text-slate-600 dark:text-slate-300">
                      {tr(
                        'عند إيقاف هذا المفتاح، يُمنع أي حجز غير مدفوع من قِبل العملاء أو واجهة القاعة لحماية التواريخ من التلاعب.',
                        'Disabling this switch blocks all unpaid temporary holds across storefront & public APIs to prevent fake date-locking.'
                      )}
                    </p>
                  </div>
                </div>
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold dark:border-slate-700 dark:bg-slate-900">
                  <input
                    type="checkbox"
                    disabled={!canEditPolicy}
                    checked={policy.holds_enabled}
                    onChange={(e) => setPolicy({ ...policy, holds_enabled: e.target.checked })}
                    className="h-4 w-4 accent-[var(--brand-primary,#D4AF37)]"
                  />
                  <span>{policy.holds_enabled ? tr('مفعّل', 'Enabled') : tr('معطّل (حماية قصوى)', 'Disabled')}</span>
                </label>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="mb-1 block text-xs font-semibold">
                  {tr('مدة الحجز المؤقت (1–24 ساعة)', 'Hold Window Hours (1–24h)')}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    min={1}
                    max={24}
                    disabled={!canEditPolicy || !policy.holds_enabled}
                    value={policy.hold_window_hours}
                    onChange={(e) => setPolicy({ ...policy, hold_window_hours: Number(e.target.value) })}
                    className="flex-1 accent-[var(--brand-primary,#D4AF37)]"
                  />
                  <input
                    type="number"
                    min={1}
                    max={24}
                    disabled={!canEditPolicy || !policy.holds_enabled}
                    value={policy.hold_window_hours}
                    onChange={(e) =>
                      setPolicy({ ...policy, hold_window_hours: Math.min(24, Math.max(1, Number(e.target.value) || 1)) })
                    }
                    className="min-h-[38px] w-16 rounded-lg border border-slate-300 bg-white px-2 text-center font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold">
                  {tr('أقصى حجوزات مؤقتة نشطة لكل عميل', 'Max Active Holds / Client')}
                </label>
                <input
                  type="number"
                  min={0}
                  max={10}
                  disabled={!canEditPolicy || !policy.holds_enabled}
                  value={policy.max_active_holds_per_client}
                  onChange={(e) =>
                    setPolicy({ ...policy, max_active_holds_per_client: Math.min(10, Math.max(0, Number(e.target.value) || 0)) })
                  }
                  className={numInputCls}
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold">
                  {tr('أقصى حجوزات لكل رقم جوال', 'Max Active Holds / Phone')}
                </label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  disabled={!canEditPolicy || !policy.holds_enabled}
                  value={policy.max_active_holds_per_phone}
                  onChange={(e) =>
                    setPolicy({ ...policy, max_active_holds_per_phone: Math.min(20, Math.max(1, Number(e.target.value) || 1)) })
                  }
                  className={numInputCls}
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold">
                  {tr('الحد اليومي لكل عنوان IP', 'Max Holds / IP / Day')}
                </label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  disabled={!canEditPolicy || !policy.holds_enabled}
                  value={policy.max_holds_per_ip_per_day}
                  onChange={(e) =>
                    setPolicy({ ...policy, max_holds_per_ip_per_day: Math.min(100, Math.max(1, Number(e.target.value) || 1)) })
                  }
                  className={numInputCls}
                />
              </div>
            </div>

            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="mb-1 block text-xs font-semibold">
                  {tr('نسبة العربون الدنيا عند الدفع (%)', 'Minimum Deposit (%)')}
                </label>
                <input
                  type="number"
                  min={10}
                  max={100}
                  step={5}
                  disabled={!canEditPolicy}
                  value={policy.min_deposit_percent}
                  onChange={(e) =>
                    setPolicy({ ...policy, min_deposit_percent: Math.min(100, Math.max(10, Number(e.target.value) || 10)) })
                  }
                  className={numInputCls}
                />
              </div>

              <label className="flex items-center gap-2 rounded-xl border border-slate-200 p-3 text-xs font-semibold dark:border-slate-800">
                <input
                  type="checkbox"
                  disabled={!canEditPolicy || !policy.holds_enabled}
                  checked={policy.require_phone_otp}
                  onChange={(e) => setPolicy({ ...policy, require_phone_otp: e.target.checked })}
                />
                <span>{tr('اشتراط رمز OTP للجوال قبل الحجز المؤقت', 'Require WhatsApp/SMS OTP for holds')}</span>
              </label>

              <label className="flex items-center gap-2 rounded-xl border border-slate-200 p-3 text-xs font-semibold dark:border-slate-800">
                <input
                  type="checkbox"
                  disabled={!canEditPolicy || !policy.holds_enabled}
                  checked={policy.require_transfer_reference}
                  onChange={(e) => setPolicy({ ...policy, require_transfer_reference: e.target.checked })}
                />
                <span>{tr('اشتراط رقم مرجع حوالة للحجز المؤقت', 'Require transfer reference on holds')}</span>
              </label>

              <label className="flex items-center gap-2 rounded-xl border border-slate-200 p-3 text-xs font-semibold dark:border-slate-800">
                <input
                  type="checkbox"
                  disabled={!canEditPolicy}
                  checked={policy.auto_release_enabled}
                  onChange={(e) => setPolicy({ ...policy, auto_release_enabled: e.target.checked })}
                />
                <span>{tr('فك الحجوزات المنتهية تلقائياً في الخلفية', 'Auto-release expired holds')}</span>
              </label>
            </div>

            {canEditPolicy && (
              <div className="flex justify-end border-t border-slate-200 pt-3 dark:border-slate-800">
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-5 text-xs font-bold text-slate-950 disabled:opacity-50"
                >
                  {isBusy('save-hold-policy') ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                  <span>{tr('حفظ ضوابط الحجز المؤقت', 'Save Hold Policy')}</span>
                </button>
              </div>
            )}
          </form>
        )}
      </SpotlightCard>

      {/* Active Provisional Holds Live Monitor */}
      <SpotlightCard className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-amber-500" />
            <SpotlightHeading as="h2" className="text-base">
              {tr(`الحجوزات المؤقتة النشطة (${activeHallsHoldList.length})`, `Active Provisional Holds (${activeHallsHoldList.length})`)}
            </SpotlightHeading>
          </div>
          <button
            type="button"
            onClick={() => void (onRefresh ? onRefresh() : loadData())}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-300 px-3 text-xs font-semibold dark:border-slate-700"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{tr('تحديث القائمة', 'Refresh')}</span>
          </button>
        </div>

        {activeHallsHoldList.length === 0 ? (
          <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900/50">
            <AlertTriangle className="h-4 w-4 text-emerald-500" />
            <span>{tr('لا توجد حجوزات مؤقتة قيد الانتظار حالياً.', 'No active provisional holds pending payment.')}</span>
          </div>
        ) : (
          <div className="space-y-3">
            {activeHallsHoldList.map((ev) => {
              const countdown = formatHoldCountdown(ev.hold_expires_at, locale);
              const extraHrs = extendHoursByEvent[ev.id] || 6;
              return (
                <div
                  key={ev.id}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3.5 md:flex-row md:items-center"
                >
                  <div className="min-w-0 space-y-1 text-xs">
                    <div className="flex flex-wrap items-center gap-2 font-bold">
                      <span dir="ltr" className="font-mono text-[var(--brand-primary,#D4AF37)]">
                        {ev.event_code}
                      </span>
                      <span>{ev.title || ev.client_name || tr('حجز مؤقت', 'Provisional Hold')}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          countdown.expired
                            ? 'bg-rose-500/20 text-rose-500'
                            : 'bg-amber-500/20 text-amber-600 dark:text-amber-300'
                        }`}
                      >
                        {countdown.text}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-3 text-slate-600 dark:text-slate-400">
                      <span>{isRtl ? ev.hall_name_ar || ev.hall_name : ev.hall_name || ev.hall_name_ar}</span>
                      <span dir="ltr" className="font-mono">{ev.start_time.slice(0, 16).replace('T', ' ')}</span>
                      {ev.client_phone && <span dir="ltr" className="font-mono">{ev.client_phone}</span>}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1">
                      <select
                        value={extraHrs}
                        onChange={(e) =>
                          setExtendHoursByEvent((prev) => ({ ...prev, [ev.id]: Number(e.target.value) }))
                        }
                        className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                      >
                        <option value={3}>+3h</option>
                        <option value={6}>+6h</option>
                        <option value={12}>+12h</option>
                        <option value={24}>+24h</option>
                      </select>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleExtendHold(ev.id)}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 text-xs font-bold text-sky-600 hover:bg-sky-500/20 disabled:opacity-50 dark:text-sky-300"
                      >
                        {isBusy(`extend:${ev.id}`) ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <PlusCircle className="h-3.5 w-3.5" />
                        )}
                        <span>{tr('تمديد', 'Extend')}</span>
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleReleaseHold(ev.id)}
                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 text-xs font-bold text-rose-600 hover:bg-rose-500/20 disabled:opacity-50 dark:text-rose-300"
                    >
                      {isBusy(`release:${ev.id}`) ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Unlock className="h-3.5 w-3.5" />
                      )}
                      <span>{tr('فك الحجز الآن', 'Release Now')}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </SpotlightCard>
    </div>
  );
}

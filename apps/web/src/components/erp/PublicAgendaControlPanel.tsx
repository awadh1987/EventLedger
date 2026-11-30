'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { CalendarEventRow } from '@/components/erp/OutlookHallCalendar';
import { useAuthSession } from '@/components/providers/auth-provider';
import { SpotlightCard, SpotlightHeading } from '@/components/ui/spotlight-elements';
import { useActionLock } from '@/hooks/useActionLock';
import { useAutoDismiss } from '@/hooks/useAutoDismiss';
import { apiFetch } from '@/lib/api';
import { formatEventStatusLabel } from '@/lib/hold-policy';
import type { PublicAgendaEffectiveState, PublicAgendaPolicy, PublicAgendaStatus } from '@/lib/types';

type ModerationFilter = 'ALL_OPTED_IN' | 'PENDING' | 'APPROVED' | 'HIDDEN' | 'ALL';

const DEFAULT_PUBLIC_AGENDA_POLICY: PublicAgendaPolicy = {
  public_agenda_enabled: true,
  public_agenda_requires_approval: true,
};

interface Props {
  locale: 'ar' | 'en';
  events?: CalendarEventRow[];
  onRefresh?: () => Promise<void> | void;
}

export function PublicAgendaControlPanel({ locale, events, onRefresh }: Props) {
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);
  const { user, tenantSlug } = useAuthSession();

  const canEditPolicy = user?.staff_role === 'OWNER' || user?.staff_role === 'ADMIN';
  const canModerate =
    user?.staff_role === 'OWNER' ||
    user?.staff_role === 'ADMIN' ||
    user?.staff_role === 'OPS_MANAGER' ||
    user?.staff_role === 'SALES_MANAGER';
  const { busy, isBusy, runLocked } = useActionLock();

  const [policy, setPolicy] = useState<PublicAgendaPolicy>(DEFAULT_PUBLIC_AGENDA_POLICY);
  const [loadedEvents, setLoadedEvents] = useState<CalendarEventRow[]>([]);
  const [filter, setFilter] = useState<ModerationFilter>('ALL_OPTED_IN');
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useAutoDismiss(notice, () => setNotice(null), 4000);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [pol, evRes] = await Promise.all([
        apiFetch<PublicAgendaPolicy>('/api/v1/erp/settings/public-agenda', {}, tenantSlug || undefined),
        events === undefined
          ? apiFetch<CalendarEventRow[]>('/api/v1/bookings/events', {}, tenantSlug || undefined).catch(() => [])
          : Promise.resolve(events),
      ]);
      if (pol) setPolicy({ ...DEFAULT_PUBLIC_AGENDA_POLICY, ...pol });
      if (events === undefined) setLoadedEvents(Array.isArray(evRes) ? evRes : []);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : tr('تعذر تحميل إعدادات الأجندة العامة', 'Failed to load Public Agenda settings')
      );
    } finally {
      setLoading(false);
    }
  }, [events, tenantSlug]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const sourceEvents = useMemo(() => (events !== undefined ? events : loadedEvents), [events, loadedEvents]);

  const counts = useMemo(() => {
    const optedIn = sourceEvents.filter((ev) => Boolean(ev.show_on_public_agenda));
    return {
      ALL_OPTED_IN: optedIn.length,
      PENDING: sourceEvents.filter(
        (ev) => Boolean(ev.show_on_public_agenda) && ev.public_agenda_status === 'PENDING'
      ).length,
      APPROVED: sourceEvents.filter(
        (ev) => Boolean(ev.show_on_public_agenda) && ev.public_agenda_status === 'APPROVED'
      ).length,
      HIDDEN: sourceEvents.filter((ev) => ev.public_agenda_status === 'HIDDEN').length,
      ALL: sourceEvents.length,
    };
  }, [sourceEvents]);

  const filteredEvents = useMemo(() => {
    return sourceEvents.filter((ev) => {
      if (filter === 'ALL_OPTED_IN') return Boolean(ev.show_on_public_agenda);
      if (filter === 'PENDING') return Boolean(ev.show_on_public_agenda) && ev.public_agenda_status === 'PENDING';
      if (filter === 'APPROVED') return Boolean(ev.show_on_public_agenda) && ev.public_agenda_status === 'APPROVED';
      if (filter === 'HIDDEN') return ev.public_agenda_status === 'HIDDEN';
      return true;
    });
  }, [filter, sourceEvents]);

  const handleSavePolicy = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditPolicy) return;
    return runLocked('save-public-agenda-policy', async () => {
      setError(null);
      try {
        const res = await apiFetch<{ status: string; public_agenda: PublicAgendaPolicy }>(
          '/api/v1/erp/settings/public-agenda',
          {
            method: 'PUT',
            body: policy,
          },
          tenantSlug || undefined
        );
        if (res.public_agenda) setPolicy({ ...DEFAULT_PUBLIC_AGENDA_POLICY, ...res.public_agenda });
        setNotice(tr('تم حفظ إعدادات الأجندة العامة بنجاح.', 'Public Agenda governance policy saved.'));
        await (onRefresh ? onRefresh() : loadData());
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر حفظ إعدادات الأجندة العامة', 'Save failed'));
      }
    });
  };

  const handleModerateEvent = (eventId: string, action: 'APPROVE' | 'HIDE' | 'RESET') =>
    runLocked(`agenda-mod:${eventId}:${action}`, async () => {
      setError(null);
      try {
        const res = await apiFetch<{
          show_on_public_agenda: boolean;
          public_agenda_display_mode: 'EVENT_AND_HALL' | 'CATEGORY_ONLY';
          public_agenda_status: PublicAgendaStatus;
          public_agenda_moderated_at?: string | null;
          public_agenda_effective_state: PublicAgendaEffectiveState;
        }>(
          `/api/v1/erp/bookings/${eventId}/public-agenda`,
          { method: 'POST', body: { action } },
          tenantSlug || undefined
        );
        if (events === undefined) {
          setLoadedEvents((prev) =>
            prev.map((ev) =>
              ev.id === eventId
                ? {
                    ...ev,
                    show_on_public_agenda: res.show_on_public_agenda,
                    public_agenda_display_mode: res.public_agenda_display_mode,
                    public_agenda_status: res.public_agenda_status,
                    public_agenda_moderated_at: res.public_agenda_moderated_at,
                    public_agenda_effective_state: res.public_agenda_effective_state,
                  }
                : ev
            )
          );
        } else {
          await onRefresh?.();
        }
        setNotice(
          action === 'APPROVE'
            ? tr('تمت الموافقة على عرض الفعالية في الأجندة العامة.', 'Event approved for Public Agenda.')
            : action === 'HIDE'
              ? tr('تم إخفاء الفعالية من الأجندة العامة.', 'Event hidden from Public Agenda.')
              : tr('تمت إعادة تعيين حالة الظهور وفق السياسة.', 'Event Public Agenda status reset.')
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر تنفيذ الإجراء', 'Moderation action failed'));
      }
    });

  const renderStateBadge = (state?: PublicAgendaEffectiveState) => {
    const s = state || 'OPTED_OUT';
    if (s === 'VISIBLE') {
      return (
        <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
          {tr('ظاهرة علناً', 'Visible')}
        </span>
      );
    }
    if (s === 'AWAITING_ADMIN_APPROVAL') {
      return (
        <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-bold text-amber-700 dark:text-amber-300">
          {tr('بانتظار الاعتماد', 'Pending Approval')}
        </span>
      );
    }
    if (s === 'AWAITING_BOOKING_CONFIRMATION') {
      return (
        <span className="rounded-full border border-sky-500/40 bg-sky-500/10 px-2.5 py-0.5 text-[11px] font-bold text-sky-700 dark:text-sky-300">
          {tr('تُعرض عند تأكيد الحجز', 'Awaiting Confirmation')}
        </span>
      );
    }
    if (s === 'HIDDEN_BY_ADMIN') {
      return (
        <span className="rounded-full border border-rose-500/40 bg-rose-500/10 px-2.5 py-0.5 text-[11px] font-bold text-rose-700 dark:text-rose-300">
          {tr('مخفية من الإدارة', 'Hidden by Admin')}
        </span>
      );
    }
    if (s === 'AGENDA_DISABLED_BY_VENUE') {
      return (
        <span className="rounded-full border border-slate-400/40 bg-slate-500/10 px-2.5 py-0.5 text-[11px] font-bold text-slate-600 dark:text-slate-300">
          {tr('الأجندة معطلة', 'Agenda Disabled')}
        </span>
      );
    }
    return (
      <span className="rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">
        {tr('دون موافقة العميل', 'Opted Out')}
      </span>
    );
  };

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

      {/* Policy Settings Card */}
      <SpotlightCard className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3 dark:border-slate-800">
          <div>
            <SpotlightHeading as="h2" className="flex items-center gap-2 text-lg">
              <Globe className="h-5 w-5 text-[var(--brand-primary,#D4AF37)]" />
              <span>{tr('إعدادات الأجندة العامة وحوكمة الخصوصية', 'Public Agenda Policy & Privacy Controls')}</span>
            </SpotlightHeading>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {tr(
                'تحكم في إتاحة الأجندة العامة على صفحة المنشأة وصفحة إيفنت ليدجر، واشتراط موافقة الإدارة قبل النشر.',
                'Control whether confirmed, client-opted-in events appear on the Public Agenda and enforce admin moderation.'
              )}
            </p>
          </div>
          {!canEditPolicy && (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-3 py-1 text-[11px] font-bold text-amber-600 dark:text-amber-300">
              <Lock className="h-3.5 w-3.5" />
              {tr('تعديل السياسة يتطلب OWNER / ADMIN', 'Policy edits require OWNER / ADMIN')}
            </span>
          )}
        </div>

        {loading ? (
          <div className="flex items-center gap-2 py-6 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
            <span>{tr('جارٍ تحميل إعدادات الأجندة العامة...', 'Loading Public Agenda controls...')}</span>
          </div>
        ) : (
          <form onSubmit={handleSavePolicy} className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div
                className={`rounded-2xl border p-4 transition-colors motion-reduce:transition-none ${
                  policy.public_agenda_enabled
                    ? 'border-[var(--brand-primary,#D4AF37)]/45 bg-[var(--brand-primary,#D4AF37)]/5'
                    : 'border-slate-300 bg-slate-100/60 dark:border-slate-700 dark:bg-slate-900/60'
                }`}
              >
                <label className="flex cursor-pointer items-start justify-between gap-3 text-xs">
                  <div className="space-y-1">
                    <div className="text-sm font-bold text-slate-900 dark:text-white">
                      {tr('تفعيل الأجندة العامة للمنشأة', 'Enable Venue Public Agenda')}
                    </div>
                    <p className="text-slate-600 dark:text-slate-400">
                      {tr(
                        'يسمح بعرض الفعاليات المؤكدة التي وافق أصحابها على نشرها في تبويب الأجندة العامة فقط دون أي بيانات تواصل أو أسعار.',
                        'Allows client-opted-in confirmed events to appear in the optional Agenda tab without contact info, guest counts, or pricing.'
                      )}
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    disabled={!canEditPolicy || busy}
                    checked={policy.public_agenda_enabled}
                    onChange={(e) => setPolicy({ ...policy, public_agenda_enabled: e.target.checked })}
                    className="mt-1 h-4 w-4 shrink-0 accent-[var(--brand-primary,#D4AF37)]"
                  />
                </label>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white/70 p-4 transition-colors motion-reduce:transition-none hover:border-[var(--brand-primary,#D4AF37)]/45 dark:border-slate-800 dark:bg-slate-900/50">
                <label className="flex cursor-pointer items-start justify-between gap-3 text-xs">
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5 text-sm font-bold text-slate-900 dark:text-white">
                      <ShieldCheck className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
                      <span>{tr('اشتراط موافقة إدارة القاعة قبل النشر', 'Require Admin Approval Before Publishing')}</span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-400">
                      {tr(
                        'عند التفعيل، تبقى موافقة العميل بانتظار اعتماد مدير القاعة قبل الظهور للجمهور.',
                        'When enabled, opted-in events stay pending until approved by a venue admin or manager.'
                      )}
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    disabled={!canEditPolicy || busy}
                    checked={policy.public_agenda_requires_approval}
                    onChange={(e) => setPolicy({ ...policy, public_agenda_requires_approval: e.target.checked })}
                    className="mt-1 h-4 w-4 shrink-0 accent-[var(--brand-primary,#D4AF37)]"
                  />
                </label>
              </div>
            </div>

            {canEditPolicy && (
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={isBusy('save-public-agenda-policy')}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-5 text-xs font-bold text-slate-950 shadow disabled:opacity-50"
                >
                  {isBusy('save-public-agenda-policy') ? (
                    <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
                  ) : (
                    <Save className="h-4 w-4" />
                  )}
                  <span>{tr('حفظ إعدادات الأجندة', 'Save Public Agenda Settings')}</span>
                </button>
              </div>
            )}
          </form>
        )}
      </SpotlightCard>

      {/* Opted-In & Moderated Events Queue */}
      <SpotlightCard className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <SpotlightHeading as="h3" className="text-base">
              {tr('مراجعة وإدارة فعاليات الأجندة العامة', 'Public Agenda Opt-In & Moderation Queue')}
            </SpotlightHeading>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {tr(
                'اعتمد أو اخفِ الفعاليات المختارة؛ لا تُنشر أي فعالية ما لم يوافق العميل ويكون الحجز مؤكداً.',
                'Approve, hide, or reset opted-in events. Events never publish publicly unless opted in and booking is CONFIRMED.'
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void (onRefresh ? onRefresh() : loadData())}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-300 px-3 text-xs font-semibold hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{tr('تحديث', 'Refresh')}</span>
          </button>
        </div>

        <div className="flex flex-wrap gap-2">
          {(
            [
              { id: 'ALL_OPTED_IN', ar: 'الموافقون للنشر', en: 'Opted In' },
              { id: 'PENDING', ar: 'بانتظار الاعتماد', en: 'Pending' },
              { id: 'APPROVED', ar: 'المعتمدة', en: 'Approved' },
              { id: 'HIDDEN', ar: 'المخفية', en: 'Hidden' },
              { id: 'ALL', ar: 'كل الفعاليات', en: 'All Events' },
            ] as { id: ModerationFilter; ar: string; en: string }[]
          ).map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors motion-reduce:transition-none ${
                  active
                    ? 'border-[var(--brand-primary,#D4AF37)] bg-[var(--brand-primary,#D4AF37)] text-slate-950'
                    : 'border-slate-300 bg-white text-slate-700 hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
                }`}
              >
                {isRtl ? tab.ar : tab.en} ({counts[tab.id]})
              </button>
            );
          })}
        </div>

        {filteredEvents.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500 dark:border-slate-700">
            {tr('لا توجد فعاليات مطابقة لهذا التصنيف حالياً.', 'No events match this Public Agenda filter.')}
          </div>
        ) : (
          <div className="space-y-3">
            {filteredEvents.map((ev) => {
              const optedIn = Boolean(ev.show_on_public_agenda);
              const modeLabel =
                ev.public_agenda_display_mode === 'CATEGORY_ONLY'
                  ? tr('الفئة والقاعة فقط', 'Category & Hall Only')
                  : tr('اسم المناسبة والقاعة', 'Event Title & Hall');
              const publicPreview =
                ev.public_agenda_display_mode === 'CATEGORY_ONLY'
                  ? `${ev.event_type} · ${isRtl ? ev.hall_name_ar : ev.hall_name}`
                  : `${ev.title || ev.event_type} · ${isRtl ? ev.hall_name_ar : ev.hall_name}`;

              return (
                <div
                  key={ev.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/90 bg-white/70 p-3.5 text-xs transition-colors motion-reduce:transition-none hover:border-[var(--brand-primary,#D4AF37)]/50 dark:border-slate-800 dark:bg-slate-900/50"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span dir="ltr" className="font-mono font-bold text-[var(--brand-primary,#D4AF37)]">
                        {ev.event_code}
                      </span>
                      <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-bold dark:border-slate-700 dark:bg-slate-800">
                        {formatEventStatusLabel(ev.status, locale)}
                      </span>
                      {renderStateBadge(ev.public_agenda_effective_state)}
                    </div>

                    <div className="font-semibold text-slate-900 dark:text-white">
                      {publicPreview}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                      <span dir="ltr" className="font-mono">
                        {ev.start_time.slice(0, 16).replace('T', ' ')} → {ev.end_time.slice(11, 16)}
                      </span>
                      <span>
                        {optedIn
                          ? `${tr('موافقة العميل: نعم', 'Client Opted In: Yes')} · ${modeLabel}`
                          : tr('موافقة العميل: لا (خاص)', 'Client Opted In: No (Private)')}
                      </span>
                    </div>
                  </div>

                  {canModerate && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busy || !optedIn || ev.public_agenda_status === 'APPROVED'}
                        onClick={() => handleModerateEvent(ev.id, 'APPROVE')}
                        title={
                          !optedIn
                            ? tr('لا يمكن الاعتماد بدون موافقة العميل', 'Requires client opt-in first')
                            : undefined
                        }
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-emerald-600 px-3 font-bold text-white disabled:opacity-40"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>{tr('اعتماد', 'Approve')}</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy || ev.public_agenda_status === 'HIDDEN'}
                        onClick={() => handleModerateEvent(ev.id, 'HIDE')}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 font-bold text-rose-600 disabled:opacity-40 dark:text-rose-300"
                      >
                        <EyeOff className="h-3.5 w-3.5" />
                        <span>{tr('إخفاء', 'Hide')}</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleModerateEvent(ev.id, 'RESET')}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-300 px-3 font-semibold hover:border-[var(--brand-primary,#D4AF37)] disabled:opacity-40 dark:border-slate-700"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>{tr('إعادة ضبط', 'Reset')}</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </SpotlightCard>
    </div>
  );
}

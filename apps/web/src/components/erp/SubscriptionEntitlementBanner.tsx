'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, CheckCircle2, Crown, Loader2, Lock, Sparkles, X } from 'lucide-react';
import { useAuthSession } from '@/components/providers/auth-provider';
import { ModalOverlay } from '@/components/ui/ModalOverlay';
import { SpotlightCard } from '@/components/ui/spotlight-elements';
import { useActionLock } from '@/hooks/useActionLock';
import { useAutoDismiss } from '@/hooks/useAutoDismiss';
import { apiFetch } from '@/lib/api';
import type { EntitlementSnapshot, PlanInfo, SubscriptionTier } from '@/lib/types';

const TIER_BADGE: Record<string, string> = {
  BASIC: 'border-slate-400/40 bg-slate-500/15 text-slate-600 dark:text-slate-300',
  PRO: 'border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-300',
  ENTERPRISE: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300',
};

const CURRENCY_PREFIX: Record<'USD' | 'SAR' | 'YER', string> = {
  USD: '$',
  SAR: 'SAR ',
  YER: 'YER ',
};

interface Props {
  locale: 'ar' | 'en';
  hallsCount?: number;
  monthlyEventsCount?: number;
  staffCount?: number;
}

export function SubscriptionEntitlementBanner({
  locale,
  hallsCount,
  monthlyEventsCount,
  staffCount,
}: Props) {
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);
  const { user, tenantSlug } = useAuthSession();
  const { busy, isBusy, runLocked } = useActionLock();

  const [snapshot, setSnapshot] = useState<EntitlementSnapshot | null>(null);
  const [plans, setPlans] = useState<PlanInfo[]>([]);
  const [currency, setCurrency] = useState<'USD' | 'SAR' | 'YER'>('USD');
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [targetTier, setTargetTier] = useState<SubscriptionTier>('PRO');
  const [remarks, setRemarks] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useAutoDismiss(notice, () => setNotice(null), 4500);

  const canRequestUpgrade = user?.staff_role === 'OWNER' || user?.staff_role === 'ADMIN';

  const loadSnapshot = useCallback(async () => {
    if (!tenantSlug) return;
    try {
      const snap = await apiFetch<EntitlementSnapshot>('/api/v1/erp/subscription/entitlements', {}, tenantSlug);
      setSnapshot(snap);
      if (snap.billing_currency === 'SAR' || snap.billing_currency === 'YER' || snap.billing_currency === 'USD') {
        setCurrency(snap.billing_currency);
      }
      if (snap.subscription_tier === 'BASIC') setTargetTier('PRO');
      else if (snap.subscription_tier === 'PRO') setTargetTier('ENTERPRISE');
    } catch {
      // ignore if unauthorized role or temporarily offline
    }
  }, [tenantSlug]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  useEffect(() => {
    let alive = true;
    apiFetch<PlanInfo[]>(`/api/v1/public/plans?currency=${currency}`, { skipAuth: true })
      .then((res) => {
        if (alive && Array.isArray(res)) setPlans(res);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [currency]);

  const submitUpgradeRequest = (e: React.FormEvent) => {
    e.preventDefault();
    return runLocked('upgrade-request', async () => {
      setError(null);
      try {
        await apiFetch('/api/v1/governance/change-requests', {
          method: 'POST',
          body: {
            target_entity_type: 'TENANT',
            request_title: `Subscription Upgrade Request -> ${targetTier}`,
            proposed_values: {
              subscription_tier: targetTier,
              currency,
            },
            remarks: remarks.trim() || `Upgrade request to ${targetTier} (${currency})`,
          },
        });
        setUpgradeOpen(false);
        setRemarks('');
        setNotice(
          tr(
            'تم إرسال طلب ترقية الاشتراك لمدير المنصة وسيتم تفعيله فور المراجعة.',
            'Subscription upgrade request submitted to Super Admin for review.'
          )
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر إرسال طلب الترقية', 'Upgrade request failed'));
      }
    });
  };

  if (!snapshot) return null;

  const activePlan = plans.find((p) => p.tier === snapshot.subscription_tier);
  const resolvedAmount =
    snapshot.prices?.[currency] ??
    activePlan?.price_monthly ??
    (snapshot.subscription_tier === 'BASIC' ? 79 : snapshot.subscription_tier === 'PRO' ? 199 : 499);
  const displayPrice = `${CURRENCY_PREFIX[currency]}${Math.round(Number(resolvedAmount)).toLocaleString()}`;
  const hasOverrides = Boolean(
    snapshot.custom_monthly_price != null ||
      Object.keys(snapshot.quota_overrides || {}).length > 0 ||
      Object.keys(snapshot.feature_overrides || {}).length > 0
  );

  const quotaRows = [
    {
      key: 'halls',
      label: tr('القاعات', 'Halls'),
      used: hallsCount ?? null,
      max: snapshot.quotas.max_halls,
    },
    {
      key: 'staff',
      label: tr('حد الموظفين', 'Staff Limit'),
      used: staffCount ?? null,
      max: snapshot.quotas.max_staff_users,
    },
    {
      key: 'events',
      label: tr('حد فعاليات الشهر', 'Monthly Cap'),
      used: monthlyEventsCount ?? null,
      max: snapshot.quotas.max_monthly_bookings,
    },
    {
      key: 'wa',
      label: tr('رسائل واتساب/الشهر', 'WhatsApp / Mo'),
      used: snapshot.whatsapp_used_this_month ?? 0,
      max: snapshot.quotas.monthly_whatsapp_quota,
    },
  ];

  const featuredFlags = Object.entries(snapshot.features || {}).slice(0, 6);

  return (
    <SpotlightCard className="space-y-3 border-[var(--brand-primary,#D4AF37)]/30 bg-white/90 !p-4 text-start dark:bg-slate-900/90">
      {notice && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--brand-primary,#D4AF37)]/15 text-[var(--brand-primary,#D4AF37)]">
            <Crown className="h-4 w-4" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2 font-bold">
              <span className="text-slate-900 dark:text-white">
                {tr('خطة الاشتراك والصلاحيات:', 'Active SaaS Plan & Quotas:')}
              </span>
              <span
                className={`rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-bold ${
                  TIER_BADGE[snapshot.subscription_tier] || TIER_BADGE.BASIC
                }`}
              >
                {snapshot.subscription_tier}
              </span>
              <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-bold dark:bg-slate-800">
                {snapshot.subscription_status}
              </span>
              {hasOverrides && (
                <span className="inline-flex items-center gap-1 rounded bg-sky-500/15 px-2 py-0.5 text-[10px] font-bold text-sky-600 dark:text-sky-300">
                  <Sparkles className="h-3 w-3" />
                  {tr('تخصيص مفعّل', 'Custom Override')}
                </span>
              )}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              {tr('القيمة الشهرية:', 'Monthly rate:')}{' '}
              <span dir="ltr" className="font-mono font-bold text-slate-800 dark:text-slate-200">
                {displayPrice} / mo
              </span>
              {snapshot.grace_ends_at && (
                <span className="ms-2 text-amber-500">
                  · {tr('فترة السماح حتى', 'Grace until')} {snapshot.grace_ends_at.slice(0, 10)}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg border border-slate-300 p-0.5 text-[11px] dark:border-slate-700">
            {(['USD', 'SAR', 'YER'] as const).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCurrency(c)}
                className={`rounded px-2 py-1 font-bold ${
                  currency === c ? 'bg-[var(--brand-primary,#D4AF37)] text-slate-950' : 'text-slate-500'
                }`}
              >
                {c}
              </button>
            ))}
          </div>

          {canRequestUpgrade && (
            <button
              type="button"
              onClick={() => setUpgradeOpen(true)}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 text-xs font-bold text-slate-950"
            >
              <span>
                {snapshot.subscription_tier === 'ENTERPRISE'
                  ? tr('تعديل الحصص / الباقة', 'Manage Plan Quota')
                  : tr('ترقية الباقة', 'Request Upgrade')}
              </span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Quota Summary */}
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        {quotaRows.map((q) => {
          const pct = q.used !== null && q.max > 0 ? Math.min(100, Math.round((q.used / q.max) * 100)) : null;
          const warn = pct !== null && pct >= 85;
          return (
            <div key={q.key} className="rounded-lg border border-slate-200/80 bg-slate-50/70 p-2 text-[11px] dark:border-slate-800 dark:bg-slate-950/50">
              <div className="flex items-center justify-between gap-1 font-semibold">
                <span className="truncate text-slate-600 dark:text-slate-300">{q.label}</span>
                <span dir="ltr" className={`font-mono font-bold ${warn ? 'text-amber-500' : 'text-slate-900 dark:text-white'}`}>
                  {q.used !== null ? `${q.used} / ${q.max}` : `${q.max}`}
                </span>
              </div>
              {pct !== null && (
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                  <div
                    className={`h-full ${warn ? 'bg-amber-500' : 'bg-[var(--brand-primary,#D4AF37)]'}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Key Feature Flags Strip */}
      {featuredFlags.length > 0 && (
        <div className="flex flex-wrap gap-1.5 text-[10px]">
          {featuredFlags.map(([k, enabled]) => {
            const label = snapshot.feature_descriptions?.[k]?.[locale] || k;
            return (
              <span
                key={k}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 ${
                  enabled
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-slate-300 bg-slate-100 text-slate-500 dark:border-slate-800 dark:bg-slate-900'
                }`}
              >
                {enabled ? <CheckCircle2 className="h-3 w-3" /> : <Lock className="h-3 w-3" />}
                <span>{label}</span>
              </span>
            );
          })}
        </div>
      )}

      {/* Upgrade Request Modal */}
      <ModalOverlay
        open={upgradeOpen}
        onClose={() => setUpgradeOpen(false)}
        locale={locale}
        maxWidthClass="max-w-lg"
        title={tr('طلب ترقية باقة الاشتراك (Multi-Currency)', 'Request SaaS Tier Upgrade')}
      >
        <form onSubmit={submitUpgradeRequest} className="space-y-4 text-xs">
          {error && (
            <div role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-rose-500">
              {error}
            </div>
          )}

          <div className="grid gap-2 sm:grid-cols-3">
            {(['BASIC', 'PRO', 'ENTERPRISE'] as SubscriptionTier[]).map((t) => {
              const p = plans.find((x) => x.tier === t);
              const fallbackAmt = t === 'BASIC' ? 79 : t === 'PRO' ? 199 : 499;
              const amt = p?.price_monthly ?? p?.prices?.[currency] ?? fallbackAmt;
              const priceLabel = `${CURRENCY_PREFIX[p?.price_monthly != null ? currency : 'USD']}${Math.round(Number(amt)).toLocaleString()}`;
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTargetTier(t)}
                  className={`rounded-xl border p-3 text-start transition ${
                    targetTier === t
                      ? 'border-[var(--brand-primary,#D4AF37)] bg-[var(--brand-primary,#D4AF37)]/10 ring-1 ring-[var(--brand-primary,#D4AF37)]'
                      : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <div className="font-mono font-bold text-[var(--brand-primary,#D4AF37)]">{t}</div>
                  <div dir="ltr" className="mt-1 font-mono text-sm font-extrabold">
                    {priceLabel}/mo
                  </div>
                  {p && (
                    <div className="mt-1 text-[10px] text-slate-500">
                      {tr(
                        `${p.max_halls} قاعات · ${p.monthly_whatsapp_quota ?? 500} WA`,
                        `${p.max_halls} halls · ${p.monthly_whatsapp_quota ?? 500} WA`
                      )}
                    </div>
                  )}
                </button>
              );
            })}
          </div>

          <div>
            <label className="mb-1 block font-semibold">{tr('ملاحظات الطلب / الحصص المطلوبة', 'Upgrade Notes / Quota Needs')}</label>
            <textarea
              rows={3}
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder={tr('مثال: نرغب بالترقية لفتح 4 قاعات وزيادة رصيد الواتساب...', 'e.g. Upgrading to expand hall count and monthly WhatsApp quota...')}
              className="w-full rounded-lg border border-slate-300 bg-white p-2.5 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setUpgradeOpen(false)}
              className="min-h-[38px] rounded-lg border border-slate-300 px-4 font-semibold dark:border-slate-700"
            >
              {tr('إلغاء', 'Cancel')}
            </button>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-4 font-bold text-slate-950 disabled:opacity-50"
            >
              {isBusy('upgrade-request') && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{tr('إرسال طلب الترقية للإدارة', 'Submit Upgrade Request')}</span>
            </button>
          </div>
        </form>
      </ModalOverlay>
    </SpotlightCard>
  );
}

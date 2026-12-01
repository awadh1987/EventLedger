'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { CalendarDays, CalendarPlus, Clock, Globe, Loader2, MapPin, ShieldCheck, Sparkles } from 'lucide-react';
import { SpotlightCard, SpotlightHeading } from '@/components/ui/spotlight-elements';
import { apiFetch, localizedVenueCity, localizedVenueName, tenantPath } from '@/lib/api';
import { downloadCalendarIcs } from '@/lib/ics';
import type { PublicAgendaItem } from '@/lib/types';

interface AgendaPayload {
  scope: 'TENANT' | 'PLATFORM';
  tenant_slug: string | null;
  public_agenda_enabled: boolean;
  requires_approval?: boolean;
  items: PublicAgendaItem[];
  total: number;
}

export interface PublicAgendaSectionProps {
  mode: 'GLOBAL_ROOT' | 'TENANT_STOREFRONT';
  locale: 'ar' | 'en';
  tenantSlug?: string;
  onBookSlotClick?: () => void;
}

export function PublicAgendaSection({
  mode,
  locale,
  tenantSlug,
  onBookSlotClick,
}: PublicAgendaSectionProps) {
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);

  const [loading, setLoading] = useState(true);
  const [payload, setPayload] = useState<AgendaPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [venueFilter, setVenueFilter] = useState<string>('ALL');
  const [hallFilter, setHallFilter] = useState<string>('ALL');

  useEffect(() => {
    if (mode === 'TENANT_STOREFRONT' && !tenantSlug) return;
    let alive = true;
    setLoading(true);
    setError(null);
    const endpoint =
      mode === 'TENANT_STOREFRONT' && tenantSlug
        ? `/public/tenants/${encodeURIComponent(tenantSlug)}/agenda`
        : '/public/agenda';

    apiFetch<AgendaPayload>(endpoint, { skipAuth: true }, tenantSlug)
      .then((res) => {
        if (alive) setPayload(res);
      })
      .catch((err) => {
        if (alive) {
          setPayload(null);
          setError(err instanceof Error ? err.message : tr('تعذر تحميل الأجندة العامة.', 'Unable to load Public Agenda.'));
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [mode, tenantSlug]);

  const items = useMemo(() => payload?.items || [], [payload?.items]);

  const venueOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of items) {
      if (!map.has(item.tenant_slug)) {
        map.set(item.tenant_slug, localizedVenueName(item.venue_name, locale) || item.venue_name);
      }
    }
    return Array.from(map.entries()).map(([slug, label]) => ({ slug, label }));
  }, [items, locale]);

  const hallOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of items) {
      if (mode === 'GLOBAL_ROOT' && venueFilter !== 'ALL' && item.tenant_slug !== venueFilter) continue;
      if (!map.has(item.hall_id)) {
        map.set(item.hall_id, isRtl ? item.hall_name_ar : item.hall_name);
      }
    }
    return Array.from(map.entries()).map(([id, label]) => ({ id, label }));
  }, [items, isRtl, mode, venueFilter]);

  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      if (mode === 'GLOBAL_ROOT' && venueFilter !== 'ALL' && item.tenant_slug !== venueFilter) return false;
      if (hallFilter !== 'ALL') {
        const ids = item.hall_ids && item.hall_ids.length > 0 ? item.hall_ids : [item.hall_id];
        if (!ids.includes(hallFilter)) return false;
      }
      return true;
    });
  }, [hallFilter, items, mode, venueFilter]);

  const groupedMonths = useMemo(() => {
    const groups: { key: string; label: string; rows: PublicAgendaItem[] }[] = [];
    const byKey = new Map<string, PublicAgendaItem[]>();
    for (const item of filteredItems) {
      const mKey = item.start_time.slice(0, 7);
      const list = byKey.get(mKey) || [];
      list.push(item);
      byKey.set(mKey, list);
    }
    for (const [mKey, rows] of byKey.entries()) {
      const [yStr, moStr] = mKey.split('-');
      const d = new Date(Number(yStr), Math.max(0, Number(moStr) - 1), 1);
      const label = Number.isNaN(d.getTime())
        ? mKey
        : d.toLocaleDateString(isRtl ? 'ar-YE-u-nu-latn' : 'en-US', { month: 'long', year: 'numeric' });
      groups.push({ key: mKey, label, rows });
    }
    return groups;
  }, [filteredItems, isRtl]);

  const pill = (active: boolean) =>
    `rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors motion-reduce:transition-none ${
      active
        ? 'border-[var(--brand-primary,#D4AF37)] bg-[var(--brand-primary,#D4AF37)] text-slate-950'
        : 'border-slate-300 bg-white text-slate-700 hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
    }`;

  return (
    <SpotlightCard className="space-y-5 text-start" dir={isRtl ? 'rtl' : 'ltr'}>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200/80 pb-4 dark:border-slate-800">
        <div className="space-y-1">
          <SpotlightHeading as="h3" className="flex items-center gap-2 text-lg">
            <CalendarDays className="h-5 w-5 text-[var(--brand-primary,#D4AF37)]" />
            <span>
              {mode === 'TENANT_STOREFRONT'
                ? tr('الأجندة العامة للفعاليات المعتمدة', 'Approved Venue Public Agenda')
                : tr('الأجندة العامة للفعاليات عبر المنشآت', 'Platform-Wide Public Events Agenda')}
            </span>
          </SpotlightHeading>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {tr(
              'تعرض الفعاليات المؤكدة التي اختار أصحابها نشرها ووافقت عليها إدارة المنشأة، مع حماية كاملة للخصوصية.',
              'Displays confirmed events opted in by clients and approved by venue management, with full privacy protection.'
            )}
          </p>
        </div>

        <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--brand-primary,#D4AF37)]/40 bg-[var(--brand-primary,#D4AF37)]/10 px-3 py-1 text-[11px] font-bold text-amber-700 dark:text-amber-300">
          <ShieldCheck className="h-3.5 w-3.5" />
          <span>{tr('بموافقة العميل وإدارة المنشأة', 'Client Opt-In · Admin Governed')}</span>
        </span>
      </div>

      {loading ? (
        <div className="flex min-h-[180px] items-center justify-center gap-2 text-xs text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none text-[var(--brand-primary,#D4AF37)]" />
          <span>{tr('جارٍ تحميل الأجندة العامة...', 'Loading Public Agenda...')}</span>
        </div>
      ) : error ? (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-600 dark:text-rose-300">
          {error}
        </div>
      ) : payload && !payload.public_agenda_enabled ? (
        <div className="flex min-h-[160px] flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-slate-300 p-6 text-center dark:border-slate-700">
          <Globe className="h-6 w-6 text-slate-400" />
          <div className="space-y-1">
            <p className="text-sm font-bold text-slate-800 dark:text-slate-200">
              {tr('الأجندة العامة متوقفة حالياً لهذه المنشأة', 'Public Agenda is currently disabled for this venue')}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {tr(
                'يمكنك دائماً التحقق من التواريخ المتاحة وإتمام الحجز مباشرة من تقويم التوفر.',
                'You can always check live availability and reserve your date directly in the Availability Calendar.'
              )}
            </p>
          </div>
          {onBookSlotClick && (
            <button
              type="button"
              onClick={onBookSlotClick}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-4 text-xs font-bold text-slate-950"
            >
              <span>{tr('الانتقال إلى تقويم التوفر والحجز', 'Go to Availability Calendar')}</span>
            </button>
          )}
        </div>
      ) : items.length === 0 ? (
        <div className="flex min-h-[160px] flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-slate-300 p-6 text-center dark:border-slate-700">
          <Sparkles className="h-6 w-6 text-[var(--brand-primary,#D4AF37)]" />
          <div className="space-y-1">
            <p className="text-sm font-bold text-slate-800 dark:text-slate-200">
              {tr('لا توجد فعاليات منشورة في الأجندة العامة حالياً', 'No public events scheduled on the Agenda right now')}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {tr(
                'تظهر هنا فقط المناسبات المؤكدة والمصرّح بنشرها من العملاء وإدارة القاعة.',
                'Only confirmed events with explicit client opt-in and venue admin approval appear here.'
              )}
            </p>
          </div>
          {onBookSlotClick && (
            <button
              type="button"
              onClick={onBookSlotClick}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-4 text-xs font-bold text-slate-950"
            >
              <span>{tr('فحص التواريخ المتاحة للحجز', 'Browse Available Dates')}</span>
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {/* Optional Venue / Hall Filter Pills */}
          {(venueOptions.length > 1 || hallOptions.length > 1) && (
            <div className="space-y-2">
              {mode === 'GLOBAL_ROOT' && venueOptions.length > 1 && (
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setVenueFilter('ALL');
                      setHallFilter('ALL');
                    }}
                    className={pill(venueFilter === 'ALL')}
                  >
                    {tr('كل المنشآت', 'All Venues')}
                  </button>
                  {venueOptions.map((v) => (
                    <button
                      key={v.slug}
                      type="button"
                      onClick={() => {
                        setVenueFilter(v.slug);
                        setHallFilter('ALL');
                      }}
                      className={pill(venueFilter === v.slug)}
                    >
                      {v.label}
                    </button>
                  ))}
                </div>
              )}

              {hallOptions.length > 1 && (
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" onClick={() => setHallFilter('ALL')} className={pill(hallFilter === 'ALL')}>
                    {tr('كل القاعات', 'All Halls')}
                  </button>
                  {hallOptions.map((h) => (
                    <button key={h.id} type="button" onClick={() => setHallFilter(h.id)} className={pill(hallFilter === h.id)}>
                      {h.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {filteredItems.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 p-5 text-center text-xs text-slate-500 dark:border-slate-700">
              {tr('لا توجد فعاليات منشورة للفلتر المحدد.', 'No public events match the selected filter.')}
            </div>
          ) : (
            <div className="space-y-6">
              {groupedMonths.map((grp) => (
                <div key={grp.key} className="space-y-3">
                  <div className="flex items-center justify-between border-b border-slate-200/70 pb-1.5 dark:border-slate-800">
                    <h4 className="text-sm font-bold text-slate-900 dark:text-white">{grp.label}</h4>
                    <span dir="ltr" className="font-mono text-[11px] font-semibold text-slate-500">
                      {grp.rows.length} {tr('فعالية', grp.rows.length === 1 ? 'event' : 'events')}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {grp.rows.map((item) => {
                      const catLabel = isRtl ? item.category_label_ar : item.category_label_en;
                      const hallLabel = isRtl ? item.hall_name_ar : item.hall_name;
                      const venueLabel = localizedVenueName(item.venue_name, locale) || item.venue_name;
                      const cityLabel = localizedVenueCity(item, locale);
                      const primaryLabel =
                        item.display_mode === 'EVENT_AND_HALL' && item.public_title
                          ? item.public_title
                          : catLabel;
                      const datePart = item.start_time.slice(0, 10);
                      const startHm = item.start_time.slice(11, 16);
                      const endHm = item.end_time.slice(11, 16);

                      return (
                        <div
                          key={item.id}
                          className="flex flex-col justify-between gap-2.5 rounded-xl border border-slate-200/90 bg-slate-50/70 p-3.5 transition-colors motion-reduce:transition-none hover:border-[var(--brand-primary,#D4AF37)]/55 dark:border-slate-800 dark:bg-slate-900/50"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="rounded-full bg-[var(--brand-primary,#D4AF37)]/15 px-2.5 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-300">
                                  {catLabel}
                                </span>
                                {mode === 'GLOBAL_ROOT' && (
                                  <Link
                                    href={tenantPath(locale, item.tenant_slug, '/venue')}
                                    className="text-[11px] font-bold text-[var(--brand-primary,#D4AF37)] hover:underline"
                                  >
                                    {venueLabel}
                                  </Link>
                                )}
                              </div>
                              <div className="text-sm font-bold text-slate-900 dark:text-white">
                                {primaryLabel}
                              </div>
                            </div>

                            <div
                              dir="ltr"
                              className="shrink-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-end font-mono text-[11px] font-bold text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                            >
                              <div>{datePart}</div>
                              <div className="flex items-center justify-end gap-1 text-[10px] font-medium text-slate-500">
                                <Clock className="h-3 w-3 text-[var(--brand-primary,#D4AF37)]" />
                                <span>
                                  {startHm} – {endHm}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400">
                            <span className="inline-flex items-center gap-1.5 font-medium">
                              <MapPin className="h-3.5 w-3.5 shrink-0 text-[var(--brand-primary,#D4AF37)]" />
                              <span>
                                {hallLabel}
                                {cityLabel ? ` · ${cityLabel}` : ''}
                              </span>
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                downloadCalendarIcs(`event-${datePart}`, {
                                  uid: `agenda-${item.id}`,
                                  summary: `${primaryLabel} — ${hallLabel}`,
                                  startTimeIso: item.start_time,
                                  endTimeIso: item.end_time,
                                  location: [venueLabel, hallLabel, cityLabel].filter(Boolean).join(' · '),
                                  description: `${catLabel} · ${venueLabel}`,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-[var(--brand-primary,#D4AF37)]/40 bg-[var(--brand-primary,#D4AF37)]/10 px-2.5 py-1 text-[10px] font-bold text-[#9A7B16] transition hover:bg-[var(--brand-primary,#D4AF37)]/20 dark:text-[#D4AF37]"
                            >
                              <CalendarPlus className="h-3 w-3" />
                              <span>{tr('إضافة للتقويم (.ics)', 'Add to Calendar (.ics)')}</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </SpotlightCard>
  );
}

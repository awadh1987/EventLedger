'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Building2,
  CalendarClock,
  Copy,
  Edit3,
  Loader2,
  MapPin,
  Package,
  Plus,
  RefreshCw,
  Tag,
  Trash2,
  UtensilsCrossed,
  Wallet,
} from 'lucide-react';
import { apiFetch, getExplicitTenantSlugFromLocation, tenantPath } from '@/lib/api';
import { EMPTY_GPS_LOCATION, GpsLocationEditor, type GpsLocationValue } from '@/components/erp/GpsLocationEditor';
import { PlatformWorkspaceSelectorCard } from '@/components/workspace/PlatformWorkspaceSelectorCard';
import { useActionLock } from '@/hooks/useActionLock';
import { useAutoDismiss } from '@/hooks/useAutoDismiss';
import { BackButton } from '@/components/ui/BackButton';
import { ConfirmActionModal } from '@/components/ui/ConfirmActionModal';
import { LookupSelect } from '@/components/ui/LookupSelect';
import { ResponsiveDataList } from '@/components/ui/ResponsiveDataList';
import { SpotlightCard, SpotlightHeading } from '@/components/ui/spotlight-elements';
import type { HallInfo, RecordLifecycle } from '@/lib/types';

type CatalogSection = 'HALLS' | 'CATERING' | 'INVENTORY' | 'PRICING_RULES' | 'OFFERS';

export interface StorefrontOfferRow {
  id: string;
  title_ar: string;
  title_en: string;
  description_ar?: string | null;
  description_en?: string | null;
  discount_percent?: number | null;
  package_price?: number | null;
  valid_until?: string | null;
  badge_text?: string | null;
}

export interface CatalogInventoryRow {
  id: string;
  name: string;
  name_ar?: string | null;
  category: string;
  total_stock: number;
  unit_addon_price: number;
  lifecycle: RecordLifecycle;
  allocated_count?: number;
}

export interface CatalogCateringRow {
  id: string;
  name_ar: string;
  name_en: string;
  price_per_guest: number;
  cost_per_guest: number;
  lifecycle: RecordLifecycle;
}

export interface CatalogPricingRuleRow {
  id: string;
  hall_id: string | null;
  name: string;
  days_of_week: number[] | null;
  start_date: string | null;
  end_date: string | null;
  multiplier: number;
  is_active: boolean;
}

interface Props {
  locale: 'ar' | 'en';
  tenantSlug: string;
  onCatalogChanged?: () => Promise<void> | void;
}

const DAY_LABELS = [
  { day: 0, ar: 'الأحد', en: 'Sun' },
  { day: 1, ar: 'الاثنين', en: 'Mon' },
  { day: 2, ar: 'الثلاثاء', en: 'Tue' },
  { day: 3, ar: 'الأربعاء', en: 'Wed' },
  { day: 4, ar: 'الخميس', en: 'Thu' },
  { day: 5, ar: 'الجمعة', en: 'Fri' },
  { day: 6, ar: 'السبت', en: 'Sat' },
];

export function CatalogControlPlane({ locale, tenantSlug, onCatalogChanged }: Props) {
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);

  const [section, setSection] = useState<CatalogSection>('HALLS');
  const [tenantCurrency, setTenantCurrency] = useState<string>('YER');
  const [maxHalls, setMaxHalls] = useState<number>(1);
  const [showHallGps, setShowHallGps] = useState(false);
  const [hallGps, setHallGps] = useState<GpsLocationValue>(EMPTY_GPS_LOCATION);
  const [halls, setHalls] = useState<HallInfo[]>([]);
  const [catering, setCatering] = useState<CatalogCateringRow[]>([]);
  const [inventory, setInventory] = useState<CatalogInventoryRow[]>([]);
  const [rules, setRules] = useState<CatalogPricingRuleRow[]>([]);
  const [offers, setOffers] = useState<StorefrontOfferRow[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { busy, isBusy, runLocked } = useActionLock();

  useAutoDismiss(notice, () => setNotice(null), 4000);
  const [confirmDelete, setConfirmDelete] = useState<
    | { kind: 'HALL'; item: HallInfo }
    | { kind: 'CATERING'; id: string; label: string }
    | { kind: 'INVENTORY'; item: CatalogInventoryRow }
    | { kind: 'RULE'; id: string; label: string }
    | { kind: 'OFFER'; id: string; label: string }
    | null
  >(null);

  // Hall form
  const [editingHallId, setEditingHallId] = useState<string | null>(null);
  const [hallForm, setHallForm] = useState({
    name: '',
    name_ar: '',
    capacity_banquet: '300',
    capacity_theater: '500',
    base_price: '250000',
    morning_price: '',
    evening_price: '',
    full_day_price: '',
    combined_hall_rate_percent: '85',
    cleaning_buffer_minutes: '120',
    combinable_with_hall_id: '',
    lifecycle: 'ACTIVE' as RecordLifecycle,
  });

  // Catering form
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [catForm, setCatForm] = useState({
    name_ar: '',
    name_en: '',
    price_per_guest: '5000',
    cost_per_guest: '2500',
    lifecycle: 'ACTIVE' as RecordLifecycle,
  });

  // Inventory form
  const [editingInvId, setEditingInvId] = useState<string | null>(null);
  const [invForm, setInvForm] = useState({
    name: '',
    name_ar: '',
    category: 'AUDIO_VISUAL',
    total_stock: '10',
    unit_addon_price: '25000',
    lifecycle: 'ACTIVE' as RecordLifecycle,
  });

  // Pricing rule form
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [ruleForm, setRuleForm] = useState({
    name: '',
    hall_id: '',
    days_of_week: [4, 5] as number[],
    start_date: '',
    end_date: '',
    multiplier: '1.25',
    is_active: true,
  });

  // Promotional offer / package form
  const [editingOfferId, setEditingOfferId] = useState<string | null>(null);
  const [offerForm, setOfferForm] = useState({
    title_ar: '',
    title_en: '',
    discount_percent: '',
    package_price: '',
    valid_until: '',
    badge_text: '',
    description_ar: '',
    description_en: '',
  });

  const resolvedSlug = tenantSlug || getExplicitTenantSlugFromLocation() || '';

  const loadAll = useCallback(async () => {
    if (!resolvedSlug) {
      setError(null);
      return;
    }
    try {
      const [h, c, i, r, ov, sf] = await Promise.all([
        apiFetch<HallInfo[]>('/api/v1/venue/halls?include_inactive=true', {}, resolvedSlug),
        apiFetch<CatalogCateringRow[]>('/api/v1/venue/catering?include_inactive=true', {}, resolvedSlug),
        apiFetch<CatalogInventoryRow[]>('/api/v1/venue/inventory?include_inactive=true', {}, resolvedSlug),
        apiFetch<CatalogPricingRuleRow[]>('/api/v1/venue/pricing-rules', {}, resolvedSlug),
        apiFetch<{ currency?: string; max_halls?: number }>('/api/v1/tenant/overview', {}, resolvedSlug).catch(() => ({
          currency: 'YER',
          max_halls: 1,
        })),
        apiFetch<{ offers?: StorefrontOfferRow[] }>('/api/v1/erp/settings/storefront', {}, resolvedSlug).catch(() => ({
          offers: [],
        })),
      ]);
      setHalls(h);
      setCatering(c);
      setInventory(i);
      setRules(r);
      if (ov?.currency) setTenantCurrency(ov.currency);
      if (typeof ov?.max_halls === 'number' && ov.max_halls >= 1) setMaxHalls(ov.max_halls);
      setOffers(sf?.offers || []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('تعذر تحميل الكتالوج', 'Failed to load catalog'));
    }
  }, [resolvedSlug]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const notifySync = async (msg: string) => {
    setNotice(msg);
    await loadAll();
    if (onCatalogChanged) await onCatalogChanged();
  };

  const seedStarterCatalog = () =>
    runLocked('seed-catalog', async () => {
      setError(null);
      try {
        const res = await apiFetch<{ added?: Record<string, number> }>('/api/v1/venue/catalog/seed-defaults', {
          method: 'POST',
        });
        await notifySync(
          tr(
            `تم تهيئة الكتالوج الافتراضي (+${res.added?.catering ?? 0} ضيافة، +${res.added?.inventory ?? 0} إضافات).`,
            `Starter catalog ensured (+${res.added?.catering ?? 0} catering, +${res.added?.inventory ?? 0} inventory).`
          )
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('فشل تهيئة الكتالوج', 'Seed failed'));
      }
    });

  // Hall handlers
  const saveHall = (e: React.FormEvent) => {
    e.preventDefault();
    return runLocked('save-hall', async () => {
      setError(null);
      try {
        const optNum = (v: string) => (v.trim() === '' ? null : Number(v));
        const latVal = optNum(hallGps.latitude);
        const lngVal = optNum(hallGps.longitude);
        const zoomVal = optNum(hallGps.map_zoom);
        const body = {
          name: hallForm.name.trim(),
          name_ar: hallForm.name_ar.trim(),
          capacity_banquet: Number(hallForm.capacity_banquet) || 100,
          capacity_theater: Number(hallForm.capacity_theater) || 150,
          base_price: Number(hallForm.base_price) || 0,
          morning_price: optNum(hallForm.morning_price),
          evening_price: optNum(hallForm.evening_price),
          full_day_price: optNum(hallForm.full_day_price),
          combined_hall_rate_percent:
            hallForm.combined_hall_rate_percent.trim() === '' ? 85 : Number(hallForm.combined_hall_rate_percent),
          cleaning_buffer_minutes: Number(hallForm.cleaning_buffer_minutes) || 120,
          combinable_with_hall_id: hallForm.combinable_with_hall_id || null,
          latitude: latVal != null && Number.isFinite(latVal) ? latVal : null,
          longitude: lngVal != null && Number.isFinite(lngVal) ? lngVal : null,
          map_zoom: zoomVal != null && Number.isFinite(zoomVal) ? zoomVal : null,
          google_maps_url: hallGps.google_maps_url.trim() || null,
          plus_code: hallGps.plus_code.trim() || null,
          city_ar: hallGps.city_ar.trim() || null,
          city_en: hallGps.city_en.trim() || null,
          address_ar: hallGps.address_ar.trim() || null,
          address_en: hallGps.address_en.trim() || null,
          lifecycle: hallForm.lifecycle,
        };
        if (editingHallId) {
          await apiFetch(`/api/v1/venue/halls/${editingHallId}`, { method: 'PATCH', body });
          setEditingHallId(null);
          await notifySync(tr('تم تحديث بيانات وتسعير القاعة بنجاح.', 'Hall pricing & details updated.'));
        } else {
          await apiFetch('/api/v1/venue/halls', { method: 'POST', body });
          await notifySync(tr('تمت إضافة القاعة بنجاح.', 'Hall created.'));
        }
        setHallGps(EMPTY_GPS_LOCATION);
        setShowHallGps(false);
        setHallForm({
          name: '',
          name_ar: '',
          capacity_banquet: '300',
          capacity_theater: '500',
          base_price: '250000',
          morning_price: '',
          evening_price: '',
          full_day_price: '',
          combined_hall_rate_percent: '85',
          cleaning_buffer_minutes: '120',
          combinable_with_hall_id: '',
          lifecycle: 'ACTIVE',
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('فشل حفظ القاعة', 'Failed to save hall'));
      }
    });
  };

  const deleteHall = (h: HallInfo) =>
    runLocked(`del-hall:${h.id}`, async () => {
      setError(null);
      try {
        const res = await apiFetch<{ status: string; events_count: number }>(`/api/v1/venue/halls/${h.id}`, {
          method: 'DELETE',
        });
        await notifySync(
          res.status === 'ARCHIVED_IN_USE'
            ? tr(`القاعة مرتبطة بـ ${res.events_count} فعالية — تم أرشفتها بأمان.`, `Linked to ${res.events_count} event(s) — archived safely.`)
            : tr('تم حذف القاعة غير المستخدمة.', 'Unused hall deleted.')
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر حذف القاعة', 'Hall delete failed'));
      }
    });

  // Catering handlers
  const saveCatering = (e: React.FormEvent) => {
    e.preventDefault();
    return runLocked('save-catering', async () => {
      setError(null);
      try {
        const body = {
          name_ar: catForm.name_ar.trim(),
          name_en: catForm.name_en.trim(),
          price_per_guest: Number(catForm.price_per_guest) || 0,
          cost_per_guest: Number(catForm.cost_per_guest) || 0,
          lifecycle: catForm.lifecycle,
        };
        if (editingCatId) {
          await apiFetch(`/api/v1/venue/catering/${editingCatId}`, { method: 'PATCH', body });
          setEditingCatId(null);
          await notifySync(tr('تم تحديث باقة الضيافة.', 'Catering package updated.'));
        } else {
          await apiFetch('/api/v1/venue/catering', { method: 'POST', body });
          await notifySync(tr('تمت إضافة باقة الضيافة.', 'Catering package created.'));
        }
        setCatForm({ name_ar: '', name_en: '', price_per_guest: '5000', cost_per_guest: '2500', lifecycle: 'ACTIVE' });
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('فشل حفظ الضيافة', 'Failed to save catering'));
      }
    });
  };

  const deleteCatering = (id: string) =>
    runLocked(`del-catering:${id}`, async () => {
      setError(null);
      try {
        await apiFetch(`/api/v1/venue/catering/${id}`, { method: 'DELETE' });
        await notifySync(tr('تمت إزالة/أرشفة باقة الضيافة.', 'Catering item removed/archived.'));
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('فشل الحذف', 'Delete failed'));
      }
    });

  // Inventory handlers
  const saveInventory = (e: React.FormEvent) => {
    e.preventDefault();
    return runLocked('save-inventory', async () => {
      setError(null);
      try {
        const parsedStock = Number.parseInt(invForm.total_stock, 10);
        const body = {
          name: invForm.name.trim(),
          name_ar: invForm.name_ar.trim() || null,
          category: invForm.category.trim().toUpperCase(),
          total_stock: Number.isFinite(parsedStock) && parsedStock >= 0 ? parsedStock : 0,
          unit_addon_price: Math.max(0, Number(invForm.unit_addon_price) || 0),
          lifecycle: invForm.lifecycle,
        };
        if (editingInvId) {
          await apiFetch(`/api/v1/venue/inventory/${editingInvId}`, { method: 'PATCH', body });
          setEditingInvId(null);
          await notifySync(tr('تم تحديث صنف الإضافة وتسعيرته.', 'Add-on item & pricing updated.'));
        } else {
          await apiFetch('/api/v1/venue/inventory', { method: 'POST', body });
          await notifySync(tr('تمت إضافة صنف جديد للمخزون.', 'Add-on item created.'));
        }
        setInvForm({ name: '', name_ar: '', category: 'AUDIO_VISUAL', total_stock: '10', unit_addon_price: '25000', lifecycle: 'ACTIVE' });
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('فشل حفظ الصنف', 'Failed to save item'));
      }
    });
  };

  const deleteInventory = (row: CatalogInventoryRow) =>
    runLocked(`del-inv:${row.id}`, async () => {
      setError(null);
      try {
        const res = await apiFetch<{ status: string; allocated_count: number }>(`/api/v1/venue/inventory/${row.id}`, {
          method: 'DELETE',
        });
        await notifySync(
          res.status === 'ARCHIVED_IN_USE'
            ? tr(`الصنف مخصص في ${res.allocated_count} فعالية — تم أرشفته بأمان.`, `Allocated to ${res.allocated_count} event(s) — archived safely.`)
            : tr('تم حذف الصنف غير المستخدم.', 'Unused item deleted.')
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('فشل حذف الصنف', 'Delete failed'));
      }
    });

  // Pricing rule handlers
  const saveRule = (e: React.FormEvent) => {
    e.preventDefault();
    return runLocked('save-rule', async () => {
      setError(null);
      try {
        const body = {
          name: ruleForm.name.trim(),
          hall_id: ruleForm.hall_id || null,
          days_of_week: ruleForm.days_of_week,
          start_date: ruleForm.start_date || null,
          end_date: ruleForm.end_date || null,
          multiplier: Number(ruleForm.multiplier) || 1.0,
          is_active: ruleForm.is_active,
        };
        if (editingRuleId) {
          await apiFetch(`/api/v1/venue/pricing-rules/${editingRuleId}`, { method: 'PATCH', body });
          setEditingRuleId(null);
          await notifySync(tr('تم تحديث قاعدة التسعير.', 'Pricing rule updated.'));
        } else {
          await apiFetch('/api/v1/venue/pricing-rules', { method: 'POST', body });
          await notifySync(tr('تمت إضافة قاعدة التسعير.', 'Pricing rule created.'));
        }
        setRuleForm({ name: '', hall_id: '', days_of_week: [4, 5], start_date: '', end_date: '', multiplier: '1.25', is_active: true });
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('فشل حفظ قاعدة التسعير', 'Failed to save rule'));
      }
    });
  };

  const toggleRuleActive = (r: CatalogPricingRuleRow) =>
    runLocked(`toggle-rule:${r.id}`, async () => {
      setError(null);
      try {
        await apiFetch(`/api/v1/venue/pricing-rules/${r.id}`, {
          method: 'PATCH',
          body: { is_active: !r.is_active },
        });
        await notifySync(tr('تم تحديث تفعيل قاعدة التسعير.', 'Rule activation updated.'));
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('فشل تحديث قاعدة التسعير', 'Failed to toggle pricing rule'));
      }
    });

  const deleteRule = (id: string) =>
    runLocked(`del-rule:${id}`, async () => {
      setError(null);
      try {
        await apiFetch(`/api/v1/venue/pricing-rules/${id}`, { method: 'DELETE' });
        await notifySync(tr('تم حذف قاعدة التسعير.', 'Pricing rule deleted.'));
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('فشل الحذف', 'Delete failed'));
      }
    });

  const saveOffer = (e: React.FormEvent) => {
    e.preventDefault();
    return runLocked('save-offer', async () => {
      setError(null);
      try {
        const draft: StorefrontOfferRow = {
          id: editingOfferId || `${Date.now()}`,
          title_ar: offerForm.title_ar.trim(),
          title_en: offerForm.title_en.trim(),
          discount_percent: offerForm.discount_percent ? Number(offerForm.discount_percent) : null,
          package_price: offerForm.package_price ? Number(offerForm.package_price) : null,
          valid_until: offerForm.valid_until || null,
          badge_text: offerForm.badge_text.trim() || null,
          description_ar: offerForm.description_ar.trim() || null,
          description_en: offerForm.description_en.trim() || null,
        };
        const nextOffers = editingOfferId
          ? offers.map((o) => (o.id === editingOfferId ? draft : o))
          : [...offers, draft];
        await apiFetch('/api/v1/erp/settings/storefront', { method: 'PUT', body: { offers: nextOffers } });
        setEditingOfferId(null);
        setOfferForm({
          title_ar: '',
          title_en: '',
          discount_percent: '',
          package_price: '',
          valid_until: '',
          badge_text: '',
          description_ar: '',
          description_en: '',
        });
        await notifySync(tr('تم حفظ العرض / الباقة الترويجية.', 'Promotional offer saved.'));
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('فشل حفظ العرض', 'Failed to save offer'));
      }
    });
  };

  const deleteOffer = (id: string) =>
    runLocked(`del-offer:${id}`, async () => {
      setError(null);
      try {
        const nextOffers = offers.filter((o) => o.id !== id);
        await apiFetch('/api/v1/erp/settings/storefront', { method: 'PUT', body: { offers: nextOffers } });
        await notifySync(tr('تم حذف العرض.', 'Offer removed.'));
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('فشل حذف العرض', 'Failed to delete offer'));
      }
    });

  const executeConfirmDelete = async () => {
    if (!confirmDelete) return;
    if (confirmDelete.kind === 'HALL') await deleteHall(confirmDelete.item);
    else if (confirmDelete.kind === 'CATERING') await deleteCatering(confirmDelete.id);
    else if (confirmDelete.kind === 'INVENTORY') await deleteInventory(confirmDelete.item);
    else if (confirmDelete.kind === 'RULE') await deleteRule(confirmDelete.id);
    else if (confirmDelete.kind === 'OFFER') await deleteOffer(confirmDelete.id);
    setConfirmDelete(null);
  };

  const invCategoryBars = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of inventory) {
      map.set(item.category, (map.get(item.category) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [inventory]);

  const maxBar = Math.max(1, ...invCategoryBars.map(([, c]) => c));

  if (!resolvedSlug) {
    return <PlatformWorkspaceSelectorCard locale={locale} mode="ERP_GUARD" />;
  }

  return (
    <SpotlightCard className="space-y-5 text-start">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <SpotlightHeading as="h2" className="text-lg">
            {tr('لوحة تحكم القاعات والضيافة والإضافات والتسعير', 'Halls, Catering, Add-Ons & Dynamic Pricing Control Plane')}
          </SpotlightHeading>
          <p className="text-xs text-slate-500">
            {tr(
              'القاعات والباقات ذات الحالة ACTIVE تظهر فوراً للعملاء في صفحة الحجز. الأرشفة تحمي الحجوزات المرتبطة.',
              'ACTIVE items appear immediately in the public booking storefront. Archiving protects linked events.'
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-lg border border-slate-300 bg-slate-100 px-2.5 py-1.5 font-mono text-[11px] font-bold dark:border-slate-700 dark:bg-slate-900">
            {tr('عملة المنشأة:', 'Currency:')} {tenantCurrency}
          </span>
          <button
            type="button"
            onClick={seedStarterCatalog}
            disabled={busy}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 text-xs font-bold text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isBusy('seed-catalog') ? 'animate-spin' : ''}`} />
            <span>{tr('تهيئة الباقات الافتراضية', 'Seed Starter Catalog')}</span>
          </button>
          <Link
            href={tenantPath(locale, tenantSlug, '/erp/settings/payments')}
            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-300 px-3 text-xs font-bold hover:border-amber-500 dark:border-slate-700"
          >
            <Wallet className="h-3.5 w-3.5" />
            <span>{tr('حسابات وطرق الدفع', 'Payment Methods')}</span>
          </Link>
          <Link
            href={tenantPath(locale, tenantSlug, '/erp/settings/lookups')}
            className="inline-flex min-h-[36px] items-center rounded-lg border border-slate-300 px-3 text-xs font-bold hover:border-amber-500 dark:border-slate-700"
          >
            {tr('إدارة القوائم المرجعية', 'System Lookups')}
          </Link>
        </div>
      </div>

      {notice && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Sub-tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3 dark:border-slate-800">
        {[
          { id: 'HALLS' as CatalogSection, icon: Building2, ar: `القاعات (${halls.length})`, en: `Halls (${halls.length})` },
          { id: 'CATERING' as CatalogSection, icon: UtensilsCrossed, ar: `الضيافة (${catering.length})`, en: `Catering (${catering.length})` },
          { id: 'INVENTORY' as CatalogSection, icon: Package, ar: `المعدات والإضافات (${inventory.length})`, en: `Add-Ons (${inventory.length})` },
          { id: 'PRICING_RULES' as CatalogSection, icon: CalendarClock, ar: `قواعد التسعير (${rules.length})`, en: `Pricing Rules (${rules.length})` },
          { id: 'OFFERS' as CatalogSection, icon: Tag, ar: `العروض والباقات (${offers.length})`, en: `Offers (${offers.length})` },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = section === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSection(tab.id)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition ${
                active
                  ? 'bg-[var(--brand-primary,#D4AF37)] text-slate-950'
                  : 'border border-slate-300 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tr(tab.ar, tab.en)}</span>
            </button>
          );
        })}
      </div>

      {/* HALLS */}
      {section === 'HALLS' && (() => {
        const atHallLimit = halls.length >= maxHalls;
        const showMultiHallMerge = maxHalls > 1 || halls.length > 1;
        const primaryHall = halls[0];
        const hydrateHallGps = (h: HallInfo) => {
          const loc = h.location;
          setHallGps({
            latitude: loc?.latitude != null ? String(loc.latitude) : '',
            longitude: loc?.longitude != null ? String(loc.longitude) : '',
            map_zoom: loc?.map_zoom != null ? String(loc.map_zoom) : '15',
            google_maps_url: loc?.google_maps_url || '',
            plus_code: loc?.plus_code || '',
            city_ar: loc?.city_ar || '',
            city_en: loc?.city_en || '',
            address_ar: loc?.address_ar || '',
            address_en: loc?.address_en || '',
          });
          setShowHallGps(Boolean(loc?.has_coordinates || loc?.google_maps_url || loc?.address_ar || loc?.address_en));
        };
        return (
        <div className="space-y-4">
          {atHallLimit && !editingHallId ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
              <div className="space-y-1 text-xs">
                <div className="font-bold text-slate-900 dark:text-white">
                  {tr(
                    `حد القاعات المسموح (${halls.length} / ${maxHalls} قاعة)`,
                    `Hall Quota Reached (${halls.length} / ${maxHalls} Halls)`
                  )}
                </div>
                <p className="text-slate-600 dark:text-slate-400">
                  {tr(
                    'يمكنك تعديل بيانات وتسعير القاعات الحالية، أو طلب ترقية الباقة لإضافة قاعات إضافية وتفعيل دمج القاعات.',
                    'You can edit your active halls and slot pricing, or request a tier upgrade to unlock additional halls & partitioning.'
                  )}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {primaryHall && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingHallId(primaryHall.id);
                      hydrateHallGps(primaryHall);
                      setHallForm({
                        name: primaryHall.name,
                        name_ar: primaryHall.name_ar,
                        capacity_banquet: String(primaryHall.capacity_banquet),
                        capacity_theater: String(primaryHall.capacity_theater),
                        base_price: String(primaryHall.base_price),
                        morning_price: primaryHall.morning_price != null ? String(primaryHall.morning_price) : '',
                        evening_price: primaryHall.evening_price != null ? String(primaryHall.evening_price) : '',
                        full_day_price: primaryHall.full_day_price != null ? String(primaryHall.full_day_price) : '',
                        combined_hall_rate_percent: String(primaryHall.combined_hall_rate_percent ?? 85),
                        cleaning_buffer_minutes: String(primaryHall.cleaning_buffer_minutes),
                        combinable_with_hall_id: primaryHall.combinable_with_hall_id || '',
                        lifecycle: primaryHall.lifecycle || 'ACTIVE',
                      });
                    }}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3.5 text-xs font-bold text-slate-950"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                    <span>{tr('تعديل بيانات وتسعير القاعة', 'Edit Hall & Slot Pricing')}</span>
                  </button>
                )}
                <Link
                  href={tenantPath(locale, tenantSlug, '/erp/settings/media')}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 text-xs font-bold text-slate-700 hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <span>{tr('إدارة صور وفيديوهات القاعة', 'Manage Hall Photos & Videos')}</span>
                </Link>
              </div>
            </div>
          ) : (
          <form onSubmit={saveHall} className="space-y-3 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
            <div className="grid gap-3 md:grid-cols-4">
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr('اسم القاعة (عربي)', 'Arabic Name')}</label>
                <input required minLength={2} maxLength={120} value={hallForm.name_ar} onChange={(e) => setHallForm({ ...hallForm, name_ar: e.target.value })} placeholder={tr('اسم القاعة بالعربية', 'Arabic Hall Name')} className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950" />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr('اسم القاعة (إنجليزي)', 'English Name')}</label>
                <input required minLength={2} maxLength={120} dir="ltr" value={hallForm.name} onChange={(e) => setHallForm({ ...hallForm, name: e.target.value })} placeholder="English Hall Name" className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950" />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr(`السعر الأساسي (${tenantCurrency})`, `Base Price (${tenantCurrency})`)}</label>
                <input type="number" min="0" step="0.01" required value={hallForm.base_price} onChange={(e) => setHallForm({ ...hallForm, base_price: e.target.value })} className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950" />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr('دقائق هامش التنظيف', 'Cleaning Buffer (min)')}</label>
                <input type="number" min="0" value={hallForm.cleaning_buffer_minutes} onChange={(e) => setHallForm({ ...hallForm, cleaning_buffer_minutes: e.target.value })} className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950" />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr(`سعر الفترة الصباحية (${tenantCurrency})`, `Morning Rate (${tenantCurrency})`)}</label>
                <input type="number" min="0" step="0.01" value={hallForm.morning_price} onChange={(e) => setHallForm({ ...hallForm, morning_price: e.target.value })} placeholder={tr('افتراضي = الأساسي', 'Optional = Base')} className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950" />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr(`سعر الفترة المسائية (${tenantCurrency})`, `Evening Rate (${tenantCurrency})`)}</label>
                <input type="number" min="0" step="0.01" value={hallForm.evening_price} onChange={(e) => setHallForm({ ...hallForm, evening_price: e.target.value })} placeholder={tr('افتراضي = الأساسي', 'Optional = Base')} className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950" />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr(`سعر اليوم الكامل (${tenantCurrency})`, `Full-Day Rate (${tenantCurrency})`)}</label>
                <input type="number" min="0" step="0.01" value={hallForm.full_day_price} onChange={(e) => setHallForm({ ...hallForm, full_day_price: e.target.value })} placeholder={tr('افتراضي = الأساسي', 'Optional = Base')} className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950" />
              </div>
              {showMultiHallMerge && (
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr('نسبة دمج القاعة (%)', 'Combined Rate (%)')}</label>
                  <input type="number" min="0" max="200" step="0.5" value={hallForm.combined_hall_rate_percent} onChange={(e) => setHallForm({ ...hallForm, combined_hall_rate_percent: e.target.value })} className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950" />
                </div>
              )}
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr('سعة الضيافة / المسرح', 'Banquet / Theater Cap')}</label>
                <div className="grid grid-cols-2 gap-1.5">
                  <input type="number" min="10" required value={hallForm.capacity_banquet} onChange={(e) => setHallForm({ ...hallForm, capacity_banquet: e.target.value })} placeholder={tr('ضيافة', 'Banquet')} className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950" />
                  <input type="number" min="10" required value={hallForm.capacity_theater} onChange={(e) => setHallForm({ ...hallForm, capacity_theater: e.target.value })} placeholder={tr('مسرح', 'Theater')} className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950" />
                </div>
              </div>
              {showMultiHallMerge && (
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr('القاعة القابلة للدمج معها', 'Combinable Partner Hall')}</label>
                  <select value={hallForm.combinable_with_hall_id} onChange={(e) => setHallForm({ ...hallForm, combinable_with_hall_id: e.target.value })} className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-950">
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
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr('حالة القاعة', 'Lifecycle')}</label>
                <select value={hallForm.lifecycle} onChange={(e) => setHallForm({ ...hallForm, lifecycle: e.target.value as RecordLifecycle })} className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-950">
                  <option value="ACTIVE">ACTIVE</option>
                  <option value="DRAFT">DRAFT</option>
                  <option value="ARCHIVED">ARCHIVED</option>
                </select>
              </div>
              <div className="flex items-end gap-2">
                <button type="submit" disabled={busy} className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 text-xs font-bold text-slate-950">
                  <Plus className="h-3.5 w-3.5" />
                  <span>{editingHallId ? tr('حفظ التعديل', 'Update Hall') : tr('إنشاء القاعة', 'Create Hall')}</span>
                </button>
                {editingHallId && (
                  <BackButton
                    locale={locale}
                    showLabel
                    labelAr="رجوع"
                    labelEn="Back"
                    onClick={() => {
                      setEditingHallId(null);
                      setHallGps(EMPTY_GPS_LOCATION);
                      setShowHallGps(false);
                      setHallForm({
                        name: '',
                        name_ar: '',
                        capacity_banquet: '300',
                        capacity_theater: '500',
                        base_price: '250000',
                        morning_price: '',
                        evening_price: '',
                        full_day_price: '',
                        combined_hall_rate_percent: '85',
                        cleaning_buffer_minutes: '120',
                        combinable_with_hall_id: '',
                        lifecycle: 'ACTIVE',
                      });
                    }}
                  />
                )}
              </div>
            </div>

            <div className="border-t border-slate-200 pt-2 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setShowHallGps((prev) => !prev)}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--brand-primary,#D4AF37)] hover:underline"
              >
                <MapPin className="h-3.5 w-3.5" />
                <span>
                  {showHallGps
                    ? tr('إخفاء تخصيص إحداثيات GPS للقاعة', 'Hide Hall GPS Pin Override')
                    : tr('تخصيص موقع GPS منفصل لهذه القاعة (اختياري)', 'Optional Per-Hall GPS Pin Override')}
                </span>
              </button>
              {showHallGps && (
                <div className="mt-3">
                  <GpsLocationEditor
                    locale={locale}
                    compact
                    value={hallGps}
                    onChange={setHallGps}
                    titleAr="إحداثيات GPS الخاصة بهذه القاعة (تجاوز موقع المنشأة الافتراضي)"
                    titleEn="Hall-Specific GPS Pin (Overrides Tenant Default Pin)"
                  />
                </div>
              )}
            </div>
          </form>
          )}

          <ResponsiveDataList
            data={halls}
            locale={locale}
            mobileCardHeader={(r) => (isRtl ? r.name_ar : r.name)}
            columns={[
              { key: 'name', headerAr: 'القاعة', headerEn: 'Hall', render: (r) => <div className="text-xs"><div className="font-bold">{r.name_ar}</div><div className="text-slate-500">{r.name}</div></div> },
              { key: 'cap', headerAr: 'السعة / التنظيف', headerEn: 'Capacity / Buffer', render: (r) => <div className="text-xs"><span className="font-mono">{r.capacity_banquet} / {r.capacity_theater}</span><div className="text-[10px] text-slate-500">{tr('تنظيف:', 'Buffer:')} {r.cleaning_buffer_minutes}m</div></div> },
              {
                key: 'price',
                headerAr: `التسعير (${tenantCurrency})`,
                headerEn: `Pricing (${tenantCurrency})`,
                render: (r) => (
                  <div dir="ltr" className="space-y-0.5 font-mono text-[11px]">
                    <div className="font-bold">{Number(r.base_price).toLocaleString()} {tenantCurrency}</div>
                    {(r.morning_price != null || r.evening_price != null || r.full_day_price != null) && (
                      <div className="text-[10px] text-slate-500">
                        {r.morning_price != null ? `AM:${Number(r.morning_price).toLocaleString()} ` : ''}
                        {r.evening_price != null ? `PM:${Number(r.evening_price).toLocaleString()} ` : ''}
                        {r.full_day_price != null ? `FD:${Number(r.full_day_price).toLocaleString()}` : ''}
                      </div>
                    )}
                  </div>
                ),
              },
              { key: 'events', headerAr: 'الفعاليات', headerEn: 'Events', render: (r) => <span className="font-mono text-xs">{r.events_count ?? 0}</span> },
              {
                key: 'life',
                headerAr: 'الحالة',
                headerEn: 'Lifecycle',
                render: (r) => (
                  <select
                    disabled={busy}
                    value={r.lifecycle || 'ACTIVE'}
                    onChange={(e) => {
                      const nextLife = e.target.value;
                      void runLocked(`life-hall:${r.id}`, async () => {
                        try {
                          await apiFetch(`/api/v1/venue/halls/${r.id}`, { method: 'PATCH', body: { lifecycle: nextLife } });
                          await notifySync(tr('تم تحديث حالة القاعة.', 'Hall lifecycle updated.'));
                        } catch (err) {
                          setError(err instanceof Error ? err.message : tr('فشل تحديث الحالة', 'Update failed'));
                        }
                      });
                    }}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-900"
                  >
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="DRAFT">DRAFT</option>
                    <option value="ARCHIVED">ARCHIVED</option>
                  </select>
                ),
              },
              {
                key: 'act',
                headerAr: 'إجراءات',
                headerEn: 'Actions',
                render: (r) => (
                  <div className="flex gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingHallId(r.id);
                        hydrateHallGps(r);
                        setHallForm({
                          name: r.name,
                          name_ar: r.name_ar,
                          capacity_banquet: String(r.capacity_banquet),
                          capacity_theater: String(r.capacity_theater),
                          base_price: String(r.base_price),
                          morning_price: r.morning_price != null ? String(r.morning_price) : '',
                          evening_price: r.evening_price != null ? String(r.evening_price) : '',
                          full_day_price: r.full_day_price != null ? String(r.full_day_price) : '',
                          combined_hall_rate_percent: String(r.combined_hall_rate_percent ?? 85),
                          cleaning_buffer_minutes: String(r.cleaning_buffer_minutes),
                          combinable_with_hall_id: r.combinable_with_hall_id || '',
                          lifecycle: r.lifecycle || 'ACTIVE',
                        });
                      }}
                      className="rounded border border-slate-300 p-1 text-sky-600 dark:border-slate-700"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" disabled={busy} onClick={() => setConfirmDelete({ kind: 'HALL', item: r })} className="rounded border border-rose-500/30 p-1 text-rose-500 disabled:opacity-50">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ),
              },
            ]}
          />
        </div>
        );
      })()}

      {/* CATERING */}
      {section === 'CATERING' && (
        <div className="space-y-4">
          <form onSubmit={saveCatering} className="grid gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-800 md:grid-cols-6">
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr('اسم الباقة (عربي)', 'Package AR')}</label>
              <input required minLength={2} maxLength={120} value={catForm.name_ar} onChange={(e) => setCatForm({ ...catForm, name_ar: e.target.value })} placeholder={tr('اسم الباقة بالعربية', 'Arabic Package Name')} className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950" />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr('اسم الباقة (إنجليزي)', 'Package EN')}</label>
              <input required minLength={2} maxLength={120} dir="ltr" value={catForm.name_en} onChange={(e) => setCatForm({ ...catForm, name_en: e.target.value })} placeholder="English Package Name" className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950" />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr(`سعر الضيف (${tenantCurrency})`, `Price/Guest (${tenantCurrency})`)}</label>
              <input type="number" min="0" step="0.01" required value={catForm.price_per_guest} onChange={(e) => setCatForm({ ...catForm, price_per_guest: e.target.value })} className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950" />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr(`التكلفة/ضيف (${tenantCurrency})`, `Cost/Guest (${tenantCurrency})`)}</label>
              <input type="number" min="0" step="0.01" value={catForm.cost_per_guest} onChange={(e) => setCatForm({ ...catForm, cost_per_guest: e.target.value })} className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950" />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr('الحالة', 'Lifecycle')}</label>
              <select value={catForm.lifecycle} onChange={(e) => setCatForm({ ...catForm, lifecycle: e.target.value as RecordLifecycle })} className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-950">
                <option value="ACTIVE">ACTIVE</option>
                <option value="DRAFT">DRAFT</option>
                <option value="ARCHIVED">ARCHIVED</option>
              </select>
            </div>
            <div className="flex items-end gap-2">
              <button type="submit" disabled={busy} className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 text-xs font-bold text-slate-950">
                <Plus className="h-3.5 w-3.5" />
                <span>{editingCatId ? tr('حفظ', 'Save') : tr('إضافة', 'Add')}</span>
              </button>
              {editingCatId && (
                <BackButton locale={locale} showLabel labelAr="رجوع" labelEn="Back" onClick={() => setEditingCatId(null)} />
              )}
            </div>
          </form>

          <ResponsiveDataList
            data={catering}
            locale={locale}
            mobileCardHeader={(r) => (isRtl ? r.name_ar : r.name_en)}
            columns={[
              { key: 'name', headerAr: 'الباقة', headerEn: 'Package', render: (r) => <div className="text-xs"><div className="font-bold">{r.name_ar}</div><div className="text-slate-500">{r.name_en}</div></div> },
              { key: 'price', headerAr: `سعر الضيف (${tenantCurrency})`, headerEn: `Price / Guest`, render: (r) => <span dir="ltr" className="font-mono text-xs font-bold">{Number(r.price_per_guest).toLocaleString()} {tenantCurrency}</span> },
              { key: 'cost', headerAr: 'التكلفة والهامش', headerEn: 'Cost & Margin', render: (r) => <div dir="ltr" className="font-mono text-xs"><span>{Number(r.cost_per_guest).toLocaleString()}</span> <span className="text-[10px] text-emerald-600">(+{(Number(r.price_per_guest) - Number(r.cost_per_guest)).toLocaleString()})</span></div> },
              {
                key: 'life',
                headerAr: 'الحالة',
                headerEn: 'Lifecycle',
                render: (r) => (
                  <select
                    disabled={busy}
                    value={r.lifecycle}
                    onChange={(e) => {
                      const nextLife = e.target.value;
                      void runLocked(`life-cat:${r.id}`, async () => {
                        try {
                          await apiFetch(`/api/v1/venue/catering/${r.id}`, { method: 'PATCH', body: { lifecycle: nextLife } });
                          await notifySync(tr('تم تحديث حالة الضيافة.', 'Catering lifecycle updated.'));
                        } catch (err) {
                          setError(err instanceof Error ? err.message : tr('فشل التحديث', 'Update failed'));
                        }
                      });
                    }}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-900"
                  >
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="DRAFT">DRAFT</option>
                    <option value="ARCHIVED">ARCHIVED</option>
                  </select>
                ),
              },
              {
                key: 'act',
                headerAr: 'إجراءات',
                headerEn: 'Actions',
                render: (r) => (
                  <div className="flex gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingCatId(r.id);
                        setCatForm({
                          name_ar: r.name_ar,
                          name_en: r.name_en,
                          price_per_guest: String(r.price_per_guest),
                          cost_per_guest: String(r.cost_per_guest),
                          lifecycle: r.lifecycle,
                        });
                      }}
                      className="rounded border border-slate-300 p-1 text-sky-600 dark:border-slate-700"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingCatId(null);
                        setCatForm({
                          name_ar: `${r.name_ar} (نسخة)`,
                          name_en: `${r.name_en} (Copy)`,
                          price_per_guest: String(r.price_per_guest),
                          cost_per_guest: String(r.cost_per_guest),
                          lifecycle: 'DRAFT',
                        });
                      }}
                      className="rounded border border-slate-300 p-1 text-amber-600 dark:border-slate-700"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" disabled={busy} onClick={() => setConfirmDelete({ kind: 'CATERING', id: r.id, label: isRtl ? r.name_ar : r.name_en })} className="rounded border border-rose-500/30 p-1 text-rose-500 disabled:opacity-50">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ),
              },
            ]}
          />
        </div>
      )}

      {/* INVENTORY */}
      {section === 'INVENTORY' && (
        <div className="space-y-4">
          {invCategoryBars.length > 0 && (
            <div className="grid gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800 sm:grid-cols-2">
              {invCategoryBars.map(([cat, count]) => (
                <div key={cat}>
                  <div className="mb-0.5 flex justify-between text-[11px]">
                    <span className="font-mono font-semibold">{cat}</span>
                    <span>{count}</span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800">
                    <div className="h-full rounded-full bg-[var(--brand-primary,#D4AF37)]" style={{ width: `${Math.round((count / maxBar) * 100)}%` }} />
                  </div>
                </div>
              ))}
            </div>
          )}

          <form onSubmit={saveInventory} className="grid gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-800 md:grid-cols-6">
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr('اسم الصنف (إنجليزي/عام)', 'Item Name')}</label>
              <input required minLength={2} maxLength={120} value={invForm.name} onChange={(e) => setInvForm({ ...invForm, name: e.target.value })} placeholder={tr('اسم الصنف / الإضافة', 'Add-on / Equipment Name')} className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950" />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr('الاسم العربي (اختياري)', 'Arabic Name')}</label>
              <input maxLength={120} value={invForm.name_ar} onChange={(e) => setInvForm({ ...invForm, name_ar: e.target.value })} placeholder={tr('الاسم بالعربية للعرض', 'Arabic display name')} className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950" />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr('الفئة', 'Category')}</label>
              <LookupSelect
                category="INVENTORY_CATEGORY"
                value={invForm.category}
                onChange={(v) => setInvForm({ ...invForm, category: v })}
                locale={locale}
                allowOther
                allowPromote
                required
                fallbackOptions={[
                  { value: 'AUDIO_VISUAL', labelAr: 'صوتيات ومرئيات', labelEn: 'Audio / Visual' },
                  { value: 'DECOR', labelAr: 'ديكور وكوشة', labelEn: 'Decor & Stage' },
                  { value: 'FURNITURE', labelAr: 'أثاث وطاولات', labelEn: 'Furniture' },
                ]}
                className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr('المخزون المتاح', 'Stock')}</label>
              <input type="number" min="0" required value={invForm.total_stock} onChange={(e) => setInvForm({ ...invForm, total_stock: e.target.value })} className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950" />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500">{tr(`سعر الوحدة (${tenantCurrency})`, `Unit Price (${tenantCurrency})`)}</label>
              <input type="number" min="0" step="0.01" required value={invForm.unit_addon_price} onChange={(e) => setInvForm({ ...invForm, unit_addon_price: e.target.value })} className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950" />
            </div>
            <div className="flex items-end gap-2">
              <select value={invForm.lifecycle} onChange={(e) => setInvForm({ ...invForm, lifecycle: e.target.value as RecordLifecycle })} className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-950">
                <option value="ACTIVE">ACTIVE</option>
                <option value="DRAFT">DRAFT</option>
                <option value="ARCHIVED">ARCHIVED</option>
              </select>
              <button type="submit" disabled={busy} className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 text-xs font-bold text-slate-950">
                <Plus className="h-3.5 w-3.5" />
                <span>{editingInvId ? tr('حفظ', 'Save') : tr('إضافة', 'Add')}</span>
              </button>
              {editingInvId && (
                <BackButton locale={locale} showLabel labelAr="رجوع" labelEn="Back" onClick={() => setEditingInvId(null)} />
              )}
            </div>
          </form>

          <ResponsiveDataList
            data={inventory}
            locale={locale}
            mobileCardHeader={(r) => (isRtl && r.name_ar ? r.name_ar : r.name)}
            columns={[
              {
                key: 'name',
                headerAr: 'الصنف',
                headerEn: 'Item',
                render: (r) => (
                  <div className="text-xs">
                    <div className="font-semibold">{isRtl && r.name_ar ? r.name_ar : r.name}</div>
                    {r.name_ar && <div className="text-[10px] text-slate-500">{isRtl ? r.name : r.name_ar}</div>}
                  </div>
                ),
              },
              { key: 'cat', headerAr: 'الفئة', headerEn: 'Category', render: (r) => <span className="font-mono text-xs">{r.category}</span> },
              { key: 'stock', headerAr: 'المخزون / المخصص', headerEn: 'Stock / Alloc', render: (r) => <span className="font-mono text-xs">{r.total_stock} / {r.allocated_count ?? 0}</span> },
              {
                key: 'price',
                headerAr: `سعر الإضافة (${tenantCurrency})`,
                headerEn: `Addon Price (${tenantCurrency})`,
                render: (r) => (
                  <div className="text-xs">
                    <div dir="ltr" className="font-mono font-bold">{Number(r.unit_addon_price).toLocaleString()} {tenantCurrency}</div>
                    <div className="text-[10px] text-slate-500">
                      {Number(r.unit_addon_price) > 0 ? tr('يظهر في الحجز العام', 'Storefront Add-On') : tr('تجهيز داخلي مشمول', 'Included / BEO')}
                    </div>
                  </div>
                ),
              },
              {
                key: 'life',
                headerAr: 'الحالة',
                headerEn: 'Lifecycle',
                render: (r) => (
                  <select
                    disabled={busy}
                    value={r.lifecycle}
                    onChange={(e) => {
                      const nextLife = e.target.value;
                      void runLocked(`life-inv:${r.id}`, async () => {
                        try {
                          await apiFetch(`/api/v1/venue/inventory/${r.id}`, { method: 'PATCH', body: { lifecycle: nextLife } });
                          await notifySync(tr('تم تحديث حالة الصنف.', 'Inventory lifecycle updated.'));
                        } catch (err) {
                          setError(err instanceof Error ? err.message : tr('فشل التحديث', 'Update failed'));
                        }
                      });
                    }}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-900"
                  >
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="DRAFT">DRAFT</option>
                    <option value="ARCHIVED">ARCHIVED</option>
                  </select>
                ),
              },
              {
                key: 'act',
                headerAr: 'إجراءات',
                headerEn: 'Actions',
                render: (r) => (
                  <div className="flex gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingInvId(r.id);
                        setInvForm({
                          name: r.name,
                          name_ar: r.name_ar || '',
                          category: r.category,
                          total_stock: String(r.total_stock),
                          unit_addon_price: String(r.unit_addon_price),
                          lifecycle: r.lifecycle,
                        });
                      }}
                      className="rounded border border-slate-300 p-1 text-sky-600 dark:border-slate-700"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingInvId(null);
                        setInvForm({
                          name: `${r.name} (Copy)`,
                          name_ar: r.name_ar ? `${r.name_ar} (نسخة)` : '',
                          category: r.category,
                          total_stock: String(r.total_stock),
                          unit_addon_price: String(r.unit_addon_price),
                          lifecycle: 'DRAFT',
                        });
                      }}
                      className="rounded border border-slate-300 p-1 text-amber-600 dark:border-slate-700"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" disabled={busy} onClick={() => setConfirmDelete({ kind: 'INVENTORY', item: r })} className="rounded border border-rose-500/30 p-1 text-rose-500 disabled:opacity-50">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ),
              },
            ]}
          />
        </div>
      )}

      {/* PRICING RULES */}
      {section === 'PRICING_RULES' && (
        <div className="space-y-4">
          <form onSubmit={saveRule} className="space-y-3 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
            <div className="grid gap-3 md:grid-cols-5">
              <input required value={ruleForm.name} onChange={(e) => setRuleForm({ ...ruleForm, name: e.target.value })} placeholder={tr('اسم القاعدة (مثلاً ذروة الخميس)', 'Rule name (e.g. Weekend Peak)')} className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950" />
              <select value={ruleForm.hall_id} onChange={(e) => setRuleForm({ ...ruleForm, hall_id: e.target.value })} className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-950">
                <option value="">{tr('جميع القاعات', 'All Halls')}</option>
                {halls.map((h) => (
                  <option key={h.id} value={h.id}>
                    {isRtl ? h.name_ar : h.name}
                  </option>
                ))}
              </select>
              <input type="number" step="0.01" min="0.1" max="5" required value={ruleForm.multiplier} onChange={(e) => setRuleForm({ ...ruleForm, multiplier: e.target.value })} placeholder={tr('المعامل (1.25)', 'Multiplier (1.25)')} className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950" />
              <input type="date" value={ruleForm.start_date} onChange={(e) => setRuleForm({ ...ruleForm, start_date: e.target.value })} className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-950" />
              <div className="flex gap-2">
                <input type="date" value={ruleForm.end_date} onChange={(e) => setRuleForm({ ...ruleForm, end_date: e.target.value })} className="min-h-[40px] flex-1 rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-950" />
                <button type="submit" disabled={busy} className="min-h-[40px] rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 text-xs font-bold text-slate-950">
                  {editingRuleId ? tr('حفظ', 'Save') : tr('إضافة', 'Add')}
                </button>
                {editingRuleId && (
                  <BackButton
                    locale={locale}
                    showLabel
                    labelAr="رجوع"
                    labelEn="Back"
                    onClick={() => {
                      setEditingRuleId(null);
                      setRuleForm({ name: '', hall_id: '', days_of_week: [4, 5], start_date: '', end_date: '', multiplier: '1.25', is_active: true });
                    }}
                  />
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="text-slate-500">{tr('أيام الأسبوع (اتركه فارغاً لكل الأيام):', 'Days (empty = all days):')}</span>
              {DAY_LABELS.map((d) => {
                const selected = ruleForm.days_of_week.includes(d.day);
                return (
                  <button
                    key={d.day}
                    type="button"
                    onClick={() =>
                      setRuleForm((prev) => ({
                        ...prev,
                        days_of_week: selected
                          ? prev.days_of_week.filter((x) => x !== d.day)
                          : [...prev.days_of_week, d.day].sort(),
                      }))
                    }
                    className={`rounded-lg px-2 py-1 font-semibold ${
                      selected
                        ? 'bg-[var(--brand-primary,#D4AF37)] text-slate-950'
                        : 'border border-slate-300 dark:border-slate-700'
                    }`}
                  >
                    {tr(d.ar, d.en)}
                  </button>
                );
              })}
            </div>
          </form>

          <ResponsiveDataList
            data={rules}
            locale={locale}
            mobileCardHeader={(r) => `${r.name} (×${r.multiplier})`}
            columns={[
              { key: 'name', headerAr: 'القاعدة', headerEn: 'Rule', render: (r) => <span className="font-semibold text-xs">{r.name}</span> },
              {
                key: 'hall',
                headerAr: 'القاعة',
                headerEn: 'Target Hall',
                render: (r) => {
                  const matched = r.hall_id ? halls.find((h) => h.id === r.hall_id) : null;
                  return <span className="text-xs">{matched ? (isRtl ? matched.name_ar : matched.name) : tr('كل القاعات', 'All Halls')}</span>;
                },
              },
              { key: 'mult', headerAr: 'المعامل', headerEn: 'Multiplier', render: (r) => <span className="font-mono text-xs">×{Number(r.multiplier).toFixed(2)}</span> },
              {
                key: 'days',
                headerAr: 'الأيام / الموسم',
                headerEn: 'Days / Dates',
                render: (r) => (
                  <div className="text-xs">
                    <div>{(r.days_of_week || []).map((d) => DAY_LABELS.find((x) => x.day === d)?.[isRtl ? 'ar' : 'en'] || d).join(', ') || tr('كل الأيام', 'All')}</div>
                    {(r.start_date || r.end_date) && (
                      <div dir="ltr" className="font-mono text-[10px] text-slate-500">
                        {r.start_date ? r.start_date.slice(0, 10) : '...'} → {r.end_date ? r.end_date.slice(0, 10) : '...'}
                      </div>
                    )}
                  </div>
                ),
              },
              {
                key: 'active',
                headerAr: 'مفعلة',
                headerEn: 'Active',
                render: (r) => (
                  <button
                    type="button"
                    onClick={() => toggleRuleActive(r)}
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                      r.is_active ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300' : 'bg-slate-200 text-slate-500 dark:bg-slate-800'
                    }`}
                  >
                    {r.is_active ? tr('مفعلة', 'Active') : tr('معطلة', 'Paused')}
                  </button>
                ),
              },
              {
                key: 'act',
                headerAr: 'إجراءات',
                headerEn: 'Actions',
                render: (r) => (
                  <div className="flex gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingRuleId(r.id);
                        setRuleForm({
                          name: r.name,
                          hall_id: r.hall_id || '',
                          days_of_week: r.days_of_week || [],
                          start_date: r.start_date ? r.start_date.slice(0, 10) : '',
                          end_date: r.end_date ? r.end_date.slice(0, 10) : '',
                          multiplier: String(r.multiplier),
                          is_active: r.is_active,
                        });
                      }}
                      className="rounded border border-slate-300 p-1 text-sky-600 dark:border-slate-700"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" disabled={busy} onClick={() => setConfirmDelete({ kind: 'RULE', id: r.id, label: r.name })} className="rounded border border-rose-500/30 p-1 text-rose-500 disabled:opacity-50">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ),
              },
            ]}
          />
        </div>
      )}

      {/* OFFERS & PACKAGES */}
      {section === 'OFFERS' && (
        <div className="space-y-4">
          <form onSubmit={saveOffer} className="space-y-3 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
            <div className="grid gap-3 md:grid-cols-5">
              <input required minLength={2} maxLength={120} value={offerForm.title_ar} onChange={(e) => setOfferForm({ ...offerForm, title_ar: e.target.value })} placeholder={tr('عنوان العرض (عربي)', 'Offer Title (AR)')} className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950" />
              <input required minLength={2} maxLength={120} dir="ltr" value={offerForm.title_en} onChange={(e) => setOfferForm({ ...offerForm, title_en: e.target.value })} placeholder="Offer Title (EN)" className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950" />
              <input type="number" min="0" max="100" step="0.5" value={offerForm.discount_percent} onChange={(e) => setOfferForm({ ...offerForm, discount_percent: e.target.value })} placeholder={tr('نسبة الخصم (%)', 'Discount %')} className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950" />
              <input type="number" min="0" step="0.01" value={offerForm.package_price} onChange={(e) => setOfferForm({ ...offerForm, package_price: e.target.value })} placeholder={tr(`سعر الباقة (${tenantCurrency})`, `Package Price (${tenantCurrency})`)} className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950" />
              <div className="flex gap-2">
                <input maxLength={60} value={offerForm.badge_text} onChange={(e) => setOfferForm({ ...offerForm, badge_text: e.target.value })} placeholder={tr('شارة (VIP/موسمي)', 'Badge')} className="min-h-[38px] flex-1 rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-950" />
                <button type="submit" disabled={busy} className="min-h-[38px] rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 text-xs font-bold text-slate-950">
                  {editingOfferId ? tr('حفظ', 'Save') : tr('إضافة', 'Add')}
                </button>
              </div>
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              <input maxLength={2000} value={offerForm.description_ar} onChange={(e) => setOfferForm({ ...offerForm, description_ar: e.target.value })} placeholder={tr('تفاصيل العرض بالعربية', 'Offer Description (AR)')} className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950" />
              <input maxLength={2000} dir="ltr" value={offerForm.description_en} onChange={(e) => setOfferForm({ ...offerForm, description_en: e.target.value })} placeholder="Offer Description (EN)" className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950" />
              <div className="flex gap-2">
                <input type="date" value={offerForm.valid_until} onChange={(e) => setOfferForm({ ...offerForm, valid_until: e.target.value })} className="min-h-[38px] flex-1 rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-950" />
                {editingOfferId && (
                  <BackButton
                    locale={locale}
                    showLabel
                    labelAr="رجوع"
                    labelEn="Back"
                    onClick={() => {
                      setEditingOfferId(null);
                      setOfferForm({ title_ar: '', title_en: '', discount_percent: '', package_price: '', valid_until: '', badge_text: '', description_ar: '', description_en: '' });
                    }}
                  />
                )}
              </div>
            </div>
          </form>

          <ResponsiveDataList
            data={offers}
            locale={locale}
            emptyMessageAr="لا توجد باقات أو عروض ترويجية منشورة."
            emptyMessageEn="No promotional offers configured yet."
            mobileCardHeader={(o) => (isRtl ? o.title_ar : o.title_en)}
            columns={[
              { key: 'title', headerAr: 'العرض', headerEn: 'Offer', render: (o) => <div className="text-xs"><div className="font-bold">{o.title_ar}</div><div className="text-slate-500">{o.title_en}</div></div> },
              { key: 'disc', headerAr: 'الخصم / السعر', headerEn: 'Discount / Price', render: (o) => <span dir="ltr" className="font-mono text-xs">{o.discount_percent ? `-${o.discount_percent}%` : ''} {o.package_price != null ? `${Number(o.package_price).toLocaleString()} ${tenantCurrency}` : ''}</span> },
              { key: 'badge', headerAr: 'الشارة والصلاحية', headerEn: 'Badge & Expiry', render: (o) => <span className="text-xs">{o.badge_text || '-'} {o.valid_until ? `(${o.valid_until})` : ''}</span> },
              {
                key: 'act',
                headerAr: 'إجراءات',
                headerEn: 'Actions',
                render: (o) => (
                  <div className="flex gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingOfferId(o.id);
                        setOfferForm({
                          title_ar: o.title_ar,
                          title_en: o.title_en,
                          discount_percent: o.discount_percent != null ? String(o.discount_percent) : '',
                          package_price: o.package_price != null ? String(o.package_price) : '',
                          valid_until: o.valid_until || '',
                          badge_text: o.badge_text || '',
                          description_ar: o.description_ar || '',
                          description_en: o.description_en || '',
                        });
                      }}
                      className="rounded border border-slate-300 p-1 text-sky-600 dark:border-slate-700"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" disabled={busy} onClick={() => setConfirmDelete({ kind: 'OFFER', id: o.id, label: isRtl ? o.title_ar : o.title_en })} className="rounded border border-rose-500/30 p-1 text-rose-500 disabled:opacity-50">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ),
              },
            ]}
          />
        </div>
      )}

      <ConfirmActionModal
        open={Boolean(confirmDelete)}
        locale={locale}
        tone="danger"
        loading={busy}
        title={tr('تأكيد الحذف أو الأرشفة الآمنة', 'Confirm Safe Delete / Archive')}
        description={
          confirmDelete?.kind === 'HALL'
            ? tr(
                `سيتم حذف القاعة "${isRtl ? confirmDelete.item.name_ar : confirmDelete.item.name}" إذا لم تكن مرتبطة بفعاليات، أو أرشفتها بأمان تلقائياً لحفظ السجل التاريخي.`,
                `Hall "${confirmDelete.item.name}" will be deleted if unused, or safely archived automatically if linked to events.`
              )
            : confirmDelete?.kind === 'INVENTORY'
              ? tr(
                  `سيتم حذف أو أرشفة الصنف "${confirmDelete.item.name}" مع التحقق من التخصيصات الحالية.`,
                  `Add-on item "${confirmDelete.item.name}" will be deleted or safely archived if allocated.`
                )
              : tr(
                  `هل أنت متأكد من حذف "${confirmDelete && 'label' in confirmDelete ? confirmDelete.label : ''}"؟`,
                  `Are you sure you want to remove "${confirmDelete && 'label' in confirmDelete ? confirmDelete.label : ''}"?`
                )
        }
        confirmLabel={tr('تأكيد الحذف / الأرشفة', 'Confirm Delete / Archive')}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={executeConfirmDelete}
      />
    </SpotlightCard>
  );
}

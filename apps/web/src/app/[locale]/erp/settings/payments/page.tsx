'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  Building2,
  Check,
  Copy,
  Edit3,
  FileDown,
  Info,
  Landmark,
  Loader2,
  Plus,
  Send,
  Trash2,
  Wallet,
} from 'lucide-react';
import { AppHeader } from '@/components/layout/AppHeader';
import { MobileBottomNav } from '@/components/layout/MobileBottomNav';
import { useAuthSession } from '@/components/providers/auth-provider';
import { BackButton } from '@/components/ui/BackButton';
import { ConfirmActionModal } from '@/components/ui/ConfirmActionModal';
import { ResponsiveDataList } from '@/components/ui/ResponsiveDataList';
import { SpotlightCard, SpotlightHeading } from '@/components/ui/spotlight-elements';
import { useActionLock } from '@/hooks/useActionLock';
import { useAutoDismiss } from '@/hooks/useAutoDismiss';
import { apiFetch, downloadAuthorizedFile, getAccessToken, tenantPath } from '@/lib/api';
import type { PaymentMethodRecord, PlatformInvoiceRecord } from '@/lib/types';

interface PaymentSettingsPayload {
  methods: PaymentMethodRecord[];
  general_instructions_ar: string;
  general_instructions_en: string;
  default_security_deposit: number;
  currency: string;
}

interface TenantPlatformBillingPayload {
  tenant_slug: string;
  subscription_tier: string;
  subscription_status: string;
  platform_payment_methods: PaymentMethodRecord[];
  invoices: PlatformInvoiceRecord[];
}

const PRESETS = [
  {
    code: 'KURAIMI_BANK',
    provider_type: 'BANK_ACCOUNT',
    label_ar: 'بنك الكريمي للتمويل الأصغر',
    label_en: 'Kuraimi Bank',
    instrAr: 'يرجى التحويل إلى رقم الحساب وإرفاق إشعار الإيداع مع رقم الحجز.',
    instrEn: 'Transfer to the venue Kuraimi account and attach your deposit slip with booking code.',
  },
  {
    code: 'JAIB_WALLET',
    provider_type: 'DIGITAL_WALLET',
    label_ar: 'محفظة جيب',
    label_en: 'Jaib Wallet',
    instrAr: 'حوّل عبر محفظة جيب أو نقطة التاجر وأدخل رقم العملية.',
    instrEn: 'Send payment via Jaib Wallet / merchant code and enter the transaction reference.',
  },
  {
    code: 'JAWALI_WALLET',
    provider_type: 'DIGITAL_WALLET',
    label_ar: 'محفظة جوالي',
    label_en: 'Jawali Wallet',
    instrAr: 'قم بالتحويل إلى رقم محفظة جوالي المعتمد وأرفق صورة الإيصال.',
    instrEn: 'Send via Jawali mobile wallet and upload the confirmation screenshot.',
  },
  {
    code: 'ONECASH_WALLET',
    provider_type: 'DIGITAL_WALLET',
    label_ar: 'محفظة ون كاش',
    label_en: 'OneCash Wallet',
    instrAr: 'ادفع عبر تطبيق ون كاش وأرفق رقم المرجع.',
    instrEn: 'Pay via OneCash wallet and provide the reference number.',
  },
  {
    code: 'IBAN_WIRE',
    provider_type: 'BANK_ACCOUNT',
    label_ar: 'حوالة بنكية (IBAN)',
    label_en: 'Bank Wire Transfer (IBAN)',
    instrAr: 'حوالة بنكية دولية أو محلية مع إدراج رقم الفاتورة في خانة البيان.',
    instrEn: 'Domestic or international wire transfer including invoice number in remarks.',
  },
  {
    code: 'CASH',
    provider_type: 'CASH',
    label_ar: 'دفع نقدي بالمنشأة',
    label_en: 'Cash at Venue Finance Desk',
    instrAr: 'يسدد نقداً في صندوق المالية بالمنشأة مقابل سند قبض معتمد.',
    instrEn: 'Pay cash at the venue accounting desk and collect an official receipt voucher.',
  },
];

const inputCls =
  'min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950';
const labelCls = 'mb-1 block text-[11px] font-semibold text-slate-600 dark:text-slate-300';

function providerTypeLabel(t: string, locale: 'ar' | 'en'): string {
  const isRtl = locale === 'ar';
  const v = (t || '').toUpperCase();
  if (v === 'BANK_ACCOUNT') return isRtl ? 'حساب بنكي' : 'Bank Account';
  if (v === 'DIGITAL_WALLET') return isRtl ? 'محفظة رقمية' : 'Digital Wallet';
  if (v === 'CASH') return isRtl ? 'نقدي / خزينة' : 'Cash Desk';
  return isRtl ? 'مخصص' : 'Custom Channel';
}

function platformInvStatusLabel(s: string, locale: 'ar' | 'en'): string {
  const isRtl = locale === 'ar';
  const v = (s || '').toUpperCase();
  if (v === 'PAID') return isRtl ? 'مدفوعة' : 'Paid';
  if (v === 'ISSUED') return isRtl ? 'صادرة' : 'Issued';
  if (v === 'UNDER_REVIEW') return isRtl ? 'قيد المراجعة' : 'Under Review';
  if (v === 'OVERDUE') return isRtl ? 'متأخرة' : 'Overdue';
  if (v === 'VOIDED') return isRtl ? 'ملغاة' : 'Voided';
  return s;
}

export default function TenantPaymentSettingsPage() {
  const params = useParams<{ locale: string }>();
  const locale: 'ar' | 'en' = params?.locale === 'en' ? 'en' : 'ar';
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);
  const { tenantSlug } = useAuthSession();

  const [methods, setMethods] = useState<PaymentMethodRecord[]>([]);
  const [currency, setCurrency] = useState('YER');
  const [generalAr, setGeneralAr] = useState('');
  const [generalEn, setGeneralEn] = useState('');
  const [defaultDeposit, setDefaultDeposit] = useState('0');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState({
    code: '',
    provider_type: 'BANK_ACCOUNT',
    label_ar: '',
    label_en: '',
    account_holder_name: '',
    account_number: '',
    iban: '',
    merchant_code: '',
    currency: '',
    instructions_ar: '',
    instructions_en: '',
    supports_booking_payment: true,
    supports_refund: true,
    is_active: true,
    sort_order: '1',
  });

  // SaaS billing state
  const [billing, setBilling] = useState<TenantPlatformBillingPayload | null>(null);
  const [selectedPayInvId, setSelectedPayInvId] = useState<string | null>(null);
  const [saasMethod, setSaasMethod] = useState('');
  const [saasRef, setSaasRef] = useState('');

  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PaymentMethodRecord | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { busy, isBusy, runLocked } = useActionLock();

  useAutoDismiss(notice, () => setNotice(null), 4000);

  const loadAll = useCallback(async () => {
    if (!getAccessToken()) return;
    try {
      const [pmRes, billRes] = await Promise.all([
        apiFetch<PaymentSettingsPayload>('/api/v1/erp/settings/payment-methods'),
        apiFetch<TenantPlatformBillingPayload>('/api/v1/tenant/platform-billing').catch(() => null),
      ]);
      setMethods(pmRes.methods || []);
      setCurrency(pmRes.currency || 'YER');
      setGeneralAr(pmRes.general_instructions_ar || '');
      setGeneralEn(pmRes.general_instructions_en || '');
      setDefaultDeposit(String(pmRes.default_security_deposit ?? 0));
      setBilling(billRes);
      if (billRes?.platform_payment_methods?.length) {
        setSaasMethod((prev) => prev || billRes.platform_payment_methods[0].code);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('تعذر تحميل طرق الدفع', 'Failed to load payment methods'));
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedCode(key);
      setTimeout(() => setCopiedCode(null), 1600);
    } catch {
      /* ignore clipboard failures */
    }
  };

  const resetForm = () => {
    setEditingId(null);
    setForm({
      code: '',
      provider_type: 'BANK_ACCOUNT',
      label_ar: '',
      label_en: '',
      account_holder_name: '',
      account_number: '',
      iban: '',
      merchant_code: '',
      currency: currency,
      instructions_ar: '',
      instructions_en: '',
      supports_booking_payment: true,
      supports_refund: true,
      is_active: true,
      sort_order: String(methods.length + 1),
    });
  };

  const applyPreset = (p: (typeof PRESETS)[number]) => {
    setEditingId(null);
    setForm((prev) => ({
      ...prev,
      code: p.code,
      provider_type: p.provider_type,
      label_ar: p.label_ar,
      label_en: p.label_en,
      currency: currency,
      instructions_ar: p.instrAr,
      instructions_en: p.instrEn,
      supports_booking_payment: true,
      supports_refund: true,
      is_active: true,
      sort_order: String(methods.length + 1),
    }));
  };

  const saveGeneralInstructions = (e: React.FormEvent) => {
    e.preventDefault();
    return runLocked('save-general-instr', async () => {
      setError(null);
      setNotice(null);
      try {
        await apiFetch('/api/v1/erp/settings/payment-instructions', {
          method: 'PUT',
          body: {
            currency,
            general_instructions_ar: generalAr,
            general_instructions_en: generalEn,
            default_security_deposit: Math.max(0, Number(defaultDeposit) || 0),
          },
        });
        setNotice(tr('تم حفظ تعليمات الدفع العامة وتأمين الأضرار الافتراضي.', 'General payment instructions and default security deposit saved.'));
        await loadAll();
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('فشل حفظ التعليمات', 'Failed to save instructions'));
      }
    });
  };

  const saveMethod = (e: React.FormEvent) => {
    e.preventDefault();
    return runLocked('save-method', async () => {
      setError(null);
      setNotice(null);
      try {
        const body = {
          ...(editingId ? {} : { code: form.code.trim().toUpperCase() }),
          provider_type: form.provider_type,
          label_ar: form.label_ar.trim(),
          label_en: form.label_en.trim(),
          account_holder_name: form.account_holder_name.trim() || null,
          account_number: form.account_number.trim() || null,
          iban: form.iban.trim() || null,
          merchant_code: form.merchant_code.trim() || null,
          currency: form.currency.trim().toUpperCase() || currency,
          instructions_ar: form.instructions_ar.trim() || null,
          instructions_en: form.instructions_en.trim() || null,
          supports_booking_payment: form.supports_booking_payment,
          supports_refund: form.supports_refund,
          is_active: form.is_active,
          sort_order: Number(form.sort_order) || 0,
        };
        if (editingId) {
          await apiFetch(`/api/v1/erp/settings/payment-methods/${editingId}`, { method: 'PATCH', body });
          setNotice(tr('تم تحديث الحساب ومزامنة القوائم والواجهات.', 'Payment account updated & synced across Storefront, Portal, and PDFs.'));
        } else {
          await apiFetch('/api/v1/erp/settings/payment-methods', { method: 'POST', body });
          setNotice(tr('تمت إضافة وسيلة الدفع ومزامنتها تلقائياً.', 'Payment method created & synced automatically.'));
        }
        resetForm();
        await loadAll();
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر حفظ الحساب', 'Failed to save payment account'));
      }
    });
  };

  const toggleActive = (m: PaymentMethodRecord) =>
    runLocked(`toggle:${m.id}`, async () => {
      try {
        await apiFetch(`/api/v1/erp/settings/payment-methods/${m.id}`, {
          method: 'PATCH',
          body: { is_active: !m.is_active },
        });
        await loadAll();
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر التحديث', 'Failed to update status'));
      }
    });

  const confirmDelete = () => {
    if (!deleteTarget) return;
    return runLocked(`del:${deleteTarget.id}`, async () => {
      try {
        await apiFetch(`/api/v1/erp/settings/payment-methods/${deleteTarget.id}`, { method: 'DELETE' });
        setDeleteTarget(null);
        setNotice(tr('تم حذف وسيلة الدفع وأرشفة مرجعيتها.', 'Payment account removed and lookups synced.'));
        await loadAll();
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر الحذف', 'Delete failed'));
      }
    });
  };

  const submitSaasPayment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPayInvId || !saasMethod || !saasRef.trim()) return;
    return runLocked(`saas-pay:${selectedPayInvId}`, async () => {
      try {
        await apiFetch(`/api/v1/tenant/platform-billing/invoices/${selectedPayInvId}/submit-payment`, {
          method: 'POST',
          body: {
            payment_method_code: saasMethod,
            transfer_reference: saasRef.trim(),
          },
        });
        setSelectedPayInvId(null);
        setSaasRef('');
        setNotice(tr('تم إرسال مرجع سداد فاتورة المنصة للمراجعة والاعتماد.', 'Platform invoice payment proof submitted for verification.'));
        await loadAll();
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر إرسال السداد', 'Failed to submit payment'));
      }
    });
  };

  return (
    <div dir={isRtl ? 'rtl' : 'ltr'} className="min-h-screen w-full max-w-full min-w-0 overflow-x-clip bg-slate-50 pb-24 dark:bg-slate-950">
      <AppHeader
        locale={locale}
        title={tr('الحسابات البنكية والمحافظ وتعليمات الدفع', 'Bank Accounts, Wallets & Payment Instructions')}
      />

      <main className="mx-auto max-w-6xl min-w-0 space-y-6 px-4 py-8 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-start">
            <BackButton locale={locale} fallbackHref={tenantPath(locale, tenantSlug, '/erp/dashboard')} />
            <div>
              <SpotlightHeading as="h1" className="text-start text-2xl">
                {tr('إدارة الحسابات البنكية والمحافظ وتعليمات السداد', 'Tenant Bank Accounts, Wallets & Payment Instructions')}
              </SpotlightHeading>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                {tr(
                  'تتم المزامنة تلقائياً مع قوائم PAYMENT_METHOD و REFUND_METHOD، صفحة الحجز العامة، بوابة العميل، وفواتير PDF.',
                  'Automatically synced with PAYMENT_METHOD & REFUND_METHOD lookups, Storefront checkout, Client Portal, and branded PDFs.'
                )}
              </p>
            </div>
          </div>
          <Link
            href={tenantPath(locale, tenantSlug, '/erp/settings/lookups')}
            className="inline-flex min-h-[38px] items-center rounded-lg border border-slate-300 px-3 text-xs font-semibold dark:border-slate-700"
          >
            {tr('فتح القوائم المرجعية (Lookups)', 'Open System Lookups')}
          </Link>
        </div>

        <SpotlightCard className="flex items-start gap-2.5 border-sky-500/30 bg-sky-500/10 py-3 text-start text-xs text-sky-900 dark:text-sky-200">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-500" />
          <span>
            {tr(
              'أي حساب أو محفظة مفعّلة هنا تظهر فوراً للعملاء في الخطوة 4 من الحجز مع إمكانية النسخ بلمسة، وتُطبع مع رقم IBAN ورمز التاجر والتعليمات في كشوفات PDF.',
              'Every active bank account or digital wallet configured here appears immediately in Booking Step 4 & Client Portal with one-tap copy, and renders inside Invoice/Settlement PDFs.'
            )}
          </span>
        </SpotlightCard>

        {notice && (
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
            {notice}
          </div>
        )}
        {error && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-600 dark:text-rose-300">
            {error}
          </div>
        )}

        {/* Section 1: General Bilingual Payment Instructions & Default Security Deposit */}
        <SpotlightCard className="space-y-4 text-start">
          <SpotlightHeading as="h2" className="flex items-center gap-2 text-base">
            <Landmark className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
            <span>{tr('التعليمات العامة للدفع وتأمين الأضرار الافتراضي', 'General Payment Instructions & Security Deposit')}</span>
          </SpotlightHeading>
          <form onSubmit={saveGeneralInstructions} className="grid gap-3 md:grid-cols-3">
            <div>
              <label className={labelCls}>{tr('تعليمات الدفع العامة (بالعربية)', 'General Payment Instructions (AR)')}</label>
              <textarea
                rows={2}
                value={generalAr}
                onChange={(e) => setGeneralAr(e.target.value)}
                placeholder={tr('مثال: يرجى إرسال الحوالة وفق مهلة سياسة القاعة ورفع الإيصال في بوابة العميل...', 'e.g. Complete transfer within venue hold window and attach slip...')}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>{tr('تعليمات الدفع العامة (بالإنجليزية)', 'General Payment Instructions (EN)')}</label>
              <textarea
                rows={2}
                dir="ltr"
                value={generalEn}
                onChange={(e) => setGeneralEn(e.target.value)}
                placeholder="e.g. Please include your booking code in the transfer memo..."
                className={inputCls}
              />
            </div>
            <div className="flex flex-col justify-between gap-2">
              <div>
                <div>
                  <label className="block text-xs font-semibold">
                    {tr('عملة المنشأة (USD / YER / SAR)', 'Tenant Currency (USD / YER / SAR)')}
                  </label>
                  <select
                    value={['USD', 'YER', 'SAR'].includes(currency) ? currency : 'YER'}
                    onChange={(e) => setCurrency(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="YER">YER — {tr('ريال يمني', 'Yemeni Rial')}</option>
                    <option value="SAR">SAR — {tr('ريال سعودي', 'Saudi Riyal')}</option>
                    <option value="USD">USD — {tr('دولار أمريكي', 'US Dollar')}</option>
                  </select>
                </div>
                <label className={labelCls}>
                  {tr(`مبلغ تأمين الأضرار الافتراضي (${currency})`, `Default Security Deposit (${currency})`)}
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  dir="ltr"
                  value={defaultDeposit}
                  onChange={(e) => setDefaultDeposit(e.target.value)}
                  className={`${inputCls} font-mono`}
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-4 text-xs font-bold text-slate-950 disabled:opacity-50"
              >
                {isBusy('save-general-instr') && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{tr('حفظ التعليمات العامة', 'Save General Instructions')}</span>
              </button>
            </div>
          </form>
        </SpotlightCard>

        {/* Section 2: Bank Accounts & Digital Wallets Manager */}
        <SpotlightCard className="space-y-4 text-start">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SpotlightHeading as="h2" className="flex items-center gap-2 text-base">
              <Wallet className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
              <span>{tr('الحسابات البنكية والمحافظ الرقمية للمنشأة', 'Tenant Bank Accounts & Digital Wallets')}</span>
            </SpotlightHeading>
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map((p) => (
                <button
                  key={p.code}
                  type="button"
                  onClick={() => applyPreset(p)}
                  className="rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-semibold hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700"
                >
                  + {isRtl ? p.label_ar : p.label_en}
                </button>
              ))}
            </div>
          </div>

          <form onSubmit={saveMethod} className="space-y-3 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className={labelCls}>{tr('الرمز الفريد (Code)', 'Method Code')}</label>
                <input
                  required
                  dir="ltr"
                  disabled={Boolean(editingId)}
                  value={form.code}
                  onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '') })}
                  placeholder="KURAIMI_BANK"
                  className={`${inputCls} font-mono disabled:opacity-60`}
                />
              </div>
              <div>
                <label className={labelCls}>{tr('نوع المزود', 'Provider Type')}</label>
                <select
                  value={form.provider_type}
                  onChange={(e) => setForm({ ...form, provider_type: e.target.value })}
                  className={inputCls}
                >
                  <option value="BANK_ACCOUNT">{tr('حساب بنكي', 'Bank Account')}</option>
                  <option value="DIGITAL_WALLET">{tr('محفظة إلكترونية', 'Digital Wallet')}</option>
                  <option value="CASH">{tr('نقدي / خزينة', 'Cash Desk')}</option>
                  <option value="CUSTOM">{tr('مخصص', 'Custom Channel')}</option>
                </select>
              </div>
              <div>
                <label className={labelCls}>{tr('الاسم بالعربية', 'Arabic Name')}</label>
                <input
                  required
                  minLength={2}
                  maxLength={120}
                  value={form.label_ar}
                  onChange={(e) => setForm({ ...form, label_ar: e.target.value })}
                  placeholder={tr('بنك الكريمي', 'Kuraimi AR')}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>{tr('الاسم بالإنجليزية', 'English Name')}</label>
                <input
                  required
                  minLength={2}
                  maxLength={120}
                  dir="ltr"
                  value={form.label_en}
                  onChange={(e) => setForm({ ...form, label_en: e.target.value })}
                  placeholder="Kuraimi Bank"
                  className={inputCls}
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div>
                <label className={labelCls}>{tr('اسم صاحب الحساب / المستفيد', 'Account Holder Name')}</label>
                <input
                  maxLength={120}
                  value={form.account_holder_name}
                  onChange={(e) => setForm({ ...form, account_holder_name: e.target.value })}
                  placeholder={tr('اسم المنشأة أو الحساب', 'Beneficiary Name')}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>{tr('رقم الحساب / رقم المحفظة', 'Account / Wallet Number')}</label>
                <input
                  dir="ltr"
                  minLength={6}
                  maxLength={34}
                  value={form.account_number}
                  onChange={(e) => setForm({ ...form, account_number: e.target.value })}
                  placeholder="301234567"
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div>
                <label className={labelCls}>{tr('رقم IBAN (اختياري)', 'IBAN (optional)')}</label>
                <input
                  dir="ltr"
                  minLength={6}
                  maxLength={34}
                  value={form.iban}
                  onChange={(e) => setForm({ ...form, iban: e.target.value })}
                  placeholder="YE00..."
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div>
                <label className={labelCls}>{tr('رمز التاجر / POS', 'Merchant Code')}</label>
                <input
                  dir="ltr"
                  value={form.merchant_code}
                  onChange={(e) => setForm({ ...form, merchant_code: e.target.value })}
                  placeholder="M-7701"
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className={labelCls}>{tr('العملة', 'Currency')}</label>
                  <input
                    dir="ltr"
                    value={form.currency}
                    onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })}
                    placeholder={currency}
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className={labelCls}>{tr('الترتيب', 'Order')}</label>
                  <input
                    dir="ltr"
                    type="number"
                    value={form.sort_order}
                    onChange={(e) => setForm({ ...form, sort_order: e.target.value })}
                    className={`${inputCls} font-mono`}
                  />
                </div>
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <div>
                <label className={labelCls}>{tr('تعليمات الدفع للعميل (عربي)', 'Payment Instructions (AR)')}</label>
                <input
                  value={form.instructions_ar}
                  onChange={(e) => setForm({ ...form, instructions_ar: e.target.value })}
                  placeholder={tr('مثال: أرسل صورة الإيصال عبر البوابة بعد التحويل...', 'Transfer instructions AR...')}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>{tr('تعليمات الدفع للعميل (إنجليزي)', 'Payment Instructions (EN)')}</label>
                <input
                  dir="ltr"
                  value={form.instructions_en}
                  onChange={(e) => setForm({ ...form, instructions_en: e.target.value })}
                  placeholder="Transfer instructions EN..."
                  className={inputCls}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap gap-4 text-xs">
                <label className="flex items-center gap-1.5 font-semibold">
                  <input
                    type="checkbox"
                    checked={form.supports_booking_payment}
                    onChange={(e) => setForm({ ...form, supports_booking_payment: e.target.checked })}
                  />
                  <span>{tr('تظهر في الحجز وفواتير PDF', 'Booking & Invoice Checkout')}</span>
                </label>
                <label className="flex items-center gap-1.5 font-semibold">
                  <input
                    type="checkbox"
                    checked={form.supports_refund}
                    onChange={(e) => setForm({ ...form, supports_refund: e.target.checked })}
                  />
                  <span>{tr('متاحة لرد التأمين المسترد', 'Security Deposit Refunds')}</span>
                </label>
                <label className="flex items-center gap-1.5 font-semibold">
                  <input
                    type="checkbox"
                    checked={form.is_active}
                    onChange={(e) => setForm({ ...form, is_active: e.target.checked })}
                  />
                  <span>{tr('مفعّل', 'Active')}</span>
                </label>
              </div>
              <div className="flex gap-2">
                {editingId && (
                  <button
                    type="button"
                    onClick={resetForm}
                    className="min-h-[38px] rounded-lg border border-slate-300 px-3 text-xs font-semibold dark:border-slate-700"
                  >
                    {tr('إلغاء التعديل', 'Cancel')}
                  </button>
                )}
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-4 text-xs font-bold text-slate-950 disabled:opacity-50"
                >
                  {isBusy('save-method') ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                  <span>{editingId ? tr('حفظ التعديلات', 'Update Account') : tr('إضافة حساب / محفظة', 'Add Payment Account')}</span>
                </button>
              </div>
            </div>
          </form>

          <ResponsiveDataList
            data={methods}
            locale={locale}
            mobileCardHeader={(m) => `${isRtl ? m.label_ar : m.label_en} (${m.code})`}
            columns={[
              {
                key: 'method',
                headerAr: 'الحساب / المحفظة',
                headerEn: 'Channel',
                render: (m) => (
                  <div className="text-xs">
                    <div className="font-bold">{isRtl ? m.label_ar : m.label_en}</div>
                    <div className="text-[10px] font-medium text-amber-600 dark:text-amber-300">
                      <span dir="ltr" className="font-mono">{m.code}</span> · {providerTypeLabel(m.provider_type, locale)} · <span dir="ltr" className="font-mono">{m.currency || currency}</span>
                    </div>
                  </div>
                ),
              },
              {
                key: 'details',
                headerAr: 'بيانات الحساب والـ IBAN',
                headerEn: 'Account / IBAN / Merchant',
                render: (m) => (
                  <div className="space-y-0.5 text-xs">
                    {m.account_holder_name && <div className="font-medium">{m.account_holder_name}</div>}
                    <div dir="ltr" className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                      <span>{m.account_number || '-'}</span>
                      {m.account_number && (
                        <button
                          type="button"
                          onClick={() => copyText(m.code, m.account_number!)}
                          className="inline-flex items-center gap-0.5 rounded border border-slate-300 px-1.5 py-0.5 text-[10px] dark:border-slate-700"
                        >
                          {copiedCode === m.code ? <Check className="h-2.5 w-2.5 text-emerald-500" /> : <Copy className="h-2.5 w-2.5" />}
                          <span>{copiedCode === m.code ? tr('نُسخ', 'Copied') : tr('نسخ', 'Copy')}</span>
                        </button>
                      )}
                    </div>
                    {m.iban && <div dir="ltr" className="font-mono text-[10px] text-slate-500">IBAN: {m.iban}</div>}
                    {m.merchant_code && <div dir="ltr" className="font-mono text-[10px] text-slate-500">Merchant: {m.merchant_code}</div>}
                  </div>
                ),
              },
              {
                key: 'instr',
                headerAr: 'التعليمات',
                headerEn: 'Instructions',
                render: (m) => (
                  <span className="line-clamp-2 max-w-xs text-[11px] text-slate-600 dark:text-slate-300">
                    {(isRtl ? m.instructions_ar : m.instructions_en) || '-'}
                  </span>
                ),
              },
              {
                key: 'scope',
                headerAr: 'النطاق والحالة',
                headerEn: 'Usage & Status',
                render: (m) => (
                  <div className="flex flex-col gap-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => toggleActive(m)}
                      className={`w-fit rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                        m.is_active
                          ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                          : 'bg-slate-200 text-slate-500 dark:bg-slate-800'
                      }`}
                    >
                      {m.is_active ? tr('مفعّل', 'Active') : tr('معطّل', 'Disabled')}
                    </button>
                    <span className="text-[10px] text-slate-500">
                      {m.supports_booking_payment ? tr('قبول مدفوعات', 'Bookings') : ''}{' '}
                      {m.supports_booking_payment && m.supports_refund ? '·' : ''}{' '}
                      {m.supports_refund ? tr('استرداد', 'Refunds') : ''}
                    </span>
                  </div>
                ),
              },
              {
                key: 'act',
                headerAr: 'إجراءات',
                headerEn: 'Actions',
                render: (m) => (
                  <div className="flex gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(m.id);
                        setForm({
                          code: m.code,
                          provider_type: m.provider_type,
                          label_ar: m.label_ar,
                          label_en: m.label_en,
                          account_holder_name: m.account_holder_name || '',
                          account_number: m.account_number || '',
                          iban: m.iban || '',
                          merchant_code: m.merchant_code || '',
                          currency: m.currency || currency,
                          instructions_ar: m.instructions_ar || '',
                          instructions_en: m.instructions_en || '',
                          supports_booking_payment: Boolean(m.supports_booking_payment),
                          supports_refund: Boolean(m.supports_refund),
                          is_active: Boolean(m.is_active),
                          sort_order: String(m.sort_order ?? 0),
                        });
                      }}
                      className="rounded border border-slate-300 p-1.5 text-sky-600 dark:border-slate-700"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setDeleteTarget(m)}
                      className="rounded border border-rose-500/30 p-1.5 text-rose-500 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ),
              },
            ]}
          />
        </SpotlightCard>

        {/* Section 3: EventLedger Platform Subscription Billing & Invoices */}
        {billing && (
          <SpotlightCard className="space-y-4 text-start">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SpotlightHeading as="h2" className="flex items-center gap-2 text-base">
                <Building2 className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
                <span>{tr('فواتير اشتراك منصة إيفنت ليدجر وطرق السداد للمنصة', 'EventLedger Platform Subscription Billing & Invoices')}</span>
              </SpotlightHeading>
              <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-3 py-1 font-mono text-[11px] font-bold text-amber-600 dark:text-amber-300">
                {billing.subscription_tier} · {billing.subscription_status}
              </span>
            </div>

            {billing.platform_payment_methods.length > 0 && (
              <div className="grid gap-3 md:grid-cols-2">
                {billing.platform_payment_methods.map((pm) => (
                  <div key={pm.id} className="space-y-1 rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-800">
                    <div className="flex items-center justify-between gap-2">
                      <strong className="text-[var(--brand-primary,#D4AF37)]">
                        {isRtl ? pm.label_ar : pm.label_en}
                      </strong>
                      <span className="font-mono text-[10px] text-slate-500">{pm.currency || 'USD'}</span>
                    </div>
                    {pm.account_holder_name && <div className="text-[11px] text-slate-600 dark:text-slate-300">{pm.account_holder_name}</div>}
                    <div dir="ltr" className="flex items-center justify-between gap-2 font-mono text-xs font-bold">
                      <span>{pm.account_number || pm.iban || pm.merchant_code}</span>
                      <button
                        type="button"
                        onClick={() => copyText(`pm:${pm.code}`, pm.account_number || pm.iban || pm.merchant_code || '')}
                        className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-0.5 text-[10px] font-normal dark:border-slate-700"
                      >
                        {copiedCode === `pm:${pm.code}` ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                        {copiedCode === `pm:${pm.code}` ? tr('نُسخ', 'Copied') : tr('نسخ', 'Copy')}
                      </button>
                    </div>
                    {pm.iban && <div dir="ltr" className="font-mono text-[10px] text-slate-500">IBAN: {pm.iban}</div>}
                    {pm.merchant_code && <div dir="ltr" className="font-mono text-[10px] text-slate-500">Merchant: {pm.merchant_code}</div>}
                    {(isRtl ? pm.instructions_ar : pm.instructions_en) && (
                      <p className="text-[11px] text-slate-500">{isRtl ? pm.instructions_ar : pm.instructions_en}</p>
                    )}
                  </div>
                ))}
              </div>
            )}

            <ResponsiveDataList
              data={billing.invoices}
              locale={locale}
              emptyMessageAr="لا توجد فواتير منصة صادرة بعد."
              emptyMessageEn="No platform subscription invoices issued yet."
              mobileCardHeader={(inv) => `${inv.invoice_number} · ${inv.amount} ${inv.currency}`}
              columns={[
                {
                  key: 'num',
                  headerAr: 'الفاتورة',
                  headerEn: 'Invoice',
                  render: (inv) => (
                    <div className="text-xs">
                      <div dir="ltr" className="font-mono font-bold">{inv.invoice_number}</div>
                      <div className="text-[10px] text-slate-500">{inv.subscription_tier} · {inv.billing_cycle}</div>
                    </div>
                  ),
                },
                {
                  key: 'amt',
                  headerAr: 'المبلغ',
                  headerEn: 'Amount',
                  render: (inv) => (
                    <span dir="ltr" className="font-mono text-xs font-bold">
                      {Number(inv.amount).toLocaleString()} {inv.currency}
                    </span>
                  ),
                },
                {
                  key: 'st',
                  headerAr: 'الحالة والمرجع',
                  headerEn: 'Status & Ref',
                  render: (inv) => (
                    <div className="text-xs">
                      <span className="rounded bg-slate-200 px-2 py-0.5 text-[10px] font-bold dark:bg-slate-800">
                        {platformInvStatusLabel(inv.status, locale)}
                      </span>
                      {inv.transfer_reference && (
                        <div dir="ltr" className="mt-0.5 font-mono text-[10px] text-slate-500">
                          {inv.payment_method_code}: {inv.transfer_reference}
                        </div>
                      )}
                    </div>
                  ),
                },
                {
                  key: 'act',
                  headerAr: 'إجراءات',
                  headerEn: 'Actions',
                  render: (inv) => (
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          downloadAuthorizedFile(
                            `/api/v1/exports/platform-invoices/${inv.id}/pdf?locale=${locale}`,
                            `${inv.invoice_number}-${locale}.pdf`
                          )
                        }
                        className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-[11px] font-semibold dark:border-slate-700"
                      >
                        <FileDown className="h-3 w-3" />
                        <span>PDF</span>
                      </button>
                      {inv.status !== 'PAID' && inv.status !== 'VOIDED' && (
                        <button
                          type="button"
                          onClick={() => setSelectedPayInvId(inv.id)}
                          className="inline-flex items-center gap-1 rounded bg-[var(--brand-primary,#D4AF37)] px-2.5 py-1 text-[11px] font-bold text-slate-950"
                        >
                          <Send className="h-3 w-3" />
                          <span>{tr('تأكيد السداد', 'Submit Payment')}</span>
                        </button>
                      )}
                    </div>
                  ),
                },
              ]}
            />

            {selectedPayInvId && (
              <form onSubmit={submitSaasPayment} className="grid gap-3 rounded-xl border border-amber-500/40 bg-amber-500/5 p-3 md:grid-cols-3">
                <select value={saasMethod} onChange={(e) => setSaasMethod(e.target.value)} className={inputCls}>
                  {billing.platform_payment_methods.map((pm) => (
                    <option key={pm.code} value={pm.code}>
                      {isRtl ? pm.label_ar : pm.label_en}
                    </option>
                  ))}
                </select>
                <input
                  required
                  dir="ltr"
                  value={saasRef}
                  onChange={(e) => setSaasRef(e.target.value)}
                  placeholder={tr('رقم الحوالة / المرجع', 'Transfer Reference')}
                  className={inputCls}
                />
                <div className="flex gap-2">
                  <button
                    type="submit"
                    disabled={busy}
                    className="flex-1 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 text-xs font-bold text-slate-950"
                  >
                    {tr('إرسال للمنصة', 'Submit Proof')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedPayInvId(null)}
                    className="rounded-lg border border-slate-300 px-3 text-xs dark:border-slate-700"
                  >
                    {tr('إلغاء', 'Cancel')}
                  </button>
                </div>
              </form>
            )}
          </SpotlightCard>
        )}
      </main>

      <MobileBottomNav persona="ERP_STAFF" locale={locale} />

      <ConfirmActionModal
        open={Boolean(deleteTarget)}
        locale={locale}
        tone="danger"
        loading={busy}
        title={tr('تأكيد حذف وسيلة الدفع', 'Confirm Delete Payment Account')}
        description={tr(
          `هل تريد حذف حساب (${deleteTarget ? deleteTarget.label_ar : ''})؟ سيتم أرشفة رمزه في القوائم المرجعية تلقائياً.`,
          `Remove payment account (${deleteTarget ? deleteTarget.label_en : ''})? Its lookup entries will be archived automatically.`
        )}
        confirmLabel={tr('حذف الحساب', 'Delete Account')}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />
    </div>
  );
}

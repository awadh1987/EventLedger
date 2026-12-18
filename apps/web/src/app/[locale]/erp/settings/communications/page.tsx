'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import {
  BellRing,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Mail,
  MessageSquare,
  RefreshCw,
  Send,
  Settings2,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { AppHeader } from '@/components/layout/AppHeader';
import { MobileBottomNav } from '@/components/layout/MobileBottomNav';
import { WorkspaceWebhooksDomainsPanel } from '@/components/settings/WorkspaceWebhooksDomainsPanel';
import { useAuthSession } from '@/components/providers/auth-provider';
import { BackButton } from '@/components/ui/BackButton';
import { ResponsiveDataList } from '@/components/ui/ResponsiveDataList';
import { SpotlightCard, SpotlightHeading } from '@/components/ui/spotlight-elements';
import { useActionLock } from '@/hooks/useActionLock';
import { useAutoDismiss } from '@/hooks/useAutoDismiss';
import { apiFetch, getAccessToken } from '@/lib/api';
import { pulseTransitionProgress } from '@/lib/action-progress';
import { sanitizePhoneInput, validatePhoneClient } from '@/lib/validation';
import type {
  CommunicationLogItem,
  CommunicationLogsSummary,
  CommunicationSettingsRecord,
  CommunicationTemplateEntry,
} from '@/lib/types';

type CommsTab = 'GATEWAYS' | 'TEMPLATES' | 'LOGS' | 'TEST';

function commsChannelLabel(ch: string, locale: 'ar' | 'en'): string {
  const isRtl = locale === 'ar';
  const v = (ch || '').toUpperCase();
  if (v === 'WHATSAPP') return isRtl ? 'واتساب' : 'WhatsApp';
  if (v === 'SMS') return isRtl ? 'رسالة نصية' : 'SMS';
  if (v === 'EMAIL') return isRtl ? 'بريد إلكتروني' : 'Email';
  if (v === 'IN_APP') return isRtl ? 'إشعار داخلي' : 'In-App';
  return ch;
}

function commsStatusLabel(st: string, locale: 'ar' | 'en'): string {
  const isRtl = locale === 'ar';
  const v = (st || '').toUpperCase();
  if (v === 'SENT' || v === 'SENT_PROVIDER') return isRtl ? 'تم الإرسال' : 'Sent';
  if (v === 'DELIVERED') return isRtl ? 'تم التسليم' : 'Delivered';
  if (v === 'SIMULATED_FALLBACK') return isRtl ? 'وضع المحاكاة' : 'Simulated';
  if (v === 'FAILED') return isRtl ? 'فشل الإرسال' : 'Failed';
  if (v === 'QUEUED') return isRtl ? 'قيد الانتظار' : 'Queued';
  return st;
}

const STATUS_BADGE: Record<string, string> = {
  SENT: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300',
  SENT_PROVIDER: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300',
  DELIVERED: 'bg-sky-500/15 text-sky-600 dark:text-sky-300',
  SIMULATED_FALLBACK: 'bg-amber-500/15 text-amber-600 dark:text-amber-300',
  FAILED: 'bg-rose-500/15 text-rose-600 dark:text-rose-300',
};

const TRIGGER_LABELS: { key: string; ar: string; en: string }[] = [
  { key: 'client_welcome', ar: 'ترحيب العميل الجديد عبر واتساب وإيميل المنشأة', en: 'New client welcome via venue WhatsApp & email' },
  { key: 'booking_created_client', ar: 'تأكيد الحجز المؤقت للعميل', en: 'Provisional hold confirmation to client' },
  { key: 'booking_created_staff', ar: 'تنبيه داخلي + واتساب للإدارة والمبيعات عند حجز جديد', en: 'Staff in-app + owner/admin WhatsApp alert on new booking' },
  { key: 'hold_12h_reminders', ar: 'تذكيرات مهلة الحجز المؤقت وانتهاء الصلاحية', en: 'Provisional hold reminders & expiration alerts' },
  { key: 'payment_receipt_uploaded', ar: 'تنبيه المالية والإدارة عند رفع إيصال سداد', en: 'Finance/Admin alert when client uploads receipt' },
  { key: 'payment_verified_or_returned', ar: 'إشعار العميل عند اعتماد الدفعة أو إعادة الإيصال', en: 'Client notification on payment verify or return' },
  { key: 'contract_lifecycle', ar: 'إشعارات تجهيز وتوقيع واعتماد العقود', en: 'Contract ready, client sign & management countersign' },
  { key: 'gate_pass_and_event_reminders', ar: 'إرسال تصاريح البوابة QR وتذكير يوم الفعالية', en: 'QR Gate pass delivery & event-day reminders' },
  { key: 'inspection_deposit_close', ar: 'فحص ما بعد الفعالية وسند رد التأمين وإغلاق التشغيل', en: 'Post-event inspection, deposit refund & operation close' },
];

export default function TenantCommunicationsSettingsPage() {
  const params = useParams<{ locale?: string }>();
  const locale: 'ar' | 'en' = params?.locale === 'en' ? 'en' : 'ar';
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);

  const { user, tenantSlug } = useAuthSession();
  const { busy, isBusy, runLocked } = useActionLock();

  const [tab, setTab] = useState<CommsTab>('GATEWAYS');
  const [cfg, setCfg] = useState<CommunicationSettingsRecord | null>(null);
  const [waTokenInput, setWaTokenInput] = useState('');
  const [smsKeyInput, setSmsKeyInput] = useState('');
  const [smtpPassInput, setSmtpPassInput] = useState('');
  const [emailKeyInput, setEmailKeyInput] = useState('');
  const [alertWaText, setAlertWaText] = useState('');
  const [alertEmailText, setAlertEmailText] = useState('');

  const [logs, setLogs] = useState<CommunicationLogItem[]>([]);
  const [logsSummary, setLogsSummary] = useState<CommunicationLogsSummary | null>(null);
  const [channelFilter, setChannelFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [searchFilter, setSearchFilter] = useState('');

  const [testForm, setTestForm] = useState<{
    channel: 'WHATSAPP' | 'SMS' | 'EMAIL' | 'IN_APP';
    recipient: string;
    message: string;
  }>({ channel: 'WHATSAPP', recipient: '', message: '' });
  const [lastTestLog, setLastTestLog] = useState<CommunicationLogItem | null>(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useAutoDismiss(notice, () => setNotice(null), 4000);

  const loadAll = useCallback(async () => {
    if (!getAccessToken()) return;
    try {
      const qs = new URLSearchParams();
      if (channelFilter !== 'ALL') qs.set('channel', channelFilter);
      if (statusFilter !== 'ALL') qs.set('delivery_status', statusFilter);
      if (searchFilter.trim()) qs.set('search', searchFilter.trim());
      qs.set('limit', '100');

      const [sRes, lRes] = await Promise.all([
        apiFetch<CommunicationSettingsRecord>('/api/v1/erp/settings/communications'),
        apiFetch<{ summary: CommunicationLogsSummary; items: CommunicationLogItem[] }>(
          `/api/v1/erp/comms/logs?${qs.toString()}`
        ),
      ]);
      setCfg(sRes);
      setAlertWaText((sRes.alert_whatsapp_numbers || []).join(', '));
      setAlertEmailText((sRes.alert_emails || []).join(', '));
      setLogs(lRes.items || []);
      setLogsSummary(lRes.summary || null);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('تعذر تحميل إعدادات التواصل', 'Failed to load communications settings'));
    }
  }, [channelFilter, searchFilter, statusFilter, isRtl]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const saveSettings = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!cfg) return;
    return runLocked('save-comms', async () => {
      setError(null);
      try {
        const updated = await apiFetch<CommunicationSettingsRecord>('/api/v1/erp/settings/communications', {
          method: 'PUT',
          body: {
            whatsapp_enabled: cfg.whatsapp_enabled,
            sms_enabled: cfg.sms_enabled,
            email_enabled: cfg.email_enabled,
            in_app_enabled: cfg.in_app_enabled,
            use_platform_fallback: cfg.use_platform_fallback,
            whatsapp_provider: cfg.whatsapp_provider,
            whatsapp_sender_number: cfg.whatsapp_sender_number,
            whatsapp_phone_number_id: cfg.whatsapp_phone_number_id,
            whatsapp_business_account_id: cfg.whatsapp_business_account_id,
            whatsapp_api_url: cfg.whatsapp_api_url,
            ...(waTokenInput.trim() ? { whatsapp_access_token: waTokenInput.trim() } : {}),
            sms_provider: cfg.sms_provider,
            sms_sender_id: cfg.sms_sender_id,
            sms_api_url: cfg.sms_api_url,
            ...(smsKeyInput.trim() ? { sms_api_key: smsKeyInput.trim() } : {}),
            email_provider: cfg.email_provider,
            email_from_address: cfg.email_from_address,
            email_from_name_ar: cfg.email_from_name_ar,
            email_from_name_en: cfg.email_from_name_en,
            email_reply_to: cfg.email_reply_to,
            smtp_host: cfg.smtp_host,
            smtp_port: Number(cfg.smtp_port) || 587,
            smtp_username: cfg.smtp_username,
            smtp_use_tls: cfg.smtp_use_tls,
            ...(smtpPassInput.trim() ? { smtp_password: smtpPassInput.trim() } : {}),
            email_api_url: cfg.email_api_url,
            ...(emailKeyInput.trim() ? { email_api_key: emailKeyInput.trim() } : {}),
            alert_whatsapp_numbers: alertWaText.split(/[,\n]+/).map((s) => s.trim()).filter(Boolean),
            alert_emails: alertEmailText.split(/[,\n]+/).map((s) => s.trim()).filter(Boolean),
            signature_ar: cfg.signature_ar,
            signature_en: cfg.signature_en,
            templates_json: cfg.templates_json,
            triggers_json: cfg.triggers_json,
          },
        });
        setCfg(updated);
        setWaTokenInput('');
        setSmsKeyInput('');
        setSmtpPassInput('');
        setEmailKeyInput('');
        setNotice(tr('تم حفظ إعدادات وقوالب قنوات التواصل بنجاح.', 'Omnichannel communication settings saved.'));
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('فشل الحفظ', 'Save failed'));
      }
    });
  };

  const handleRetryLog = (logId: string) =>
    runLocked(`retry:${logId}`, async () => {
      setError(null);
      try {
        const retried = await apiFetch<CommunicationLogItem>(`/api/v1/erp/comms/logs/${logId}/retry`, { method: 'POST' });
        setNotice(tr(`تمت إعادة المحاولة (${retried.delivery_status})`, `Retry dispatched (${retried.delivery_status})`));
        await loadAll();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Retry failed');
      }
    });

  const handleTestSend = (e: React.FormEvent) => {
    e.preventDefault();
    return runLocked('test-send', async () => {
      setError(null);
      try {
        const res = await apiFetch<CommunicationLogItem>('/api/v1/erp/comms/test-send', {
          method: 'POST',
          body: { ...testForm, locale },
        });
        setLastTestLog(res);
        setNotice(tr(`تم إرسال رسالة الاختبار (${res.delivery_status})`, `Test dispatch completed (${res.delivery_status})`));
        await loadAll();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Test send failed');
      }
    });
  };

  const runRemindersNow = () =>
    runLocked('run-reminders', async () => {
      setError(null);
      try {
        const res = await apiFetch<{ reminded_holds: number; reminded_events: number }>(
          '/api/v1/erp/comms/process-lifecycle-reminders',
          { method: 'POST' }
        );
        setNotice(
          tr(
            `تمت معالجة التذكيرات: ${res.reminded_holds} تذكير حجز مؤقت · ${res.reminded_events} تذكير فعالية`,
            `Processed reminders: ${res.reminded_holds} hold reminders · ${res.reminded_events} event reminders`
          )
        );
        await loadAll();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to process reminders');
      }
    });

  const updateTemplateField = (key: string, field: keyof CommunicationTemplateEntry, val: string) => {
    if (!cfg) return;
    setCfg({
      ...cfg,
      templates_json: {
        ...cfg.templates_json,
        [key]: { ...cfg.templates_json[key], [field]: val },
      },
    });
  };

  const inputCls =
    'min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950';

  return (
    <div dir={isRtl ? 'rtl' : 'ltr'} className="min-h-screen w-full max-w-full min-w-0 overflow-x-clip bg-slate-50 pb-24 dark:bg-slate-950">
      <AppHeader locale={locale} />
      <main className="mx-auto max-w-7xl min-w-0 space-y-6 px-4 py-6 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <BackButton locale={locale} />
            <div>
              <SpotlightHeading as="h1" className="text-xl sm:text-2xl">
                {tr('مركز التواصل والإشعارات (WhatsApp · SMS · Email · In-App)', 'Omnichannel Communications & Messaging Center')}
              </SpotlightHeading>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {tr(
                  `إعدادات رقم واتساب المنشأة وبوابة الرسائل والبريد الإلكتروني وقوالب التنبيه التلقائي وسجل التسليم (${tenantSlug || user?.tenant_slug || '-'})`,
                  `Configure venue WhatsApp sender, SMS/Email gateways, bilingual triggers, and inspect delivery logs (${tenantSlug || user?.tenant_slug || '-'})`
                )}
              </p>
            </div>
          </div>

          {cfg && (
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-900">
              <MessageSquare className="h-4 w-4 text-emerald-500" />
              <span>{tr('حصة واتساب:', 'WA Quota:')}</span>
              <strong dir="ltr" className="font-mono">
                {cfg.whatsapp_used_this_month ?? 0} / {cfg.monthly_whatsapp_quota ?? 2000}
              </strong>
            </div>
          )}
        </div>

        {notice && (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
            {notice}
          </div>
        )}
        {error && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs font-semibold text-rose-600 dark:text-rose-300">
            {error}
          </div>
        )}

        <div className="flex gap-2 overflow-x-auto border-b border-slate-200 dark:border-slate-800">
          {([
            { id: 'GATEWAYS', icon: Settings2, ar: 'البوابات والأرقام', en: 'Gateways & Senders' },
            { id: 'TEMPLATES', icon: Sparkles, ar: 'المحفزات والقوالب', en: 'Triggers & Templates' },
            { id: 'LOGS', icon: BellRing, ar: 'سجل الإرسال والاعتماد', en: 'Delivery Logs' },
            { id: 'TEST', icon: Send, ar: 'إرسال رسالة اختبار', en: 'Test Dispatch' },
          ] as { id: CommsTab; icon: React.ComponentType<{ className?: string }>; ar: string; en: string }[]).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  pulseTransitionProgress({
                    durationMs: 220,
                    titleAr: `فتح قسم ${item.ar}...`,
                    titleEn: `Opening ${item.en}...`,
                  });
                  setTab(item.id);
                }}
                className={`-mb-px inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-xs font-bold transition ${
                  active
                    ? 'border-[var(--brand-primary,#D4AF37)] text-slate-900 dark:text-white'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tr(item.ar, item.en)}</span>
              </button>
            );
          })}
        </div>

        {tab === 'GATEWAYS' && cfg && (
          <form onSubmit={saveSettings} className="space-y-5">
            <SpotlightCard className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold">{tr('تفعيل القنوات والاستلام الداخلي', 'Channel Toggles & Alert Recipients')}</h2>
                <label className="flex items-center gap-2 text-xs font-semibold">
                  <input
                    type="checkbox"
                    checked={cfg.use_platform_fallback}
                    onChange={(e) => setCfg({ ...cfg, use_platform_fallback: e.target.checked })}
                  />
                  <span>{tr('استخدام بوابة منصة EventLedger كاحتياط عند عدم ضبط مفاتيح خاصة', 'Use EventLedger Platform gateway as fallback')}</span>
                </label>
              </div>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {[
                  { key: 'whatsapp_enabled' as const, icon: MessageSquare, ar: 'واتساب WhatsApp', en: 'WhatsApp' },
                  { key: 'sms_enabled' as const, icon: Smartphone, ar: 'رسائل نصية SMS', en: 'SMS Gateway' },
                  { key: 'email_enabled' as const, icon: Mail, ar: 'البريد الإلكتروني Email', en: 'Email / SMTP' },
                  { key: 'in_app_enabled' as const, icon: BellRing, ar: 'الإشعارات الداخلية In-App', en: 'In-App Bell Alerts' },
                ].map((ch) => {
                  const Icon = ch.icon;
                  return (
                    <label
                      key={ch.key}
                      className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs font-bold dark:border-slate-800 dark:bg-slate-950"
                    >
                      <span className="flex items-center gap-2">
                        <Icon className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
                        <span>{tr(ch.ar, ch.en)}</span>
                      </span>
                      <input
                        type="checkbox"
                        checked={Boolean(cfg[ch.key])}
                        onChange={(e) => setCfg({ ...cfg, [ch.key]: e.target.checked })}
                      />
                    </label>
                  );
                })}
              </div>

              <div className="grid gap-3 md:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-bold">
                    {tr('أرقام واتساب الإدارة لاستلام تنبيهات الحجز والدفعات (مفصولة بفاصلة)', 'Staff/Owner Alert WhatsApp Numbers (comma-separated)')}
                  </label>
                  <input
                    dir="ltr"
                    value={alertWaText}
                    onChange={(e) => setAlertWaText(e.target.value)}
                    placeholder="+967770000111, +967770000222"
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold">
                    {tr('عناوين البريد الإلكتروني لتنبيهات الإدارة', 'Staff/Owner Alert Email Addresses')}
                  </label>
                  <input
                    dir="ltr"
                    value={alertEmailText}
                    onChange={(e) => setAlertEmailText(e.target.value)}
                    placeholder="owner@venue.com, finance@venue.com"
                    className={`${inputCls} font-mono`}
                  />
                </div>
              </div>
            </SpotlightCard>

            <div className="grid gap-5 lg:grid-cols-3">
              {/* WhatsApp Config */}
              <SpotlightCard className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="flex items-center gap-2 text-sm font-bold">
                    <MessageSquare className="h-4 w-4 text-emerald-500" />
                    <span>{tr('واتساب الأعمال', 'WhatsApp Business')}</span>
                  </h3>
                  {cfg.has_whatsapp_token && (
                    <span className="rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-600 dark:text-emerald-300">
                      {cfg.whatsapp_access_token_masked}
                    </span>
                  )}
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold">{tr('المزود', 'Provider')}</label>
                  <select
                    value={cfg.whatsapp_provider}
                    onChange={(e) => setCfg({ ...cfg, whatsapp_provider: e.target.value })}
                    className={inputCls}
                  >
                    <option value="META_CLOUD_API">Meta WhatsApp Cloud API</option>
                    <option value="TWILIO_WHATSAPP">Twilio WhatsApp HTTP</option>
                    <option value="CUSTOM_WEBHOOK">Custom Webhook</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold">{tr('رقم واتساب المرسل للمنشأة', 'Venue Sender WhatsApp Number')}</label>
                  <input
                    dir="ltr"
                    type="tel"
                    inputMode="tel"
                    maxLength={16}
                    value={cfg.whatsapp_sender_number}
                    onChange={(e) => setCfg({ ...cfg, whatsapp_sender_number: sanitizePhoneInput(e.target.value) })}
                    placeholder="+967770001234"
                    className={`${inputCls} font-mono`}
                  />
                  {cfg.whatsapp_sender_number.trim().length > 0 && !validatePhoneClient(cfg.whatsapp_sender_number, locale).valid && (
                    <p className="mt-1 text-[10px] text-rose-500">{validatePhoneClient(cfg.whatsapp_sender_number, locale).error}</p>
                  )}
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold">{tr('معرّف رقم الهاتف Phone Number ID', 'Phone Number ID')}</label>
                  <input
                    dir="ltr"
                    value={cfg.whatsapp_phone_number_id}
                    onChange={(e) => setCfg({ ...cfg, whatsapp_phone_number_id: e.target.value })}
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold">{tr('معرّف حساب الأعمال WABA ID', 'Business Account ID')}</label>
                  <input
                    dir="ltr"
                    value={cfg.whatsapp_business_account_id}
                    onChange={(e) => setCfg({ ...cfg, whatsapp_business_account_id: e.target.value })}
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold">{tr('رابط API', 'API URL')}</label>
                  <input
                    dir="ltr"
                    value={cfg.whatsapp_api_url}
                    onChange={(e) => setCfg({ ...cfg, whatsapp_api_url: e.target.value })}
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold">{tr('تحديث رمز الوصول Access Token', 'Update Access Token')}</label>
                  <input
                    type="password"
                    dir="ltr"
                    value={waTokenInput}
                    onChange={(e) => setWaTokenInput(e.target.value)}
                    placeholder={cfg.has_whatsapp_token ? cfg.whatsapp_access_token_masked : 'EAAG...'}
                    className={`${inputCls} font-mono`}
                  />
                </div>
              </SpotlightCard>

              {/* SMS Config */}
              <SpotlightCard className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="flex items-center gap-2 text-sm font-bold">
                    <Smartphone className="h-4 w-4 text-sky-500" />
                    <span>{tr('بوابة الرسائل SMS', 'SMS Gateway')}</span>
                  </h3>
                  {cfg.has_sms_api_key && (
                    <span className="rounded bg-sky-500/15 px-2 py-0.5 font-mono text-[10px] font-bold text-sky-600 dark:text-sky-300">
                      {cfg.sms_api_key_masked}
                    </span>
                  )}
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold">{tr('مزود الخدمة', 'SMS Provider')}</label>
                  <select
                    value={cfg.sms_provider}
                    onChange={(e) => setCfg({ ...cfg, sms_provider: e.target.value })}
                    className={inputCls}
                  >
                    <option value="GENERIC_HTTP">Generic HTTP REST</option>
                    <option value="TWILIO_SMS">Twilio SMS</option>
                    <option value="UNIFONIC">Unifonic</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold">{tr('اسم المرسل Sender ID', 'SMS Sender ID')}</label>
                  <input
                    dir="ltr"
                    value={cfg.sms_sender_id}
                    onChange={(e) => setCfg({ ...cfg, sms_sender_id: e.target.value })}
                    placeholder="EventLedger"
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold">{tr('رابط بوابة SMS HTTP', 'SMS HTTP Endpoint')}</label>
                  <input
                    dir="ltr"
                    value={cfg.sms_api_url}
                    onChange={(e) => setCfg({ ...cfg, sms_api_url: e.target.value })}
                    placeholder="https://sms.provider.example/send"
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold">{tr('مفتاح API Key', 'SMS API Key')}</label>
                  <input
                    type="password"
                    dir="ltr"
                    value={smsKeyInput}
                    onChange={(e) => setSmsKeyInput(e.target.value)}
                    placeholder={cfg.has_sms_api_key ? cfg.sms_api_key_masked : 'sk_live_...'}
                    className={`${inputCls} font-mono`}
                  />
                </div>
              </SpotlightCard>

              {/* Email & SMTP Config */}
              <SpotlightCard className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="flex items-center gap-2 text-sm font-bold">
                    <Mail className="h-4 w-4 text-amber-500" />
                    <span>{tr('البريد الإلكتروني و SMTP', 'Email & SMTP')}</span>
                  </h3>
                  {(cfg.has_smtp_password || cfg.has_email_api_key) && (
                    <span className="rounded bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-600 dark:text-amber-300">
                      {cfg.has_smtp_password ? cfg.smtp_password_masked : cfg.email_api_key_masked}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold">{tr('المزود', 'Provider')}</label>
                    <select
                      value={cfg.email_provider}
                      onChange={(e) => setCfg({ ...cfg, email_provider: e.target.value })}
                      className={inputCls}
                    >
                      <option value="SMTP">SMTP Server</option>
                      <option value="HTTP_WEBHOOK">HTTP Email API</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold">{tr('بريد المرسل From', 'From Address')}</label>
                    <input
                      dir="ltr"
                      value={cfg.email_from_address}
                      onChange={(e) => setCfg({ ...cfg, email_from_address: e.target.value })}
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold">{tr('اسم المرسل (عربي)', 'From Name (AR)')}</label>
                    <input
                      value={cfg.email_from_name_ar}
                      onChange={(e) => setCfg({ ...cfg, email_from_name_ar: e.target.value })}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold">{tr('اسم المرسل (EN)', 'From Name (EN)')}</label>
                    <input
                      dir="ltr"
                      value={cfg.email_from_name_en}
                      onChange={(e) => setCfg({ ...cfg, email_from_name_en: e.target.value })}
                      className={inputCls}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <label className="mb-1 block text-[11px] font-semibold">{tr('خادم SMTP Host', 'SMTP Host')}</label>
                    <input
                      dir="ltr"
                      value={cfg.smtp_host}
                      onChange={(e) => setCfg({ ...cfg, smtp_host: e.target.value })}
                      placeholder="smtp.example.com"
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold">{tr('المنفذ', 'Port')}</label>
                    <input
                      type="number"
                      dir="ltr"
                      value={cfg.smtp_port}
                      onChange={(e) => setCfg({ ...cfg, smtp_port: Number(e.target.value) || 587 })}
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold">{tr('مستخدم SMTP', 'SMTP Username')}</label>
                    <input
                      dir="ltr"
                      value={cfg.smtp_username}
                      onChange={(e) => setCfg({ ...cfg, smtp_username: e.target.value })}
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold">{tr('كلمة مرور SMTP', 'SMTP Password')}</label>
                    <input
                      type="password"
                      dir="ltr"
                      value={smtpPassInput}
                      onChange={(e) => setSmtpPassInput(e.target.value)}
                      placeholder={cfg.has_smtp_password ? cfg.smtp_password_masked : '••••••'}
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                </div>
                <label className="flex items-center gap-2 text-xs font-semibold">
                  <input
                    type="checkbox"
                    checked={cfg.smtp_use_tls}
                    onChange={(e) => setCfg({ ...cfg, smtp_use_tls: e.target.checked })}
                  />
                  <span>{tr('استخدام STARTTLS الآمن', 'Use STARTTLS encryption')}</span>
                </label>
              </SpotlightCard>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busy}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-6 text-xs font-extrabold text-slate-950 shadow disabled:opacity-50"
              >
                {isBusy('save-comms') ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                <span>{tr('حفظ إعدادات القنوات', 'Save Gateway Settings')}</span>
              </button>
            </div>
          </form>
        )}

        {tab === 'TEMPLATES' && cfg && (
          <div className="space-y-5">
            <SpotlightCard className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold">{tr('التوقيعات الموحدة ومحفزات التشغيل التلقائي', 'Bilingual Signatures & Automated Triggers')}</h2>
                <button
                  type="button"
                  disabled={busy}
                  onClick={runRemindersNow}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 text-xs font-bold text-amber-600 dark:text-amber-300"
                >
                  {isBusy('run-reminders') ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                  <span>{tr('تشغيل فحص وتذكيرات الحجوزات المؤقتة والفعاليات الآن', 'Process Provisional Hold & Event Reminders Now')}</span>
                </button>
              </div>

              <div className="grid gap-3 md:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold">{tr('التوقيع العربي في نهاية الرسائل', 'Arabic Message Signature')}</label>
                  <input
                    value={cfg.signature_ar}
                    onChange={(e) => setCfg({ ...cfg, signature_ar: e.target.value })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold">{tr('التوقيع الإنجليزي في نهاية الرسائل', 'English Message Signature')}</label>
                  <input
                    dir="ltr"
                    value={cfg.signature_en}
                    onChange={(e) => setCfg({ ...cfg, signature_en: e.target.value })}
                    className={inputCls}
                  />
                </div>
              </div>

              <div className="grid gap-2 md:grid-cols-3">
                {TRIGGER_LABELS.map((tg) => (
                  <label
                    key={tg.key}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-slate-200 p-2.5 text-xs dark:border-slate-800"
                  >
                    <span>{tr(tg.ar, tg.en)}</span>
                    <input
                      type="checkbox"
                      checked={cfg.triggers_json?.[tg.key] !== false}
                      onChange={(e) =>
                        setCfg({
                          ...cfg,
                          triggers_json: { ...(cfg.triggers_json || {}), [tg.key]: e.target.checked },
                        })
                      }
                    />
                  </label>
                ))}
              </div>
            </SpotlightCard>

            <SpotlightCard className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold">{tr('قوالب الرسائل ثنائية اللغة', 'Bilingual Message Templates (AR / EN)')}</h2>
                  <p className="text-[11px] text-slate-500">
                    {tr(
                      'المتغيرات المتاحة: {client_name}, {venue_name}, {portal_url}, {event_code}, {hall_name}, {start_time}, {total_amount}, {currency}, {otp_code}, {contract_number}, {qr_token}',
                      'Placeholders: {client_name}, {venue_name}, {portal_url}, {event_code}, {hall_name}, {start_time}, {total_amount}, {currency}, {otp_code}, {contract_number}, {qr_token}'
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => saveSettings()}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-4 text-xs font-extrabold text-slate-950"
                >
                  {isBusy('save-comms') && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{tr('حفظ القوالب والمحفزات', 'Save Templates & Triggers')}</span>
                </button>
              </div>

              <div className="space-y-3">
                {Object.entries(cfg.templates_json || {}).map(([key, tpl]) => (
                  <div key={key} className="space-y-2 rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-800">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold">{tr(tpl.label_ar || key, tpl.label_en || key)}</span>
                      <span dir="ltr" className="rounded bg-slate-200 px-2 py-0.5 font-mono text-[10px] dark:bg-slate-800">
                        {key}
                      </span>
                    </div>
                    <div className="grid gap-3 md:grid-cols-2">
                      <div className="space-y-1.5">
                        <input
                          dir="rtl"
                          value={tpl.title_ar}
                          onChange={(e) => updateTemplateField(key, 'title_ar', e.target.value)}
                          placeholder="العنوان بالعربية"
                          className={inputCls}
                        />
                        <textarea
                          dir="rtl"
                          rows={2}
                          value={tpl.body_ar}
                          onChange={(e) => updateTemplateField(key, 'body_ar', e.target.value)}
                          className="w-full rounded-lg border border-slate-300 bg-white p-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <input
                          dir="ltr"
                          value={tpl.title_en}
                          onChange={(e) => updateTemplateField(key, 'title_en', e.target.value)}
                          placeholder="English Title"
                          className={inputCls}
                        />
                        <textarea
                          dir="ltr"
                          rows={2}
                          value={tpl.body_en}
                          onChange={(e) => updateTemplateField(key, 'body_en', e.target.value)}
                          className="w-full rounded-lg border border-slate-300 bg-white p-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </SpotlightCard>
          </div>
        )}

        {tab === 'LOGS' && (
          <div className="space-y-4">
            {logsSummary && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                {[
                  { label: tr('الإجمالي', 'Total'), val: logsSummary.total, cls: 'text-slate-900 dark:text-white' },
                  { label: tr('مرسلة فعلياً', 'Sent Live'), val: logsSummary.sent, cls: 'text-emerald-500' },
                  { label: tr('محاكاة آمنة', 'Simulated Fallback'), val: logsSummary.simulated_fallback, cls: 'text-amber-500' },
                  { label: tr('فاشلة', 'Failed'), val: logsSummary.failed, cls: 'text-rose-500' },
                  { label: tr('داخل التطبيق', 'In-App'), val: logsSummary.in_app, cls: 'text-sky-500' },
                ].map((k, idx) => (
                  <SpotlightCard key={idx} className="py-3">
                    <div className="text-[11px] text-slate-500">{k.label}</div>
                    <div className={`font-mono text-xl font-extrabold ${k.cls}`}>{k.val}</div>
                  </SpotlightCard>
                ))}
              </div>
            )}

            <SpotlightCard className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={channelFilter}
                  onChange={(e) => setChannelFilter(e.target.value)}
                  className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="ALL">{tr('كل القنوات', 'All Channels')}</option>
                  <option value="WHATSAPP">{tr('واتساب', 'WhatsApp')}</option>
                  <option value="SMS">{tr('رسائل نصية SMS', 'SMS')}</option>
                  <option value="EMAIL">{tr('البريد الإلكتروني', 'Email')}</option>
                  <option value="IN_APP">{tr('إشعارات داخلية', 'In-App')}</option>
                </select>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="ALL">{tr('كل الحالات', 'All Statuses')}</option>
                  <option value="SENT">{tr('تم الإرسال', 'Sent')}</option>
                  <option value="SIMULATED_FALLBACK">{tr('وضع المحاكاة', 'Simulated')}</option>
                  <option value="DELIVERED">{tr('تم التسليم', 'Delivered')}</option>
                  <option value="FAILED">{tr('فشل الإرسال', 'Failed')}</option>
                </select>
                <input
                  value={searchFilter}
                  onChange={(e) => setSearchFilter(e.target.value)}
                  placeholder={tr('بحث بالمستلم أو القالب أو المحتوى...', 'Search recipient, template, content...')}
                  className="min-h-[36px] flex-1 rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
                <button
                  type="button"
                  onClick={() => loadAll()}
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-300 px-3 text-xs font-semibold dark:border-slate-700"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>{tr('تحديث', 'Refresh')}</span>
                </button>
              </div>

              <ResponsiveDataList
                data={logs}
                locale={locale}
                mobileCardHeader={(r) => `${r.channel} · ${r.recipient_address || r.title}`}
                emptyMessageAr="لا توجد سجلات تواصل مطابقة."
                emptyMessageEn="No matching communication logs."
                columns={[
                  {
                    key: 'ch',
                    headerAr: 'القناة والمستلم',
                    headerEn: 'Channel & Recipient',
                    render: (r) => (
                      <div className="space-y-0.5 text-xs">
                        <div className="flex items-center gap-1.5">
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-white">
                            {commsChannelLabel(r.channel, locale)}
                          </span>
                          <span dir="ltr" className="font-mono font-bold">
                            {r.recipient_address || '-'}
                          </span>
                        </div>
                        {r.sender_address && (
                          <div dir="ltr" className="font-mono text-[10px] text-slate-500">
                            {tr('من:', 'From:')} {r.sender_address}
                          </div>
                        )}
                      </div>
                    ),
                  },
                  {
                    key: 'msg',
                    headerAr: 'القالب والمحتوى',
                    headerEn: 'Template & Message',
                    render: (r) => (
                      <div className="max-w-md space-y-0.5 text-xs">
                        <div className="font-bold">
                          {r.title}{' '}
                          {r.template_key && (
                            <span dir="ltr" className="font-mono text-[10px] text-amber-500">
                              [{r.template_key}]
                            </span>
                          )}
                        </div>
                        <div className="line-clamp-2 text-[11px] text-slate-500 dark:text-slate-400">{r.content}</div>
                        {r.error_detail && <div className="text-[10px] text-rose-500">{r.error_detail}</div>}
                      </div>
                    ),
                  },
                  {
                    key: 'st',
                    headerAr: 'الحالة والوقت',
                    headerEn: 'Delivery Status',
                    render: (r) => (
                      <div className="space-y-0.5 text-xs">
                        <span className={`inline-block rounded px-2 py-0.5 text-[10px] font-bold ${STATUS_BADGE[r.delivery_status] || 'bg-slate-500/15'}`}>
                          {commsStatusLabel(r.delivery_status, locale)}
                        </span>
                        <div className="text-[10px] text-slate-500">
                          <span dir="ltr" className="font-mono">{new Date(r.created_at).toLocaleString()}</span>
                          {r.retry_count > 0 ? ` · ${tr(`محاولات: ${r.retry_count}`, `retries: ${r.retry_count}`)}` : ''}
                        </div>
                      </div>
                    ),
                  },
                  {
                    key: 'act',
                    headerAr: 'إجراء',
                    headerEn: 'Action',
                    render: (r) => (
                      <div className="flex flex-wrap gap-1.5">
                        {r.channel !== 'IN_APP' && (
                          <button
                            type="button"
                            disabled={isBusy(`retry:${r.id}`)}
                            onClick={() => handleRetryLog(r.id)}
                            className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-[11px] font-semibold dark:border-slate-700"
                          >
                            <RefreshCw className="h-3 w-3" />
                            <span>{tr('إعادة إرسال', 'Retry')}</span>
                          </button>
                        )}
                        {r.whatsapp_url && (
                          <a
                            href={r.whatsapp_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-300"
                          >
                            <ExternalLink className="h-3 w-3" />
                            <span>wa.me</span>
                          </a>
                        )}
                      </div>
                    ),
                  },
                ]}
              />
            </SpotlightCard>
          </div>
        )}

        {tab === 'TEST' && (
          <SpotlightCard className="max-w-2xl space-y-4">
            <SpotlightHeading as="h2" className="text-lg">
              {tr('اختبار إرسال فوري عبر بوابات المنشأة', 'Live Gateway Test Dispatch')}
            </SpotlightHeading>
            <form onSubmit={handleTestSend} className="space-y-3 text-xs">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-bold">{tr('القناة', 'Channel')}</label>
                  <select
                    value={testForm.channel}
                    onChange={(e) => setTestForm({ ...testForm, channel: e.target.value as 'WHATSAPP' | 'SMS' | 'EMAIL' | 'IN_APP' })}
                    className={inputCls}
                  >
                    <option value="WHATSAPP">WhatsApp</option>
                    <option value="SMS">SMS</option>
                    <option value="EMAIL">Email</option>
                    <option value="IN_APP">In-App Notification</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-bold">{tr('المستلم (رقم جوال أو بريد)', 'Recipient (Phone or Email)')}</label>
                  <input
                    required
                    dir="ltr"
                    type={testForm.channel === 'EMAIL' ? 'email' : testForm.channel === 'WHATSAPP' || testForm.channel === 'SMS' ? 'tel' : 'text'}
                    inputMode={testForm.channel === 'WHATSAPP' || testForm.channel === 'SMS' ? 'tel' : undefined}
                    maxLength={testForm.channel === 'WHATSAPP' || testForm.channel === 'SMS' ? 16 : 160}
                    value={testForm.recipient}
                    onChange={(e) =>
                      setTestForm({
                        ...testForm,
                        recipient:
                          testForm.channel === 'WHATSAPP' || testForm.channel === 'SMS'
                            ? sanitizePhoneInput(e.target.value)
                            : e.target.value,
                      })
                    }
                    placeholder={testForm.channel === 'EMAIL' ? 'test@example.com' : '+967770000111'}
                    className={`${inputCls} font-mono`}
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-bold">{tr('نص رسالة الاختبار (اختياري)', 'Test Message Body (optional)')}</label>
                <textarea
                  rows={3}
                  value={testForm.message}
                  onChange={(e) => setTestForm({ ...testForm, message: e.target.value })}
                  placeholder={tr('اتركه فارغاً لاستخدام الرسالة الافتراضية الموثقة...', 'Leave empty to use default branded verification copy...')}
                  className="w-full rounded-lg border border-slate-300 bg-white p-2.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-5 font-extrabold text-slate-950 disabled:opacity-50"
              >
                {isBusy('test-send') ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                <span>{tr('إرسال رسالة الاختبار الآن', 'Send Test Message')}</span>
              </button>
            </form>

            {lastTestLog && (
              <div className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-950">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong>{tr('نتيجة الفحص:', 'Diagnostic Result:')}</strong>
                  <span className={`rounded px-2 py-0.5 text-[10px] font-bold ${STATUS_BADGE[lastTestLog.delivery_status] || ''}`}>
                    {commsStatusLabel(lastTestLog.delivery_status, locale)}
                  </span>
                </div>
                <div dir="ltr" className="font-mono text-[11px] text-slate-500">
                  From: {lastTestLog.sender_address || '-'} → To: {lastTestLog.recipient_address || '-'} · Ref: {lastTestLog.provider_message_id || '-'}
                </div>
                {lastTestLog.error_detail && <div className="text-rose-500">{lastTestLog.error_detail}</div>}
              </div>
            )}
          </SpotlightCard>
        )}
        <WorkspaceWebhooksDomainsPanel locale={locale} />
      </main>
      <MobileBottomNav persona="ERP_STAFF" locale={locale} />
    </div>
  );
}

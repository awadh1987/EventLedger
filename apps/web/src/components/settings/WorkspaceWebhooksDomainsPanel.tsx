'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Edit3,
  Globe,
  History,
  KeyRound,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unlink,
  Webhook,
  X,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';

interface WebhookItem {
  id: string;
  name: string;
  description: string;
  url: string;
  events: string[];
  maskedSecret: string;
  plainSecret?: string;
  isEnabled: boolean;
}

interface DeliveryItem {
  id: string;
  deliveryId: string;
  webhookId: string;
  eventType: string;
  responseStatus: number | null;
  latencyMs: number | null;
  errorMessage: string;
  attemptCount: number;
  status: string;
}

interface DomainItem {
  id: string;
  domain: string;
  verificationToken: string;
  status: string;
  sslStatus: string;
  dnsRecords: Array<{ type: string; host: string; value: string; ttl: string }>;
  nginxNote: string;
}

interface AuditItem {
  id: string;
  actorEmail: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string;
  createdAt: string | null;
}

const EL_EVENTS = [
  { id: 'booking.created', ar: 'إنشاء حجز', en: 'Booking Created' },
  { id: 'booking.confirmed', ar: 'تأكيد حجز', en: 'Booking Confirmed' },
  { id: 'booking.cancelled', ar: 'إلغاء حجز', en: 'Booking Cancelled' },
  { id: 'payment.received', ar: 'استلام دفعة', en: 'Payment Received' },
  { id: 'invoice.posted', ar: 'ترحيل فاتورة', en: 'Invoice Posted' },
  { id: 'guest.checked_in', ar: 'دخول ضيف (QR)', en: 'Guest Checked-In' },
];

export function WorkspaceWebhooksDomainsPanel({ locale }: { locale: string }) {
  const isAr = locale === 'ar';
  const tr = (ar: string, en: string) => (isAr ? ar : en);

  const [tab, setTab] = useState<'webhooks' | 'domains' | 'audit'>('webhooks');
  const [loading, setLoading] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [webhooks, setWebhooks] = useState<WebhookItem[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryItem[]>([]);
  const [domains, setDomains] = useState<DomainItem[]>([]);
  const [subdomain, setSubdomain] = useState('');
  const [auditLogs, setAuditLogs] = useState<AuditItem[]>([]);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>(['booking.created', 'payment.received']);
  const [isEnabled, setIsEnabled] = useState(true);
  const [savingWh, setSavingWh] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [oneTimeSecret, setOneTimeSecret] = useState<{ label: string; secret: string } | null>(null);
  const [rotateConfirm, setRotateConfirm] = useState<WebhookItem | null>(null);

  const [domainInput, setDomainInput] = useState('');
  const [linkingDom, setLinkingDom] = useState(false);
  const [verifyingDomId, setVerifyingDomId] = useState<string | null>(null);
  const [unlinkConfirm, setUnlinkConfirm] = useState<DomainItem | null>(null);

  const notify = (kind: 'ok' | 'err', text: string) => {
    setBanner({ kind, text });
    setTimeout(() => setBanner((p) => (p?.text === text ? null : p)), 4500);
  };

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [wRes, dRes, aRes] = await Promise.all([
        apiFetch<{ webhooks?: WebhookItem[]; deliveries?: DeliveryItem[] }>('/api/v1/workspace/webhooks'),
        apiFetch<{ subdomain?: string; domains?: DomainItem[] }>('/api/v1/workspace/domains'),
        apiFetch<{ logs?: AuditItem[] }>('/api/v1/workspace/audit-logs?limit=30'),
      ]);
      setBlocked(false);
      setWebhooks(Array.isArray(wRes.webhooks) ? wRes.webhooks : []);
      setDeliveries(Array.isArray(wRes.deliveries) ? wRes.deliveries : []);
      setDomains(Array.isArray(dRes.domains) ? dRes.domains : []);
      if (dRes.subdomain) setSubdomain(dRes.subdomain);
      setAuditLogs(Array.isArray(aRes.logs) ? aRes.logs : []);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('403') || msg.toLowerCase().includes('super admin') || msg.toLowerCase().includes('forbidden')) {
        setBlocked(true);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const copyText = (k: string, val: string) => {
    navigator.clipboard?.writeText(val).catch(() => {});
    setCopiedKey(k);
    setTimeout(() => setCopiedKey((p) => (p === k ? null : p)), 1800);
  };

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setDescription('');
    setUrl('');
    setEvents(['booking.created', 'payment.received']);
    setIsEnabled(true);
  };

  const handleSaveWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    setSavingWh(true);
    try {
      const endpoint = editingId ? `/api/v1/workspace/webhooks/${encodeURIComponent(editingId)}` : '/api/v1/workspace/webhooks';
      const data = await apiFetch<{ webhook?: WebhookItem }>(endpoint, {
        method: editingId ? 'PATCH' : 'POST',
        body: JSON.stringify({ name: name.trim(), description: description.trim(), url: url.trim(), events, isEnabled }),
      });
      if (!editingId && data.webhook?.plainSecret) {
        setOneTimeSecret({ label: data.webhook.name, secret: data.webhook.plainSecret });
      }
      notify('ok', editingId ? tr('تم تحديث الويب هوك بنجاح.', 'Webhook updated.') : tr('تم إنشاء الويب هوك وتوليد مفتاح HMAC-SHA256.', 'Webhook created with HMAC-SHA256 secret.'));
      resetForm();
      await loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : tr('تعذر الحفظ', 'Failed to save'));
    } finally {
      setSavingWh(false);
    }
  };

  const handleRotate = async (wh: WebhookItem) => {
    setRotateConfirm(null);
    try {
      const data = await apiFetch<{ webhook?: WebhookItem }>(`/api/v1/workspace/webhooks/${encodeURIComponent(wh.id)}/rotate`, { method: 'POST' });
      if (data.webhook?.plainSecret) setOneTimeSecret({ label: wh.name, secret: data.webhook.plainSecret });
      notify('ok', tr('تم تدوير المفتاح السري — انسخه الآن.', 'Signing secret rotated — copy it now.'));
      await loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Rotate failed');
    }
  };

  const handleTest = async (wh: WebhookItem) => {
    setTestingId(wh.id);
    try {
      const data = await apiFetch<{ delivered?: boolean; delivery?: DeliveryItem }>(`/api/v1/workspace/webhooks/${encodeURIComponent(wh.id)}/test`, { method: 'POST' });
      notify(data.delivered ? 'ok' : 'err', data.delivered ? `HTTP ${data.delivery?.responseStatus} · ${data.delivery?.latencyMs}ms` : data.delivery?.errorMessage || 'Test failed');
      await loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Test failed');
    } finally {
      setTestingId(null);
    }
  };

  const handleRetry = async (d: DeliveryItem) => {
    setRetryingId(d.id);
    try {
      const data = await apiFetch<{ delivered?: boolean; delivery?: DeliveryItem }>(
        `/api/v1/workspace/webhooks/${encodeURIComponent(d.webhookId)}/deliveries/${encodeURIComponent(d.deliveryId)}/retry`,
        { method: 'POST' }
      );
      notify(data.delivered ? 'ok' : 'err', data.delivered ? tr('نجحت إعادة المحاولة', 'Retry succeeded') : data.delivery?.errorMessage || 'Retry failed');
      await loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Retry failed');
    } finally {
      setRetryingId(null);
    }
  };

  const handleLinkDomain = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!domainInput.trim()) return;
    setLinkingDom(true);
    try {
      await apiFetch('/api/v1/workspace/domains', {
        method: 'POST',
        body: JSON.stringify({ domain: domainInput.trim() }),
      });
      setDomainInput('');
      notify('ok', tr('تم ربط النطاق المخصص بنجاح. أضف سجلات DNS ثم اضغط فحص.', 'Custom domain linked. Configure DNS records below and click Verify.'));
      await loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Link failed');
    } finally {
      setLinkingDom(false);
    }
  };

  const handleVerifyDomain = async (dom: DomainItem) => {
    setVerifyingDomId(dom.id);
    try {
      const data = await apiFetch<{ verified?: boolean; note?: string }>(`/api/v1/workspace/domains/${encodeURIComponent(dom.id)}/verify`, { method: 'POST' });
      notify(data.verified ? 'ok' : 'err', data.note || 'Checked');
      await loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Verify failed');
    } finally {
      setVerifyingDomId(null);
    }
  };

  const handleUnlinkDomain = async (dom: DomainItem) => {
    setUnlinkConfirm(null);
    try {
      await apiFetch(`/api/v1/workspace/domains/${encodeURIComponent(dom.id)}`, { method: 'DELETE' });
      notify('ok', tr('تم فك ربط النطاق المخصص بأمان.', 'Custom domain safely unlinked.'));
      await loadAll();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Unlink failed');
    }
  };

  return (
    <section dir={isAr ? 'rtl' : 'ltr'} className="mt-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <Webhook className="w-4 h-4 text-[var(--brand-primary,#D4AF37)]" />
          <div>
            <h3 className="text-sm font-black">{tr('إدارة الويب هوك والنطاق المخصص لمساحة العمل', 'Workspace Webhooks & Custom Domain Link/Unlink')}</h3>
            <p className="text-[11px] text-slate-500">{tr('توقيع HMAC-SHA256، حماية SSRF، التحقق من DNS، وعزل صارم عن المدير العام للمنصة.', 'HMAC-SHA256 signing, SSRF guardrails, DNS verification, and strict Super Admin isolation.')}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" onClick={() => setTab('webhooks')} className={`px-3 py-1.5 rounded-lg font-bold inline-flex items-center gap-1 ${tab === 'webhooks' ? 'bg-[var(--brand-primary,#D4AF37)] text-slate-950' : 'border border-slate-300 dark:border-slate-700'}`}>
            <Webhook className="w-3.5 h-3.5" /><span>{tr(`الويب هوك (${webhooks.length})`, `Webhooks (${webhooks.length})`)}</span>
          </button>
          <button type="button" onClick={() => setTab('domains')} className={`px-3 py-1.5 rounded-lg font-bold inline-flex items-center gap-1 ${tab === 'domains' ? 'bg-[var(--brand-primary,#D4AF37)] text-slate-950' : 'border border-slate-300 dark:border-slate-700'}`}>
            <Globe className="w-3.5 h-3.5" /><span>{tr(`النطاق المخصص (${domains.length})`, `Custom Domain (${domains.length})`)}</span>
          </button>
          <button type="button" onClick={() => setTab('audit')} className={`px-3 py-1.5 rounded-lg font-bold inline-flex items-center gap-1 ${tab === 'audit' ? 'bg-[var(--brand-primary,#D4AF37)] text-slate-950' : 'border border-slate-300 dark:border-slate-700'}`}>
            <History className="w-3.5 h-3.5" /><span>{tr(`التدقيق (${auditLogs.length})`, `Audit (${auditLogs.length})`)}</span>
          </button>
          <button type="button" onClick={() => void loadAll()} disabled={loading} className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {banner && (
        <div className={`rounded-xl px-3.5 py-2.5 font-bold border ${banner.kind === 'ok' ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200' : 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-200'}`}>
          {banner.text}
        </div>
      )}

      {blocked ? (
        <div className="rounded-xl border border-amber-400 bg-amber-50 dark:bg-amber-950/30 p-4 flex items-start gap-2.5 text-amber-900 dark:text-amber-200">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          <p dir="auto" style={{ unicodeBidi: 'plaintext' }}>
            {tr('عزل صارم مفعّل: لا يملك المدير العام للمنصة صلاحية الوصول إلى نقاط الويب هوك أو أسرار أو نطاقات مساحات العمل.', 'Strict isolation enforced: Platform Super Admin cannot access isolated workspace webhooks, secrets, or custom domain bindings.')}
          </p>
        </div>
      ) : (
        <>
          {oneTimeSecret && (
            <div className="rounded-xl border-2 border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 p-3.5 space-y-2">
              <div className="flex items-center justify-between font-bold text-emerald-900 dark:text-emerald-200">
                <span>{tr(`مفتاح HMAC-SHA256 السري (مرة واحدة) — ${oneTimeSecret.label}`, `One-Time HMAC-SHA256 Secret — ${oneTimeSecret.label}`)}</span>
                <button type="button" onClick={() => setOneTimeSecret(null)}><X className="w-3.5 h-3.5" /></button>
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-2.5 py-1.5 rounded bg-white dark:bg-slate-950 font-mono text-[11px] break-all">{oneTimeSecret.secret}</code>
                <button type="button" onClick={() => copyText('sec', oneTimeSecret.secret)} className="px-3 py-1.5 rounded bg-emerald-700 text-white font-bold inline-flex items-center gap-1">
                  {copiedKey === 'sec' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedKey === 'sec' ? tr('تم', 'Copied') : tr('نسخ', 'Copy')}</span>
                </button>
              </div>
            </div>
          )}

          {tab === 'webhooks' && (
            <div className="space-y-4">
              <form onSubmit={handleSaveWebhook} className="grid grid-cols-1 md:grid-cols-12 gap-3 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
                <div className="md:col-span-4">
                  <label className="block font-bold mb-1">{tr('الاسم', 'Name')}</label>
                  <input type="text" dir="auto" required value={name} onChange={(e) => setName(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
                </div>
                <div className="md:col-span-5">
                  <label className="block font-bold mb-1">{tr('رابط الاستقبال (HTTPS)', 'Target URL (Public HTTPS)')}</label>
                  <input type="url" dir="ltr" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://hooks.example.com/events" className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
                </div>
                <div className="md:col-span-3">
                  <label className="block font-bold mb-1">{tr('الوصف', 'Description')}</label>
                  <input type="text" dir="auto" value={description} onChange={(e) => setDescription(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
                </div>
                <div className="md:col-span-12 flex flex-wrap gap-1.5">
                  {EL_EVENTS.map((ev) => {
                    const on = events.includes(ev.id);
                    return (
                      <button key={ev.id} type="button" onClick={() => setEvents((p) => (p.includes(ev.id) ? p.filter((x) => x !== ev.id) : [...p, ev.id]))} className={`px-2 py-1 rounded border text-[11px] font-bold ${on ? 'border-amber-500 bg-amber-500/20 text-amber-700 dark:text-amber-300' : 'border-slate-300 dark:border-slate-700'}`}>
                        {tr(ev.ar, ev.en)}
                      </button>
                    );
                  })}
                </div>
                <div className="md:col-span-12 flex items-center justify-between">
                  <label className="inline-flex items-center gap-2"><input type="checkbox" checked={isEnabled} onChange={(e) => setIsEnabled(e.target.checked)} /><span>{tr('مفعّل', 'Enabled')}</span></label>
                  <div className="flex gap-2">
                    {editingId && <button type="button" onClick={resetForm} className="px-3 py-1.5 rounded-lg border font-bold">{tr('إلغاء', 'Cancel')}</button>}
                    <button type="submit" disabled={savingWh} className="px-4 py-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] text-slate-950 font-black inline-flex items-center gap-1">
                      {savingWh ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : editingId ? <ShieldCheck className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                      <span>{editingId ? tr('حفظ', 'Update') : tr('إضافة ويب هوك', 'Add Webhook')}</span>
                    </button>
                  </div>
                </div>
              </form>

              <div className="space-y-2">
                {webhooks.map((wh) => (
                  <div key={wh.id} className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="font-bold">{wh.name}</div>
                        <div className="font-mono text-[11px] text-slate-500 break-all">{wh.url}</div>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        <button type="button" disabled={testingId === wh.id} onClick={() => void handleTest(wh)} className="px-2.5 py-1 rounded bg-[var(--brand-primary,#D4AF37)] text-slate-950 font-bold inline-flex items-center gap-1"><Send className="w-3 h-3" /><span>{tr('اختبار', 'Test')}</span></button>
                        <button type="button" onClick={() => setRotateConfirm(wh)} className="px-2 py-1 rounded border font-bold inline-flex items-center gap-1"><KeyRound className="w-3 h-3" /><span>{tr('تدوير', 'Rotate')}</span></button>
                        <button type="button" onClick={() => { setEditingId(wh.id); setName(wh.name); setDescription(wh.description); setUrl(wh.url); setEvents(wh.events); setIsEnabled(wh.isEnabled); }} className="p-1.5 rounded border"><Edit3 className="w-3 h-3" /></button>
                        <button type="button" onClick={async () => { await apiFetch(`/api/v1/workspace/webhooks/${encodeURIComponent(wh.id)}`, { method: 'DELETE' }); await loadAll(); }} className="p-1.5 rounded border border-rose-300 text-rose-600"><Trash2 className="w-3 h-3" /></button>
                      </div>
                    </div>
                    <div className="text-[11px] text-slate-500">{tr('المفتاح:', 'Secret:')} <code className="font-mono">{wh.maskedSecret}</code></div>
                  </div>
                ))}
              </div>

              {deliveries.length > 0 && (
                <div className="space-y-2">
                  <div className="font-bold flex items-center gap-1"><Clock className="w-3.5 h-3.5 text-amber-500" /><span>{tr('آخر التسليمات', 'Recent Deliveries')}</span></div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-[11px]">
                      <tbody>
                        {deliveries.slice(0, 8).map((d) => (
                          <tr key={d.id} className="border-t border-slate-200 dark:border-slate-800">
                            <td className="py-1.5 font-mono">{d.eventType}</td>
                            <td className="py-1.5">{d.responseStatus ? `HTTP ${d.responseStatus}` : d.status}</td>
                            <td className="py-1.5 font-mono">{d.latencyMs !== null ? `${d.latencyMs}ms` : '—'}</td>
                            <td className="py-1.5 text-rose-500 truncate max-w-[140px]">{d.errorMessage || '—'}</td>
                            <td className="py-1.5 text-end">
                              <button type="button" disabled={retryingId === d.id} onClick={() => void handleRetry(d)} className="px-2 py-0.5 rounded border inline-flex items-center gap-1 font-bold">
                                <RotateCcw className={`w-3 h-3 ${retryingId === d.id ? 'animate-spin' : ''}`} /><span>{tr('إعادة', 'Retry')}</span>
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'domains' && (
            <div className="space-y-4">
              {subdomain && (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <span className="text-slate-500">{tr('النطاق الفرعي المحمي الافتراضي:', 'Protected Default Subdomain:')}</span>{' '}
                  <code className="font-mono font-bold text-amber-600 dark:text-amber-400">{subdomain}</code>
                </div>
              )}
              <form onSubmit={handleLinkDomain} className="flex flex-wrap gap-2">
                <input type="text" dir="ltr" value={domainInput} onChange={(e) => setDomainInput(e.target.value)} placeholder="hall.yourdomain.com" className="flex-1 min-w-[200px] px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" />
                <button type="submit" disabled={linkingDom || !domainInput.trim()} className="px-4 py-2 rounded-lg bg-[var(--brand-primary,#D4AF37)] text-slate-950 font-black inline-flex items-center gap-1.5 disabled:opacity-60">
                  {linkingDom ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />}
                  <span>{tr('ربط النطاق المخصص', 'Link Custom Domain')}</span>
                </button>
              </form>
              <div className="space-y-3">
                {domains.map((dom) => (
                  <div key={dom.id} className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <code className="font-mono font-bold">{dom.domain}</code>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300">{dom.status} · {dom.sslStatus}</span>
                      </div>
                      <div className="flex gap-1.5">
                        <button type="button" disabled={verifyingDomId === dom.id} onClick={() => void handleVerifyDomain(dom)} className="px-2.5 py-1 rounded border border-amber-500 text-amber-700 dark:text-amber-300 font-bold inline-flex items-center gap-1">
                          {verifyingDomId === dom.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <CheckCircle2 className="w-3 h-3" />}
                          <span>{tr('فحص DNS', 'Verify DNS')}</span>
                        </button>
                        <button type="button" onClick={() => setUnlinkConfirm(dom)} className="px-2.5 py-1 rounded border border-rose-300 text-rose-600 font-bold inline-flex items-center gap-1">
                          <Unlink className="w-3 h-3" /><span>{tr('فك الربط', 'Unlink')}</span>
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2" dir="ltr">
                      {dom.dnsRecords.map((rec) => (
                        <div key={`${dom.id}_${rec.type}`} className="p-2 rounded bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-[10px] font-bold text-amber-600">{rec.type} · {rec.host}</div>
                            <div className="font-mono text-[10px] truncate">{rec.value}</div>
                          </div>
                          <button type="button" onClick={() => copyText(`${dom.id}_${rec.type}`, rec.value)} className="p-1 rounded border shrink-0">
                            {copiedKey === `${dom.id}_${rec.type}` ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                          </button>
                        </div>
                      ))}
                    </div>
                    <p className="text-[11px] text-slate-500">{dom.nginxNote}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'audit' && (
            <div className="overflow-x-auto">
              <table className="w-full text-[11px]">
                <tbody>
                  {auditLogs.map((l) => (
                    <tr key={l.id} className="border-t border-slate-200 dark:border-slate-800">
                      <td className="py-1.5 font-mono text-slate-500">{l.createdAt ? new Date(l.createdAt).toLocaleString() : '—'}</td>
                      <td className="py-1.5 font-mono font-bold text-amber-600 dark:text-amber-400">{l.action}</td>
                      <td className="py-1.5">{l.actorEmail} ({l.actorRole})</td>
                      <td className="py-1.5 font-mono text-slate-500">{l.resourceType}:{l.resourceId}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {rotateConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border p-5 space-y-4 shadow-2xl">
            <div className="flex items-center gap-2 font-bold text-sm"><AlertTriangle className="w-4 h-4 text-amber-500" /><span>{tr('تأكيد تدوير المفتاح', 'Confirm Secret Rotation')}</span></div>
            <p>{tr(`سيتم إلغاء المفتاح السابق لنقطة "${rotateConfirm.name}" فوراً.`, `Rotating secret for "${rotateConfirm.name}" immediately invalidates the old secret.`)}</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRotateConfirm(null)} className="px-3 py-1.5 rounded-lg border font-bold">{tr('إلغاء', 'Cancel')}</button>
              <button type="button" onClick={() => void handleRotate(rotateConfirm)} className="px-3 py-1.5 rounded-lg bg-amber-500 text-slate-950 font-black">{tr('تدوير', 'Rotate')}</button>
            </div>
          </div>
        </div>
      )}

      {unlinkConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border p-5 space-y-4 shadow-2xl">
            <div className="flex items-center gap-2 font-bold text-sm"><Unlink className="w-4 h-4 text-rose-500" /><span>{tr('تأكيد فك ربط النطاق', 'Confirm Unlink Domain')}</span></div>
            <p>{tr(`فك ربط "${unlinkConfirm.domain}" والعودة إلى النطاق الفرعي المحمي بأمان.`, `Detach "${unlinkConfirm.domain}" and fall back to your protected subdomain.`)}</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setUnlinkConfirm(null)} className="px-3 py-1.5 rounded-lg border font-bold">{tr('إلغاء', 'Cancel')}</button>
              <button type="button" onClick={() => void handleUnlinkDomain(unlinkConfirm)} className="px-3 py-1.5 rounded-lg bg-rose-600 text-white font-bold">{tr('فك الربط', 'Unlink')}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

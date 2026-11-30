'use client';

import React, { useState } from 'react';
import { ArrowLeft, ArrowRight, Globe, Server } from 'lucide-react';
import { apiFetch, getApiOrigin, getNativeWorkspace, setNativeWorkspace } from '@/lib/api';
import { SpotlightCard, SpotlightHeading } from '@/components/ui/spotlight-elements';
import type { PublicTenant } from '@/lib/types';

export function WorkspaceConnectScreen({
  locale = 'ar',
  onConnected,
  onCancel,
}: {
  locale?: 'ar' | 'en';
  onConnected?: (cfg: { slug: string; apiOrigin: string }) => void;
  onCancel?: () => void;
}) {
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);
  const BackIcon = isRtl ? ArrowRight : ArrowLeft;
  const rootDomain = (process.env.NEXT_PUBLIC_ROOT_DOMAIN || 'events-ye.services').split(':')[0];
  const existing = typeof window !== 'undefined' ? getNativeWorkspace() : null;
  const currentOrigin = typeof window !== 'undefined' ? getApiOrigin() : `https://${rootDomain}`;
  const [slug, setSlug] = useState(existing?.slug || '');
  const [mode, setMode] = useState<'CLOUD' | 'LAN'>(existing?.apiOrigin?.startsWith('http://') ? 'LAN' : 'CLOUD');
  const [lanIp, setLanIp] = useState(existing?.apiOrigin?.startsWith('http://') ? existing.apiOrigin : '');
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setTesting(true);
    const rawSlug = slug.trim().toLowerCase();
    const tenantMatch = rawSlug.match(/\/t\/([a-z0-9_-]+)/);
    const extractedSlug = rawSlug
      ? tenantMatch
        ? tenantMatch[1]
        : rawSlug
            .replace(/^https?:\/\//, '')
            .split(/[/?#]/)[0]
            .split('.')[0]
            .replace(/[^a-z0-9_-]/g, '')
      : '';
    const cleanSlug = extractedSlug || rawSlug.replace(/[^a-z0-9_-]/g, '');
    const cleanLan = lanIp.trim().replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '');
    if (mode === 'LAN' && !cleanLan) {
      setTesting(false);
      setError(tr('يرجى إدخال عنوان الخادم المحلي (LAN URL).', 'Please enter a valid Local LAN server URL.'));
      return;
    }
    const apiOrigin = mode === 'CLOUD' ? (cleanSlug ? `https://${cleanSlug}.${rootDomain}` : `https://${rootDomain}`) : cleanLan;

    try {
      await apiFetch<{ status: string }>('/health', { originOverride: apiOrigin, skipAuth: true });
      if (cleanSlug) {
        await apiFetch<PublicTenant>('/api/v1/public/tenant', {
          originOverride: apiOrigin,
          slugOverride: cleanSlug,
          skipAuth: true,
        });
        setNativeWorkspace({ slug: cleanSlug, apiOrigin });
        if (typeof window !== 'undefined') localStorage.setItem('eventledger_api_base_url', apiOrigin);
      } else {
        setNativeWorkspace(null);
        if (typeof window !== 'undefined') localStorage.setItem('eventledger_api_base_url', apiOrigin);
      }
      onConnected?.({ slug: cleanSlug, apiOrigin });
    } catch (err) {
      setError(
        tr(
          `تعذر الاتصال بالخادم (${err instanceof Error ? err.message : 'خطأ شبكة'}).`,
          `Failed to connect (${err instanceof Error ? err.message : 'network error'}).`
        )
      );
    } finally {
      setTesting(false);
    }
  };

  const handleUseOfficialCloud = () => {
    const cloudOrigin = `https://${rootDomain}`;
    setNativeWorkspace(null);
    if (typeof window !== 'undefined') {
      localStorage.removeItem('eventledger_api_base_url');
    }
    onConnected?.({ slug: '', apiOrigin: cloudOrigin });
  };

  return (
    <div dir={isRtl ? 'rtl' : 'ltr'} className="flex min-h-screen items-center justify-center bg-slate-950 p-4 text-slate-100">
      <SpotlightCard className="w-full max-w-md space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-1">
            <SpotlightHeading as="h2" className="flex items-center gap-2 text-lg sm:text-xl">
              <Server className="h-5 w-5 text-[var(--brand-primary,#D4AF37)]" />
              <span>{tr('إعدادات الخادم والشبكة المحلية (LAN)', 'Server & LAN Connection Settings')}</span>
            </SpotlightHeading>
            <p className="text-xs text-slate-400">
              {tr(
                `الخادم النشط حالياً: ${currentOrigin}. يعمل التطبيق افتراضياً عبر السحابة الرسمية events-ye.services دون الحاجة لتعديل الإعدادات.`,
                `Current server: ${currentOrigin}. By default, EventLedger connects to official cloud events-ye.services automatically.`
              )}
            </p>
          </div>
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-slate-700 px-2.5 text-xs font-semibold text-slate-200 hover:border-[var(--brand-primary,#D4AF37)]"
            >
              <BackIcon className="h-3.5 w-3.5" />
              <span>{tr('رجوع', 'Back')}</span>
            </button>
          )}
        </div>
        <form onSubmit={handleConnect} className="space-y-3">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setMode('CLOUD')}
              className={`min-h-[44px] flex-1 rounded-lg border py-2 text-xs font-semibold ${
                mode === 'CLOUD'
                  ? 'border-[var(--brand-primary,#D4AF37)] bg-[var(--brand-primary,#D4AF37)]/15 text-[var(--brand-primary,#D4AF37)]'
                  : 'border-slate-700 bg-slate-900 text-slate-200'
              }`}
            >
              {tr('السحابة الرسمية (Cloud)', 'Official Cloud')}
            </button>
            <button
              type="button"
              onClick={() => setMode('LAN')}
              className={`min-h-[44px] flex-1 rounded-lg border py-2 text-xs font-semibold ${
                mode === 'LAN'
                  ? 'border-[var(--brand-primary,#D4AF37)] bg-[var(--brand-primary,#D4AF37)]/15 text-[var(--brand-primary,#D4AF37)]'
                  : 'border-slate-700 bg-slate-900 text-slate-200'
              }`}
            >
              {tr('خادم شبكة محلية (LAN)', 'Local LAN Server')}
            </button>
          </div>
          {mode === 'LAN' && (
            <div>
              <label className="mb-1 block text-xs text-slate-400">{tr('رابط الخادم المحلي', 'Local LAN Server URL')}</label>
              <input
                dir="ltr"
                value={lanIp}
                onChange={(e) => setLanIp(e.target.value)}
                placeholder="http://192.168.1.50:8100"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs"
              />
            </div>
          )}
          <div>
            <label className="mb-1 block text-xs text-slate-400">
              {tr('تخصيص معرف قاعة (اختياري)', 'Pin Specific Venue Slug (optional)')}
            </label>
            <input
              dir="ltr"
              value={slug}
              onChange={(e) => {
                const v = e.target.value;
                const m = v.toLowerCase().match(/\/t\/([a-z0-9_-]+)/);
                setSlug(m ? m[1] : v);
              }}
              placeholder={tr('اتركه فارغاً للدخول التلقائي', 'Leave blank for auto-resolve')}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
          {error && <p className="rounded-lg bg-red-950/60 p-2 text-xs text-red-300">{error}</p>}
          <button
            type="submit"
            disabled={testing}
            className="min-h-[44px] w-full rounded-lg bg-[var(--brand-primary,#D4AF37)] py-2.5 text-sm font-bold text-slate-950 disabled:opacity-60"
          >
            {testing ? tr('جارٍ الفحص...', 'Testing connection...') : tr('حفظ والاتصال بالخادم', 'Save & Test Connection')}
          </button>
        </form>
        <button
          type="button"
          onClick={handleUseOfficialCloud}
          className="flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg border border-slate-700 px-3 text-xs font-semibold text-slate-300 hover:border-[var(--brand-primary,#D4AF37)] hover:text-white"
        >
          <Globe className="h-3.5 w-3.5 text-[var(--brand-primary,#D4AF37)]" />
          <span>{tr(`استعادة السحابة الافتراضية (${rootDomain})`, `Reset to Official Cloud (${rootDomain})`)}</span>
        </button>
      </SpotlightCard>
    </div>
  );
}

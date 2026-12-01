'use client';

import React, { useEffect, useState } from 'react';
import { Check, Copy, Download, Laptop, ShieldCheck, Smartphone } from 'lucide-react';
import { SpotlightCard, SpotlightHeading } from '@/components/ui/spotlight-elements';
import { apiFetch, getApiBaseUrl, isNativeBuild } from '@/lib/api';

interface ArtifactMeta {
  platform: string;
  filename: string;
  version: string;
  size_bytes: number;
  sha256: string;
  url: string;
  download_url: string;
  tenant_download_url?: string;
}

interface ReleasesPayload {
  product?: string;
  version?: string;
  built_at?: string;
  artifacts?: {
    windows?: ArtifactMeta;
    android?: ArtifactMeta;
  };
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

export function NativeAppDownloadsSection({
  locale = 'ar',
  mode = 'PLATFORM',
  tenantSlug,
  tenantName,
}: {
  locale?: 'ar' | 'en';
  mode?: 'PLATFORM' | 'TENANT_ERP' | 'TENANT_CLIENT' | 'TENANT_LANDING';
  tenantSlug?: string | null;
  tenantName?: string | null;
}) {
  const isNativeRuntime =
    isNativeBuild() ||
    (typeof window !== 'undefined' &&
      Boolean(
        (window as unknown as { __TAURI_INTERNALS__?: unknown; Capacitor?: unknown }).__TAURI_INTERNALS__ ||
          (window as unknown as { __TAURI_INTERNALS__?: unknown; Capacitor?: unknown }).Capacitor
      ));
  if (isNativeRuntime) return null;

  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);
  const cleanSlug = (tenantSlug || '').trim().toLowerCase();

  const [releases, setReleases] = useState<ReleasesPayload | null>(null);
  const [copiedSha, setCopiedSha] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const qs = cleanSlug ? `?tenant_slug=${encodeURIComponent(cleanSlug)}` : '';
    apiFetch<ReleasesPayload>(`/api/v1/public/releases${qs}`, { skipAuth: true }, cleanSlug || undefined)
      .then((res) => {
        if (alive) setReleases(res);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [cleanSlug]);

  const apiBase = getApiBaseUrl().replace(/\/+$/, '');
  const slugQuery = cleanSlug ? `?tenant_slug=${encodeURIComponent(cleanSlug)}` : '';

  const winMeta = releases?.artifacts?.windows;
  const andMeta = releases?.artifacts?.android;
  const version = releases?.version || winMeta?.version || andMeta?.version || '3.0.0';

  const winVer = winMeta?.sha256 ? `${slugQuery ? '&' : '?'}v=${winMeta.sha256.slice(0, 12)}` : '';
  const andVer = andMeta?.sha256 ? `${slugQuery ? '&' : '?'}v=${andMeta.sha256.slice(0, 12)}` : '';
  const winHref = `${apiBase}/public/releases/download/windows${slugQuery}${winVer}`;
  const andHref = `${apiBase}/public/releases/download/android${slugQuery}${andVer}`;

  const copyChecksum = async (key: string, sha?: string) => {
    if (!sha) return;
    try {
      await navigator.clipboard.writeText(sha);
      setCopiedSha(key);
      window.setTimeout(() => setCopiedSha(null), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  if (mode === 'TENANT_CLIENT') {
    return (
      <section aria-label={tr('تطبيق الجوال للعملاء', 'Client Mobile App')} className="space-y-4">
        <SpotlightCard
          id="tenant-download-android"
          className="scroll-mt-20 flex flex-col justify-between gap-4 border-[var(--brand-primary,#D4AF37)]/30 text-start sm:flex-row sm:items-center"
        >
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--brand-primary,#D4AF37)]/15 text-[var(--brand-primary,#D4AF37)]">
                <Smartphone className="h-5 w-5" />
              </span>
              <SpotlightHeading as="h3" className="text-base sm:text-lg">
                {tenantName
                  ? tr(`تطبيق أندرويد لبوابة عملاء ${tenantName} (Android .apk)`, `${tenantName} Mobile Companion App (Android .apk)`)
                  : tr('تطبيق أندرويد لبوابة العملاء وتصاريح QR (Android .apk)', 'EventLedger Android Companion App (.apk)')}
              </SpotlightHeading>
            </div>
            <p className="max-w-2xl text-xs text-slate-600 dark:text-slate-400">
              {tr(
                'تابع حجوزاتك، ارفع إيصالات التحويل، صمّم مخطط القاعة، واستعرض بطاقات دخول الضيوف QR مباشرة من جوالك.',
                'Track bookings, upload transfer receipts, manage seating layouts, and present VIP QR gate passes right from Android.'
              )}
            </p>
            {andMeta?.sha256 && (
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1 font-mono">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                  v{version} · {formatBytes(andMeta.size_bytes)} · SHA-256: {andMeta.sha256.slice(0, 12)}…
                </span>
                <button
                  type="button"
                  onClick={() => copyChecksum('android-client', andMeta.sha256)}
                  className="inline-flex items-center gap-1 rounded border border-slate-300 px-1.5 py-0.5 text-[10px] hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700"
                >
                  {copiedSha === 'android-client' ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                  <span>{copiedSha === 'android-client' ? tr('تم النسخ', 'Copied') : tr('نسخ SHA-256', 'Copy SHA-256')}</span>
                </button>
              </div>
            )}
          </div>
          <div className="flex shrink-0 flex-col items-start gap-1.5 sm:items-end">
            <a
              href={andHref}
              download={andMeta?.filename || `EventLedger-${cleanSlug || 'Mobile'}-${version}.apk`}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-5 py-2.5 text-xs font-bold text-slate-950 shadow transition hover:opacity-90"
            >
              <Download className="h-4 w-4" />
              <span>{tr('تحميل تطبيق أندرويد (.apk)', 'Download Android .apk')}</span>
            </a>
            <span dir="ltr" className="font-mono text-[10px] text-slate-500">
              Capacitor 6 · Android 10+ {cleanSlug ? `· /t/${cleanSlug}` : ''}
            </span>
            <p className="max-w-[230px] text-[10px] text-amber-600 dark:text-amber-300 sm:text-end">
              {tr(
                'ملاحظة: إذا ظهرت رسالة الحزمة غير صالحة بسبب نسخة تجريبية سابقة، احذف النسخة القديمة أولاً ثم ثبّت الجديدة.',
                'Note: If Android reports an invalid package due to a previous preview build, uninstall the old APK once first.'
              )}
            </p>
          </div>
        </SpotlightCard>
      </section>
    );
  }

  return (
    <section
      aria-label={
        mode === 'TENANT_ERP'
          ? tr('تطبيقات سطح المكتب والجوال للمنشأة', 'Workspace Desktop & Mobile Apps')
          : mode === 'TENANT_LANDING'
            ? tr('تطبيقات القاعة للأندرويد والويندوز', 'Venue Android & Windows Apps')
            : tr('حزم التطبيقات الأصلية لمنصة إيفنت ليدجر', 'EventLedger Native App Releases')
      }
      className="space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-start">
        <div>
          <SpotlightHeading as="h2" className="text-start text-xl sm:text-2xl">
            {mode === 'TENANT_ERP'
              ? tr('تطبيقات سطح المكتب والجوال لمساحة العمل', 'Desktop ERP (.exe) & Field Ops Mobile (.apk)')
              : mode === 'TENANT_LANDING'
                ? tenantName
                  ? tr(`تطبيقات ${tenantName} لويندوز (.exe) وأندرويد (.apk)`, `${tenantName} Windows (.exe) & Android (.apk) Apps`)
                  : tr('تطبيقات القاعة لويندوز (.exe) وأندرويد (.apk)', 'Venue Windows (.exe) & Android (.apk) Apps')
                : tr('تطبيقات ويندوز (.exe) وأندرويد (.apk) الرسمية', 'Official Windows (.exe) & Android (.apk) Releases')}
          </SpotlightHeading>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
            {(mode === 'TENANT_ERP' || mode === 'TENANT_LANDING') && cleanSlug
              ? tr(
                  `مربوطة بمساحة عمل المنشأة (/t/${cleanSlug}) مع فحص التكامل SHA-256 ودعم التشغيل أوفلاين.`,
                  `Pre-configured for venue workspace (/t/${cleanSlug}) with SHA-256 verification and offline queue support.`
                )
              : tr(
                  `الإصدار الرسمي v${version} متاح للتنزيل المباشر مع التحقق الرقمي SHA-256.`,
                  `Release v${version} ready for direct download with verified SHA-256 checksums.`
                )}
          </p>
        </div>
        {cleanSlug && (
          <span
            dir="ltr"
            className="rounded-full border border-amber-500/40 bg-amber-500/10 px-3 py-1 font-mono text-[11px] font-bold text-amber-600 dark:text-amber-300"
          >
            /{cleanSlug} · v{version}
          </span>
        )}
      </div>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <SpotlightCard
          id={mode === 'PLATFORM' ? 'download-windows' : 'tenant-download-windows'}
          className="scroll-mt-20 flex flex-col justify-between gap-4 text-start"
        >
          <div className="space-y-2">
            <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--brand-primary,#D4AF37)]/15 text-[var(--brand-primary,#D4AF37)]">
              <Laptop className="h-5 w-5" />
            </div>
            <SpotlightHeading as="h3" className="text-lg">
              {tr('تطبيق سطح المكتب لنظام ويندوز (Windows .exe)', 'EventLedger Desktop for Windows (.exe)')}
            </SpotlightHeading>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {tr(
                'مبني بتقنية Tauri v2 مع طابور مزامنة أوفلاين، دعم طابعات الإيصالات، وربط مباشر بمساحة عمل منشأتك.',
                'Built with Tauri v2 featuring offline-first sync queue, thermal printer support, and direct workspace binding.'
              )}
            </p>
            {winMeta?.sha256 && (
              <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-slate-500 dark:text-slate-400">
                <span dir="ltr" className="inline-flex items-center gap-1 font-mono">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                  {formatBytes(winMeta.size_bytes)} · SHA-256: {winMeta.sha256.slice(0, 12)}…
                </span>
                <button
                  type="button"
                  onClick={() => copyChecksum('win', winMeta.sha256)}
                  className="inline-flex items-center gap-1 rounded border border-slate-300 px-1.5 py-0.5 text-[10px] hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700"
                >
                  {copiedSha === 'win' ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                  <span>{copiedSha === 'win' ? tr('تم النسخ', 'Copied') : tr('نسخ SHA-256', 'Copy SHA-256')}</span>
                </button>
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <a
              href={winHref}
              download={winMeta?.filename || `EventLedger-Setup-${version}-x64.exe`}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-4 py-2 text-xs font-bold text-slate-950 shadow transition hover:opacity-90"
            >
              <Download className="h-4 w-4" />
              <span>{tr('تحميل حزمة Windows .exe', 'Download Windows .exe')}</span>
            </a>
            <span dir="ltr" className="font-mono text-[11px] text-slate-500">
              Tauri v2 · x64 · v{version}
            </span>
          </div>
        </SpotlightCard>

        <SpotlightCard
          id={mode === 'PLATFORM' ? 'download-android' : 'tenant-download-android'}
          className="scroll-mt-20 flex flex-col justify-between gap-4 text-start"
        >
          <div className="space-y-2">
            <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--brand-primary,#D4AF37)]/15 text-[var(--brand-primary,#D4AF37)]">
              <Smartphone className="h-5 w-5" />
            </div>
            <SpotlightHeading as="h3" className="text-lg">
              {tr('تطبيق أندرويد الميداني (Android .apk)', 'EventLedger Mobile for Android (.apk)')}
            </SpotlightHeading>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {tr(
                'مبني بتقنية Capacitor 6 لمسح تصاريح QR على البوابات، فحص الأضرار بالكاميرا، ومتابعة جدول التشغيل BEO.',
                'Powered by Capacitor 6 for gate QR scanning, camera-backed damage inspections, and live BEO operational checklists.'
              )}
            </p>
            {andMeta?.sha256 && (
              <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-slate-500 dark:text-slate-400">
                <span dir="ltr" className="inline-flex items-center gap-1 font-mono">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                  {formatBytes(andMeta.size_bytes)} · SHA-256: {andMeta.sha256.slice(0, 12)}…
                </span>
                <button
                  type="button"
                  onClick={() => copyChecksum('and', andMeta.sha256)}
                  className="inline-flex items-center gap-1 rounded border border-slate-300 px-1.5 py-0.5 text-[10px] hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700"
                >
                  {copiedSha === 'and' ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                  <span>{copiedSha === 'and' ? tr('تم النسخ', 'Copied') : tr('نسخ SHA-256', 'Copy SHA-256')}</span>
                </button>
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <a
              href={andHref}
              download={andMeta?.filename || `EventLedger-Mobile-${version}.apk`}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-4 py-2 text-xs font-bold text-slate-950 shadow transition hover:opacity-90"
            >
              <Download className="h-4 w-4" />
              <span>{tr('تحميل حزمة Android .apk', 'Download Android .apk')}</span>
            </a>
            <span dir="ltr" className="font-mono text-[11px] text-slate-500">
              Capacitor 6 · Android 10+ · v{version}
            </span>
          </div>
          <p className="text-[10px] text-amber-600 dark:text-amber-300">
            {tr(
              'ملاحظة الترقية: إذا كانت لديك نسخة تجريبية سابقة وظهرت رسالة «الحزمة غير صالحة»، احذف النسخة القديمة أولاً مرة واحدة ثم ثبّت هذا الإصدار الموقّع.',
              'Upgrade note: If a prior preview APK triggers "package appears to be invalid", uninstall the old APK once before installing this signed release.'
            )}
          </p>
        </SpotlightCard>
      </div>
    </section>
  );
}

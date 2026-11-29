'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { CheckCircle2, CloudOff, Loader2, QrCode, RefreshCw, ScanLine, Search, ShieldCheck, XCircle } from 'lucide-react';
import { AppHeader } from '@/components/layout/AppHeader';
import { MobileBottomNav } from '@/components/layout/MobileBottomNav';
import { useActionLock } from '@/hooks/useActionLock';
import { useAutoDismiss } from '@/hooks/useAutoDismiss';
import { useAuthSession } from '@/components/providers/auth-provider';
import { BackButton } from '@/components/ui/BackButton';
import { ResponsiveDataList } from '@/components/ui/ResponsiveDataList';
import { SpotlightCard, SpotlightHeading } from '@/components/ui/spotlight-elements';
import { apiFetch, getAccessToken, tenantPath } from '@/lib/api';

interface QueuedScan {
  mutation_id: string;
  action_type: 'GATE_QR_CHECKIN';
  payload: { qr_token: string };
  recorded_at: string;
}

interface ManifestPassRow {
  id: string;
  event_id?: string;
  event_code?: string;
  qr_token: string;
  holder_name: string;
  pass_type: string;
  clearance_category?: string;
  clearance_status?: string;
  organization?: string | null;
  vehicle_plate?: string | null;
  remarks?: string | null;
  is_checked_in: boolean;
  checked_in_at?: string | null;
}

const QUEUE_KEY = 'el_gate_offline_queue';
const MANIFEST_KEY = 'el_gate_offline_manifest';

const PASS_BADGE: Record<string, string> = {
  VIP_PASS: 'bg-amber-500/20 text-amber-500 border border-amber-500/40',
  VENDOR_PASS: 'bg-sky-500/20 text-sky-400 border border-sky-500/40',
  GUEST_PASS: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
};

export default function SecurityGatePage() {
  const params = useParams<{ locale?: string }>();
  const locale: 'ar' | 'en' = params?.locale === 'en' ? 'en' : 'ar';
  const isRtl = locale === 'ar';
  const { tenantSlug } = useAuthSession();

  const [qrToken, setQrToken] = useState('');
  const [validationState, setValidationState] = useState<{
    tone: 'GREEN' | 'RED' | 'AMBER';
    title: string;
    detail: string;
  } | null>(null);
  const [queue, setQueue] = useState<QueuedScan[]>([]);
  const [passes, setPasses] = useState<ManifestPassRow[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [passFilter, setPassFilter] = useState<'ALL' | 'VIP_PASS' | 'GUEST_PASS' | 'VENDOR_PASS'>('ALL');
  const { busy, isBusy, runLocked } = useActionLock();

  useAutoDismiss(
    validationState,
    () => setValidationState(null),
    4000,
    validationState?.tone === 'GREEN'
  );

  const syncManifest = useCallback(async (silent = false) => {
    if (!getAccessToken()) return;
    try {
      const man = await apiFetch<{ gate_passes: ManifestPassRow[] }>('/api/v1/sync/manifest');
      localStorage.setItem(MANIFEST_KEY, JSON.stringify(man));
      setPasses(man.gate_passes || []);
      if (!silent) {
        setValidationState({
          tone: 'GREEN',
          title: isRtl ? 'تم تحديث القائمة المحلية' : 'Manifest Synced',
          detail: isRtl
            ? `تم تحميل ${(man.gate_passes || []).length} تصريح للعمل دون إنترنت`
            : `Cached ${(man.gate_passes || []).length} gate passes for offline use`,
        });
      }
    } catch {
      // Offline: keep cached localStorage manifest
    }
  }, [isRtl]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(QUEUE_KEY);
      if (raw) setQueue(JSON.parse(raw));
      const man = localStorage.getItem(MANIFEST_KEY);
      if (man) setPasses(JSON.parse(man).gate_passes || []);
    } catch {
      // ignore
    }
    syncManifest(true);
  }, [syncManifest]);

  const persistQueue = (next: QueuedScan[]) => {
    setQueue(next);
    localStorage.setItem(QUEUE_KEY, JSON.stringify(next));
  };

  const flushOfflineQueue = () => {
    if (queue.length === 0) return;
    return runLocked('gate-flush', async () => {
      try {
        const res = await apiFetch<{ processed_count: number }>('/api/v1/sync/batch', {
          method: 'POST',
          body: { device_id: 'web-gate-01', mutations: queue },
        });
        persistQueue([]);
        setValidationState({
          tone: 'GREEN',
          title: isRtl ? 'تمت المزامنة بنجاح' : 'Offline Queue Flushed',
          detail: isRtl ? `تمت مزامنة ${res.processed_count} عملية` : `Synced ${res.processed_count} offline scans`,
        });
        await syncManifest(true);
      } catch (err) {
        setValidationState({
          tone: 'RED',
          title: isRtl ? 'تعذر مزامنة السجل' : 'Sync Failed',
          detail: err instanceof Error ? err.message : 'Network error',
        });
      }
    });
  };

  const verifyToken = (tokenToScan: string) => {
    const clean = tokenToScan.trim();
    if (!clean) return;
    return runLocked(`scan:${clean}`, async () => {
      try {
        const res = await apiFetch<{
          result: string;
          holder_name: string;
          pass_type: string;
          event_code: string;
        }>('/api/v1/gate/check-in', { method: 'POST', body: { qr_token: clean } });

        if (res.result === 'ADMITTED') {
          setValidationState({
            tone: 'GREEN',
            title: isRtl ? 'تصريح صالح — تم السماح بالدخول' : 'VALID PASS — ADMITTED',
            detail: `${res.holder_name} · ${res.pass_type} (${res.event_code})`,
          });
          setPasses((prev) =>
            prev.map((p) => (p.qr_token === clean ? { ...p, is_checked_in: true } : p))
          );
        } else {
          setValidationState({
            tone: 'RED',
            title:
              res.result === 'ALREADY_CHECKED_IN'
                ? isRtl
                  ? 'تم استخدام هذا التصريح مسبقاً'
                  : 'ALREADY CHECKED IN'
                : res.result.startsWith('CLEARANCE_')
                  ? isRtl
                    ? `التصريح غير مصرح به (${res.result})`
                    : `CLEARANCE BLOCKED (${res.result})`
                  : res.result === 'OUTSIDE_WINDOW'
                    ? isRtl
                      ? 'خارج نافذة وقت الفعالية'
                      : 'OUTSIDE VALID WINDOW'
                    : isRtl
                      ? 'تصريح غير صالح'
                      : 'INVALID QR PASS',
            detail: res.holder_name ? `${res.holder_name} (${res.event_code})` : clean,
          });
        }
      } catch {
        const item: QueuedScan = {
          mutation_id: `scan_${Date.now()}`,
          action_type: 'GATE_QR_CHECKIN',
          payload: { qr_token: clean },
          recorded_at: new Date().toISOString(),
        };
        persistQueue([...queue, item]);
        setValidationState({
          tone: 'AMBER',
          title: isRtl ? 'وضع عدم الاتصال — محفوظ للمزامنة' : 'OFFLINE QUEUED',
          detail: clean,
        });
      }
    });
  };

  const scanWithCapacitor = async () => {
    const w = window as unknown as {
      Capacitor?: {
        isNativePlatform?: () => boolean;
        Plugins?: {
          BarcodeScanning?: {
            checkPermissions?: () => Promise<{ camera?: string }>;
            requestPermissions?: () => Promise<{ camera?: string }>;
            scan?: () => Promise<{ barcodes?: { rawValue?: string; displayValue?: string }[] }>;
          };
        };
      };
    };

    const isNative = Boolean(w.Capacitor?.isNativePlatform?.() ?? w.Capacitor);
    const scanner = w.Capacitor?.Plugins?.BarcodeScanning;

    if (!isNative || !scanner?.scan) {
      setValidationState({
        tone: 'AMBER',
        title: isRtl ? 'الماسح بالكاميرا' : 'Camera Scanner',
        detail: isRtl
          ? 'الماسح بالكاميرا متاح في تطبيق الأندرويد (.apk) أو أدخل الرمز يدوياً'
          : 'Camera scanner is active inside Android .apk or enter the code manually',
      });
      return;
    }

    try {
      if (scanner.checkPermissions) {
        const perm = await scanner.checkPermissions();
        if (perm?.camera !== 'granted' && scanner.requestPermissions) {
          const req = await scanner.requestPermissions();
          if (req?.camera !== 'granted') {
            setValidationState({
              tone: 'AMBER',
              title: isRtl ? 'إذن الكاميرا مطلوب' : 'Camera Permission Required',
              detail: isRtl ? 'يرجى السماح بالوصول إلى الكاميرا لمسح رمز QR' : 'Please allow camera access to scan QR codes',
            });
            return;
          }
        }
      }

      const result = await scanner.scan();
      const raw = result?.barcodes?.[0]?.rawValue || result?.barcodes?.[0]?.displayValue;
      if (raw) {
        setQrToken(raw);
        await verifyToken(raw);
      }
    } catch (err) {
      setValidationState({
        tone: 'RED',
        title: 'Scanner Error',
        detail: err instanceof Error ? err.message : 'Scanner error',
      });
    }
  };

  const filteredPasses = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return passes.filter((p) => {
      if (passFilter !== 'ALL' && p.pass_type !== passFilter) return false;
      if (!q) return true;
      return (
        p.holder_name.toLowerCase().includes(q) ||
        p.qr_token.toLowerCase().includes(q) ||
        (p.event_code || '').toLowerCase().includes(q)
      );
    });
  }, [passFilter, passes, searchQuery]);

  const badgeLabel = (passType: string) => {
    if (passType === 'VIP_PASS') return isRtl ? 'VIP' : 'VIP';
    if (passType === 'VENDOR_PASS') return isRtl ? 'مورد' : 'Vendor';
    return isRtl ? 'ضيف' : 'Guest';
  };

  return (
    <div dir={isRtl ? 'rtl' : 'ltr'} className="min-h-screen w-full max-w-full min-w-0 overflow-x-clip bg-slate-50 pb-24 dark:bg-slate-950 md:pb-12">
      <AppHeader locale={locale} />

      <main className="mx-auto max-w-5xl min-w-0 space-y-5 px-4 py-6 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <BackButton locale={locale} fallbackHref={tenantPath(locale, tenantSlug, '/erp/dashboard')} />
            <SpotlightHeading as="h1" className="text-start text-2xl">
              <QrCode className="me-2 inline h-6 w-6 text-[var(--brand-primary,#D4AF37)]" />
              {isRtl ? 'بوابة الأمن وفحص تصاريح الدخول' : 'Security Gate QR Check-In & Manifest'}
            </SpotlightHeading>
          </div>
          <Link
            href={tenantPath(locale, tenantSlug, '/erp/dashboard?tab=SECURITY')}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 text-xs font-bold text-amber-600 dark:text-amber-300"
          >
            <ShieldCheck className="h-4 w-4" />
            <span>{isRtl ? 'لوحة تحكم الأمن والتصاريح' : 'Security Control Plane'}</span>
          </Link>
        </div>

        {/* QR Scanner + Instant Green/Red Feedback */}
        <SpotlightCard className="space-y-4 text-start">
          <div className="grid gap-3 sm:grid-cols-4">
            <input
              dir="ltr"
              value={qrToken}
              onChange={(e) => setQrToken(e.target.value)}
              placeholder="QR-EVT-..."
              className="min-h-[48px] rounded-xl border border-slate-300 bg-white px-4 font-mono text-sm dark:border-slate-700 dark:bg-slate-950 sm:col-span-2"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => verifyToken(qrToken)}
              className="inline-flex min-h-[48px] items-center justify-center gap-1.5 rounded-xl bg-[var(--brand-primary,#D4AF37)] text-sm font-bold text-slate-950 disabled:opacity-50"
            >
              {isBusy(`scan:${qrToken.trim()}`) && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{isRtl ? 'تحقق ودخول' : 'Check In'}</span>
            </button>
            <button
              type="button"
              onClick={scanWithCapacitor}
              className="flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-slate-300 text-sm font-semibold dark:border-slate-700"
            >
              <ScanLine className="h-4 w-4" />
              {isRtl ? 'مسح بالكاميرا' : 'Scan Camera'}
            </button>
          </div>

          {validationState && (
            <div
              className={`flex items-center gap-3 rounded-xl border p-4 ${validationState.tone === 'GREEN'
                ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                : validationState.tone === 'RED'
                  ? 'border-rose-500/50 bg-rose-500/15 text-rose-600 dark:text-rose-300'
                  : 'border-amber-500/50 bg-amber-500/15 text-amber-600 dark:text-amber-300'
                }`}
            >
              {validationState.tone === 'RED' ? (
                <XCircle className="h-6 w-6 shrink-0" />
              ) : (
                <CheckCircle2 className="h-6 w-6 shrink-0" />
              )}
              <div>
                <div className="text-sm font-extrabold">{validationState.title}</div>
                <div className="font-mono text-xs">{validationState.detail}</div>
              </div>
            </div>
          )}
        </SpotlightCard>

        {/* Offline Sync Controls */}
        <SpotlightCard className="flex flex-wrap items-center justify-between gap-3 text-start text-xs">
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 font-bold">
              <CloudOff className="h-4 w-4 text-amber-500" />
              <span>{isRtl ? `تصاريح مخزنة محلياً: ${passes.length}` : `Cached Passes: ${passes.length}`}</span>
            </div>
            <div className="text-slate-500">
              {isRtl ? `عمليات بانتظار المزامنة: ${queue.length}` : `Pending Offline Queue: ${queue.length}`}
            </div>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => syncManifest(false)}
              className="min-h-[40px] rounded-lg border border-slate-300 px-3 font-semibold dark:border-slate-700"
            >
              {isRtl ? 'تحديث القائمة' : 'Refresh Manifest'}
            </button>
            <button
              type="button"
              disabled={busy || queue.length === 0}
              onClick={flushOfflineQueue}
              className="flex min-h-[40px] items-center gap-1 rounded-lg bg-slate-800 px-3 font-semibold text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isBusy('gate-flush') ? 'animate-spin' : ''}`} />
              {isRtl ? 'مزامنة' : 'Flush'}
            </button>
          </div>
        </SpotlightCard>

        {/* Searchable Guest & Vendor Manifest */}
        <SpotlightCard className="space-y-4 text-start">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SpotlightHeading as="h2" className="text-start text-lg">
              {isRtl ? 'بيان الضيوف والموردين (Manifest)' : 'Searchable Guest & Vendor Manifest'}
            </SpotlightHeading>
            <div className="flex flex-wrap gap-1.5 text-xs">
              {(['ALL', 'VIP_PASS', 'GUEST_PASS', 'VENDOR_PASS'] as const).map((tier) => (
                <button
                  key={tier}
                  type="button"
                  onClick={() => setPassFilter(tier)}
                  className={`rounded-lg px-3 py-1.5 font-bold ${passFilter === tier
                    ? 'bg-[var(--brand-primary,#D4AF37)] text-slate-950'
                    : 'border border-slate-300 dark:border-slate-700'
                    }`}
                >
                  {tier === 'ALL' ? (isRtl ? 'الكل' : 'All') : badgeLabel(tier)}
                </button>
              ))}
            </div>
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute start-3 top-3 h-4 w-4 text-slate-400" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={isRtl ? 'ابحث باسم الضيف أو رمز QR أو رقم الفعالية...' : 'Search by guest name, QR token, or event code...'}
              className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white pe-3 ps-9 text-xs dark:border-slate-700 dark:bg-slate-950"
            />
          </div>

          <ResponsiveDataList
            data={filteredPasses}
            locale={locale}
            mobileCardHeader={(r) => `${r.holder_name} (${badgeLabel(r.pass_type)})`}
            columns={[
              {
                key: 'holder',
                headerAr: 'الاسم والجهة',
                headerEn: 'Holder & Org',
                render: (r) => (
                  <div>
                    <div className="font-semibold">{r.holder_name}</div>
                    {(r.organization || r.vehicle_plate) && (
                      <div className="text-[11px] text-slate-500">
                        {r.organization || ''} {r.vehicle_plate ? `· [${r.vehicle_plate}]` : ''}
                      </div>
                    )}
                  </div>
                ),
              },
              {
                key: 'badge',
                headerAr: 'الفئة',
                headerEn: 'Type',
                render: (r) => (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${PASS_BADGE[r.pass_type] || PASS_BADGE.GUEST_PASS}`}>
                      {r.clearance_category || badgeLabel(r.pass_type)}
                    </span>
                    {r.clearance_status && r.clearance_status !== 'APPROVED' && (
                      <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-bold text-rose-500">
                        {r.clearance_status}
                      </span>
                    )}
                  </div>
                ),
              },
              {
                key: 'qr',
                headerAr: 'رمز QR',
                headerEn: 'QR Token',
                render: (r) => <span dir="ltr" className="font-mono text-xs">{r.qr_token}</span>,
              },
              {
                key: 'status',
                headerAr: 'الحالة',
                headerEn: 'Status',
                render: (r) => (
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${r.is_checked_in
                      ? 'bg-emerald-500/20 text-emerald-500'
                      : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                      }`}
                  >
                    {r.is_checked_in ? (isRtl ? 'تم الدخول ✓' : 'Checked In ✓') : isRtl ? 'بانتظار الوصول' : 'Pending'}
                  </span>
                ),
              },
              {
                key: 'action',
                headerAr: 'تحقق',
                headerEn: 'Action',
                render: (r) => (
                  <button
                    type="button"
                    onClick={() => {
                      setQrToken(r.qr_token);
                      verifyToken(r.qr_token);
                    }}
                    className="rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 py-1 text-xs font-bold text-slate-950"
                  >
                    {isRtl ? 'دخول' : 'Check In'}
                  </button>
                ),
              },
            ]}
          />
        </SpotlightCard>
      </main>
      <MobileBottomNav persona="SECURITY_GATE" locale={locale} />
    </div>
  );
}

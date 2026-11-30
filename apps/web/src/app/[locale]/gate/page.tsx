'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import { Camera, CheckCircle2, CloudOff, Loader2, QrCode, RefreshCw, ScanLine, Search, ShieldCheck, X, XCircle } from 'lucide-react';
import { AppHeader } from '@/components/layout/AppHeader';
import { MobileBottomNav } from '@/components/layout/MobileBottomNav';
import { useActionLock } from '@/hooks/useActionLock';
import { useAutoDismiss } from '@/hooks/useAutoDismiss';
import { useAuthSession } from '@/components/providers/auth-provider';
import { BackButton } from '@/components/ui/BackButton';
import { ModalOverlay } from '@/components/ui/ModalOverlay';
import { ResponsiveDataList } from '@/components/ui/ResponsiveDataList';
import { SpotlightCard, SpotlightHeading } from '@/components/ui/spotlight-elements';
import { ApiError, apiFetch, getAccessToken, getExplicitTenantSlugFromLocation, tenantPath } from '@/lib/api';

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

interface CapacitorBarcodeScannerPlugin {
  checkPermissions?: () => Promise<{ camera?: string }>;
  requestPermissions?: () => Promise<{ camera?: string }>;
  isSupported?: () => Promise<{ supported?: boolean }>;
  isGoogleBarcodeScannerModuleAvailable?: () => Promise<{ available?: boolean }>;
  installGoogleBarcodeScannerModule?: () => Promise<void>;
  scan?: (options?: { formats?: string[] }) => Promise<{ barcodes?: { rawValue?: string; displayValue?: string }[] }>;
}

const queueStorageKey = (slug: string) => `el_gate_offline_queue:${slug || 'default'}`;
const manifestStorageKey = (slug: string) => `el_gate_offline_manifest:${slug || 'default'}`;

const PASS_BADGE: Record<string, string> = {
  VIP_PASS: 'bg-amber-500/20 text-amber-500 border border-amber-500/40',
  VENDOR_PASS: 'bg-sky-500/20 text-sky-400 border border-sky-500/40',
  GUEST_PASS: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
};

export default function SecurityGatePage() {
  const params = useParams<{ locale?: string }>();
  const pathname = usePathname() || '/';
  const router = useRouter();
  const locale: 'ar' | 'en' = params?.locale === 'en' ? 'en' : 'ar';
  const isRtl = locale === 'ar';
  const { user, realm, loading: authLoading, tenantSlug } = useAuthSession();
  const explicitSlug = getExplicitTenantSlugFromLocation(pathname);
  const effectiveSlug = explicitSlug || tenantSlug || 'default';
  const authorized = Boolean(
    user &&
      realm === 'STAFF' &&
      user.user_type === 'INTERNAL_STAFF' &&
      (!explicitSlug || !user.tenant_slug || user.tenant_slug === explicitSlug)
  );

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
  const [showCameraModal, setShowCameraModal] = useState(false);
  const [cameraStatus, setCameraStatus] = useState<string>('');
  const [detectorSupported, setDetectorSupported] = useState(true);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const { busy, isBusy, runLocked } = useActionLock();

  useAutoDismiss(
    validationState,
    () => setValidationState(null),
    4000,
    validationState?.tone === 'GREEN'
  );

  useEffect(() => {
    if (authLoading || authorized) return;
    const nextUrl = encodeURIComponent(pathname || tenantPath(locale, effectiveSlug, '/gate'));
    router.replace(`${tenantPath(locale, effectiveSlug, '/staff-login')}?next=${nextUrl}`);
  }, [authLoading, authorized, effectiveSlug, locale, pathname, router]);

  const stopWebRtcScanner = useCallback(() => {
    if (scanTimerRef.current !== null) {
      window.clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setShowCameraModal(false);
  }, []);

  useEffect(() => () => stopWebRtcScanner(), [stopWebRtcScanner]);

  const syncManifest = useCallback(async (silent = false) => {
    if (!authorized || !getAccessToken(effectiveSlug, 'STAFF')) return;
    try {
      const man = await apiFetch<{ gate_passes: ManifestPassRow[] }>(
        '/api/v1/sync/manifest',
        { realmOverride: 'STAFF' },
        effectiveSlug
      );
      localStorage.setItem(manifestStorageKey(effectiveSlug), JSON.stringify(man));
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
  }, [authorized, effectiveSlug, isRtl]);

  useEffect(() => {
    if (!authorized) return;
    try {
      const raw = localStorage.getItem(queueStorageKey(effectiveSlug));
      setQueue(raw ? JSON.parse(raw) : []);
      const man = localStorage.getItem(manifestStorageKey(effectiveSlug));
      setPasses(man ? JSON.parse(man).gate_passes || [] : []);
    } catch {
      setQueue([]);
      setPasses([]);
    }
    syncManifest(true);
  }, [authorized, effectiveSlug, syncManifest]);

  const persistQueue = useCallback(
    (next: QueuedScan[]) => {
      setQueue(next);
      localStorage.setItem(queueStorageKey(effectiveSlug), JSON.stringify(next));
    },
    [effectiveSlug]
  );

  const flushOfflineQueue = useCallback(() => {
    if (queue.length === 0 || !authorized) return;
    return runLocked('gate-flush', async () => {
      try {
        const res = await apiFetch<{ processed_count: number }>(
          '/api/v1/sync/batch',
          {
            method: 'POST',
            realmOverride: 'STAFF',
            body: { device_id: 'web-gate-01', mutations: queue },
          },
          effectiveSlug
        );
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
  }, [authorized, effectiveSlug, isRtl, persistQueue, queue, runLocked, syncManifest]);

  useEffect(() => {
    if (!authorized) return;
    const handleOnline = () => {
      if (queue.length > 0) {
        void flushOfflineQueue();
      } else {
        void syncManifest(true);
      }
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [authorized, flushOfflineQueue, queue.length, syncManifest]);

  const verifyToken = useCallback(
    (tokenToScan: string) => {
      const clean = tokenToScan.trim();
      if (!clean) return;
      return runLocked(`scan:${clean}`, async () => {
        try {
          const res = await apiFetch<{
            result: string;
            holder_name: string;
            pass_type: string;
            event_code: string;
          }>(
            '/api/v1/gate/check-in',
            { method: 'POST', realmOverride: 'STAFF', body: { qr_token: clean } },
            effectiveSlug
          );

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
        } catch (err) {
          if (err instanceof ApiError) {
            setValidationState({
              tone: 'RED',
              title: isRtl ? 'تعذر قبول التصريح' : 'CHECK-IN REJECTED',
              detail: err.message,
            });
            return;
          }

          // True offline / network disconnect fallback validated against tenant manifest
          const match = passes.find((p) => p.qr_token.trim().toLowerCase() === clean.toLowerCase());
          if (!match) {
            setValidationState({
              tone: 'RED',
              title: isRtl ? 'غير صالح (غير موجود في القائمة المحلية)' : 'INVALID OFFLINE PASS',
              detail: isRtl ? `الرمز ${clean} غير مدرج في التصاريح المحملة` : `Token ${clean} not in offline manifest`,
            });
            return;
          }
          if (match.clearance_status && match.clearance_status !== 'APPROVED') {
            setValidationState({
              tone: 'RED',
              title: isRtl ? `موقوف أمنياً (${match.clearance_status})` : `CLEARANCE BLOCKED (${match.clearance_status})`,
              detail: match.holder_name,
            });
            return;
          }
          if (match.is_checked_in) {
            setValidationState({
              tone: 'RED',
              title: isRtl ? 'تم استخدام هذا التصريح مسبقاً (محلياً)' : 'ALREADY CHECKED IN (OFFLINE)',
              detail: match.holder_name,
            });
            return;
          }

          const updatedPasses = passes.map((p) =>
            p.qr_token === match.qr_token ? { ...p, is_checked_in: true } : p
          );
          setPasses(updatedPasses);
          try {
            localStorage.setItem(
              manifestStorageKey(effectiveSlug),
              JSON.stringify({ gate_passes: updatedPasses })
            );
          } catch {
            // ignore storage quota errors
          }
          const item: QueuedScan = {
            mutation_id: `scan_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            action_type: 'GATE_QR_CHECKIN',
            payload: { qr_token: match.qr_token },
            recorded_at: new Date().toISOString(),
          };
          persistQueue([...queue, item]);
          setValidationState({
            tone: 'AMBER',
            title: isRtl ? 'دخول مؤكد دون اتصال — محفوظ للمزامنة' : 'OFFLINE ADMITTED — QUEUED FOR SYNC',
            detail: `${match.holder_name} · ${match.pass_type} (${match.event_code || match.qr_token})`,
          });
        }
      });
    },
    [effectiveSlug, isRtl, passes, persistQueue, queue, runLocked]
  );

  const startWebRtcScanner = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setValidationState({
        tone: 'AMBER',
        title: isRtl ? 'الكاميرا غير مدعومة في هذا المتصفح' : 'Camera Unavailable',
        detail: isRtl
          ? 'يرجى استخدام تطبيق الأندرويد (.apk) أو إدخال رمز QR يدوياً.'
          : 'Use the Android .apk app or enter the QR token manually.',
      });
      return;
    }

    stopWebRtcScanner();
    setShowCameraModal(true);
    setCameraStatus(isRtl ? 'جارٍ تشغيل الكاميرا...' : 'Starting camera preview...');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      streamRef.current = stream;
      window.setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => undefined);
        }
      }, 40);

      const win = window as unknown as {
        BarcodeDetector?: new (opts: { formats: string[] }) => {
          detect: (source: HTMLVideoElement) => Promise<{ rawValue?: string }[]>;
        };
      };
      const DetectorCtor = win.BarcodeDetector;
      if (!DetectorCtor) {
        setDetectorSupported(false);
        setCameraStatus(
          isRtl
            ? 'المتصفح يعرض الكاميرا ولكن لا يدعم القراءة التلقائية (BarcodeDetector). الصق الرمز أدناه أو استخدم تطبيق الأندرويد.'
            : 'Camera preview is active, but BarcodeDetector is unavailable in this browser. Enter QR manually or use the Android .apk.'
        );
        return;
      }

      setDetectorSupported(true);
      const detector = new DetectorCtor({ formats: ['qr_code'] });
      setCameraStatus(isRtl ? 'وجّه الكاميرا نحو رمز QR...' : 'Point camera at QR code...');
      scanTimerRef.current = window.setInterval(async () => {
        const videoEl = videoRef.current;
        if (!videoEl || videoEl.readyState < 2) return;
        try {
          const hits = await detector.detect(videoEl);
          const raw = hits?.[0]?.rawValue?.trim();
          if (raw) {
            stopWebRtcScanner();
            setQrToken(raw);
            await verifyToken(raw);
          }
        } catch {
          // ignore transient detection frame errors
        }
      }, 220);
    } catch (err) {
      stopWebRtcScanner();
      setValidationState({
        tone: 'AMBER',
        title: isRtl ? 'تعذر تشغيل الكاميرا' : 'Camera Access Denied',
        detail: err instanceof Error ? err.message : isRtl ? 'تحقق من أذونات الكاميرا.' : 'Check camera permissions.',
      });
    }
  }, [isRtl, stopWebRtcScanner, verifyToken]);

  const scanWithCapacitor = async () => {
    const w = window as unknown as {
      Capacitor?: {
        isNativePlatform?: () => boolean;
        Plugins?: {
          BarcodeScanner?: CapacitorBarcodeScannerPlugin;
          BarcodeScanning?: CapacitorBarcodeScannerPlugin;
        };
      };
    };

    const isNative = Boolean(w.Capacitor?.isNativePlatform?.() ?? w.Capacitor);
    const scanner = w.Capacitor?.Plugins?.BarcodeScanner ?? w.Capacitor?.Plugins?.BarcodeScanning;

    if (!isNative || !scanner?.scan) {
      await startWebRtcScanner();
      return;
    }

    try {
      if (scanner.isSupported) {
        const sup = await scanner.isSupported();
        if (sup?.supported === false) {
          await startWebRtcScanner();
          return;
        }
      }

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

      if (scanner.isGoogleBarcodeScannerModuleAvailable && scanner.installGoogleBarcodeScannerModule) {
        const avail = await scanner.isGoogleBarcodeScannerModuleAvailable();
        if (avail?.available === false) {
          setValidationState({
            tone: 'AMBER',
            title: isRtl ? 'جارٍ تهيئة ماسح Google...' : 'Preparing Google Barcode Scanner...',
            detail: isRtl
              ? 'يتم تنزيل وحدة القراءة الضوئية لأول مرة على هذا الجهاز.'
              : 'Downloading Google Barcode Scanner module for first-time use.',
          });
          await scanner.installGoogleBarcodeScannerModule();
        }
      }

      const result = await scanner.scan({ formats: ['QR_CODE'] });
      const raw = result?.barcodes?.[0]?.rawValue || result?.barcodes?.[0]?.displayValue;
      if (raw) {
        setQrToken(raw);
        await verifyToken(raw);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '');
      if (msg.toLowerCase().includes('cancel')) {
        return;
      }
      await startWebRtcScanner();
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

  if (authLoading || !authorized) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 text-xs text-slate-500 dark:bg-slate-950" dir={isRtl ? 'rtl' : 'ltr'}>
        {isRtl ? 'جاري التحقق من صلاحيات البوابة الأمنية...' : 'Verifying Security Gate staff session...'}
      </div>
    );
  }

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

      <ModalOverlay
        open={showCameraModal}
        onClose={stopWebRtcScanner}
        maxWidthClass="max-w-md"
        title={
          <span className="inline-flex items-center gap-2">
            <Camera className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
            <span>{isRtl ? 'مسح رمز QR بالكاميرا' : 'WebRTC QR Camera Scanner'}</span>
          </span>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="relative overflow-hidden rounded-xl border border-slate-300 bg-black dark:border-slate-700">
            <video ref={videoRef} playsInline autoPlay muted className="aspect-video w-full object-cover" />
            <div className="pointer-events-none absolute inset-4 rounded-xl border-2 border-dashed border-amber-400/70" />
          </div>
          <p className="text-slate-600 dark:text-slate-300">{cameraStatus}</p>
          {!detectorSupported && (
            <div className="flex gap-2">
              <input
                dir="ltr"
                value={qrToken}
                onChange={(e) => setQrToken(e.target.value)}
                placeholder="QR-EVT-..."
                className="min-h-[38px] flex-1 rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
              />
              <button
                type="button"
                onClick={() => {
                  stopWebRtcScanner();
                  void verifyToken(qrToken);
                }}
                className="min-h-[38px] rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 font-bold text-slate-950"
              >
                {isRtl ? 'تحقق' : 'Verify'}
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={stopWebRtcScanner}
            className="inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-lg border border-slate-300 font-semibold dark:border-slate-700"
          >
            <X className="h-4 w-4" />
            <span>{isRtl ? 'إغلاق الكاميرا' : 'Close Camera'}</span>
          </button>
        </div>
      </ModalOverlay>
    </div>
  );
}

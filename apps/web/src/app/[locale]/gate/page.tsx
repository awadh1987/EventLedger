'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  Camera,
  Check,
  CheckCircle2,
  CloudOff,
  Loader2,
  QrCode,
  RefreshCw,
  ScanLine,
  Search,
  ShieldCheck,
  Square,
  Volume2,
  VolumeX,
  X,
  XCircle,
} from 'lucide-react';
import { useAgentDock } from '@/components/agent/AgentDockProvider';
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
import { parseUtcTimestamp } from '@/lib/hold-policy';
import type {
  AgentActionAuditItem,
  AgentGateVerdict,
  AgentGateVerifyResponse,
} from '@/lib/types';

interface QueuedScan {
  mutation_id: string;
  action_type: 'GATE_QR_CHECKIN';
  payload: { qr_token: string };
  recorded_at: string;
}

interface ManifestEventRow {
  id: string;
  event_code: string;
  title?: string | null;
  hall_id?: string | null;
  hall_name?: string | null;
  hall_name_ar?: string | null;
}

interface ManifestPassRow {
  id: string;
  event_id?: string;
  event_code?: string;
  event_title?: string | null;
  hall_id?: string | null;
  hall_name?: string | null;
  hall_name_ar?: string | null;
  qr_token: string;
  holder_name: string;
  pass_type: string;
  vip_tier?: string;
  clearance_category?: string;
  clearance_status?: string;
  organization?: string | null;
  vehicle_plate?: string | null;
  valid_from?: string;
  valid_until?: string;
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
const autoLogSessionKey = (slug: string) => `el_gate_autolog_session:${slug || 'default'}`;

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
  const [manifestEvents, setManifestEvents] = useState<ManifestEventRow[]>([]);
  const [selectedEventId, setSelectedEventId] = useState('');
  const [autoLogApproved, setAutoLogApproved] = useState(false);
  const [gateVerifyResult, setGateVerifyResult] = useState<AgentGateVerifyResponse | null>(null);
  const [pendingGateAction, setPendingGateAction] = useState<AgentActionAuditItem | null>(null);
  const [offlinePendingVerify, setOfflinePendingVerify] = useState<{
    passRow: ManifestPassRow;
    verdict: AgentGateVerdict;
    spokenAnnouncement: string;
  } | null>(null);
  const [passes, setPasses] = useState<ManifestPassRow[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [passFilter, setPassFilter] = useState<'ALL' | 'VIP_PASS' | 'GUEST_PASS' | 'VENDOR_PASS'>('ALL');
  const [showCameraModal, setShowCameraModal] = useState(false);
  const [cameraStatus, setCameraStatus] = useState<string>('');
  const [detectorSupported, setDetectorSupported] = useState(true);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const { busy, isBusy, runLocked } = useActionLock();
  const { voice, sessionProfile, updatePreferences } = useAgentDock();
  const voiceEnabled = Boolean(sessionProfile?.preferences?.voice_enabled ?? true);

  useAutoDismiss(
    validationState,
    () => setValidationState(null),
    4000,
    validationState?.tone === 'GREEN' && !pendingGateAction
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
      const man = await apiFetch<{ events?: ManifestEventRow[]; gate_passes: ManifestPassRow[] }>(
        '/api/v1/sync/manifest',
        { realmOverride: 'STAFF' },
        effectiveSlug
      );
      localStorage.setItem(manifestStorageKey(effectiveSlug), JSON.stringify(man));
      setPasses(man.gate_passes || []);
      setManifestEvents(man.events || []);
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
      const parsed = man ? JSON.parse(man) : null;
      setPasses(parsed?.gate_passes || []);
      setManifestEvents(parsed?.events || []);
      try {
        setAutoLogApproved(sessionStorage.getItem(autoLogSessionKey(effectiveSlug)) === '1');
      } catch {
        setAutoLogApproved(false);
      }
    } catch {
      setQueue([]);
      setPasses([]);
      setManifestEvents([]);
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

  const speakAnnouncementText = useCallback(
    (resOrText: AgentGateVerifyResponse | string) => {
      if (!voiceEnabled) return;
      voice.prepareNewVoiceTurn(null);
      if (typeof resOrText === 'string') {
        if (!resOrText) return;
        voice.enqueueClause({
          index: 0,
          text: resOrText,
          char_start: 0,
          char_end: resOrText.length,
          estimated_duration_ms: 2200,
          lang_tag: locale === 'ar' ? 'ar-YE' : 'en-US',
          voice_gender: 'FEMALE',
          voice_tone: 'FORMAL',
          speaking_rate: 1.0,
        });
        return;
      }
      const clauses = Array.isArray(resOrText.voice_clauses) ? resOrText.voice_clauses : [];
      if (clauses.length > 0) {
        clauses.forEach((pkt) => voice.enqueueClause(pkt));
      } else if (resOrText.spoken_announcement) {
        speakAnnouncementText(resOrText.spoken_announcement);
      }
    },
    [locale, voice, voiceEnabled]
  );

  const commitOfflineAdmission = useCallback(
    (match: ManifestPassRow) => {
      const updatedPasses = passes.map((p) =>
        p.qr_token === match.qr_token ? { ...p, is_checked_in: true } : p
      );
      setPasses(updatedPasses);
      try {
        localStorage.setItem(
          manifestStorageKey(effectiveSlug),
          JSON.stringify({ events: manifestEvents, gate_passes: updatedPasses })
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
      setOfflinePendingVerify(null);
      setValidationState({
        tone: 'AMBER',
        title: isRtl ? 'دخول مؤكد دون اتصال — محفوظ للمزامنة' : 'OFFLINE ADMITTED — QUEUED FOR SYNC',
        detail: `${match.holder_name} · ${match.pass_type} (${match.event_code || match.qr_token})`,
      });
    },
    [effectiveSlug, isRtl, manifestEvents, passes, persistQueue, queue]
  );

  const handleConfirmOnlinePending = useCallback(async () => {
    if (!pendingGateAction || pendingGateAction.execution_status !== 'PENDING_CONFIRM') return;
    await runLocked(`confirm:${pendingGateAction.action_id}`, async () => {
      try {
        const res = await apiFetch<{ status: string; action: AgentActionAuditItem }>(
          `/api/v1/agent/actions/${pendingGateAction.action_id}/confirm`,
          { method: 'POST', silentProgress: true, realmOverride: 'STAFF' },
          effectiveSlug
        );
        if (res?.action) {
          setPendingGateAction(res.action);
          const pd = gateVerifyResult?.pass_details;
          if (pd?.pass_id) {
            setPasses((prev) => prev.map((p) => (p.id === pd.pass_id ? { ...p, is_checked_in: true } : p)));
          }
          setGateVerifyResult((prev) =>
            prev && prev.pass_details
              ? { ...prev, pass_details: { ...prev.pass_details, is_checked_in: true } }
              : prev
          );
          setValidationState({
            tone: 'GREEN',
            title: isRtl ? 'تم تأكيد وتسجيل دخول الضيف بنجاح' : 'GUEST CHECK-IN LOGGED & AUDITED',
            detail: pd
              ? `${pd.guest_display_name} · ${pd.vip_tier} (${pd.event_code || '-'})`
              : pendingGateAction.action_id,
          });
        }
      } catch (err) {
        setValidationState({
          tone: 'RED',
          title: isRtl ? 'تعذر تأكيد الدخول' : 'CHECK-IN CONFIRM FAILED',
          detail: err instanceof Error ? err.message : 'Request failed',
        });
      }
    });
  }, [effectiveSlug, gateVerifyResult?.pass_details, isRtl, pendingGateAction, runLocked]);

  const handleCancelOnlinePending = useCallback(async () => {
    if (!pendingGateAction || pendingGateAction.execution_status !== 'PENDING_CONFIRM') return;
    await runLocked(`cancel:${pendingGateAction.action_id}`, async () => {
      try {
        const res = await apiFetch<{ status: string; action: AgentActionAuditItem }>(
          `/api/v1/agent/actions/${pendingGateAction.action_id}/cancel`,
          { method: 'POST', silentProgress: true, realmOverride: 'STAFF' },
          effectiveSlug
        );
        if (res?.action) {
          setPendingGateAction(res.action);
          setValidationState({
            tone: 'AMBER',
            title: isRtl ? 'تم إلغاء تسجيل الدخول' : 'CHECK-IN CANCELLED',
            detail: isRtl ? 'لم يتم تعديل حالة التصريح.' : 'Pass state remained unchanged.',
          });
        }
      } catch (err) {
        setValidationState({
          tone: 'RED',
          title: isRtl ? 'تعذر إلغاء الإجراء' : 'CANCEL FAILED',
          detail: err instanceof Error ? err.message : 'Request failed',
        });
      }
    });
  }, [effectiveSlug, isRtl, pendingGateAction, runLocked]);

  const processGateVerificationResponse = useCallback(
    async (res: AgentGateVerifyResponse) => {
      setOfflinePendingVerify(null);
      setGateVerifyResult(res);
      setPendingGateAction(res.pending_action ?? null);
      speakAnnouncementText(res);

      const pd = res.pass_details;
      if (res.verdict === 'APPROVED' && pd) {
        if (autoLogApproved && res.pending_action?.action_id) {
          try {
            const conf = await apiFetch<{ status: string; action: AgentActionAuditItem }>(
              `/api/v1/agent/actions/${res.pending_action.action_id}/confirm`,
              { method: 'POST', silentProgress: true, realmOverride: 'STAFF' },
              effectiveSlug
            );
            if (conf?.action) {
              setPendingGateAction(conf.action);
              setPasses((prev) => prev.map((p) => (p.id === pd.pass_id ? { ...p, is_checked_in: true } : p)));
              setGateVerifyResult((prev) =>
                prev && prev.pass_details
                  ? { ...prev, pass_details: { ...prev.pass_details, is_checked_in: true } }
                  : prev
              );
              setValidationState({
                tone: 'GREEN',
                title: isRtl ? 'تم اعتماد التصريح وتسجيل الدخول تلقائياً' : 'APPROVED — AUTO-LOGGED ENTRY',
                detail: `${pd.guest_display_name} · ${pd.vip_tier} (${pd.event_code || '-'})`,
              });
              return;
            }
          } catch {
            // Fall through to manual confirmation card if auto-confirm failed
          }
        }
        setValidationState({
          tone: 'GREEN',
          title: res.spoken_announcement,
          detail: `${pd.guest_display_name} · ${pd.vip_tier} (${pd.event_code || '-'})`,
        });
      } else {
        setValidationState({
          tone:
            res.verdict === 'WRONG_EVENT_OR_TENANT' || res.verdict === 'NOT_YET_VALID'
              ? 'AMBER'
              : 'RED',
          title: res.spoken_announcement,
          detail: pd ? `${pd.guest_display_name} (${pd.event_code || '-'})` : res.reason_code,
        });
      }
    },
    [autoLogApproved, effectiveSlug, isRtl, speakAnnouncementText]
  );

  const verifyToken = useCallback(
    (tokenToScan: string) => {
      const clean = tokenToScan.trim();
      if (!clean) return;
      return runLocked(`scan:${clean}`, async () => {
        try {
          const res = await apiFetch<AgentGateVerifyResponse>(
            '/api/v1/agent/gate/verify',
            {
              method: 'POST',
              silentProgress: true,
              realmOverride: 'STAFF',
              body: {
                qr_payload: clean,
                event_id: selectedEventId || undefined,
                locale,
                stage_checkin_proposal: true,
                synthesize_audio: voiceEnabled,
              },
            },
            effectiveSlug
          );
          await processGateVerificationResponse(res);
        } catch (err) {
          if (err instanceof ApiError) {
            setGateVerifyResult(null);
            setPendingGateAction(null);
            setValidationState({
              tone: 'RED',
              title: isRtl ? 'تعذر فحص التصريح' : 'CLEARANCE CHECK REJECTED',
              detail: err.message,
            });
            return;
          }

          // True offline / network disconnect fallback validated against tenant manifest
          setGateVerifyResult(null);
          setPendingGateAction(null);
          const match = passes.find((p) => p.qr_token.trim().toLowerCase() === clean.toLowerCase());
          if (!match) {
            const msg = isRtl
              ? 'تنبيه: رمز التصريح غير صالح أو غير معتمد أمنياً، يُمنع الدخول'
              : 'Warning: invalid or unapproved clearance pass. Entry denied.';
            speakAnnouncementText(msg);
            setValidationState({
              tone: 'RED',
              title: isRtl ? 'غير صالح (غير موجود في القائمة المحلية)' : 'INVALID OFFLINE PASS',
              detail: isRtl ? `الرمز ${clean} غير مدرج في التصاريح المحملة` : `Token ${clean} not in offline manifest`,
            });
            return;
          }
          if (selectedEventId && match.event_id && match.event_id !== selectedEventId) {
            const msg = isRtl
              ? 'تنبيه: هذا التصريح لا يطابق الفعالية أو المنشأة الحالية، يُمنع الدخول'
              : 'Warning: this pass belongs to a different event, time window, or venue. Entry denied.';
            speakAnnouncementText(msg);
            setValidationState({
              tone: 'AMBER',
              title: isRtl ? 'تصريح لفعالية مختلفة (محلياً)' : 'WRONG EVENT FILTER (OFFLINE)',
              detail: `${match.holder_name} (${match.event_code || '-'})`,
            });
            return;
          }
          if (match.clearance_status && match.clearance_status !== 'APPROVED') {
            const msg = isRtl
              ? 'تنبيه: رمز التصريح غير صالح أو غير معتمد أمنياً، يُمنع الدخول'
              : 'Warning: invalid or unapproved clearance pass. Entry denied.';
            speakAnnouncementText(msg);
            setValidationState({
              tone: 'RED',
              title: isRtl ? `موقوف أمنياً (${match.clearance_status})` : `CLEARANCE BLOCKED (${match.clearance_status})`,
              detail: match.holder_name,
            });
            return;
          }
          if (match.is_checked_in) {
            const msg = isRtl
              ? 'تنبيه: تم استخدام هذا التصريح مسبقاً، يرجى التحقق قبل السماح بالدخول'
              : 'Warning: this pass has already been used. Entry denied.';
            speakAnnouncementText(msg);
            setValidationState({
              tone: 'RED',
              title: isRtl ? 'تم استخدام هذا التصريح مسبقاً (محلياً)' : 'ALREADY CHECKED IN (OFFLINE)',
              detail: match.holder_name,
            });
            return;
          }
          const nowMs = Date.now();
          const validFromDt = parseUtcTimestamp(match.valid_from);
          const validUntilDt = parseUtcTimestamp(match.valid_until);
          if (validUntilDt && nowMs > validUntilDt.getTime()) {
            const msg = isRtl
              ? 'تنبيه: انتهت صلاحية هذا التصريح، يُمنع الدخول'
              : 'Warning: this pass has expired. Entry denied.';
            speakAnnouncementText(msg);
            setValidationState({
              tone: 'RED',
              title: isRtl ? 'منتهي الصلاحية (محلياً) — يُمنع الدخول' : 'EXPIRED PASS (OFFLINE)',
              detail: `${match.holder_name} · ${match.valid_until?.slice(0, 16).replace('T', ' ') || ''}`,
            });
            return;
          }
          if (validFromDt && nowMs < validFromDt.getTime()) {
            const msg = isRtl
              ? 'تنبيه: لم يبدأ وقت صلاحية هذا التصريح بعد، يُمنع الدخول حالياً'
              : 'Warning: this pass is not yet active for entry. Entry denied.';
            speakAnnouncementText(msg);
            setValidationState({
              tone: 'AMBER',
              title: isRtl ? 'لم يبدأ وقت الدخول بعد (محلياً)' : 'NOT YET VALID (OFFLINE)',
              detail: `${match.holder_name} · ${match.valid_from?.slice(0, 16).replace('T', ' ') || ''}`,
            });
            return;
          }

          const approvedMsg = isRtl ? 'تم اعتماد التصريح، يمكن للضيف الدخول' : 'The clearance is approved, the guest can enter.';
          speakAnnouncementText(approvedMsg);
          if (autoLogApproved) {
            commitOfflineAdmission(match);
          } else {
            setOfflinePendingVerify({
              passRow: match,
              verdict: 'APPROVED',
              spokenAnnouncement: approvedMsg,
            });
            setValidationState({
              tone: 'AMBER',
              title: `${approvedMsg} (${isRtl ? 'وضع عدم الاتصال' : 'Offline'})`,
              detail: `${match.holder_name} · ${match.vip_tier || match.pass_type} (${match.event_code || '-'})`,
            });
          }
        }
      });
    },
    [
      autoLogApproved,
      commitOfflineAdmission,
      effectiveSlug,
      isRtl,
      locale,
      passes,
      processGateVerificationResponse,
      runLocked,
      selectedEventId,
      speakAnnouncementText,
      voiceEnabled,
    ]
  );

  const verifyCameraPhoto = useCallback(
    (file: File) => {
      return runLocked(`photo:${file.name}`, async () => {
        try {
          let qrHint = '';
          if (typeof window !== 'undefined' && typeof createImageBitmap === 'function') {
            const win = window as unknown as {
              BarcodeDetector?: new (opts: { formats: string[] }) => {
                detect: (src: ImageBitmap) => Promise<{ rawValue?: string }[]>;
              };
            };
            if (win.BarcodeDetector) {
              try {
                const bmp = await createImageBitmap(file);
                const detector = new win.BarcodeDetector({ formats: ['qr_code'] });
                const hits = await detector.detect(bmp);
                qrHint = hits?.[0]?.rawValue?.trim() || '';
                bmp.close?.();
              } catch {
                qrHint = '';
              }
            }
          }
          const fd = new FormData();
          fd.append('file', file);
          if (qrHint) fd.append('qr_hint', qrHint);
          if (selectedEventId) fd.append('event_id', selectedEventId);
          fd.append('locale', locale);
          fd.append('stage_checkin_proposal', 'true');
          fd.append('synthesize_audio', String(voiceEnabled));
          const res = await apiFetch<AgentGateVerifyResponse>(
            '/api/v1/agent/gate/verify-image',
            { method: 'POST', formData: fd, silentProgress: true, realmOverride: 'STAFF' },
            effectiveSlug
          );
          await processGateVerificationResponse(res);
        } catch (err) {
          setValidationState({
            tone: 'RED',
            title: isRtl ? 'تعذر فحص صورة التصريح' : 'PASS PHOTO CHECK FAILED',
            detail: err instanceof Error ? err.message : 'Request failed',
          });
        }
      });
    },
    [effectiveSlug, isRtl, locale, processGateVerificationResponse, runLocked, selectedEventId, voiceEnabled]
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

        {/* QR Scanner + Spoken Verdict + Confirmation Gate */}
        <SpotlightCard className="space-y-4 text-start">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 pb-3 text-xs dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-2">
              {manifestEvents.length > 0 && (
                <select
                  value={selectedEventId}
                  onChange={(e) => setSelectedEventId(e.target.value)}
                  aria-label={isRtl ? 'نطاق الفعالية' : 'Event scope filter'}
                  className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="">{isRtl ? 'كل فعاليات المنشأة' : 'All Tenant Events'}</option>
                  {manifestEvents.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.event_code} {ev.title ? `— ${ev.title}` : ''}
                    </option>
                  ))}
                </select>
              )}

              <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-semibold text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={autoLogApproved}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setAutoLogApproved(checked);
                    try {
                      if (checked) {
                        sessionStorage.setItem(autoLogSessionKey(effectiveSlug), '1');
                      } else {
                        sessionStorage.removeItem(autoLogSessionKey(effectiveSlug));
                      }
                    } catch {
                      // ignore storage errors
                    }
                  }}
                />
                <span>
                  {isRtl
                    ? 'تسجيل الدخول تلقائياً للتصاريح المعتمدة (لهذه الجلسة)'
                    : 'Auto-Log Approved Passes Only (This Session)'}
                </span>
              </label>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  if (voice.isSpeaking) void voice.bargeIn();
                  void updatePreferences({ voice_enabled: !voiceEnabled });
                }}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-300 px-2.5 font-semibold dark:border-slate-700"
              >
                {voiceEnabled ? (
                  <>
                    <Volume2 className="h-3.5 w-3.5 text-[var(--brand-primary,#D4AF37)]" />
                    <span>{isRtl ? 'النطق مفعّل' : 'Voice On'}</span>
                  </>
                ) : (
                  <>
                    <VolumeX className="h-3.5 w-3.5 text-slate-400" />
                    <span>{isRtl ? 'مكتوم' : 'Muted'}</span>
                  </>
                )}
              </button>
              {voice.isSpeaking && (
                <button
                  type="button"
                  onClick={() => void voice.bargeIn()}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-rose-600 px-2.5 font-bold text-white"
                >
                  <Square className="h-3 w-3 fill-current" />
                  <span>{isRtl ? 'إيقاف الصوت' : 'Stop Voice'}</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-12">
            <input
              ref={photoInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void verifyCameraPhoto(f);
              }}
            />
            <input
              dir="ltr"
              value={qrToken}
              onChange={(e) => setQrToken(e.target.value)}
              placeholder="QR-EVT-..."
              className="min-h-[48px] rounded-xl border border-slate-300 bg-white px-4 font-mono text-sm dark:border-slate-700 dark:bg-slate-950 sm:col-span-5"
            />
            <button
              type="button"
              disabled={busy || !qrToken.trim()}
              onClick={() => verifyToken(qrToken)}
              className="inline-flex min-h-[48px] items-center justify-center gap-1.5 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-3 text-sm font-bold text-slate-950 disabled:opacity-50 sm:col-span-3"
            >
              {isBusy(`scan:${qrToken.trim()}`) && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />}
              <span>{isRtl ? 'فحص التصريح' : 'Verify Pass'}</span>
            </button>
            <button
              type="button"
              onClick={scanWithCapacitor}
              className="flex min-h-[48px] items-center justify-center gap-1.5 rounded-xl border border-slate-300 px-3 text-xs font-semibold dark:border-slate-700 sm:col-span-2"
            >
              <ScanLine className="h-4 w-4" />
              <span>{isRtl ? 'ماسح QR' : 'QR Scan'}</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => photoInputRef.current?.click()}
              className="flex min-h-[48px] items-center justify-center gap-1.5 rounded-xl border border-slate-300 px-3 text-xs font-semibold dark:border-slate-700 sm:col-span-2"
            >
              <Camera className="h-4 w-4" />
              <span>{isRtl ? 'صورة كاميرا' : 'Pass Photo'}</span>
            </button>
          </div>

          {validationState && (
            <div
              className={`space-y-2.5 rounded-xl border p-4 ${validationState.tone === 'GREEN'
                ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : validationState.tone === 'RED'
                  ? 'border-rose-500/50 bg-rose-500/15 text-rose-700 dark:text-rose-300'
                  : 'border-amber-500/50 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-3">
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

                {gateVerifyResult && (
                  <button
                    type="button"
                    onClick={() => speakAnnouncementText(gateVerifyResult)}
                    className="inline-flex items-center gap-1 rounded-lg border border-current/30 px-2.5 py-1 text-xs font-bold hover:opacity-80"
                  >
                    <Volume2 className="h-3.5 w-3.5" />
                    <span>{isRtl ? 'إعادة النطق' : 'Replay Voice'}</span>
                  </button>
                )}
              </div>

              {gateVerifyResult?.pass_details && (
                <div className="grid gap-2 rounded-lg border border-current/20 bg-white/80 p-3 text-xs text-slate-800 dark:bg-slate-950/70 dark:text-slate-200 sm:grid-cols-4">
                  <div>
                    <div className="text-[10px] text-slate-400">{isRtl ? 'اسم الضيف' : 'Guest'}</div>
                    <div className="font-bold">{gateVerifyResult.pass_details.guest_display_name}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400">{isRtl ? 'الفئة / العدد' : 'Tier & Count'}</div>
                    <div dir="ltr" className="font-mono font-bold">
                      {gateVerifyResult.pass_details.vip_tier} · x{gateVerifyResult.pass_details.party_count}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400">{isRtl ? 'الفعالية' : 'Event'}</div>
                    <div dir="ltr" className="font-mono font-bold">{gateVerifyResult.pass_details.event_code || '-'}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400">{isRtl ? 'القاعة' : 'Hall'}</div>
                    <div className="font-bold">{gateVerifyResult.pass_details.hall_name || '-'}</div>
                  </div>
                  <div className="sm:col-span-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-2 text-[11px] dark:border-slate-800">
                    <div>
                      <span className="text-slate-400">{isRtl ? 'نطاق صلاحية الدخول:' : 'Validity Window:'} </span>
                      <span dir="ltr" className="font-mono font-bold">
                        {gateVerifyResult.pass_details.valid_from.slice(0, 16).replace('T', ' ')} →{' '}
                        {gateVerifyResult.pass_details.valid_until.slice(0, 16).replace('T', ' ')}
                      </span>
                    </div>
                    <span dir="ltr" className="font-mono text-slate-500">
                      {gateVerifyResult.pass_details.entry_allowance || 'SINGLE_ENTRY'}
                    </span>
                  </div>
                </div>
              )}

              {pendingGateAction && pendingGateAction.execution_status === 'PENDING_CONFIRM' && (
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleConfirmOnlinePending()}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-4 text-xs font-bold text-slate-950 disabled:opacity-50"
                  >
                    <Check className="h-4 w-4" />
                    <span>{isRtl ? 'تأكيد وتسجيل دخول الضيف' : 'Confirm & Log Guest Entry'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleCancelOnlinePending()}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                  >
                    <X className="h-4 w-4" />
                    <span>{isRtl ? 'إلغاء' : 'Cancel'}</span>
                  </button>
                </div>
              )}

              {offlinePendingVerify && offlinePendingVerify.verdict === 'APPROVED' && (
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => commitOfflineAdmission(offlinePendingVerify.passRow)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-4 text-xs font-bold text-slate-950"
                  >
                    <Check className="h-4 w-4" />
                    <span>{isRtl ? 'تأكيد وتسجيل الدخول (وضع عدم الاتصال)' : 'Confirm & Queue Offline Entry'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setOfflinePendingVerify(null)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                  >
                    <X className="h-4 w-4" />
                    <span>{isRtl ? 'إلغاء' : 'Cancel'}</span>
                  </button>
                </div>
              )}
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
                headerAr: 'الصلاحية والحالة',
                headerEn: 'Validity & Status',
                render: (r) => {
                  const nowMs = Date.now();
                  const vf = parseUtcTimestamp(r.valid_from);
                  const vu = parseUtcTimestamp(r.valid_until);
                  const isExp = Boolean(vu && nowMs > vu.getTime());
                  const isNotYet = Boolean(vf && nowMs < vf.getTime());
                  return (
                    <div className="space-y-1">
                      <span
                        className={`inline-block rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                          r.is_checked_in
                            ? 'bg-emerald-500/20 text-emerald-500'
                            : isExp
                              ? 'bg-rose-500/20 text-rose-500'
                              : isNotYet
                                ? 'bg-amber-500/20 text-amber-500'
                                : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                        }`}
                      >
                        {r.is_checked_in
                          ? isRtl
                            ? 'تم الدخول ✓'
                            : 'Checked In ✓'
                          : isExp
                            ? isRtl
                              ? 'منتهي الصلاحية'
                              : 'Expired'
                            : isNotYet
                              ? isRtl
                                ? 'قبل الموعد'
                                : 'Not Yet Active'
                              : isRtl
                                ? 'صالح للدخول'
                                : 'Valid'}
                      </span>
                      {r.valid_from && r.valid_until && (
                        <div dir="ltr" className="font-mono text-[10px] text-slate-500">
                          {r.valid_from.slice(0, 16).replace('T', ' ')} → {r.valid_until.slice(0, 16).replace('T', ' ')}
                        </div>
                      )}
                    </div>
                  );
                },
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

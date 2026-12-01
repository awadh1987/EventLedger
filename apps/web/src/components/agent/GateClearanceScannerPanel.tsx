'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  CheckCircle2,
  Loader2,
  QrCode,
  ShieldAlert,
  Square,
  Upload,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import { useAgentDock } from '@/components/agent/AgentDockProvider';
import { LiveQrCameraScanner } from '@/components/agent/LiveQrCameraScanner';
import { apiFetch } from '@/lib/api';
import { decodeQrFromImageFile, tryNativeCapacitorQrScan } from '@/lib/qr-decoder';
import type {
  AgentActionAuditItem,
  AgentGatePassDetails,
  AgentGateVerifyResponse,
  AgentPortalRealm,
} from '@/lib/types';

export function GateClearanceScannerPanel({
  locale,
  effectiveRealm,
  effectiveSlug,
  conversationId,
  eventIdFilter,
  openLiveCameraSignal,
  onActionConfirmed,
  onStagedProposal,
  onError,
}: {
  locale: 'ar' | 'en';
  effectiveRealm: AgentPortalRealm | null;
  effectiveSlug: string;
  conversationId?: string | null;
  eventIdFilter?: string;
  openLiveCameraSignal?: number;
  onActionConfirmed?: (resultSummary: Record<string, unknown>, passDetails: AgentGatePassDetails | null) => void;
  onStagedProposal?: (action: AgentActionAuditItem) => void;
  onError?: (msg: string) => void;
}) {
  const { voice, isOnline } = useAgentDock();
  const isRtl = locale === 'ar';
  const tr = useCallback((ar: string, en: string) => (isRtl ? ar : en), [isRtl]);

  const [qrInput, setQrInput] = useState('');
  const [liveCameraOpen, setLiveCameraOpen] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [result, setResult] = useState<AgentGateVerifyResponse | null>(null);
  const [pendingAction, setPendingAction] = useState<AgentActionAuditItem | null>(null);

  const uploadFileRef = useRef<HTMLInputElement>(null);

  const speakClauses = useCallback(
    (res: AgentGateVerifyResponse) => {
      voice.prepareNewVoiceTurn(conversationId ?? null);
      const clauses = Array.isArray(res.voice_clauses) ? res.voice_clauses : [];
      if (clauses.length > 0) {
        clauses.forEach((pkt) => voice.enqueueClause(pkt, { conversationId: conversationId ?? null }));
      } else if (res.spoken_announcement) {
        voice.enqueueClause({
          index: 0,
          text: res.spoken_announcement,
          char_start: 0,
          char_end: res.spoken_announcement.length,
          estimated_duration_ms: 2200,
          lang_tag: locale === 'ar' ? 'ar-YE' : 'en-US',
          voice_gender: 'FEMALE',
          voice_tone: 'FORMAL',
          speaking_rate: 1.0,
        });
      }
    },
    [conversationId, locale, voice]
  );

  const applyVerifyResult = useCallback(
    (res: AgentGateVerifyResponse) => {
      setResult(res);
      setPendingAction(res.pending_action ?? null);
      if (res.pending_action) {
        onStagedProposal?.(res.pending_action);
      }
      speakClauses(res);
    },
    [onStagedProposal, speakClauses]
  );

  const verifyQrPayload = useCallback(
    async (rawPayload: string) => {
      const clean = rawPayload.trim();
      if (!clean || !effectiveRealm || verifying) return;
      if (!isOnline) {
        onError?.(
          tr(
            'فحص البوابة بالذكاء الاصطناعي يتطلب اتصالاً؛ استخدم صفحة البوابة /gate للتحقق المحلي.',
            'Online connection required here; use /gate Offline Manifest mode when disconnected.'
          )
        );
        return;
      }

      setVerifying(true);
      try {
        const res = await apiFetch<AgentGateVerifyResponse>(
          '/api/v1/agent/gate/verify',
          {
            method: 'POST',
            silentProgress: true,
            realmOverride: effectiveRealm,
            slugOverride: effectiveSlug || undefined,
            body: {
              qr_payload: clean,
              event_id: eventIdFilter || undefined,
              locale,
              stage_checkin_proposal: true,
              synthesize_audio: true,
              conversation_id: conversationId || undefined,
            },
          },
          effectiveSlug || undefined
        );
        applyVerifyResult(res);
      } catch (err) {
        onError?.(err instanceof Error ? err.message : tr('تعذر فحص التصريح.', 'Failed to verify gate clearance.'));
      } finally {
        setVerifying(false);
      }
    },
    [
      applyVerifyResult,
      conversationId,
      effectiveRealm,
      effectiveSlug,
      eventIdFilter,
      isOnline,
      locale,
      onError,
      tr,
      verifying,
    ]
  );

  const handleVerifyQr = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    await verifyQrPayload(qrInput);
  };

  const handleStartLiveCamera = useCallback(async () => {
    if (verifying) return;
    if (liveCameraOpen) {
      setLiveCameraOpen(false);
      return;
    }

    const capRes = await tryNativeCapacitorQrScan(locale);
    if (capRes.status === 'SCANNED') {
      setQrInput(capRes.raw);
      await verifyQrPayload(capRes.raw);
      return;
    }
    if (capRes.status === 'CANCELLED') {
      return;
    }
    if (capRes.status === 'PERMISSION_DENIED') {
      onError?.(tr('يرجى السماح بالوصول إلى الكاميرا لمسح رمز QR.', 'Please allow camera permission to scan QR codes.'));
      return;
    }

    setLiveCameraOpen(true);
  }, [liveCameraOpen, locale, onError, tr, verifying, verifyQrPayload]);

  useEffect(() => {
    if (openLiveCameraSignal && openLiveCameraSignal > 0) {
      setLiveCameraOpen(true);
    }
  }, [openLiveCameraSignal]);

  const handleUploadedImage = async (file: File) => {
    if (!effectiveRealm || verifying) return;
    if (!isOnline) {
      onError?.(
        tr(
          'فحص صورة التصريح يتطلب اتصالاً؛ استخدم صفحة البوابة /gate للتحقق المحلي.',
          'Online connection required; use /gate Offline Manifest mode when disconnected.'
        )
      );
      return;
    }
    setVerifying(true);
    try {
      const qrHint = await decodeQrFromImageFile(file);
      if (qrHint) {
        setQrInput(qrHint);
      }

      const fd = new FormData();
      fd.append('file', file);
      if (qrHint) fd.append('qr_hint', qrHint);
      if (eventIdFilter) fd.append('event_id', eventIdFilter);
      fd.append('locale', locale);
      fd.append('stage_checkin_proposal', 'true');
      fd.append('synthesize_audio', 'true');
      if (conversationId) fd.append('conversation_id', conversationId);

      const res = await apiFetch<AgentGateVerifyResponse>(
        '/api/v1/agent/gate/verify-image',
        {
          method: 'POST',
          formData: fd,
          silentProgress: true,
          realmOverride: effectiveRealm,
          slugOverride: effectiveSlug || undefined,
        },
        effectiveSlug || undefined
      );
      applyVerifyResult(res);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : tr('تعذر قراءة صورة التصريح.', 'Failed to inspect pass image.'));
    } finally {
      setVerifying(false);
    }
  };

  const handleConfirmEntry = async () => {
    if (!pendingAction || !effectiveRealm || confirmBusy) return;
    setConfirmBusy(true);
    try {
      const res = await apiFetch<{ status: string; action: AgentActionAuditItem }>(
        `/api/v1/agent/actions/${pendingAction.action_id}/confirm`,
        {
          method: 'POST',
          silentProgress: true,
          realmOverride: effectiveRealm,
          slugOverride: effectiveSlug || undefined,
        },
        effectiveSlug || undefined
      );
      if (res?.action) {
        setPendingAction(res.action);
        if (res.action.execution_status === 'CONFIRMED_EXECUTED') {
          setResult((prev) =>
            prev && prev.pass_details
              ? { ...prev, pass_details: { ...prev.pass_details, is_checked_in: true } }
              : prev
          );
          onActionConfirmed?.(res.action.result_summary || {}, result?.pass_details ?? null);
        }
      }
    } catch (err) {
      onError?.(err instanceof Error ? err.message : tr('تعذر تسجيل الدخول.', 'Failed to confirm check-in.'));
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleCancelEntry = async () => {
    if (!pendingAction || !effectiveRealm || confirmBusy) return;
    setConfirmBusy(true);
    try {
      const res = await apiFetch<{ status: string; action: AgentActionAuditItem }>(
        `/api/v1/agent/actions/${pendingAction.action_id}/cancel`,
        {
          method: 'POST',
          silentProgress: true,
          realmOverride: effectiveRealm,
          slugOverride: effectiveSlug || undefined,
        },
        effectiveSlug || undefined
      );
      if (res?.action) setPendingAction(res.action);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : tr('تعذر إلغاء الإجراء.', 'Failed to cancel action.'));
    } finally {
      setConfirmBusy(false);
    }
  };

  const verdictStyle =
    result?.verdict === 'APPROVED'
      ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
      : result?.verdict === 'WRONG_EVENT_OR_TENANT' || result?.verdict === 'NOT_YET_VALID'
        ? 'border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300'
        : 'border-rose-500/50 bg-rose-500/10 text-rose-700 dark:text-rose-300';

  const verdictLabel =
    result?.verdict === 'APPROVED'
      ? tr('تم الاعتماد — يمكن للضيف الدخول', 'APPROVED — Guest May Enter')
      : result?.verdict === 'ALREADY_USED'
        ? tr('تصريح مستخدم مسبقاً', 'ALREADY USED')
        : result?.verdict === 'EXPIRED'
          ? tr('منتهي الصلاحية — يُمنع الدخول', 'EXPIRED PASS — Entry Denied')
          : result?.verdict === 'NOT_YET_VALID'
            ? tr('لم يبدأ وقت صلاحية التصريح بعد', 'NOT YET ACTIVE — Outside Entry Window')
            : result?.verdict === 'WRONG_EVENT_OR_TENANT'
              ? tr('تصريح لفعالية أو منشأة أخرى', 'WRONG EVENT OR VENUE')
              : tr('تصريح غير صالح أو غير معتمد', 'INVALID OR NOT FOUND');

  return (
    <div className="space-y-2.5 rounded-xl border border-[var(--brand-primary,#D4AF37)]/45 bg-white p-3 text-xs shadow-sm dark:bg-slate-900/80">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
          <QrCode className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
          <span>{tr('فحص تصريح البوابة والتحقق الصوتي', 'Gate QR Clearance & Spoken Check')}</span>
        </div>
        <span className="rounded bg-[var(--brand-primary,#D4AF37)]/15 px-1.5 py-0.5 text-[10px] font-bold text-[#D4AF37]">
          {tr('البوابة الأمنية', 'SECURITY GATE')}
        </span>
      </div>

      <form onSubmit={(e) => void handleVerifyQr(e)} className="flex flex-wrap gap-1.5">
        <input
          ref={uploadFileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void handleUploadedImage(f);
          }}
        />
        <input
          dir="ltr"
          value={qrInput}
          onChange={(e) => setQrInput(e.target.value)}
          placeholder="QR-EVT-..."
          className="min-h-[36px] min-w-[130px] flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 font-mono text-xs outline-none focus:border-[var(--brand-primary,#D4AF37)] dark:border-slate-800 dark:bg-slate-950"
        />
        <button
          type="submit"
          disabled={verifying || !qrInput.trim()}
          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 font-bold text-slate-950 disabled:opacity-50"
        >
          {verifying ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
          <span>{tr('فحص', 'Verify')}</span>
        </button>
        <button
          type="button"
          disabled={verifying}
          onClick={() => void handleStartLiveCamera()}
          title={tr('تشغيل الكاميرا المباشرة لمسح QR', 'Open live camera QR scanner')}
          className={`inline-flex min-h-[36px] items-center gap-1 rounded-lg border px-2.5 font-bold transition disabled:opacity-50 ${
            liveCameraOpen
              ? 'border-rose-500/50 bg-rose-500/15 text-rose-700 dark:text-rose-300'
              : 'border-[var(--brand-primary,#D4AF37)]/60 bg-[var(--brand-primary,#D4AF37)]/10 text-amber-800 hover:bg-[var(--brand-primary,#D4AF37)] hover:text-slate-950 dark:text-[#D4AF37]'
          }`}
        >
          <Camera className="h-3.5 w-3.5" />
          <span>{liveCameraOpen ? tr('إيقاف الكاميرا', 'Stop Cam') : tr('مسح بالكاميرا', 'Scan Camera')}</span>
        </button>
        <button
          type="button"
          disabled={verifying}
          onClick={() => uploadFileRef.current?.click()}
          title={tr('رفع صورة أو ملف للتصريح كخيار بديل', 'Upload pass image as secondary option')}
          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 font-semibold text-slate-700 hover:border-[var(--brand-primary,#D4AF37)] disabled:opacity-50 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200"
        >
          <Upload className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">{tr('رفع صورة / ملف', 'Upload Image')}</span>
        </button>
      </form>

      <LiveQrCameraScanner
        locale={locale}
        active={liveCameraOpen}
        compact
        onDecoded={(decoded) => {
          setLiveCameraOpen(false);
          setQrInput(decoded);
          void verifyQrPayload(decoded);
        }}
        onClose={() => setLiveCameraOpen(false)}
        onRequestFileUpload={() => uploadFileRef.current?.click()}
      />

      {result && (
        <div className={`space-y-2 rounded-xl border p-2.5 ${verdictStyle}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-extrabold">
              {result.verdict === 'APPROVED' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : (
                <XCircle className="h-4 w-4 shrink-0" />
              )}
              <span>{verdictLabel}</span>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => speakClauses(result)}
                className="inline-flex items-center gap-1 rounded-md border border-current/30 px-2 py-0.5 text-[10px] font-bold hover:opacity-80"
              >
                <Volume2 className="h-3 w-3" />
                <span>{tr('نطق', 'Speak')}</span>
              </button>
              {voice.isSpeaking && (
                <button
                  type="button"
                  onClick={() => void voice.bargeIn()}
                  className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2 py-0.5 text-[10px] font-bold text-white"
                >
                  <Square className="h-2.5 w-2.5 fill-current" />
                  <span>{tr('إيقاف', 'Stop')}</span>
                </button>
              )}
            </div>
          </div>

          <div className="text-[11px] font-semibold">{result.spoken_announcement}</div>

          {result.pass_details && (
            <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-current/20 bg-white/80 p-2 text-[11px] text-slate-800 dark:bg-slate-950/70 dark:text-slate-200">
              <div>
                <span className="text-slate-400">{tr('الضيف: ', 'Guest: ')}</span>
                <span className="font-bold">{result.pass_details.guest_display_name}</span>
              </div>
              <div>
                <span className="text-slate-400">{tr('الفئة والعدد: ', 'Tier & Count: ')}</span>
                <span dir="ltr" className="font-mono font-bold">
                  {result.pass_details.vip_tier} · x{result.pass_details.party_count}
                </span>
              </div>
              {result.pass_details.event_code && (
                <div>
                  <span className="text-slate-400">{tr('الفعالية: ', 'Event: ')}</span>
                  <span dir="ltr" className="font-mono font-bold">
                    {result.pass_details.event_code}
                  </span>
                </div>
              )}
              {result.pass_details.hall_name && (
                <div>
                  <span className="text-slate-400">{tr('القاعة: ', 'Hall: ')}</span>
                  <span className="font-bold">{result.pass_details.hall_name}</span>
                </div>
              )}
              <div className="col-span-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-1 text-[10px] dark:border-slate-800">
                <span>
                  {tr('الصلاحية:', 'Validity:')}{' '}
                  <span dir="ltr" className="font-mono font-bold">
                    {result.pass_details.valid_from.slice(0, 16).replace('T', ' ')} →{' '}
                    {result.pass_details.valid_until.slice(0, 16).replace('T', ' ')}
                  </span>
                </span>
                <span dir="ltr" className="font-mono text-slate-500">
                  {result.pass_details.entry_allowance || 'SINGLE_ENTRY'}
                </span>
              </div>
            </div>
          )}

          {result.injection_detected && (
            <div className="flex items-center gap-1 text-[10px] font-bold text-rose-600 dark:text-rose-300">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
              <span>{tr('تم حجب محاولة حقن تعليمات داخل الكود.', 'Injection directive blocked cleanly.')}</span>
            </div>
          )}

          {pendingAction && pendingAction.execution_status === 'PENDING_CONFIRM' && (
            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                disabled={confirmBusy}
                onClick={() => void handleConfirmEntry()}
                className="inline-flex min-h-[34px] flex-1 items-center justify-center gap-1 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 font-bold text-slate-950 disabled:opacity-50"
              >
                {confirmBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Check className="h-3.5 w-3.5" />}
                <span>{tr('تأكيد وتسجيل دخول الضيف', 'Confirm & Log Guest Entry')}</span>
              </button>
              <button
                type="button"
                disabled={confirmBusy}
                onClick={() => void handleCancelEntry()}
                className="inline-flex min-h-[34px] items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-3 font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
                <span>{tr('إلغاء', 'Cancel')}</span>
              </button>
            </div>
          )}

          {pendingAction?.execution_status === 'CONFIRMED_EXECUTED' && (
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{tr('تم تسجيل دخول الضيف رسمياً في السجل.', 'Guest entry logged and audited.')}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

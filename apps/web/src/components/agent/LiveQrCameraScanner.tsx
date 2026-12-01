'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, RefreshCw, Upload, X } from 'lucide-react';
import { decodeQrFromVideoElement, getNativeQrBarcodeDetector } from '@/lib/qr-decoder';

export function LiveQrCameraScanner({
  locale,
  active,
  onDecoded,
  onClose,
  onRequestFileUpload,
  compact = false,
}: {
  locale: 'ar' | 'en';
  active: boolean;
  onDecoded: (qrPayload: string) => void;
  onClose?: () => void;
  onRequestFileUpload?: () => void;
  compact?: boolean;
}) {
  const isRtl = locale === 'ar';
  const tr = useCallback((ar: string, en: string) => (isRtl ? ar : en), [isRtl]);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const busyFrameRef = useRef(false);
  const onDecodedRef = useRef(onDecoded);
  onDecodedRef.current = onDecoded;

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [statusText, setStatusText] = useState<string>('');
  const [retryTick, setRetryTick] = useState(0);

  const stopCamera = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    busyFrameRef.current = false;
    setCameraReady(false);
  }, []);

  useEffect(() => {
    if (!active) {
      stopCamera();
      return;
    }

    let cancelled = false;
    setCameraError(null);
    setCameraReady(false);
    setStatusText(tr('جارٍ تشغيل الكاميرا المباشرة...', 'Starting live camera preview...'));

    const start = async () => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          tr(
            'الكاميرا المباشرة غير متاحة في هذا المتصفح (تحقق من HTTPS أو أذونات المتصفح). يمكنك رفع صورة أو إدخال الرمز يدوياً.',
            'Live camera streaming is unavailable in this browser context. Upload an image or enter the QR code manually.'
          )
        );
        return;
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
      } catch (firstErr) {
        const errName = firstErr instanceof Error ? firstErr.name : '';
        if (errName === 'NotAllowedError' || errName === 'SecurityError') {
          if (!cancelled) {
            setCameraError(
              tr(
                'تم رفض إذن الوصول إلى الكاميرا. اسمح بالوصول للكاميرا من إعدادات المتصفح/التطبيق ثم أعد المحاولة.',
                'Camera permission denied. Allow camera access in browser/app settings and retry.'
              )
            );
          }
          return;
        }
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        } catch (fallbackErr) {
          if (!cancelled) {
            const fbName = fallbackErr instanceof Error ? fallbackErr.name : '';
            setCameraError(
              fbName === 'NotFoundError' || fbName === 'DevicesNotFoundError'
                ? tr(
                    'لم يتم العثور على كاميرا متصلة بهذا الجهاز. يمكنك رفع صورة تصريح أو إدخال رمز QR يدوياً.',
                    'No camera device detected on this device. Upload a pass image or enter the QR token manually.'
                  )
                : fallbackErr instanceof Error
                  ? fallbackErr.message
                  : tr('تعذر فتح الكاميرا المباشرة.', 'Failed to open live camera stream.')
            );
          }
          return;
        }
      }

      if (cancelled) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        try {
          await videoRef.current.play();
        } catch {
          // play() may auto-resolve cleanly via autoPlay + playsInline
        }
      }

      setCameraReady(true);
      setStatusText(tr('وجّه الكاميرا نحو رمز QR لقراءته تلقائياً...', 'Point the camera at the QR code to scan automatically...'));

      const detector = getNativeQrBarcodeDetector();
      if (!canvasRef.current) {
        canvasRef.current = document.createElement('canvas');
      }
      const canvas = canvasRef.current;

      timerRef.current = window.setInterval(async () => {
        if (cancelled || busyFrameRef.current || !videoRef.current) return;
        busyFrameRef.current = true;
        try {
          const decoded = await decodeQrFromVideoElement(videoRef.current, canvas, detector);
          if (decoded && !cancelled) {
            stopCamera();
            onDecodedRef.current(decoded);
          }
        } catch {
          // Ignore transient video frame errors
        } finally {
          busyFrameRef.current = false;
        }
      }, 200);
    };

    void start();
    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [active, facingMode, retryTick, stopCamera, tr]);

  if (!active) return null;

  return (
    <div className="space-y-2 rounded-xl border border-[var(--brand-primary,#D4AF37)]/50 bg-slate-950 p-2.5 text-xs text-white">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-bold text-[#D4AF37]">
          <Camera className="h-3.5 w-3.5" />
          <span>{tr('كاميرا مسح QR المباشرة', 'Live QR Camera Scanner')}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'))}
            title={tr('تبديل الكاميرا الأمامية/الخلفية', 'Switch Camera')}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] font-semibold text-slate-200 hover:border-[#D4AF37]"
          >
            <RefreshCw className="h-3 w-3" />
            <span>{tr('تبديل', 'Flip')}</span>
          </button>
          {onClose && (
            <button
              type="button"
              onClick={() => {
                stopCamera();
                onClose();
              }}
              aria-label={tr('إغلاق الكاميرا', 'Close Camera')}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2 py-1 text-[10px] font-bold text-rose-300 hover:bg-rose-500/25"
            >
              <X className="h-3 w-3" />
              <span>{tr('إغلاق', 'Close')}</span>
            </button>
          )}
        </div>
      </div>

      {cameraError ? (
        <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-amber-200">
          <p className="leading-relaxed">{cameraError}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setRetryTick((t) => t + 1)}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 py-1.5 text-[11px] font-bold text-slate-950"
            >
              <RefreshCw className="h-3 w-3" />
              <span>{tr('إعادة تشغيل الكاميرا', 'Retry Camera')}</span>
            </button>
            {onRequestFileUpload && (
              <button
                type="button"
                onClick={() => {
                  stopCamera();
                  onClose?.();
                  onRequestFileUpload();
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-600 bg-slate-900 px-3 py-1.5 text-[11px] font-semibold text-white hover:border-[#D4AF37]"
              >
                <Upload className="h-3 w-3" />
                <span>{tr('رفع صورة / ملف', 'Upload Image/File')}</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div
            className={`relative overflow-hidden rounded-xl border border-slate-700 bg-black ${
              compact ? 'aspect-[4/3] max-h-56 w-full' : 'aspect-video w-full'
            }`}
          >
            <video ref={videoRef} playsInline autoPlay muted className="h-full w-full object-cover" />
            <div className="pointer-events-none absolute inset-4 rounded-xl border-2 border-dashed border-[#D4AF37]/80" />
            {!cameraReady && (
              <div className="absolute inset-0 flex items-center justify-center bg-slate-950/70 text-[11px] text-slate-200">
                {tr('جاري الاتصال بالكاميرا...', 'Connecting camera...')}
              </div>
            )}
          </div>
          <p className="text-[11px] text-slate-300">{statusText}</p>
        </>
      )}
    </div>
  );
}

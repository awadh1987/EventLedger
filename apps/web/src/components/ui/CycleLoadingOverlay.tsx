'use client';

import React, { useEffect, useState } from 'react';

interface CycleSpinnerProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const RAY_ANGLES = Array.from({ length: 12 }, (_, idx) => idx * 30);

export function CycleSpinner({ size = 'md', className = '' }: CycleSpinnerProps) {
  const dims =
    size === 'sm'
      ? { box: 'h-5 w-5', rayW: 'h-[4.5px] w-[1.8px]', origin: '50% 10px', offset: '-top-[0px]' }
      : size === 'lg'
        ? { box: 'h-12 w-12', rayW: 'h-[10px] w-[3.4px]', origin: '50% 24px', offset: '-top-[1px]' }
        : { box: 'h-9 w-9', rayW: 'h-[8px] w-[2.8px]', origin: '50% 18px', offset: '-top-[0.5px]' };

  return (
    <div
      className={`relative inline-flex items-center justify-center select-none ${dims.box} ${className}`}
      aria-hidden="true"
    >
      {RAY_ANGLES.map((deg, idx) => (
        <span
          key={deg}
          style={{
            transform: `translateX(-50%) rotate(${deg}deg)`,
            transformOrigin: dims.origin,
            animation: `elCycleRayFade 1.2s linear infinite`,
            animationDelay: `${-(1.2 - idx * 0.1).toFixed(2)}s`,
          }}
          className={`absolute left-1/2 ${dims.offset} ${dims.rayW} rounded-full bg-[var(--brand-primary,#D4AF37)] will-change-[opacity]`}
        />
      ))}
      <style jsx>{`
        @keyframes elCycleRayFade {
          0% {
            opacity: 1;
          }
          25% {
            opacity: 0.72;
          }
          65% {
            opacity: 0.26;
          }
          100% {
            opacity: 0.14;
          }
        }
      `}</style>
    </div>
  );
}

interface CycleLoadingOverlayProps {
  open?: boolean;
  mode?: 'screen' | 'popup';
  titleAr?: string;
  titleEn?: string;
  detailAr?: string;
  detailEn?: string;
  isRtl?: boolean;
}

export function CycleLoadingOverlay({
  open = true,
  mode = 'screen',
  titleAr = 'جاري التحميل...',
  titleEn = 'Loading...',
  detailAr = 'يرجى الانتظار أثناء إتمام العملية',
  detailEn = 'Please wait while the operation completes',
  isRtl = false,
}: CycleLoadingOverlayProps) {
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!open) {
      setElapsedSec(0);
      return;
    }
    const timer = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [open]);

  if (!open) return null;

  const title = isRtl ? titleAr : titleEn;
  const detail = isRtl ? detailAr : detailEn;

  if (mode === 'popup') {
    return (
      <div
        dir={isRtl ? 'rtl' : 'ltr'}
        role="dialog"
        aria-modal="true"
        aria-live="assertive"
        className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]"
      >
        <div className="w-full max-w-sm rounded-3xl border border-amber-500/35 bg-white/95 p-6 text-center shadow-2xl dark:border-[var(--brand-primary,#D4AF37)]/40 dark:bg-slate-900/95">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-slate-950 shadow-lg shadow-[var(--brand-primary,#D4AF37)]/25 ring-1 ring-[var(--brand-primary,#D4AF37)]/50">
            <CycleSpinner size="lg" />
          </div>
          <h3 className="text-base font-bold text-slate-900 dark:text-white">{title}</h3>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
            {detail}
          </p>
          <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-amber-500/15 dark:bg-slate-800">
            <div className="h-full w-2/5 animate-pulse rounded-full bg-[var(--brand-primary,#D4AF37)]" />
          </div>
          <div className="mt-3 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
            <span>{isRtl ? 'إيفنت ليدجر • قيد التنفيذ' : 'EventLedger • Processing'}</span>
            <span dir="ltr" className="font-mono">
              {elapsedSec}s
            </span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      role="status"
      aria-live="polite"
      className="fixed inset-0 z-[9990] flex flex-col items-center justify-center bg-slate-50/80 p-4 backdrop-blur-[2px] dark:bg-slate-950/80"
    >
      <div className="flex h-20 w-20 items-center justify-center rounded-2xl bg-slate-950 shadow-xl shadow-[var(--brand-primary,#D4AF37)]/25 ring-1 ring-[var(--brand-primary,#D4AF37)]/50">
        <CycleSpinner size="lg" />
      </div>
      <span className="mt-3 rounded-full bg-white/95 px-3.5 py-1 text-xs font-semibold text-slate-800 shadow-sm ring-1 ring-amber-500/30 dark:bg-slate-900/95 dark:text-slate-100 dark:ring-[var(--brand-primary,#D4AF37)]/40">
        {title}
      </span>
    </div>
  );
}

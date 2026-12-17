'use client';

import React, { useEffect, useId } from 'react';
import { ArrowLeft, ArrowRight, X } from 'lucide-react';

export interface ModalOverlayProps {
  open: boolean;
  onClose: () => void;
  onBack?: () => void;
  backLabelAr?: string;
  backLabelEn?: string;
  busy?: boolean;
  locale?: 'ar' | 'en';
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  headerExtra?: React.ReactNode;
  maxWidthClass?: string;
  variant?: 'modal' | 'drawer';
  tone?: 'default' | 'dark';
  children: React.ReactNode;
}

/**
 * Shared accessible modal & slide-over drawer container with Escape key,
 * backdrop click dismissal, busy lock guard, optional RTL/LTR Back arrow,
 * sticky top header, explicit Close (×), and top/viewport safe scrolling.
 */
export function ModalOverlay({
  open,
  onClose,
  onBack,
  backLabelAr = 'رجوع',
  backLabelEn = 'Back',
  busy = false,
  locale = 'ar',
  title,
  subtitle,
  headerExtra,
  maxWidthClass = 'max-w-lg',
  variant = 'modal',
  tone = 'default',
  children,
}: ModalOverlayProps) {
  const titleId = useId();
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);
  const BackIcon = isRtl ? ArrowRight : ArrowLeft;

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.stopPropagation();
        onClose();
      }
    };
    const onCloseTopLayer = (e: Event) => {
      if (busy) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('el:close-top-layer', onCloseTopLayer);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('el:close-top-layer', onCloseTopLayer);
    };
  }, [open, busy, onClose]);

  if (!open) return null;

  const isDark = tone === 'dark';
  const panelToneCls = isDark
    ? 'border-slate-800 bg-slate-900 text-white'
    : 'border-slate-200 bg-white text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100';
  const headerToneCls = isDark
    ? 'border-slate-800 bg-slate-900/95'
    : 'border-slate-200/80 bg-white/95 dark:border-slate-800 dark:bg-slate-900/95';

  const outerCls =
    variant === 'drawer'
      ? 'fixed inset-0 z-[60] flex justify-end bg-slate-950/75 backdrop-blur-sm'
      : 'fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-slate-950/75 px-3 pb-6 pt-16 backdrop-blur-sm sm:items-center sm:p-4 sm:pt-20';

  const panelCls =
    variant === 'drawer'
      ? `h-full max-h-screen w-full max-w-[min(42rem,calc(100vw-1rem))] min-w-0 overflow-y-auto overflow-x-clip border-s p-4 pt-4 shadow-2xl sm:p-6 sm:pt-5 ${panelToneCls}`
      : `sm-modal-pop w-full max-w-[calc(100vw-1.5rem)] ${maxWidthClass} max-h-[calc(100vh-5.5rem)] min-w-0 overflow-y-auto overflow-x-clip rounded-2xl border p-4 shadow-2xl sm:p-5 ${panelToneCls}`;

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onClose();
        }
      }}
      className={outerCls}
    >
      <div className={panelCls}>
        <div
          className={`sticky top-0 z-20 -mx-4 -mt-4 mb-4 flex items-start justify-between gap-2 border-b px-4 py-3 backdrop-blur sm:-mx-5 sm:-mt-5 sm:px-5 ${
            variant === 'drawer' ? 'sm:-mx-6 sm:-mt-5 sm:px-6' : ''
          } ${headerToneCls}`}
        >
          <div className="flex min-w-0 flex-1 items-start gap-2.5 text-start">
            {onBack && (
              <button
                type="button"
                disabled={busy}
                onClick={onBack}
                aria-label={tr(backLabelAr, backLabelEn)}
                title={tr(backLabelAr, backLabelEn)}
                className={`mt-0.5 inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border px-2 text-xs font-semibold transition disabled:pointer-events-none disabled:opacity-45 ${
                  isDark
                    ? 'border-slate-700 bg-slate-800 text-slate-200 hover:border-[var(--brand-primary,#D4AF37)]'
                    : 'border-slate-300 bg-slate-100 text-slate-700 hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                }`}
              >
                <BackIcon className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{tr(backLabelAr, backLabelEn)}</span>
              </button>
            )}
            <div className="min-w-0 flex-1 break-words">
              <div id={titleId} className="text-sm font-bold leading-snug sm:text-base">
                {title}
              </div>
              {subtitle && <div className="mt-0.5 break-words text-xs text-slate-500 dark:text-slate-400">{subtitle}</div>}
              {headerExtra && <div className="mt-1.5 flex flex-wrap items-center gap-1.5">{headerExtra}</div>}
            </div>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label={tr('إغلاق', 'Close')}
            title={tr('إغلاق', 'Close')}
            className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition disabled:pointer-events-none disabled:opacity-40 ${
              isDark
                ? 'border-slate-700 text-slate-300 hover:border-slate-500 hover:text-white'
                : 'border-slate-200 text-slate-500 hover:border-slate-400 hover:text-slate-900 dark:border-slate-700 dark:text-slate-400 dark:hover:text-white'
            }`}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-w-0 space-y-4">{children}</div>
      </div>
    </div>
  );
}

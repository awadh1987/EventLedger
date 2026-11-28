'use client';

import React, { useEffect } from 'react';
import { AlertTriangle, Loader2, X } from 'lucide-react';

export interface ConfirmActionModalProps {
  open: boolean;
  locale?: 'ar' | 'en';
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'warning' | 'primary';
  loading?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export function ConfirmActionModal({
  open,
  locale = 'ar',
  title,
  description,
  confirmLabel,
  cancelLabel,
  tone = 'danger',
  loading = false,
  onConfirm,
  onCancel,
}: ConfirmActionModalProps) {
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !loading) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, loading, onCancel]);

  if (!open) return null;

  const confirmCls =
    tone === 'danger'
      ? 'bg-rose-600 text-white hover:bg-rose-700'
      : tone === 'warning'
        ? 'bg-amber-500 text-slate-950 hover:bg-amber-400'
        : 'bg-[var(--brand-primary,#D4AF37)] text-slate-950 hover:brightness-105';

  const iconWrapCls =
    tone === 'danger'
      ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
      : tone === 'warning'
        ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
        : 'bg-amber-500/15 text-[var(--brand-primary,#D4AF37)]';

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-action-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !loading) {
          onCancel();
        }
      }}
      className="fixed inset-0 z-[70] flex items-start justify-center overflow-y-auto bg-slate-950/70 px-3 pb-6 pt-16 backdrop-blur-sm sm:items-center sm:p-4 sm:pt-20"
    >
      <div className="max-h-[calc(100vh-5.5rem)] w-full max-w-[min(28rem,calc(100vw-1.5rem))] min-w-0 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 text-start text-slate-900 shadow-2xl dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${iconWrapCls}`}>
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div className="min-w-0 space-y-1">
              <h3 id="confirm-action-title" className="break-words text-sm font-bold sm:text-base">
                {title}
              </h3>
              <p className="break-words text-xs leading-relaxed text-slate-600 dark:text-slate-300">{description}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            aria-label={tr('إغلاق', 'Close')}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-400 hover:text-slate-700 disabled:opacity-40 dark:border-slate-700 dark:hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            className="min-h-[38px] rounded-xl border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {cancelLabel || tr('إلغاء', 'Cancel')}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void onConfirm()}
            className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl px-4 text-xs font-bold transition disabled:opacity-50 ${confirmCls}`}
          >
            {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{confirmLabel || tr('تأكيد التنفيذ', 'Confirm')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

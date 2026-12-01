'use client';

import React, { useEffect, useState } from 'react';
import { isNativeRuntime } from '@/lib/api';

function scrubSensitiveMessage(raw?: string | null): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  return clean
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{12,}|AQ\.[A-Za-z0-9_-]{12,})\b/g, '[REDACTED]')
    .slice(0, 180);
}

function detectClientLocale(): 'ar' | 'en' {
  if (typeof window !== 'undefined') {
    const path = window.location.pathname || '';
    if (/^\/en(?:\/|$)/i.test(path)) return 'en';
    if (/^\/ar(?:\/|$)/i.test(path)) return 'ar';
  }
  if (typeof document !== 'undefined') {
    const docLang = (document.documentElement?.lang || '').toLowerCase();
    if (docLang.startsWith('en')) return 'en';
  }
  return 'ar';
}

export function AppErrorFallback({
  error,
  reset,
  localeOverride,
}: {
  error: (Error & { digest?: string }) | null | undefined;
  reset?: () => void;
  localeOverride?: 'ar' | 'en';
}) {
  const [locale, setLocale] = useState<'ar' | 'en'>(localeOverride || 'ar');

  useEffect(() => {
    if (!localeOverride) {
      setLocale(detectClientLocale());
    }
  }, [localeOverride]);

  const isRtl = locale === 'ar';
  const scrubbedMsg = scrubSensitiveMessage(error?.message);
  const errorName = error?.name && error.name !== 'Error' ? error.name : '';
  const digest = error?.digest ? String(error.digest).slice(0, 32) : '';

  const handleReturnHome = () => {
    try {
      const target = isNativeRuntime() ? '/' : `/${locale}`;
      window.location.assign(target);
    } catch {
      reset?.();
    }
  };

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      className="flex min-h-[70vh] w-full items-center justify-center bg-slate-50 px-4 py-10 text-slate-900 dark:bg-slate-950 dark:text-slate-100"
      style={{ fontFamily: 'system-ui, -apple-system, sans-serif' }}
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-xl dark:border-slate-800 dark:bg-slate-900">
        <div
          className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full border border-[#D4AF37]/40 bg-[#D4AF37]/15 text-lg font-extrabold text-[#D4AF37]"
          aria-hidden="true"
        >
          !
        </div>
        <h2 className="text-base font-bold text-slate-900 dark:text-white">
          {isRtl ? 'حدث خطأ غير متوقع في العرض' : 'An unexpected display error occurred'}
        </h2>
        <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          {isRtl
            ? 'تعذر عرض هذه الشاشة مؤقتاً. يمكنك إعادة المحاولة أو العودة للواجهة الرئيسية بأمان.'
            : 'This view could not be rendered right now. You can retry safely or return to the home screen.'}
        </p>

        {(errorName || scrubbedMsg || digest) && (
          <div
            dir="ltr"
            className="mt-3 rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-start font-mono text-[11px] text-slate-600 break-words dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400"
          >
            {errorName ? `${errorName}: ` : ''}
            {scrubbedMsg || 'Client render exception'}
            {digest ? ` [${digest}]` : ''}
          </div>
        )}

        <div className="mt-5 flex flex-col gap-2 sm:flex-row">
          {reset && (
            <button
              type="button"
              onClick={() => reset()}
              className="min-h-[42px] flex-1 rounded-xl bg-[#D4AF37] px-4 py-2 text-xs font-bold text-slate-950 shadow transition hover:opacity-90"
            >
              {isRtl ? 'إعادة المحاولة' : 'Try Again'}
            </button>
          )}
          <button
            type="button"
            onClick={handleReturnHome}
            className="min-h-[42px] flex-1 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            {isRtl ? 'العودة للواجهة الرئيسية' : 'Return to Home'}
          </button>
        </div>
      </div>
    </div>
  );
}

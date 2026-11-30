'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { CycleSpinner } from './CycleLoadingOverlay';
import { clearAuthStorage, getExplicitTenantSlugFromLocation, hasAnyPartitionedSession } from '@/lib/api';

const THIRTY_MINUTES_MS = 30 * 60 * 1000;

function clearStoredSessionAndRedirect() {
  if (typeof window === 'undefined') return;
  const path = window.location.pathname || '/ar';
  const locale = path.startsWith('/en') ? 'en' : 'ar';
  const slug = getExplicitTenantSlugFromLocation(path);
  clearAuthStorage(slug, { clearAll: true });
  if (path.includes('/erp/') || path.includes('/admin') || path.includes('/gate')) {
    window.location.href = slug && !path.includes('/admin') ? `/${locale}/t/${slug}/staff-login` : `/${locale}/staff-login`;
  } else if (slug) {
    window.location.href = `/${locale}/t/${slug}/venue`;
  } else {
    window.location.href = `/${locale}/login`;
  }
}

export function SessionKeepaliveModal() {
  const pathname = usePathname() || '/ar';
  const [open, setOpen] = useState(false);

  const scheduleTimer = useCallback(() => {
    setOpen(false);
    if (typeof window === 'undefined') return null;
    return window.setTimeout(() => {
      if (hasAnyPartitionedSession()) {
        setOpen(true);
      }
    }, THIRTY_MINUTES_MS);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let timerId = scheduleTimer();

    const resetOnStorage = (ev: StorageEvent) => {
      if (ev.key && ev.key.startsWith('el_session:')) {
        if (timerId) window.clearTimeout(timerId);
        timerId = scheduleTimer();
      }
    };

    window.addEventListener('storage', resetOnStorage);
    return () => {
      if (timerId) window.clearTimeout(timerId);
      window.removeEventListener('storage', resetOnStorage);
    };
  }, [scheduleTimer]);

  if (!open) return null;

  const isRtl = !/^\/en(?:\/|$)/.test(pathname);

  const handleContinue = () => {
    setOpen(false);
    window.dispatchEvent(new CustomEvent('el:keepalive-continued'));
    window.location.reload();
  };

  const handleDecline = () => {
    setOpen(false);
    clearStoredSessionAndRedirect();
  };

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      role="dialog"
      aria-modal="true"
      aria-live="assertive"
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-[2px]"
    >
      <div className="w-full max-w-sm rounded-3xl border border-amber-500/35 bg-white/95 p-6 text-center shadow-2xl dark:border-[var(--brand-primary,#D4AF37)]/40 dark:bg-slate-900/95">
        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-slate-950 shadow-lg shadow-[var(--brand-primary,#D4AF37)]/25 ring-1 ring-[var(--brand-primary,#D4AF37)]/50">
          <CycleSpinner size="lg" />
        </div>
        <h3 className="text-base font-bold text-slate-900 dark:text-white">
          {isRtl ? 'مرت 30 دقيقة — هل تريد الاستمرار؟' : '30 Minutes Passed — Continue Session?'}
        </h3>
        <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          {isRtl
            ? 'هل ترغب في الاستمرار في الجلسة الحالية أم تسجيل الخروج الآن؟'
            : 'Would you like to continue your current session or sign out now?'}
        </p>
        <div className="mt-5 flex items-center justify-center gap-3">
          <button
            type="button"
            onClick={handleContinue}
            className="min-h-[42px] flex-1 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-4 py-2 text-xs font-bold text-slate-950 shadow-md shadow-[var(--brand-primary,#D4AF37)]/25 transition hover:opacity-90"
          >
            {isRtl ? 'نعم، استمرار' : 'Yes, Continue'}
          </button>
          <button
            type="button"
            onClick={handleDecline}
            className="min-h-[42px] flex-1 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            {isRtl ? 'لا، خروج' : 'No, Sign Out'}
          </button>
        </div>
      </div>
    </div>
  );
}

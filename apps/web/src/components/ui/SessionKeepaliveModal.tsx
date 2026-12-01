'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { CycleSpinner } from './CycleLoadingOverlay';
import { clearAuthStorage, getExplicitTenantSlugFromLocation, hasAnyPartitionedSession, isNativeRuntime, tenantPath } from '@/lib/api';

const THIRTY_MINUTES_MS = 30 * 60 * 1000;

function resolvePostKeepaliveTarget(): string {
  const path = typeof window !== 'undefined' ? window.location.pathname || '/ar' : '/ar';
  const locale = path.startsWith('/en') ? 'en' : 'ar';
  const slug = getExplicitTenantSlugFromLocation(path);
  if (path.includes('/erp/') || path.includes('/admin') || path.includes('/gate')) {
    return slug && !path.includes('/admin') ? tenantPath(locale, slug, '/staff-login') : `/${locale}/staff-login`;
  }
  if (slug) {
    return tenantPath(locale, slug, '/venue');
  }
  return `/${locale}/login`;
}

function clearStoredSessionAndRedirect(router?: ReturnType<typeof useRouter>) {
  if (typeof window === 'undefined') return;
  const path = window.location.pathname || '/ar';
  const slug = getExplicitTenantSlugFromLocation(path);
  clearAuthStorage(slug, { clearAll: true });
  const target = resolvePostKeepaliveTarget();
  if (isNativeRuntime() && router) {
    router.replace(target);
  } else {
    window.location.href = target;
  }
}

export function SessionKeepaliveModal() {
  const pathname = usePathname() || '/ar';
  const router = useRouter();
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
    try {
      window.dispatchEvent(new CustomEvent('el:keepalive-continued'));
    } catch {
      // ignore
    }
    if (!isNativeRuntime()) {
      window.location.reload();
    }
  };

  const handleDecline = () => {
    setOpen(false);
    clearStoredSessionAndRedirect(router);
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

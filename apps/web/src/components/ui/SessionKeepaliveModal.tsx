'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { CycleSpinner } from './CycleLoadingOverlay';

const THIRTY_MINUTES_MS = 30 * 60 * 1000;
const TOKEN_KEYS = ['el_access_token', 'eventledger_token'];
const USER_KEYS = ['el_auth_user', 'eventledger_user'];

function hasStoredSession(): boolean {
  if (typeof window === 'undefined') return false;
  return TOKEN_KEYS.some((k) => Boolean(window.localStorage.getItem(k)));
}

function clearStoredSessionAndRedirect() {
  if (typeof window === 'undefined') return;
  for (const k of [...TOKEN_KEYS, ...USER_KEYS]) {
    window.localStorage.removeItem(k);
    window.sessionStorage.removeItem(k);
  }
  const path = window.location.pathname || '/ar';
  const locale = path.startsWith('/en') ? 'en' : 'ar';
  const tenantMatch = path.match(/^\/(?:ar|en)\/t\/([^/]+)/i);
  if (path.includes('/erp/') || path.includes('/admin')) {
    window.location.href = `/${locale}/staff-login`;
  } else if (tenantMatch?.[1]) {
    window.location.href = `/${locale}/t/${tenantMatch[1]}/venue`;
  } else {
    window.location.href = `/${locale}/login`;
  }
}

export function SessionKeepaliveModal() {
  const [open, setOpen] = useState(false);

  const scheduleTimer = useCallback(() => {
    setOpen(false);
    if (typeof window === 'undefined') return null;
    return window.setTimeout(() => {
      if (hasStoredSession()) {
        setOpen(true);
      }
    }, THIRTY_MINUTES_MS);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let timerId = scheduleTimer();

    const resetOnStorage = (ev: StorageEvent) => {
      if (ev.key && TOKEN_KEYS.includes(ev.key)) {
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

  const isRtl =
    typeof window !== 'undefined' && window.location.pathname.startsWith('/ar');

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
      <div className="w-full max-w-sm rounded-3xl border border-violet-400/30 bg-white p-6 text-center shadow-2xl dark:bg-slate-900">
        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-[#673AB7] shadow-lg shadow-[#673AB7]/35">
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
            className="min-h-[42px] flex-1 rounded-xl bg-[#673AB7] px-4 py-2 text-xs font-bold text-white shadow-md shadow-[#673AB7]/25 transition hover:bg-[#5E35B1]"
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

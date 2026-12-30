'use client';

import React, { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { EyeOff, Sparkles, Volume2, WifiOff } from 'lucide-react';
import { useAgentDock } from '@/components/agent/AgentDockProvider';

const INVITATION_ROUTE_RE = /^\/(?:(?:ar|en)(?:\/t\/[a-z0-9-]+)?)?\/invitation(?:\/|$)/i;

export function AgentFloatingTrigger({ locale }: { locale: 'ar' | 'en' }) {
  const pathname = usePathname() || '';
  const {
    isAuthenticated,
    isLauncherHidden,
    drawerOpen,
    setDrawerOpen,
    hideLauncher,
    sessionProfile,
    effectiveRealm,
    voice,
    isOnline,
    offlineQueue,
  } = useAgentDock();

  const [hideMenuOpen, setHideMenuOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);

  useEffect(() => {
    if (!hideMenuOpen) return;
    const onPointer = (ev: PointerEvent) => {
      if (wrapRef.current && ev.target instanceof Node && !wrapRef.current.contains(ev.target)) {
        setHideMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [hideMenuOpen]);

  // Strict privacy & zero-DOM-footprint rule: when hidden, unauthenticated, drawer open, or on public invitation page, render NOTHING.
  if (!isAuthenticated || isLauncherHidden || drawerOpen || INVITATION_ROUTE_RE.test(pathname)) {
    return null;
  }

  const shortPersona =
    effectiveRealm === 'PLATFORM'
      ? tr('مساعد القاعة الذكي — المنصة', 'Smart Hall AI — Platform')
      : effectiveRealm === 'CLIENT'
        ? tr('مساعد القاعة الذكي — الضيافة', 'Smart Hall AI — Concierge')
        : tr('مساعد القاعة الذكي', 'Smart Hall Assistant');

  return (
    <div
      ref={wrapRef}
      dir={isRtl ? 'rtl' : 'ltr'}
      className="fixed bottom-4 end-4 z-40 flex flex-col items-end gap-2 sm:bottom-5 sm:end-5"
    >
      {hideMenuOpen && (
        <div
          role="menu"
          aria-label={tr('خيارات إخفاء المساعد', 'Hide assistant launcher options')}
          className="w-60 rounded-xl border border-slate-200 bg-white/95 p-2 text-start text-xs shadow-2xl backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/95"
        >
          <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-slate-400">
            {tr('إخفاء أيقونة المساعد', 'Hide Floating Assistant')}
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setHideMenuOpen(false);
              void hideLauncher('HIDDEN_SESSION');
            }}
            className="mt-1 flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-start font-semibold text-slate-700 hover:bg-[var(--brand-primary,#D4AF37)]/10 hover:text-slate-950 dark:text-slate-200 dark:hover:text-white"
          >
            <span>{tr('إخفاء حتى الدخول القادم', 'Hide until next login')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setHideMenuOpen(false);
              void hideLauncher('HIDDEN_ALWAYS');
            }}
            className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-start font-semibold text-rose-600 hover:bg-rose-500/10 dark:text-rose-400"
          >
            <span>{tr('إخفاء الأيقونة بالكامل', 'Hide icon completely')}</span>
          </button>
          <div className="mt-1.5 border-t border-slate-200/80 px-2 pt-1.5 text-[10px] leading-relaxed text-slate-500 dark:border-slate-800 dark:text-slate-400">
            {tr(
              'يمكنك إظهارها مجدداً من قائمة حسابك أو Ctrl+Shift+A أو البحث السريع Ctrl+K.',
              'Restore anytime from Account Menu, Ctrl+Shift+A, Ctrl+K, or Profile Settings.'
            )}
          </div>
        </div>
      )}

      <div className="flex items-center overflow-hidden rounded-full border border-[var(--brand-primary,#D4AF37)]/70 bg-slate-950/95 text-white shadow-2xl shadow-[#D4AF37]/15 backdrop-blur-md transition motion-reduce:transition-none hover:border-[var(--brand-primary,#D4AF37)]">
        <button
          type="button"
          onClick={() => {
            setHideMenuOpen(false);
            setDrawerOpen(true);
          }}
          aria-label={tr('فتح مساعد القاعة الذكي', 'Open Smart Hall Assistant')}
          title={`${sessionProfile?.persona_title || shortPersona} (Ctrl+Shift+A)`}
          className="flex items-center gap-2 px-3.5 py-2.5 text-xs font-bold transition motion-reduce:transition-none hover:bg-white/5"
        >
          <span className="relative flex h-7 w-7 items-center justify-center rounded-full bg-[var(--brand-primary,#D4AF37)] text-slate-950 shadow-inner">
            <Sparkles className="h-4 w-4" />
            {voice.isSpeaking && (
              <span className="absolute -inset-0.5 animate-ping rounded-full bg-[#D4AF37]/40 motion-reduce:animate-none" />
            )}
          </span>
          <span className="flex flex-col text-start leading-tight">
            <span className="max-w-[130px] truncate text-[11px] font-bold text-white sm:max-w-[160px]">
              {shortPersona}
            </span>
            <span className="flex items-center gap-1 text-[10px] font-medium text-[#D4AF37]">
              {voice.isSpeaking ? (
                <>
                  <Volume2 className="h-2.5 w-2.5" />
                  <span>{tr('يتحدث الآن...', 'Speaking...')}</span>
                </>
              ) : !isOnline ? (
                <>
                  <WifiOff className="h-2.5 w-2.5 text-amber-400" />
                  <span className="text-amber-300">{tr('وضع عدم الاتصال', 'Offline Queue')}</span>
                </>
              ) : (
                <span>Ctrl+Shift+A</span>
              )}
            </span>
          </span>
          {offlineQueue.length > 0 && (
            <span
              dir="ltr"
              className="rounded-full bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-extrabold text-slate-950"
            >
              {offlineQueue.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setHideMenuOpen((prev) => !prev)}
          aria-label={tr('إخفاء أيقونة المساعد', 'Hide assistant launcher')}
          aria-expanded={hideMenuOpen}
          className="flex h-11 w-9 items-center justify-center border-s border-slate-800 text-slate-400 transition motion-reduce:transition-none hover:bg-white/10 hover:text-white"
        >
          <EyeOff className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

'use client';

import { useEffect } from 'react';

/**
 * Automatically dismisses transient status/success messages after `delayMs`
 * while keeping error banners and disabled states intact.
 */
export function useAutoDismiss<T>(
  value: T,
  onDismiss: () => void,
  delayMs = 4000,
  enabled = true
): void {
  useEffect(() => {
    if (!enabled || !value) return;
    const timer = window.setTimeout(() => {
      onDismiss();
    }, delayMs);
    return () => window.clearTimeout(timer);
    // Intentionally omit `onDismiss` so inline arrow callbacks do not reset the timer on unrelated re-renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, delayMs, enabled]);
}

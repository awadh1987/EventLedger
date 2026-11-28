'use client';

import { useCallback, useRef, useState } from 'react';

/**
 * Synchronous ref-backed action lock for preventing rapid double-clicks
 * before React re-renders disabled button states.
 */
export function useActionLock() {
  const inFlightRef = useRef<Set<string>>(new Set());
  const [activeKeys, setActiveKeys] = useState<string[]>([]);

  const isBusy = useCallback(
    (key?: string): boolean => {
      if (key) return activeKeys.includes(key);
      return activeKeys.length > 0;
    },
    [activeKeys]
  );

  const runLocked = useCallback(async <T,>(key: string, fn: () => Promise<T>): Promise<T | undefined> => {
    if (inFlightRef.current.has(key)) {
      return undefined;
    }
    inFlightRef.current.add(key);
    setActiveKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
    try {
      return await fn();
    } finally {
      inFlightRef.current.delete(key);
      setActiveKeys((prev) => prev.filter((k) => k !== key));
    }
  }, []);

  return {
    busy: activeKeys.length > 0,
    activeKeys,
    isBusy,
    runLocked,
  };
}

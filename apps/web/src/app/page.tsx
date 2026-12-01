'use client';

import React, { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { isNativeRuntime } from '@/lib/api';

export default function RootEntryPage() {
  const router = useRouter();

  useEffect(() => {
    if (isNativeRuntime()) {
      const rawPath = typeof window !== 'undefined' ? window.location.pathname || '/' : '/';
      const normalized = rawPath.replace(/\/+$/, '') || '/';
      const search = typeof window !== 'undefined' ? window.location.search || '' : '';
      if (/^\/(?:ar|en)(?:\/|$)/i.test(normalized)) {
        router.replace(`${normalized}${search}`);
        return;
      }
      router.replace('/ar/portal/login');
      return;
    }
    router.replace('/ar');
  }, [router]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950 text-sm text-slate-400">
      Loading EventLedger...
    </div>
  );
}

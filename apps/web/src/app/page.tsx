'use client';

import React, { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { isNativeRuntime } from '@/lib/api';

export default function RootEntryPage() {
  const router = useRouter();

  useEffect(() => {
    router.replace(isNativeRuntime() ? '/ar/portal/login' : '/ar');
  }, [router]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950 text-sm text-slate-400">
      Loading EventLedger...
    </div>
  );
}

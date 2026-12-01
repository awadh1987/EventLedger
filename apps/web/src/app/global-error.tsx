'use client';

import React from 'react';
import { AppErrorFallback } from '@/components/ui/AppErrorFallback';

export default function GlobalRootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="ar" dir="rtl" suppressHydrationWarning>
      <body className="min-h-screen bg-slate-950 text-slate-100 antialiased">
        <AppErrorFallback error={error} reset={reset} />
      </body>
    </html>
  );
}

'use client';

import React from 'react';
import { AppErrorFallback } from '@/components/ui/AppErrorFallback';

export default function LocaleSegmentError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <AppErrorFallback error={error} reset={reset} />;
}

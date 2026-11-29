'use client';

import React from 'react';
import { CycleLoadingOverlay } from '@/components/ui/CycleLoadingOverlay';

export default function LocaleRouteLoading() {
  const isRtl =
    typeof window !== 'undefined' && window.location.pathname.startsWith('/ar');

  return (
    <CycleLoadingOverlay
      open={true}
      mode="screen"
      isRtl={isRtl}
      titleAr="جاري فتح الشاشة..."
      titleEn="Loading screen..."
    />
  );
}

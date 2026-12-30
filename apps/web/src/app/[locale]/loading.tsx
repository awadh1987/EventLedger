'use client';

import React from 'react';
import { usePathname } from 'next/navigation';
import { CycleLoadingOverlay } from '@/components/ui/CycleLoadingOverlay';

export default function LocaleRouteLoading() {
  const pathname = usePathname() || '';
  const isRtl = pathname.startsWith('/ar');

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

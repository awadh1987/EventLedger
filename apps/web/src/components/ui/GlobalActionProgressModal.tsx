'use client';

import React, { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import {
  subscribeActionPopup,
  type ActionProgressState,
} from '@/lib/action-progress';
import { CycleLoadingOverlay } from './CycleLoadingOverlay';

export function GlobalActionProgressModal() {
  const pathname = usePathname() || '/';
  const [visible, setVisible] = useState(false);
  const [info, setInfo] = useState<ActionProgressState>({
    activeCount: 0,
    titleAr: 'جاري تنفيذ الإجراء...',
    titleEn: 'Executing action...',
    detailAr: 'جاري معالجة الطلب وتحديث البيانات',
    detailEn: 'Processing request and syncing updates',
  });

  useEffect(() => {
    return subscribeActionPopup((isVis, current) => {
      setVisible(isVis);
      setInfo(current);
    });
  }, []);

  const isRtl = !/^\/en(?:\/|$)/.test(pathname);

  return (
    <CycleLoadingOverlay
      open={visible}
      mode="popup"
      isRtl={isRtl}
      titleAr={info.titleAr}
      titleEn={info.titleEn}
      detailAr={info.detailAr}
      detailEn={info.detailEn}
    />
  );
}

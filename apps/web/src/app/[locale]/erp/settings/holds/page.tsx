'use client';

import React from 'react';
import { useParams } from 'next/navigation';
import ErpWorkspaceShell from '@/components/erp/ErpWorkspaceShell';
import { HoldControlPanel } from '@/components/erp/HoldControlPanel';
import { AppHeader } from '@/components/layout/AppHeader';
import { MobileBottomNav } from '@/components/layout/MobileBottomNav';

export default function ErpHoldSettingsPage() {
  const params = useParams<{ locale?: string }>();
  const locale: 'ar' | 'en' = params?.locale === 'en' ? 'en' : 'ar';
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);

  return (
    <div dir={isRtl ? 'rtl' : 'ltr'} className="min-h-screen w-full max-w-full min-w-0 overflow-x-clip bg-slate-50 pb-24 dark:bg-slate-950 md:pb-12">
      <AppHeader locale={locale} />
      <ErpWorkspaceShell
        title={tr('التحكم بالحجوزات المؤقتة', 'Provisional Hold Controls')}
        subtitle={tr(
          'إدارة السماح بالحجز المؤقت، مدة الصلاحية، حدود الأمان والتحقق، وفك التواريخ المعلقة.',
          'Configure provisional hold kill-switch, duration window, OTP/IP protections, and manual release controls.'
        )}
      >
        <HoldControlPanel locale={locale} />
      </ErpWorkspaceShell>
      <MobileBottomNav persona="ERP_STAFF" locale={locale} />
    </div>
  );
}

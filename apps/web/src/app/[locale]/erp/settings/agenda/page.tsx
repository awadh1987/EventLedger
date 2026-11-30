'use client';

import React from 'react';
import { useParams } from 'next/navigation';
import ErpWorkspaceShell from '@/components/erp/ErpWorkspaceShell';
import { PublicAgendaControlPanel } from '@/components/erp/PublicAgendaControlPanel';
import { AppHeader } from '@/components/layout/AppHeader';
import { MobileBottomNav } from '@/components/layout/MobileBottomNav';

export default function ErpPublicAgendaSettingsPage() {
  const params = useParams<{ locale?: string }>();
  const locale: 'ar' | 'en' = params?.locale === 'en' ? 'en' : 'ar';
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);

  return (
    <div dir={isRtl ? 'rtl' : 'ltr'} className="min-h-screen w-full max-w-full min-w-0 overflow-x-clip bg-slate-50 pb-24 dark:bg-slate-950 md:pb-12">
      <AppHeader locale={locale} />
      <ErpWorkspaceShell
        title={tr('إدارة الأجندة العامة والخصوصية', 'Public Agenda & Privacy Governance')}
        subtitle={tr(
          'تفعيل الأجندة العامة للمنشأة، اشتراط اعتماد الإدارة، ومراجعة موافقات العملاء قبل النشر.',
          'Configure Public Agenda availability, admin moderation requirements, and per-event visibility.'
        )}
      >
        <PublicAgendaControlPanel locale={locale} />
      </ErpWorkspaceShell>
      <MobileBottomNav persona="ERP_STAFF" locale={locale} />
    </div>
  );
}

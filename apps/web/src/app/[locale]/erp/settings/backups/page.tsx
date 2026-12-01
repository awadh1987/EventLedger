'use client';

import React from 'react';
import { useParams } from 'next/navigation';
import { BackupRestoreManagerPanel } from '@/components/backups/BackupRestoreManagerPanel';
import ErpWorkspaceShell from '@/components/erp/ErpWorkspaceShell';
import { AppHeader } from '@/components/layout/AppHeader';
import { MobileBottomNav } from '@/components/layout/MobileBottomNav';

export default function ErpBackupsSettingsPage() {
  const params = useParams<{ locale?: string }>();
  const locale: 'ar' | 'en' = params?.locale === 'en' ? 'en' : 'ar';
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      className="min-h-screen w-full max-w-full min-w-0 overflow-x-clip bg-slate-50 pb-24 dark:bg-slate-950 md:pb-12"
    >
      <AppHeader locale={locale} />
      <ErpWorkspaceShell
        title={tr('النسخ الاحتياطي والاستعادة', 'Backups & Safe Restore')}
        subtitle={tr(
          'إدارة النسخ الاحتياطية اليومية والأسبوعية واليدوية لبيانات المنشأة مع تنبيهات الحفظ المحلي قبل الحذف التلقائي بعد 7 أيام.',
          'Manage automated Daily/Weekly and manual tenant backups with 7-day auto-purge and local off-site download reminders.'
        )}
      >
        <BackupRestoreManagerPanel locale={locale} mode="TENANT" />
      </ErpWorkspaceShell>
      <MobileBottomNav persona="ERP_STAFF" locale={locale} />
    </div>
  );
}

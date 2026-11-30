'use client';

import React from 'react';
import { useParams } from 'next/navigation';
import ErpWorkspaceShell from '@/components/erp/ErpWorkspaceShell';
import { AppHeader } from '@/components/layout/AppHeader';
import { MobileBottomNav } from '@/components/layout/MobileBottomNav';
import { UserProfileSettingsPanel } from '@/components/profile/UserProfileSettingsPanel';

export default function ErpProfileSettingsPage() {
  const params = useParams<{ locale?: string }>();
  const locale: 'ar' | 'en' = params?.locale === 'en' ? 'en' : 'ar';
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);

  return (
    <div dir={isRtl ? 'rtl' : 'ltr'} className="min-h-screen w-full max-w-full min-w-0 overflow-x-clip bg-slate-50 pb-24 dark:bg-slate-950 md:pb-12">
      <AppHeader locale={locale} />
      <ErpWorkspaceShell
        title={tr('ملفي الشخصي وإعدادات الأمان', 'My Profile & Account Security')}
        subtitle={tr(
          'إدارة صورتك الشخصية واسمك ولغة الواجهة والتحقق الثنائي وإعادة تعيين كلمة المرور.',
          'Manage your avatar photo, display name, language preference, 2FA, and password self-reset.'
        )}
      >
        <UserProfileSettingsPanel locale={locale} />
      </ErpWorkspaceShell>
      <MobileBottomNav persona="ERP_STAFF" locale={locale} />
    </div>
  );
}

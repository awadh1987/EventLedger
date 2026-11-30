'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { ModalOverlay } from '@/components/ui/ModalOverlay';
import { UserProfileSettingsPanel } from '@/components/profile/UserProfileSettingsPanel';

export function UserProfileQuickModal({
  open,
  onClose,
  locale,
  initialSection = 'PROFILE',
  dedicatedProfileHref,
}: {
  open: boolean;
  onClose: () => void;
  locale: 'ar' | 'en';
  initialSection?: 'PROFILE' | 'PASSWORD';
  dedicatedProfileHref: string;
}) {
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);

  return (
    <ModalOverlay
      open={open}
      onClose={onClose}
      locale={locale}
      maxWidthClass="max-w-xl"
      title={
        initialSection === 'PASSWORD'
          ? tr('تغيير وإعادة تعيين كلمة المرور', 'Change & Reset Password')
          : tr('الملف الشخصي السريع وصورة الحساب', 'Quick Profile & Avatar Settings')
      }
      subtitle={tr('تُحفظ التغييرات فوراً على حسابك النشط.', 'Changes sync immediately across your active session.')}
    >
      <UserProfileSettingsPanel locale={locale} compact initialSection={initialSection} onDone={onClose} />
      <div className="flex justify-end border-t border-slate-200 pt-3 dark:border-slate-800">
        <Link
          href={dedicatedProfileHref}
          onClick={onClose}
          className="inline-flex items-center gap-1 text-xs font-bold text-[var(--brand-primary,#D4AF37)] hover:underline"
        >
          <span>{tr('فتح صفحة إعدادات الحساب الكاملة', 'Open Dedicated Profile Settings')}</span>
          <ArrowUpRight className="h-3.5 w-3.5" />
        </Link>
      </div>
    </ModalOverlay>
  );
}

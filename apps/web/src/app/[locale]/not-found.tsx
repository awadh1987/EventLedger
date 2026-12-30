'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

export default function LocaleNotFound() {
  const pathname = usePathname() || '/ar';
  const locale = pathname.startsWith('/en') ? 'en' : 'ar';
  const isRtl = locale === 'ar';

  return (
    <main
      dir={isRtl ? 'rtl' : 'ltr'}
      className="flex min-h-screen flex-col items-center justify-center bg-slate-950 px-6 text-center text-slate-100"
    >
      <p className="text-sm font-bold tracking-widest text-amber-400">404</p>
      <h1 className="mt-2 text-2xl font-bold">
        {isRtl ? 'الصفحة غير موجودة' : 'Page Not Found'}
      </h1>
      <p className="mt-2 max-w-md text-sm text-slate-400">
        {isRtl
          ? 'عذراً، تعذر العثور على الصفحة المطلوبة أو تم نقلها.'
          : 'Sorry, the requested page could not be found or has been moved.'}
      </p>
      <Link
        href={`/${locale}`}
        className="mt-6 rounded-xl bg-amber-500 px-5 py-2.5 text-sm font-bold text-slate-950 hover:bg-amber-400"
      >
        {isRtl ? 'العودة إلى الرئيسية' : 'Back to Home'}
      </Link>
    </main>
  );
}

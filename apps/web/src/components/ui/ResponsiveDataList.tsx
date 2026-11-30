'use client';

import React from 'react';
import { SpotlightCard } from '@/components/ui/spotlight-elements';

export interface ColumnDef<T> {
  key: string;
  headerAr: string;
  headerEn: string;
  render: (row: T) => React.ReactNode;
}

export function ResponsiveDataList<T extends { id: string }>({
  data,
  columns,
  locale = 'ar',
  mobileCardHeader,
  emptyMessageAr = 'لا توجد بيانات مطابقة حالياً.',
  emptyMessageEn = 'No matching records found.',
}: {
  data: T[];
  columns: ColumnDef<T>[];
  locale?: 'ar' | 'en';
  mobileCardHeader: (row: T) => React.ReactNode;
  emptyMessageAr?: string;
  emptyMessageEn?: string;
}) {
  const isRtl = locale === 'ar';

  if (data.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-4 py-8 text-center text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900/40 dark:text-slate-400">
        {isRtl ? emptyMessageAr : emptyMessageEn}
      </div>
    );
  }

  return (
    <>
      <div className="hidden w-full max-w-full min-w-0 overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900/60 md:block">
        <table className="w-full text-start text-sm text-slate-800 dark:text-slate-100">
          <thead className="border-b border-slate-200 bg-slate-100/90 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
            <tr>
              {columns.map((c) => (
                <th key={c.key} className="whitespace-nowrap px-4 py-3 text-start font-semibold">
                  {isRtl ? c.headerAr : c.headerEn}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
            {data.map((row) => (
              <tr key={row.id} className="transition-colors hover:bg-amber-500/[0.04] dark:hover:bg-[var(--brand-primary,#D4AF37)]/[0.05]">
                {columns.map((c) => (
                  <td key={c.key} className="px-4 py-3 align-top">
                    {c.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="w-full max-w-full min-w-0 space-y-3 md:hidden">
        {data.map((row) => (
          <SpotlightCard key={row.id} className="w-full max-w-full min-w-0 space-y-2 p-4 text-start">
            <div className="min-w-0 break-words font-bold text-slate-900 dark:text-white">{mobileCardHeader(row)}</div>
            <dl className="grid grid-cols-1 gap-2.5 text-xs min-[420px]:grid-cols-2">
              {columns.map((c) => {
                const isWide =
                  c.key === 'actions' ||
                  c.key === 'pick' ||
                  c.key === 'user' ||
                  c.key === 'name' ||
                  c.key === 'client' ||
                  c.key === 'code';
                return (
                  <div key={c.key} className={`min-w-0 ${isWide ? 'min-[420px]:col-span-2' : ''}`}>
                    <dt className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      {isRtl ? c.headerAr : c.headerEn}
                    </dt>
                    <dd className="mt-0.5 min-w-0 break-words text-slate-800 dark:text-slate-200">{c.render(row)}</dd>
                  </div>
                );
              })}
            </dl>
          </SpotlightCard>
        ))}
      </div>
    </>
  );
}

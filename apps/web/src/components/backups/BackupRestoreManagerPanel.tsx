'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  Download,
  HardDrive,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useAuthSession } from '@/components/providers/auth-provider';
import { ModalOverlay } from '@/components/ui/ModalOverlay';
import { type ColumnDef, ResponsiveDataList } from '@/components/ui/ResponsiveDataList';
import { SpotlightCard, SpotlightHeading } from '@/components/ui/spotlight-elements';
import { useActionLock } from '@/hooks/useActionLock';
import { useAutoDismiss } from '@/hooks/useAutoDismiss';
import { apiFetch, downloadAuthorizedFile } from '@/lib/api';
import { parseUtcTimestamp } from '@/lib/hold-policy';
import type {
  BackupListResponse,
  BackupRecordItem,
  BackupTriggerType,
} from '@/lib/types';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(2)} ${units[idx]}`;
}

function formatIsoShort(raw: string | null | undefined): string {
  if (!raw) return '—';
  const d = parseUtcTimestamp(raw);
  if (!d) return raw;
  return d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

function formatRemainingTime(seconds: number, locale: 'ar' | 'en'): string {
  if (seconds <= 0) return locale === 'ar' ? 'منتهية الصلاحية' : 'Expired';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  if (days >= 1) {
    return `${days}d ${hours}h`;
  }
  const mins = Math.max(1, Math.floor((seconds % 3600) / 60));
  return `${hours}h ${mins}m`;
}

export function BackupRestoreManagerPanel({
  locale,
  mode,
}: {
  locale: 'ar' | 'en';
  mode: 'PLATFORM' | 'TENANT';
}) {
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);
  const { user, tenantSlug, loading: authLoading } = useAuthSession();
  const { busy, isBusy, runLocked } = useActionLock();

  const isPlatform = mode === 'PLATFORM';
  const realm = isPlatform ? 'PLATFORM' : 'STAFF';
  const slugArg = isPlatform ? undefined : tenantSlug || user?.tenant_slug || undefined;

  const isAuthorized = isPlatform
    ? user?.user_type === 'SUPER_ADMIN'
    : user?.user_type === 'INTERNAL_STAFF' &&
      (user?.staff_role === 'OWNER' || user?.staff_role === 'ADMIN');

  const [data, setData] = useState<BackupListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [notesInput, setNotesInput] = useState('');
  const [platformTrigger, setPlatformTrigger] = useState<'MANUAL' | 'DAILY' | 'WEEKLY'>('MANUAL');
  const [restoreTarget, setRestoreTarget] = useState<BackupRecordItem | null>(null);
  const [confirmText, setConfirmText] = useState('');
  const [restoreReason, setRestoreReason] = useState('');

  useAutoDismiss(notice, () => setNotice(null), 5000);

  const listEndpoint = isPlatform ? '/api/v1/admin/backups' : '/api/v1/erp/settings/backups';

  const loadBackups = useCallback(async () => {
    if (!isAuthorized) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<BackupListResponse>(
        listEndpoint,
        { realmOverride: realm },
        slugArg
      );
      setData(res);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : tr('تعذر تحميل سجل النسخ الاحتياطي', 'Failed to load backup archives')
      );
    } finally {
      setLoading(false);
    }
  }, [isAuthorized, listEndpoint, realm, slugArg]);

  useEffect(() => {
    if (!authLoading) {
      void loadBackups();
    }
  }, [authLoading, loadBackups]);

  const handleRunBackup = () =>
    runLocked('backup-run', async () => {
      setError(null);
      try {
        const endpoint = isPlatform ? '/api/v1/admin/backups/run' : '/api/v1/erp/settings/backups/run';
        const body = isPlatform
          ? { trigger_type: platformTrigger, notes: notesInput.trim() || null }
          : { notes: notesInput.trim() || null };
        await apiFetch(endpoint, { method: 'POST', body, realmOverride: realm }, slugArg);
        setNotesInput('');
        setNotice(
          tr(
            'تم إنشاء النسخة الاحتياطية بنجاح وتوثيقها في سجل التدقيق. تذكر تنزيلها محلياً قبل الحذف التلقائي بعد 7 أيام.',
            'Backup archive created and verified with SHA-256. Remember to download a local copy before the 7-day auto-purge.'
          )
        );
        await loadBackups();
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('فشل إنشاء النسخة الاحتياطية', 'Backup failed'));
      }
    });

  const handleCleanup = () =>
    runLocked('backup-cleanup', async () => {
      if (!isPlatform) return;
      setError(null);
      try {
        const res = await apiFetch<{ purged_records: number; freed_bytes: number; orphan_files_removed: number }>(
          '/api/v1/admin/backups/cleanup',
          { method: 'POST', realmOverride: 'PLATFORM' }
        );
        setNotice(
          tr(
            `تم تنفيذ التنظيف التلقائي: حذف ${res.purged_records} سجل منتهي و ${res.orphan_files_removed} ملف يتيم (توفير ${formatBytes(res.freed_bytes)}).`,
            `7-day cleanup complete: removed ${res.purged_records} expired record(s) and ${res.orphan_files_removed} orphan file(s) (${formatBytes(res.freed_bytes)} freed).`
          )
        );
        await loadBackups();
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('فشل تنظيف النسخ المنتهية', 'Cleanup failed'));
      }
    });

  const handleDownload = (rec: BackupRecordItem) =>
    runLocked(`download:${rec.id}`, async () => {
      setError(null);
      try {
        const path = isPlatform
          ? `/api/v1/admin/backups/${rec.id}/download`
          : `/api/v1/erp/settings/backups/${rec.id}/download`;
        await downloadAuthorizedFile(path, rec.filename, slugArg, realm);
        setNotice(
          tr(
            `تم تنزيل النسخة الاحتياطية (${rec.filename}) محلياً وتسجيل تاريخ التنزيل.`,
            `Downloaded ${rec.filename} locally and recorded off-site download status.`
          )
        );
        await loadBackups();
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر تنزيل النسخة الاحتياطية', 'Download failed'));
      }
    });

  const expectedConfirmation = isPlatform
    ? 'RESTORE PLATFORM'
    : (data?.tenant_slug || slugArg || '').toLowerCase();

  const canConfirmRestore = Boolean(
    restoreTarget &&
      expectedConfirmation &&
      (isPlatform
        ? confirmText.trim() === 'RESTORE PLATFORM'
        : confirmText.trim().toLowerCase() === expectedConfirmation)
  );

  const handleRestoreSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!restoreTarget || !canConfirmRestore) return;
    return runLocked(`restore:${restoreTarget.id}`, async () => {
      setError(null);
      try {
        const endpoint = isPlatform
          ? `/api/v1/admin/backups/${restoreTarget.id}/restore`
          : `/api/v1/erp/settings/backups/${restoreTarget.id}/restore`;
        const body = isPlatform
          ? { confirm_phrase: confirmText.trim(), reason: restoreReason.trim() || null }
          : { confirm_slug: confirmText.trim() };
        const res = await apiFetch<{ status: string; pre_restore_backup_id: string }>(
          endpoint,
          { method: 'POST', body, realmOverride: realm },
          slugArg
        );
        setRestoreTarget(null);
        setConfirmText('');
        setRestoreReason('');
        setNotice(
          tr(
            `تمت الاستعادة بنجاح مع حفظ نسخة أمان تلقائية (PRE_RESTORE) قبل الاستعادة.`,
            `Restore completed safely. Automatic PRE_RESTORE safety snapshot (${res.pre_restore_backup_id.slice(0, 8)}) preserved.`
          )
        );
        await loadBackups();
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('فشلت عملية الاستعادة', 'Restore failed'));
      }
    });
  };

  const triggerLabel = (t: BackupTriggerType) => {
    if (t === 'DAILY') return tr('يومي تلقائي', 'Daily Auto');
    if (t === 'WEEKLY') return tr('أسبوعي تلقائي', 'Weekly Auto');
    if (t === 'PRE_RESTORE') return tr('أمان قبل الاستعادة', 'Pre-Restore Safety');
    return tr('يدوي', 'Manual');
  };

  const recommendedRec = useMemo(() => {
    if (!data?.offsite_reminder?.recommended_backup_id) return null;
    return data.items.find((it) => it.id === data.offsite_reminder.recommended_backup_id) || null;
  }, [data]);

  const columns: ColumnDef<BackupRecordItem>[] = [
    {
      key: 'name',
      headerAr: 'الأرشيف والنوع',
      headerEn: 'Archive & Trigger',
      render: (row) => (
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center rounded-full border border-[var(--brand-primary,#D4AF37)]/40 bg-[var(--brand-primary,#D4AF37)]/10 px-2 py-0.5 text-[10px] font-bold text-amber-700 dark:text-[var(--brand-primary,#D4AF37)]">
              {triggerLabel(row.trigger_type)}
            </span>
            <span
              dir="ltr"
              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                row.status === 'COMPLETED'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : row.status === 'RESTORING'
                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
              }`}
            >
              {row.status}
            </span>
          </div>
          <div dir="ltr" className="break-all font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-100">
            {row.filename}
          </div>
          {row.notes && <div className="text-[11px] text-slate-500 dark:text-slate-400">{row.notes}</div>}
        </div>
      ),
    },
    {
      key: 'size',
      headerAr: 'الحجم وبصمة SHA-256',
      headerEn: 'Size & SHA-256',
      render: (row) => (
        <div className="space-y-1 text-[11px]">
          <div dir="ltr" className="font-mono font-bold text-slate-800 dark:text-slate-100">
            {formatBytes(row.file_size_bytes)}
          </div>
          <code
            dir="ltr"
            title={row.sha256_checksum}
            className="inline-block rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300"
          >
            {row.sha256_checksum.slice(0, 14)}…
          </code>
        </div>
      ),
    },
    {
      key: 'retention',
      headerAr: 'الإنشاء ومهلة الحذف (7 أيام)',
      headerEn: 'Created & 7-Day Purge',
      render: (row) => (
        <div className="space-y-1 text-[11px]">
          <div dir="ltr" className="font-mono text-slate-700 dark:text-slate-200">
            {formatIsoShort(row.created_at)}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Clock className="h-3 w-3 shrink-0 text-amber-500" />
            <span dir="ltr" className="font-mono text-[10px] text-amber-700 dark:text-amber-300">
              {formatRemainingTime(row.expires_in_seconds, locale)}
            </span>
            <span className="text-[10px] text-slate-500 dark:text-slate-400">
              {tr('متبقية', 'left')}
            </span>
          </div>
        </div>
      ),
    },
    {
      key: 'offsite',
      headerAr: 'التنزيل المحلي (خارج الخادم)',
      headerEn: 'Local Off-Site Status',
      render: (row) =>
        row.is_downloaded ? (
          <div className="space-y-1">
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="h-3 w-3 shrink-0" />
              <span>{tr('تم التنزيل محلياً ✓', 'Downloaded Locally ✓')}</span>
            </span>
            <div dir="ltr" className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
              {formatIsoShort(row.downloaded_at)}
            </div>
          </div>
        ) : (
          <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold text-amber-700 dark:text-amber-300">
            <AlertTriangle className="h-3 w-3 shrink-0" />
            <span>{tr('لم يتم التنزيل محلياً بعد', 'Not Downloaded Yet')}</span>
          </span>
        ),
    },
    {
      key: 'actions',
      headerAr: 'الإجراءات',
      headerEn: 'Actions',
      render: (row) => (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy || row.is_expired}
            onClick={() => handleDownload(row)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 py-1.5 text-[11px] font-bold text-slate-950 transition motion-reduce:transition-none hover:brightness-105 disabled:opacity-50"
          >
            {isBusy(`download:${row.id}`) ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            <span>{tr('تنزيل محلي', 'Download')}</span>
          </button>

          <button
            type="button"
            disabled={busy || row.status !== 'COMPLETED'}
            onClick={() => {
              setRestoreTarget(row);
              setConfirmText('');
              setRestoreReason('');
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-[11px] font-bold text-rose-600 transition motion-reduce:transition-none hover:bg-rose-500/20 disabled:opacity-50 dark:text-rose-300"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>{tr('استعادة', 'Restore')}</span>
          </button>
        </div>
      ),
    },
  ];

  if (!authLoading && !isAuthorized) {
    return (
      <SpotlightCard className="border-rose-500/40 bg-rose-500/10 p-6 text-start">
        <div className="flex items-start gap-3">
          <ShieldAlert className="h-5 w-5 shrink-0 text-rose-500" />
          <div className="space-y-1 text-xs">
            <div className="font-bold text-rose-700 dark:text-rose-300">
              {tr('صلاحيات غير كافية للنسخ الاحتياطي والاستعادة', 'Insufficient Permissions for Backup & Restore')}
            </div>
            <p className="text-slate-600 dark:text-slate-300">
              {isPlatform
                ? tr('هذه الصفحة مخصصة لمدير المنصة فقط.', 'This section requires Platform Super Admin access.')
                : tr(
                    'إدارة النسخ الاحتياطي والاستعادة مقتصرة على مالك المنشأة (OWNER) أو مديرها العام (ADMIN) فقط.',
                    'Backup and restore operations are restricted to Tenant Owners (OWNER) and Admins (ADMIN).'
                  )}
            </p>
          </div>
        </div>
      </SpotlightCard>
    );
  }

  return (
    <div className="space-y-5 text-start">
      {/* Off-Site Local Download Reminder Banner */}
      <SpotlightCard
        className={`border-[var(--brand-primary,#D4AF37)]/45 ${
          data?.offsite_reminder?.needs_attention
            ? 'bg-amber-500/[0.08] dark:bg-[var(--brand-primary,#D4AF37)]/[0.09]'
            : 'bg-emerald-500/[0.06]'
        }`}
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--brand-primary,#D4AF37)]/40 bg-[var(--brand-primary,#D4AF37)]/15 text-amber-600 dark:text-[var(--brand-primary,#D4AF37)]">
              {data?.offsite_reminder?.needs_attention ? (
                <AlertTriangle className="h-5 w-5" />
              ) : (
                <ShieldCheck className="h-5 w-5 text-emerald-500" />
              )}
            </div>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-extrabold text-slate-900 dark:text-white">
                  {data?.offsite_reminder?.needs_attention
                    ? tr(
                        'تذكير الحفظ المحلي: نزّل نسختك الأسبوعية/الأخيرة قبل الحذف التلقائي بعد 7 أيام',
                        'Off-Site Download Reminder: Save Weekly & Critical Backups Locally Before 7-Day Auto-Purge'
                      )
                    : tr(
                        'حماية البيانات الخارجية: يتم حذف النسخ الاحتياطية من الخادم تلقائياً بعد 7 أيام',
                        'Off-Site Protection Active: Server Archives Auto-Purge After 7 Days'
                      )}
                </span>
                {data?.offsite_reminder && (
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                      data.offsite_reminder.needs_attention
                        ? 'bg-amber-500/20 text-amber-800 dark:text-[var(--brand-primary,#D4AF37)]'
                        : 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                    }`}
                  >
                    {data.offsite_reminder.needs_attention
                      ? tr(
                          `${data.offsite_reminder.undownloaded_count} نسخة غير منزّلة محلياً`,
                          `${data.offsite_reminder.undownloaded_count} Not Downloaded Locally`
                        )
                      : tr('تم التنزيل محلياً ✓', 'All Recent Downloaded ✓')}
                  </span>
                )}
              </div>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                {tr(
                  'لحماية مساحة الخادم، يتم تشغيل النسخ التلقائي يومياً وأسبوعياً وتُحذف الأرشيفات الأقدم من 7 أيام تلقائياً. يرجى تنزيل نسخة محلية أسبوعياً على جهازك أو التخزين الخارجي.',
                  'Automated Daily and Weekly snapshots run continuously, and server archives older than 7 days are automatically purged to protect disk space. Download critical weekly archives locally for off-site safety.'
                )}
              </p>
              {data?.offsite_reminder?.latest_downloaded_at && (
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {tr('آخر تنزيل محلي:', 'Latest local download:')}{' '}
                  <span dir="ltr" className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                    {formatIsoShort(data.offsite_reminder.latest_downloaded_at)}
                  </span>
                </div>
              )}
            </div>
          </div>

          {recommendedRec && (
            <button
              type="button"
              disabled={busy}
              onClick={() => handleDownload(recommendedRec)}
              className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-2 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-4 py-2 text-xs font-extrabold text-slate-950 shadow-sm transition motion-reduce:transition-none hover:brightness-105 disabled:opacity-50"
            >
              {isBusy(`download:${recommendedRec.id}`) ? (
                <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
              ) : (
                <Download className="h-4 w-4" />
              )}
              <span>
                {tr('تنزيل النسخة الموصى بها الآن', 'Download Recommended Copy')}
              </span>
            </button>
          )}
        </div>
      </SpotlightCard>

      {notice && (
        <SpotlightCard className="border-emerald-500/40 bg-emerald-500/10 py-3 text-xs text-emerald-700 dark:text-emerald-300">
          <div className="flex items-start justify-between gap-2">
            <span className="min-w-0 flex-1 break-words">{notice}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label={tr('إغلاق', 'Dismiss')}
              className="shrink-0 p-0.5 opacity-70 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </SpotlightCard>
      )}

      {error && (
        <SpotlightCard
          role="alert"
          className="border-rose-500/40 bg-rose-500/10 py-3 text-xs text-rose-600 dark:text-rose-300"
        >
          <div className="flex items-start justify-between gap-2">
            <span className="min-w-0 flex-1 break-words">{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label={tr('إغلاق', 'Dismiss')}
              className="shrink-0 p-0.5 opacity-70 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </SpotlightCard>
      )}

      {/* KPI & Schedule Status Grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <SpotlightCard className="space-y-1.5 border-[var(--brand-primary,#D4AF37)]/25">
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <Clock className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
            <span>{tr('الجدولة التلقائية', 'Automated Schedule')}</span>
          </div>
          <div className="text-sm font-extrabold text-slate-900 dark:text-white">
            {tr('يومي + أسبوعي (الأحد)', 'Daily + Weekly (Sun)')}
          </div>
          <div dir="ltr" className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
            {tr('آخر يومي:', 'Daily:')} {formatIsoShort(data?.schedule?.latest_daily_at)}
          </div>
        </SpotlightCard>

        <SpotlightCard className="space-y-1.5 border-[var(--brand-primary,#D4AF37)]/25">
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <Database className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
            <span>{tr('آخر نسخة أسبوعية', 'Latest Weekly Snapshot')}</span>
          </div>
          <div dir="ltr" className="font-mono text-sm font-extrabold text-slate-900 dark:text-white">
            {formatIsoShort(data?.schedule?.latest_weekly_at)}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {tr(
              `حذف تلقائي بعد ${data?.disk_usage?.retention_days ?? 7} أيام`,
              `Auto-purged after ${data?.disk_usage?.retention_days ?? 7} days`
            )}
          </div>
        </SpotlightCard>

        <SpotlightCard className="space-y-1.5 border-[var(--brand-primary,#D4AF37)]/25">
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <HardDrive className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
            <span>{tr('حجم النسخ المحفوظة', 'Stored Archives')}</span>
          </div>
          <div dir="ltr" className="font-mono text-lg font-extrabold text-slate-900 dark:text-white">
            {formatBytes(data?.disk_usage?.backup_dir_bytes ?? 0)}
          </div>
          <div dir="ltr" className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
            {data?.disk_usage?.archive_files_count ?? 0} file(s) • max {data?.disk_usage?.max_per_scope ?? 30}
          </div>
        </SpotlightCard>

        <SpotlightCard className="space-y-1.5 border-[var(--brand-primary,#D4AF37)]/25">
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <ShieldCheck className="h-4 w-4 text-emerald-500" />
            <span>{tr('المساحة الحرة على الخادم', 'Server Disk Free Space')}</span>
          </div>
          <div dir="ltr" className="font-mono text-lg font-extrabold text-slate-900 dark:text-white">
            {formatBytes(data?.disk_usage?.free_bytes ?? 0)}
          </div>
          <div dir="ltr" className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
            {tr('الإجمالي:', 'Total:')} {formatBytes(data?.disk_usage?.total_bytes ?? 0)}
          </div>
        </SpotlightCard>
      </div>

      {/* Controls Card */}
      <SpotlightCard className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <SpotlightHeading as="h2" className="flex items-center gap-2 text-lg">
              <Database className="h-5 w-5 text-[var(--brand-primary,#D4AF37)]" />
              <span>
                {isPlatform
                  ? tr('النسخ الاحتياطي الكامل لقاعدة البيانات والتعافي', 'Platform Full-DB Backups & Disaster Recovery')
                  : tr('النسخ الاحتياطي واستعادة بيانات المنشأة', 'Tenant Isolated Backups & Safe Restore')}
              </span>
            </SpotlightHeading>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {isPlatform
                ? tr(
                    'إنشاء أرشيف مضغوط لقاعدة البيانات والتحقق عبر SHA-256، مع أخذ نسخة أمان PRE_RESTORE تلقائياً قبل أي استعادة.',
                    'Create compressed full database archives verified via SHA-256 checksums, with automatic PRE_RESTORE snapshots before any restore.'
                  )
                : tr(
                    'تصدير واستعادة بيانات قاعاتك وفعالياتك وعقودك وفواتيرك وإعداداتك بمعزل تام عن بقية المنشآت (مع إزالة كلمات المرور والمفاتيح السرية تلقائياً).',
                    'Export and restore your venue halls, events, clients, invoices, and settings isolated to your workspace (passwords and secret keys are stripped automatically).'
                  )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy || loading}
              onClick={() => void loadBackups()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition motion-reduce:transition-none hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin motion-reduce:animate-none' : ''}`} />
              <span>{tr('تحديث', 'Refresh')}</span>
            </button>

            {isPlatform && (
              <button
                type="button"
                disabled={busy}
                onClick={handleCleanup}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-bold text-amber-700 transition motion-reduce:transition-none hover:bg-amber-500/20 disabled:opacity-50 dark:text-amber-300"
              >
                {isBusy('backup-cleanup') ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                <span>{tr('تنظيف المنتهي (7 أيام)', 'Purge Expired (7d)')}</span>
              </button>
            )}
          </div>
        </div>

        <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60 md:grid-cols-4">
          {isPlatform && (
            <select
              value={platformTrigger}
              onChange={(e) => setPlatformTrigger(e.target.value as 'MANUAL' | 'DAILY' | 'WEEKLY')}
              className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            >
              <option value="MANUAL">{tr('نسخة يدوية (MANUAL)', 'Manual Snapshot (MANUAL)')}</option>
              <option value="DAILY">{tr('نسخة يومية (DAILY)', 'Daily Snapshot (DAILY)')}</option>
              <option value="WEEKLY">{tr('نسخة أسبوعية (WEEKLY)', 'Weekly Snapshot (WEEKLY)')}</option>
            </select>
          )}
          <input
            value={notesInput}
            onChange={(e) => setNotesInput(e.target.value)}
            placeholder={tr('ملاحظة اختيارية للنسخة (مثال: قبل تحديث موسم الصيف)', 'Optional snapshot note (e.g. before summer pricing update)')}
            className={`rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white ${
              isPlatform ? 'md:col-span-2' : 'md:col-span-3'
            }`}
          />
          <button
            type="button"
            disabled={busy}
            onClick={handleRunBackup}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-4 py-2 text-xs font-extrabold text-slate-950 shadow-sm transition motion-reduce:transition-none hover:brightness-105 disabled:opacity-50"
          >
            {isBusy('backup-run') ? (
              <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
            ) : (
              <Database className="h-4 w-4" />
            )}
            <span>{tr('إنشاء نسخة احتياطية الآن', 'Create Backup Now')}</span>
          </button>
        </div>

        <ResponsiveDataList
          data={data?.items || []}
          columns={columns}
          locale={locale}
          mobileCardHeader={(row) => (
            <div dir="ltr" className="truncate font-mono text-xs">
              {row.filename}
            </div>
          )}
          emptyMessageAr="لا توجد نسخ احتياطية مسجلة حالياً. أنشئ أول نسخة احتياطية الآن."
          emptyMessageEn="No backup archives recorded yet. Create your first snapshot above."
        />
      </SpotlightCard>

      {/* Safe Restore Confirmation Modal */}
      <ModalOverlay
        open={Boolean(restoreTarget)}
        onClose={() => !busy && setRestoreTarget(null)}
        busy={busy}
        locale={locale}
        title={
          isPlatform
            ? tr('تأكيد استعادة قاعدة البيانات بالكامل', 'Confirm Full Platform Database Restore')
            : tr('تأكيد استعادة بيانات المنشأة', 'Confirm Tenant Workspace Data Restore')
        }
        subtitle={
          restoreTarget ? (
            <span dir="ltr" className="font-mono text-[11px]">
              {restoreTarget.filename}
            </span>
          ) : undefined
        }
      >
        {restoreTarget && (
          <form onSubmit={handleRestoreSubmit} className="space-y-4 text-start text-xs">
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-amber-800 dark:text-amber-200">
              <div className="font-bold">
                {tr('حماية تلقائية قبل الاستعادة (PRE_RESTORE)', 'Automatic Pre-Restore Safety Snapshot')}
              </div>
              <p className="mt-1 leading-relaxed">
                {tr(
                  'سيقوم النظام تلقائياً بأخذ نسخة أمان كاملة من الحالة الحالية (PRE_RESTORE) والتحقق من بصمة SHA-256 قبل تطبيق الاستعادة، حتى لا تفقد بياناتك الحالية.',
                  'EventLedger will automatically capture a PRE_RESTORE snapshot of the current state and verify SHA-256 checksum integrity before restoring.'
                )}
              </p>
            </div>

            <div className="space-y-1 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">{tr('تاريخ الإنشاء:', 'Created At:')}</span>
                <span dir="ltr" className="font-mono font-semibold">
                  {formatIsoShort(restoreTarget.created_at)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">{tr('الحجم:', 'Size:')}</span>
                <span dir="ltr" className="font-mono font-semibold">
                  {formatBytes(restoreTarget.file_size_bytes)}
                </span>
              </div>
              <div className="space-y-1 pt-1">
                <span className="text-slate-500">SHA-256:</span>
                <div dir="ltr" className="break-all rounded bg-slate-200/70 p-1.5 font-mono text-[10px] dark:bg-slate-800">
                  {restoreTarget.sha256_checksum}
                </div>
              </div>
            </div>

            <div>
              <label className="mb-1 block font-bold text-slate-700 dark:text-slate-200">
                {isPlatform
                  ? tr('اكتب RESTORE PLATFORM للمتابعة:', 'Type RESTORE PLATFORM to confirm:')
                  : tr(
                      `اكتب معرّف المنشأة (${expectedConfirmation}) للمتابعة:`,
                      `Type workspace slug (${expectedConfirmation}) to confirm:`
                    )}
              </label>
              <input
                required
                dir="ltr"
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder={isPlatform ? 'RESTORE PLATFORM' : expectedConfirmation}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
            </div>

            {isPlatform && (
              <div>
                <label className="mb-1 block font-bold text-slate-700 dark:text-slate-200">
                  {tr('سبب الاستعادة (يُسجّل في التدقيق السيادي):', 'Restore reason (recorded in Platform Audit Log):')}
                </label>
                <input
                  value={restoreReason}
                  onChange={(e) => setRestoreReason(e.target.value)}
                  placeholder={tr('مثال: التعافي بعد خطأ تشغيلي', 'e.g. Disaster recovery test or rollback')}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setRestoreTarget(null)}
                className="rounded-xl border border-slate-300 px-4 py-2 font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200"
              >
                {tr('إلغاء', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={busy || !canConfirmRestore}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 font-bold text-white transition motion-reduce:transition-none hover:bg-rose-700 disabled:opacity-50"
              >
                {isBusy(`restore:${restoreTarget.id}`) ? (
                  <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
                ) : (
                  <RotateCcw className="h-4 w-4" />
                )}
                <span>{tr('تأكيد الاستعادة الآن', 'Confirm & Restore')}</span>
              </button>
            </div>
          </form>
        )}
      </ModalOverlay>
    </div>
  );
}

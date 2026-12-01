'use client';

import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Image as ImageIcon,
  Loader2,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { apiFetch, downloadAuthorizedFile } from '@/lib/api';
import type {
  AgentActionAuditItem,
  AgentAdoptionType,
  AgentAttachmentItem,
  AgentPortalRealm,
} from '@/lib/types';

interface EventOption {
  id: string;
  event_code: string;
  title?: string | null;
  client_name?: string | null;
}

export function AgentAttachmentCard({
  locale,
  attachment,
  effectiveRealm,
  effectiveSlug,
  onActionProposed,
  onDismiss,
  onError,
}: {
  locale: 'ar' | 'en';
  attachment: AgentAttachmentItem;
  effectiveRealm: AgentPortalRealm | null;
  effectiveSlug: string;
  onActionProposed: (action: AgentActionAuditItem, updatedAtt: AgentAttachmentItem) => void;
  onDismiss: () => void;
  onError: (msg: string) => void;
}) {
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);

  const structured = attachment.structured_json || {};
  const guests = Array.isArray(structured.guests) ? structured.guests : [];
  const inventoryItems = Array.isArray(structured.inventory_items) ? structured.inventory_items : [];
  const receipt = structured.receipt_fields || {};
  const detectedKind = String(structured.detected_kind || '').toUpperCase();
  const confidence = typeof structured.confidence === 'number' ? Math.round(structured.confidence * 100) : null;
  const securityFlags = structured.security_scan?.flags || [];

  const defaultAdoption: AgentAdoptionType =
    detectedKind === 'GUEST_LIST' || guests.length > 0
      ? 'IMPORT_GUESTS'
      : detectedKind === 'INVENTORY_SHEET' || inventoryItems.length > 0
        ? 'IMPORT_INVENTORY'
        : detectedKind === 'PAYMENT_RECEIPT' || Boolean(receipt.provider || receipt.amount)
          ? 'RECORD_RECEIPT_DRAFT'
          : 'UPDATE_BEO_DRAFT';

  const [adoptionType, setAdoptionType] = useState<AgentAdoptionType>(defaultAdoption);
  const [noteDraft, setNoteDraft] = useState<string>(attachment.extracted_text || '');
  const [selectedEventId, setSelectedEventId] = useState<string>('');
  const [eventsList, setEventsList] = useState<EventOption[]>([]);
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setNoteDraft(attachment.extracted_text || '');
  }, [attachment.extracted_text, attachment.id]);

  useEffect(() => {
    if (!effectiveRealm || effectiveRealm === 'PLATFORM') return;
    let alive = true;
    setLoadingEvents(true);
    const path = effectiveRealm === 'CLIENT' ? '/api/v1/portal/events' : '/api/v1/bookings/events';
    apiFetch<EventOption[]>(
      path,
      {
        silentProgress: true,
        realmOverride: effectiveRealm,
        slugOverride: effectiveSlug || undefined,
      },
      effectiveSlug || undefined
    )
      .then((rows) => {
        if (!alive) return;
        const list = Array.isArray(rows) ? rows : [];
        setEventsList(list);
        if (list.length > 0) {
          const evCode = receipt.event_code?.toUpperCase();
          const matched = evCode ? list.find((it) => (it.event_code || '').toUpperCase() === evCode) : null;
          setSelectedEventId((matched || list[0]).id);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setLoadingEvents(false);
      });
    return () => {
      alive = false;
    };
  }, [effectiveRealm, effectiveSlug, receipt.event_code]);

  const canAdopt =
    effectiveRealm !== 'PLATFORM' &&
    attachment.adoption_status !== 'adopted' &&
    (effectiveRealm === 'STAFF' ||
      adoptionType === 'IMPORT_GUESTS' ||
      adoptionType === 'RECORD_RECEIPT_DRAFT');

  const needsEventId = adoptionType !== 'IMPORT_INVENTORY';

  const handleStageAdoption = async () => {
    setSubmitting(true);
    try {
      const res = await apiFetch<{
        attachment: AgentAttachmentItem;
        pending_action: AgentActionAuditItem;
      }>(
        `/api/v1/agent/attachments/${attachment.id}/adopt`,
        {
          method: 'POST',
          silentProgress: true,
          realmOverride: effectiveRealm ?? undefined,
          slugOverride: effectiveSlug || undefined,
          body: {
            adoption_type: adoptionType,
            event_id: needsEventId && selectedEventId ? selectedEventId : null,
            note: noteDraft.trim() || null,
          },
        },
        effectiveSlug || undefined
      );
      if (res?.pending_action) {
        onActionProposed(res.pending_action, res.attachment || attachment);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : tr('تعذر تجهيز مقترح الاعتماد.', 'Failed to stage adoption proposal.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-2.5 rounded-xl border border-[var(--brand-primary,#D4AF37)]/45 bg-amber-500/[0.06] p-3 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {attachment.mime_type.startsWith('image/') ? (
            <ImageIcon className="h-4 w-4 shrink-0 text-[var(--brand-primary,#D4AF37)]" />
          ) : (
            <FileSpreadsheet className="h-4 w-4 shrink-0 text-[var(--brand-primary,#D4AF37)]" />
          )}
          <div className="min-w-0">
            <div className="truncate font-bold text-slate-900 dark:text-white">{attachment.file_name}</div>
            <div dir="ltr" className="font-mono text-[10px] text-slate-500">
              {attachment.mime_type} · {Math.max(1, Math.round(attachment.file_size / 1024))} KB · SHA256:{' '}
              {attachment.sha256_checksum.slice(0, 10)}
              {confidence !== null ? ` · OCR ${confidence}%` : ''}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() =>
              void downloadAuthorizedFile(
                `/api/v1/agent/attachments/${attachment.id}/download`,
                attachment.file_name,
                effectiveSlug || undefined,
                effectiveRealm ?? undefined
              ).catch((e) => onError(e instanceof Error ? e.message : 'Download failed'))
            }
            aria-label={tr('تنزيل المرفق', 'Download attachment')}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
          >
            <Download className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onDismiss}
            aria-label={tr('إغلاق البطاقة', 'Dismiss card')}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-800"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {securityFlags.length > 0 && (
        <div className="flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          <span>
            {tr(
              'تم تعقيم وتنقية تعليمات مشبوهة من الملف المعالج قبل العرض.',
              'Untrusted prompt-injection markers were detected and neutralized before display.'
            )}
          </span>
        </div>
      )}

      {/* Structured detection highlights */}
      <div className="flex flex-wrap gap-1.5 text-[11px]">
        {receipt.provider && (
          <span dir="ltr" className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono font-bold text-emerald-700 dark:text-emerald-300">
            {receipt.provider}
            {receipt.amount ? ` · ${receipt.amount} ${receipt.currency || ''}`.trimEnd() : ''}
            {receipt.reference ? ` · #${receipt.reference}` : ''}
          </span>
        )}
        {guests.length > 0 && (
          <span className="rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 font-bold text-sky-700 dark:text-sky-300">
            {tr(`قائمة ضيوف (${guests.length})`, `Parsed Guests (${guests.length})`)}
          </span>
        )}
        {inventoryItems.length > 0 && (
          <span className="rounded-md border border-purple-500/30 bg-purple-500/10 px-2 py-0.5 font-bold text-purple-700 dark:text-purple-300">
            {tr(`أصناف مخزون (${inventoryItems.length})`, `Inventory Rows (${inventoryItems.length})`)}
          </span>
        )}
        {attachment.adoption_status === 'adopted' && (
          <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-bold text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-3 w-3" />
            <span>{tr('تم الاعتماد', 'Adopted')}</span>
          </span>
        )}
      </div>

      <div>
        <label className="mb-1 block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
          {tr('النص المستخرج (قابل للمراجعة والتحرير قبل الاعتماد)', 'Extracted Text Preview (Review & Edit Before Adoption)')}
        </label>
        <textarea
          rows={3}
          value={noteDraft}
          onChange={(e) => setNoteDraft(e.target.value)}
          className="w-full rounded-lg border border-slate-200 bg-white p-2 text-[11px] leading-relaxed dark:border-slate-800 dark:bg-slate-950"
        />
      </div>

      {effectiveRealm !== 'PLATFORM' && attachment.adoption_status !== 'adopted' && (
        <div className="space-y-2 border-t border-slate-200/70 pt-2 dark:border-slate-800">
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[10px] font-semibold text-slate-500">
                {tr('نوع الإجراء المقترح', 'Adoption Workflow')}
              </label>
              <select
                value={adoptionType}
                onChange={(e) => setAdoptionType(e.target.value as AgentAdoptionType)}
                className="min-h-[34px] w-full rounded-lg border border-slate-200 bg-white px-2 text-xs dark:border-slate-800 dark:bg-slate-950"
              >
                <option value="RECORD_RECEIPT_DRAFT">{tr('توثيق إيصال/حوالة للمراجعة', 'Record Receipt Draft')}</option>
                <option value="IMPORT_GUESTS">{tr('استيراد قائمة الضيوف', 'Import Guest List')}</option>
                {effectiveRealm === 'STAFF' && (
                  <>
                    <option value="IMPORT_INVENTORY">{tr('استيراد أصناف المخزون', 'Import Inventory Items')}</option>
                    <option value="UPDATE_BEO_DRAFT">{tr('إرفاق كملاحظة BEO للفعالية', 'Attach as Event BEO Note')}</option>
                  </>
                )}
              </select>
            </div>

            {needsEventId && (
              <div>
                <label className="mb-1 block text-[10px] font-semibold text-slate-500">
                  {tr('الفعالية المستهدفة', 'Target Event')}
                </label>
                {eventsList.length > 0 ? (
                  <select
                    value={selectedEventId}
                    onChange={(e) => setSelectedEventId(e.target.value)}
                    disabled={loadingEvents}
                    className="min-h-[34px] w-full rounded-lg border border-slate-200 bg-white px-2 text-xs dark:border-slate-800 dark:bg-slate-950"
                  >
                    {eventsList.map((ev) => (
                      <option key={ev.id} value={ev.id}>
                        {ev.event_code} {ev.title ? `— ${ev.title}` : ''}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    dir="ltr"
                    value={selectedEventId}
                    onChange={(e) => setSelectedEventId(e.target.value)}
                    placeholder={loadingEvents ? tr('جاري جلب الفعاليات...', 'Loading events...') : 'Event UUID'}
                    className="min-h-[34px] w-full rounded-lg border border-slate-200 bg-white px-2 font-mono text-[11px] dark:border-slate-800 dark:bg-slate-950"
                  />
                )}
              </div>
            )}
          </div>

          {!canAdopt ? (
            <div className="flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>{tr('هذا النوع من الاعتماد متاح لطاقم القاعة فقط.', 'This adoption workflow is restricted to venue staff.')}</span>
            </div>
          ) : (
            <button
              type="button"
              disabled={submitting || (needsEventId && !selectedEventId)}
              onClick={() => void handleStageAdoption()}
              className="inline-flex min-h-[36px] w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 font-bold text-slate-950 transition hover:opacity-90 disabled:opacity-50"
            >
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Sparkles className="h-3.5 w-3.5" />}
              <span>
                {tr(
                  'تجهيز مقترح الاعتماد (يتطلب تأكيدك قبل التنفيذ)',
                  'Stage Adoption Proposal (Requires Confirmation)'
                )}
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

'use client';

import React, { useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Check,
  FileDown,
  Loader2,
  Pencil,
  Pin,
  PinOff,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch, downloadAuthorizedFile } from '@/lib/api';
import type { AgentConversationItem, AgentPortalRealm } from '@/lib/types';

export function AgentArchiveTab({
  locale,
  archivedFilter,
  onChangeArchivedFilter,
  searchQuery,
  onChangeSearchQuery,
  conversations,
  loading,
  activeConversationId,
  effectiveRealm,
  effectiveSlug,
  onSelectConversation,
  onReloadList,
  onError,
}: {
  locale: 'ar' | 'en';
  archivedFilter: boolean;
  onChangeArchivedFilter: (archived: boolean) => void;
  searchQuery: string;
  onChangeSearchQuery: (q: string) => void;
  conversations: AgentConversationItem[];
  loading: boolean;
  activeConversationId: string | null;
  effectiveRealm: AgentPortalRealm | null;
  effectiveSlug: string;
  onSelectConversation: (convId: string) => Promise<void>;
  onReloadList: () => Promise<void>;
  onError: (msg: string) => void;
}) {
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const patchConv = async (convId: string, body: Record<string, unknown>) => {
    setBusyId(convId);
    try {
      await apiFetch(
        `/api/v1/agent/conversations/${convId}`,
        {
          method: 'PATCH',
          silentProgress: true,
          realmOverride: effectiveRealm ?? undefined,
          slugOverride: effectiveSlug || undefined,
          body,
        },
        effectiveSlug || undefined
      );
      await onReloadList();
    } catch (err) {
      onError(err instanceof Error ? err.message : tr('تعذر تحديث المحادثة.', 'Failed to update conversation.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleExportPdf = async (convId: string) => {
    setBusyId(convId);
    try {
      await downloadAuthorizedFile(
        `/api/v1/agent/conversations/${convId}/export/pdf?locale=${locale}&include_actions=true`,
        `agent-transcript-${convId}-${locale}.pdf`,
        effectiveSlug || undefined,
        effectiveRealm ?? undefined
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : tr('تعذر تصدير ملف PDF.', 'PDF export failed.'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex h-full flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-xl border border-slate-200 bg-slate-100 p-1 dark:border-slate-800 dark:bg-slate-900">
          <button
            type="button"
            onClick={() => onChangeArchivedFilter(false)}
            className={`rounded-lg px-3 py-1.5 text-xs font-bold transition motion-reduce:transition-none ${!archivedFilter
              ? 'bg-[var(--brand-primary,#D4AF37)] text-slate-950 shadow-sm'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              }`}
          >
            {tr('النشطة', 'Active')}
          </button>
          <button
            type="button"
            onClick={() => onChangeArchivedFilter(true)}
            className={`rounded-lg px-3 py-1.5 text-xs font-bold transition motion-reduce:transition-none ${archivedFilter
              ? 'bg-[var(--brand-primary,#D4AF37)] text-slate-950 shadow-sm'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              }`}
          >
            {tr('المؤرشفة', 'Archived')}
          </button>
        </div>

        <div className="relative min-w-[180px] flex-1">
          <Search className="pointer-events-none absolute start-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
          <input
            value={searchQuery}
            onChange={(e) => onChangeSearchQuery(e.target.value)}
            placeholder={tr('ابحث في العناوين أو الرسائل...', 'Search conversation titles or text...')}
            className="min-h-[36px] w-full rounded-xl border border-slate-200 bg-white pe-3 ps-8 text-xs outline-none focus:border-[var(--brand-primary,#D4AF37)] dark:border-slate-800 dark:bg-slate-950"
          />
        </div>
      </div>

      <div className="flex-1 space-y-2 overflow-y-auto pe-0.5">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
            <span>{tr('جاري تحميل الأرشيف...', 'Loading conversation history...')}</span>
          </div>
        ) : conversations.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500 dark:border-slate-800">
            {archivedFilter
              ? tr('لا توجد محادثات مؤرشفة مطابقة.', 'No matching archived conversations.')
              : tr('لا توجد محادثات نشطة بعد. ابدأ محادثة جديدة من التبويب الأول.', 'No conversations yet. Start chatting in the Chat tab.')}
          </div>
        ) : (
          conversations.map((conv) => {
            const isSelected = conv.id === activeConversationId;
            const isRowBusy = busyId === conv.id;
            const isEditing = editingId === conv.id;

            return (
              <div
                key={conv.id}
                className={`rounded-xl border p-3 transition motion-reduce:transition-none ${isSelected
                  ? 'border-[var(--brand-primary,#D4AF37)] bg-[var(--brand-primary,#D4AF37)]/[0.08]'
                  : 'border-slate-200 bg-white hover:border-[var(--brand-primary,#D4AF37)]/50 dark:border-slate-800 dark:bg-slate-900/70'
                  }`}
              >
                {isEditing ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const clean = titleDraft.trim();
                      setEditingId(null);
                      if (clean) {
                        void patchConv(conv.id, { title: clean });
                      }
                    }}
                    className="flex items-center gap-1.5"
                  >
                    <input
                      autoFocus
                      value={titleDraft}
                      onChange={(e) => setTitleDraft(e.target.value)}
                      maxLength={255}
                      className="min-h-[34px] flex-1 rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    />
                    <button
                      type="submit"
                      aria-label={tr('حفظ العنوان', 'Save title')}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--brand-primary,#D4AF37)] text-slate-950"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      aria-label={tr('إلغاء', 'Cancel')}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-300 text-slate-500 dark:border-slate-700"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </form>
                ) : (
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => void onSelectConversation(conv.id)}
                      className="min-w-0 flex-1 text-start"
                    >
                      <div className="flex items-center gap-1.5">
                        {conv.is_pinned && <Pin className="h-3 w-3 shrink-0 text-[var(--brand-primary,#D4AF37)]" />}
                        <span className="truncate text-xs font-bold text-slate-900 dark:text-white">{conv.title}</span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                        <span dir="ltr" className="font-mono">
                          {conv.last_message_at.slice(0, 16).replace('T', ' ')} UTC
                        </span>
                        <span>·</span>
                        <span>
                          {conv.identity_mode === 'PLATFORM_STRATEGIST'
                            ? tr('مستشار المنصة الذكي', 'Platform Strategist')
                            : conv.identity_mode === 'CLIENT_CONCIERGE'
                              ? tr('مرافق الضيافة الذكي', 'Client Concierge')
                              : tr('مساعد القاعة الذكي', 'Smart Hall Assistant')}
                        </span>
                      </div>
                    </button>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={isRowBusy}
                        onClick={() => void handleExportPdf(conv.id)}
                        title={tr('تصدير PDF منقح', 'Export redacted PDF')}
                        aria-label={tr('تصدير PDF', 'Export PDF')}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--brand-primary,#D4AF37)]/40 bg-[var(--brand-primary,#D4AF37)]/10 px-2 text-[10px] font-bold text-amber-700 hover:bg-[var(--brand-primary,#D4AF37)] hover:text-slate-950 disabled:opacity-50 dark:text-[#D4AF37]"
                      >
                        <FileDown className="h-3 w-3" />
                        <span>PDF</span>
                      </button>

                      <button
                        type="button"
                        disabled={isRowBusy}
                        onClick={() => void patchConv(conv.id, { is_pinned: !conv.is_pinned })}
                        title={conv.is_pinned ? tr('إلغاء التثبيت', 'Unpin') : tr('تثبيت', 'Pin')}
                        aria-label={conv.is_pinned ? tr('إلغاء التثبيت', 'Unpin') : tr('تثبيت', 'Pin')}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:text-[var(--brand-primary,#D4AF37)] dark:border-slate-800"
                      >
                        {conv.is_pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                      </button>

                      <button
                        type="button"
                        disabled={isRowBusy}
                        onClick={() => {
                          setEditingId(conv.id);
                          setTitleDraft(conv.title);
                        }}
                        title={tr('إعادة التسمية', 'Rename')}
                        aria-label={tr('إعادة التسمية', 'Rename')}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:text-slate-900 dark:border-slate-800 dark:hover:text-white"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>

                      <button
                        type="button"
                        disabled={isRowBusy}
                        onClick={() => void patchConv(conv.id, { is_archived: !conv.is_archived })}
                        title={conv.is_archived ? tr('استعادة من الأرشيف', 'Restore') : tr('أرشفة', 'Archive')}
                        aria-label={conv.is_archived ? tr('استعادة من الأرشيف', 'Restore') : tr('أرشفة', 'Archive')}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:text-sky-600 dark:border-slate-800"
                      >
                        {conv.is_archived ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
                      </button>

                      <button
                        type="button"
                        disabled={isRowBusy}
                        onClick={() => void patchConv(conv.id, { is_deleted: true })}
                        title={tr('حذف المحادثة', 'Delete conversation')}
                        aria-label={tr('حذف المحادثة', 'Delete conversation')}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-rose-500/30 text-rose-500 hover:bg-rose-500/10"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

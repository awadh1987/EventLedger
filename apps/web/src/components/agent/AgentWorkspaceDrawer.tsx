'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  Archive,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Cpu,
  EyeOff,
  FileDown,
  GraduationCap,
  ImagePlus,
  Loader2,
  MapPin,
  MessageSquarePlus,
  Mic,
  MicOff,
  Paperclip,
  QrCode,
  Send,
  Settings,
  ShieldAlert,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import { AgentArchiveTab } from '@/components/agent/AgentArchiveTab';
import { AgentAttachmentCard } from '@/components/agent/AgentAttachmentCard';
import { useAgentDock } from '@/components/agent/AgentDockProvider';
import { AgentSettingsTab } from '@/components/agent/AgentSettingsTab';
import { GateClearanceScannerPanel } from '@/components/agent/GateClearanceScannerPanel';
import { agentStreamEvents, apiFetch, downloadAuthorizedFile } from '@/lib/api';
import type {
  AgentActionAuditItem,
  AgentAttachmentItem,
  AgentConversationDetailResponse,
  AgentConversationItem,
  AgentMessageItem,
  AgentSuggestedPrompt,
  AgentVoiceClausePacket,
} from '@/lib/types';

type DrawerTab = 'CHAT' | 'ARCHIVE' | 'SETTINGS';

const HIDDEN_SCREEN_KEYS = new Set([
  'security_scan',
  'security_flags',
  'injection_detected',
  'action_title_ar',
  'action_title_en',
  'spoken_announcement',
  'spoken_announcement_ar',
  'spoken_announcement_en',
  'id',
  'event_id',
  'pass_id',
  'hall_id',
  'tenant_id',
  'combinable_partner_ids',
  'event_start_time',
  'event_end_time',
]);

const SCREEN_FIELD_LABELS: Record<string, { ar: string; en: string }> = {
  holds_enabled: { ar: 'الحجوزات المؤقتة', en: 'Holds Enabled' },
  hold_window_hours: { ar: 'مهلة الحجز (ساعة)', en: 'Hold Window (Hours)' },
  active_holds_count: { ar: 'الحجوزات المؤقتة النشطة', en: 'Active Holds' },
  upcoming_confirmed_14d: { ar: 'الفعاليات المؤكدة (14 يوماً)', en: 'Confirmed Events (14d)' },
  holds: { ar: 'قائمة الحجوزات المؤقتة', en: 'Provisional Holds' },
  halls_count: { ar: 'القاعات النشطة', en: 'Active Halls' },
  halls: { ar: 'القاعات المتاحة', en: 'Available Halls' },
  invoices_count: { ar: 'عدد الفواتير', en: 'Invoices Count' },
  total_billed: { ar: 'إجمالي الفواتير', en: 'Total Billed' },
  total_collected: { ar: 'إجمالي المحصّل', en: 'Total Collected' },
  outstanding_balance: { ar: 'الرصيد المتبقي', en: 'Outstanding Balance' },
  security_deposits_total: { ar: 'مجموع التأمينات', en: 'Security Deposits' },
  events_count: { ar: 'عدد الفعاليات', en: 'Events Count' },
  events: { ar: 'الفعاليات', en: 'Events' },
  milestones: { ar: 'دفعات السداد', en: 'Payment Milestones' },
  total_tenants: { ar: 'إجمالي المنشآت', en: 'Total Tenants' },
  active_tenants: { ar: 'المنشآت النشطة', en: 'Active Tenants' },
  suspended_or_inactive: { ar: 'منشآت موقوفة', en: 'Suspended / Inactive' },
  total_events: { ar: 'إجمالي الفعاليات', en: 'Total Events' },
  pending_governance_requests: { ar: 'طلبات حوكمة معلقة', en: 'Pending Governance' },
  top_tenants: { ar: 'المنشآت', en: 'Tenants' },
  tiers: { ar: 'باقات الاشتراك', en: 'SaaS Tiers' },
  schedule: { ar: 'جدول النسخ الاحتياطي', en: 'Backup Schedule' },
  offsite_reminder: { ar: 'تنبيه النسخة الخارجية', en: 'Off-Site Reminder' },
  disk_usage: { ar: 'مساحة التخزين', en: 'Disk Usage' },
  verdict: { ar: 'نتيجة الفحص', en: 'Verdict' },
  reason_code: { ar: 'رمز الحالة', en: 'Status Code' },
  can_enter: { ar: 'مسموح بالدخول', en: 'Entry Allowed' },
  qr_masked: { ar: 'رمز QR المقنّع', en: 'Masked QR' },
  pass_details: { ar: 'تفاصيل التصريح', en: 'Pass Details' },
  guest_display_name: { ar: 'اسم الضيف', en: 'Guest Name' },
  party_count: { ar: 'عدد الأشخاص', en: 'Party Size' },
  vip_tier: { ar: 'الفئة', en: 'Tier' },
  pass_type: { ar: 'نوع التصريح', en: 'Pass Type' },
  clearance_category: { ar: 'التصنيف الأمني', en: 'Clearance Category' },
  clearance_status: { ar: 'حالة الاعتماد', en: 'Clearance Status' },
  table_label: { ar: 'الطاولة', en: 'Table' },
  event_code: { ar: 'رمز الفعالية', en: 'Event Code' },
  event_title: { ar: 'عنوان الفعالية', en: 'Event Title' },
  hall_name: { ar: 'القاعة', en: 'Hall' },
  is_checked_in: { ar: 'تم تسجيل الدخول', en: 'Checked In' },
  checked_in_at: { ar: 'وقت الدخول', en: 'Checked In At' },
  valid_from: { ar: 'صالح من', en: 'Valid From' },
  valid_until: { ar: 'صالح حتى', en: 'Valid Until' },
  entry_allowance: { ar: 'سماحية الدخول', en: 'Entry Allowance' },
  capacity_banquet: { ar: 'سعة الولائم', en: 'Banquet Capacity' },
  capacity_theater: { ar: 'سعة المسرح', en: 'Theater Capacity' },
  base_price: { ar: 'السعر الأساسي', en: 'Base Price' },
  morning_price: { ar: 'سعر الصباح/المقيل', en: 'Maqil / Morning' },
  evening_price: { ar: 'سعر المساء/الزفة', en: 'Zaffa / Evening' },
  full_day_price: { ar: 'سعر اليوم الكامل', en: 'Full Day Price' },
  hold_expires_at: { ar: 'انتهاء المهلة', en: 'Hold Expires' },
  start_time: { ar: 'تاريخ البدء', en: 'Start Time' },
  amount_due: { ar: 'المبلغ المستحق', en: 'Amount Due' },
  paid_amount: { ar: 'المدفوع', en: 'Paid' },
  due_date: { ar: 'تاريخ الاستحقاق', en: 'Due Date' },
  status: { ar: 'الحالة', en: 'Status' },
  current_status: { ar: 'الحالة الحالية', en: 'Current Status' },
  note: { ar: 'الملاحظة', en: 'Note' },
  slug: { ar: 'المعرّف', en: 'Slug' },
  tenant_slug: { ar: 'معرّف المنشأة', en: 'Tenant Slug' },
  tier: { ar: 'الباقة', en: 'Tier' },
  price_monthly_usd: { ar: 'السعر الشهري ($)', en: 'Monthly ($)' },
  max_halls: { ar: 'أقصى عدد قاعات', en: 'Max Halls' },
  max_staff_users: { ar: 'أقصى عدد موظفين', en: 'Max Staff' },
  max_monthly_bookings: { ar: 'حجوزات شهرية', en: 'Monthly Bookings' },
  monthly_whatsapp_quota: { ar: 'حصّة واتساب الشهرية', en: 'WhatsApp Quota' },
  trigger_type: { ar: 'نوع النسخة', en: 'Trigger Type' },
  daily_enabled: { ar: 'النسخ اليومي', en: 'Daily Backup' },
  weekly_enabled: { ar: 'النسخ الأسبوعي', en: 'Weekly Backup' },
  retention_days: { ar: 'الاحتفاظ (أيام)', en: 'Retention (Days)' },
  public_messages_count: { ar: 'الرسائل العامة', en: 'Public Messages' },
  show_on_public_agenda: { ar: 'الأجندة العامة', en: 'Public Agenda' },
  public_agenda_display_mode: { ar: 'وضع العرض العام', en: 'Display Mode' },
  beo_version: { ar: 'نسخة BEO', en: 'BEO Version' },
  imported_guests: { ar: 'ضيوف مستوردون', en: 'Imported Guests' },
  imported_items: { ar: 'أصناف مستوردة', en: 'Imported Items' },
  latitude: { ar: 'خط العرض', en: 'Latitude' },
  longitude: { ar: 'خط الطول', en: 'Longitude' },
  address: { ar: 'العنوان', en: 'Address' },
  city: { ar: 'المدينة', en: 'City' },
  country: { ar: 'الدولة', en: 'Country' },
};

function localizeScreenField(key: string, locale: 'ar' | 'en'): string {
  const hit = SCREEN_FIELD_LABELS[key];
  if (hit) return locale === 'ar' ? hit.ar : hit.en;
  return key.replace(/_/g, ' ');
}

function isLtrScreenValue(val: unknown): boolean {
  if (typeof val === 'number') return true;
  if (typeof val !== 'string') return false;
  const s = val.trim();
  if (!s) return false;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return true;
  if (/^[\d.,:+/-]+(\s*(YER|SAR|USD|UTC))?$/i.test(s)) return true;
  if (/^[A-Za-z0-9_.:-]+$/.test(s)) return true;
  return false;
}

function renderInlineBold(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-extrabold text-slate-950 dark:text-white">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function FormattedAssistantText({ content }: { content: string }) {
  const lines = (content || '').split('\n');
  return (
    <div className="space-y-1.5 break-words leading-relaxed">
      {lines.map((rawLine, idx) => {
        const trimmed = rawLine.trim();
        if (!trimmed) {
          return <div key={idx} className="h-1" />;
        }
        if (trimmed.startsWith('• ') || trimmed.startsWith('- ')) {
          const itemText = trimmed.slice(2).trim();
          return (
            <div key={idx} className="flex items-start gap-2">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--brand-primary,#D4AF37)]" />
              <span className="min-w-0 flex-1">{renderInlineBold(itemText)}</span>
            </div>
          );
        }
        return <p key={idx}>{renderInlineBold(trimmed)}</p>;
      })}
    </div>
  );
}

function formatScreenValue(val: unknown, locale: 'ar' | 'en' = 'ar'): string {
  if (val === null || val === undefined) return '-';
  if (typeof val === 'boolean') {
    if (locale === 'ar') return val ? '✓ نعم' : '✗ لا';
    return val ? '✓ Yes' : '✗ No';
  }
  if (typeof val === 'number') {
    return Number.isInteger(val) ? String(val) : val.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  if (typeof val === 'string') {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(val)) {
      return val.slice(0, 16).replace('T', ' ');
    }
    return val;
  }
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

function ScreenDataBlock({
  data,
  locale,
}: {
  data: Record<string, unknown>;
  locale: 'ar' | 'en';
}) {
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);

  const scalarEntries = Object.entries(data).filter(
    ([k, v]) =>
      !HIDDEN_SCREEN_KEYS.has(k) &&
      (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
  );
  const arrayEntries = Object.entries(data).filter(
    ([k, v]) => !HIDDEN_SCREEN_KEYS.has(k) && Array.isArray(v) && v.length > 0
  );
  const objectEntries = Object.entries(data).filter(
    ([k, v]) => v && typeof v === 'object' && !Array.isArray(v) && !HIDDEN_SCREEN_KEYS.has(k)
  );

  if (scalarEntries.length === 0 && arrayEntries.length === 0 && objectEntries.length === 0) {
    return null;
  }

  return (
    <div className="mt-2 space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/90 p-2.5 text-[11px] dark:border-slate-800 dark:bg-slate-950/70">
      {scalarEntries.length > 0 && (
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          {scalarEntries.slice(0, 9).map(([k, v]) => {
            const formatted = formatScreenValue(v, locale);
            const ltrVal = isLtrScreenValue(v);
            return (
              <div key={k} className="rounded-lg border border-slate-200/70 bg-white px-2 py-1 dark:border-slate-800 dark:bg-slate-900">
                <div className="truncate text-[10px] text-slate-500 dark:text-slate-400">
                  {localizeScreenField(k, locale)}
                </div>
                <div
                  dir={ltrVal ? 'ltr' : undefined}
                  className={`truncate text-[11px] font-bold text-slate-900 dark:text-white ${ltrVal ? 'font-mono' : ''}`}
                >
                  {formatted}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {objectEntries.map(([k, v]) => {
        const obj = v as Record<string, unknown>;
        return (
          <div key={k} className="rounded-lg border border-slate-200/70 bg-white p-2 dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-1 text-[10px] font-bold text-slate-500 dark:text-slate-400">
              {localizeScreenField(k, locale)}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {Object.entries(obj)
                .filter(([subK]) => !HIDDEN_SCREEN_KEYS.has(subK))
                .slice(0, 6)
                .map(([subK, subV]) => {
                  const formatted = formatScreenValue(subV, locale);
                  const ltrVal = isLtrScreenValue(subV);
                  return (
                    <div key={subK} className="min-w-0">
                      <span className="text-[10px] text-slate-400">{localizeScreenField(subK, locale)}: </span>
                      <span
                        dir={ltrVal ? 'ltr' : undefined}
                        className={`break-all text-[10px] font-semibold text-slate-800 dark:text-slate-200 ${ltrVal ? 'font-mono' : ''}`}
                      >
                        {formatted}
                      </span>
                    </div>
                  );
                })}
            </div>
          </div>
        );
      })}

      {arrayEntries.map(([k, arr]) => {
        const rows = (arr as unknown[]).slice(0, 5);
        return (
          <div key={k} className="space-y-1">
            <div className="text-[10px] font-bold tracking-wide text-[var(--brand-primary,#D4AF37)]">
              {localizeScreenField(k, locale)} (<span dir="ltr">{(arr as unknown[]).length}</span>)
            </div>
            <div className="space-y-1">
              {rows.map((row, i) => {
                if (!row || typeof row !== 'object') {
                  return (
                    <div key={i} className="rounded border border-slate-200 bg-white px-2 py-1 dark:border-slate-800 dark:bg-slate-900">
                      {String(row)}
                    </div>
                  );
                }
                const obj = row as Record<string, unknown>;
                const rawMapsUrl = typeof obj.maps_url === 'string' ? obj.maps_url.trim() : '';
                const mapsUrl = /^https?:\/\//i.test(rawMapsUrl) ? rawMapsUrl : null;
                return (
                  <div
                    key={i}
                    className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="truncate font-bold text-slate-800 dark:text-slate-100">
                        {String(obj.name || obj.title || obj.event_code || obj.code || obj.slug || `#${i + 1}`)}
                      </div>
                      <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[10px] text-slate-500">
                        {Object.entries(obj)
                          .filter(([fk]) => !HIDDEN_SCREEN_KEYS.has(fk) && !['maps_url', 'name', 'title'].includes(fk))
                          .slice(0, 4)
                          .map(([fk, fv]) => {
                            const formatted = formatScreenValue(fv, locale);
                            const ltrVal = isLtrScreenValue(fv);
                            return (
                              <span key={fk}>
                                {localizeScreenField(fk, locale)}:{' '}
                                <span dir={ltrVal ? 'ltr' : undefined} className={ltrVal ? 'font-mono font-semibold' : 'font-semibold'}>
                                  {formatted}
                                </span>
                              </span>
                            );
                          })}
                      </div>
                    </div>
                    {mapsUrl && (
                      <a
                        href={mapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--brand-primary,#D4AF37)]/40 bg-[var(--brand-primary,#D4AF37)]/10 px-2 py-1 text-[10px] font-bold text-amber-700 hover:bg-[var(--brand-primary,#D4AF37)] hover:text-slate-950 dark:text-[#D4AF37]"
                      >
                        <MapPin className="h-3 w-3" />
                        <span>{tr('الخريطة', 'Map')}</span>
                      </a>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function AgentWorkspaceDrawer({ locale }: { locale: 'ar' | 'en' }) {
  const {
    isAuthenticated,
    sessionProfile,
    drawerOpen,
    setDrawerOpen,
    hideLauncher,
    updatePreferences,
    activeConversationId,
    setActiveConversationId,
    isOnline,
    offlineQueue,
    enqueueOfflineCommand,
    flushOfflineQueue,
    voice,
    effectiveRealm,
    effectiveSlug,
  } = useAgentDock();

  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);
  const pathname = usePathname() || `/${locale}`;
  const router = useRouter();

  type ElAccent = 'msa' | 'ye-sanaani' | 'ye-adeni' | 'ye-hadhrami' | 'ye-taizzi';
  const EL_ACCENTS: Array<{ id: ElAccent; ar: string; en: string }> = [
    { id: 'msa', ar: 'فصحى (معتدل)', en: 'MSA' },
    { id: 'ye-sanaani', ar: 'يمني · صنعاني', en: "Yemeni · Sana'ani" },
    { id: 'ye-adeni', ar: 'يمني · عدني', en: 'Yemeni · Adeni' },
    { id: 'ye-hadhrami', ar: 'يمني · حضرمي', en: 'Yemeni · Hadhrami' },
    { id: 'ye-taizzi', ar: 'يمني · تعزي', en: "Yemeni · Ta'izzi" },
  ];
  const [selectedAccent, setSelectedAccent] = useState<ElAccent>('ye-sanaani');
  const [contextBadge, setContextBadge] = useState<{ ar: string; en: string } | null>(null);
  const [teacherOpen, setTeacherOpen] = useState(false);
  const [teacherBusy, setTeacherBusy] = useState(false);
  const [teacherTraceOpen, setTeacherTraceOpen] = useState(false);
  const [teacherCard, setTeacherCard] = useState<{
    reply: string;
    followUpChips: Array<{ labelAr: string; labelEn: string; promptAr: string; promptEn: string; subagent?: string }>;
    actionChips: Array<{ id: string; kind: string; labelAr: string; labelEn: string; targetRoute?: string; promptAr?: string; promptEn?: string }>;
    executionTrace?: {
      intent: string;
      subagentLabelAr: string;
      subagentLabelEn: string;
      targetRouteOrModal: string;
      safetyTier: string;
      identityScope: string;
      workspaceScope: string;
    };
  } | null>(null);

  const readAuthBearer = useCallback((): string | null => {
    if (typeof window === 'undefined') return null;
    try {
      return (
        window.localStorage.getItem('el_access_token') ||
        window.localStorage.getItem('eventledger_token') ||
        null
      );
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;
    let active = true;
    const tok = readAuthBearer();
    const params = new URLSearchParams({ route: pathname, lang: locale, accent: selectedAccent });
    fetch(`/api/ai/context?${params.toString()}`, {
      cache: 'no-store',
      headers: tok ? { Authorization: `Bearer ${tok}` } : {},
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data?.contextEnvelope) return;
        setContextBadge({ ar: data.contextEnvelope.badgeAr, en: data.contextEnvelope.badgeEn });
      })
      .catch(() => { });
    return () => { active = false; };
  }, [isAuthenticated, pathname, locale, selectedAccent, readAuthBearer]);

  const askTeacherAi = useCallback(
    async (promptText: string, subagentOverride = 'teacher_ai') => {
      setTeacherOpen(true);
      setTeacherBusy(true);
      try {
        const tok = readAuthBearer();
        const res = await fetch('/api/ai/concierge-chat', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
          },
          body: JSON.stringify({
            message: promptText,
            uiLang: locale,
            voiceAccent: selectedAccent,
            activeRoute: pathname,
            teacherMode: true,
            subagent: subagentOverride,
          }),
        });
        const data = await res.json();
        if (data?.contextEnvelope) {
          setContextBadge({ ar: data.contextEnvelope.badgeAr, en: data.contextEnvelope.badgeEn });
        }
        if (data?.reply) {
          setTeacherCard({
            reply: String(data.reply),
            followUpChips: Array.isArray(data.followUpChips) ? data.followUpChips.slice(0, 3) : [],
            actionChips: Array.isArray(data.actionChips) ? data.actionChips.slice(0, 3) : [],
            executionTrace: data.executionTrace,
          });
        }
      } catch {
        // ignore
      } finally {
        setTeacherBusy(false);
      }
    },
    [locale, pathname, readAuthBearer, selectedAccent]
  );

  const [tab, setTab] = useState<DrawerTab>('CHAT');
  const [messages, setMessages] = useState<AgentMessageItem[]>([]);
  const [actions, setActions] = useState<AgentActionAuditItem[]>([]);
  const [streamingDraft, setStreamingDraft] = useState('');
  const [streamingScreenData, setStreamingScreenData] = useState<Record<string, unknown> | null>(null);
  const [sending, setSending] = useState(false);
  const [inputValue, setInputValue] = useState('');
  const [activeAttachment, setActiveAttachment] = useState<AgentAttachmentItem | null>(null);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hideDropdownOpen, setHideDropdownOpen] = useState(false);
  const [gateScannerOpen, setGateScannerOpen] = useState(false);
  const [openLiveCameraSignal, setOpenLiveCameraSignal] = useState(0);
  const [suggestedPrompts, setSuggestedPrompts] = useState<AgentSuggestedPrompt[]>([]);

  const hasGateClearanceTool = Boolean(
    sessionProfile?.allowed_tools?.some((t) => t.tool_name === 'verify_gate_pass_clearance')
  );

  useEffect(() => {
    if (sessionProfile?.staff_role === 'SECURITY') {
      setGateScannerOpen(true);
    }
  }, [sessionProfile?.staff_role]);

  useEffect(() => {
    if (Array.isArray(sessionProfile?.suggested_prompts)) {
      setSuggestedPrompts(sessionProfile.suggested_prompts);
    }
  }, [sessionProfile?.suggested_prompts]);

  // Archive state
  const [archivedFilter, setArchivedFilter] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [conversations, setConversations] = useState<AgentConversationItem[]>([]);
  const [loadingConvs, setLoadingConvs] = useState(false);

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const scrollEndRef = useRef<HTMLDivElement>(null);
  const streamAbortRef = useRef<AbortController | null>(null);

  const voiceEnabled = Boolean(sessionProfile?.preferences?.voice_enabled ?? true);

  const loadConversations = useCallback(async () => {
    if (!isAuthenticated || !effectiveRealm) return;
    setLoadingConvs(true);
    try {
      const qs = new URLSearchParams({
        archived: String(archivedFilter),
        limit: '50',
      });
      if (searchQuery.trim()) qs.set('q', searchQuery.trim());
      const res = await apiFetch<{ items: AgentConversationItem[] }>(
        `/api/v1/agent/conversations?${qs.toString()}`,
        {
          silentProgress: true,
          realmOverride: effectiveRealm,
          slugOverride: effectiveSlug || undefined,
        },
        effectiveSlug || undefined
      );
      setConversations(res?.items || []);
    } catch {
      // ignore archive fetch failure if offline
    } finally {
      setLoadingConvs(false);
    }
  }, [archivedFilter, effectiveRealm, effectiveSlug, isAuthenticated, searchQuery]);

  const loadConversationDetail = useCallback(
    async (convId: string) => {
      if (!effectiveRealm) return;
      try {
        const detail = await apiFetch<AgentConversationDetailResponse>(
          `/api/v1/agent/conversations/${convId}`,
          {
            silentProgress: true,
            realmOverride: effectiveRealm,
            slugOverride: effectiveSlug || undefined,
          },
          effectiveSlug || undefined
        );
        setActiveConversationId(detail.conversation.id);
        setMessages(detail.messages || []);
        setActions(detail.actions || []);
        setStreamingDraft('');
        setStreamingScreenData(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر فتح المحادثة.', 'Failed to open conversation.'));
      }
    },
    [effectiveRealm, effectiveSlug, setActiveConversationId, tr]
  );

  useEffect(() => {
    if (!drawerOpen || !isAuthenticated) return;
    void loadConversations();
  }, [drawerOpen, isAuthenticated, loadConversations]);

  useEffect(() => {
    if (!isAuthenticated) {
      setMessages([]);
      setActions([]);
      setActiveAttachment(null);
      setStreamingDraft('');
      setStreamingScreenData(null);
      setError(null);
      setTab('CHAT');
    }
  }, [isAuthenticated, effectiveRealm, effectiveSlug]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOfflineSynced = () => {
      void loadConversations();
      if (activeConversationId) {
        void loadConversationDetail(activeConversationId);
      }
    };
    window.addEventListener('el:agent-offline-synced', onOfflineSynced);
    return () => window.removeEventListener('el:agent-offline-synced', onOfflineSynced);
  }, [activeConversationId, loadConversationDetail, loadConversations]);

  useEffect(() => {
    if (drawerOpen && tab === 'CHAT') {
      scrollEndRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [actions.length, drawerOpen, messages.length, streamingDraft, tab]);

  const startNewConversation = () => {
    voice.stopPlaybackSilent();
    setActiveConversationId(null);
    setMessages([]);
    setActions([]);
    setStreamingDraft('');
    setStreamingScreenData(null);
    setActiveAttachment(null);
    setSuggestedPrompts(sessionProfile?.suggested_prompts || []);
    setError(null);
    setTab('CHAT');
  };

  const executeAgentTurn = useCallback(
    async (params: {
      text?: string;
      audioBase64?: string;
      inputMode?: 'text' | 'voice' | 'ocr' | 'file';
      requestedTool?: string;
      toolArguments?: Record<string, unknown>;
    }) => {
      if (!effectiveRealm || sending) return;
      const cleanText = (params.text || '').trim();
      if (!cleanText && !params.audioBase64) return;

      setError(null);
      setTab('CHAT');

      if (!isOnline) {
        if (cleanText) {
          enqueueOfflineCommand(cleanText, params.inputMode === 'voice' ? 'voice' : 'text');
          setInputValue('');
          setMessages((prev) => [
            ...prev,
            {
              id: `offline_${Date.now()}`,
              conversation_id: activeConversationId || 'offline',
              role: 'user',
              content: cleanText,
              input_mode: params.inputMode === 'voice' ? 'voice' : 'text',
              created_at: new Date().toISOString(),
            },
          ]);
        } else {
          setError(tr('لا يتوفر اتصال بالإنترنت لإرسال التسجيل الصوتي.', 'Offline: voice upload requires network connection.'));
        }
        return;
      }

      if (streamAbortRef.current) {
        streamAbortRef.current.abort();
      }
      const ctrl = new AbortController();
      streamAbortRef.current = ctrl;

      const optimisticMsg: AgentMessageItem = {
        id: `temp_user_${Date.now()}`,
        conversation_id: activeConversationId || 'pending',
        role: 'user',
        content: cleanText || tr('[رسالة صوتية مسجلة]', '[Recorded Voice Input]'),
        input_mode: params.inputMode || 'text',
        created_at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, optimisticMsg]);
      if (cleanText && params.inputMode !== 'voice') setInputValue('');
      setSending(true);
      setStreamingDraft('');
      setStreamingScreenData(null);

      const useVoiceStream = Boolean(params.audioBase64) || params.inputMode === 'voice' || voiceEnabled;
      if (useVoiceStream) {
        voice.prepareNewVoiceTurn(activeConversationId);
        voice.unlockAudio();
      } else {
        voice.stopPlaybackSilent();
      }

      let resolvedConvId = activeConversationId;
      let builtDraft = '';

      try {
        const endpoint = useVoiceStream ? '/api/v1/agent/voice/stream' : '/api/v1/agent/chat/stream';
        const bodyPayload = useVoiceStream
          ? {
            transcript: cleanText || undefined,
            audio_base64: params.audioBase64 || undefined,
            conversation_id: activeConversationId || undefined,
            locale,
            requested_tool: params.requestedTool || undefined,
            tool_arguments: params.toolArguments || undefined,
            synthesize_audio: true,
          }
          : {
            message: cleanText,
            conversation_id: activeConversationId || undefined,
            locale,
            input_mode: params.inputMode || 'text',
            requested_tool: params.requestedTool || undefined,
            tool_arguments: params.toolArguments || undefined,
          };

        await agentStreamEvents(
          endpoint,
          bodyPayload,
          (eventName, payload) => {
            if (eventName === 'meta' || eventName === 'voice_meta') {
              const convObj = payload.conversation as { id?: string } | undefined;
              if (convObj?.id) {
                resolvedConvId = convObj.id;
                setActiveConversationId(convObj.id);
              }
            } else if (eventName === 'clause') {
              const chunk = String(payload.text || '');
              builtDraft = builtDraft ? `${builtDraft} ${chunk}` : chunk;
              setStreamingDraft(builtDraft);
            } else if (eventName === 'audio_clause') {
              const pkt = payload as unknown as AgentVoiceClausePacket;
              if (pkt?.text) {
                builtDraft = builtDraft ? `${builtDraft} ${pkt.text}` : pkt.text;
                setStreamingDraft(builtDraft);
                voice.enqueueClause(pkt, { conversationId: resolvedConvId });
              }
            } else if (eventName === 'screen_block') {
              const data = payload.data as Record<string, unknown> | undefined;
              if (data) setStreamingScreenData(data);
            } else if (eventName === 'action_proposal') {
              const act = payload.action as AgentActionAuditItem | undefined;
              if (act?.action_id) {
                setActions((prev) => {
                  const rest = prev.filter((a) => a.action_id !== act.action_id);
                  return [...rest, act];
                });
              }
            } else if (eventName === 'done') {
              const assistantMsg = payload.assistant_message as AgentMessageItem | undefined;
              const nextSuggestions = payload.suggested_prompts as AgentSuggestedPrompt[] | undefined;
              if (Array.isArray(nextSuggestions)) {
                setSuggestedPrompts(nextSuggestions);
              }
              if (assistantMsg?.id) {
                if (assistantMsg.conversation_id) {
                  resolvedConvId = assistantMsg.conversation_id;
                  setActiveConversationId(assistantMsg.conversation_id);
                }
                if (useVoiceStream && resolvedConvId) {
                  voice.bindActiveTurnIds(resolvedConvId, assistantMsg.id);
                }
                setMessages((prev) => [...prev.filter((m) => m.id !== assistantMsg.id), assistantMsg]);
                setStreamingDraft('');
              }
            }
          },
          {
            signal: ctrl.signal,
            realmOverride: effectiveRealm,
            slugOverride: effectiveSlug || undefined,
          }
        );

        void loadConversations();
      } catch (err) {
        if ((err as { name?: string })?.name !== 'AbortError') {
          setError(err instanceof Error ? err.message : tr('حدث خطأ أثناء التواصل مع المساعد.', 'Agent request failed.'));
        }
      } finally {
        setSending(false);
        streamAbortRef.current = null;
      }
    },
    [
      activeConversationId,
      effectiveRealm,
      effectiveSlug,
      enqueueOfflineCommand,
      isOnline,
      loadConversations,
      locale,
      sending,
      setActiveConversationId,
      tr,
      voice,
      voiceEnabled,
    ]
  );

  const handleConfirmAction = async (actionId: string) => {
    if (!effectiveRealm) return;
    setActionBusyId(actionId);
    setError(null);
    try {
      const res = await apiFetch<{ status: string; action: AgentActionAuditItem }>(
        `/api/v1/agent/actions/${actionId}/confirm`,
        {
          method: 'POST',
          silentProgress: true,
          realmOverride: effectiveRealm,
          slugOverride: effectiveSlug || undefined,
        },
        effectiveSlug || undefined
      );
      if (res?.action) {
        setActions((prev) => prev.map((a) => (a.action_id === actionId ? res.action : a)));
      }
      if (activeConversationId) {
        void loadConversationDetail(activeConversationId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('تعذر تأكيد وتنفيذ الإجراء.', 'Action confirmation failed.'));
    } finally {
      setActionBusyId(null);
    }
  };

  const handleCancelAction = async (actionId: string) => {
    if (!effectiveRealm) return;
    setActionBusyId(actionId);
    setError(null);
    try {
      const res = await apiFetch<{ status: string; action: AgentActionAuditItem }>(
        `/api/v1/agent/actions/${actionId}/cancel`,
        {
          method: 'POST',
          silentProgress: true,
          realmOverride: effectiveRealm,
          slugOverride: effectiveSlug || undefined,
        },
        effectiveSlug || undefined
      );
      if (res?.action) {
        setActions((prev) => prev.map((a) => (a.action_id === actionId ? res.action : a)));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('تعذر إلغاء المقترح.', 'Failed to cancel action.'));
    } finally {
      setActionBusyId(null);
    }
  };

  const handleUploadFile = async (file: File, mode: 'ocr' | 'attachment') => {
    if (!effectiveRealm || uploadingFile) return;
    if (!isOnline) {
      setError(tr('يتطلب تحليل الصور والملفات توفر اتصال بالإنترنت.', 'OCR and file ingestion require internet connectivity.'));
      return;
    }
    setError(null);
    setUploadingFile(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      if (activeConversationId) fd.append('conversation_id', activeConversationId);
      const endpoint = mode === 'ocr' ? '/api/v1/agent/vision/ocr' : '/api/v1/agent/attachments/upload';
      const res = await apiFetch<{
        attachment: AgentAttachmentItem;
        pending_action?: AgentActionAuditItem | null;
      }>(
        endpoint,
        {
          method: 'POST',
          formData: fd,
          silentProgress: true,
          realmOverride: effectiveRealm,
          slugOverride: effectiveSlug || undefined,
        },
        effectiveSlug || undefined
      );
      if (res?.attachment) {
        setActiveAttachment(res.attachment);
      }
      if (res?.pending_action) {
        const pending = res.pending_action;
        setActions((prev) => [...prev.filter((a) => a.action_id !== pending.action_id), pending]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('تعذر قراءة أو رفع الملف.', 'Failed to ingest file.'));
    } finally {
      setUploadingFile(false);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      if (it && it.type.startsWith('image/')) {
        const blob = it.getAsFile();
        if (blob) {
          e.preventDefault();
          void handleUploadFile(blob, 'ocr');
          return;
        }
      }
    }
  };

  const handleToggleMic = () => {
    if (voice.isListening) {
      voice.stopListening();
      return;
    }
    void voice.startListening({
      onFinalTranscript: (transcript) => {
        void executeAgentTurn({ text: transcript, inputMode: 'voice' });
      },
      onRecordedWavBase64: (wavBase64) => {
        void executeAgentTurn({ audioBase64: wavBase64, inputMode: 'voice' });
      },
    });
  };

  const handleExportCurrentPdf = async () => {
    if (!activeConversationId || !effectiveRealm) return;
    try {
      await downloadAuthorizedFile(
        `/api/v1/agent/conversations/${activeConversationId}/export/pdf?locale=${locale}&include_actions=true`,
        `agent-transcript-${activeConversationId}-${locale}.pdf`,
        effectiveSlug || undefined,
        effectiveRealm
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('تعذر تصدير PDF.', 'PDF export failed.'));
    }
  };

  const quickTools = useMemo(() => (sessionProfile?.allowed_tools || []).slice(0, 4), [sessionProfile?.allowed_tools]);

  const activeFollowUpPrompts = useMemo<AgentSuggestedPrompt[]>(() => {
    if (suggestedPrompts.length > 0) return suggestedPrompts;
    if (Array.isArray(sessionProfile?.suggested_prompts) && sessionProfile.suggested_prompts.length > 0) {
      return sessionProfile.suggested_prompts;
    }
    const base: AgentSuggestedPrompt[] = [
      {
        label_ar: 'نبذة عن النظام',
        label_en: 'About EventLedger',
        prompt_ar: 'تحدثني قليلاً عن هذا النظام وما يمكنك فعله',
        prompt_en: 'Tell me about this system and what you can do',
        tool_name: null,
        mutating: false,
      },
      ...quickTools.map((t) => ({
        label_ar: t.title_ar,
        label_en: t.title_en,
        prompt_ar: t.title_ar,
        prompt_en: t.title_en,
        tool_name: t.tool_name,
        mutating: t.mutating,
      })),
    ];
    return base.slice(0, 4);
  }, [quickTools, sessionProfile?.suggested_prompts, suggestedPrompts]);

  const handleSelectSuggestedPrompt = useCallback(
    (prompt: AgentSuggestedPrompt) => {
      if (sending) return;
      if (prompt.tool_name === 'verify_gate_pass_clearance') {
        setTab('CHAT');
        setGateScannerOpen(true);
        setOpenLiveCameraSignal((n) => n + 1);
        return;
      }
      const promptText = isRtl ? prompt.prompt_ar : prompt.prompt_en;
      if (prompt.mutating) {
        setInputValue(promptText);
        return;
      }
      void executeAgentTurn({
        text: promptText,
        requestedTool: prompt.tool_name || undefined,
        inputMode: 'text',
      });
    },
    [executeAgentTurn, isRtl, sending]
  );

  const latestScreenData = useMemo(() => {
    if (streamingScreenData) return streamingScreenData;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.role === 'assistant' && Array.isArray(m.tool_calls_json) && m.tool_calls_json.length > 0) {
        const res = m.tool_calls_json[0]?.result;
        if (res && typeof res === 'object') return res;
      }
    }
    return null;
  }, [messages, streamingScreenData]);

  if (!isAuthenticated || !drawerOpen) {
    return null;
  }

  const realmBadge =
    effectiveRealm === 'PLATFORM'
      ? { label: tr('مستشار المنصة الذكي', 'PLATFORM STRATEGIST'), cls: 'bg-amber-500/20 text-amber-300 border-amber-500/40' }
      : effectiveRealm === 'CLIENT'
        ? { label: tr('مرافق الضيافة الذكي', 'CLIENT CONCIERGE'), cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' }
        : { label: tr('مساعد القاعة الذكي', 'SMART HALL ASSISTANT'), cls: 'bg-sky-500/20 text-sky-300 border-sky-500/40' };

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      role="dialog"
      aria-modal="true"
      aria-label={sessionProfile?.persona_title || tr('مساعد القاعة الذكي', 'Smart Hall Assistant')}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          setDrawerOpen(false);
        }
      }}
      className="fixed inset-0 z-[75] flex justify-end bg-slate-950/60 backdrop-blur-sm transition-opacity motion-reduce:transition-none"
    >
      <aside className="flex h-full w-full max-w-xl flex-col border-s border-[var(--brand-primary,#D4AF37)]/40 bg-slate-50 text-slate-900 shadow-2xl dark:bg-slate-950 dark:text-white">
        {/* Header */}
        <div className="border-b border-slate-200 bg-slate-950 px-4 py-3 text-white dark:border-slate-800">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-[var(--brand-primary,#D4AF37)] text-slate-950">
                  <Sparkles className="h-3.5 w-3.5" />
                </span>
                <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${realmBadge.cls}`}>
                  {realmBadge.label}
                </span>
                <select
                  value={selectedAccent}
                  onChange={(e) => {
                    const next = e.target.value as ElAccent;
                    setSelectedAccent(next);
                    try { window.localStorage.setItem('eventledger_ai_concierge_accent', next); } catch { /* ignore */ }
                  }}
                  aria-label={tr('اللهجة الصوتية', 'Voice dialect')}
                  className="max-w-[96px] truncate rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-slate-200"
                >
                  {EL_ACCENTS.map((a) => (
                    <option key={a.id} value={a.id}>{isRtl ? a.ar : a.en}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    if (teacherOpen && teacherCard) {
                      setTeacherOpen(false);
                    } else {
                      void askTeacherAi(
                        tr(
                          'علّمني خطوة بخطوة حجز القاعات وتعارض التواريخ وبوابة الضيوف والتسويات.',
                          'Teach me step by step how hall bookings, date conflicts, gate clearance, and settlements work.'
                        ),
                        'teacher_ai'
                      );
                    }
                  }}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${teacherOpen
                    ? 'border-amber-400 bg-amber-400 text-slate-950'
                    : 'border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                    }`}
                >
                  <GraduationCap className="h-3 w-3" />
                  <span>{tr('المعلم الذكي', 'Teacher AI')}</span>
                </button>
                {!isOnline && (
                  <span className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                    <WifiOff className="h-3 w-3" />
                    <span>{tr('غير متصل', 'Offline')}</span>
                  </span>
                )}
              </div>
              <h2 className="mt-1.5 truncate text-sm font-bold text-white">
                {sessionProfile?.persona_title || tr('مساعد القاعة الذكي', 'Smart Hall Assistant')}
              </h2>
              <p className="truncate text-[10px] font-semibold text-amber-300">
                {contextBadge
                  ? tr(contextBadge.ar, contextBadge.en)
                  : `${realmBadge.label} · ${effectiveSlug || 'EventLedger'}`}
              </p>
            </div>

            <div className="relative flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={startNewConversation}
                title={tr('محادثة جديدة', 'New conversation')}
                aria-label={tr('محادثة جديدة', 'New conversation')}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-slate-300 hover:border-[var(--brand-primary,#D4AF37)] hover:text-white"
              >
                <MessageSquarePlus className="h-4 w-4" />
              </button>

              {activeConversationId && (
                <button
                  type="button"
                  onClick={() => void handleExportCurrentPdf()}
                  title={tr('تصدير المحادثة PDF (منقح)', 'Export redacted conversation PDF')}
                  aria-label={tr('تصدير PDF', 'Export PDF')}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--brand-primary,#D4AF37)]/50 bg-[var(--brand-primary,#D4AF37)]/15 px-2 text-[11px] font-bold text-[#D4AF37] hover:bg-[var(--brand-primary,#D4AF37)] hover:text-slate-950"
                >
                  <FileDown className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">PDF</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  if (voice.isSpeaking) void voice.bargeIn();
                  if (!voiceEnabled) voice.unlockAudio();
                  void updatePreferences({ voice_enabled: !voiceEnabled });
                }}
                title={voiceEnabled ? tr('كتم النطق الصوتي', 'Mute voice replies') : tr('تفعيل النطق الصوتي', 'Enable voice replies')}
                aria-label={voiceEnabled ? tr('كتم النطق الصوتي', 'Mute voice replies') : tr('تفعيل النطق الصوتي', 'Enable voice replies')}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-slate-300 hover:border-[var(--brand-primary,#D4AF37)] hover:text-white"
              >
                {voiceEnabled ? <Volume2 className="h-4 w-4 text-[#D4AF37]" /> : <VolumeX className="h-4 w-4 text-slate-500" />}
              </button>

              <button
                type="button"
                onClick={() => setHideDropdownOpen((prev) => !prev)}
                title={tr('إخفاء أيقونة المساعد', 'Hide launcher icon')}
                aria-label={tr('إخفاء أيقونة المساعد', 'Hide launcher icon')}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-slate-300 hover:border-[var(--brand-primary,#D4AF37)] hover:text-white"
              >
                <EyeOff className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label={tr('إغلاق نافذة المساعد', 'Close assistant drawer')}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-slate-300 hover:border-rose-500 hover:text-rose-400"
              >
                <X className="h-4 w-4" />
              </button>

              {hideDropdownOpen && (
                <div className="absolute end-0 top-10 z-20 w-56 rounded-xl border border-slate-700 bg-slate-900 p-2 text-start text-xs shadow-2xl">
                  <button
                    type="button"
                    onClick={() => {
                      setHideDropdownOpen(false);
                      void hideLauncher('HIDDEN_SESSION');
                    }}
                    className="block w-full rounded-lg px-2.5 py-2 text-start font-semibold text-slate-200 hover:bg-slate-800"
                  >
                    {tr('إخفاء الأيقونة حتى الدخول القادم', 'Hide icon until next login')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setHideDropdownOpen(false);
                      void hideLauncher('HIDDEN_ALWAYS');
                    }}
                    className="mt-0.5 block w-full rounded-lg px-2.5 py-2 text-start font-semibold text-rose-400 hover:bg-rose-500/10"
                  >
                    {tr('إخفاء الأيقونة بالكامل', 'Hide icon completely')}
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Navigation Tabs */}
          <div role="tablist" className="mt-3 flex gap-1 border-t border-slate-800 pt-2">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'CHAT'}
              onClick={() => setTab('CHAT')}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-bold transition motion-reduce:transition-none ${tab === 'CHAT'
                ? 'bg-[var(--brand-primary,#D4AF37)] text-slate-950'
                : 'text-slate-300 hover:bg-slate-900 hover:text-white'
                }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>{tr('مساعد القاعة الذكي', 'Smart Assistant')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'ARCHIVE'}
              onClick={() => setTab('ARCHIVE')}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-bold transition motion-reduce:transition-none ${tab === 'ARCHIVE'
                ? 'bg-[var(--brand-primary,#D4AF37)] text-slate-950'
                : 'text-slate-300 hover:bg-slate-900 hover:text-white'
                }`}
            >
              <Archive className="h-3.5 w-3.5" />
              <span>{tr('الأرشيف والـ PDF', 'Archive & PDF')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'SETTINGS'}
              onClick={() => setTab('SETTINGS')}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-bold transition motion-reduce:transition-none ${tab === 'SETTINGS'
                ? 'bg-[var(--brand-primary,#D4AF37)] text-slate-950'
                : 'text-slate-300 hover:bg-slate-900 hover:text-white'
                }`}
            >
              <Settings className="h-3.5 w-3.5" />
              <span>{tr('الصوت والذاكرة', 'Voice & Memory')}</span>
            </button>
          </div>
        </div>

        {/* Error / Voice / Offline Banners */}
        {(error || voice.voiceError || voice.lastBargeInNotice) && (
          <div className="space-y-1 border-b border-slate-200 bg-white px-4 py-2 text-xs dark:border-slate-800 dark:bg-slate-900">
            {error && (
              <div className="flex items-center justify-between gap-2 text-rose-600 dark:text-rose-400">
                <span className="min-w-0 flex-1 break-words font-semibold">{error}</span>
                <button type="button" onClick={() => setError(null)} className="shrink-0">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            {voice.voiceError && (
              <div className="flex items-center justify-between gap-2 text-amber-600 dark:text-amber-300">
                <span className="min-w-0 flex-1 break-words font-semibold">{voice.voiceError}</span>
                <button type="button" onClick={() => voice.setVoiceError(null)} className="shrink-0">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            {voice.lastBargeInNotice && (
              <div className="flex items-center justify-between gap-2 text-emerald-600 dark:text-emerald-300">
                <span>{voice.lastBargeInNotice}</span>
                <button type="button" onClick={() => voice.setLastBargeInNotice(null)} className="shrink-0">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
        )}

        {/* Offline Queue Status */}
        {offlineQueue.length > 0 && (
          <div className="flex items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-800 dark:text-amber-200">
            <div className="flex items-center gap-2 font-semibold">
              <WifiOff className="h-3.5 w-3.5 shrink-0" />
              <span>
                {tr(
                  `لديك ${offlineQueue.length} أوامر/ملاحظات محفوظة محلياً للمزامنة.`,
                  `${offlineQueue.length} queued offline command(s) ready to sync.`
                )}
              </span>
            </div>
            {isOnline && (
              <button
                type="button"
                onClick={() => void flushOfflineQueue()}
                className="rounded-lg bg-[var(--brand-primary,#D4AF37)] px-2.5 py-1 text-[11px] font-bold text-slate-950"
              >
                {tr('مزامنة الآن', 'Sync Now')}
              </button>
            )}
          </div>
        )}

        {/* Active Live Voice Playback & Barge-In Banner */}
        {voice.isSpeaking && (
          <div className="flex items-center justify-between gap-2 border-b border-[var(--brand-primary,#D4AF37)]/40 bg-[var(--brand-primary,#D4AF37)]/15 px-4 py-2 text-xs">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 font-bold text-amber-800 dark:text-[#D4AF37]">
                <Volume2 className="h-3.5 w-3.5 shrink-0 animate-pulse motion-reduce:animate-none" />
                <span className="truncate">{voice.currentClauseText || tr('جاري التحدث...', 'Speaking...')}</span>
              </div>
              <div dir="ltr" className="font-mono text-[10px] text-slate-500 dark:text-slate-300">
                Clause #{(voice.currentClauseIndex ?? 0) + 1} · Spoken chars: {voice.spokenCharsCount}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void voice.bargeIn()}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-rose-500"
            >
              <Square className="h-3 w-3 fill-current" />
              <span>{tr('مقاطعة الصوت', 'Interrupt')}</span>
            </button>
          </div>
        )}

        {/* Tab Bodies */}
        <div className="min-h-0 flex-1 overflow-hidden">
          {tab === 'ARCHIVE' && (
            <AgentArchiveTab
              locale={locale}
              archivedFilter={archivedFilter}
              onChangeArchivedFilter={setArchivedFilter}
              searchQuery={searchQuery}
              onChangeSearchQuery={setSearchQuery}
              conversations={conversations}
              loading={loadingConvs}
              activeConversationId={activeConversationId}
              effectiveRealm={effectiveRealm}
              effectiveSlug={effectiveSlug}
              onSelectConversation={async (cid) => {
                await loadConversationDetail(cid);
                setTab('CHAT');
              }}
              onReloadList={loadConversations}
              onError={setError}
            />
          )}

          {tab === 'SETTINGS' && <AgentSettingsTab locale={locale} onError={setError} />}

          {tab === 'CHAT' && (
            <div className="flex h-full flex-col">
              {/* Conversation Stream + Actions */}
              <div className="flex-1 space-y-3 overflow-y-auto p-4">
                {hasGateClearanceTool && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setGateScannerOpen((prev) => !prev)}
                        className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-bold transition motion-reduce:transition-none ${gateScannerOpen
                          ? 'border-[var(--brand-primary,#D4AF37)] bg-[var(--brand-primary,#D4AF37)] text-slate-950'
                          : 'border-slate-300 bg-white text-slate-700 hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
                          }`}
                      >
                        <QrCode className="h-3.5 w-3.5" />
                        <span>
                          {gateScannerOpen
                            ? tr('إخفاء ماسح بوابة QR', 'Hide Gate QR Scanner')
                            : tr('ماسح بوابة QR والتحقق الصوتي', 'Gate QR & Spoken Clearance')}
                        </span>
                      </button>
                    </div>
                    {gateScannerOpen && (
                      <GateClearanceScannerPanel
                        locale={locale}
                        effectiveRealm={effectiveRealm}
                        effectiveSlug={effectiveSlug}
                        conversationId={activeConversationId}
                        openLiveCameraSignal={openLiveCameraSignal}
                        onError={setError}
                      />
                    )}
                  </div>
                )}

                {messages.length === 0 && !streamingDraft && (
                  <div className="space-y-3 rounded-2xl border border-[var(--brand-primary,#D4AF37)]/40 bg-white p-4 shadow-sm dark:bg-slate-900/70">
                    <div className="text-xs font-bold text-[var(--brand-primary,#D4AF37)]">
                      {sessionProfile?.persona_title || tr('مساعد القاعة الذكي', 'Smart Hall Assistant')}
                    </div>
                    <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-200">
                      {sessionProfile?.greeting ||
                        tr(
                          'مرحباً بك! أنا مساعد القاعة الذكي — تحدث معي صوتياً أو نصياً، أو التقط صورة لإيصال أو ملف ضيوف وسأساعدك فوراً.',
                          'Welcome! I am your Smart Hall Assistant — ask via text or voice, or upload a receipt, guest list, or BEO file.'
                        )}
                    </p>

                    {activeFollowUpPrompts.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {activeFollowUpPrompts.map((chip, idx) => (
                          <button
                            key={`${chip.tool_name || 'conv'}-${idx}`}
                            type="button"
                            disabled={sending}
                            onClick={() => handleSelectSuggestedPrompt(chip)}
                            className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] font-semibold text-slate-700 transition hover:border-[var(--brand-primary,#D4AF37)] hover:text-slate-950 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:text-white"
                          >
                            {chip.tool_name === 'verify_gate_pass_clearance' ? '📷 ' : chip.mutating ? '⚡ ' : '✦ '}
                            {isRtl ? chip.label_ar : chip.label_en}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {teacherOpen && (
                  <div className="mb-3 rounded-2xl border border-amber-400/50 bg-amber-50/90 p-3 text-xs text-slate-900 shadow-sm dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-slate-100">
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-bold text-amber-800 dark:text-amber-300">
                        <GraduationCap className="h-3.5 w-3.5" />
                        <span>{tr('المعلم الذكي · مرشد تفاعلي', 'Teacher AI · Guided Co-Pilot')}</span>
                      </span>
                      <button type="button" onClick={() => setTeacherOpen(false)} className="text-slate-500 hover:text-slate-900 dark:hover:text-white">
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    {teacherBusy ? (
                      <div className="inline-flex items-center gap-2 py-1 text-[11px] text-slate-600 dark:text-slate-300">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-600" />
                        <span>{tr('يفكّر ويكتب الرد...', 'Thinking...')}</span>
                      </div>
                    ) : teacherCard ? (
                      <div className="space-y-2">
                        <div dir="auto" style={{ unicodeBidi: 'plaintext' }}>
                          <FormattedAssistantText content={teacherCard.reply} />
                        </div>
                        {teacherCard.executionTrace && (
                          <div className="border-t border-amber-300/40 pt-1.5">
                            <button
                              type="button"
                              onClick={() => setTeacherTraceOpen((v) => !v)}
                              className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-800 dark:text-amber-300 hover:underline"
                            >
                              {teacherTraceOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                              <Cpu className="h-3 w-3" />
                              <span>{tr('تتبع الاستدلال والتنفيذ', 'Reasoning / Execution Trace')}</span>
                            </button>
                            {teacherTraceOpen && (
                              <div className="mt-1 rounded-lg bg-white/80 p-2 font-mono text-[10px] text-slate-700 dark:bg-slate-900/80 dark:text-slate-300">
                                <div>Intent: {teacherCard.executionTrace.intent}</div>
                                <div>Subagent: {tr(teacherCard.executionTrace.subagentLabelAr, teacherCard.executionTrace.subagentLabelEn)}</div>
                                <div>Target: {teacherCard.executionTrace.targetRouteOrModal}</div>
                                <div>Safety: {teacherCard.executionTrace.safetyTier}</div>
                                <div>Identity: {teacherCard.executionTrace.identityScope}</div>
                                <div>Workspace: {teacherCard.executionTrace.workspaceScope}</div>
                              </div>
                            )}
                          </div>
                        )}
                        {teacherCard.actionChips.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {teacherCard.actionChips.map((ac) => (
                              <button
                                key={ac.id}
                                type="button"
                                onClick={() => {
                                  if (ac.kind === 'open_screen' && ac.targetRoute) {
                                    setDrawerOpen(false);
                                    router.push(ac.targetRoute);
                                    return;
                                  }
                                  void askTeacherAi(tr(ac.promptAr || ac.labelAr, ac.promptEn || ac.labelEn), 'teacher_ai');
                                }}
                                className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-[10px] font-bold text-white hover:bg-amber-600 dark:bg-amber-500 dark:text-slate-950"
                              >
                                <Compass className="h-3 w-3" />
                                <span>{tr(ac.labelAr, ac.labelEn)}</span>
                              </button>
                            ))}
                          </div>
                        )}
                        {teacherCard.followUpChips.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {teacherCard.followUpChips.map((ch, idx) => (
                              <button
                                key={idx}
                                type="button"
                                onClick={() => void askTeacherAi(tr(ch.promptAr, ch.promptEn), ch.subagent || 'teacher_ai')}
                                className="inline-flex items-center gap-1 rounded-full border border-amber-400/50 bg-white/80 px-2.5 py-1 text-[10px] font-semibold text-amber-900 hover:bg-amber-100 dark:bg-slate-900 dark:text-amber-200"
                              >
                                <Sparkles className="h-2.5 w-2.5" />
                                <span>{tr(ch.labelAr, ch.labelEn)}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : null}
                  </div>
                )}

                {messages.map((msg) => {
                  const isUser = msg.role === 'user';
                  const isThisMsgSpeaking =
                    voice.isSpeaking && (voice.activeMessageId === msg.id || !voice.activeMessageId);
                  const toolRes =
                    !isUser && Array.isArray(msg.tool_calls_json) && msg.tool_calls_json[0]?.result
                      ? (msg.tool_calls_json[0].result as Record<string, unknown>)
                      : null;

                  return (
                    <div key={msg.id} className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}>
                      <div
                        className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed shadow-sm ${isUser
                          ? 'bg-slate-900 text-white dark:bg-[var(--brand-primary,#D4AF37)] dark:text-slate-950'
                          : 'border border-slate-200 bg-white text-slate-800 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100'
                          }`}
                      >
                        {isUser ? (
                          <div dir="auto" style={{ unicodeBidi: 'plaintext' }} className="whitespace-pre-wrap break-words">{msg.content}</div>
                        ) : (
                          <div dir="auto" style={{ unicodeBidi: 'plaintext' }}>
                            <FormattedAssistantText content={msg.content} />
                          </div>
                        )}
                        {toolRes && <ScreenDataBlock data={toolRes} locale={locale} />}
                        <div className="mt-1.5 flex items-center justify-between gap-2 text-[9px]">
                          <div dir="ltr" className="flex items-center gap-2 font-mono opacity-60">
                            <span>{msg.input_mode}</span>
                            <span>{msg.created_at.slice(11, 16)}</span>
                          </div>
                          {!isUser && (
                            <button
                              type="button"
                              onClick={() => {
                                if (isThisMsgSpeaking) {
                                  void voice.bargeIn();
                                } else {
                                  voice.speakText(msg.spoken_content || msg.content, {
                                    conversationId: activeConversationId,
                                    messageId: msg.id,
                                  });
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-bold text-slate-700 hover:border-[var(--brand-primary,#D4AF37)] hover:text-slate-950 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                            >
                              {isThisMsgSpeaking ? (
                                <>
                                  <Square className="h-2.5 w-2.5 fill-current text-rose-500" />
                                  <span>{tr('إيقاف', 'Stop')}</span>
                                </>
                              ) : (
                                <>
                                  <Volume2 className="h-3 w-3 text-[var(--brand-primary,#D4AF37)]" />
                                  <span>{tr('استماع', 'Listen')}</span>
                                </>
                              )}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}

                {streamingDraft && (
                  <div className="flex flex-col items-start">
                    <div className="max-w-[90%] rounded-2xl border border-[var(--brand-primary,#D4AF37)]/50 bg-white px-3.5 py-2.5 text-xs leading-relaxed text-slate-800 shadow-sm dark:bg-slate-900 dark:text-slate-100">
                      <FormattedAssistantText content={streamingDraft} />
                      {latestScreenData && streamingScreenData && (
                        <ScreenDataBlock data={latestScreenData} locale={locale} />
                      )}
                    </div>
                  </div>
                )}

                {/* Confirmation-Gated Action Cards */}
                {actions
                  .filter((act) => act.execution_status !== 'EXECUTED_READONLY')
                  .map((act) => {
                    const isPending = act.execution_status === 'PENDING_CONFIRM';
                    const isExecuted = act.execution_status === 'CONFIRMED_EXECUTED';
                    const isCancelled = act.execution_status === 'CANCELLED';
                    const title = String(
                      (isRtl
                        ? act.preview_summary?.action_title_ar
                        : act.preview_summary?.action_title_en) ||
                      act.tool_name.replace(/_/g, ' ')
                    );

                    return (
                      <div
                        key={act.action_id}
                        className={`space-y-2 rounded-xl border p-3 text-xs ${isPending
                          ? 'border-[var(--brand-primary,#D4AF37)] bg-[var(--brand-primary,#D4AF37)]/10'
                          : isExecuted
                            ? 'border-emerald-500/40 bg-emerald-500/10'
                            : 'border-slate-300 bg-slate-100/70 dark:border-slate-800 dark:bg-slate-900/60'
                          }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
                            {isPending ? (
                              <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--brand-primary,#D4AF37)]" />
                            ) : isExecuted ? (
                              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                            ) : (
                              <XCircle className="h-4 w-4 shrink-0 text-slate-400" />
                            )}
                            <span>{title}</span>
                          </div>
                          <span dir="ltr" className="rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase">
                            {act.execution_status}
                          </span>
                        </div>

                        {act.preview_summary && <ScreenDataBlock data={act.preview_summary} locale={locale} />}
                        {isExecuted && act.result_summary && (
                          <ScreenDataBlock data={act.result_summary} locale={locale} />
                        )}

                        {act.expires_at && isPending && (
                          <div dir="ltr" className="font-mono text-[10px] text-slate-500">
                            Expires: {act.expires_at.slice(0, 19).replace('T', ' ')} UTC
                          </div>
                        )}

                        {isPending && (
                          <div className="flex flex-wrap gap-2 pt-1">
                            <button
                              type="button"
                              disabled={actionBusyId === act.action_id}
                              onClick={() => void handleConfirmAction(act.action_id)}
                              className="inline-flex min-h-[34px] flex-1 items-center justify-center gap-1 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 font-bold text-slate-950 hover:opacity-90 disabled:opacity-50"
                            >
                              {actionBusyId === act.action_id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
                              ) : (
                                <Check className="h-3.5 w-3.5" />
                              )}
                              <span>{tr('تأكيد وتنفيذ الإجراء', 'Confirm & Execute')}</span>
                            </button>
                            <button
                              type="button"
                              disabled={actionBusyId === act.action_id}
                              onClick={() => void handleCancelAction(act.action_id)}
                              className="inline-flex min-h-[34px] items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-3 font-semibold text-slate-700 hover:border-rose-500 hover:text-rose-600 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
                            >
                              <X className="h-3.5 w-3.5" />
                              <span>{tr('إلغاء', 'Cancel')}</span>
                            </button>
                          </div>
                        )}

                        {isCancelled && (
                          <div className="text-[11px] font-semibold text-slate-500">
                            {tr('تم إلغاء هذا المقترح بأمان ولم يُجرَ أي تعديل.', 'Proposal cancelled cleanly without modifying records.')}
                          </div>
                        )}
                      </div>
                    );
                  })}

                {activeAttachment && (
                  <AgentAttachmentCard
                    locale={locale}
                    attachment={activeAttachment}
                    effectiveRealm={effectiveRealm}
                    effectiveSlug={effectiveSlug}
                    onActionProposed={(pendingAct, updatedAtt) => {
                      setActiveAttachment(updatedAtt);
                      setActions((prev) => [...prev.filter((a) => a.action_id !== pendingAct.action_id), pendingAct]);
                    }}
                    onDismiss={() => setActiveAttachment(null)}
                    onError={setError}
                  />
                )}

                {messages.length > 0 && !sending && !streamingDraft && activeFollowUpPrompts.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {activeFollowUpPrompts.map((chip, idx) => (
                      <button
                        key={`followup-${chip.tool_name || 'conv'}-${idx}`}
                        type="button"
                        disabled={sending}
                        onClick={() => handleSelectSuggestedPrompt(chip)}
                        className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 shadow-sm transition hover:border-[var(--brand-primary,#D4AF37)] hover:text-slate-950 disabled:opacity-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:text-white"
                      >
                        {chip.tool_name === 'verify_gate_pass_clearance' ? '📷 ' : chip.mutating ? '⚡ ' : '✦ '}
                        {isRtl ? chip.label_ar : chip.label_en}
                      </button>
                    ))}
                  </div>
                )}

                <div ref={scrollEndRef} />
              </div>

              {/* Composer Bar */}
              <div className="border-t border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                {voice.isListening && (
                  <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                    <span className="truncate">
                      {voice.interimTranscript ||
                        (voice.micMode === 'WAV_RECORDER'
                          ? tr('جاري التسجيل الصوتي WAV... اضغط إيقاف عند الانتهاء.', 'Recording WAV audio... click stop when finished.')
                          : tr('تحدث الآن (يدعم اللهجات اليمنية والإنجليزية)...', 'Listening now (Yemeni dialects & English)...'))}
                    </span>
                    <button
                      type="button"
                      onClick={() => voice.stopListening()}
                      className="shrink-0 rounded bg-rose-600 px-2 py-0.5 text-[10px] font-bold text-white"
                    >
                      {tr('إيقاف وإرسال', 'Stop & Send')}
                    </button>
                  </div>
                )}

                <div className="flex items-end gap-1.5">
                  <input
                    ref={cameraInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) void handleUploadFile(f, 'ocr');
                    }}
                  />
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,.xlsx,.csv,.docx,.txt,.json,.png,.jpg,.jpeg,.webp"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) void handleUploadFile(f, 'attachment');
                    }}
                  />

                  {hasGateClearanceTool && (
                    <button
                      type="button"
                      onClick={() => {
                        setTab('CHAT');
                        setGateScannerOpen(true);
                        setOpenLiveCameraSignal((n) => n + 1);
                      }}
                      title={tr('تشغيل كاميرا مسح تصريح QR المباشرة', 'Open Live Gate QR Camera')}
                      aria-label={tr('كاميرا QR المباشرة', 'Open Live QR Camera')}
                      className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--brand-primary,#D4AF37)]/60 bg-[var(--brand-primary,#D4AF37)]/10 text-amber-700 hover:bg-[var(--brand-primary,#D4AF37)] hover:text-slate-950 dark:text-[#D4AF37]"
                    >
                      <QrCode className="h-4 w-4" />
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={uploadingFile || sending}
                    onClick={() => cameraInputRef.current?.click()}
                    title={tr('قراءة صورة إيصال (OCR)', 'Receipt Image OCR')}
                    aria-label={tr('قراءة صورة إيصال OCR', 'Receipt image OCR')}
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-600 hover:border-[var(--brand-primary,#D4AF37)] hover:text-slate-950 disabled:opacity-50 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300"
                  >
                    {uploadingFile ? (
                      <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
                    ) : (
                      <ImagePlus className="h-4 w-4" />
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={uploadingFile || sending}
                    onClick={() => fileInputRef.current?.click()}
                    title={tr('رفع ملف (PDF, Excel, CSV, Word, JSON)', 'Upload PDF / Excel / CSV / DOCX / JSON')}
                    aria-label={tr('رفع ملف', 'Upload document')}
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-600 hover:border-[var(--brand-primary,#D4AF37)] hover:text-slate-950 disabled:opacity-50 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300"
                  >
                    <Paperclip className="h-4 w-4" />
                  </button>

                  <button
                    type="button"
                    disabled={sending}
                    onClick={handleToggleMic}
                    title={voice.isListening ? tr('إيقاف الميكروفون', 'Stop microphone') : tr('تحدث بالصوت', 'Voice input')}
                    aria-label={voice.isListening ? tr('إيقاف الميكروفون', 'Stop microphone') : tr('التحدث بالصوت', 'Start microphone')}
                    className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition motion-reduce:transition-none ${voice.isListening
                      ? 'border-rose-500 bg-rose-500 text-white'
                      : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300'
                      }`}
                  >
                    {voice.isListening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  </button>

                  <textarea
                    rows={1}
                    value={inputValue}
                    onChange={(e) => setInputValue(e.target.value)}
                    onPaste={handlePaste}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void executeAgentTurn({ text: inputValue, inputMode: 'text' });
                      }
                    }}
                    placeholder={tr(
                      'اكتب أمرك أو الصق صورة إيصال هنا...',
                      'Type a request or paste a receipt screenshot...'
                    )}
                    className="max-h-28 min-h-[40px] flex-1 resize-none rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs outline-none focus:border-[var(--brand-primary,#D4AF37)] dark:border-slate-800 dark:bg-slate-950"
                  />

                  <button
                    type="button"
                    disabled={sending || !inputValue.trim()}
                    onClick={() => void executeAgentTurn({ text: inputValue, inputMode: 'text' })}
                    aria-label={tr('إرسال', 'Send message')}
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--brand-primary,#D4AF37)] text-slate-950 shadow transition hover:opacity-90 disabled:opacity-50"
                  >
                    {sending ? (
                      <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
                    ) : (
                      <Send className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

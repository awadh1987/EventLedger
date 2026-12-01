'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Brain,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  ShieldCheck,
  Trash2,
  Volume2,
} from 'lucide-react';
import { useAgentDock } from '@/components/agent/AgentDockProvider';
import { apiFetch } from '@/lib/api';
import { isNaturalSpeechVoice, pickBestVoice, voiceAvailabilityNotice } from '@/lib/voiceSelection';
import type {
  AgentDialectCode,
  AgentMemoryItemRecord,
  AgentVoiceGender,
  AgentVoiceTone,
} from '@/lib/types';

const DIALECT_OPTIONS: Array<{ value: AgentDialectCode; labelAr: string; labelEn: string }> = [
  { value: 'AUTO', labelAr: 'تلقائي (يتعرف على اللهجة اليمنية)', labelEn: 'Auto-Detect Yemeni / EN' },
  { value: 'SANAANI', labelAr: 'صنعاني (Sanaani)', labelEn: 'Sanaani Arabic' },
  { value: 'TAIZZI', labelAr: 'تعزي (Taizzi)', labelEn: "Ta'izzi Arabic" },
  { value: 'ADENI', labelAr: 'عدني (Adeni)', labelEn: 'Adeni Arabic' },
  { value: 'HADHRAMI', labelAr: 'حضرمي (Hadhrami)', labelEn: 'Hadhrami Arabic' },
  { value: 'TIHAMI', labelAr: 'تهامي (Tihami)', labelEn: 'Tihami Arabic' },
  { value: 'MSA', labelAr: 'العربية الفصحى (MSA)', labelEn: 'Modern Standard Arabic' },
  { value: 'EN', labelAr: 'الإنجليزية (English)', labelEn: 'English' },
];

export function AgentSettingsTab({
  locale,
  onError,
}: {
  locale: 'ar' | 'en';
  onError: (msg: string) => void;
}) {
  const {
    sessionProfile,
    isLauncherHidden,
    hideMode,
    hideLauncher,
    restoreLauncherAndOpen,
    updatePreferences,
    effectiveRealm,
    effectiveSlug,
    voice,
  } = useAgentDock();

  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);
  const prefs = sessionProfile?.preferences;

  const [memories, setMemories] = useState<AgentMemoryItemRecord[]>([]);
  const [memLoading, setMemLoading] = useState(false);
  const [memKey, setMemKey] = useState('');
  const [memValue, setMemValue] = useState('');
  const [memCategory, setMemCategory] = useState<'preference' | 'relationship' | 'glossary' | 'followup'>('preference');
  const [savingPref, setSavingPref] = useState(false);
  const [voiceDiag, setVoiceDiag] = useState<{
    platform: 'browser' | 'android';
    arabic: boolean;
    male: boolean;
    voiceName: string;
    notice: string | null;
  } | null>(null);

  const diagRetryRef = useRef(0);
  const diagRetryTimerRef = useRef<number | null>(null);

  const wantGender = (prefs?.voice_gender || 'FEMALE') as AgentVoiceGender;
  const cloudTtsAvailable = Boolean(sessionProfile?.cloud_tts_available ?? sessionProfile?.llm_configured);
  const refreshVoiceDiagnostics = useCallback(() => {
    if (typeof window === 'undefined') return;
    try {
      if (diagRetryTimerRef.current !== null) {
        window.clearTimeout(diagRetryTimerRef.current);
        diagRetryTimerRef.current = null;
      }
      const langTag = prefs?.preferred_dialect === 'EN' ? 'en-US' : 'ar-SA';
      const bridge = (window as unknown as {
        __elNativeTts?: { getVoiceDiagnostics?: (lang: string, gender: string) => string };
      }).__elNativeTts;
      if (bridge && typeof bridge.getVoiceDiagnostics === 'function') {
        try {
          const raw = JSON.parse(String(bridge.getVoiceDiagnostics(langTag, wantGender) || '{}')) as {
            ready?: boolean;
            arabic?: boolean;
            male?: boolean;
            voice?: string;
          };
          if (raw.ready === false) {
            setVoiceDiag({
              platform: 'android',
              arabic: false,
              male: false,
              voiceName: '',
              notice: null,
            });
            if (diagRetryRef.current < 5) {
              diagRetryRef.current += 1;
              diagRetryTimerRef.current = window.setTimeout(() => {
                refreshVoiceDiagnostics();
              }, 600);
            }
            return;
          }
          diagRetryRef.current = 0;
          const pick = { languageMatched: Boolean(raw.arabic), genderMatched: wantGender !== 'MALE' || Boolean(raw.male), maleAvailable: Boolean(raw.male) };
          setVoiceDiag({
            platform: 'android',
            arabic: Boolean(raw.arabic),
            male: Boolean(raw.male),
            voiceName: String(raw.voice || ''),
            notice: voiceAvailabilityNotice(pick, { langTag, gender: wantGender, locale, platform: 'android' }),
          });
          return;
        } catch {
          // fall through to Web Speech diagnostics
        }
      }
      const voices = window.speechSynthesis?.getVoices?.() || [];
      const pick = pickBestVoice(voices, langTag, wantGender);
      const arPick = pickBestVoice(voices, 'ar-SA', wantGender);
      const hasGenuineNativeMale = pick.genderMatched && isNaturalSpeechVoice(pick.voice);
      const usingCloudMale = cloudTtsAvailable && wantGender === 'MALE' && !hasGenuineNativeMale;
      const usingCloudFallback = cloudTtsAvailable && !arPick.languageMatched && wantGender !== 'MALE';
      let diagVoiceName = pick.voice ? `${pick.voice.name} (${pick.voice.lang})` : '';
      let diagNotice = voiceAvailabilityNotice(pick, { langTag, gender: wantGender, locale, platform: 'browser' });
      if (usingCloudMale) {
        diagVoiceName = 'Gemini Neural TTS — Orus (ar · Male)';
        diagNotice = null;
      } else if (usingCloudFallback) {
        diagVoiceName = 'Gemini Neural TTS — Aoede (ar · Female)';
        diagNotice = null;
      }
      setVoiceDiag({
        platform: 'browser',
        arabic: arPick.languageMatched || cloudTtsAvailable,
        male: (arPick.maleAvailable && isNaturalSpeechVoice(pickBestVoice(voices, 'ar-SA', 'MALE').voice)) || cloudTtsAvailable,
        voiceName: diagVoiceName,
        notice: diagNotice,
      });
    } catch {
      // Ignore WebView speechSynthesis / diagnostic errors on OEM Android builds
    }
  }, [cloudTtsAvailable, locale, prefs?.preferred_dialect, wantGender]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    diagRetryRef.current = 0;
    refreshVoiceDiagnostics();
    const synth = window.speechSynthesis;
    const onVoices = () => refreshVoiceDiagnostics();
    try {
      synth?.addEventListener?.('voiceschanged', onVoices);
    } catch {
      // ignore
    }
    return () => {
      if (diagRetryTimerRef.current !== null) {
        window.clearTimeout(diagRetryTimerRef.current);
        diagRetryTimerRef.current = null;
      }
      try {
        synth?.removeEventListener?.('voiceschanged', onVoices);
      } catch {
        // ignore
      }
    };
  }, [refreshVoiceDiagnostics]);

  const loadMemories = useCallback(async () => {
    setMemLoading(true);
    try {
      const res = await apiFetch<{ items: AgentMemoryItemRecord[] }>(
        '/api/v1/agent/memory',
        {
          silentProgress: true,
          realmOverride: effectiveRealm ?? undefined,
          slugOverride: effectiveSlug || undefined,
        },
        effectiveSlug || undefined
      );
      setMemories(res?.items || []);
    } catch {
      // ignore initial memory fetch errors if offline
    } finally {
      setMemLoading(false);
    }
  }, [effectiveRealm, effectiveSlug]);

  useEffect(() => {
    void loadMemories();
  }, [loadMemories]);

  const handlePrefChange = async (patch: Record<string, unknown>) => {
    setSavingPref(true);
    try {
      await updatePreferences(patch);
    } catch (err) {
      onError(err instanceof Error ? err.message : tr('تعذر حفظ التفضيلات.', 'Failed to update preferences.'));
    } finally {
      setSavingPref(false);
    }
  };

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memKey.trim() || !memValue.trim()) return;
    setSavingPref(true);
    try {
      await apiFetch(
        '/api/v1/agent/memory',
        {
          method: 'PUT',
          silentProgress: true,
          realmOverride: effectiveRealm ?? undefined,
          slugOverride: effectiveSlug || undefined,
          body: {
            memory_key: memKey.trim(),
            memory_value: memValue.trim(),
            category: memCategory,
            confidence: 1.0,
          },
        },
        effectiveSlug || undefined
      );
      setMemKey('');
      setMemValue('');
      await loadMemories();
    } catch (err) {
      onError(err instanceof Error ? err.message : tr('تعذر حفظ الذاكرة.', 'Failed to save memory item.'));
    } finally {
      setSavingPref(false);
    }
  };

  const handleDeleteMemory = async (id: string) => {
    setSavingPref(true);
    try {
      await apiFetch(
        `/api/v1/agent/memory/${id}`,
        {
          method: 'DELETE',
          silentProgress: true,
          realmOverride: effectiveRealm ?? undefined,
          slugOverride: effectiveSlug || undefined,
        },
        effectiveSlug || undefined
      );
      await loadMemories();
    } catch (err) {
      onError(err instanceof Error ? err.message : tr('تعذر حذف عنصر الذاكرة.', 'Failed to delete memory item.'));
    } finally {
      setSavingPref(false);
    }
  };

  const handleClearMemory = async () => {
    setSavingPref(true);
    try {
      await apiFetch(
        '/api/v1/agent/memory',
        {
          method: 'DELETE',
          silentProgress: true,
          realmOverride: effectiveRealm ?? undefined,
          slugOverride: effectiveSlug || undefined,
        },
        effectiveSlug || undefined
      );
      await loadMemories();
    } catch (err) {
      onError(err instanceof Error ? err.message : tr('تعذر مسح الذاكرة.', 'Failed to clear memory.'));
    } finally {
      setSavingPref(false);
    }
  };

  const selectCls =
    'min-h-[36px] w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs dark:border-slate-800 dark:bg-slate-950';

  return (
    <div className="h-full space-y-4 overflow-y-auto p-4 text-xs">
      {/* Floating Launcher Visibility */}
      <section className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900/70">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
            {isLauncherHidden ? (
              <EyeOff className="h-4 w-4 text-amber-500" />
            ) : (
              <Eye className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
            )}
            <span>{tr('ظهور أيقونة المساعد العائمة', 'Floating Assistant Launcher Visibility')}</span>
          </div>
          {savingPref && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D4AF37] motion-reduce:animate-none" />}
        </div>

        <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
          {tr(
            'عند اختيار الإخفاء، تختفي الأيقونة نهائياً من الشاشة. يمكنك إعادتها في أي وقت من قائمة الحساب أو Ctrl+Shift+A أو البحث السريع Ctrl+K.',
            'When hidden, zero floating buttons remain on screen. Restore anytime via Account Menu, Ctrl+Shift+A, Ctrl+K, or Profile Settings.'
          )}
        </p>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={savingPref}
            onClick={() => void restoreLauncherAndOpen()}
            className={`rounded-lg border px-3 py-1.5 text-[11px] font-bold transition motion-reduce:transition-none ${
              !isLauncherHidden && hideMode === 'VISIBLE'
                ? 'border-[var(--brand-primary,#D4AF37)] bg-[var(--brand-primary,#D4AF37)] text-slate-950'
                : 'border-slate-300 bg-white text-slate-700 hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200'
            }`}
          >
            {tr('إظهار الأيقونة دائماً', 'Always Visible')}
          </button>
          <button
            type="button"
            disabled={savingPref}
            onClick={() => void hideLauncher('HIDDEN_SESSION')}
            className={`rounded-lg border px-3 py-1.5 text-[11px] font-bold transition motion-reduce:transition-none ${
              hideMode === 'HIDDEN_SESSION'
                ? 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                : 'border-slate-300 bg-white text-slate-700 hover:border-amber-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200'
            }`}
          >
            {tr('إخفاء حتى الدخول القادم', 'Hide Until Next Login')}
          </button>
          <button
            type="button"
            disabled={savingPref}
            onClick={() => void hideLauncher('HIDDEN_ALWAYS')}
            className={`rounded-lg border px-3 py-1.5 text-[11px] font-bold transition motion-reduce:transition-none ${
              hideMode === 'HIDDEN_ALWAYS'
                ? 'border-rose-500 bg-rose-500/15 text-rose-700 dark:text-rose-300'
                : 'border-slate-300 bg-white text-slate-700 hover:border-rose-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200'
            }`}
          >
            {tr('إخفاء الأيقونة بالكامل', 'Hide Completely')}
          </button>
        </div>
      </section>

      {/* Voice & Yemeni Dialect */}
      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900/70">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
            <Volume2 className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
            <span>{tr('صوت مساعد القاعة الذكي واللهجة اليمنية', 'Smart Hall Assistant Voice & Dialect')}</span>
          </div>
          <label className="flex cursor-pointer items-center gap-1.5 font-semibold">
            <input
              type="checkbox"
              checked={Boolean(prefs?.voice_enabled ?? true)}
              onChange={(e) => void handlePrefChange({ voice_enabled: e.target.checked })}
            />
            <span>{tr('تشغيل النطق الصوتي', 'Voice Audio Enabled')}</span>
          </label>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              {tr('اللهجة واللغة المفضلة', 'Preferred Dialect & Language')}
            </label>
            <select
              value={prefs?.preferred_dialect || 'AUTO'}
              onChange={(e) => void handlePrefChange({ preferred_dialect: e.target.value })}
              className={selectCls}
            >
              {DIALECT_OPTIONS.map((d) => (
                <option key={d.value} value={d.value}>
                  {tr(d.labelAr, d.labelEn)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              {tr('نبرة الصوت', 'Voice Tone Persona')}
            </label>
            <select
              value={prefs?.voice_tone || 'EXECUTIVE'}
              onChange={(e) => void handlePrefChange({ voice_tone: e.target.value as AgentVoiceTone })}
              className={selectCls}
            >
              <option value="HOSPITABLE">{tr('ضيافة يمنية دافئة (Hospitable)', 'Hospitable Welcome')}</option>
              <option value="EXECUTIVE">{tr('تنفيذي عملي سريع (Executive)', 'Executive Concise')}</option>
              <option value="FORMAL">{tr('رسمي موثق (Formal)', 'Formal Official')}</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              {tr('جنس الصوت المفضل', 'Voice Profile Gender')}
            </label>
            <select
              value={prefs?.voice_gender || 'FEMALE'}
              onChange={(e) => void handlePrefChange({ voice_gender: e.target.value as AgentVoiceGender })}
              className={selectCls}
            >
              <option value="FEMALE">{tr('صوت أنثوي (Female)', 'Female')}</option>
              <option value="MALE">{tr('صوت ذكوري (Male)', 'Male')}</option>
            </select>
          </div>

          <div>
            <label className="mb-1 flex items-center justify-between text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              <span>{tr('سرعة القراءة الصوتية', 'Speaking Rate')}</span>
              <span dir="ltr" className="font-mono text-[#D4AF37]">
                {Number(prefs?.speaking_rate ?? 1).toFixed(2)}x
              </span>
            </label>
            <input
              type="range"
              min={0.6}
              max={1.6}
              step={0.05}
              value={Number(prefs?.speaking_rate ?? 1)}
              onChange={(e) => void handlePrefChange({ speaking_rate: parseFloat(e.target.value) })}
              className="w-full accent-[#D4AF37]"
            />
          </div>
        </div>

        <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[11px] dark:border-slate-700 dark:bg-slate-800/60">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-700 dark:text-slate-200">
              {tr('فحص الأصوات المتاحة على هذا الجهاز', 'Voices available on this device')}
            </span>
            <button
              type="button"
              onClick={() =>
                voice.speakText(
                  isRtl
                    ? 'حيّاك الله، أنا مساعد القاعة الذكي. هذا اختبار لصوت القراءة وسرعتها.'
                    : 'Welcome, I am the Smart Hall Assistant. This is a test of the reading voice and pace.',
                  { voiceGender: wantGender }
                )
              }
              className="inline-flex items-center gap-1 rounded-md border border-[#D4AF37]/50 px-2 py-0.5 font-semibold text-[#B8941F] hover:bg-[#D4AF37]/10"
            >
              <Volume2 className="h-3 w-3" />
              {tr('تجربة الصوت', 'Test voice')}
            </button>
          </div>
          {voiceDiag && (
            <ul className="space-y-0.5 text-slate-600 dark:text-slate-300">
              <li>
                {tr('صوت عربي:', 'Arabic voice:')}{' '}
                <span className={voiceDiag.arabic ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-300'}>
                  {voiceDiag.arabic ? tr('متوفر', 'available') : tr('غير متوفر', 'not available')}
                </span>
              </li>
              <li>
                {tr('صوت عربي رجالي:', 'Male Arabic voice:')}{' '}
                <span className={voiceDiag.male ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-300'}>
                  {voiceDiag.male ? tr('متوفر', 'available') : tr('غير متوفر', 'not available')}
                </span>
              </li>
              {voiceDiag.voiceName && (
                <li dir="ltr" className="truncate font-mono text-[10px] text-slate-500">
                  {voiceDiag.voiceName}
                </li>
              )}
            </ul>
          )}
          {voiceDiag?.notice && <p className="leading-relaxed text-amber-700 dark:text-amber-300">{voiceDiag.notice}</p>}
        </div>
      </section>

      {/* Opt-In Device-Local Biometric / Convenience Controls */}
      <section className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900/70">
        <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
          <ShieldCheck className="h-4 w-4 text-emerald-500" />
          <span>{tr('تفضيلات التعرّف المحلي (اختيارية ومعطلة افتراضياً)', 'Opt-In Local Recognition UX (Off by Default)')}</span>
        </div>
        <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
          {tr(
            'هذه الخيارات تفضيلات راحة محلية على الجهاز فقط ولا تتجاوز أبداً التحقق من الجلسة أو صلاحيات RBAC أو التأكيد اليدوي للعمليات الحساسة.',
            'Device-local convenience UX preferences only. They never bypass JWT session verification, RBAC boundaries, or manual action confirmation.'
          )}
        </p>
        <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-800">
          <span>{tr('تمييز نبرة المتحدث محلياً (Opt-in)', 'Local speaker-tone adaptation (Opt-in)')}</span>
          <input
            type="checkbox"
            checked={Boolean(prefs?.speaker_match_opt_in)}
            onChange={(e) => void handlePrefChange({ speaker_match_opt_in: e.target.checked })}
          />
        </label>
        <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-800">
          <span>{tr('فتح درج المساعد سريعاً عبر قفل الجهاز (Opt-in)', 'Device-local quick-open greeting (Opt-in)')}</span>
          <input
            type="checkbox"
            checked={Boolean(prefs?.face_unlock_opt_in)}
            onChange={(e) => void handlePrefChange({ face_unlock_opt_in: e.target.checked })}
          />
        </label>
      </section>

      {/* Scoped Memory Manager */}
      <section className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900/70">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
            <Brain className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
            <span>{tr('ذاكرة المساعد المعزولة لحسابك', 'Isolated Personal Agent Memory')}</span>
          </div>
          {memories.length > 0 && (
            <button
              type="button"
              disabled={savingPref}
              onClick={() => void handleClearMemory()}
              className="text-[11px] font-bold text-rose-500 hover:underline disabled:opacity-50"
            >
              {tr('مسح الكل', 'Clear All')}
            </button>
          )}
        </div>

        <form onSubmit={(e) => void handleAddMemory(e)} className="grid gap-2 sm:grid-cols-12">
          <input
            value={memKey}
            onChange={(e) => setMemKey(e.target.value)}
            placeholder={tr('المفتاح (مثلاً: عملة_العرض)', 'Key (e.g. default_currency)')}
            className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs sm:col-span-4 dark:border-slate-800 dark:bg-slate-950"
          />
          <input
            value={memValue}
            onChange={(e) => setMemValue(e.target.value)}
            placeholder={tr('القيمة (مثلاً: الريال السعودي)', 'Value (e.g. SAR)')}
            className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs sm:col-span-4 dark:border-slate-800 dark:bg-slate-950"
          />
          <select
            value={memCategory}
            onChange={(e) =>
              setMemCategory(e.target.value as 'preference' | 'relationship' | 'glossary' | 'followup')
            }
            className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-2 text-xs sm:col-span-2 dark:border-slate-800 dark:bg-slate-950"
          >
            <option value="preference">{tr('تفضيل', 'Pref')}</option>
            <option value="glossary">{tr('مصطلح', 'Term')}</option>
            <option value="followup">{tr('متابعة', 'Followup')}</option>
          </select>
          <button
            type="submit"
            disabled={savingPref || !memKey.trim() || !memValue.trim()}
            className="inline-flex min-h-[34px] items-center justify-center gap-1 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-2.5 font-bold text-slate-950 disabled:opacity-50 sm:col-span-2"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{tr('حفظ', 'Save')}</span>
          </button>
        </form>

        {memLoading ? (
          <div className="py-3 text-center text-[11px] text-slate-400">
            {tr('جاري التحميل...', 'Loading memory...')}
          </div>
        ) : memories.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-200 px-3 py-2.5 text-[11px] text-slate-500 dark:border-slate-800">
            {tr('لا توجد عناصر ذاكرة محفوظة في هذا النطاق.', 'No saved memory items in this realm yet.')}
          </div>
        ) : (
          <div className="space-y-1.5">
            {memories.map((m) => (
              <div
                key={m.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-slate-200/80 px-2.5 py-2 dark:border-slate-800"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span dir="ltr" className="font-mono text-[11px] font-bold text-[var(--brand-primary,#D4AF37)]">
                      {m.memory_key}
                    </span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500 dark:bg-slate-800">
                      {m.category}
                    </span>
                  </div>
                  <div className="mt-0.5 break-words text-[11px] text-slate-700 dark:text-slate-200">
                    {m.memory_value}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDeleteMemory(m.id)}
                  aria-label={tr('حذف العنصر', 'Delete memory item')}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-rose-500 hover:bg-rose-500/10"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

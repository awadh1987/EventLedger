/**
 * Arabic-first, gender-aware speech voice selection and prosody calibration shared by the
 * Smart Hall Assistant (مساعد القاعة الذكي) web dock and the Android WebView bridge.
 * Pure functions only (no React / window access) so they are SSR-safe and easy to reason about.
 */

export type VoiceGenderPref = 'MALE' | 'FEMALE' | string | undefined;
export type VoiceTonePref = 'FORMAL' | 'HOSPITABLE' | 'EXECUTIVE' | string | undefined;

export interface VoiceLike {
  name: string;
  lang: string;
  localService?: boolean;
  default?: boolean;
}

export interface VoicePick<V extends VoiceLike = VoiceLike> {
  voice: V | undefined;
  /** Chosen voice language matches the requested language family (ar / en). */
  languageMatched: boolean;
  /** A voice matching the requested gender was found (by known name or explicit gender marker). */
  genderMatched: boolean;
  /** Whether any male voice exists for the requested language. */
  maleAvailable: boolean;
}

/** Regional Arabic preference: Gulf/Levant voices usually sound closest to Yemeni-friendly white Arabic. */
const ARABIC_REGION_RANK = ['ar-ye', 'ar-sa', 'ar-ae', 'ar-om', 'ar-kw', 'ar-qa', 'ar-bh', 'ar-jo', 'ar-001', 'ar-xa', 'ar-eg', 'ar-lb', 'ar-sy', 'ar-iq'];
const ENGLISH_REGION_RANK = ['en-us', 'en-gb', 'en-au', 'en-in'];

/** Known male voice names across Microsoft (Edge/Windows), Apple, Google and Samsung engines. */
const MALE_NAME_HINTS = [
  'hamed', 'naayf', 'naif', 'shakir', 'taim', 'fahed', 'saleh', 'bassel', 'moaz', 'abdullah', 'bakr', 'rami',
  'jamal', 'hedi', 'ismael', 'omar', 'ali', 'maged', 'majed', 'tarik', 'tariq', 'khalid', 'ahmed', 'hassan',
  'guy', 'davis', 'tony', 'jason', 'christopher', 'eric', 'roger', 'steffan', 'andrew', 'brian', 'ryan', 'thomas',
  'alex', 'daniel', 'fred', 'aaron', 'arthur', 'oliver',
];
const FEMALE_NAME_HINTS = [
  'zariyah', 'hoda', 'salma', 'fatima', 'sana', 'laila', 'layla', 'amany', 'mouna', 'noura', 'iman', 'amina',
  'reem', 'aysha', 'amal', 'maryam', 'mariam', 'rana', 'muna', 'aria', 'jenny', 'michelle', 'ava', 'emma',
  'samantha', 'karen', 'moira', 'tessa', 'victoria', 'zira', 'susan', 'hazel', 'sonia', 'libby', 'sara',
];

function normLang(lang: string | undefined): string {
  return (lang || '').toLowerCase().replace(/_/g, '-');
}

function hasWord(name: string, word: string): boolean {
  return new RegExp(`(^|[^a-z])${word}([^a-z]|$)`, 'i').test(name);
}

export function classifyVoiceGender(voice: VoiceLike): 'MALE' | 'FEMALE' | 'UNKNOWN' {
  const n = (voice.name || '').toLowerCase();
  if (/female|#female|\bwoman\b|أنثى|نسائي/.test(n)) return 'FEMALE';
  if (/(^|[^e])male|#male|\bman\b|ذكر|رجالي/.test(n)) return 'MALE';
  if (MALE_NAME_HINTS.some((h) => hasWord(n, h))) return 'MALE';
  if (FEMALE_NAME_HINTS.some((h) => hasWord(n, h))) return 'FEMALE';
  return 'UNKNOWN';
}

export function isNaturalSpeechVoice(voice: VoiceLike | undefined): boolean {
  if (!voice) return false;
  return /natural|neural|online|premium|enhanced|wavenet|studio/i.test(voice.name || '');
}

function isNaturalVoice(voice: VoiceLike): boolean {
  return /natural|neural|online|premium|enhanced|wavenet|studio|google/i.test(voice.name || '');
}

/**
 * Score every voice: language family is mandatory, then gender match, then regional rank,
 * then neural/natural quality. Returns the best voice plus availability diagnostics.
 */
export function pickBestVoice<V extends VoiceLike>(voices: V[], langTag: string, gender?: VoiceGenderPref): VoicePick<V> {
  const list = Array.isArray(voices) ? voices : [];
  const wantEn = normLang(langTag).startsWith('en');
  const family = wantEn ? 'en' : 'ar';
  const rank = wantEn ? ENGLISH_REGION_RANK : ARABIC_REGION_RANK;
  const wantMale = String(gender || '').toUpperCase() === 'MALE';
  const wantFemale = String(gender || '').toUpperCase() === 'FEMALE';
  const exactTag = normLang(langTag);

  const familyVoices = list.filter((v) => {
    if (!v || typeof v !== 'object') return false;
    const l = normLang(v.lang);
    if (l.startsWith(family)) return true;
    return !wantEn && !l && /arabic|العربية/i.test(v.name || '');
  });
  if (familyVoices.length === 0) {
    return { voice: undefined, languageMatched: false, genderMatched: false, maleAvailable: false };
  }

  const maleAvailable = familyVoices.some((v) => classifyVoiceGender(v) === 'MALE');
  let best: V | undefined;
  let bestScore = -Infinity;
  for (const v of familyVoices) {
    const l = normLang(v.lang);
    const g = classifyVoiceGender(v);
    let score = 0;
    if (wantMale) score += g === 'MALE' ? 100 : g === 'UNKNOWN' ? 10 : 0;
    if (wantFemale) score += g === 'FEMALE' ? 100 : g === 'UNKNOWN' ? 10 : 0;
    if (l === exactTag) score += 30;
    const idx = rank.findIndex((p) => l.startsWith(p));
    score += idx >= 0 ? 25 - idx : 0;
    if (isNaturalVoice(v)) score += 18;
    if (v.localService) score += 3;
    if (v.default) score += 1;
    if (score > bestScore) {
      bestScore = score;
      best = v;
    }
  }
  const chosenGender = best ? classifyVoiceGender(best) : 'UNKNOWN';
  return {
    voice: best,
    languageMatched: Boolean(best),
    genderMatched: (wantMale && chosenGender === 'MALE') || (wantFemale && chosenGender === 'FEMALE') || (!wantMale && !wantFemale),
    maleAvailable,
  };
}

export interface SpeechProsody {
  rate: number;
  pitch: number;
}

/**
 * Calibrated Arabic cadence: Arabic engines tend to sound rushed at 1.0, so the user's chosen rate is
 * scaled slightly down; tone adds a gentle adjustment. Pitch shaping is a secondary polish used only
 * when the requested gender voice is not installed (e.g. a deeper pitch to approximate a male voice).
 */
export function computeSpeechProsody(opts: {
  langTag: string;
  userRate?: number;
  tone?: VoiceTonePref;
  gender?: VoiceGenderPref;
  genderMatched: boolean;
}): SpeechProsody {
  const isArabic = normLang(opts.langTag).startsWith('ar');
  const base = Number.isFinite(Number(opts.userRate)) && Number(opts.userRate) > 0 ? Number(opts.userRate) : 1;
  const tone = String(opts.tone || '').toUpperCase();
  const toneFactor = tone === 'FORMAL' ? 0.96 : tone === 'HOSPITABLE' ? 0.97 : 1.0;
  const langFactor = isArabic ? 0.92 : 1.0;
  const rate = Math.min(1.6, Math.max(0.6, Math.round(base * toneFactor * langFactor * 100) / 100));

  const wantMale = String(opts.gender || '').toUpperCase() === 'MALE';
  let pitch = 1.0;
  if (!opts.genderMatched) {
    pitch = wantMale ? 0.74 : 1.08;
  } else if (wantMale) {
    pitch = 0.97;
  }
  return { rate, pitch: Math.round(pitch * 100) / 100 };
}

export function voiceAvailabilityNotice(
  pick: Pick<VoicePick, 'languageMatched' | 'genderMatched' | 'maleAvailable'>,
  opts: { langTag: string; gender?: VoiceGenderPref; locale: 'ar' | 'en'; platform: 'browser' | 'android' }
): string | null {
  const isArabic = normLang(opts.langTag).startsWith('ar');
  const wantMale = String(opts.gender || '').toUpperCase() === 'MALE';
  const ar = opts.locale === 'ar';
  if (isArabic && !pick.languageMatched) {
    return opts.platform === 'android'
      ? ar
        ? 'لا يوجد صوت عربي مثبت على الجهاز. ثبّت بيانات اللغة العربية من إعدادات Google Speech Services لسماع الردود بوضوح.'
        : 'No Arabic voice is installed on this device. Install Arabic voice data in Google Speech Services settings.'
      : ar
        ? 'المتصفح لا يعرض صوتاً عربياً. فعّل حزمة الكلام العربية في نظام التشغيل أو استخدم Edge أو Chrome أو تطبيق الأندرويد.'
        : 'This browser exposes no Arabic voice. Enable Arabic speech in your OS, or use Edge, Chrome, or the Android app.';
  }
  if (isArabic && wantMale && !pick.genderMatched) {
    return opts.platform === 'android'
      ? ar
        ? 'لا يتوفر صوت عربي رجالي على هذا الجهاز، لذلك نستخدم الصوت العربي المتاح بنبرة أعمق. يمكنك تنزيل أصوات إضافية من إعدادات Google Speech Services.'
        : 'No male Arabic voice on this device; using the available Arabic voice with a deeper pitch. Extra voices can be downloaded in Google Speech Services.'
      : ar
        ? 'لا يتوفر صوت عربي رجالي في هذا المتصفح، لذلك نستخدم الصوت العربي المتاح بنبرة أعمق. متصفح Edge يوفر أصواتاً عربية رجالية مثل حامد وشاكر.'
        : 'No male Arabic voice in this browser; using the available Arabic voice with a deeper pitch. Microsoft Edge offers male Arabic voices such as Hamed and Shakir.';
  }
  return null;
}

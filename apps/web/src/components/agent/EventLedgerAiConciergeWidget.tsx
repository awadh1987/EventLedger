"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Cpu,
  Edit3,
  FileText,
  GraduationCap,
  Loader2,
  MessageSquare,
  Mic,
  MicOff,
  Paperclip,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useAgentDock } from "@/components/agent/AgentDockProvider";

type ArabicAccentId = "msa" | "ye-sanaani" | "ye-adeni" | "ye-hadhrami" | "ye-taizzi";
type SpeechLang = "ar" | "en";

interface AccentProfile {
  id: ArabicAccentId;
  shortAr: string;
  shortEn: string;
  isYemeni: boolean;
  locale: string;
  rate: number;
  pitch: number;
  slangHint?: string;
}

interface FollowUpChip {
  labelEn: string;
  labelAr: string;
  promptEn: string;
  promptAr: string;
  accentSwitch?: ArabicAccentId;
  subagent?: string;
}

interface ActionChip {
  id: string;
  kind: "open_screen" | "prefill_draft" | "next_step";
  labelAr: string;
  labelEn: string;
  targetRoute?: string;
  promptAr?: string;
  promptEn?: string;
}

interface ExecutionTrace {
  intent: string;
  subagent: string;
  subagentLabelAr: string;
  subagentLabelEn: string;
  targetRouteOrModal: string;
  safetyTier: string;
  identityScope: string;
  workspaceScope: string;
}

interface ContextEnvelope {
  actorType: string;
  displayRoleAr: string;
  displayRoleEn: string;
  workspaceLabel: string;
  activeScreen: string;
  badgeAr: string;
  badgeEn: string;
}

interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
}

interface ConfirmationGateData {
  required: boolean;
  intent: string;
  titleAr: string;
  titleEn: string;
  summaryAr: string;
  summaryEn: string;
  targetRoute?: string;
  safetyTier?: string;
  fields?: Array<{ labelAr: string; labelEn: string; value: string }>;
  originalCommand?: string;
  status?: "pending" | "confirmed" | "cancelled";
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  attachments?: Array<{ name: string; mimeType: string; dataUrl: string }>;
  subagent?: string;
  subagentLabelAr?: string;
  subagentLabelEn?: string;
  followUpChips?: FollowUpChip[];
  actionChips?: ActionChip[];
  executionTrace?: ExecutionTrace;
  confirmationGate?: ConfirmationGateData;
  voiceAudioDataUrl?: string;
  voiceAudioAccent?: ArabicAccentId;
}

const CLIENT_WRITE_GATE_RE =
  /(?:احجز|أنشئ\s+حجز|إنشاء\s+حجز|حجز\s+جديد|أصدر\s+فاتور|إنشاء\s+فاتور|سجّل\s+دفع|سند\s+قبض|سند\s+صرف|رحّل|ترحيل|إلغاء\s+حجز|احذف|draft\s+booking|create\s+booking|draft\s+invoice|create\s+invoice|record\s+payment|post\s+journal|cancel\s+booking|delete\s+booking)/i;

let clientIdSeq = 0;
const nextClientId = (prefix: string) => `${prefix}_${++clientIdSeq}`;
const ACCENT_STORAGE_KEY = "eventledger_ai_concierge_accent";
const ALLOWED_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

const ACCENT_ORDER: ArabicAccentId[] = ["msa", "ye-sanaani", "ye-adeni", "ye-hadhrami", "ye-taizzi"];

const ACCENT_PROFILES: Record<ArabicAccentId, AccentProfile> = {
  msa: { id: "msa", shortAr: "فصحى (معتدل)", shortEn: "MSA", isYemeni: false, locale: "ar-SA", rate: 1.0, pitch: 1.0 },
  "ye-sanaani": { id: "ye-sanaani", shortAr: "يمني · صنعاني", shortEn: "Yemeni · Sana'ani", isYemeni: true, locale: "ar-YE", rate: 0.95, pitch: 0.97, slangHint: "Use light, warm Sana'ani Yemeni Arabic phrasing." },
  "ye-adeni": { id: "ye-adeni", shortAr: "يمني · عدني", shortEn: "Yemeni · Adeni", isYemeni: true, locale: "ar-YE", rate: 1.02, pitch: 1.04, slangHint: "Use light, friendly Adeni Yemeni Arabic phrasing." },
  "ye-hadhrami": { id: "ye-hadhrami", shortAr: "يمني · حضرمي", shortEn: "Yemeni · Hadhrami", isYemeni: true, locale: "ar-YE", rate: 0.96, pitch: 0.98, slangHint: "Use light, courteous Hadhrami Yemeni Arabic phrasing." },
  "ye-taizzi": { id: "ye-taizzi", shortAr: "يمني · تعزي", shortEn: "Yemeni · Ta'izzi", isYemeni: true, locale: "ar-YE", rate: 0.99, pitch: 1.02, slangHint: "Use light, approachable Ta'izzi Yemeni Arabic phrasing." },
};

const STARTER_CHIPS: FollowUpChip[] = [
  {
    labelEn: "Teacher AI walkthrough",
    labelAr: "جولة المعلم الذكي خطوة بخطوة",
    promptEn: "Walk me step by step through EventLedger hall bookings, gate clearance, and accounting.",
    promptAr: "علّمني خطوة بخطوة كيف تعمل منصة إيفنت ليدجر لحجز القاعات وبوابة الضيوف والمحاسبة.",
    subagent: "teacher_ai",
  },
  {
    labelEn: "Date conflict & deposit check",
    labelAr: "تعارض التواريخ والعربون",
    promptEn: "How does EventLedger prevent date conflicts and manage booking deposits?",
    promptAr: "كيف تمنع المنصة تعارض التواريخ وتدير العربون وباقات القاعات؟",
    subagent: "hall_booking_packages",
  },
  {
    labelEn: "Ask in Yemeni Arabic",
    labelAr: "تحدث باللهجة الصنعانية",
    promptEn: "كلّمني باللهجة الصنعانية واشرح لي كيف أرتب حجز قاعة أفراح أو مؤتمر عبر إيفنت ليدجر.",
    promptAr: "كلّمني باللهجة الصنعانية واشرح لي كيف أرتب حجز قاعة أفراح أو مؤتمر عبر إيفنت ليدجر.",
    accentSwitch: "ye-sanaani",
  },
];

const isSpeechSupported = () =>
  typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";

const readStoredAccent = (): ArabicAccentId => {
  if (typeof window === "undefined") return "ye-sanaani";
  try {
    const raw = window.localStorage.getItem(ACCENT_STORAGE_KEY);
    if (raw && raw in ACCENT_PROFILES) return raw as ArabicAccentId;
  } catch { /* ignore */ }
  return "ye-sanaani";
};

const sanitizeForSpeech = (raw: string) =>
  raw.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*_`#]+/g, " ").replace(/[ \t\r]+/g, " ").replace(/\n{2,}/g, "\n").trim();

const detectLang = (text: string, fallback: SpeechLang): SpeechLang => {
  const ar = (text.match(/[\u0600-\u06FF]/g) || []).length;
  const en = (text.match(/[A-Za-z]/g) || []).length;
  if (ar > 0 && (ar >= en * 0.5 || ar >= 4)) return "ar";
  if (en > 0) return "en";
  return fallback;
};

const splitSpeechSegments = (raw: string, fallback: SpeechLang) => {
  const cleaned = sanitizeForSpeech(raw);
  if (!cleaned) return [] as Array<{ text: string; lang: SpeechLang }>;
  const pieces = cleaned.split(/(?<=[.!?؟])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  const out: Array<{ text: string; lang: SpeechLang }> = [];
  for (const piece of pieces) {
    let rem = piece;
    while (rem.length > 220) {
      const slice = rem.slice(0, 220);
      const cut = Math.max(slice.lastIndexOf("،"), slice.lastIndexOf(","), slice.lastIndexOf(" "));
      const idx = cut > 80 ? cut + 1 : 220;
      const chunk = rem.slice(0, idx).trim();
      if (chunk) out.push({ text: chunk, lang: detectLang(chunk, fallback) });
      rem = rem.slice(idx).trim();
    }
    if (rem) out.push({ text: rem, lang: detectLang(rem, fallback) });
  }
  return out;
};

const loadVoices = (timeoutMs = 600): Promise<SpeechSynthesisVoice[]> => {
  if (!isSpeechSupported()) return Promise.resolve([]);
  const synth = window.speechSynthesis;
  const existing = synth.getVoices();
  if (existing.length > 0) return Promise.resolve(existing);
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      synth.removeEventListener?.("voiceschanged", finish);
      resolve(synth.getVoices());
    };
    const timer = window.setTimeout(finish, timeoutMs);
    synth.addEventListener?.("voiceschanged", finish);
  });
};

const pickVoice = (voices: SpeechSynthesisVoice[], lang: SpeechLang): SpeechSynthesisVoice | null => {
  const norm = (s: string) => s.replace("_", "-").toLowerCase();
  const matching = voices.filter((v) => norm(v.lang).startsWith(lang));
  if (!matching.length) return null;
  const prefs = lang === "ar" ? ["ar-ye", "ar-sa", "ar-om", "ar-ae", "ar-kw", "ar-qa", "ar-bh"] : ["en-us", "en-gb"];
  for (const p of prefs) {
    const found = matching.find((v) => norm(v.lang) === p);
    if (found) return found;
  }
  return matching.find((v) => v.default) || matching[0];
};

const renderInline = (text: string): React.ReactNode[] =>
  text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={i} className="font-semibold">{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return <code key={i} className="px-1 py-0.5 rounded bg-black/10 dark:bg-white/10 font-mono text-[0.88em]">{part.slice(1, -1)}</code>;
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });

const renderFormatted = (text: string): React.ReactNode => {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: React.ReactNode[] = [];
  let paras: string[] = [];
  let bullets: string[] = [];
  const flushP = (k: string) => {
    if (!paras.length) return;
    const c = paras.join("\n").trim();
    paras = [];
    if (c) blocks.push(<p key={k} dir="auto" style={{ unicodeBidi: "plaintext" }} className="whitespace-pre-wrap break-words leading-relaxed">{renderInline(c)}</p>);
  };
  const flushB = (k: string) => {
    if (!bullets.length) return;
    const items = [...bullets];
    bullets = [];
    blocks.push(
      <ul key={k} className="list-disc ps-4 space-y-1 marker:text-amber-600 dark:marker:text-amber-400">
        {items.map((it, idx) => (
          <li key={idx} dir="auto" style={{ unicodeBidi: "plaintext" }} className="break-words leading-relaxed">{renderInline(it)}</li>
        ))}
      </ul>
    );
  };
  lines.forEach((line, idx) => {
    const t = line.trim();
    if (!t) { flushP(`p_${idx}`); flushB(`b_${idx}`); return; }
    const m = t.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
    if (m) { flushP(`p_${idx}`); bullets.push(m[1]); }
    else { flushB(`b_${idx}`); paras.push(line); }
  });
  flushP("p_end");
  flushB("b_end");
  return <div className="space-y-1.5">{blocks}</div>;
};

export function EventLedgerAiConciergeWidget({ locale }: { locale: "ar" | "en" }) {
  // Deduplication guarantee: when authenticated, AgentFloatingTrigger + AgentWorkspaceDrawer
  // is the single primary unified AI assistant, so this visitor overlay yields completely!
  const { isAuthenticated } = useAgentDock();
  const pathname = usePathname() || `/${locale}`;
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [teacherMode, setTeacherMode] = useState(false);
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({});
  const [contextEnvelope, setContextEnvelope] = useState<ContextEnvelope | null>(null);
  const [uiLang, setUiLang] = useState<"ar" | "en">(locale || "ar");
  const isAr = uiLang === "ar";
  const [selectedAccent, setSelectedAccent] = useState<ArabicAccentId>(() => readStoredAccent());
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome_el",
      role: "assistant",
      text: "أهلاً بك في **المساعد الذكي والمعلم التفاعلي لمنصة إيفنت ليدجر (EventLedger)** لإدارة قاعات الأفراح والمؤتمرات وبوابة الضيوف. كيف أساعدك اليوم؟",
      subagent: "teacher_ai",
      subagentLabelAr: "المعلم الذكي",
      subagentLabelEn: "Teacher AI",
      followUpChips: STARTER_CHIPS,
    },
  ]);
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [loadingTtsId, setLoadingTtsId] = useState<string | null>(null);
  const [voiceUnavailable, setVoiceUnavailable] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [isListening, setIsListening] = useState(false);
  const [handsFreeSend, setHandsFreeSend] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState("");

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<{ stop: () => void; abort?: () => void } | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const backendTtsUnavailableRef = useRef(false);
  const sessionRef = useRef(0);

  useEffect(() => { setUiLang(locale || "ar"); }, [locale]);

  const refreshContextEnvelope = useCallback(async () => {
    if (isAuthenticated) return;
    try {
      const params = new URLSearchParams({ route: pathname, lang: uiLang, accent: selectedAccent });
      const res = await fetch(`/api/ai/context?${params.toString()}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        contextEnvelope?: ContextEnvelope;
        followUpChips?: FollowUpChip[];
        actionChips?: ActionChip[];
      };
      if (data.contextEnvelope) {
        setContextEnvelope(data.contextEnvelope);
        if (Array.isArray(data.followUpChips) && data.followUpChips.length > 0) {
          setMessages((prev) => {
            if (!prev.length) return prev;
            const last = prev[prev.length - 1];
            if (last.role !== "assistant") return prev;
            return [
              ...prev.slice(0, -1),
              {
                ...last,
                followUpChips: data.followUpChips!.slice(0, 3),
                actionChips: data.actionChips?.slice(0, 3) ?? last.actionChips,
              },
            ];
          });
        }
      }
    } catch { /* ignore */ }
  }, [pathname, uiLang, selectedAccent, isAuthenticated]);

  useEffect(() => { void refreshContextEnvelope(); }, [refreshContextEnvelope]);
  useEffect(() => { try { window.localStorage.setItem(ACCENT_STORAGE_KEY, selectedAccent); } catch { /* ignore */ } }, [selectedAccent]);
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages, isSending, open]);
  useEffect(() => {
    return () => {
      sessionRef.current += 1;
      activeAudioRef.current?.pause();
      if (isSpeechSupported()) window.speechSynthesis.cancel();
    };
  }, []);

  // Yield completely when authenticated (zero duplicate widgets!) or on public invitation pages
  if (
    isAuthenticated ||
    /^\/(?:(?:ar|en)(?:\/t\/[a-z0-9-]+)?)?\/invitation(?:\/|$)/i.test(pathname)
  ) {
    return null;
  }

  const stopSpeech = () => {
    sessionRef.current += 1;
    if (activeAudioRef.current) { activeAudioRef.current.pause(); activeAudioRef.current = null; }
    if (isSpeechSupported()) window.speechSynthesis.cancel();
    setSpeakingId(null);
  };

  const speakBrowser = async (msgId: string, text: string): Promise<boolean> => {
    if (!isSpeechSupported()) { setVoiceUnavailable(true); return false; }
    const segs = splitSpeechSegments(text, isAr ? "ar" : "en");
    if (!segs.length) return false;
    const sid = ++sessionRef.current;
    const synth = window.speechSynthesis;
    let voices = synth.getVoices();
    if (!voices.length) voices = await loadVoices(600);
    if (sessionRef.current !== sid) return false;
    synth.cancel();
    setSpeakingId(msgId);
    const profile = ACCENT_PROFILES[selectedAccent];
    const run = (idx: number) => {
      if (sessionRef.current !== sid) return;
      if (idx >= segs.length) { setSpeakingId(null); return; }
      const seg = segs[idx];
      const u = new SpeechSynthesisUtterance(seg.text);
      const voice = pickVoice(voices, seg.lang);
      if (seg.lang === "ar") { u.lang = voice?.lang || profile.locale; u.rate = profile.rate; u.pitch = profile.pitch; }
      else { u.lang = voice?.lang || "en-US"; u.rate = 1.0; u.pitch = 1.0; }
      if (voice) u.voice = voice;
      u.onend = () => { if (sessionRef.current === sid) { if (idx + 1 < segs.length) run(idx + 1); else setSpeakingId(null); } };
      u.onerror = () => { if (sessionRef.current === sid) setSpeakingId(null); };
      synth.speak(u);
    };
    run(0);
    return true;
  };

  const handleSpeak = async (msg: ChatMessage) => {
    if (speakingId === msg.id) { stopSpeech(); return; }
    stopSpeech();
    setNotice(null);
    const playUrl = (url: string) => {
      const trimmed = (url || "").trim();
      if (!(/^data:audio\//i.test(trimmed) || /^https:\/\//i.test(trimmed))) return;
      const a = new Audio(trimmed);
      activeAudioRef.current = a;
      setSpeakingId(msg.id);
      a.onended = () => setSpeakingId(null);
      a.onerror = () => setSpeakingId(null);
      void a.play().catch(() => setSpeakingId(null));
    };
    if (msg.voiceAudioDataUrl && msg.voiceAudioAccent === selectedAccent) { playUrl(msg.voiceAudioDataUrl); return; }
    if (!backendTtsUnavailableRef.current) {
      const profile = ACCENT_PROFILES[selectedAccent];
      setLoadingTtsId(msg.id);
      try {
        const res = await fetch("/api/ai/concierge-tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: sanitizeForSpeech(msg.text).slice(0, 950),
            voice: "Kore",
            accent: selectedAccent,
            ...(profile.isYemeni ? { locale: "ar-YE" } : {}),
          }),
        });
        if (res.status === 401) {
          backendTtsUnavailableRef.current = true;
          setNotice(isAr ? "يرجى تسجيل الدخول لاستخدام الصوت الذكي." : "Please sign in to use AI voice playback.");
          return;
        }
        if (res.status === 404 || res.status === 501 || res.status === 503) backendTtsUnavailableRef.current = true;
        if (res.status === 401) {
        setNotice(isAr ? "يرجى تسجيل الدخول أولاً لاستخدام المساعد الذكي." : "Please sign in first to use the AI Assistant.");
        setMessages((prev) => [
          ...prev,
          {
            id: nextClientId("err"),
            role: "assistant",
            text: isAr
              ? "لأسباب أمنية، يتطلب المساعد الذكي تسجيل الدخول أولاً. يرجى تسجيل الدخول إلى بوابة الموظفين أو العملاء ثم إعادة المحاولة."
              : "For security, the AI Assistant requires signing in first. Please sign in to the Staff or Client portal and try again.",
          },
        ]);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { audioDataUrl?: string };
        if (res.ok && data.audioDataUrl) {
          setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, voiceAudioDataUrl: data.audioDataUrl, voiceAudioAccent: selectedAccent } : m)));
          playUrl(data.audioDataUrl);
          return;
        }
      } catch { /* fallback */ } finally { setLoadingTtsId(null); }
    }
    const ok = await speakBrowser(msg.id, msg.text);
    if (!ok) setVoiceUnavailable(true);
  };

  const handleAttach = (files: FileList | null) => {
    if (!files?.length) return;
    setNotice(null);
    Array.from(files).slice(0, Math.max(0, 2 - attachments.length)).forEach((file) => {
      if (!ALLOWED_MIMES.has(file.type)) { setNotice(isAr ? "يُسمح فقط بالصور أو PDF." : "Only images or PDF supported."); return; }
      if (file.size > MAX_ATTACHMENT_BYTES) { setNotice(isAr ? `الملف "${file.name}" يتجاوز 5 ميجابايت.` : `File "${file.name}" exceeds 5MB.`); return; }
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = typeof reader.result === "string" ? reader.result : "";
        if (!dataUrl) return;
        setAttachments((prev) => [...prev, { id: nextClientId("att"), name: file.name, mimeType: file.type, dataUrl }].slice(0, 2));
      };
      reader.readAsDataURL(file);
    });
  };

  const handleActionChip = (chip: ActionChip) => {
    if (chip.kind === "open_screen" && chip.targetRoute) {
      const safeRoute = chip.targetRoute.startsWith("/") && !chip.targetRoute.startsWith("//") ? chip.targetRoute : null;
      if (!safeRoute) return;
      router.push(safeRoute);
      setNotice(isAr ? `تم فتح: ${chip.labelAr}` : `Opened: ${chip.labelEn}`);
      return;
    }
    const prompt = isAr ? chip.promptAr || chip.labelAr : chip.promptEn || chip.labelEn;
    void handleSend(prompt, undefined, chip.kind === "next_step" ? "teacher_ai" : undefined);
  };

  const stopListening = useCallback(() => {
    try {
      recognitionRef.current?.stop();
    } catch {
      // ignore
    }
    recognitionRef.current = null;
    setIsListening(false);
    setLiveTranscript("");
  }, []);

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, []);

  const toggleVoiceInput = () => {
    if (isListening) {
      stopListening();
      return;
    }
    if (typeof window === "undefined") return;
    const SpeechRecCtor =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;
    if (!SpeechRecCtor) {
      setNotice(isAr ? "الإدخال الصوتي غير مدعوم في هذا المتصفح — يمكنك الكتابة مباشرة." : "Voice recognition is unavailable in this browser — type your message below.");
      return;
    }
    try {
      stopSpeech();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rec = new SpeechRecCtor() as any;
      rec.lang = isAr ? "ar-YE" : "en-US";
      rec.interimResults = true;
      rec.continuous = false;
      let finalText = "";
      rec.onstart = () => {
        setIsListening(true);
        setNotice(null);
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      rec.onresult = (ev: any) => {
        let interim = "";
        for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
          const piece = String(ev.results[i][0]?.transcript || "");
          if (ev.results[i].isFinal) finalText += piece + " ";
          else interim += piece;
        }
        const combined = (finalText + interim).trim();
        setLiveTranscript(combined);
        if (combined) setInput(combined);
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      rec.onerror = (ev: any) => {
        const errCode = String(ev?.error || "");
        setIsListening(false);
        setLiveTranscript("");
        if (errCode === "not-allowed" || errCode === "service-not-allowed") {
          setNotice(isAr ? "تم رفض إذن الميكروفون. فعّل إذن الميكروفون أو اكتب سؤالك." : "Microphone permission denied. Allow mic access or type below.");
        } else if (errCode !== "aborted" && errCode !== "no-speech") {
          setNotice(isAr ? "تعذر التقاط الصوت. جرّب مرة أخرى أو اكتب سؤالك." : "Unable to capture speech. Try again or type below.");
        }
      };
      rec.onend = () => {
        setIsListening(false);
        const spoken = finalText.trim();
        setLiveTranscript("");
        recognitionRef.current = null;
        if (spoken && handsFreeSend && !CLIENT_WRITE_GATE_RE.test(spoken)) {
          void handleSend(spoken);
        } else if (spoken && CLIENT_WRITE_GATE_RE.test(spoken)) {
          setNotice(
            isAr
              ? "بوابة الأوامر الصوتية: راجع الأمر الصوتي واضغط إرسال للمعاينة قبل أي تنفيذ."
              : "Voice Gate: Review your spoken write command and press Send to open the confirmation card."
          );
        }
      };
      recognitionRef.current = rec;
      rec.start();
    } catch {
      setIsListening(false);
      setNotice(isAr ? "تعذر تشغيل الميكروفون حالياً." : "Could not start microphone.");
    }
  };

  const handleConfirmGate = (msgId: string, gate: ConfirmationGateData) => {
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId && m.confirmationGate ? { ...m, confirmationGate: { ...m.confirmationGate, status: "confirmed" } } : m))
    );
    if (gate.targetRoute) {
      const rawRoute = gate.targetRoute.trim();
      if (!rawRoute.startsWith("/") || rawRoute.startsWith("//")) return;
      const cleanRoute = rawRoute.startsWith(`/${locale}/`) || rawRoute === `/${locale}` ? rawRoute : `/${locale}${rawRoute}`;
      router.push(cleanRoute);
    }
    setNotice(
      isAr
        ? "✅ تم تأكيد المعاينة وفتح الشاشة المختصة لإتمام الاعتماد بأمان."
        : "✅ Confirmed — opening the target workflow to finalize safely."
    );
  };

  const handleCancelGate = (msgId: string) => {
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId && m.confirmationGate ? { ...m, confirmationGate: { ...m.confirmationGate, status: "cancelled" } } : m))
    );
    setNotice(isAr ? "تم إلغاء الأمر دون تنفيذ أي تعديل." : "Command cancelled — no changes were committed.");
  };

  const handleEditGate = (msgId: string, originalText: string) => {
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId && m.confirmationGate ? { ...m, confirmationGate: { ...m.confirmationGate, status: "cancelled" } } : m))
    );
    setInput(originalText);
  };

  const handleSend = async (overrideText?: string, accentOverride?: ArabicAccentId, subagentOverride?: string) => {
    const query = (overrideText ?? input).trim();
    const pendingAtts = [...attachments];
    if (!query && pendingAtts.length === 0) return;
    if (isSending) return;
    const effectiveAccent = accentOverride ?? selectedAccent;
    if (accentOverride && accentOverride !== selectedAccent) setSelectedAccent(accentOverride);
    setNotice(null);
    setInput("");
    setAttachments([]);
    const userMsg: ChatMessage = {
      id: nextClientId("u"),
      role: "user",
      text: query || (isAr ? "تحليل المرفق المرسل." : "Analyze attached file."),
      attachments: pendingAtts.map((a) => ({ name: a.name, mimeType: a.mimeType, dataUrl: a.dataUrl })),
    };
    const historyPayload = messages.slice(-12).map((m) => ({ role: m.role, text: m.text }));
    setMessages((prev) => [...prev, userMsg]);
    setIsSending(true);
    try {
      const profile = ACCENT_PROFILES[effectiveAccent];
      const res = await fetch("/api/ai/concierge-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: query,
          uiLang,
          voiceAccent: effectiveAccent,
          activeRoute: pathname,
          teacherMode: teacherMode || subagentOverride === "teacher_ai",
          subagent: subagentOverride,
          ...(profile.isYemeni ? { accentLocale: profile.locale, slangHint: profile.slangHint } : {}),
          history: historyPayload,
          attachments: pendingAtts.map((a) => ({ name: a.name, mimeType: a.mimeType, dataUrl: a.dataUrl })),
        }),
      });
      if (res.status === 401) {
        setNotice(isAr ? "يرجى تسجيل الدخول أولاً لاستخدام المساعد الذكي." : "Please sign in first to use the AI Assistant.");
        setMessages((prev) => [
          ...prev,
          {
            id: nextClientId("err"),
            role: "assistant",
            text: isAr
              ? "لأسباب أمنية، يتطلب المساعد الذكي تسجيل الدخول أولاً. يرجى تسجيل الدخول إلى بوابة الموظفين أو العملاء ثم إعادة المحاولة."
              : "For security, the AI Assistant requires signing in first. Please sign in to the Staff or Client portal and try again.",
          },
        ]);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        reply?: string;
        subagent?: string;
        subagentLabelAr?: string;
        subagentLabelEn?: string;
        followUpChips?: FollowUpChip[];
        actionChips?: ActionChip[];
        executionTrace?: ExecutionTrace;
        confirmationGate?: ConfirmationGateData;
        contextEnvelope?: ContextEnvelope;
      };
      if (data.contextEnvelope) setContextEnvelope(data.contextEnvelope);
      const gateObj: ConfirmationGateData | undefined = data.confirmationGate?.required
        ? { ...data.confirmationGate, originalCommand: query, status: "pending" }
        : CLIENT_WRITE_GATE_RE.test(query)
          ? {
            required: true,
            intent: "voice_or_chat_write_guard",
            titleAr: "بوابة تأكيد الأوامر الصوتية والقيود",
            titleEn: "Voice & Action Confirmation Gate",
            summaryAr: `تم رصد أمر كتابة/مالي: «${query.slice(0, 140)}». لا يتم تنفيذ أي حجز أو قيد تلقائياً من الصوت أو المحادثة.`,
            summaryEn: `Write/financial command detected: "${query.slice(0, 140)}". Nothing is auto-committed from voice or chat.`,
            targetRoute: "/erp/dashboard",
            safetyTier: "confirmation_required",
            originalCommand: query,
            status: "pending",
          }
          : undefined;
      setMessages((prev) => [
        ...prev,
        {
          id: nextClientId("a"),
          role: "assistant",
          text: data.reply || (isAr ? "عذراً، لم أتمكن من صياغة الرد الآن." : "Sorry, I couldn't generate a reply right now."),
          subagent: data.subagent,
          subagentLabelAr: data.subagentLabelAr,
          subagentLabelEn: data.subagentLabelEn,
          followUpChips: Array.isArray(data.followUpChips) && data.followUpChips.length > 0 ? data.followUpChips.slice(0, 3) : STARTER_CHIPS,
          actionChips: Array.isArray(data.actionChips) ? data.actionChips.slice(0, 3) : undefined,
          executionTrace: data.executionTrace,
          confirmationGate: gateObj,
        },
      ]);
    } catch {
      setNotice(isAr ? "تعذر الاتصال بالمساعد حالياً." : "Unable to reach the assistant right now.");
    } finally {
      setIsSending(false);
    }
  };

  const liveBadgeText = contextEnvelope
    ? isAr ? contextEnvelope.badgeAr : contextEnvelope.badgeEn
    : isAr ? "زائر · EventLedger · الرئيسية" : "Visitor · EventLedger · Home";

  return (
    <div data-testid="eventledger-unified-ai-widget" className="print:hidden fixed bottom-5 start-5 z-[60]" dir={isAr ? "rtl" : "ltr"}>
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={isAr ? "فتح المساعد الذكي والمعلم لإيفنت ليدجر" : "Open EventLedger Unified AI & Teacher"}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-xl border border-amber-400/40 transition-all"
        >
          <Sparkles className="w-4 h-4" />
          <span>{isAr ? "المساعد الذكي · المعلم" : "AI Assistant · Teacher"}</span>
        </button>
      ) : (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={isAr ? "المساعد الذكي · إيفنت ليدجر" : "EventLedger Unified AI"}
          tabIndex={-1}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              stopSpeech();
              setOpen(false);
            }
          }}
          className="w-[min(92vw,410px)] h-[min(80vh,610px)] rounded-2xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden text-slate-900 dark:text-slate-100"
        >
          <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 space-y-2 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <MessageSquare className="w-4 h-4 text-amber-600 shrink-0" />
                <h2 className="text-xs font-bold truncate">{isAr ? "المساعد الذكي · إيفنت ليدجر" : "EventLedger Unified AI"}</h2>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <select
                  value={selectedAccent}
                  onChange={(e) => setSelectedAccent(e.target.value as ArabicAccentId)}
                  aria-label={isAr ? "اللهجة الصوتية" : "Voice accent"}
                  className="max-w-[106px] truncate px-1.5 py-1 text-[10px] font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md"
                >
                  {ACCENT_ORDER.map((id) => (
                    <option key={id} value={id}>{isAr ? ACCENT_PROFILES[id].shortAr : ACCENT_PROFILES[id].shortEn}</option>
                  ))}
                </select>
                <button type="button" onClick={() => setUiLang((l) => (l === "ar" ? "en" : "ar"))} className="px-2 py-1 text-[10px] font-semibold rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
                  {isAr ? "EN" : "عربي"}
                </button>
                <button type="button" onClick={() => { stopSpeech(); setOpen(false); }} aria-label={isAr ? "إغلاق" : "Close"} className="p-1 rounded-md text-slate-500">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-[10px] font-semibold text-amber-800 dark:text-amber-200 truncate">
                <ShieldCheck className="w-3 h-3 shrink-0" />
                <span className="truncate">{liveBadgeText}</span>
              </span>
              <button
                type="button"
                onClick={() => {
                  const next = !teacherMode;
                  setTeacherMode(next);
                  if (next) void handleSend(isAr ? "علّمني خطوة بخطوة حجز القاعات وتعارض التواريخ وبوابة الضيوف في إيفنت ليدجر." : "Teach me step by step how hall bookings, date conflicts, and gate clearance work on EventLedger.", undefined, "teacher_ai");
                }}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 ${teacherMode ? "bg-amber-500 text-slate-950 border-amber-500" : "bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 border-amber-300"}`}
              >
                <GraduationCap className="w-3 h-3" />
                <span>{isAr ? "المعلم الذكي" : "Teacher AI"}</span>
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            {messages.map((msg) => {
              const isUser = msg.role === "user";
              const isLatest = msg.id === messages[messages.length - 1]?.id;
              return (
                <div key={msg.id} className={`flex flex-col ${isUser ? "items-end" : "items-start"}`}>
                  <div className={`max-w-[92%] rounded-xl px-3.5 py-2.5 ${isUser ? "bg-amber-600 text-white" : "bg-slate-100 dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 border border-slate-200/80 dark:border-slate-700/80"}`}>
                    {!isUser && (
                      <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-slate-200/70 dark:border-slate-700/70 text-[10px] text-slate-500">
                        <span className="font-semibold text-amber-700 dark:text-amber-400 inline-flex items-center gap-1">
                          {msg.subagent === "teacher_ai" && <GraduationCap className="w-3 h-3" />}
                          <span>{isAr ? msg.subagentLabelAr || "المساعد الذكي" : msg.subagentLabelEn || "EventLedger AI"}</span>
                        </span>
                        <button type="button" onClick={() => void handleSpeak(msg)} disabled={loadingTtsId === msg.id || voiceUnavailable} className="inline-flex items-center gap-1 hover:text-amber-700 disabled:opacity-50">
                          {loadingTtsId === msg.id ? <Loader2 className="w-3 h-3 animate-spin" /> : voiceUnavailable ? <VolumeX className="w-3 h-3" /> : speakingId === msg.id ? <Square className="w-2.5 h-2.5 fill-current" /> : <Volume2 className="w-3 h-3" />}
                          <span>{voiceUnavailable ? (isAr ? "الصوت غير متاح" : "Voice unavailable") : speakingId === msg.id ? (isAr ? "إيقاف" : "Stop") : (isAr ? "استماع" : "Listen")}</span>
                        </button>
                      </div>
                    )}
                    <div dir="auto" style={{ unicodeBidi: "plaintext" }}>{renderFormatted(msg.text)}</div>
                    {!isUser && msg.confirmationGate?.required && (
                      <div className="mt-2.5 p-2.5 rounded-xl border border-amber-400/70 bg-amber-50/90 dark:bg-amber-950/50 text-slate-900 dark:text-amber-100 space-y-2">
                        <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-amber-900 dark:text-amber-200">
                          <span className="inline-flex items-center gap-1">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            <span>{isAr ? msg.confirmationGate.titleAr : msg.confirmationGate.titleEn}</span>
                          </span>
                          <span className="px-1.5 py-0.5 rounded text-[9.5px] font-mono bg-white/80 dark:bg-slate-900/80">
                            {msg.confirmationGate.status === "confirmed"
                              ? isAr ? "مؤكّد" : "Confirmed"
                              : msg.confirmationGate.status === "cancelled"
                                ? isAr ? "ملغي" : "Cancelled"
                                : isAr ? "بانتظار التأكيد" : "Awaiting Confirm"}
                          </span>
                        </div>
                        <p dir="auto" style={{ unicodeBidi: "plaintext" }} className="text-[11px] leading-relaxed">
                          {isAr ? msg.confirmationGate.summaryAr : msg.confirmationGate.summaryEn}
                        </p>
                        {msg.confirmationGate.fields && msg.confirmationGate.fields.length > 0 && (
                          <div className="grid grid-cols-1 gap-1 text-[10px] bg-white/70 dark:bg-slate-900/60 rounded-lg p-2">
                            {msg.confirmationGate.fields.map((f, idx) => (
                              <div key={idx} className="flex items-center justify-between gap-2">
                                <span className="text-slate-500">{isAr ? f.labelAr : f.labelEn}:</span>
                                <span className="font-mono font-semibold truncate">{f.value}</span>
                              </div>
                            ))}
                          </div>
                        )}
                        {msg.confirmationGate.status === "pending" && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-1">
                            <button
                              type="button"
                              onClick={() => handleConfirmGate(msg.id, msg.confirmationGate!)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10.5px] font-bold"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              <span>{isAr ? "تأكيد ومتابعة" : "Confirm"}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleEditGate(msg.id, msg.confirmationGate?.originalCommand || "")}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-[10.5px] font-semibold"
                            >
                              <Edit3 className="w-3 h-3" />
                              <span>{isAr ? "تعديل" : "Edit"}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCancelGate(msg.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-[10.5px] font-semibold"
                            >
                              <X className="w-3 h-3" />
                              <span>{isAr ? "إلغاء" : "Cancel"}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                    {!isUser && msg.executionTrace && (
                      <div className="mt-2 pt-1.5 border-t border-slate-200/70 dark:border-slate-700/70">
                        <button type="button" onClick={() => setExpandedTraces((p) => ({ ...p, [msg.id]: !p[msg.id] }))} className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700 dark:text-amber-400 hover:underline">
                          {expandedTraces[msg.id] ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                          <Cpu className="w-3 h-3" />
                          <span>{isAr ? "تتبع الاستدلال والتنفيذ" : "Reasoning / Execution Trace"}</span>
                        </button>
                        {expandedTraces[msg.id] && (
                          <div className="mt-1.5 p-2 rounded-lg bg-white/90 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700 text-[10px] font-mono space-y-0.5 text-slate-600 dark:text-slate-300">
                            <div>Intent: {msg.executionTrace.intent}</div>
                            <div>Subagent: {isAr ? msg.executionTrace.subagentLabelAr : msg.executionTrace.subagentLabelEn}</div>
                            <div>Target: {msg.executionTrace.targetRouteOrModal}</div>
                            <div>Safety: {msg.executionTrace.safetyTier}</div>
                            <div>Identity: {msg.executionTrace.identityScope}</div>
                            <div>Workspace: {msg.executionTrace.workspaceScope}</div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  {!isUser && !isSending && isLatest && msg.actionChips && msg.actionChips.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5 max-w-[94%]">
                      {msg.actionChips.slice(0, 3).map((ac) => (
                        <button key={ac.id} type="button" onClick={() => handleActionChip(ac)} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-bold bg-slate-900 dark:bg-amber-600 text-white hover:bg-amber-700">
                          <Compass className="w-3 h-3" />
                          <span>{isAr ? ac.labelAr : ac.labelEn}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {!isUser && !isSending && isLatest && msg.followUpChips && msg.followUpChips.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5 max-w-[94%]">
                      {msg.followUpChips.slice(0, 3).map((ch, idx) => (
                        <button key={idx} type="button" onClick={() => void handleSend(isAr ? ch.promptAr : ch.promptEn, ch.accentSwitch, ch.subagent)} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-medium bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-800 hover:bg-amber-100">
                          <Sparkles className="w-2.5 h-2.5 opacity-75" />
                          <span>{isAr ? ch.labelAr : ch.labelEn}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            {isSending && (
              <div className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300">
                <Sparkles className="w-3 h-3 text-amber-600 animate-pulse" />
                <span className="inline-flex gap-1" aria-hidden="true">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-600 animate-bounce" style={{ animationDelay: "0ms" }} />
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-600 animate-bounce" style={{ animationDelay: "150ms" }} />
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-600 animate-bounce" style={{ animationDelay: "300ms" }} />
                </span>
                <span>{isAr ? "يفكّر ويكتب الرد..." : "Thinking..."}</span>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          {notice && (
            <div className="mx-3 mb-1.5 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 border text-[11px] flex items-center justify-between gap-2">
              <span>{notice}</span>
              <button type="button" onClick={() => setNotice(null)}><X className="w-3 h-3" /></button>
            </div>
          )}

          {attachments.length > 0 && (
            <div className="px-3 py-1.5 border-t border-slate-200 flex flex-wrap gap-1.5 bg-slate-50 dark:bg-slate-900">
              {attachments.map((att) => (
                <span key={att.id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white dark:bg-slate-800 border text-[10px]">
                  <FileText className="w-3 h-3 text-amber-600" />
                  <span className="truncate max-w-[110px]">{att.name}</span>
                  <button type="button" onClick={() => setAttachments((p) => p.filter((x) => x.id !== att.id))}><X className="w-3 h-3" /></button>
                </span>
              ))}
            </div>
          )}

          <div className="p-2.5 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1.5 shrink-0">
            <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple className="hidden" onChange={(e) => { handleAttach(e.target.files); e.target.value = ""; }} />
            <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { handleAttach(e.target.files); e.target.value = ""; }} />
            {isListening && (
              <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 text-[10.5px] text-rose-700 dark:text-rose-200">
                <span className="inline-flex items-center gap-1.5 font-semibold truncate">
                  <span className="w-2 h-2 rounded-full bg-rose-600 animate-ping" />
                  <span>{liveTranscript || (isAr ? "جاري الاستماع (عربي يمني ar-YE)..." : "Listening (ar-YE / EN)...")}</span>
                </span>
                <button type="button" onClick={stopListening} className="font-bold underline shrink-0">{isAr ? "إيقاف" : "Stop"}</button>
              </div>
            )}
            <div className="flex items-center gap-1">
              <button type="button" onClick={() => fileInputRef.current?.click()} aria-label={isAr ? "إرفاق ملف" : "Attach file"} title={isAr ? "إرفاق صورة أو PDF" : "Attach image or PDF"} className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800">
                <Paperclip className="w-4 h-4" />
              </button>
              <button type="button" onClick={() => cameraInputRef.current?.click()} aria-label={isAr ? "التقاط صورة بالكاميرا" : "Camera capture"} title={isAr ? "التقاط صورة (إيصال/قاعة/بوابة)" : "Capture photo (receipt/hall/gate)"} className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800">
                <Camera className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={toggleVoiceInput}
                aria-label={isListening ? (isAr ? "إيقاف الميكروفون" : "Stop voice input") : (isAr ? "إدخال صوتي (ar-YE)" : "Voice input (ar-YE)")}
                title={isAr ? "تحدث بالصوت (عربي يمني ar-YE)" : "Speak (ar-YE / EN)"}
                className={`p-2 rounded-lg border transition-colors ${isListening ? "bg-rose-600 text-white border-rose-600 animate-pulse" : "border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"}`}
              >
                {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>
              <input
                type="text"
                dir="auto"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void handleSend(); } }}
                placeholder={isAr ? "اكتب أو تحدث بالصوت للمساعد الذكي..." : "Type or speak to EventLedger AI..."}
                className="flex-1 min-w-0 px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
              <button type="button" disabled={isSending || (!input.trim() && attachments.length === 0)} onClick={() => void handleSend()} aria-label={isAr ? "إرسال" : "Send"} className="p-2 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white">
                <Send className="w-4 h-4" />
              </button>
            </div>
            <div className="flex items-center justify-between text-[9.5px] text-slate-400 px-0.5">
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input type="checkbox" checked={handsFreeSend} onChange={(e) => setHandsFreeSend(e.target.checked)} className="rounded border-slate-300" />
                <span>{isAr ? "إرسال صوتي تلقائي (للاستفسارات فقط)" : "Auto-send voice (read-only)"}</span>
              </label>
              <span className="truncate">{isAr ? "بوابة التأكيد تحمي القيود والحجوزات" : "Confirmation gate protects writes"}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

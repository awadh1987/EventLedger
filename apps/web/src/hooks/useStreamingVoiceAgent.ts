'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api';
import type { AgentDialectCode, AgentVoiceClausePacket, PortalRealm } from '@/lib/types';
import { computeSpeechProsody, isNaturalSpeechVoice, pickBestVoice, voiceAvailabilityNotice } from '@/lib/voiceSelection';

interface QueuedVoiceItem {
  packet: AgentVoiceClausePacket;
  conversationId: string | null;
  messageId: string | null;
  forceGender?: 'FEMALE' | 'MALE';
  forceTone?: 'FORMAL' | 'HOSPITABLE' | 'EXECUTIVE';
  forceRate?: number;
}

interface NativeTtsBridge {
  isSupported?: () => boolean;
  speak?: (text: string, langTag: string, rate: number, gender: string, utteranceId: string) => string;
  stop?: () => void;
  /** Newer APKs: JSON {arabic:boolean, male:boolean, voice:string} for the requested language/gender. */
  getVoiceDiagnostics?: (langTag: string, gender: string) => string;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [idx: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [idx: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

function stripMarkdownForSpeech(text: string): string {
  return (text || '')
    .replace(/[*_`]+/g, '')
    .replace(/•/g, ' ')
    .replace(/^\s*(?:[#-]+|\d+[.)])\s*/gm, '')
    .replace(/(^|[\s،؛.!?])#+\s*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitSpeechClausesClient(text: string): string[] {
  const clean = stripMarkdownForSpeech(text);
  if (!clean) return [];
  const rawParts = clean
    .split(/(?<=[،؛.:!؟\n])\s+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const parts = rawParts.length > 0 ? rawParts : [clean];
  const out: string[] = [];
  for (const part of parts) {
    let remaining = part;
    while (remaining.length > 200) {
      const slice = remaining.slice(0, 200);
      const lastSpace = slice.lastIndexOf(' ');
      const splitAt = lastSpace >= 40 ? lastSpace : 200;
      const head = remaining.slice(0, splitAt).trim();
      if (head) out.push(head);
      remaining = remaining.slice(splitAt).trim();
    }
    if (remaining) {
      out.push(remaining);
    }
  }
  return out.filter(Boolean);
}

function getNativeTtsBridge(): NativeTtsBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { __elNativeTts?: NativeTtsBridge }).__elNativeTts;
  if (!bridge || typeof bridge.speak !== 'function') return null;
  try {
    if (typeof bridge.isSupported === 'function' && !bridge.isSupported()) {
      return null;
    }
  } catch {
    return null;
  }
  return bridge;
}

async function waitForSpeechVoices(synth: SpeechSynthesis, timeoutMs = 250): Promise<SpeechSynthesisVoice[]> {
  const initial = synth.getVoices?.() || [];
  if (initial.length > 0) return initial;
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      try {
        synth.removeEventListener?.('voiceschanged', onVoices);
      } catch {
        // ignore listener cleanup errors
      }
      resolve(synth.getVoices?.() || []);
    };
    const onVoices = () => finish();
    try {
      synth.addEventListener?.('voiceschanged', onVoices);
    } catch {
      // ignore
    }
    window.setTimeout(finish, timeoutMs);
  });
}

function pickBestSpeechVoice(voices: SpeechSynthesisVoice[], langTag: string, gender?: string) {
  return pickBestVoice(voices, langTag, gender);
}

function resolveSpeechLangTag(
  text: string,
  preferredDialect: AgentDialectCode | undefined,
  locale: 'ar' | 'en'
): string {
  const hasArabic = /[\u0600-\u06FF]/.test(text || '');
  const hasLatin = /[A-Za-z]/.test(text || '');
  if (hasArabic) {
    return preferredDialect === 'MSA' ? 'ar-SA' : 'ar-YE';
  }
  if (hasLatin) {
    return 'en-US';
  }
  if (preferredDialect === 'EN') return 'en-US';
  if (preferredDialect === 'MSA') return 'ar-SA';
  return locale === 'en' ? 'en-US' : 'ar-YE';
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...Array.from(sub));
  }
  return window.btoa(binary);
}

function encodeMonoPcmWav(samples: Float32Array[], sampleRate: number): ArrayBuffer {
  const targetRate = 16000;
  const totalLen = samples.reduce((acc, arr) => acc + arr.length, 0);
  const merged = new Float32Array(totalLen);
  let offset = 0;
  for (const chunk of samples) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  const ratio = sampleRate > targetRate ? sampleRate / targetRate : 1;
  const outRate = sampleRate > targetRate ? targetRate : sampleRate;
  const outLength = Math.max(1, Math.floor(merged.length / ratio));
  const buffer = new ArrayBuffer(44 + outLength * 2);
  const view = new DataView(buffer);

  const writeStr = (pos: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(pos + i, text.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + outLength * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, outRate, true);
  view.setUint32(28, outRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, outLength * 2, true);

  let dataOffset = 44;
  for (let i = 0; i < outLength; i += 1) {
    const srcIdx = Math.min(merged.length - 1, Math.floor(i * ratio));
    const s = Math.max(-1, Math.min(1, merged[srcIdx] || 0));
    view.setInt16(dataOffset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    dataOffset += 2;
  }
  return buffer;
}

function recognitionLangForDialect(dialect: AgentDialectCode | undefined, locale: 'ar' | 'en'): string {
  if (dialect === 'EN') return 'en-US';
  if (dialect === 'MSA') return 'ar-SA';
  if (dialect === 'AUTO' && locale === 'en') return 'en-US';
  return 'ar-YE';
}

export interface UseStreamingVoiceAgentOptions {
  locale: 'ar' | 'en';
  voiceEnabled: boolean;
  preferredDialect?: AgentDialectCode;
  voiceGender?: 'FEMALE' | 'MALE';
  voiceTone?: 'FORMAL' | 'HOSPITABLE' | 'EXECUTIVE';
  speakingRate?: number;
  cloudTtsAvailable?: boolean;
  realmOverride?: PortalRealm;
  slugOverride?: string;
}

export function useStreamingVoiceAgent(options: UseStreamingVoiceAgentOptions) {
  const {
    locale,
    voiceEnabled,
    preferredDialect,
    voiceGender = 'FEMALE',
    voiceTone = 'EXECUTIVE',
    speakingRate = 1,
    cloudTtsAvailable = false,
    realmOverride,
    slugOverride,
  } = options;

  const latestOptsRef = useRef({
    voiceGender,
    voiceTone,
    speakingRate,
    preferredDialect,
    cloudTtsAvailable,
  });
  latestOptsRef.current = {
    voiceGender,
    voiceTone,
    speakingRate,
    preferredDialect,
    cloudTtsAvailable,
  };

  const [isSpeaking, setIsSpeaking] = useState(false);
  const [activeMessageId, setActiveMessageId] = useState<string | null>(null);
  const [currentClauseIndex, setCurrentClauseIndex] = useState<number | null>(null);
  const [currentClauseText, setCurrentClauseText] = useState('');
  const [spokenCharsCount, setSpokenCharsCount] = useState(0);
  const [queuedCount, setQueuedCount] = useState(0);

  const [isListening, setIsListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [micMode, setMicMode] = useState<'SPEECH_API' | 'WAV_RECORDER' | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [lastBargeInNotice, setLastBargeInNotice] = useState<string | null>(null);

  const queueRef = useRef<QueuedVoiceItem[]>([]);
  const playingRef = useRef(false);
  const playbackEpochRef = useRef(0);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const activeSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const activeAudioElRef = useRef<HTMLAudioElement | null>(null);
  const activeUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const activeTimerRef = useRef<number | null>(null);
  const resolveClauseDoneRef = useRef<(() => void) | null>(null);
  const nativeTtsResolversRef = useRef<Map<string, (status: string) => void>>(new Map());
  const missingVoiceWarnedRef = useRef(false);
  const genderNoticeShownRef = useRef(false);
  const voicesCheckedOnceRef = useRef(false);
  const lastSpeechCancelAtRef = useRef(0);
  const fatalVoiceStopRef = useRef(false);
  const cloudTtsCacheRef = useRef<Map<string, Promise<string | null>>>(new Map());

  useEffect(() => {
    genderNoticeShownRef.current = false;
    setVoiceError((prev) => {
      if (!prev) return prev;
      if (/رجالي|male Arabic voice|deeper pitch|بنبرة أعمق|صوت عربي/i.test(prev)) {
        return null;
      }
      return prev;
    });
  }, [voiceGender, preferredDialect]);

  const activeTurnIdsRef = useRef<{ conversationId: string | null; messageId: string | null }>({
    conversationId: null,
    messageId: null,
  });
  const spokenCharsRef = useRef(0);
  const currentClauseIdxRef = useRef<number | null>(null);
  const deferredBargeInRef = useRef<{
    conversationId: string | null;
    spokenCharsCount: number;
    clauseIndex: number | null;
  } | null>(null);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const wavRecorderRef = useRef<{
    stream: MediaStream;
    ctx: AudioContext;
    processor: ScriptProcessorNode;
    source: MediaStreamAudioSourceNode;
    chunks: Float32Array[];
    sampleRate: number;
    onAudioReady: (b64: string) => void;
  } | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const win = window as unknown as {
      __elOnNativeTtsEvent?: (utteranceId: string, status: string) => void;
    };
    const prev = win.__elOnNativeTtsEvent;
    win.__elOnNativeTtsEvent = (utteranceId: string, status: string) => {
      const fn = nativeTtsResolversRef.current.get(utteranceId);
      if (fn) {
        nativeTtsResolversRef.current.delete(utteranceId);
        fn(status);
      }
    };
    const resolversMap = nativeTtsResolversRef.current;
    return () => {
      win.__elOnNativeTtsEvent = prev;
      resolversMap.forEach((fn) => fn('stopped'));
      resolversMap.clear();
    };
  }, []);

  const unlockAudio = useCallback(() => {
    if (typeof window === 'undefined') return;
    try {
      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtxCtor) {
        if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
          audioCtxRef.current = new AudioCtxCtor();
        }
        if (audioCtxRef.current.state === 'suspended') {
          void audioCtxRef.current.resume().catch(() => undefined);
        }
      }
    } catch {
      // Ignore AudioContext unlock failures
    }
    try {
      window.speechSynthesis?.resume?.();
      window.speechSynthesis?.getVoices?.();
    } catch {
      // Ignore SpeechSynthesis warmup errors
    }
  }, []);

  const clearTimersAndActiveNodes = useCallback(() => {
    if (activeTimerRef.current !== null) {
      window.clearInterval(activeTimerRef.current);
      activeTimerRef.current = null;
    }
    if (activeSourceRef.current) {
      try {
        activeSourceRef.current.onended = null;
        activeSourceRef.current.stop(0);
      } catch {
        // ignore stop errors
      }
      activeSourceRef.current = null;
    }
    if (activeAudioElRef.current) {
      try {
        activeAudioElRef.current.onended = null;
        activeAudioElRef.current.onerror = null;
        activeAudioElRef.current.pause();
        activeAudioElRef.current.src = '';
      } catch {
        // ignore audio element cleanup errors
      }
      activeAudioElRef.current = null;
    }
    activeUtteranceRef.current = null;
    const nativeTts = getNativeTtsBridge();
    if (nativeTts?.stop) {
      try {
        nativeTts.stop();
      } catch {
        // ignore native TTS stop errors
      }
    }
    if (nativeTtsResolversRef.current.size > 0) {
      nativeTtsResolversRef.current.forEach((fn) => fn('stopped'));
      nativeTtsResolversRef.current.clear();
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        const synth = window.speechSynthesis;
        if (synth.speaking || synth.pending) {
          lastSpeechCancelAtRef.current = Date.now();
          synth.cancel();
        }
      } catch {
        // ignore synthesis cancel errors
      }
    }
    if (resolveClauseDoneRef.current) {
      const fn = resolveClauseDoneRef.current;
      resolveClauseDoneRef.current = null;
      fn();
    }
  }, []);

  const sendBargeInReport = useCallback(
    async (convId: string, msgId: string, charsCount: number, clauseIdx: number | null) => {
      try {
        const res = await apiFetch<{
          spoken_chars_count?: number;
          total_chars?: number;
        }>(
          '/api/v1/agent/voice/barge-in',
          {
            method: 'POST',
            silentProgress: true,
            realmOverride,
            slugOverride,
            body: {
              conversation_id: convId,
              message_id: msgId,
              spoken_chars_count: Math.max(0, Math.round(charsCount)),
              interrupted_at_clause_index: clauseIdx,
            },
          },
          slugOverride
        );
        const reported = typeof res?.spoken_chars_count === 'number' ? res.spoken_chars_count : charsCount;
        setLastBargeInNotice(
          locale === 'ar'
            ? `تمت المقاطعة الصوتية وتسجيل التوقف عند ${reported} حرف.`
            : `Audio interrupted cleanly at ${reported} characters.`
        );
      } catch {
        // Barge-in persistence must never block live mic or UI interaction
      }
    },
    [locale, realmOverride, slugOverride]
  );

  const stopPlaybackSilent = useCallback(() => {
    playbackEpochRef.current += 1;
    fatalVoiceStopRef.current = false;
    queueRef.current = [];
    playingRef.current = false;
    deferredBargeInRef.current = null;
    activeTurnIdsRef.current = { conversationId: null, messageId: null };
    clearTimersAndActiveNodes();
    setQueuedCount(0);
    setIsSpeaking(false);
    setActiveMessageId(null);
    setCurrentClauseIndex(null);
    setCurrentClauseText('');
    setSpokenCharsCount(0);
    spokenCharsRef.current = 0;
    currentClauseIdxRef.current = null;
  }, [clearTimersAndActiveNodes]);

  const bargeIn = useCallback(async () => {
    const convId = activeTurnIdsRef.current.conversationId;
    const msgId = activeTurnIdsRef.current.messageId;
    const charsAtInterrupt = spokenCharsRef.current;
    const clauseIdxAtInterrupt = currentClauseIdxRef.current;
    const wasActive = playingRef.current || queueRef.current.length > 0 || isSpeaking;

    playbackEpochRef.current += 1;
    queueRef.current = [];
    playingRef.current = false;
    clearTimersAndActiveNodes();
    setQueuedCount(0);
    setIsSpeaking(false);
    setActiveMessageId(null);
    setCurrentClauseIndex(null);
    setCurrentClauseText('');

    if (!wasActive) return;

    if (convId && msgId) {
      await sendBargeInReport(convId, msgId, charsAtInterrupt, clauseIdxAtInterrupt);
    } else if (convId) {
      deferredBargeInRef.current = {
        conversationId: convId,
        spokenCharsCount: charsAtInterrupt,
        clauseIndex: clauseIdxAtInterrupt,
      };
    }
  }, [clearTimersAndActiveNodes, isSpeaking, sendBargeInReport]);

  const playSinglePacket = useCallback(
    async (item: QueuedVoiceItem, epoch: number): Promise<boolean> => {
      const { packet } = item;
      if (epoch !== playbackEpochRef.current) return false;

      if (item.conversationId && !activeTurnIdsRef.current.conversationId) {
        activeTurnIdsRef.current.conversationId = item.conversationId;
      }
      if (item.messageId && !activeTurnIdsRef.current.messageId) {
        activeTurnIdsRef.current.messageId = item.messageId;
        setActiveMessageId(item.messageId);
      }

      const cleanText = stripMarkdownForSpeech(packet.text);
      if (!cleanText) return epoch === playbackEpochRef.current;

      currentClauseIdxRef.current = packet.index;
      setCurrentClauseIndex(packet.index);
      setCurrentClauseText(cleanText);
      const startChars = Math.max(0, packet.char_start || 0);
      const endChars = Math.max(startChars, packet.char_end || startChars + cleanText.length);
      spokenCharsRef.current = Math.max(spokenCharsRef.current, startChars);
      setSpokenCharsCount(spokenCharsRef.current);

      const estMs = Math.max(600, packet.estimated_duration_ms || cleanText.length * 65);
      const startedAt = Date.now();
      activeTimerRef.current = window.setInterval(() => {
        if (epoch !== playbackEpochRef.current) return;
        const frac = Math.min(0.95, Math.max(0, (Date.now() - startedAt) / estMs));
        const nextChars = Math.round(startChars + (endChars - startChars) * frac);
        if (nextChars > spokenCharsRef.current) {
          spokenCharsRef.current = nextChars;
          setSpokenCharsCount(nextChars);
        }
      }, 90);

      const resolvedLang = resolveSpeechLangTag(cleanText, latestOptsRef.current.preferredDialect ?? preferredDialect, locale);
      const targetLang =
        packet.lang_tag && /[\u0600-\u06FF]/.test(cleanText) === packet.lang_tag.toLowerCase().startsWith('ar')
          ? packet.lang_tag
          : resolvedLang;
      const requestedGender = String(
        item.forceGender || latestOptsRef.current.voiceGender || packet.voice_gender || 'FEMALE'
      );
      const requestedTone = String(
        item.forceTone || latestOptsRef.current.voiceTone || packet.voice_tone || 'EXECUTIVE'
      );
      const userRate = Math.min(
        1.6,
        Math.max(0.6, Number(item.forceRate ?? latestOptsRef.current.speakingRate ?? packet.speaking_rate ?? 1))
      );
      const hasCloudTts = Boolean(latestOptsRef.current.cloudTtsAvailable);
      const showGenderNoticeOnce = (msg: string | null) => {
        if (!msg || genderNoticeShownRef.current) return;
        genderNoticeShownRef.current = true;
        setVoiceError(msg);
      };

      const fetchCloudTtsAudio = (textVal: string, genderVal: string, toneVal: string): Promise<string | null> => {
        if (!hasCloudTts || !textVal) return Promise.resolve(null);
        const normGender = String(genderVal || 'FEMALE').toUpperCase() === 'MALE' ? 'MALE' : 'FEMALE';
        const normTone = String(toneVal || 'EXECUTIVE').toUpperCase();
        const cacheKey = `${normGender}|${locale}|${textVal}`;
        const cached = cloudTtsCacheRef.current.get(cacheKey);
        if (cached) return cached;

        if (cloudTtsCacheRef.current.size >= 24) {
          const oldest = cloudTtsCacheRef.current.keys().next().value;
          if (oldest !== undefined) cloudTtsCacheRef.current.delete(oldest);
        }

        const pending = apiFetch<{ audio_base64?: string }>(
          '/api/v1/agent/voice/tts',
          {
            method: 'POST',
            silentProgress: true,
            realmOverride,
            slugOverride,
            body: {
              text: textVal,
              voice_gender: normGender,
              voice_tone: normTone === 'FORMAL' || normTone === 'HOSPITABLE' ? normTone : 'EXECUTIVE',
              locale,
            },
          },
          slugOverride
        )
          .then((res) => (res?.audio_base64 ? String(res.audio_base64) : null))
          .catch(() => {
            cloudTtsCacheRef.current.delete(cacheKey);
            return null;
          });

        cloudTtsCacheRef.current.set(cacheKey, pending);
        return pending;
      };

      const prefetchUpcomingCloudClauses = () => {
        if (!hasCloudTts || queueRef.current.length === 0) return;
        queueRef.current.slice(0, 2).forEach((upcoming) => {
          const upcomingClean = stripMarkdownForSpeech(upcoming.packet.text);
          if (!upcomingClean) return;
          const upGender = String(upcoming.forceGender || requestedGender);
          const upTone = String(upcoming.forceTone || requestedTone);
          void fetchCloudTtsAudio(upcomingClean, upGender, upTone);
        });
      };

      const playViaCloudNeuralTts = async (): Promise<boolean | null> => {
        if (!hasCloudTts || typeof window === 'undefined') return null;
        prefetchUpcomingCloudClauses();
        const audioB64 = await fetchCloudTtsAudio(cleanText, requestedGender, requestedTone);
        if (epoch !== playbackEpochRef.current) return false;
        if (!audioB64) return null;

        let rawBytes: Uint8Array;
        try {
          const bin = window.atob(audioB64);
          rawBytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) {
            rawBytes[i] = bin.charCodeAt(i);
          }
        } catch {
          return null;
        }

        const cloudRate = computeSpeechProsody({
          langTag: targetLang,
          userRate,
          tone: requestedTone,
          gender: requestedGender,
          genderMatched: true,
        }).rate;

        if (typeof Audio !== 'undefined' && typeof URL !== 'undefined') {
          const blob = new Blob([rawBytes.slice().buffer], { type: 'audio/wav' });
          const blobUrl = URL.createObjectURL(blob);
          const playedViaEl = await new Promise<'ok' | 'blocked' | 'aborted' | 'error'>((resolve) => {
            let settled = false;
            const audioEl = new Audio(blobUrl);
            activeAudioElRef.current = audioEl;
            const cleanup = (outcome: 'ok' | 'blocked' | 'aborted' | 'error') => {
              if (settled) return;
              settled = true;
              window.clearTimeout(tid);
              audioEl.onended = null;
              audioEl.onerror = null;
              if (activeAudioElRef.current === audioEl) {
                activeAudioElRef.current = null;
              }
              if (resolveClauseDoneRef.current === cancelClause) {
                resolveClauseDoneRef.current = null;
              }
              try {
                audioEl.pause();
                audioEl.src = '';
              } catch {
                // ignore cleanup errors
              }
              URL.revokeObjectURL(blobUrl);
              resolve(outcome);
            };
            const cancelClause = () => cleanup('aborted');
            const tid = window.setTimeout(() => cleanup('ok'), Math.max(20000, Math.round(estMs * 4)));
            resolveClauseDoneRef.current = cancelClause;

            audioEl.playbackRate = cloudRate;
            try {
              (audioEl as unknown as { preservesPitch?: boolean }).preservesPitch = true;
            } catch {
              // ignore preservesPitch unsupported
            }
            audioEl.onended = () => cleanup(epoch === playbackEpochRef.current ? 'ok' : 'aborted');
            audioEl.onerror = () => cleanup('error');
            void audioEl.play().catch((err: unknown) => {
              const name = (err as { name?: string })?.name || '';
              if (name === 'NotAllowedError') {
                cleanup('blocked');
              } else {
                cleanup('error');
              }
            });
          });

          if (playedViaEl === 'ok') return epoch === playbackEpochRef.current;
          if (playedViaEl === 'aborted') return false;
          if (playedViaEl === 'blocked' && audioCtxRef.current) {
            try {
              const decoded = await audioCtxRef.current.decodeAudioData(rawBytes.slice().buffer);
              if (epoch !== playbackEpochRef.current) return false;
              const ctx = audioCtxRef.current;
              const src = ctx.createBufferSource();
              src.buffer = decoded;
              src.playbackRate.value = cloudRate;
              src.connect(ctx.destination);
              activeSourceRef.current = src;
              return await new Promise<boolean>((resolve) => {
                let settled = false;
                const finish = (ok: boolean) => {
                  if (settled) return;
                  settled = true;
                  window.clearTimeout(tid);
                  src.onended = null;
                  if (activeSourceRef.current === src) activeSourceRef.current = null;
                  if (resolveClauseDoneRef.current === cancelClause) resolveClauseDoneRef.current = null;
                  resolve(ok && epoch === playbackEpochRef.current);
                };
                const cancelClause = () => finish(false);
                const tid = window.setTimeout(() => finish(true), Math.max(20000, Math.round(estMs * 4)));
                resolveClauseDoneRef.current = cancelClause;
                src.onended = () => finish(true);
                src.start(0);
              });
            } catch {
              // Fall through to autoplay notice
            }
          }
          if (playedViaEl === 'blocked') {
            fatalVoiceStopRef.current = true;
            setVoiceError(
              locale === 'ar'
                ? 'المتصفح منع التشغيل التلقائي للصوت؛ اضغط زر «استماع» أسفل الرسالة لتشغيل النطق مباشرة.'
                : 'Browser blocked autoplay speech; tap the "Listen" button below the message to play audio.'
            );
            return false;
          }
        }
        return null;
      };

      const playViaNativeAndroidTts = async (): Promise<boolean | null> => {
        const nativeBridge = getNativeTtsBridge();
        if (!nativeBridge?.speak) return null;

        const uttId = `el_utt_${epoch}_${packet.index}_${Date.now()}`;
        let speakResult = '';
        try {
          // Native engine handles male-voice matching + fallback pitch itself; we pass the calibrated cadence.
          const nativeRate = computeSpeechProsody({
            langTag: targetLang,
            userRate,
            tone: requestedTone,
            gender: requestedGender,
            genderMatched: true,
          }).rate;
          speakResult = String(nativeBridge.speak(cleanText, targetLang, nativeRate, requestedGender, uttId) || '');
        } catch {
          return null;
        }
        if (speakResult.includes('NO_MALE_VOICE') && targetLang.toLowerCase().startsWith('ar')) {
          showGenderNoticeOnce(
            voiceAvailabilityNotice(
              { languageMatched: true, genderMatched: false, maleAvailable: false },
              { langTag: targetLang, gender: requestedGender, locale, platform: 'android' }
            )
          );
        }

        if (speakResult.startsWith('MISSING_LANG')) {
          if (hasCloudTts) {
            const cloudOk = await playViaCloudNeuralTts();
            if (cloudOk !== null) return cloudOk;
          }
          fatalVoiceStopRef.current = true;
          setVoiceError(
            locale === 'ar'
              ? 'حزمة النطق العربي غير مثبتة على هذا الجهاز. فعّل Google Speech Services (العربية) من إعدادات الهاتف لسماع الردود.'
              : 'Arabic/English TTS voice pack is not installed on this device. Enable Speech Services in Android Settings to hear spoken replies.'
          );
          return false;
        }
        if (speakResult === 'TTS_UNAVAILABLE' || speakResult === 'ERROR') {
          return null;
        }

        return await new Promise<boolean>((resolve) => {
          const timeoutMs = Math.max(15000, Math.round(estMs * 3.5));
          let settled = false;
          const finish = (ok: boolean) => {
            if (settled) return;
            settled = true;
            window.clearTimeout(tid);
            nativeTtsResolversRef.current.delete(uttId);
            if (resolveClauseDoneRef.current === cancelClause) {
              resolveClauseDoneRef.current = null;
            }
            resolve(ok && epoch === playbackEpochRef.current);
          };
          const cancelClause = () => finish(false);
          const tid = window.setTimeout(() => finish(true), timeoutMs);
          nativeTtsResolversRef.current.set(uttId, (status) => {
            if (status === 'done') {
              finish(true);
            } else if (status.startsWith('MISSING_LANG') || status === 'unavailable') {
              fatalVoiceStopRef.current = true;
              setVoiceError(
                locale === 'ar'
                  ? 'حزمة النطق العربي غير مثبتة أو محرك Google Speech Services معطّل على هذا الجهاز. فعّل الخدمة واللغة العربية من إعدادات الهاتف.'
                  : 'TTS engine unavailable or language data missing on this device. Enable Google Speech Services in device Settings.'
              );
              finish(false);
            } else {
              finish(false);
            }
          });
          resolveClauseDoneRef.current = cancelClause;
        });
      };

      const playViaSpeechSynthesis = async (): Promise<boolean | null> => {
        const synth =
          typeof window !== 'undefined'
            ? (window as unknown as { speechSynthesis?: SpeechSynthesis }).speechSynthesis
            : undefined;
        if (!synth || typeof SpeechSynthesisUtterance === 'undefined') {
          return null;
        }

        const voiceWaitMs = voicesCheckedOnceRef.current ? 150 : 800;
        const voices = await waitForSpeechVoices(synth, voiceWaitMs);
        voicesCheckedOnceRef.current = true;
        if (epoch !== playbackEpochRef.current) return false;

        const pick = pickBestSpeechVoice(voices, targetLang, requestedGender);
        const chosenVoice = pick.voice;
        const prosody = computeSpeechProsody({
          langTag: chosenVoice?.lang || targetLang,
          userRate,
          tone: requestedTone,
          gender: requestedGender,
          genderMatched: pick.genderMatched,
        });
        if (!chosenVoice && targetLang.toLowerCase().startsWith('ar') && voices.length > 0 && !missingVoiceWarnedRef.current) {
          missingVoiceWarnedRef.current = true;
          setVoiceError(
            voiceAvailabilityNotice(pick, { langTag: targetLang, gender: requestedGender, locale, platform: 'browser' })
          );
        } else if (chosenVoice && targetLang.toLowerCase().startsWith('ar') && !pick.genderMatched) {
          showGenderNoticeOnce(
            voiceAvailabilityNotice(pick, { langTag: targetLang, gender: requestedGender, locale, platform: 'browser' })
          );
        }

        if (Date.now() - lastSpeechCancelAtRef.current < 65) {
          await new Promise<void>((r) => window.setTimeout(r, 50));
          if (epoch !== playbackEpochRef.current) return false;
        }

        return await new Promise<boolean>((resolve) => {
          let settled = false;
          let keepAliveTid: number | null = null;
          const utt = new SpeechSynthesisUtterance(cleanText);
          activeUtteranceRef.current = utt;

          const finish = (ok: boolean) => {
            if (settled) return;
            settled = true;
            window.clearTimeout(tid);
            if (keepAliveTid !== null) {
              window.clearInterval(keepAliveTid);
              keepAliveTid = null;
            }
            if (activeUtteranceRef.current === utt) {
              activeUtteranceRef.current = null;
            }
            if (resolveClauseDoneRef.current === cancelClause) {
              resolveClauseDoneRef.current = null;
            }
            resolve(ok && epoch === playbackEpochRef.current);
          };
          const cancelClause = () => finish(false);
          const tid = window.setTimeout(() => finish(true), Math.max(15000, Math.round(estMs * 3.5)));

          try {
            utt.lang = chosenVoice?.lang || targetLang;
            if (chosenVoice) utt.voice = chosenVoice;
            utt.rate = prosody.rate;
            utt.pitch = prosody.pitch;
            utt.onend = () => finish(true);
            utt.onerror = (ev: SpeechSynthesisErrorEvent) => {
              const errCode = (
                ev && typeof ev === 'object' && 'error' in ev
                  ? String((ev as { error?: string }).error || '')
                  : ''
              ).toLowerCase();
              if (epoch !== playbackEpochRef.current || errCode === 'canceled' || errCode === 'interrupted') {
                finish(false);
                return;
              }
              if (errCode === 'not-allowed') {
                fatalVoiceStopRef.current = true;
                setVoiceError(
                  locale === 'ar'
                    ? 'المتصفح منع التشغيل التلقائي للصوت؛ اضغط زر «استماع» أسفل الرسالة لتشغيل النطق مباشرة.'
                    : 'Browser blocked autoplay speech; tap the "Listen" button below the message to play audio.'
                );
                finish(false);
                return;
              }
              if (
                !chosenVoice &&
                (errCode === 'language-unavailable' ||
                  errCode === 'voice-unavailable' ||
                  errCode === 'synthesis-unavailable' ||
                  errCode === 'synthesis-failed')
              ) {
                fatalVoiceStopRef.current = true;
                setVoiceError(
                  locale === 'ar'
                    ? 'حزمة النطق العربي غير مثبتة أو غير متاحة في هذا المتصفح؛ فعّل اللغة العربية في إعدادات النظام أو استخدم تطبيق الأندرويد.'
                    : 'Arabic speech voice pack is unavailable in this browser; enable it in system settings or use the Android app.'
                );
                finish(false);
                return;
              }
              finish(false);
            };
            resolveClauseDoneRef.current = cancelClause;
            keepAliveTid = window.setInterval(() => {
              try {
                if (synth.speaking && synth.paused) {
                  synth.resume?.();
                }
              } catch {
                // ignore keep-alive errors
              }
            }, 4000);
            synth.resume?.();
            synth.speak(utt);
          } catch {
            finish(false);
          }
        });
      };

      let finishedCleanly = false;
      const nativeResult = await playViaNativeAndroidTts();
      if (nativeResult !== null) {
        finishedCleanly = nativeResult;
      } else {
        const synth =
          typeof window !== 'undefined'
            ? (window as unknown as { speechSynthesis?: SpeechSynthesis }).speechSynthesis
            : undefined;
        let preferCloudNeural = false;
        if (hasCloudTts) {
          const wantMale = requestedGender.toUpperCase() === 'MALE';
          if (synth && typeof SpeechSynthesisUtterance !== 'undefined') {
            const voiceWaitMs = voicesCheckedOnceRef.current ? 150 : 800;
            const probeVoices = await waitForSpeechVoices(synth, voiceWaitMs);
            voicesCheckedOnceRef.current = true;
            if (epoch !== playbackEpochRef.current) return false;
            const probePick = pickBestSpeechVoice(probeVoices, targetLang, requestedGender);
            const hasGenuineNativeMale = probePick.genderMatched && isNaturalSpeechVoice(probePick.voice);
            preferCloudNeural = !probePick.languageMatched || (wantMale && !hasGenuineNativeMale);
          } else {
            preferCloudNeural = true;
          }
        }

        if (preferCloudNeural) {
          const cloudResult = await playViaCloudNeuralTts();
          if (cloudResult !== null) {
            finishedCleanly = cloudResult;
          } else {
            const webSpeechResult = await playViaSpeechSynthesis();
            if (webSpeechResult !== null) {
              finishedCleanly = webSpeechResult;
            } else {
              fatalVoiceStopRef.current = true;
              setVoiceError(
                locale === 'ar'
                  ? 'تعذر تشغيل النطق السحابي أو نطق المتصفح؛ تحقق من الاتصال بالإنترنت ثم أعد المحاولة.'
                  : 'Cloud and browser speech synthesis unavailable; check connectivity and retry.'
              );
              finishedCleanly = false;
            }
          }
        } else {
          const webSpeechResult = await playViaSpeechSynthesis();
          if (webSpeechResult !== null) {
            finishedCleanly = webSpeechResult;
          } else if (hasCloudTts) {
            const cloudResult = await playViaCloudNeuralTts();
            if (cloudResult !== null) {
              finishedCleanly = cloudResult;
            } else {
              fatalVoiceStopRef.current = true;
              setVoiceError(
                locale === 'ar'
                  ? 'محرك النطق الصوتي غير متاح في هذا المتصفح أو التطبيق؛ تأكد من تفعيل Google Speech Services أو استخدام متصفح يدعم Web Speech.'
                  : 'Speech synthesis is unavailable in this browser or WebView; enable system TTS (Google Speech Services) or use a Web Speech browser.'
              );
              finishedCleanly = false;
            }
          } else {
            fatalVoiceStopRef.current = true;
            setVoiceError(
              locale === 'ar'
                ? 'محرك النطق الصوتي غير متاح في هذا المتصفح أو التطبيق؛ تأكد من تفعيل Google Speech Services أو استخدام متصفح يدعم Web Speech.'
                : 'Speech synthesis is unavailable in this browser or WebView; enable system TTS (Google Speech Services) or use a Web Speech browser.'
            );
            finishedCleanly = false;
          }
        }
      }

      if (activeTimerRef.current !== null) {
        window.clearInterval(activeTimerRef.current);
        activeTimerRef.current = null;
      }
      resolveClauseDoneRef.current = null;

      if (finishedCleanly && epoch === playbackEpochRef.current) {
        spokenCharsRef.current = Math.max(spokenCharsRef.current, endChars);
        setSpokenCharsCount(spokenCharsRef.current);
      }
      return finishedCleanly && epoch === playbackEpochRef.current;
    },
    [locale, preferredDialect, realmOverride, slugOverride, speakingRate, voiceGender, voiceTone]
  );

  const pumpQueue = useCallback(async () => {
    if (playingRef.current) return;
    const epoch = playbackEpochRef.current;
    fatalVoiceStopRef.current = false;
    playingRef.current = true;
    setIsSpeaking(true);

    while (
      queueRef.current.length > 0 &&
      epoch === playbackEpochRef.current &&
      !fatalVoiceStopRef.current
    ) {
      const next = queueRef.current.shift();
      setQueuedCount(queueRef.current.length);
      if (!next) break;
      await playSinglePacket(next, epoch);
      if (epoch !== playbackEpochRef.current || fatalVoiceStopRef.current) break;
    }

    if (epoch === playbackEpochRef.current) {
      playingRef.current = false;
      setIsSpeaking(false);
      setActiveMessageId(null);
      setCurrentClauseIndex(null);
      setCurrentClauseText('');
      setQueuedCount(0);
    }
  }, [playSinglePacket]);

  const enqueueClause = useCallback(
    (
      packet: AgentVoiceClausePacket,
      meta?: { conversationId?: string | null; messageId?: string | null; force?: boolean }
    ) => {
      if (!voiceEnabled && !meta?.force) return;
      if (meta?.conversationId) activeTurnIdsRef.current.conversationId = meta.conversationId;
      if (meta?.messageId) {
        activeTurnIdsRef.current.messageId = meta.messageId;
        setActiveMessageId(meta.messageId);
      }
      queueRef.current.push({
        packet,
        conversationId: meta?.conversationId ?? activeTurnIdsRef.current.conversationId,
        messageId: meta?.messageId ?? activeTurnIdsRef.current.messageId,
      });
      setQueuedCount(queueRef.current.length);
      void pumpQueue();
    },
    [pumpQueue, voiceEnabled]
  );

  const prepareNewVoiceTurn = useCallback(
    (conversationId?: string | null, messageId?: string | null) => {
      playbackEpochRef.current += 1;
      fatalVoiceStopRef.current = false;
      missingVoiceWarnedRef.current = false;
      genderNoticeShownRef.current = false;
      queueRef.current = [];
      playingRef.current = false;
      clearTimersAndActiveNodes();
      deferredBargeInRef.current = null;
      activeTurnIdsRef.current = {
        conversationId: conversationId ?? null,
        messageId: messageId ?? null,
      };
      spokenCharsRef.current = 0;
      currentClauseIdxRef.current = null;
      setActiveMessageId(messageId ?? null);
      setSpokenCharsCount(0);
      setCurrentClauseIndex(null);
      setCurrentClauseText('');
      setQueuedCount(0);
      setIsSpeaking(false);
      setLastBargeInNotice(null);
      setVoiceError(null);
    },
    [clearTimersAndActiveNodes]
  );

  const speakText = useCallback(
    (
      text: string,
      opts?: {
        langTag?: string;
        conversationId?: string | null;
        messageId?: string | null;
        voiceGender?: 'FEMALE' | 'MALE';
        voiceTone?: 'FORMAL' | 'HOSPITABLE' | 'EXECUTIVE';
        speakingRate?: number;
      }
    ) => {
      const effGender = opts?.voiceGender ?? latestOptsRef.current.voiceGender ?? voiceGender;
      const effTone = opts?.voiceTone ?? latestOptsRef.current.voiceTone ?? voiceTone;
      const effRate = opts?.speakingRate ?? latestOptsRef.current.speakingRate ?? speakingRate;
      const effDialect = latestOptsRef.current.preferredDialect ?? preferredDialect;
      const clauses = splitSpeechClausesClient(text);
      if (clauses.length === 0) return;
      prepareNewVoiceTurn(opts?.conversationId ?? null, opts?.messageId ?? null);
      unlockAudio();
      const langTag = opts?.langTag || resolveSpeechLangTag(text, effDialect, locale);
      const safeRate = Math.min(1.6, Math.max(0.6, Number(effRate || 1)));
      let cursor = 0;
      clauses.forEach((clause, idx) => {
        const charStart = cursor;
        const charEnd = charStart + clause.length;
        cursor = charEnd + 1;
        queueRef.current.push({
          packet: {
            index: idx,
            text: clause,
            char_start: charStart,
            char_end: charEnd,
            estimated_duration_ms: Math.max(600, Math.round((clause.length * 65) / safeRate)),
            lang_tag: langTag,
            voice_gender: effGender,
            voice_tone: effTone,
            speaking_rate: safeRate,
          },
          conversationId: opts?.conversationId ?? null,
          messageId: opts?.messageId ?? null,
          forceGender: opts?.voiceGender,
          forceTone: opts?.voiceTone,
          forceRate: opts?.speakingRate,
        });
      });
      setQueuedCount(queueRef.current.length);
      void pumpQueue();
    },
    [locale, preferredDialect, prepareNewVoiceTurn, pumpQueue, speakingRate, unlockAudio, voiceGender, voiceTone]
  );

  const bindActiveTurnIds = useCallback(
    (conversationId: string, messageId: string) => {
      activeTurnIdsRef.current = { conversationId, messageId };
      setActiveMessageId(messageId);
      for (const item of queueRef.current) {
        if (!item.conversationId) item.conversationId = conversationId;
        if (!item.messageId) item.messageId = messageId;
      }
      if (deferredBargeInRef.current) {
        const d = deferredBargeInRef.current;
        deferredBargeInRef.current = null;
        void sendBargeInReport(conversationId, messageId, d.spokenCharsCount, d.clauseIndex);
      }
    },
    [sendBargeInReport]
  );

  const stopListening = useCallback(() => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore stop errors
      }
      recognitionRef.current = null;
    }
    if (wavRecorderRef.current) {
      const rec = wavRecorderRef.current;
      wavRecorderRef.current = null;
      try {
        rec.processor.disconnect();
        rec.source.disconnect();
        rec.stream.getTracks().forEach((t) => t.stop());
        void rec.ctx.close().catch(() => undefined);
        if (rec.chunks.length > 0) {
          const wavBuf = encodeMonoPcmWav(rec.chunks, rec.sampleRate);
          rec.onAudioReady(arrayBufferToBase64(wavBuf));
        }
      } catch {
        // ignore recorder cleanup failures
      }
    }
    setIsListening(false);
    setMicMode(null);
    setInterimTranscript('');
  }, []);

  const startWavRecorder = useCallback(
    async (onAudioReady: (wavBase64: string) => void) => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setVoiceError(
          locale === 'ar'
            ? 'المتصفح لا يدعم التقاط الصوت المباشر من الميكروفون.'
            : 'Microphone capture is unavailable in this browser environment.'
        );
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const AudioCtxCtor =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtxCtor) {
          stream.getTracks().forEach((t) => t.stop());
          setVoiceError(locale === 'ar' ? 'محرك الصوت غير متاح.' : 'AudioContext unavailable.');
          return;
        }
        const ctx = new AudioCtxCtor();
        const source = ctx.createMediaStreamSource(stream);
        const processor = ctx.createScriptProcessor(4096, 1, 1);
        const chunks: Float32Array[] = [];
        processor.onaudioprocess = (ev: AudioProcessingEvent) => {
          const input = ev.inputBuffer.getChannelData(0);
          chunks.push(new Float32Array(input));
        };
        source.connect(processor);
        processor.connect(ctx.destination);
        wavRecorderRef.current = {
          stream,
          ctx,
          processor,
          source,
          chunks,
          sampleRate: ctx.sampleRate || 16000,
          onAudioReady,
        };
        setMicMode('WAV_RECORDER');
        setIsListening(true);
        setVoiceError(null);
      } catch {
        setVoiceError(
          locale === 'ar'
            ? 'تعذر الوصول إلى الميكروفون. يرجى منح الصلاحية من إعدادات الجهاز.'
            : 'Microphone permission denied or device unavailable.'
        );
      }
    },
    [locale]
  );

  const startListening = useCallback(
    async (callbacks: {
      onFinalTranscript: (transcript: string) => void;
      onRecordedWavBase64: (wavBase64: string) => void;
    }) => {
      setVoiceError(null);
      unlockAudio();
      if (isSpeaking) {
        await bargeIn();
      }
      if (typeof window === 'undefined') return;

      const win = window as unknown as {
        SpeechRecognition?: new () => SpeechRecognitionLike;
        webkitSpeechRecognition?: new () => SpeechRecognitionLike;
      };
      const RecognitionCtor = win.SpeechRecognition || win.webkitSpeechRecognition;

      if (RecognitionCtor) {
        try {
          const rec = new RecognitionCtor();
          rec.lang = recognitionLangForDialect(preferredDialect, locale);
          rec.interimResults = true;
          rec.continuous = false;
          rec.maxAlternatives = 1;
          let finalAccum = '';

          rec.onresult = (ev: SpeechRecognitionEventLike) => {
            let interim = '';
            for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
              const res = ev.results[i];
              const phrase = res?.[0]?.transcript || '';
              if (res?.isFinal) {
                finalAccum = `${finalAccum} ${phrase}`.trim();
              } else {
                interim += phrase;
              }
            }
            setInterimTranscript(interim.trim() || finalAccum);
          };

          rec.onerror = (ev: { error?: string }) => {
            const code = ev?.error || '';
            recognitionRef.current = null;
            setIsListening(false);
            setMicMode(null);
            if (code === 'not-allowed' || code === 'service-not-allowed') {
              void startWavRecorder(callbacks.onRecordedWavBase64);
            } else if (code !== 'aborted') {
              setVoiceError(
                locale === 'ar'
                  ? `تعذر التعرف الصوتي (${code}). يمكنك التسجيل الصوتي أو الكتابة.`
                  : `Speech recognition error (${code}). You can type or retry audio capture.`
              );
            }
          };

          rec.onend = () => {
            recognitionRef.current = null;
            setIsListening(false);
            setMicMode(null);
            const cleaned = finalAccum.trim();
            setInterimTranscript('');
            if (cleaned) {
              callbacks.onFinalTranscript(cleaned);
            }
          };

          recognitionRef.current = rec;
          setMicMode('SPEECH_API');
          setIsListening(true);
          rec.start();
          return;
        } catch {
          recognitionRef.current = null;
        }
      }

      await startWavRecorder(callbacks.onRecordedWavBase64);
    },
    [bargeIn, isSpeaking, locale, preferredDialect, startWavRecorder, unlockAudio]
  );

  useEffect(() => {
    return () => {
      stopPlaybackSilent();
      stopListening();
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        void audioCtxRef.current.close().catch(() => undefined);
      }
    };
  }, [stopListening, stopPlaybackSilent]);

  return useMemo(
    () => ({
      isSpeaking,
      activeMessageId,
      currentClauseIndex,
      currentClauseText,
      spokenCharsCount,
      queuedCount,
      isListening,
      interimTranscript,
      micMode,
      voiceError,
      lastBargeInNotice,
      setVoiceError,
      setLastBargeInNotice,
      unlockAudio,
      speakText,
      enqueueClause,
      prepareNewVoiceTurn,
      bindActiveTurnIds,
      bargeIn,
      stopPlaybackSilent,
      startListening,
      stopListening,
      startWavRecorder,
    }),
    [
      activeMessageId,
      bargeIn,
      bindActiveTurnIds,
      currentClauseIndex,
      currentClauseText,
      enqueueClause,
      interimTranscript,
      isListening,
      isSpeaking,
      lastBargeInNotice,
      micMode,
      prepareNewVoiceTurn,
      queuedCount,
      speakText,
      spokenCharsCount,
      startListening,
      startWavRecorder,
      stopListening,
      stopPlaybackSilent,
      unlockAudio,
      voiceError,
    ]
  );
}

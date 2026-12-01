'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api';
import type { AgentDialectCode, AgentVoiceClausePacket, PortalRealm } from '@/lib/types';

interface QueuedVoiceItem {
  packet: AgentVoiceClausePacket;
  conversationId: string | null;
  messageId: string | null;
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

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const binary = window.atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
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
  realmOverride?: PortalRealm;
  slugOverride?: string;
}

export function useStreamingVoiceAgent(options: UseStreamingVoiceAgentOptions) {
  const { locale, voiceEnabled, preferredDialect, realmOverride, slugOverride } = options;

  const [isSpeaking, setIsSpeaking] = useState(false);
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
  const activeTimerRef = useRef<number | null>(null);
  const resolveClauseDoneRef = useRef<(() => void) | null>(null);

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
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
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
    queueRef.current = [];
    playingRef.current = false;
    deferredBargeInRef.current = null;
    activeTurnIdsRef.current = { conversationId: null, messageId: null };
    clearTimersAndActiveNodes();
    setQueuedCount(0);
    setIsSpeaking(false);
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
      }

      currentClauseIdxRef.current = packet.index;
      setCurrentClauseIndex(packet.index);
      setCurrentClauseText(packet.text);
      const startChars = Math.max(0, packet.char_start || 0);
      const endChars = Math.max(startChars, packet.char_end || startChars + packet.text.length);
      spokenCharsRef.current = Math.max(spokenCharsRef.current, startChars);
      setSpokenCharsCount(spokenCharsRef.current);

      const estMs = Math.max(350, packet.estimated_duration_ms || packet.text.length * 55);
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

      // Prefer Web Speech API first if no audio_base64 provided; otherwise decode WAV AudioBuffer / <audio>
      const playViaSpeechSynthesis = (): Promise<boolean> =>
        new Promise((resolve) => {
          const synth = typeof window !== 'undefined' ? (window as unknown as { speechSynthesis?: SpeechSynthesis }).speechSynthesis : undefined;
          if (!synth || typeof SpeechSynthesisUtterance === 'undefined') {
            const waitMs = Math.min(2600, Math.max(450, estMs));
            const tid = globalThis.setTimeout(() => resolve(epoch === playbackEpochRef.current), waitMs);
            resolveClauseDoneRef.current = () => {
              globalThis.clearTimeout(tid);
              resolve(false);
            };
            return;
          }
          try {
            const utt = new SpeechSynthesisUtterance(packet.text);
            utt.lang = packet.lang_tag || (locale === 'ar' ? 'ar-YE' : 'en-US');
            utt.rate = Math.min(1.6, Math.max(0.6, Number(packet.speaking_rate || 1)));
            utt.onend = () => resolve(epoch === playbackEpochRef.current);
            utt.onerror = () => resolve(epoch === playbackEpochRef.current);
            resolveClauseDoneRef.current = () => resolve(false);
            synth.speak(utt);
          } catch {
            resolve(epoch === playbackEpochRef.current);
          }
        });

      const playViaHtmlAudio = (b64: string, mime: string): Promise<boolean> =>
        new Promise((resolve) => {
          try {
            const el = new Audio(`data:${mime};base64,${b64}`);
            activeAudioElRef.current = el;
            el.onended = () => {
              activeAudioElRef.current = null;
              resolve(epoch === playbackEpochRef.current);
            };
            el.onerror = () => {
              activeAudioElRef.current = null;
              resolve(false);
            };
            resolveClauseDoneRef.current = () => resolve(false);
            el.play().catch(() => {
              activeAudioElRef.current = null;
              resolve(false);
            });
          } catch {
            resolve(false);
          }
        });

      const playViaAudioContext = async (b64: string): Promise<boolean> => {
        if (typeof window === 'undefined') return false;
        const AudioCtxCtor =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtxCtor) return false;
        try {
          if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
            audioCtxRef.current = new AudioCtxCtor();
          }
          const ctx = audioCtxRef.current;
          if (ctx.state === 'suspended') {
            await ctx.resume().catch(() => undefined);
          }
          const buf = base64ToArrayBuffer(b64);
          const decoded = await ctx.decodeAudioData(buf);
          if (epoch !== playbackEpochRef.current) return false;
          return await new Promise<boolean>((resolve) => {
            const source = ctx.createBufferSource();
            source.buffer = decoded;
            source.connect(ctx.destination);
            activeSourceRef.current = source;
            source.onended = () => {
              activeSourceRef.current = null;
              resolve(epoch === playbackEpochRef.current);
            };
            resolveClauseDoneRef.current = () => resolve(false);
            source.start(0);
          });
        } catch {
          return false;
        }
      };

      let finishedCleanly = false;
      if (packet.audio_base64) {
        finishedCleanly = await playViaAudioContext(packet.audio_base64);
        if (!finishedCleanly && epoch === playbackEpochRef.current) {
          finishedCleanly = await playViaHtmlAudio(packet.audio_base64, packet.audio_mime || 'audio/wav');
        }
      } else {
        finishedCleanly = await playViaSpeechSynthesis();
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
    [locale]
  );

  const pumpQueue = useCallback(async () => {
    if (playingRef.current) return;
    const epoch = playbackEpochRef.current;
    playingRef.current = true;
    setIsSpeaking(true);

    while (queueRef.current.length > 0 && epoch === playbackEpochRef.current) {
      const next = queueRef.current.shift();
      setQueuedCount(queueRef.current.length);
      if (!next) break;
      const ok = await playSinglePacket(next, epoch);
      if (!ok) break;
    }

    if (epoch === playbackEpochRef.current) {
      playingRef.current = false;
      setIsSpeaking(false);
      setCurrentClauseIndex(null);
      setCurrentClauseText('');
      setQueuedCount(0);
    }
  }, [playSinglePacket]);

  const enqueueClause = useCallback(
    (packet: AgentVoiceClausePacket, meta?: { conversationId?: string | null; messageId?: string | null }) => {
      if (!voiceEnabled) return;
      if (meta?.conversationId) activeTurnIdsRef.current.conversationId = meta.conversationId;
      if (meta?.messageId) activeTurnIdsRef.current.messageId = meta.messageId;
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
    (conversationId?: string | null) => {
      playbackEpochRef.current += 1;
      queueRef.current = [];
      playingRef.current = false;
      clearTimersAndActiveNodes();
      deferredBargeInRef.current = null;
      activeTurnIdsRef.current = {
        conversationId: conversationId ?? null,
        messageId: null,
      };
      spokenCharsRef.current = 0;
      currentClauseIdxRef.current = null;
      setSpokenCharsCount(0);
      setCurrentClauseIndex(null);
      setCurrentClauseText('');
      setQueuedCount(0);
      setIsSpeaking(false);
      setLastBargeInNotice(null);
    },
    [clearTimersAndActiveNodes]
  );

  const bindActiveTurnIds = useCallback(
    (conversationId: string, messageId: string) => {
      activeTurnIdsRef.current = { conversationId, messageId };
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
    [bargeIn, isSpeaking, locale, preferredDialect, startWavRecorder]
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
      spokenCharsCount,
      startListening,
      startWavRecorder,
      stopListening,
      stopPlaybackSilent,
      voiceError,
    ]
  );
}

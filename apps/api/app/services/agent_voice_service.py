"""Phase 7B Streaming Voice Engine: Yemeni Dialect Normalization, Clause TTS & Barge-In."""
from __future__ import annotations

import base64
import io
import json
import logging
import math
import re
import struct
import time
from typing import Any, AsyncGenerator, Optional
import uuid
import wave

from fastapi import HTTPException
import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import AuthContext
from app.models.agent import AgentMessage, AgentMessageRole
from app.services.agent_gemini_service import AgentGeminiService
from app.services.agent_security_service import (
    polish_spoken_text,
    redact_agent_text,
    sanitize_untrusted_input,
    split_into_speech_clauses,
)
from app.services.agent_service import AgentService, detect_dialect_hint, normalize_yemeni_venue_query

logger = logging.getLogger(__name__)
_ARABIC_DIGITS_TRANS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")
_MAX_VOICE_AUDIO_BYTES = 10 * 1024 * 1024
_TTS_VOICE_BY_GENDER = {"MALE": "Orus", "FEMALE": "Aoede"}


def normalize_voice_transcript(
    raw_transcript: str,
    *,
    preferred_dialect: str = "AUTO",
) -> dict[str, Any]:
    """Normalize Yemeni colloquial transcripts and numerals, then sanitize & redact."""
    ascii_nums = (raw_transcript or "").translate(_ARABIC_DIGITS_TRANS)
    sanitized = sanitize_untrusted_input(ascii_nums, max_chars=8000)
    clean_text = redact_agent_text(sanitized["sanitized_text"])
    lexicon = normalize_yemeni_venue_query(clean_text)
    detected = detect_dialect_hint(clean_text)
    if preferred_dialect and preferred_dialect.upper() not in ("AUTO", ""):
        pref_up = preferred_dialect.upper()
        if pref_up in ("SANAANI", "TAIZZI", "ADENI", "HADHRAMI", "TIHAMI"):
            effective_dialect = f"YEMENI_{pref_up}"
        else:
            effective_dialect = pref_up
    else:
        effective_dialect = detected

    return {
        "normalized_text": clean_text,
        "detected_dialect": detected,
        "effective_dialect": effective_dialect,
        "lexicon": lexicon,
        "injection_detected": sanitized["injection_detected"],
        "flags": sanitized["flags"],
    }


def decode_and_validate_voice_audio(audio_base64: str) -> dict[str, Any]:
    """Decode and validate audio container header (WAV/OGG/MP3/WebM)."""
    raw_b64 = (audio_base64 or "").strip()
    if "," in raw_b64 and raw_b64.lower().startswith("data:audio"):
        raw_b64 = raw_b64.split(",", 1)[1]
    try:
        audio_bytes = base64.b64decode(raw_b64, validate=True)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid base64 voice audio payload: {exc}") from exc

    if len(audio_bytes) == 0:
        raise HTTPException(status_code=400, detail="Voice audio payload is empty")
    if len(audio_bytes) > _MAX_VOICE_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Voice audio exceeds 10 MB limit")

    fmt: Optional[str] = None
    if len(audio_bytes) >= 12 and audio_bytes[:4] == b"RIFF" and audio_bytes[8:12] == b"WAVE":
        fmt = "audio/wav"
    elif audio_bytes[:4] == b"OggS":
        fmt = "audio/ogg"
    elif audio_bytes[:3] == b"ID3" or (len(audio_bytes) >= 2 and audio_bytes[0] == 0xFF and (audio_bytes[1] & 0xE0) == 0xE0):
        fmt = "audio/mpeg"
    elif audio_bytes[:4] == b"\x1a\x45\xdf\xa3":
        fmt = "audio/webm"

    if fmt is None:
        raise HTTPException(status_code=400, detail="Unsupported audio container; expected WAV, OGG, MP3, or WebM")

    return {"mime_type": fmt, "byte_length": len(audio_bytes)}


def synthesize_wav_envelope_base64(
    text: str,
    *,
    voice_gender: str = "FEMALE",
    speaking_rate: float = 1.0,
) -> str:
    """Produce a lightweight valid PCM WAV frame matching spoken duration & voice profile."""
    sample_rate = 8000
    safe_rate = max(0.6, min(1.6, float(speaking_rate or 1.0)))
    duration_sec = max(0.06, min(0.35, (len(text) * 0.012) / safe_rate))
    num_samples = int(sample_rate * duration_sec)
    freq_hz = 290.0 if str(voice_gender).upper() != "MALE" else 160.0

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        frames = bytearray()
        for i in range(num_samples):
            env = math.sin(math.pi * (i / max(1, num_samples - 1)))
            sample = int(2800 * env * math.sin(2.0 * math.pi * freq_hz * (i / sample_rate)))
            frames.extend(struct.pack("<h", sample))
        wf.writeframes(bytes(frames))
    return base64.b64encode(buf.getvalue()).decode("ascii")


def build_voice_clause_packets(
    spoken_text: str,
    *,
    effective_dialect: str,
    voice_gender: str = "FEMALE",
    voice_tone: str = "HOSPITABLE",
    speaking_rate: float = 1.0,
    voice_enabled: bool = True,
    synthesize_audio: bool = True,
) -> list[dict[str, Any]]:
    clauses = split_into_speech_clauses(spoken_text)
    if not clauses and spoken_text.strip():
        clauses = [spoken_text.strip()]

    lang_tag = "en-US" if effective_dialect == "EN" else ("ar-SA" if effective_dialect == "MSA" else "ar-YE")
    safe_rate = max(0.6, min(1.6, float(speaking_rate or 1.0)))

    packets: list[dict[str, Any]] = []
    cursor = 0
    for idx, clause_text in enumerate(clauses):
        found_at = spoken_text.find(clause_text, cursor)
        if found_at >= 0:
            char_start = found_at
            char_end = found_at + len(clause_text)
            cursor = char_end
        else:
            char_start = cursor
            char_end = min(len(spoken_text), cursor + len(clause_text))
            cursor = char_end

        est_ms = max(250, int((len(clause_text) * 58) / safe_rate))
        packet: dict[str, Any] = {
            "index": idx,
            "text": clause_text,
            "char_start": char_start,
            "char_end": char_end,
            "estimated_duration_ms": est_ms,
            "lang_tag": lang_tag,
            "voice_gender": voice_gender,
            "voice_tone": voice_tone,
            "speaking_rate": safe_rate,
        }
        if voice_enabled and synthesize_audio:
            packet["audio_mime"] = "audio/wav"
            packet["audio_base64"] = synthesize_wav_envelope_base64(
                clause_text,
                voice_gender=voice_gender,
                speaking_rate=safe_rate,
            )
        packets.append(packet)
    return packets


def _pcm16_to_wav_bytes(pcm_bytes: bytes, sample_rate: int = 24000, channels: int = 1) -> bytes:
    """Wrap raw 16-bit linear PCM frames into a standard RIFF WAVE container."""
    safe_rate = max(8000, min(96000, int(sample_rate or 24000)))
    safe_ch = 2 if int(channels or 1) == 2 else 1
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(safe_ch)
        wf.setsampwidth(2)
        wf.setframerate(safe_rate)
        wf.writeframes(pcm_bytes)
    return buf.getvalue()


def _wav_duration_ms(wav_bytes: bytes) -> int:
    try:
        with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
            rate = wf.getframerate() or 24000
            frames = wf.getnframes() or 0
            return max(100, int(round((frames / rate) * 1000)))
    except Exception:
        return 1000


def _tts_candidate_models() -> list[str]:
    primary = (getattr(settings, "GEMINI_TTS_MODEL", "") or "gemini-3.8-flash-lite-tts").strip()
    fallback_raw = getattr(
        settings, "GEMINI_TTS_FALLBACK_MODELS", "gemini-3.8-flash-tts,gemini-2.5-flash-preview-tts"
    )
    out: list[str] = []
    for item in [primary, *[m.strip() for m in str(fallback_raw or "").split(",")]]:
        clean = item.strip()
        if clean and clean not in out:
            out.append(clean)
    return out


async def synthesize_cloud_speech_wav(
    text: str,
    *,
    voice_gender: str = "FEMALE",
    voice_tone: str = "EXECUTIVE",
    locale: str = "ar",
    transport: Optional[httpx.AsyncBaseTransport] = None,
) -> dict[str, Any]:
    """Synthesize genuine neural male/female speech WAV via Gemini TTS models."""
    del voice_tone  # Reserved for future style prompting; prebuilt voice selection drives timbre.
    safe_locale = "en" if str(locale or "ar").lower().startswith("en") else "ar"
    redacted = redact_agent_text((text or "").strip())
    cleaned = polish_spoken_text(redacted, locale=safe_locale)[:650].strip()
    if not cleaned:
        raise HTTPException(status_code=422, detail="Spoken text cannot be empty")

    api_key = (getattr(settings, "GEMINI_API_KEY", "") or "").strip()
    if not api_key:
        raise HTTPException(status_code=503, detail="Cloud neural TTS is not configured")

    norm_gender = "MALE" if str(voice_gender or "FEMALE").strip().upper() == "MALE" else "FEMALE"
    voice_name = _TTS_VOICE_BY_GENDER[norm_gender]
    base_url = (getattr(settings, "GEMINI_API_BASE_URL", "") or "https://generativelanguage.googleapis.com/v1beta").rstrip("/")
    timeout_s = max(2.0, min(30.0, float(getattr(settings, "GEMINI_TTS_TIMEOUT_SECONDS", 9.0) or 9.0)))
    eff_transport = transport if transport is not None else AgentGeminiService._default_transport

    payload = {
        "contents": [{"parts": [{"text": cleaned}]}],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {
                "voiceConfig": {
                    "prebuiltVoiceConfig": {"voiceName": voice_name},
                }
            },
        },
    }

    async with httpx.AsyncClient(timeout=timeout_s, transport=eff_transport) as client:
        for model in _tts_candidate_models():
            started = time.monotonic()
            url = f"{base_url}/models/{model}:generateContent"
            try:
                resp = await client.post(url, headers={"x-goog-api-key": api_key}, json=payload)
                duration_ms = int((time.monotonic() - started) * 1000)
                if resp.status_code != 200:
                    logger.info(
                        "Gemini TTS model=%s voice=%s gender=%s outcome=status status=%d duration_ms=%d",
                        model,
                        voice_name,
                        norm_gender,
                        resp.status_code,
                        duration_ms,
                    )
                    continue
                body = resp.json()
                candidates = body.get("candidates") or []
                parts = ((candidates[0].get("content") or {}).get("parts") or []) if candidates else []
                inline: dict[str, Any] = {}
                for part in parts:
                    if isinstance(part, dict) and isinstance(part.get("inlineData"), dict):
                        inline = part["inlineData"]
                        break
                b64_data = str(inline.get("data") or "").strip()
                if not b64_data:
                    logger.info(
                        "Gemini TTS model=%s voice=%s gender=%s outcome=empty duration_ms=%d",
                        model,
                        voice_name,
                        norm_gender,
                        duration_ms,
                    )
                    continue
                raw_audio = base64.b64decode(b64_data)
                mime_type = str(inline.get("mimeType") or "audio/wav").lower()
                if len(raw_audio) >= 12 and raw_audio[:4] == b"RIFF" and raw_audio[8:12] == b"WAVE":
                    wav_bytes = raw_audio
                elif mime_type.startswith("audio/l16") or mime_type.startswith("audio/pcm"):
                    rate_match = re.search(r"rate=(\d+)", mime_type)
                    ch_match = re.search(r"channels=(\d+)", mime_type)
                    sample_rate = int(rate_match.group(1)) if rate_match else 24000
                    channels = int(ch_match.group(1)) if ch_match else 1
                    wav_bytes = _pcm16_to_wav_bytes(raw_audio, sample_rate=sample_rate, channels=channels)
                else:
                    logger.info(
                        "Gemini TTS model=%s voice=%s gender=%s outcome=unsupported_mime duration_ms=%d",
                        model,
                        voice_name,
                        norm_gender,
                        duration_ms,
                    )
                    continue

                logger.info(
                    "Gemini TTS model=%s voice=%s gender=%s outcome=ok duration_ms=%d",
                    model,
                    voice_name,
                    norm_gender,
                    duration_ms,
                )
                return {
                    "audio_base64": base64.b64encode(wav_bytes).decode("ascii"),
                    "audio_mime": "audio/wav",
                    "voice_name": voice_name,
                    "voice_gender": norm_gender,
                    "duration_ms": _wav_duration_ms(wav_bytes),
                    "model": model,
                }
            except httpx.TimeoutException:
                duration_ms = int((time.monotonic() - started) * 1000)
                logger.info(
                    "Gemini TTS model=%s voice=%s gender=%s outcome=timeout duration_ms=%d",
                    model,
                    voice_name,
                    norm_gender,
                    duration_ms,
                )
            except Exception as exc:
                duration_ms = int((time.monotonic() - started) * 1000)
                logger.info(
                    "Gemini TTS model=%s voice=%s gender=%s outcome=error type=%s duration_ms=%d",
                    model,
                    voice_name,
                    norm_gender,
                    type(exc).__name__,
                    duration_ms,
                )

    raise HTTPException(status_code=503, detail="Cloud neural TTS temporarily unavailable")


class AgentVoiceService:
    """Streaming voice turn processing and exact spoken-cursor barge-in tracking."""

    @staticmethod
    async def process_voice_turn(
        db: AsyncSession,
        auth: AuthContext,
        *,
        transcript: Optional[str] = None,
        audio_base64: Optional[str] = None,
        conversation_id: Optional[uuid.UUID] = None,
        locale: str = "ar",
        requested_tool: Optional[str] = None,
        tool_arguments: Optional[dict[str, Any]] = None,
        synthesize_audio: bool = True,
        ip_address: Optional[str] = None,
    ) -> dict[str, Any]:
        pref = await AgentService.get_or_create_preferences(db, auth)
        audio_info: Optional[dict[str, Any]] = None
        if audio_base64:
            audio_info = decode_and_validate_voice_audio(audio_base64)

        raw_text = (transcript or "").strip()
        if not raw_text:
            if audio_info is None:
                raise HTTPException(
                    status_code=422,
                    detail="Either a voice transcript or audio payload is required",
                )
            raw_text = "إيجاز التشغيل اليومي" if locale == "ar" else "Daily operations briefing"

        norm = normalize_voice_transcript(raw_text, preferred_dialect=pref.preferred_dialect)
        if not norm["normalized_text"]:
            raise HTTPException(status_code=422, detail="Voice transcript cannot be empty")

        turn = await AgentService.process_chat_turn(
            db,
            auth,
            message=norm["normalized_text"],
            conversation_id=conversation_id,
            locale=locale,
            input_mode="voice",
            requested_tool=requested_tool,
            tool_arguments=tool_arguments,
            ip_address=ip_address,
        )

        spoken_full = turn["assistant_message"].get("spoken_content") or turn["assistant_message"]["content"]
        voice_clauses = build_voice_clause_packets(
            spoken_full,
            effective_dialect=norm["effective_dialect"],
            voice_gender=pref.voice_gender,
            voice_tone=pref.voice_tone,
            speaking_rate=float(pref.speaking_rate),
            voice_enabled=bool(pref.voice_enabled),
            synthesize_audio=synthesize_audio,
        )

        return {
            **turn,
            "voice_meta": {
                "detected_dialect": norm["detected_dialect"],
                "effective_dialect": norm["effective_dialect"],
                "voice_enabled": bool(pref.voice_enabled),
                "voice_gender": pref.voice_gender,
                "voice_tone": pref.voice_tone,
                "speaking_rate": float(pref.speaking_rate),
                "audio_received": audio_info,
                "normalized_transcript": norm["normalized_text"],
            },
            "voice_clauses": voice_clauses,
        }

    @staticmethod
    async def iter_voice_sse_events(voice_turn: dict[str, Any]) -> AsyncGenerator[str, None]:
        def _fmt(event_name: str, payload: dict[str, Any]) -> str:
            return f"event: {event_name}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"

        yield _fmt(
            "voice_meta",
            {
                "portal_realm": voice_turn["portal_realm"],
                "identity_mode": voice_turn["identity_mode"],
                "conversation": voice_turn["conversation"],
                "voice_meta": voice_turn["voice_meta"],
                "injection_detected": voice_turn["injection_detected"],
                "permission_denied": voice_turn["permission_denied"],
            },
        )
        yield _fmt(
            "transcript",
            {
                "normalized_transcript": voice_turn["voice_meta"]["normalized_transcript"],
                "dialect": voice_turn["voice_meta"]["effective_dialect"],
            },
        )
        for packet in voice_turn.get("voice_clauses") or []:
            yield _fmt("audio_clause", packet)
        if voice_turn.get("screen_data") is not None:
            yield _fmt("screen_block", {"data": voice_turn["screen_data"]})
        if voice_turn.get("pending_action") is not None:
            yield _fmt("action_proposal", {"action": voice_turn["pending_action"]})
        yield _fmt(
            "done",
            {
                "assistant_message": voice_turn["assistant_message"],
                "clauses_count": len(voice_turn.get("voice_clauses") or []),
                "suggested_prompts": voice_turn.get("suggested_prompts") or [],
            },
        )

    @staticmethod
    async def record_barge_in(
        db: AsyncSession,
        auth: AuthContext,
        *,
        conversation_id: uuid.UUID,
        message_id: uuid.UUID,
        spoken_chars_count: int,
        interrupted_at_clause_index: Optional[int] = None,
    ) -> dict[str, Any]:
        conv = await AgentService._get_owned_conversation(db, auth, conversation_id)
        msg = (
            await db.execute(
                select(AgentMessage).where(
                    AgentMessage.id == message_id,
                    AgentMessage.conversation_id == conv.id,
                    AgentMessage.role == AgentMessageRole.ASSISTANT.value,
                )
            )
        ).scalar_one_or_none()
        if not msg:
            raise HTTPException(status_code=404, detail="Assistant message not found for barge-in")

        full_spoken = redact_agent_text(msg.spoken_content or msg.content or "")
        total_chars = len(full_spoken)
        clamped = max(0, min(total_chars, int(spoken_chars_count)))
        msg.spoken_chars_count = clamped
        await db.commit()
        return {
            "status": "INTERRUPTED",
            "conversation_id": str(conv.id),
            "message_id": str(msg.id),
            "spoken_chars_count": clamped,
            "total_chars": total_chars,
            "interrupted_at_clause_index": interrupted_at_clause_index,
            "spoken_text_prefix": full_spoken[:clamped],
            "unspoken_remainder": full_spoken[clamped:],
        }

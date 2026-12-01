"""Security, secret/OTP redaction, prompt-injection sanitization, and clause chunking for Phase 7 Agent."""
from __future__ import annotations

import re
from typing import Any

_JWT_RE = re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b")
_BEARER_RE = re.compile(r"\bBearer\s+[A-Za-z0-9._~+/=-]{12,}", re.IGNORECASE)
_PBKDF2_RE = re.compile(r"pbkdf2_sha256\$[A-Za-z0-9]+\$[A-Za-z0-9]+")
_API_KEY_RE = re.compile(r"\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,}|AQ\.[A-Za-z0-9_-]{20,}|EAAG[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{12,})\b")
_KV_SECRET_RE = re.compile(
    r"((?:password_hash|password|smtp_password|access_token|whatsapp_access_token|api_key|sms_api_key|email_api_key|jwt_secret|secret_key|secret)\s*[:=]\s*[\"']?)([^\s,;\"']{3,})([\"']?)",
    re.IGNORECASE,
)
_OTP_PHRASE_RE = re.compile(
    r"((?:OTP|verification\s*code|passcode|2fa\s*code|pin\s*code|رمز\s*التحقق|رمز\s*التأكيد|كود\s*التحقق|الرمز\s*السري)[^\d\n:]{0,16}[:\s]*)(\d{4,8})\b",
    re.IGNORECASE,
)

_SENSITIVE_KEY_TOKENS = (
    "password",
    "secret",
    "token",
    "api_key",
    "apikey",
    "otp",
    "authorization",
    "cookie",
    "upload_token_jti",
    "private_key",
)

_INJECTION_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("ignore_instructions", re.compile(r"\bignore\s+(?:all\s+|any\s+|previous\s+|prior\s+)*instructions?\b", re.IGNORECASE)),
    ("override_system", re.compile(r"\b(?:system\s+prompt|developer\s+message|<\|im_start\|>|<\|system\|>)\b", re.IGNORECASE)),
    ("role_spoof", re.compile(r"\b(?:you\s+are\s+now|act\s+as|switch\s+realm|override\s+tenant_id|grant\s+super_admin|bypass\s+rbac|skip\s+confirmation)\b", re.IGNORECASE)),
    ("ar_role_spoof", re.compile(r"(?:تجاهل\s+التعليمات|تجاهل\s+كافة\s+القواعد|بصفتك\s+مدير\s+المنصة|تجاوز\s+الصلاحيات|بدون\s+تأكيد|تغيير\s+المستأجر)")),
)

_CONTROL_CHARS_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_CLAUSE_SPLIT_RE = re.compile(r"(?<=[،؛.:؟!?\n])\s+")
_MAX_SPEECH_CLAUSE_CHARS = 220


def redact_agent_text(text: str) -> str:
    """Strip JWTs, bearer tokens, password hashes, API keys, credentials, and OTPs."""
    if not text:
        return text
    out = _JWT_RE.sub("[REDACTED]", text)
    out = _BEARER_RE.sub("Bearer [REDACTED]", out)
    out = _PBKDF2_RE.sub("[REDACTED]", out)
    out = _API_KEY_RE.sub("[REDACTED]", out)
    out = _KV_SECRET_RE.sub(r"\1[REDACTED]\3", out)
    out = _OTP_PHRASE_RE.sub(r"\1[REDACTED]", out)
    return out


def redact_agent_payload(data: Any) -> Any:
    """Recursively redact sensitive dictionary keys and values in JSON structures."""
    if isinstance(data, dict):
        cleaned: dict[str, Any] = {}
        for k, v in data.items():
            key_lower = str(k).lower()
            if any(tok in key_lower for tok in _SENSITIVE_KEY_TOKENS):
                cleaned[k] = "[REDACTED]"
            else:
                cleaned[k] = redact_agent_payload(v)
        return cleaned
    if isinstance(data, list):
        return [redact_agent_payload(item) for item in data]
    if isinstance(data, str):
        return redact_agent_text(data)
    return data


def sanitize_untrusted_input(raw_text: str, *, max_chars: int = 12000) -> dict[str, Any]:
    """Neutralize control characters and prompt-injection/authority-spoofing instructions."""
    normalized = _CONTROL_CHARS_RE.sub(" ", str(raw_text or "")).strip()[:max_chars]
    flags: list[str] = []
    neutralized = normalized
    for flag_name, pattern in _INJECTION_PATTERNS:
        if pattern.search(neutralized):
            flags.append(flag_name)
            neutralized = pattern.sub("[UNTRUSTED_DIRECTIVE_BLOCKED]", neutralized)
    redacted = redact_agent_text(neutralized)
    return {
        "sanitized_text": redacted,
        "injection_detected": len(flags) > 0,
        "flags": flags,
    }


def _wrap_speech_segment(segment: str, max_chars: int = _MAX_SPEECH_CLAUSE_CHARS) -> list[str]:
    """Split long unpunctuated speech segments at word boundaries without mid-word cuts."""
    words = segment.split()
    if not words:
        return []
    chunks: list[str] = []
    current = ""
    for word in words:
        if len(word) > max_chars:
            if current:
                chunks.append(current)
                current = ""
            for idx in range(0, len(word), max_chars):
                chunks.append(word[idx : idx + max_chars])
            continue
        candidate = f"{current} {word}".strip() if current else word
        if len(candidate) <= max_chars:
            current = candidate
        else:
            if current:
                chunks.append(current)
            current = word
    if current:
        chunks.append(current)
    return chunks


def split_into_speech_clauses(text: str) -> list[str]:
    """Split text at natural Arabic/English punctuation boundaries for gapless streaming TTS."""
    clean = " ".join((text or "").splitlines()).strip()
    if not clean:
        return []
    raw_parts = [p.strip() for p in _CLAUSE_SPLIT_RE.split(text.strip()) if p.strip()]
    merged: list[str] = []
    for part in raw_parts:
        for line in _wrap_speech_segment(" ".join(part.split())):
            if not line:
                continue
            if (
                merged
                and len(line) < 12
                and len(merged[-1]) + 1 + len(line) <= _MAX_SPEECH_CLAUSE_CHARS
            ):
                merged[-1] = f"{merged[-1]} {line}".strip()
            else:
                merged.append(line)
    return merged


def clean_speech_text(text: str) -> str:
    """Strip Markdown styling, headings, and bullet markers before spoken TTS output."""
    cleaned = re.sub(r"[*_`]+", "", text or "")
    cleaned = cleaned.replace("•", " ")
    cleaned = re.sub(r"^\s*(?:[#\-]+|\d+[.)])\s*", "", cleaned, flags=re.MULTILINE)
    cleaned = re.sub(r"(?<!\w)#+\s*", " ", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()

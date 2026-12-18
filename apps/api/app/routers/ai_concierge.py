import base64
import io
import json
import os
import re
import urllib.request
import wave
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

router = APIRouter()

_ACCENT_STYLES: dict[str, dict[str, str]] = {
    "msa": {
        "chat_hint": "Use warm, clear, modern Arabic (فصحى معاصرة ودودة) when replying in Arabic.",
        "tts_style": "Speak the following text in a warm, natural, clear Modern Standard Arabic hospitality concierge voice:",
    },
    "ye-sanaani": {
        "chat_hint": "When replying in Arabic, naturally weave in light, warm, business-appropriate Sana'ani Yemeni phrasing (e.g., حياك الله، أبشر، تمام، مافيش مشكلة) while keeping venue and booking details crystal clear.",
        "tts_style": "Speak the following text naturally in a warm, friendly Yemeni Sana'ani Arabic tone (اللهجة الصنعانية الودودة):",
    },
    "ye-adeni": {
        "chat_hint": "When replying in Arabic, naturally weave in light, friendly, business-appropriate Adeni Yemeni phrasing (e.g., أهلاً بك، ولا يهمك، عال العال، حاضر) while keeping event details clear.",
        "tts_style": "Speak the following text naturally in a warm, breezy, friendly Yemeni Adeni Arabic tone (اللهجة العدنية اللطيفة):",
    },
    "ye-hadhrami": {
        "chat_hint": "When replying in Arabic, naturally weave in light, warm, courteous Hadhrami Yemeni phrasing (e.g., حياك الله، على راسي، أبشر بالخير، طيب) while keeping all venue details clear.",
        "tts_style": "Speak the following text naturally in a warm, courteous, calm Yemeni Hadhrami Arabic tone (اللهجة الحضرمية الهادئة):",
    },
    "ye-taizzi": {
        "chat_hint": "When replying in Arabic, naturally weave in light, approachable, business-appropriate Ta'izzi Yemeni phrasing (e.g., أهلاً وسهلاً، تمام، من عيوني، خطوة بخطوة) while keeping all details clear.",
        "tts_style": "Speak the following text naturally in a warm, clear, approachable Yemeni Ta'izzi Arabic tone (اللهجة التعزية الواضحة):",
    },
}


def _strip_md(text: str) -> str:
    cleaned = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text or "")
    cleaned = re.sub(r"[*_`#]+", " ", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()[:950]


def _pcm_to_wav(pcm: bytes, sample_rate: int = 24000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm)
    return buf.getvalue()


def _default_followups(accent: str) -> list[dict[str, str]]:
    return [
        {
            "labelEn": "Hall availability & booking",
            "labelAr": "حجز القاعات والتواريخ",
            "promptEn": "How do I check hall availability, packages, and reserve a date on EventLedger?",
            "promptAr": "كيف أتحقق من توفر القاعة والباقات وحجز موعد عبر إيفنت ليدجر؟",
        },
        {
            "labelEn": "Venue ERP & guest clearance",
            "labelAr": "نظام القاعات وبوابة الضيوف",
            "promptEn": "Explain how EventLedger handles venue contracts, catering add-ons, and gate clearance.",
            "promptAr": "اشرح لي كيف يدير إيفنت ليدجر عقود القاعات وخدمات الضيافة وبوابة دخول الضيوف.",
        },
        (
            {
                "labelEn": "Ask in Yemeni Arabic",
                "labelAr": "تحدث باللهجة اليمنية",
                "promptEn": "كلّمني باللهجة اليمنية واشرح لي كيف أرتب حجز قاعة أفراح أو مؤتمر عبر إيفنت ليدجر.",
                "promptAr": "كلّمني باللهجة اليمنية واشرح لي كيف أرتب حجز قاعة أفراح أو مؤتمر عبر إيفنت ليدجر.",
            }
            if accent == "msa"
            else {
                "labelEn": "Packages & client portal",
                "labelAr": "الباقات وبوابة العملاء",
                "promptEn": "What can couples or corporate clients manage inside the EventLedger client portal?",
                "promptAr": "ماذا يستطيع العميل متابعته داخل بوابة العملاء التفاعلية في إيفنت ليدجر؟",
            }
        ),
    ]


def _fallback_reply(user_text: str, is_ar: bool, accent: str, turn_count: int) -> dict[str, Any]:
    lower = (user_text or "").lower()
    if any(k in lower for k in ("book", "date", "hall", "venue", "wedding", "conference", "حجز", "قاع", "فرح", "زفاف", "مؤتمر", "تاريخ")):
        reply = (
            "تسهّل منصة **إيفنت ليدجر (EventLedger)** تنظيم وحجز قاعات الأفراح والمؤتمرات:\n\n"
            "- **تقويم التوفر الفوري:** استعراض التواريخ المتاحة والفترات (صباحية/مسائية) لكل قاعة.\n"
            "- **باقات الضيافة والخدمات:** تخصيص سعة الضيوف، البوفيه، الصوتيات، والتصوير.\n"
            "- **بوابة العميل والعقود:** متابعة الدفعات، الجدول الزمني، وإذن دخول الضيوف.\n\n"
            "*تنبيه: هذه معلومات إرشادية فقط — يتم تأكيد التوفر النهائي والعقود والأسعار مباشرة عبر إدارة القاعة.*"
            if is_ar
            else "**EventLedger** makes planning weddings, venues, and conferences seamless:\n\n"
            "- **Live Availability Calendar:** Check open dates and time slots per hall.\n"
            "- **Tailored Packages & Add-Ons:** Configure guest capacity, catering, AV, and décor.\n"
            "- **Interactive Client Portal:** Track deposits, schedules, and guest gate clearance.\n\n"
            "*Note: Informational booking guidance only — final availability, contracts, and pricing are confirmed directly by the venue.*"
        )
        return {"reply": reply, "speechFriendlyReply": _strip_md(reply), "followUpChips": _default_followups(accent)}

    if turn_count > 0:
        reply = (
            f"فهمت سؤالك حول **{user_text[:60]}**.\n\nيمكنني مساعدتك داخل **EventLedger** في **حجز القاعات والمؤتمرات**، أو **باقات الضيافة والعقود**، أو **بوابة الضيوف والنظام المالي للقاعات**. أخبرني بنوع المناسبة أو عدد الضيوف التقريبي لأرشدك بدقة."
            if is_ar
            else f"Got it — regarding **{user_text[:60]}**, I can guide you on **hall availability & booking**, **event packages & catering**, or **venue ERP & guest gate clearance** in **EventLedger**. What type of event or venue workflow are you planning?"
        )
        return {"reply": reply, "speechFriendlyReply": _strip_md(reply), "followUpChips": _default_followups(accent)}

    greet = "حياك الله يا غالي! أهلاً بك في المساعد الذكي لمنصة **إيفنت ليدجر (EventLedger)**." if accent != "msa" else "أهلاً بك! أنا المساعد الذكي لمنصة **إيفنت ليدجر (EventLedger)** لإدارة القاعات والفعاليات."
    reply = (
        f"{greet}\n\nأقدر أساعدك في:\n- **التحقق من القاعات والباقات** للأفراح والمؤتمرات\n- **إدارة الفعاليات والعقود** وبوابة دخول الضيوف\n- **بوابة العملاء التفاعلية** والنظام المالي للقاعات\n\nكيف أقدر أخدمك اليوم؟"
        if is_ar
        else "Hi there! I'm the **EventLedger** AI Concierge for wedding halls, venues & conferences.\n\nI can help with:\n- **Hall availability & event packages** for weddings and conferences\n- **Venue ERP, contracts & catering schedules**\n- **Guest gate clearance** and interactive client portals\n\nWhat event or venue question can I help with today?"
    )
    return {"reply": reply, "speechFriendlyReply": _strip_md(reply), "followUpChips": _default_followups(accent)}


@router.post("/api/ai/concierge-chat")
async def eventledger_concierge_chat(request: Request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}

    raw_history = body.get("history") if isinstance(body.get("history"), list) else []
    message = str(body.get("message") or "").strip()[:2500]
    ui_lang = "en" if body.get("uiLang") == "en" else "ar"
    accent = str(body.get("voiceAccent") or "msa")
    if accent not in _ACCENT_STYLES:
        accent = "msa"
    slang_hint = str(body.get("slangHint") or "").strip()[:400]

    has_ar = any(0x0600 <= ord(c) <= 0x06FF for c in message)
    has_en = any("a" <= c.lower() <= "z" for c in message)
    is_ar = True if has_ar else (False if has_en else ui_lang == "ar")

    api_key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    if not api_key:
        return _fallback_reply(message or "hello", is_ar, accent, len(raw_history))

    accent_guide = f"{_ACCENT_STYLES[accent]['chat_hint']} {slang_hint}".strip()
    system_prompt = f"""You are the warm, intelligent, human-like AI Concierge for **EventLedger (events-ye.services)** — a cloud enterprise ERP & interactive client portal for **Wedding Halls, Event Venues, Conferences, Catering & Packages, Guest Gate Clearance, Contracts, and Financial Ledgers**.

=== RULES ===
1. Be genuinely helpful, warm, concise, and conversational (Gemini-style).
2. NEVER repeat a canned welcome greeting mid-conversation. Use full conversation history to answer follow-ups naturally.
3. Format replies cleanly with short paragraphs, **bold** highlights, and 2–4 concise bullets (`- ...`).
4. Language & Dialect: Reply in the user's language (Arabic or English). {accent_guide}
5. Domain Safety Guardrail: Provide informational event & venue guidance only. Never guarantee live date availability, binding contract terms, or final venue pricing; remind users that final availability, contracts, and pricing are confirmed directly by the venue.
6. Return ONLY valid JSON matching:
{{
  "reply": "Markdown-formatted natural response",
  "speechFriendlyReply": "Plain-text spoken version without markdown symbols",
  "followUpChips": [
    {{"labelEn": "2-5 word chip", "labelAr": "نص مختصر", "promptEn": "Follow-up in English", "promptAr": "سؤال متابعة بالعربية"}}
  ]
}}"""

    contents: list[dict[str, Any]] = []
    for turn in raw_history[-12:]:
        if not isinstance(turn, dict):
            continue
        txt = str(turn.get("text") or turn.get("content") or "").strip()[:1500]
        if not txt:
            continue
        role = "model" if turn.get("role") in ("assistant", "model") else "user"
        if contents and contents[-1]["role"] == role:
            contents[-1]["parts"].append({"text": txt})
        else:
            contents.append({"role": role, "parts": [{"text": txt}]})
    if contents and contents[0]["role"] == "model":
        contents = contents[1:]

    current_parts: list[dict[str, Any]] = [
        {"text": message or ("يرجى تحليل الملف المرفق." if is_ar else "Please analyze the attached file.")}
    ]
    for att in (body.get("attachments") if isinstance(body.get("attachments"), list) else [])[:2]:
        if not isinstance(att, dict):
            continue
        data_url = str(att.get("dataUrl") or "")
        m = re.match(r"^data:(image/(?:jpeg|png|webp)|application/pdf);base64,(.+)$", data_url, flags=re.DOTALL)
        if m and len(m.group(2)) < 7_000_000:
            current_parts.append({"inlineData": {"mimeType": m.group(1), "data": m.group(2).strip()}})

    if contents and contents[-1]["role"] == "user":
        contents[-1]["parts"].extend(current_parts)
    else:
        contents.append({"role": "user", "parts": current_parts})

    payload_bytes = json.dumps(
        {
            "systemInstruction": {"parts": [{"text": system_prompt}]},
            "contents": contents,
            "generationConfig": {"responseMimeType": "application/json", "temperature": 0.65, "maxOutputTokens": 850},
        },
        ensure_ascii=False,
    ).encode("utf-8")

    for model in ("gemini-3.8-flash", "gemini-3.5-flash-lite"):
        try:
            req = urllib.request.Request(
                f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}",
                data=payload_bytes,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
                raw = json.loads(resp.read().decode("utf-8"))
            parts = raw.get("candidates", [{}])[0].get("content", {}).get("parts", [])
            raw_text = "".join(str(p.get("text") or "") for p in parts if isinstance(p, dict)).strip()
            if not raw_text:
                continue
            if raw_text.startswith("```"):
                raw_text = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_text, flags=re.DOTALL).strip()
            parsed = json.loads(raw_text)
            if isinstance(parsed, dict) and isinstance(parsed.get("reply"), str) and parsed["reply"].strip():
                chips = [
                    c
                    for c in (parsed.get("followUpChips") if isinstance(parsed.get("followUpChips"), list) else [])[:3]
                    if isinstance(c, dict) and (c.get("labelEn") or c.get("labelAr"))
                ]
                return {
                    "reply": parsed["reply"].strip(),
                    "speechFriendlyReply": str(parsed.get("speechFriendlyReply") or "").strip() or _strip_md(parsed["reply"]),
                    "followUpChips": chips if len(chips) >= 2 else _default_followups(accent),
                }
        except Exception:
            continue

    return _fallback_reply(message or "hello", is_ar, accent, len(raw_history))


@router.post("/api/ai/concierge-tts")
async def eventledger_concierge_tts(request: Request):
    api_key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    if not api_key:
        return JSONResponse(status_code=503, content={"error": "Neural TTS not configured."})

    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}

    text = _strip_md(str(body.get("text") or ""))
    if not text:
        return JSONResponse(status_code=400, content={"error": "Text is required."})

    voice = str(body.get("voice") or "Kore")
    if voice not in ("Kore", "Zephyr", "Puck", "Charon", "Fenrir"):
        voice = "Kore"
    accent = str(body.get("accent") or "msa")
    if accent not in _ACCENT_STYLES:
        accent = "msa"
    has_ar = any(0x0600 <= ord(c) <= 0x06FF for c in text)
    locale = str(body.get("locale") or ("ar-YE" if (has_ar and accent != "msa") else ("ar-SA" if has_ar else "en-US")))
    style = _ACCENT_STYLES[accent]["tts_style"] if has_ar else "Speak the following text in a warm, natural, conversational English hospitality concierge voice:"

    tts_payload = json.dumps(
        {
            "contents": [{"parts": [{"text": f"{style}\n\n{text}"}]}],
            "generationConfig": {
                "responseModalities": ["AUDIO"],
                "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice}}},
            },
        },
        ensure_ascii=False,
    ).encode("utf-8")

    try:
        req = urllib.request.Request(
            f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key={api_key}",
            data=tts_payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = json.loads(resp.read().decode("utf-8"))
        parts = raw.get("candidates", [{}])[0].get("content", {}).get("parts", [])
        inline = next((p.get("inlineData") for p in parts if isinstance(p, dict) and p.get("inlineData")), None)
        if not inline or not inline.get("data"):
            return JSONResponse(status_code=502, content={"error": "Empty TTS audio."})

        mime = str(inline.get("mimeType") or "audio/L16;codec=pcm;rate=24000")
        raw_b64 = str(inline.get("data") or "")
        if "pcm" in mime.lower() or "l16" in mime.lower():
            m = re.search(r"rate=(\d+)", mime)
            rate = int(m.group(1)) if m else 24000
            wav_b64 = base64.b64encode(_pcm_to_wav(base64.b64decode(raw_b64), rate)).decode("ascii")
            return {"audioDataUrl": f"data:audio/wav;base64,{wav_b64}", "mimeType": "audio/wav", "voice": voice, "accent": accent, "locale": locale}
        clean_mime = mime.split(";")[0].strip() or "audio/mpeg"
        return {"audioDataUrl": f"data:{clean_mime};base64,{raw_b64}", "mimeType": clean_mime, "voice": voice, "accent": accent, "locale": locale}
    except Exception:
        return JSONResponse(status_code=502, content={"error": "Neural TTS temporarily unavailable."})

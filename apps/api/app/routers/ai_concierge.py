import base64
import io
import json
import os
import re
import uuid
import wave
from typing import Any

import httpx
import jwt
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from jwt import PyJWTError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db
from app.core.security import AuthContext, check_endpoint_rate_limit, get_current_auth, is_jti_revoked_async
from app.models.users import StaffProfile, StaffRole, User, UserType

router = APIRouter()

_ACCENT_STYLES: dict[str, dict[str, str]] = {
    "msa": {
        "chat_hint": "Use warm, clear, modern Arabic (فصحى معاصرة ودودة) when replying in Arabic.",
        "tts_style": "Speak the following text in a warm, natural, clear Modern Standard Arabic hospitality concierge voice:",
    },
    "ye-sanaani": {
        "chat_hint": "Naturally weave in light, warm, business-appropriate Sana'ani Yemeni phrasing (حياك الله، أبشر، تمام، مافيش مشكلة) while keeping venue and booking details crystal clear.",
        "tts_style": "Speak the following text naturally in a warm, friendly Yemeni Sana'ani Arabic tone (اللهجة الصنعانية الودودة):",
    },
    "ye-adeni": {
        "chat_hint": "Naturally weave in light, friendly Adeni Yemeni phrasing (أهلاً بك، ولا يهمك، عال العال، حاضر) while keeping event details clear.",
        "tts_style": "Speak the following text naturally in a warm, breezy, friendly Yemeni Adeni Arabic tone (اللهجة العدنية اللطيفة):",
    },
    "ye-hadhrami": {
        "chat_hint": "Naturally weave in light, warm, courteous Hadhrami Yemeni phrasing (حياك الله، على راسي، أبشر بالخير، طيب) while keeping all venue details clear.",
        "tts_style": "Speak the following text naturally in a warm, courteous, calm Yemeni Hadhrami Arabic tone (اللهجة الحضرمية الهادئة):",
    },
    "ye-taizzi": {
        "chat_hint": "Naturally weave in light, approachable Ta'izzi Yemeni phrasing (أهلاً وسهلاً، تمام، من عيوني، خطوة بخطوة) while keeping all details clear.",
        "tts_style": "Speak the following text naturally in a warm, clear, approachable Yemeni Ta'izzi Arabic tone (اللهجة التعزية الواضحة):",
    },
}

_SUBAGENTS: dict[str, dict[str, str]] = {
    "teacher_ai": {"id": "teacher_ai", "labelAr": "المعلم الذكي", "labelEn": "Teacher AI"},
    "hall_booking_packages": {"id": "hall_booking_packages", "labelAr": "حجز القاعات والباقات", "labelEn": "Hall Booking & Packages"},
    "gate_clearance": {"id": "gate_clearance", "labelAr": "بوابة الضيوف والدخول", "labelEn": "Gate Clearance"},
    "event_accounting": {"id": "event_accounting", "labelAr": "محاسبة الفعاليات", "labelEn": "Event Accounting"},
    "reports_exports": {"id": "reports_exports", "labelAr": "التقارير والتصدير", "labelEn": "Reports & Exports"},
}

_SCREEN_LABELS: dict[str, tuple[str, str]] = {
    "landing": ("الصفحة الرئيسية", "Home"),
    "erp": ("إدارة القاعات ERP", "Venue ERP"),
    "bookings": ("حجز القاعات والتقويم", "Bookings & Calendar"),
    "gate": ("بوابة دخول الضيوف", "Gate Clearance"),
    "finance": ("محاسبة الفعاليات", "Event Finance"),
    "reports": ("التقارير والتصدير", "Reports & Exports"),
    "portal": ("بوابة العملاء والضيافة", "Client Portal"),
    "admin": ("إدارة المنصة", "Platform Admin"),
}

_TEACHER_RE = re.compile(
    r"(?:علمني|علّمني|شرح|اشرح|كيف\s+أ|كيف\s+ا|خطوة\s+بخطوة|خطوات|دليل|معلم|المعلم|تدريب|استيراد|معرض\s+الصور|فيديو|5\s*ميجا|15\s*ثان|مساحة\s+العمل|ويب\s*هوك|نطاق\s+مخصص|فك\s+ربط|عزل|teach|walkthrough|how\s+do\s+i|how\s+to|step[- ]?by[- ]?step|guide\s+me|tutorial|onboard|gallery|video|5\s*mb|15s|workspace|webhook|hmac|custom\s+domain|dns|isolation|unlink)",
    re.I,
)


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


def _infer_screen(route: str) -> tuple[str, str, str]:
    clean = (route or "/").lower()
    if "gate" in clean:
        return ("gate", *_SCREEN_LABELS["gate"])
    if "finance" in clean or "invoice" in clean or "accounting" in clean:
        return ("finance", *_SCREEN_LABELS["finance"])
    if "report" in clean or "export" in clean:
        return ("reports", *_SCREEN_LABELS["reports"])
    if "book" in clean or "calendar" in clean or "package" in clean:
        return ("bookings", *_SCREEN_LABELS["bookings"])
    if "portal" in clean:
        return ("portal", *_SCREEN_LABELS["portal"])
    if "admin" in clean or "platform" in clean:
        return ("admin", *_SCREEN_LABELS["admin"])
    if "erp" in clean:
        return ("erp", *_SCREEN_LABELS["erp"])
    return ("landing", *_SCREEN_LABELS["landing"])


async def _resolve_context_envelope(
    request: Request,
    db: AsyncSession,
    *,
    route: str = "/",
    locale: str = "ar",
    accent: str = "ye-sanaani",
) -> dict[str, Any]:
    lang = "en" if locale == "en" else "ar"
    norm_accent = accent if accent in _ACCENT_STYLES else "ye-sanaani"
    screen_key, screen_ar, screen_en = _infer_screen(route)

    host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(":")[0].lower()
    ws_slug = "default"
    if host.endswith(".events-ye.services"):
        sub = host[: -len(".events-ye.services")].strip(".")
        if sub and sub not in ("www", "api"):
            ws_slug = sub
    resolved_tenant = getattr(request.state, "tenant", None)
    if resolved_tenant and getattr(resolved_tenant, "slug", None):
        ws_slug = str(resolved_tenant.slug)
    ws_label = "EventLedger" if ws_slug == "default" else ws_slug

    actor_type = "visitor"
    user_id: str | None = None
    display_name = "زائر" if lang == "ar" else "Visitor"
    role_ar, role_en = "زائر", "Visitor"
    raw_role = "VISITOR"
    allowed_subagents = ["teacher_ai", "hall_booking_packages"]
    can_draft = False
    privacy_scope = "public_only"

    auth_header = (request.headers.get("authorization") or "").strip()
    token = auth_header[7:].strip() if auth_header.lower().startswith("bearer ") else ""
    if token:
        try:
            claims = jwt.decode(token, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM])
            jti = claims.get("jti")
            revoked = bool(jti and await is_jti_revoked_async(str(jti)))
            sub_id = claims.get("sub")
            if not revoked and sub_id:
                u_uuid = uuid.UUID(str(sub_id))
                user = (
                    await db.execute(select(User).where(User.id == u_uuid, User.is_active == True))  # noqa: E712
                ).scalar_one_or_none()
                if user:
                    user_id = str(user.id)
                    display_name = str(getattr(user, "full_name", None) or getattr(user, "email", None) or "مستخدم")
                    if user.user_type == UserType.SUPER_ADMIN:
                        actor_type = "platform_super_admin"
                        role_ar, role_en = "مشرف المنصة", "Super Admin"
                        raw_role = "SUPER_ADMIN"
                        allowed_subagents = list(_SUBAGENTS.keys())
                        can_draft = True
                        privacy_scope = "platform_admin"
                    elif user.user_type in (
                        UserType.CLIENT_PRIMARY,
                        UserType.CLIENT_DELEGATE,
                        UserType.EXTERNAL_VENDOR,
                    ):
                        actor_type = "client"
                        role_ar, role_en = "عميل ضيافة", "Client"
                        raw_role = "CLIENT"
                        allowed_subagents = ["teacher_ai", "hall_booking_packages", "gate_clearance"]
                        can_draft = False
                        privacy_scope = "client_self_only"
                    else:
                        staff_prof = (
                            await db.execute(select(StaffProfile).where(StaffProfile.user_id == user.id))
                        ).scalar_one_or_none()
                        s_role = staff_prof.role if staff_prof else None
                        if s_role in (StaffRole.OWNER, StaffRole.ADMIN):
                            actor_type = "workspace_admin"
                            role_ar, role_en = "مدير القاعة", "Venue Admin"
                            raw_role = str(s_role.value)
                            allowed_subagents = list(_SUBAGENTS.keys())
                            can_draft = True
                            privacy_scope = "workspace_scoped"
                        elif s_role == StaffRole.SECURITY:
                            actor_type = "workspace_member"
                            role_ar, role_en = "مسؤول البوابة", "Gate Security"
                            raw_role = "SECURITY"
                            allowed_subagents = ["teacher_ai", "gate_clearance"]
                            can_draft = False
                            privacy_scope = "workspace_scoped"
                        elif s_role == StaffRole.FINANCE:
                            actor_type = "workspace_member"
                            role_ar, role_en = "محاسب الفعاليات", "Event Finance"
                            raw_role = "FINANCE"
                            allowed_subagents = ["teacher_ai", "event_accounting", "reports_exports"]
                            can_draft = True
                            privacy_scope = "workspace_scoped"
                        else:
                            actor_type = "workspace_member"
                            role_ar, role_en = "فريق القاعة", "Venue Operator"
                            raw_role = str(s_role.value) if s_role else "STAFF"
                            allowed_subagents = list(_SUBAGENTS.keys())
                            can_draft = True
                            privacy_scope = "workspace_scoped"
        except (PyJWTError, ValueError):
            pass

    return {
        "platformId": "eventledger",
        "actorType": actor_type,
        "userId": user_id,
        "displayName": display_name,
        "displayRoleAr": role_ar,
        "displayRoleEn": role_en,
        "rawRole": raw_role,
        "locale": lang,
        "dialect": norm_accent,
        "workspaceSlug": ws_slug,
        "workspaceLabel": ws_label,
        "activeRoute": route or "/",
        "activeScreen": screen_key,
        "activeScreenLabelAr": screen_ar,
        "activeScreenLabelEn": screen_en,
        "currency": "YER",
        "allowedSubagents": allowed_subagents,
        "canDraft": can_draft,
        "privacyScope": privacy_scope,
        "badgeAr": f"{role_ar} · {ws_label} · {screen_ar}",
        "badgeEn": f"{role_en} · {ws_label} · {screen_en}",
        "serverVerified": True,
    }


def _classify_subagent(message: str, envelope: dict[str, Any], explicit: str | None = None) -> str:
    allowed = set(envelope.get("allowedSubagents") or ["teacher_ai"])
    if explicit and explicit in allowed:
        return explicit
    lower = (message or "").lower()
    if _TEACHER_RE.search(message or ""):
        return "teacher_ai"
    if any(k in lower for k in ("gate", "qr", "guest", "clearance", "check-in", "بوابة", "ضيف", "ضيوف", "تصريح", "دخول")):
        return "gate_clearance" if "gate_clearance" in allowed else "teacher_ai"
    if any(k in lower for k in ("report", "export", "pdf", "summary", "تقرير", "تقارير", "تصدير", "كشف")):
        return "reports_exports" if "reports_exports" in allowed else "teacher_ai"
    if any(k in lower for k in ("ledger", "deposit", "installment", "accounting", "settlement", "عربون", "دفعة", "قسط", "محاسب", "تسوية", "قيد")):
        return "event_accounting" if "event_accounting" in allowed else "teacher_ai"
    if any(k in lower for k in ("hall", "book", "date", "conflict", "package", "wedding", "conference", "قاع", "حجز", "تاريخ", "تعارض", "باقة", "زفاف", "مؤتمر")):
        return "hall_booking_packages" if "hall_booking_packages" in allowed else "teacher_ai"
    return "teacher_ai"


def _grounded_chips(envelope: dict[str, Any], accent: str) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    loc = envelope["locale"]
    actor = envelope["actorType"]
    if actor in ("workspace_admin", "workspace_member", "platform_super_admin"):
        followups = [
            {
                "labelAr": "فحص تعارض التواريخ والعربون",
                "labelEn": "Date conflict & deposit check",
                "promptAr": "علّمني كيف أتحقق من تعارض التواريخ والفترات وحالة العربون قبل تأكيد حجز القاعة.",
                "promptEn": "Walk me through checking date conflicts, time slots, and deposit status before confirming a booking.",
                "subagent": "hall_booking_packages",
            },
            {
                "labelAr": "قائمة فحص بوابة الضيوف QR",
                "labelEn": "Guest & gate clearance checklist",
                "promptAr": "أعطني قائمة فحص بوابة دخول الضيوف وإصدار تصاريح QR لليلة الفعالية.",
                "promptEn": "Give me the guest & gate clearance checklist and QR pass flow for event night.",
                "subagent": "gate_clearance",
            },
            {
                "labelAr": "جولة التسويات والتقارير PDF",
                "labelEn": "Settlement & export walkthrough",
                "promptAr": "اشرح لي خطوة بخطوة تسوية حسابات الفعالية وتصدير التقارير المعتمدة.",
                "promptEn": "Walk me step by step through event settlement and exporting branded PDF reports.",
                "subagent": "reports_exports",
            },
        ]
        actions = [
            {"id": "el_open_erp", "kind": "open_screen", "labelAr": "فتح إدارة القاعات", "labelEn": "Open Venue ERP", "targetRoute": f"/{loc}/erp"},
            {"id": "el_open_gate", "kind": "open_screen", "labelAr": "فتح بوابة الضيوف", "labelEn": "Open Gate Clearance", "targetRoute": f"/{loc}/gate"},
            {"id": "el_next_media", "kind": "next_step", "labelAr": "الخطوة التالية: صور القاعة وفيديو 15s", "labelEn": "Next step: Hall gallery & 15s video", "promptAr": "علّمني خطوة بخطوة رفع معرض صور القاعة والباقات وفيديو 5 ميجا / 15 ثانية HD.", "promptEn": "Teach me step by step how to upload hall/package photo galleries and 5 MB / 15s HD tours."},
        ]
        return followups, actions

    if actor == "client":
        followups = [
            {
                "labelAr": "متابعة حجزي والعربون",
                "labelEn": "Track my booking & deposit",
                "promptAr": "علّمني كيف أتابع تفاصيل حجزي والدفعات والعربون في بوابة العملاء.",
                "promptEn": "Guide me through tracking my hall booking, packages, and deposit schedule in the Client Portal.",
                "subagent": "hall_booking_packages",
            },
            {
                "labelAr": "إدارة قائمة الضيوف وتصاريح QR",
                "labelEn": "Guest list & QR gate passes",
                "promptAr": "كيف أجهّز قائمة الضيوف وتصاريح الدخول (QR) لبوابة القاعة؟",
                "promptEn": "How do I manage my guest list and QR gate clearance passes for my event?",
                "subagent": "gate_clearance",
            },
            {
                "labelAr": "تخصيص باقة الضيافة والوسائط",
                "labelEn": "Packages & hall media",
                "promptAr": "كيف أراجع باقات الضيافة وصور القاعة وفيديوهات العرض قبل الفعالية؟",
                "promptEn": "How do I review catering packages and hall media previews before the event?",
                "subagent": "teacher_ai",
            },
        ]
        actions = [
            {"id": "el_cli_portal", "kind": "open_screen", "labelAr": "فتح بوابة العملاء", "labelEn": "Open Client Portal", "targetRoute": f"/{loc}/portal"},
            {"id": "el_cli_next", "kind": "next_step", "labelAr": "الخطوة التالية: قائمة بوابة الضيوف", "labelEn": "Next step: Gate checklist", "promptAr": "أعطني قائمة فحص جاهزية دخول الضيوف ورموز QR خطوة بخطوة.", "promptEn": "Give me the step-by-step guest gate clearance and QR checklist."},
        ]
        return followups, actions

    # Visitor
    followups = [
        {
            "labelAr": "جولة المعلم الذكي خطوة بخطوة",
            "labelEn": "Teacher AI walkthrough",
            "promptAr": "علّمني خطوة بخطوة كيف تعمل منصة إيفنت ليدجر لحجز القاعات وبوابة الضيوف والمحاسبة.",
            "promptEn": "Walk me step by step through EventLedger hall bookings, gate clearance, and event accounting.",
            "subagent": "teacher_ai",
        },
        {
            "labelAr": "فحص تعارض التواريخ والباقات",
            "labelEn": "Availability & packages",
            "promptAr": "كيف تمنع المنصة تعارض مواعيد القاعات وتدير العربون والباقات؟",
            "promptEn": "How does EventLedger prevent date conflicts and manage deposits and packages?",
            "subagent": "hall_booking_packages",
        },
        (
            {
                "labelAr": "تحدث باللهجة الصنعانية",
                "labelEn": "Switch to Yemeni Arabic",
                "promptAr": "كلّمني باللهجة الصنعانية واشرح لي كيف أرتب حجز قاعة أفراح أو مؤتمر عبر إيفنت ليدجر.",
                "promptEn": "Explain hall bookings in Yemeni Sana'ani Arabic.",
                "accentSwitch": "ye-sanaani",
                "subagent": "teacher_ai",
            }
            if accent == "msa"
            else {
                "labelAr": "معرض القاعة وفيديو 5MB / 15s",
                "labelEn": "Hall gallery & 15s video",
                "promptAr": "كيف تضيف القاعة معرض صور وفيديو جولة 5 ميجا / 15 ثانية HD للعملاء؟",
                "promptEn": "How do venues showcase multi-image galleries and 5 MB / 15s HD hall tour videos?",
                "subagent": "teacher_ai",
            }
        ),
    ]
    actions = [
        {"id": "el_vis_portal", "kind": "open_screen", "labelAr": "فتح بوابة العملاء", "labelEn": "Open Client Portal", "targetRoute": f"/{loc}/portal"},
        {"id": "el_vis_next", "kind": "next_step", "labelAr": "الخطوة التالية: قائمة فحص الحجز", "labelEn": "Next step: Booking guide", "promptAr": "علّمني خطوة بخطوة التحقق من تعارض التواريخ والعربون قبل الحجز.", "promptEn": "Teach me step by step how to verify date conflicts and deposit rules before booking."},
    ]
    return followups, actions


def _build_teacher_reply(
    user_text: str,
    is_ar: bool,
    accent: str,
    envelope: dict[str, Any],
    subagent: str,
) -> dict[str, Any]:
    lower = (user_text or "").lower()
    opener_ar = "حياك الله يا غالي، نمشي فيها خطوة بخطوة:" if accent != "msa" else "أهلاً بك، لنمشِ فيها معاً خطوة بخطوة:"
    followups, actions = _grounded_chips(envelope, accent)
    sub_meta = _SUBAGENTS.get(subagent, _SUBAGENTS["teacher_ai"])
    ws = envelope["workspaceLabel"]

    if subagent == "gate_clearance" or any(k in lower for k in ("gate", "qr", "guest", "بوابة", "ضيف", "ضيوف", "تصريح")):
        reply = (
            f"{opener_ar}\n\n"
            f"**قائمة فحص بوابة الضيوف وتصاريح الدخول ({ws}):**\n"
            "1. **تأكيد رصيد الفعالية:** تحقق من استكمال الدفعات المطلوبة أو اعتماد إذن الدخول من إدارة القاعة.\n"
            "2. **توليد وتوزيع رموز QR:** جهّز دعوات الضيوف وممثلي العائلات/المؤتمر مع صلاحية التحقق الفوري.\n"
            "3. **المسح الميداني عند البوابة:** افتح **بوابة الضيوف** لمسح الرموز وتسجيل الحضور لحظياً حتى عند ضعف الإنترنت.\n\n"
            "تحب نفتح شاشة **بوابة الضيوف** أم نراجع **تسوية الفعالية والتصدير**؟"
            if is_ar
            else f"Here is your **Guest & Gate Clearance Checklist** for **{ws}**:\n\n"
            "1. **Verify Clearance Status:** Confirm deposit/balance clearance or manager sign-off prior to doors opening.\n"
            "2. **Issue QR Gate Passes:** Distribute verified QR passes for guests and event delegates.\n"
            "3. **Live Gate Scan:** Open **Gate Clearance** for instant QR check-in with offline queue fallback.\n\n"
            "Ready to open **Gate Clearance** or review **Settlement & Exports**?"
        )
        intent = "gate_clearance_checklist"
    elif subagent == "reports_exports" or any(k in lower for k in ("report", "export", "pdf", "تقرير", "تصدير", "تسوية")):
        reply = (
            f"{opener_ar}\n\n"
            f"**جولة التسويات وتصدير التقارير ({ws}):**\n"
            "1. **مطابقة العقد والإضافات:** راجع قيمة الباقة الأساسية، إضافات الضيافة، والدفعات المستلمة.\n"
            "2. **بوابة تأكيد القيود:** أي قيد تسوية أو سند قبض/صرف يمر بمعاينة وتأكيد صريح قبل الترحيل المالي.\n"
            "3. **تصدير PDF الرسمي:** استخرج كشف حساب الفعالية أو تقرير الإشغال والربحية بهوية القاعة المعتمدة.\n\n"
            "تحب نفتح شاشة **إدارة القاعات ERP** أم نراجع **قائمة بوابة الضيوف**؟"
            if is_ar
            else f"Here is your **Settlement & Export Walkthrough** for **{ws}**:\n\n"
            "1. **Reconcile Contract & Add-Ons:** Match base hall package, catering/AV extras, and received deposits.\n"
            "2. **Confirmation-Gated Accounting:** Financial settlements and vouchers always pause for explicit confirmation before posting.\n"
            "3. **Branded PDF Exports:** Generate redacted or official venue statements and occupancy P&L reports.\n\n"
            "Want to open **Venue ERP** or check the **Gate Clearance** steps next?"
        )
        intent = "settlement_export_walkthrough"
    elif subagent == "hall_booking_packages" or any(k in lower for k in ("conflict", "date", "deposit", "package", "تعارض", "تاريخ", "عربون", "باقة", "حجز")):
        reply = (
            f"{opener_ar}\n\n"
            f"**فحص تعارض التواريخ والعربون وحجز القاعات ({ws}):**\n"
            "1. **فحص التوفر وتعارض الفترات:** تحقق من القاعة والتاريخ والفترة (صباحية/مسائية) لمنع أي حجز مزدوج.\n"
            "2. **اختيار الباقة ومعاينة الوسائط:** اعرض للعميل صور القاعة وفيديو جولة **5 ميجا / 15 ثانية HD** مع خيارات البوفيه والصوتيات.\n"
            "3. **جدولة العربون وبوابة التأكيد:** حدد قيمة العربون وتاريخ استحقاق الباقي — لا يتم تثبيت الحجز أو قيد العربون إلا بعد تأكيدك الصريح.\n\n"
            "*تنبيه: يُعتمد الحجز النهائي والعقد الرسمي عبر إدارة القاعة بعد استلام وتأكيد العربون.*"
            if is_ar
            else f"Let's walk through **Date-Conflict & Deposit-Aware Hall Booking** on **{ws}**:\n\n"
            "1. **Conflict-Free Slot Check:** Verify hall, event date, and morning/evening slot before drafting.\n"
            "2. **Packages & 5 MB / 15s HD Tour:** Showcase hall photo galleries, 15s HD tour clips, and catering/AV add-ons.\n"
            "3. **Deposit Gate:** Set deposit and balance milestones — nothing is committed without explicit confirmation.\n\n"
            "*Note: Final hall reservations and contracts are confirmed by venue management upon verified deposit.*"
        )
        intent = "hall_booking_conflict_deposit"
    elif re.search(r"(?:webhook|hmac|custom\s+domain|dns|unlink|isolation|ويب\s*هوك|نطاق\s+مخصص|فك\s+ربط|عزل)", message or "", re.I):
        reply = (
            f"{opener_ar}\n\n"
            f"**دليل المعلم الذكي — الويب هوك والنطاق المخصص والعزل ({ws}):**\n"
            "1. **الويب هوك (Webhooks):** افتح **الإعدادات ← الاتصالات والويب هوك** وأضف رابط HTTPS عام (يتم رفض localhost والشبكات الخاصة تلقائياً لحماية SSRF) واحفظ مفتاح التوقيع **HMAC-SHA256** (`X-Platform-Signature`) ثم اختبر التسليم وأعد المحاولة.\n"
            "2. **ربط وفك ربط النطاق المخصص:** اربط نطاق قاعتك وأضف سجلات `CNAME` / `A` و `TXT` (`_eventledger-verify`) ثم اضغط **فحص DNS**، مع إمكانية فك الربط بأمان وحماية نطاقات `events-ye.services` الأساسية.\n"
            "3. **العزل الصارم والتدقيق:** مفاتيح الويب هوك والنطاقات محجوبة بـ `403 Forbidden` عن المدير العام للمنصة وتُوثّق في سجل التدقيق.\n\n"
            "*ملاحظة: الإرشاد للقراءة فقط ولا يعدّل أي إعدادات تلقائياً.*"
            if is_ar
            else f"**Teacher AI Guide — Webhooks, Custom Domains & Isolation ({ws}):**\n\n"
            "1. **Workspace Webhooks:** In **Settings → Communications & Webhooks**, add a public HTTPS endpoint (SSRF protection blocks localhost & private IPs), copy the one-time **HMAC-SHA256** signing secret (`X-Platform-Signature`), and use **Test** / **Retry**.\n"
            "2. **Custom Domain Link / Unlink:** Link your hostname, add `CNAME` / `A` and `_eventledger-verify` `TXT` records, click **Verify DNS**, and track `PENDING_DNS` → `VERIFIED` / `SSL_PENDING`. Primary `events-ye.services` domains are protected from unlink.\n"
            "3. **Strict Isolation & Audit Trail:** Super Admin receives `403 Forbidden` on workspace webhooks/secrets/domains, and every action is audit-logged.\n\n"
            "*Note: Guidance is read-only and never auto-commits mutations.*"
        )
        intent = "teacher_webhooks_domains_isolation"
    else:
        reply = (
            f"{opener_ar}\n\n"
            f"**خارطة المعلم الذكي في EventLedger ({envelope['displayRoleAr']} · {ws}):**\n"
            "1. **إعداد مساحة القاعة (`<slug>`) والوسائط:** أضف القاعات والباقات ومعرض الصور وفيديو جولة **5 MB / 15s HD**.\n"
            "2. **الحجوزات وتعارض التواريخ:** احجز المواعيد بوعي فوري بتعارض التواريخ وشروط العربون.\n"
            "3. **بوابة الضيوف والمحاسبة:** شغّل مسح QR عند البوابة وتابع القيود والتقارير خلف بوابة تأكيد إلزامية.\n\n"
            "أي خطوة تحب نبدأ بها معاً الآن؟"
            if is_ar
            else f"Welcome! Here is your **Teacher AI** roadmap on **EventLedger** ({envelope['displayRoleEn']} · {ws}):\n\n"
            "1. **Venue Workspace (`<slug>`) & Media:** Configure halls, packages, photo galleries, and **5 MB / 15s HD** venue tours.\n"
            "2. **Date-Conflict & Deposit Booking:** Book events with built-in slot conflict and deposit awareness.\n"
            "3. **Gate Clearance & Accounting:** Run QR guest check-ins and confirmation-gated event accounting & exports.\n\n"
            "Which workflow shall we practice first?"
        )
        intent = "teacher_eventledger_overview"

    return {
        "reply": reply,
        "speechFriendlyReply": _strip_md(reply),
        "subagent": subagent,
        "subagentLabelAr": sub_meta["labelAr"],
        "subagentLabelEn": sub_meta["labelEn"],
        "followUpChips": followups[:3],
        "actionChips": actions[:3],
        "executionTrace": {
            "intent": intent,
            "subagent": subagent,
            "subagentLabelAr": sub_meta["labelAr"],
            "subagentLabelEn": sub_meta["labelEn"],
            "targetRouteOrModal": envelope["activeRoute"],
            "parameters": {"screen": envelope["activeScreen"], "accent": accent},
            "safetyTier": "guided_walkthrough" if subagent == "teacher_ai" else "read_only",
            "identityScope": f"{envelope['displayRoleEn']} ({envelope['actorType']})",
            "workspaceScope": f"{envelope['workspaceLabel']} · {envelope['activeScreen']}",
        },
        "contextEnvelope": envelope,
    }


@router.get("/api/ai/context")
async def eventledger_ai_context(
    request: Request,
    route: str = "/",
    lang: str = "ar",
    accent: str = "ye-sanaani",
    db: AsyncSession = Depends(get_db),
):
    check_endpoint_rate_limit(request, "ai.concierge_context", max_requests=60, window_seconds=60)
    envelope = await _resolve_context_envelope(request, db, route=route, locale=lang, accent=accent)
    followups, actions = _grounded_chips(envelope, envelope["dialect"])
    return {
        "success": True,
        "contextEnvelope": envelope,
        "subagents": [_SUBAGENTS[s] for s in envelope["allowedSubagents"] if s in _SUBAGENTS],
        "followUpChips": followups[:3],
        "actionChips": actions[:3],
    }


_WRITE_GATE_RULES: list[tuple[re.Pattern[str], str, str, str, str]] = [
    (
        re.compile(r"(?:احجز|أنشئ\s+حجز|إنشاء\s+حجز|حجز\s+جديد|draft\s+booking|create\s+booking|new\s+booking|book\s+hall)", re.I),
        "draft_booking",
        "بوابة تأكيد مسودة الحجز",
        "Booking Draft Confirmation Gate",
        "/erp/dashboard",
    ),
    (
        re.compile(r"(?:أصدر\s+فاتور|إنشاء\s+فاتور|فاتورة\s+جديدة|draft\s+invoice|create\s+invoice|issue\s+invoice)", re.I),
        "draft_invoice",
        "بوابة تأكيد الفاتورة والقيود",
        "Invoice & Posting Confirmation Gate",
        "/erp/finance/ledger",
    ),
    (
        re.compile(r"(?:سجّل\s+دفع|استلام\s+عربون|سند\s+قبض|سند\s+صرف|رحّل|ترحيل|record\s+payment|post\s+journal|commit\s+payment)", re.I),
        "record_payment_or_journal",
        "بوابة تأكيد القيد والمدفوعات",
        "Payment & Ledger Confirmation Gate",
        "/erp/finance/ledger",
    ),
    (
        re.compile(r"(?:إلغاء\s+حجز|احذف\s+حجز|إلغاء\s+عقد|cancel\s+booking|delete\s+booking)", re.I),
        "cancel_booking",
        "بوابة تأكيد إلغاء الحجز",
        "Booking Cancellation Confirmation Gate",
        "/erp/dashboard",
    ),
]


def _detect_voice_confirmation_gate(message: str, is_ar: bool, envelope: dict[str, Any]) -> dict[str, Any] | None:
    txt = (message or "").strip()
    if not txt:
        return None
    for pat, intent_id, title_ar, title_en, target_route in _WRITE_GATE_RULES:
        if pat.search(txt):
            return {
                "required": True,
                "intent": intent_id,
                "titleAr": title_ar,
                "titleEn": title_en,
                "summaryAr": f"تم رصد أمر كتابة/مالي داخل ({envelope['workspaceLabel']}): «{txt[:140]}». لن يتم تنفيذ أو ترحيل أي تعديل قبل تأكيدك الصريح.",
                "summaryEn": f"Detected write/financial command in ({envelope['workspaceLabel']}): \"{txt[:140]}\". No booking or ledger mutation will be committed without your explicit confirmation.",
                "targetRoute": target_route,
                "safetyTier": "confirmation_required",
                "fields": [
                    {"labelAr": "الأمر المستخرج", "labelEn": "Extracted Intent", "value": intent_id},
                    {"labelAr": "مساحة العمل", "labelEn": "Workspace", "value": envelope["workspaceLabel"]},
                    {"labelAr": "الدور", "labelEn": "Role", "value": envelope["displayRoleAr"] if is_ar else envelope["displayRoleEn"]},
                ],
            }
    return None


@router.post("/api/ai/concierge-chat")
async def eventledger_concierge_chat(
    request: Request,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    check_endpoint_rate_limit(request, "ai.concierge_chat", max_requests=20, window_seconds=60)
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}

    raw_history = body.get("history") if isinstance(body.get("history"), list) else []
    message = str(body.get("message") or "").strip()[:2500]
    ui_lang = "en" if body.get("uiLang") == "en" else "ar"
    accent = str(body.get("voiceAccent") or "ye-sanaani")
    if accent not in _ACCENT_STYLES:
        accent = "ye-sanaani"
    slang_hint = str(body.get("slangHint") or "").strip()[:400]
    teacher_mode = bool(body.get("teacherMode")) or body.get("subagent") == "teacher_ai"
    requested_sub = str(body.get("subagent") or "").strip() or None

    has_ar = any(0x0600 <= ord(c) <= 0x06FF for c in message)
    has_en = any("a" <= c.lower() <= "z" for c in message)
    is_ar = True if has_ar else (False if has_en else ui_lang == "ar")

    envelope = await _resolve_context_envelope(
        request,
        db,
        route=str(body.get("activeRoute") or "/"),
        locale="ar" if is_ar else "en",
        accent=accent,
    )
    active_sub = _classify_subagent(message, envelope, "teacher_ai" if teacher_mode else requested_sub)
    sub_meta = _SUBAGENTS.get(active_sub, _SUBAGENTS["teacher_ai"])
    followups, actions = _grounded_chips(envelope, accent)
    voice_gate = _detect_voice_confirmation_gate(message, is_ar, envelope)

    if re.search(r"(?:رحّل|ترحيل|احذف\s+حجز|إلغاء\s+عقد|post\s+journal|delete\s+booking|commit\s+payment)", message, re.I) and not envelope["canDraft"]:
        reply = (
            f"هذا الإجراء يتطلب صلاحية فريق القاعة داخل **{envelope['workspaceLabel']}**. كـ **{envelope['displayRoleAr']}** أستطيع إرشادك عبر **المعلم الذكي** حول الحجز والتواريخ وبوابة الضيوف."
            if is_ar
            else f"That action requires Venue Staff permissions in **{envelope['workspaceLabel']}**. As **{envelope['displayRoleEn']}**, I can guide you via **Teacher AI** on bookings, packages, and gate clearance."
        )
        return {
            "reply": reply,
            "speechFriendlyReply": _strip_md(reply),
            "subagent": "teacher_ai",
            "subagentLabelAr": _SUBAGENTS["teacher_ai"]["labelAr"],
            "subagentLabelEn": _SUBAGENTS["teacher_ai"]["labelEn"],
            "followUpChips": followups[:3],
            "actionChips": actions[:3],
            "executionTrace": {
                "intent": "rbac_scope_guard",
                "subagent": "teacher_ai",
                "subagentLabelAr": _SUBAGENTS["teacher_ai"]["labelAr"],
                "subagentLabelEn": _SUBAGENTS["teacher_ai"]["labelEn"],
                "targetRouteOrModal": envelope["activeRoute"],
                "parameters": {"allowed": False},
                "safetyTier": "restricted_denied",
                "identityScope": f"{envelope['displayRoleEn']} ({envelope['actorType']})",
                "workspaceScope": f"{envelope['workspaceLabel']} · {envelope['activeScreen']}",
            },
            "contextEnvelope": envelope,
        }

    api_key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    if (teacher_mode or _TEACHER_RE.search(message or "")) and (not api_key or len(message) < 180):
        res_obj = _build_teacher_reply(message, is_ar, accent, envelope, active_sub)
        if voice_gate:
            res_obj["confirmationGate"] = voice_gate
            res_obj["executionTrace"]["safetyTier"] = "confirmation_required"
        return res_obj

    if not api_key:
        res_obj = _build_teacher_reply(message or "hello", is_ar, accent, envelope, active_sub)
        if voice_gate:
            res_obj["confirmationGate"] = voice_gate
            res_obj["executionTrace"]["safetyTier"] = "confirmation_required"
        return res_obj

    accent_guide = f"{_ACCENT_STYLES[accent]['chat_hint']} {slang_hint}".strip()
    system_prompt = f"""You are the unified, warm, collaborator-style AI Assistant & **Teacher AI (المعلم الذكي)** for **EventLedger (events-ye.services)** — Wedding Hall, Venue & Conference ERP, Gate Clearance, and Interactive Client Portal.

=== VERIFIED SERVER CONTEXT ENVELOPE ===
- Actor Type: {envelope['actorType']} ({envelope['displayRoleEn']} / {envelope['displayRoleAr']})
- Venue / Workspace: {envelope['workspaceLabel']} (NEVER expose the word "tenant"; use "Venue" / "Workspace" / "القاعة")
- Active Route / Screen: {envelope['activeRoute']} ({envelope['activeScreenLabelEn']} / {envelope['activeScreenLabelAr']})
- Active Subagent: {active_sub} ({sub_meta['labelEn']} / {sub_meta['labelAr']})
- Privacy Scope: {envelope['privacyScope']}

=== DOMAIN BEST PRACTICES ===
- Date-conflict and deposit awareness before any booking draft.
- Guest & QR gate clearance checklists for event night.
- Multi-image venue galleries + 5 MB / 15s HD-first tour videos.
- Confirmation-gated accounting & settlement/PDF export walkthroughs (never auto-commit DB/financial writes).

=== RULES ===
1. Reply in the user's language (Arabic or English). {accent_guide}
2. NEVER repeat a canned welcome greeting mid-conversation.
3. Return ONLY valid JSON with keys: `reply`, `speechFriendlyReply`, `intent`, `followUpChips` (2–3 items with `labelEn`, `labelAr`, `promptEn`, `promptAr`)."""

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
            "generationConfig": {"responseMimeType": "application/json", "temperature": 0.6, "maxOutputTokens": 900},
        },
        ensure_ascii=False,
    ).encode("utf-8")

    async with httpx.AsyncClient(timeout=15.0) as client:
        for model in ("gemini-2.5-flash", "gemini-2.5-pro"):
            try:
                resp = await client.post(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                    content=payload_bytes,
                    headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
                )
                if resp.status_code != 200:
                    continue
                raw = resp.json()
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
                        "subagent": active_sub,
                        "subagentLabelAr": sub_meta["labelAr"],
                        "subagentLabelEn": sub_meta["labelEn"],
                        "followUpChips": chips if len(chips) >= 2 else followups[:3],
                        "actionChips": actions[:3],
                        "executionTrace": {
                            "intent": str(parsed.get("intent") or active_sub)[:64],
                            "subagent": active_sub,
                            "subagentLabelAr": sub_meta["labelAr"],
                            "subagentLabelEn": sub_meta["labelEn"],
                            "targetRouteOrModal": envelope["activeRoute"],
                            "parameters": {"model": model, "accent": accent},
                            "safetyTier": "confirmation_required" if voice_gate else ("guided_walkthrough" if active_sub == "teacher_ai" else "read_only"),
                            "identityScope": f"{envelope['displayRoleEn']} ({envelope['actorType']})",
                            "workspaceScope": f"{envelope['workspaceLabel']} · {envelope['activeScreen']}",
                        },
                        **({"confirmationGate": voice_gate} if voice_gate else {}),
                        "contextEnvelope": envelope,
                    }
            except Exception:
                continue

    res_obj = _build_teacher_reply(message or "hello", is_ar, accent, envelope, active_sub)
    if voice_gate:
        res_obj["confirmationGate"] = voice_gate
        res_obj["executionTrace"]["safetyTier"] = "confirmation_required"
    return res_obj


@router.post("/api/ai/concierge-tts")
async def eventledger_concierge_tts(
    request: Request,
    auth: AuthContext = Depends(get_current_auth),
):
    check_endpoint_rate_limit(request, "ai.concierge_tts", max_requests=20, window_seconds=60)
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
    locale = str(body.get("locale") or ("ar-YE" if has_ar and accent != "msa" else "ar-SA" if has_ar else "en-US"))
    style_prefix = (
        _ACCENT_STYLES[accent]["tts_style"]
        if has_ar
        else "Speak the following text in a warm, natural, conversational English hospitality concierge voice:"
    )
    payload_bytes = json.dumps(
        {
            "contents": [{"parts": [{"text": f"{style_prefix}\n\n{text}"}]}],
            "generationConfig": {
                "responseModalities": ["AUDIO"],
                "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice}}},
            },
        },
        ensure_ascii=False,
    ).encode("utf-8")

    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent",
                content=payload_bytes,
                headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
            )
            if resp.status_code != 200:
                return JSONResponse(status_code=502, content={"error": "Neural TTS temporarily unavailable."})
            raw = resp.json()
        parts = raw.get("candidates", [{}])[0].get("content", {}).get("parts", [])
        inline = next((p.get("inlineData") for p in parts if isinstance(p, dict) and isinstance(p.get("inlineData"), dict) and p["inlineData"].get("data")), None)
        if not inline:
            return JSONResponse(status_code=502, content={"error": "Neural TTS returned empty audio."})

        mime = str(inline.get("mimeType") or "audio/L16;codec=pcm;rate=24000")
        b64_data = str(inline["data"])
        if "pcm" in mime.lower() or "l16" in mime.lower():
            m_rate = re.search(r"rate=(\d+)", mime)
            rate = int(m_rate.group(1)) if m_rate else 24000
            wav_bytes = _pcm_to_wav(base64.b64decode(b64_data), rate)
            return {
                "audioDataUrl": f"data:audio/wav;base64,{base64.b64encode(wav_bytes).decode('ascii')}",
                "mimeType": "audio/wav",
                "voice": voice,
                "accent": accent,
                "locale": locale,
                "provider": "gemini-tts",
            }
        clean_mime = mime.split(";")[0].strip() or "audio/mpeg"
        return {
            "audioDataUrl": f"data:{clean_mime};base64,{b64_data}",
            "mimeType": clean_mime,
            "voice": voice,
            "accent": accent,
            "locale": locale,
            "provider": "gemini-tts",
        }
    except Exception:
        return JSONResponse(status_code=502, content={"error": "Neural TTS temporarily unavailable."})

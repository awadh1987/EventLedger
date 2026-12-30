"""Phase 7 Multi-Identity AI, Yemeni Coworker, Executor Confirmation Gate & PDF Export Service."""
from __future__ import annotations

from datetime import datetime, timedelta
from decimal import Decimal
import html
import json
import re
from typing import Any, AsyncGenerator, Literal, Optional
import uuid

from fastapi import HTTPException
from sqlalchemy import and_, desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import AuthContext, derive_portal_realm, verify_event_access
from app.models.accounting import Invoice, InvoiceStatus, PaymentMilestone
from app.models.agent import (
    AgentActionAudit,
    AgentActionStatus,
    AgentAttachment,
    AgentAttachmentAdoptionStatus,
    AgentConversation,
    AgentIdentityMode,
    AgentInputMode,
    AgentMemoryItem,
    AgentMessage,
    AgentMessageRole,
    AgentUserPreference,
)
from app.models.base import RecordLifecycle, utcnow
from app.models.events import (
    AuditLog,
    DraftStatus,
    DraftType,
    Event,
    EventDraft,
    EventMessage,
    EventStatus,
    GatePass,
    HOLD_EVENT_STATUSES,
    is_hold_status,
    normalize_event_status_value,
)
from app.models.events_extensions import EventGuest
from app.models.governance import ChangeApprovalRequest, GovernanceRequestStatus
from app.models.tenant import SubscriptionStatus, Tenant, TenantBranding
from app.models.users import EventDelegate, StaffRole, User, UserType
from app.models.venue import Hall, InventoryItem
from app.services.agent_gemini_service import AgentGeminiService
from app.services.agent_security_service import (
    clean_speech_text,
    polish_spoken_text,
    redact_agent_payload,
    redact_agent_text,
    sanitize_untrusted_input,
    split_into_speech_clauses,
)
from app.services.availability_service import AvailabilityService
from app.services.backup_service import BackupService
from app.services.comms_service import CommsService
from app.services.entitlement_service import TIER_CATALOG, log_platform_audit
from app.services.hold_policy_service import HoldPolicyService
from app.services.import_export_service import ImportExportService
from app.services.location_service import serialize_location
from app.services.public_agenda_service import PublicAgendaService

# ---------------------------------------------------------------------------
# Yemeni Multi-Accent Lexicon & Normalization
# ---------------------------------------------------------------------------

YEMENI_LEXICON_MAP: tuple[tuple[str, str, str], ...] = (
    (r"(?:شتي|أشتي|اشتي|أبغى|ابغى|بغيت|أريد|عايز|نبغى)", "request_intent", "أريد / طلب"),
    (r"(?:مقيل|المقيل|عصر|العصر|بعد\s+الظهر)", "AFTERNOON_MAQIL", "فترة المقيل / العصر"),
    (r"(?:سهرة|السهرة|زفة|الزفة|مساء|المساء|ليل)", "EVENING_ZAFFA", "فترة السهرة / الزفة"),
    (r"(?:زفة|الزفة|زفه|الزفه|زفّة)", "ZAFFA_PROCESSION", "الزفة (موكب العريس أو العروس)"),
    (r"(?:قاعة\s+(?:ال)?رجال|قاعه\s+(?:ال)?رجال|للرجال|قسم\s+الرجال)", "MENS_HALL", "قاعة الرجال"),
    (r"(?:قاعة\s+(?:ال)?نساء|قاعه\s+(?:ال)?نساء|للنساء|الحريم|النسوان|قسم\s+النساء)", "WOMENS_HALL", "قاعة النساء"),
    (r"(?:القاعتين|دمج\s+القاعتين|مع\s+بعض)", "COMBINED_HALLS", "دمج القاعتين"),
    (r"(?:بوفيه|البوفيه|بوفية|البوفية|buffet)", "BUFFET_CATERING", "البوفيه وخدمة الطعام"),
    (r"(?:عربون|العربون|عربونه|دفعة\s+التأكيد|تثبيت)", "DEPOSIT_PAYMENT", "دفعة تأكيد / عربون"),
    (r"(?:كشوفات|الكشوفات|كشوف|كشف\s+(?:المعازيم|الضيوف|الحساب|الأسماء)|قائمة\s+(?:المعازيم|الضيوف))", "GUEST_LISTS", "الكشوفات (قوائم الضيوف أو كشف الحساب)"),
    (r"(?:بكم|كم\s+(?:السعر|الحساب|القيمة|يجي|المبلغ))", "PRICE_INQUIRY", "استفسار عن السعر"),
    (r"(?:الكريمي|كريمي|Kuraimi)", "KURAIMI", "بنك الكريمي"),
    (r"(?:جيب|محفظة\s+جيب|Jaib)", "JAIB", "محفظة جيب"),
    (r"(?:جوالي|Jawali)", "JAWALI", "محفظة جوالي"),
    (r"(?:ون\s*كاش|ونكاش|OneCash)", "ONECASH", "محفظة ون كاش"),
    (r"(?:ريال\s+يمني|يمني|\bYER\b)", "YER", "الريال اليمني (YER)"),
    (r"(?:ريال\s+سعودي|سعودي|\bSAR\b)", "SAR", "الريال السعودي (SAR)"),
    (r"(?:دولار|\bUSD\b|\$)", "USD", "الدولار الأمريكي (USD)"),
)

_SANAANI_MARKERS = re.compile(r"(?:شتي|(?<![\w])به(?![\w])|قوى|ذا\s+الحين|ما\s*بش|مقيل)")
_TAIZZI_MARKERS = re.compile(r"(?:أشتي|حق\s+العرس|ذلحين|شتيك)")
_ADENI_MARKERS = re.compile(r"(?:أبغى|بغيت|با\s+ندفع|ايش\s+في|كذا)")
_HADHRAMI_MARKERS = re.compile(r"(?:شله|ذي\s+الحين|حضرموت|المكلا|سيئون|تريم|عشانا|قدني)")
_TIHAMI_MARKERS = re.compile(r"(?:أمقاعة|أمحجز|أمعربون)")

TOOL_METADATA: dict[str, dict[str, Any]] = {
    # PLATFORM tools
    "platform_tenant_health_summary": {
        "realm": "PLATFORM",
        "mutating": False,
        "title_ar": "تحليل صحة المنشآت والاشتراكات",
        "title_en": "Platform Tenant Health Summary",
    },
    "platform_tier_catalog_lookup": {
        "realm": "PLATFORM",
        "mutating": False,
        "title_ar": "دليل باقات وأسعار المنصة",
        "title_en": "SaaS Tier Pricing & Quotas Catalog",
    },
    "platform_backup_status": {
        "realm": "PLATFORM",
        "mutating": False,
        "title_ar": "حالة النسخ الاحتياطي للمنصة",
        "title_en": "Platform Backup & Purge Status",
    },
    "propose_tenant_quota_override": {
        "realm": "PLATFORM",
        "mutating": True,
        "title_ar": "تعديل حصص واشتراك منشأة (تجاوز إداري)",
        "title_en": "Override Tenant Quotas (Platform Audit Required)",
    },
    "propose_platform_backup_run": {
        "realm": "PLATFORM",
        "mutating": True,
        "title_ar": "تشغيل نسخة احتياطية كاملة للمنصة الآن",
        "title_en": "Run Full Platform DB Backup Now",
    },
    # STAFF tools
    "daily_ops_and_hold_briefing": {
        "realm": "STAFF",
        "mutating": False,
        "perm": ("bookings", "view"),
        "roles": {
            StaffRole.OWNER,
            StaffRole.ADMIN,
            StaffRole.SALES_MANAGER,
            StaffRole.SALES_REP,
            StaffRole.SALES,
            StaffRole.OPS_MANAGER,
            StaffRole.FINANCE,
            StaffRole.HEAD_CHEF,
            StaffRole.SECURITY,
        },
        "title_ar": "إيجاز التشغيل اليومي والحجوزات المؤقتة",
        "title_en": "Daily Operations & Hold Watch Briefing",
    },
    "check_hall_availability_and_pairing": {
        "realm": "STAFF",
        "mutating": False,
        "perm": ("catalog", "view"),
        "roles": {
            StaffRole.OWNER,
            StaffRole.ADMIN,
            StaffRole.SALES_MANAGER,
            StaffRole.SALES_REP,
            StaffRole.SALES,
            StaffRole.OPS_MANAGER,
            StaffRole.FINANCE,
        },
        "title_ar": "فحص توفر القاعات ودمج القاعات المتجاورة",
        "title_en": "Hall Availability & Multi-Hall Pairing Check",
    },
    "financial_pnl_and_deposit_summary": {
        "realm": "STAFF",
        "mutating": False,
        "perm": ("finance", "view"),
        "roles": {StaffRole.OWNER, StaffRole.ADMIN, StaffRole.FINANCE},
        "title_ar": "الملخص المالي والأرباح والتأمينات",
        "title_en": "Financial Revenue & Security Deposit Summary",
    },
    "release_provisional_hold": {
        "realm": "STAFF",
        "mutating": True,
        "perm": ("bookings", "edit"),
        "roles": {StaffRole.OWNER, StaffRole.ADMIN, StaffRole.SALES_MANAGER, StaffRole.OPS_MANAGER},
        "title_ar": "تحرير وإلغاء حجز مؤقت",
        "title_en": "Release Provisional Hold",
    },
    "extend_provisional_hold": {
        "realm": "STAFF",
        "mutating": True,
        "perm": ("bookings", "edit"),
        "roles": {StaffRole.OWNER, StaffRole.ADMIN, StaffRole.SALES_MANAGER},
        "title_ar": "تمديد مهلة حجز مؤقت",
        "title_en": "Extend Provisional Hold Window",
    },
    "update_event_beo_note": {
        "realm": "STAFF",
        "mutating": True,
        "perm": ("operations", "edit"),
        "roles": {StaffRole.OWNER, StaffRole.ADMIN, StaffRole.OPS_MANAGER, StaffRole.HEAD_CHEF},
        "title_ar": "إضافة مسودة تحديث أمر التشغيل BEO",
        "title_en": "Draft Event BEO Timeline Update",
    },
    "send_client_followup_reminder": {
        "realm": "STAFF",
        "mutating": True,
        "perm": ("bookings", "edit"),
        "roles": {StaffRole.OWNER, StaffRole.ADMIN, StaffRole.SALES_MANAGER},
        "title_ar": "إرسال تذكير للعميل عبر القنوات المعتمدة",
        "title_en": "Send Approved Client Follow-Up Reminder",
    },
    "verify_gate_pass_clearance": {
        "realm": "STAFF",
        "mutating": False,
        "perm": ("security", "edit"),
        "roles": {StaffRole.OWNER, StaffRole.ADMIN, StaffRole.OPS_MANAGER, StaffRole.SECURITY},
        "title_ar": "فحص تصريح البوابة والتحقق الصوتي من QR",
        "title_en": "Verify Gate QR Clearance & Voice Approval",
    },
    "confirm_gate_pass_checkin": {
        "realm": "STAFF",
        "mutating": True,
        "perm": ("security", "edit"),
        "roles": {StaffRole.OWNER, StaffRole.ADMIN, StaffRole.OPS_MANAGER, StaffRole.SECURITY},
        "title_ar": "تأكيد وتسجيل دخول الضيف عبر البوابة",
        "title_en": "Confirm & Log Gate Pass Check-In",
    },
    # CLIENT tools
    "my_events_and_milestones_summary": {
        "realm": "CLIENT",
        "mutating": False,
        "title_ar": "ملخص فعالياتي والدفعات والمواعيد",
        "title_en": "My Events, Contracts & Milestones Summary",
    },
    "venue_halls_and_gps_guide": {
        "realm": "CLIENT",
        "mutating": False,
        "title_ar": "معلومات القاعات وموقع الخرائط GPS",
        "title_en": "Venue Halls & GPS Directions Guide",
    },
    "submit_client_event_request_note": {
        "realm": "CLIENT",
        "mutating": True,
        "title_ar": "إرسال ملاحظة أو طلب لإدارة القاعة",
        "title_en": "Submit Event Note to Venue Coordinators",
    },
    "update_my_event_public_agenda_opt_in": {
        "realm": "CLIENT",
        "mutating": True,
        "title_ar": "تحديث خيار ظهور الفعالية في الأجندة العامة",
        "title_en": "Update Public Agenda Visibility Choice",
    },
}


_QR_PREF_TOKEN_RE = re.compile(r"\b(QR-[A-Za-z0-9_-]{3,100})\b", re.IGNORECASE)
_QR_URL_PARAM_RE = re.compile(r"(?:qr|qr_token|token)=([A-Za-z0-9_.:-]{4,120})", re.IGNORECASE)
_QR_GENERIC_RE = re.compile(r"([A-Za-z0-9][A-Za-z0-9_.:-]{4,119})")


def _mask_qr_preview(token: str) -> str:
    clean = (token or "").strip()
    if len(clean) <= 8:
        return "***"
    return f"{clean[:6]}***{clean[-4:]}"


def extract_and_sanitize_qr_token(raw_payload: str) -> dict[str, Any]:
    """Sanitize untrusted QR/OCR/camera text against prompt injection and extract pass token."""
    san = sanitize_untrusted_input(raw_payload or "", max_chars=2000)
    sanitized_text = san["sanitized_text"]
    candidate = ""

    pref_m = _QR_PREF_TOKEN_RE.search(sanitized_text)
    if pref_m:
        candidate = pref_m.group(1)
    else:
        url_m = _QR_URL_PARAM_RE.search(sanitized_text)
        if url_m:
            candidate = url_m.group(1)
        elif sanitized_text.strip().startswith("{") and sanitized_text.strip().endswith("}"):
            try:
                parsed = json.loads(sanitized_text)
                if isinstance(parsed, dict):
                    raw_val = parsed.get("qr_token") or parsed.get("qr") or parsed.get("token")
                    if raw_val:
                        candidate = str(raw_val).strip()
            except Exception:
                pass
        if not candidate:
            # Avoid extracting prompt-injection placeholder word as a token
            without_marker = sanitized_text.replace("[UNTRUSTED_DIRECTIVE_BLOCKED]", " ").replace("[REDACTED]", " ")
            parts = without_marker.strip().split()
            if len(parts) == 1:
                gen_m = _QR_GENERIC_RE.fullmatch(parts[0])
                if gen_m:
                    candidate = gen_m.group(1)

    candidate = candidate[:120].strip()
    return {
        "token": candidate,
        "qr_masked": _mask_qr_preview(candidate) if candidate else "",
        "injection_detected": bool(san["injection_detected"]),
        "flags": list(san["flags"]),
        "sanitized_text": sanitized_text,
    }


def detect_dialect_hint(text: str) -> str:
    if not text:
        return "MSA"
    if _SANAANI_MARKERS.search(text):
        return "YEMENI_SANAANI"
    if _TAIZZI_MARKERS.search(text):
        return "YEMENI_TAIZZI"
    if _ADENI_MARKERS.search(text):
        return "YEMENI_ADENI"
    if _HADHRAMI_MARKERS.search(text):
        return "YEMENI_HADHRAMI"
    if _TIHAMI_MARKERS.search(text):
        return "YEMENI_TIHAMI"
    if re.search(r"[\u0600-\u06FF]", text):
        return "MSA"
    return "EN"


def normalize_yemeni_venue_query(raw_text: str) -> dict[str, Any]:
    """Extract normalized session blocks, wallets, currencies, and dialect hints."""
    tokens: list[dict[str, str]] = []
    seen_codes: set[str] = set()
    for pat, code, label_ar in YEMENI_LEXICON_MAP:
        if re.search(pat, raw_text or "", re.IGNORECASE):
            if code not in seen_codes:
                seen_codes.add(code)
                tokens.append({"code": code, "label_ar": label_ar})
    return {
        "dialect_detected": detect_dialect_hint(raw_text),
        "matched_terms": tokens,
        "codes": sorted(seen_codes),
    }


def _localized_tenant_name(raw_name: Optional[str], locale: str = "ar") -> str:
    raw = (raw_name or "").strip()
    if not raw:
        return "إيفنت ليدجر" if locale == "ar" else "EventLedger"
    parts = [p.strip() for p in raw.split("|") if p.strip()]
    if len(parts) > 1:
        if locale == "ar":
            ar_p = next((p for p in parts if re.search(r"[\u0600-\u06FF]", p)), None)
            if ar_p:
                return ar_p
        else:
            en_p = next((p for p in parts if re.search(r"[A-Za-z]", p) and not re.search(r"[\u0600-\u06FF]", p)), None)
            if en_p:
                return en_p
    return parts[0]


def _serialize_pref(pref: AgentUserPreference) -> dict[str, Any]:
    return {
        "ui_icon_hidden": bool(pref.ui_icon_hidden),
        "hide_mode": pref.hide_mode,
        "voice_enabled": bool(pref.voice_enabled),
        "voice_gender": pref.voice_gender,
        "voice_tone": pref.voice_tone,
        "preferred_dialect": pref.preferred_dialect,
        "speaking_rate": float(pref.speaking_rate),
        "speaker_match_opt_in": bool(pref.speaker_match_opt_in),
        "face_unlock_opt_in": bool(pref.face_unlock_opt_in),
        "updated_at": pref.updated_at.isoformat(),
    }


def _serialize_conversation(conv: AgentConversation) -> dict[str, Any]:
    return {
        "id": str(conv.id),
        "tenant_id": str(conv.tenant_id) if conv.tenant_id else None,
        "portal_realm": conv.portal_realm,
        "user_id": str(conv.user_id),
        "identity_mode": conv.identity_mode,
        "title": redact_agent_text(conv.title),
        "is_pinned": bool(conv.is_pinned),
        "is_archived": bool(conv.is_archived),
        "archived_at": conv.archived_at.isoformat() if conv.archived_at else None,
        "last_message_at": conv.last_message_at.isoformat(),
        "created_at": conv.created_at.isoformat(),
    }


def _serialize_message(msg: AgentMessage) -> dict[str, Any]:
    return {
        "id": str(msg.id),
        "conversation_id": str(msg.conversation_id),
        "role": msg.role,
        "content": redact_agent_text(msg.content),
        "spoken_content": redact_agent_text(msg.spoken_content or "") if msg.spoken_content else None,
        "input_mode": msg.input_mode,
        "tool_calls_json": redact_agent_payload(msg.tool_calls_json) if msg.tool_calls_json else None,
        "action_status": msg.action_status,
        "spoken_chars_count": msg.spoken_chars_count,
        "created_at": msg.created_at.isoformat(),
    }


def _serialize_action_audit(act: AgentActionAudit) -> dict[str, Any]:
    return {
        "action_id": str(act.id),
        "tool_name": act.tool_name,
        "arguments_json": redact_agent_payload(act.arguments_json or {}),
        "preview_summary": redact_agent_payload(act.preview_summary) if act.preview_summary else None,
        "confirmed_by_user": bool(act.confirmed_by_user),
        "execution_status": act.execution_status,
        "result_summary": redact_agent_payload(act.result_summary) if act.result_summary else None,
        "expires_at": act.expires_at.isoformat() if act.expires_at else None,
        "executed_at": act.executed_at.isoformat() if act.executed_at else None,
        "created_at": act.created_at.isoformat(),
    }


def _identity_for_auth(auth: AuthContext) -> tuple[str, str]:
    realm = derive_portal_realm(auth.user.user_type)
    if realm == "PLATFORM":
        return "PLATFORM", AgentIdentityMode.PLATFORM_STRATEGIST.value
    if realm == "STAFF":
        return "STAFF", AgentIdentityMode.TENANT_COWORKER.value
    return "CLIENT", AgentIdentityMode.CLIENT_CONCIERGE.value


def _is_tool_authorized(auth: AuthContext, tool_name: str) -> bool:
    meta = TOOL_METADATA.get(tool_name)
    if not meta:
        return False
    realm, _ = _identity_for_auth(auth)
    if meta["realm"] != realm:
        return False
    if realm == "PLATFORM":
        return auth.user.user_type == UserType.SUPER_ADMIN
    if realm == "CLIENT":
        return auth.user.user_type in (
            UserType.CLIENT_PRIMARY,
            UserType.CLIENT_DELEGATE,
            UserType.EXTERNAL_VENDOR,
        )
    # STAFF realm: enforce explicit staff role OR effective RBAC permission matrix
    allowed_roles: Optional[set[StaffRole]] = meta.get("roles")
    perm: Optional[tuple[str, str]] = meta.get("perm")
    if auth.staff_role == StaffRole.OWNER:
        return True
    sec_acts = auth.permissions.get(perm[0]) if (perm and perm[0] in auth.permissions) else None
    if tool_name in ("verify_gate_pass_clearance", "confirm_gate_pass_checkin"):
        if sec_acts is not None:
            return "edit" in sec_acts or "approve" in sec_acts
        return bool(allowed_roles and auth.staff_role in allowed_roles)
    if perm and perm[1] in (auth.permissions.get(perm[0]) or []):
        return True
    if allowed_roles and auth.staff_role in allowed_roles:
        # Respect explicit custom-stripped permissions if permissions dict explicitly empties that module
        if perm and perm[0] in auth.permissions and len(auth.permissions.get(perm[0]) or []) == 0:
            return False
        return True
    return False


_STAFF_ROLE_LABELS: dict[StaffRole, tuple[str, str]] = {
    StaffRole.OWNER: ("المالك", "Owner"),
    StaffRole.ADMIN: ("مدير النظام", "Admin"),
    StaffRole.SALES_MANAGER: ("مدير المبيعات", "Sales Manager"),
    StaffRole.SALES_REP: ("المبيعات", "Sales"),
    StaffRole.SALES: ("المبيعات", "Sales"),
    StaffRole.OPS_MANAGER: ("مدير التشغيل", "Operations Manager"),
    StaffRole.FINANCE: ("المالية", "Finance"),
    StaffRole.HEAD_CHEF: ("الشيف التنفيذي", "Head Chef"),
    StaffRole.SECURITY: ("بوابة الأمن", "Security Gate"),
}


def _localized_role_label(staff_role: Optional[StaffRole], locale: str) -> str:
    if staff_role and staff_role in _STAFF_ROLE_LABELS:
        ar_lbl, en_lbl = _STAFF_ROLE_LABELS[staff_role]
        return ar_lbl if locale == "ar" else en_lbl
    return "فريق القاعة" if locale == "ar" else "Staff"


def _assistant_display_name(locale: str) -> str:
    return "مساعد القاعة الذكي" if locale == "ar" else "Smart Hall Assistant"


def _first_name(full_name: Optional[str]) -> str:
    clean = redact_agent_text((full_name or "").strip())
    if not clean:
        return ""
    return clean.split()[0][:40]


_ARABIC_INTENT_TRANS = str.maketrans("أإآٱىة", "اااايه")


_clean_speech_text = clean_speech_text


def _normalize_intent_text(text: str) -> str:
    no_tashkeel = re.sub(r"[\u064b-\u065f\u0670]", "", text or "")
    return re.sub(r"\s+", " ", no_tashkeel.translate(_ARABIC_INTENT_TRANS)).strip().lower()


def _build_suggested_prompts(
    auth: AuthContext,
    realm: str,
    *,
    context_intent: Optional[str] = None,
    active_tool: Optional[str] = None,
) -> list[dict[str, Any]]:
    """Build interactive follow-up chips strictly filtered to authorized tools."""
    candidates: list[dict[str, Any]] = []

    overview_chip = {
        "label_ar": "نبذة عن النظام",
        "label_en": "About System",
        "prompt_ar": "تحدثني قليلاً عن هذا النظام وما يمكنك فعله",
        "prompt_en": "Tell me about this system and what you can do",
        "tool_name": None,
        "mutating": False,
    }

    if realm == "PLATFORM":
        candidates.extend(
            [
                {
                    "label_ar": "صحة المنشآت",
                    "label_en": "Tenant Health",
                    "prompt_ar": "اعرض ملخص صحة المنشآت والاشتراكات",
                    "prompt_en": "Show platform tenant health summary",
                    "tool_name": "platform_tenant_health_summary",
                    "mutating": False,
                },
                {
                    "label_ar": "الباقات والأسعار",
                    "label_en": "Plans & Pricing",
                    "prompt_ar": "اعرض باقات وأسعار المنصة",
                    "prompt_en": "Show SaaS tier pricing & quotas",
                    "tool_name": "platform_tier_catalog_lookup",
                    "mutating": False,
                },
                {
                    "label_ar": "النسخ الاحتياطي",
                    "label_en": "Backup Status",
                    "prompt_ar": "ما هي حالة النسخ الاحتياطي للمنصة؟",
                    "prompt_en": "Check platform backup and purge status",
                    "tool_name": "platform_backup_status",
                    "mutating": False,
                },
            ]
        )
    elif realm == "STAFF":
        if auth.staff_role == StaffRole.SECURITY:
            candidates.append(
                {
                    "label_ar": "ماسح البوابة المباشر",
                    "label_en": "Open Gate Camera",
                    "prompt_ar": "فحص تصريح البوابة بالكاميرا",
                    "prompt_en": "Scan gate QR pass with live camera",
                    "tool_name": "verify_gate_pass_clearance",
                    "mutating": False,
                }
            )
        candidates.extend(
            [
                {
                    "label_ar": "إيجاز اليوم والحجوزات",
                    "label_en": "Daily Ops & Holds",
                    "prompt_ar": "أعطني إيجاز التشغيل اليومي والحجوزات المؤقتة",
                    "prompt_en": "Give me today's operations and holds briefing",
                    "tool_name": "daily_ops_and_hold_briefing",
                    "mutating": False,
                },
                {
                    "label_ar": "القاعات والأسعار",
                    "label_en": "Halls & Pricing",
                    "prompt_ar": "افحص القاعات المتاحة لفترات المقيل والزفة",
                    "prompt_en": "Check hall availability and Maqil/Zaffa pricing",
                    "tool_name": "check_hall_availability_and_pairing",
                    "mutating": False,
                },
                {
                    "label_ar": "الملخص المالي",
                    "label_en": "Financial Summary",
                    "prompt_ar": "أعطني الملخص المالي والأرباح والتأمينات",
                    "prompt_en": "Show financial revenue and security deposit summary",
                    "tool_name": "financial_pnl_and_deposit_summary",
                    "mutating": False,
                },
            ]
        )
        if auth.staff_role != StaffRole.SECURITY:
            candidates.append(
                {
                    "label_ar": "ماسح البوابة المباشر",
                    "label_en": "Open Gate Camera",
                    "prompt_ar": "فحص تصريح البوابة بالكاميرا",
                    "prompt_en": "Scan gate QR pass with live camera",
                    "tool_name": "verify_gate_pass_clearance",
                    "mutating": False,
                }
            )
        candidates.append(
            {
                "label_ar": "قراءة إيصال أو ملف",
                "label_en": "Scan Receipt / File",
                "prompt_ar": "كيف أرفع إيصال حوالة أو ملف ضيوف لقراءته؟",
                "prompt_en": "How can I scan a payment receipt or import a file?",
                "tool_name": None,
                "mutating": False,
            }
        )
    else:
        candidates.extend(
            [
                {
                    "label_ar": "فعالياتي والدفعات",
                    "label_en": "My Events & Milestones",
                    "prompt_ar": "اعرض ملخص فعالياتي والدفعات والمواعيد",
                    "prompt_en": "Show my events, contracts, and payment milestones",
                    "tool_name": "my_events_and_milestones_summary",
                    "mutating": False,
                },
                {
                    "label_ar": "القاعات والموقع GPS",
                    "label_en": "Halls & GPS Map",
                    "prompt_ar": "أرني معلومات القاعات وخريطة الموقع GPS",
                    "prompt_en": "Show venue halls and GPS map directions",
                    "tool_name": "venue_halls_and_gps_guide",
                    "mutating": False,
                },
                {
                    "label_ar": "إرسال ملاحظة أو إيصال",
                    "label_en": "Send Note / Receipt",
                    "prompt_ar": "كيف أرسل ملاحظة لإدارة القاعة أو أرفع إيصال الدفع؟",
                    "prompt_en": "How can I send a note or upload a receipt to the venue?",
                    "tool_name": None,
                    "mutating": False,
                },
            ]
        )

    if context_intent != "SYSTEM_OVERVIEW":
        insert_idx = 2 if len(candidates) >= 2 else len(candidates)
        candidates.insert(insert_idx, overview_chip)

    filtered: list[dict[str, Any]] = []
    for c in candidates:
        tname = c.get("tool_name")
        if tname:
            if not _is_tool_authorized(auth, str(tname)):
                continue
            if active_tool and str(tname) == active_tool and str(tname) != "verify_gate_pass_clearance":
                continue
        filtered.append(c)
        if len(filtered) >= 4:
            break
    return filtered


def _allowed_tools_for_auth(auth: AuthContext) -> list[dict[str, Any]]:
    out = []
    for name, meta in TOOL_METADATA.items():
        if _is_tool_authorized(auth, name):
            out.append(
                {
                    "tool_name": name,
                    "mutating": bool(meta["mutating"]),
                    "requires_confirmation": bool(meta["mutating"]),
                    "title_ar": meta["title_ar"],
                    "title_en": meta["title_en"],
                }
            )
    return out


class AgentService:
    """Core orchestrator for Phase 7 Multi-Identity Agent & Confirmation-Gated Execution."""

    @staticmethod
    async def get_or_create_preferences(
        db: AsyncSession,
        auth: AuthContext,
    ) -> AgentUserPreference:
        realm, _ = _identity_for_auth(auth)
        stmt = select(AgentUserPreference).where(
            AgentUserPreference.user_id == auth.user.id,
            AgentUserPreference.portal_realm == realm,
        )
        if auth.tenant_id is None:
            stmt = stmt.where(AgentUserPreference.tenant_id.is_(None))
        else:
            stmt = stmt.where(AgentUserPreference.tenant_id == auth.tenant_id)
        pref = (await db.execute(stmt)).scalar_one_or_none()
        if pref is None:
            pref = AgentUserPreference(
                user_id=auth.user.id,
                tenant_id=auth.tenant_id if realm != "PLATFORM" else None,
                portal_realm=realm,
                ui_icon_hidden=False,
                hide_mode="VISIBLE",
                voice_enabled=True,
                voice_gender="FEMALE",
                voice_tone="HOSPITABLE" if realm == "CLIENT" else "EXECUTIVE",
                preferred_dialect="AUTO",
                speaking_rate=Decimal("1.00"),
                speaker_match_opt_in=False,
                face_unlock_opt_in=False,
            )
            db.add(pref)
            await db.commit()
            await db.refresh(pref)
        return pref

    @staticmethod
    async def update_preferences(
        db: AsyncSession,
        auth: AuthContext,
        updates: dict[str, Any],
    ) -> AgentUserPreference:
        pref = await AgentService.get_or_create_preferences(db, auth)
        if "ui_icon_hidden" in updates and updates["ui_icon_hidden"] is not None:
            pref.ui_icon_hidden = bool(updates["ui_icon_hidden"])
        if "hide_mode" in updates and updates["hide_mode"]:
            pref.hide_mode = str(updates["hide_mode"]).upper()
            if pref.hide_mode == "VISIBLE":
                pref.ui_icon_hidden = False
            elif pref.hide_mode in ("HIDDEN_SESSION", "HIDDEN_ALWAYS"):
                pref.ui_icon_hidden = True
        if "voice_enabled" in updates and updates["voice_enabled"] is not None:
            pref.voice_enabled = bool(updates["voice_enabled"])
        if "voice_gender" in updates and updates["voice_gender"]:
            pref.voice_gender = str(updates["voice_gender"]).upper()
        if "voice_tone" in updates and updates["voice_tone"]:
            pref.voice_tone = str(updates["voice_tone"]).upper()
        if "preferred_dialect" in updates and updates["preferred_dialect"]:
            pref.preferred_dialect = str(updates["preferred_dialect"]).upper()
        if "speaking_rate" in updates and updates["speaking_rate"] is not None:
            pref.speaking_rate = Decimal(str(updates["speaking_rate"])).quantize(Decimal("0.01"))
        if "speaker_match_opt_in" in updates and updates["speaker_match_opt_in"] is not None:
            pref.speaker_match_opt_in = bool(updates["speaker_match_opt_in"])
        if "face_unlock_opt_in" in updates and updates["face_unlock_opt_in"] is not None:
            pref.face_unlock_opt_in = bool(updates["face_unlock_opt_in"])
        pref.updated_at = utcnow()
        await db.commit()
        await db.refresh(pref)
        return pref

    @staticmethod
    async def resolve_session_profile(
        db: AsyncSession,
        auth: AuthContext,
        locale: str = "ar",
    ) -> dict[str, Any]:
        realm, identity_mode = _identity_for_auth(auth)
        pref = await AgentService.get_or_create_preferences(db, auth)
        tenant: Optional[Tenant] = None
        if realm != "PLATFORM" and auth.tenant_id:
            tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
        venue_ar = _localized_tenant_name(tenant.name, "ar") if tenant else "إيفنت ليدجر"
        venue_en = _localized_tenant_name(tenant.name, "en") if tenant else "EventLedger"

        if identity_mode == AgentIdentityMode.PLATFORM_STRATEGIST.value:
            persona_title_ar = "مساعد القاعة الذكي — مستشار المنصة السيادي (EventLedger)"
            persona_title_en = "Smart Hall Assistant — Platform Strategist (EventLedger)"
            greeting_ar = (
                f"أهلاً {auth.user.full_name}، أنا مساعد القاعة الذكي على مستوى المنصة لمراقبة صحة المنشآت والحوكمة والنسخ الاحتياطي."
            )
            greeting_en = (
                f"Welcome {auth.user.full_name}. I am your Smart Hall Assistant (Platform Strategist) for cross-tenant analytics, governance, and backups."
            )
        elif identity_mode == AgentIdentityMode.TENANT_COWORKER.value:
            role_ar = _localized_role_label(auth.staff_role, "ar")
            role_en = _localized_role_label(auth.staff_role, "en")
            if auth.staff_role == StaffRole.SECURITY:
                persona_title_ar = f"مساعد القاعة الذكي — {venue_ar} (بوابة الأمن)"
                persona_title_en = f"Smart Hall Assistant — {venue_en} (Security Gate)"
                greeting_ar = (
                    f"أهلاً {auth.user.full_name}، أنا مساعد القاعة الذكي لبوابة {venue_ar}. "
                    f"يمكنك مسح تصاريح QR مباشرة بالكاميرا للتحقق الفوري والنطق الصوتي."
                )
                greeting_en = (
                    f"Hello {auth.user.full_name}, I am your Smart Hall Assistant at {venue_en} Security Gate. "
                    f"Scan guest QR passes with the live camera for instant verification and spoken clearance."
                )
            else:
                persona_title_ar = f"مساعد القاعة الذكي — {venue_ar} ({role_ar})"
                persona_title_en = f"Smart Hall Assistant — {venue_en} ({role_en})"
                greeting_ar = (
                    f"أهلاً {auth.user.full_name}، أنا مساعد القاعة الذكي في {venue_ar} ({role_ar}). "
                    f"يسعدني مساعدتك في متابعة القاعات والحجوزات والتشغيل أو قراءة الإيصالات والملفات ضمن صلاحياتك."
                )
                greeting_en = (
                    f"Hello {auth.user.full_name}, I am your Smart Hall Assistant for {venue_en} ({role_en}). "
                    f"Ask me about halls, provisional holds, operations, or upload receipts and files within your role permissions."
                )
        else:
            persona_title_ar = f"مساعد القاعة الذكي — {venue_ar} (بوابة العميل)"
            persona_title_en = f"Smart Hall Assistant — {venue_en} (Client Concierge)"
            greeting_ar = (
                f"مرحباً بك {auth.user.full_name} في {venue_ar}! أنا مساعد القاعة الذكي لمتابعة فعاليتك، "
                f"مواعيد الدفعات، خريطة القاعات GPS، وقوائم الضيوف."
            )
            greeting_en = (
                f"Welcome {auth.user.full_name} to {venue_en}! I am your Smart Hall Assistant for tracking your event, "
                f"payment milestones, GPS hall directions, and guest coordination."
            )

        return {
            "portal_realm": realm,
            "identity_mode": identity_mode,
            "user_id": str(auth.user.id),
            "user_name": auth.user.full_name,
            "user_type": auth.user.user_type.value,
            "staff_role": auth.staff_role.value if auth.staff_role else None,
            "tenant_id": str(tenant.id) if tenant else None,
            "tenant_slug": tenant.slug if tenant else None,
            "tenant_name_ar": venue_ar if tenant else None,
            "tenant_name_en": venue_en if tenant else None,
            "persona_title": persona_title_ar if locale == "ar" else persona_title_en,
            "persona_title_ar": persona_title_ar,
            "persona_title_en": persona_title_en,
            "greeting": greeting_ar if locale == "ar" else greeting_en,
            "greeting_ar": greeting_ar,
            "greeting_en": greeting_en,
            "allowed_tools": _allowed_tools_for_auth(auth),
            "suggested_prompts": _build_suggested_prompts(auth, realm),
            "preferences": _serialize_pref(pref),
            "llm_configured": AgentGeminiService.is_configured(),
            "cloud_tts_available": AgentGeminiService.is_configured(),
            "llm_model": AgentGeminiService.get_configured_model(),
        }

    # -----------------------------------------------------------------------
    # Scoped Memory CRUD
    # -----------------------------------------------------------------------

    @staticmethod
    async def list_memory(db: AsyncSession, auth: AuthContext) -> list[dict[str, Any]]:
        realm, _ = _identity_for_auth(auth)
        stmt = select(AgentMemoryItem).where(
            AgentMemoryItem.user_id == auth.user.id,
            AgentMemoryItem.portal_realm == realm,
        )
        if realm == "PLATFORM":
            stmt = stmt.where(AgentMemoryItem.tenant_id.is_(None))
        else:
            stmt = stmt.where(AgentMemoryItem.tenant_id == auth.tenant_id)
        rows = (await db.execute(stmt.order_by(AgentMemoryItem.updated_at.desc()))).scalars().all()
        return [
            {
                "id": str(r.id),
                "memory_key": r.memory_key,
                "memory_value": redact_agent_text(r.memory_value),
                "category": r.category,
                "confidence": float(r.confidence),
                "updated_at": r.updated_at.isoformat(),
            }
            for r in rows
        ]

    @staticmethod
    async def upsert_memory(
        db: AsyncSession,
        auth: AuthContext,
        *,
        memory_key: str,
        memory_value: str,
        category: str = "preference",
        confidence: float = 1.0,
    ) -> dict[str, Any]:
        realm, _ = _identity_for_auth(auth)
        clean_key = re.sub(r"[^a-zA-Z0-9_.:-]", "_", memory_key.strip())[:120]
        if not clean_key:
            raise HTTPException(status_code=422, detail="Invalid memory_key")
        sanitized_val = sanitize_untrusted_input(memory_value, max_chars=500)["sanitized_text"]
        stmt = select(AgentMemoryItem).where(
            AgentMemoryItem.user_id == auth.user.id,
            AgentMemoryItem.portal_realm == realm,
            AgentMemoryItem.memory_key == clean_key,
        )
        if realm == "PLATFORM":
            stmt = stmt.where(AgentMemoryItem.tenant_id.is_(None))
        else:
            stmt = stmt.where(AgentMemoryItem.tenant_id == auth.tenant_id)
        item = (await db.execute(stmt)).scalar_one_or_none()
        now = utcnow()
        if item is None:
            item = AgentMemoryItem(
                tenant_id=None if realm == "PLATFORM" else auth.tenant_id,
                portal_realm=realm,
                user_id=auth.user.id,
                memory_key=clean_key,
                memory_value=sanitized_val,
                category=category.lower(),
                confidence=Decimal(str(confidence)).quantize(Decimal("0.01")),
                updated_at=now,
            )
            db.add(item)
        else:
            item.memory_value = sanitized_val
            item.category = category.lower()
            item.confidence = Decimal(str(confidence)).quantize(Decimal("0.01"))
            item.updated_at = now
        await db.commit()
        await db.refresh(item)
        return {
            "id": str(item.id),
            "memory_key": item.memory_key,
            "memory_value": item.memory_value,
            "category": item.category,
            "confidence": float(item.confidence),
            "updated_at": item.updated_at.isoformat(),
        }

    @staticmethod
    async def delete_memory_item(db: AsyncSession, auth: AuthContext, memory_id: uuid.UUID) -> dict[str, str]:
        realm, _ = _identity_for_auth(auth)
        stmt = select(AgentMemoryItem).where(
            AgentMemoryItem.id == memory_id,
            AgentMemoryItem.user_id == auth.user.id,
            AgentMemoryItem.portal_realm == realm,
        )
        if realm == "PLATFORM":
            stmt = stmt.where(AgentMemoryItem.tenant_id.is_(None))
        else:
            stmt = stmt.where(AgentMemoryItem.tenant_id == auth.tenant_id)
        item = (await db.execute(stmt)).scalar_one_or_none()
        if not item:
            raise HTTPException(status_code=404, detail="Memory item not found")
        await db.delete(item)
        await db.commit()
        return {"status": "DELETED"}

    @staticmethod
    async def clear_memory(db: AsyncSession, auth: AuthContext) -> dict[str, Any]:
        realm, _ = _identity_for_auth(auth)
        stmt = select(AgentMemoryItem).where(
            AgentMemoryItem.user_id == auth.user.id,
            AgentMemoryItem.portal_realm == realm,
        )
        if realm == "PLATFORM":
            stmt = stmt.where(AgentMemoryItem.tenant_id.is_(None))
        else:
            stmt = stmt.where(AgentMemoryItem.tenant_id == auth.tenant_id)
        rows = (await db.execute(stmt)).scalars().all()
        for r in rows:
            await db.delete(r)
        await db.commit()
        return {"status": "CLEARED", "deleted_count": len(rows)}

    # -----------------------------------------------------------------------
    # Conversations CRUD, Archive & Search
    # -----------------------------------------------------------------------

    @staticmethod
    async def _get_owned_conversation(
        db: AsyncSession,
        auth: AuthContext,
        conversation_id: uuid.UUID,
        *,
        allow_deleted: bool = False,
    ) -> AgentConversation:
        realm, _ = _identity_for_auth(auth)
        stmt = select(AgentConversation).where(
            AgentConversation.id == conversation_id,
            AgentConversation.user_id == auth.user.id,
            AgentConversation.portal_realm == realm,
        )
        if realm == "PLATFORM":
            stmt = stmt.where(AgentConversation.tenant_id.is_(None))
        else:
            stmt = stmt.where(AgentConversation.tenant_id == auth.tenant_id)
        if not allow_deleted:
            stmt = stmt.where(AgentConversation.is_deleted == False)  # noqa: E712
        conv = (await db.execute(stmt)).scalar_one_or_none()
        if not conv:
            raise HTTPException(status_code=404, detail="Agent conversation not found")
        return conv

    @staticmethod
    async def create_conversation(
        db: AsyncSession,
        auth: AuthContext,
        *,
        title: Optional[str] = None,
        locale: str = "ar",
    ) -> AgentConversation:
        realm, identity_mode = _identity_for_auth(auth)
        default_title = (
            "محادثة مع مساعد القاعة الذكي" if locale == "ar" else "Smart Hall Assistant Chat"
        )
        clean_title = redact_agent_text((title or default_title).strip())[:255] or default_title
        conv = AgentConversation(
            tenant_id=None if realm == "PLATFORM" else auth.tenant_id,
            portal_realm=realm,
            user_id=auth.user.id,
            identity_mode=identity_mode,
            title=clean_title,
            last_message_at=utcnow(),
        )
        db.add(conv)
        await db.commit()
        await db.refresh(conv)
        return conv

    @staticmethod
    async def list_conversations(
        db: AsyncSession,
        auth: AuthContext,
        *,
        archived: Optional[bool] = False,
        q: Optional[str] = None,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        realm, _ = _identity_for_auth(auth)
        stmt = select(AgentConversation).where(
            AgentConversation.user_id == auth.user.id,
            AgentConversation.portal_realm == realm,
            AgentConversation.is_deleted == False,  # noqa: E712
        )
        if realm == "PLATFORM":
            stmt = stmt.where(AgentConversation.tenant_id.is_(None))
        else:
            stmt = stmt.where(AgentConversation.tenant_id == auth.tenant_id)
        if archived is not None:
            stmt = stmt.where(AgentConversation.is_archived == archived)

        if q and q.strip():
            term = f"%{q.strip()}%"
            matching_conv_ids = (
                select(AgentMessage.conversation_id)
                .where(AgentMessage.content.ilike(term))
            )
            stmt = stmt.where(
                or_(
                    AgentConversation.title.ilike(term),
                    AgentConversation.id.in_(matching_conv_ids),
                )
            )

        rows = (
            await db.execute(
                stmt.order_by(
                    desc(AgentConversation.is_pinned),
                    desc(AgentConversation.last_message_at),
                ).limit(limit)
            )
        ).scalars().all()
        return [_serialize_conversation(c) for c in rows]

    @staticmethod
    async def get_conversation_detail(
        db: AsyncSession,
        auth: AuthContext,
        conversation_id: uuid.UUID,
    ) -> dict[str, Any]:
        conv = await AgentService._get_owned_conversation(db, auth, conversation_id)
        msgs = (
            await db.execute(
                select(AgentMessage)
                .where(AgentMessage.conversation_id == conv.id)
                .order_by(AgentMessage.created_at.asc())
            )
        ).scalars().all()
        actions = (
            await db.execute(
                select(AgentActionAudit)
                .where(AgentActionAudit.conversation_id == conv.id)
                .order_by(AgentActionAudit.created_at.desc())
            )
        ).scalars().all()
        return {
            "conversation": _serialize_conversation(conv),
            "messages": [_serialize_message(m) for m in msgs],
            "actions": [_serialize_action_audit(a) for a in actions],
        }

    @staticmethod
    async def patch_conversation(
        db: AsyncSession,
        auth: AuthContext,
        conversation_id: uuid.UUID,
        updates: dict[str, Any],
    ) -> dict[str, Any]:
        conv = await AgentService._get_owned_conversation(db, auth, conversation_id)
        if "title" in updates and updates["title"] is not None:
            clean = redact_agent_text(str(updates["title"]).strip())[:255]
            if clean:
                conv.title = clean
        if "is_pinned" in updates and updates["is_pinned"] is not None:
            conv.is_pinned = bool(updates["is_pinned"])
        if "is_archived" in updates and updates["is_archived"] is not None:
            conv.is_archived = bool(updates["is_archived"])
            conv.archived_at = utcnow() if conv.is_archived else None
        if updates.get("is_deleted") is True:
            conv.is_deleted = True
        await db.commit()
        await db.refresh(conv)
        return _serialize_conversation(conv)

    # -----------------------------------------------------------------------
    # Read-Only Tool Implementations (Scoped Strictly to AuthContext)
    # -----------------------------------------------------------------------

    @staticmethod
    async def _run_readonly_tool(
        db: AsyncSession,
        auth: AuthContext,
        tool_name: str,
        args: dict[str, Any],
        locale: str,
    ) -> dict[str, Any]:
        if tool_name == "platform_tenant_health_summary":
            tenants = (await db.execute(select(Tenant))).scalars().all()
            total_events = int((await db.execute(select(func.count(Event.id)))).scalar() or 0)
            pending_gov = int(
                (
                    await db.execute(
                        select(func.count(ChangeApprovalRequest.id)).where(
                            ChangeApprovalRequest.status == GovernanceRequestStatus.PENDING.value
                        )
                    )
                ).scalar()
                or 0
            )
            active_count = sum(1 for t in tenants if t.is_active and t.subscription_status != SubscriptionStatus.SUSPENDED)
            suspended_count = sum(1 for t in tenants if not t.is_active or t.subscription_status == SubscriptionStatus.SUSPENDED)
            return {
                "total_tenants": len(tenants),
                "active_tenants": active_count,
                "suspended_or_inactive": suspended_count,
                "total_events": total_events,
                "pending_governance_requests": pending_gov,
                "top_tenants": [
                    {
                        "slug": t.slug,
                        "name": _localized_tenant_name(t.name, locale),
                        "tier": t.subscription_tier.value,
                        "status": t.subscription_status.value,
                    }
                    for t in tenants[:6]
                ],
            }

        if tool_name == "platform_tier_catalog_lookup":
            return {
                "tiers": [
                    {
                        "tier": tier.value,
                        "price_monthly_usd": float(cfg["price_monthly_usd"]),
                        "max_halls": cfg["max_halls"],
                        "max_staff_users": cfg["max_staff_users"],
                        "max_monthly_bookings": cfg["max_monthly_bookings"],
                        "monthly_whatsapp_quota": cfg["monthly_whatsapp_quota"],
                    }
                    for tier, cfg in TIER_CATALOG.items()
                ]
            }

        if tool_name == "platform_backup_status":
            from app.models.backups import BackupRecord, BackupScope

            rows = (
                await db.execute(
                    select(BackupRecord)
                    .where(BackupRecord.scope == BackupScope.PLATFORM_DB.value)
                    .order_by(BackupRecord.created_at.desc())
                    .limit(15)
                )
            ).scalars().all()
            return {
                "schedule": BackupService.build_schedule_status(rows),
                "offsite_reminder": BackupService.build_offsite_reminder(rows),
                "disk_usage": BackupService.get_disk_usage_summary(),
            }

        if tool_name == "daily_ops_and_hold_briefing":
            assert auth.tenant_id is not None
            tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
            now = utcnow()
            holds = (
                await db.execute(
                    select(Event)
                    .where(
                        Event.tenant_id == auth.tenant_id,
                        Event.status.in_(HOLD_EVENT_STATUSES),
                    )
                    .order_by(Event.hold_expires_at.asc())
                    .limit(10)
                )
            ).scalars().all()
            upcoming = (
                await db.execute(
                    select(Event)
                    .where(
                        Event.tenant_id == auth.tenant_id,
                        Event.status == EventStatus.CONFIRMED,
                        Event.start_time >= now,
                        Event.start_time <= now + timedelta(days=14),
                    )
                    .order_by(Event.start_time.asc())
                    .limit(10)
                )
            ).scalars().all()
            policy = HoldPolicyService.get_policy(tenant)
            return {
                "holds_enabled": bool(policy["holds_enabled"]),
                "hold_window_hours": int(policy["hold_window_hours"]),
                "active_holds_count": len(holds),
                "holds": [
                    {
                        "event_id": str(ev.id),
                        "event_code": ev.event_code,
                        "title": ev.title,
                        "hold_expires_at": ev.hold_expires_at.isoformat() if ev.hold_expires_at else None,
                    }
                    for ev in holds
                ],
                "upcoming_confirmed_14d": [
                    {
                        "event_id": str(ev.id),
                        "event_code": ev.event_code,
                        "title": ev.title,
                        "start_time": ev.start_time.isoformat(),
                    }
                    for ev in upcoming
                ],
            }

        if tool_name == "check_hall_availability_and_pairing":
            assert auth.tenant_id is not None
            halls = (
                await db.execute(
                    select(Hall).where(
                        Hall.tenant_id == auth.tenant_id,
                        Hall.lifecycle != RecordLifecycle.ARCHIVED,
                    )
                )
            ).scalars().all()
            return {
                "halls_count": len(halls),
                "halls": [
                    {
                        "id": str(h.id),
                        "name": h.name_ar if locale == "ar" else h.name,
                        "capacity_banquet": h.capacity_banquet,
                        "capacity_theater": h.capacity_theater,
                        "base_price": float(h.base_price),
                        "morning_price": float(h.morning_price) if h.morning_price is not None else None,
                        "evening_price": float(h.evening_price) if h.evening_price is not None else None,
                        "full_day_price": float(h.full_day_price) if h.full_day_price is not None else None,
                        "combinable_partner_ids": [
                            str(pid) for pid in AvailabilityService.resolve_combinable_partner_ids(halls, h.id)
                        ],
                    }
                    for h in halls
                ],
            }

        if tool_name == "financial_pnl_and_deposit_summary":
            assert auth.tenant_id is not None
            invs = (
                await db.execute(
                    select(Invoice).where(
                        Invoice.tenant_id == auth.tenant_id,
                        Invoice.status != InvoiceStatus.VOIDED,
                    )
                )
            ).scalars().all()
            inv_ids = [i.id for i in invs]
            milestones = (
                (
                    await db.execute(
                        select(PaymentMilestone).where(
                            PaymentMilestone.tenant_id == auth.tenant_id,
                            PaymentMilestone.invoice_id.in_(inv_ids),
                        )
                    )
                )
                .scalars()
                .all()
                if inv_ids
                else []
            )
            total_billed = sum((Decimal(str(i.total_amount)) for i in invs), Decimal("0.00"))
            total_paid = sum((Decimal(str(m.paid_amount)) for m in milestones), Decimal("0.00"))
            deposits_held = sum((Decimal(str(i.security_deposit_amount)) for i in invs), Decimal("0.00"))
            return {
                "invoices_count": len(invs),
                "total_billed": float(total_billed),
                "total_collected": float(total_paid),
                "outstanding_balance": float(max(Decimal("0.00"), total_billed - total_paid)),
                "security_deposits_total": float(deposits_held),
            }

        if tool_name == "my_events_and_milestones_summary":
            assert auth.tenant_id is not None
            delegated_ids = list(
                (
                    await db.execute(
                        select(EventDelegate.event_id).where(
                            EventDelegate.tenant_id == auth.tenant_id,
                            EventDelegate.user_id == auth.user.id,
                        )
                    )
                )
                .scalars()
                .all()
            )
            ev_q = select(Event).where(Event.tenant_id == auth.tenant_id)
            if delegated_ids:
                ev_q = ev_q.where(
                    or_(Event.primary_client_id == auth.user.id, Event.id.in_(delegated_ids))
                )
            else:
                ev_q = ev_q.where(Event.primary_client_id == auth.user.id)
            events = (await db.execute(ev_q.order_by(Event.start_time.asc()))).scalars().all()
            items = []
            for ev in events:
                inv = (
                    await db.execute(
                        select(Invoice).where(Invoice.event_id == ev.id, Invoice.tenant_id == auth.tenant_id)
                    )
                ).scalar_one_or_none()
                ms_list = (
                    (
                        await db.execute(
                            select(PaymentMilestone)
                            .where(
                                PaymentMilestone.invoice_id == inv.id,
                                PaymentMilestone.tenant_id == auth.tenant_id,
                            )
                            .order_by(PaymentMilestone.due_date.asc())
                        )
                    )
                    .scalars()
                    .all()
                    if inv
                    else []
                )
                # Strictly exclude internal staff notes (is_internal == True)
                client_messages_count = int(
                    (
                        await db.execute(
                            select(func.count(EventMessage.id)).where(
                                EventMessage.event_id == ev.id,
                                EventMessage.tenant_id == auth.tenant_id,
                                EventMessage.is_internal == False,  # noqa: E712
                            )
                        )
                    ).scalar()
                    or 0
                )
                items.append(
                    {
                        "event_id": str(ev.id),
                        "event_code": ev.event_code,
                        "title": ev.title,
                        "status": normalize_event_status_value(ev.status),
                        "start_time": ev.start_time.isoformat(),
                        "hold_expires_at": ev.hold_expires_at.isoformat() if ev.hold_expires_at else None,
                        "public_messages_count": client_messages_count,
                        "milestones": [
                            {
                                "title": m.title,
                                "amount_due": float(m.amount_due),
                                "paid_amount": float(m.paid_amount),
                                "status": m.status,
                                "due_date": m.due_date.isoformat(),
                            }
                            for m in ms_list
                        ],
                    }
                )
            return {"events_count": len(items), "events": items}

        if tool_name == "venue_halls_and_gps_guide":
            assert auth.tenant_id is not None
            tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
            halls = (
                await db.execute(
                    select(Hall).where(
                        Hall.tenant_id == auth.tenant_id,
                        Hall.lifecycle != RecordLifecycle.ARCHIVED,
                    )
                )
            ).scalars().all()
            return {
                "venue_location": serialize_location(tenant) if tenant else None,
                "halls": [
                    {
                        "id": str(h.id),
                        "name": h.name_ar if locale == "ar" else h.name,
                        "capacity_banquet": h.capacity_banquet,
                        "location": serialize_location(h, fallback_tenant=tenant),
                    }
                    for h in halls
                ],
            }

        if tool_name == "verify_gate_pass_clearance":
            raw_qr = str(args.get("qr_token") or args.get("qr_payload") or args.get("raw_message") or "").strip()
            ev_id_arg = None
            hall_id_arg = None
            if args.get("event_id"):
                try:
                    ev_id_arg = uuid.UUID(str(args["event_id"]))
                except (ValueError, TypeError):
                    ev_id_arg = None
            if args.get("hall_id"):
                try:
                    hall_id_arg = uuid.UUID(str(args["hall_id"]))
                except (ValueError, TypeError):
                    hall_id_arg = None
            return await AgentService.verify_gate_clearance(
                db,
                auth,
                qr_payload=raw_qr,
                locale=locale,
                event_id=ev_id_arg,
                event_code=str(args.get("event_code") or "").strip() or None,
                hall_id=hall_id_arg,
            )

        raise HTTPException(status_code=400, detail=f"Unknown read-only tool: {tool_name}")

    @staticmethod
    async def verify_gate_clearance(
        db: AsyncSession,
        auth: AuthContext,
        *,
        qr_payload: str,
        locale: str = "ar",
        event_id: Optional[uuid.UUID] = None,
        event_code: Optional[str] = None,
        hall_id: Optional[uuid.UUID] = None,
    ) -> dict[str, Any]:
        """Read-only Security Gate QR clearance check returning scrubbed details & spoken announcement."""
        realm, _ = _identity_for_auth(auth)
        if realm != "STAFF" or not auth.tenant_id or not _is_tool_authorized(auth, "verify_gate_pass_clearance"):
            raise HTTPException(status_code=403, detail="Insufficient security gate permissions")

        parsed = extract_and_sanitize_qr_token(qr_payload)
        token = parsed["token"]
        verdict = "INVALID_OR_NOT_FOUND"
        reason_code = "PASS_NOT_FOUND"
        pass_details: Optional[dict[str, Any]] = None

        if not token:
            reason_code = "EMPTY_OR_MALFORMED_QR"
        else:
            gp = (
                await db.execute(
                    select(GatePass).where(
                        func.upper(GatePass.qr_token) == token.upper(),
                        GatePass.tenant_id == auth.tenant_id,
                    )
                )
            ).scalar_one_or_none()

            if gp is None:
                foreign_exists = (
                    await db.execute(
                        select(GatePass.id)
                        .where(
                            func.upper(GatePass.qr_token) == token.upper(),
                            GatePass.tenant_id != auth.tenant_id,
                        )
                        .limit(1)
                    )
                ).scalar_one_or_none()
                if foreign_exists is not None:
                    verdict = "WRONG_EVENT_OR_TENANT"
                    reason_code = "CROSS_TENANT_PASS"
                else:
                    verdict = "INVALID_OR_NOT_FOUND"
                    reason_code = "PASS_NOT_FOUND"
            else:
                ev = (
                    await db.execute(
                        select(Event).where(Event.id == gp.event_id, Event.tenant_id == auth.tenant_id)
                    )
                ).scalar_one_or_none()
                hall = (
                    (
                        await db.execute(
                            select(Hall).where(Hall.id == ev.hall_id, Hall.tenant_id == auth.tenant_id)
                        )
                    ).scalar_one_or_none()
                    if ev is not None and ev.hall_id is not None
                    else None
                )
                guest = (
                    await db.execute(
                        select(EventGuest).where(
                            EventGuest.gate_pass_id == gp.id,
                            EventGuest.tenant_id == auth.tenant_id,
                        )
                    )
                ).scalar_one_or_none()

                vip_tier = (
                    (guest.vip_tier if guest and guest.vip_tier else None)
                    or ("VIP" if "VIP" in (gp.pass_type or "").upper() else (gp.clearance_category or "GUEST"))
                )
                pass_details = {
                    "pass_id": str(gp.id),
                    "qr_masked": _mask_qr_preview(gp.qr_token),
                    "guest_display_name": redact_agent_text(gp.holder_name),
                    "party_count": 1,
                    "vip_tier": vip_tier,
                    "pass_type": gp.pass_type,
                    "clearance_category": gp.clearance_category,
                    "clearance_status": gp.clearance_status or "APPROVED",
                    "table_label": guest.table_label if guest else None,
                    "event_id": str(gp.event_id),
                    "event_code": ev.event_code if ev else None,
                    "event_title": redact_agent_text(ev.title or "") if (ev and ev.title) else None,
                    "hall_id": str(hall.id) if hall else None,
                    "hall_name": ((hall.name_ar if locale == "ar" else hall.name) if hall else None),
                    "is_checked_in": bool(gp.is_checked_in),
                    "checked_in_at": gp.checked_in_at.isoformat() if gp.checked_in_at else None,
                    "valid_from": gp.valid_from.isoformat(),
                    "valid_until": gp.valid_until.isoformat(),
                    "entry_allowance": "SINGLE_ENTRY",
                    "event_start_time": ev.start_time.isoformat() if ev else None,
                    "event_end_time": ev.end_time.isoformat() if ev else None,
                }

                filter_mismatch = False
                if event_id is not None and gp.event_id != event_id:
                    filter_mismatch = True
                if event_code and (not ev or ev.event_code.strip().upper() != event_code.strip().upper()):
                    filter_mismatch = True
                if hall_id is not None and (not ev or ev.hall_id != hall_id):
                    filter_mismatch = True

                now = utcnow()
                if filter_mismatch:
                    verdict = "WRONG_EVENT_OR_TENANT"
                    reason_code = "EVENT_OR_HALL_MISMATCH"
                elif ev is None or ev.status == EventStatus.CANCELLED:
                    verdict = "INVALID_OR_NOT_FOUND"
                    reason_code = "EVENT_CANCELLED_OR_MISSING"
                elif (gp.clearance_status or "APPROVED").upper() != "APPROVED":
                    verdict = "INVALID_OR_NOT_FOUND"
                    reason_code = f"CLEARANCE_{(gp.clearance_status or 'REVOKED').upper()}"
                elif gp.is_checked_in:
                    verdict = "ALREADY_USED"
                    reason_code = "ALREADY_CHECKED_IN"
                elif now > gp.valid_until:
                    verdict = "EXPIRED"
                    reason_code = "PASS_EXPIRED"
                elif now < gp.valid_from:
                    verdict = "NOT_YET_VALID"
                    reason_code = "PASS_NOT_YET_VALID"
                else:
                    verdict = "APPROVED"
                    reason_code = "CLEARANCE_APPROVED"

        announcements = {
            "APPROVED": (
                "تم اعتماد التصريح، يمكن للضيف الدخول",
                "The clearance is approved, the guest can enter.",
            ),
            "ALREADY_USED": (
                "تنبيه: تم استخدام هذا التصريح مسبقاً، يرجى التحقق قبل السماح بالدخول",
                "Warning: this pass has already been used. Entry denied.",
            ),
            "EXPIRED": (
                "تنبيه: انتهت صلاحية هذا التصريح، يُمنع الدخول",
                "Warning: this pass has expired. Entry denied.",
            ),
            "NOT_YET_VALID": (
                "تنبيه: لم يبدأ وقت صلاحية هذا التصريح بعد، يُمنع الدخول حالياً",
                "Warning: this pass is not yet active for entry. Entry denied.",
            ),
            "WRONG_EVENT_OR_TENANT": (
                "تنبيه: هذا التصريح لا يطابق الفعالية أو المنشأة الحالية، يُمنع الدخول",
                "Warning: this pass belongs to a different event, time window, or venue. Entry denied.",
            ),
            "INVALID_OR_NOT_FOUND": (
                "تنبيه: رمز التصريح غير صالح أو غير معتمد أمنياً، يُمنع الدخول",
                "Warning: invalid or unapproved clearance pass. Entry denied.",
            ),
        }
        spoken_ar, spoken_en = announcements[verdict]
        return {
            "verdict": verdict,
            "reason_code": reason_code,
            "can_enter": verdict == "APPROVED",
            "qr_masked": parsed["qr_masked"],
            "injection_detected": parsed["injection_detected"],
            "security_flags": parsed["flags"],
            "spoken_announcement_ar": spoken_ar,
            "spoken_announcement_en": spoken_en,
            "spoken_announcement": spoken_ar if locale == "ar" else spoken_en,
            "pass_details": redact_agent_payload(pass_details) if pass_details is not None else None,
        }

    @staticmethod
    async def stage_gate_checkin_proposal(
        db: AsyncSession,
        auth: AuthContext,
        *,
        pass_id: uuid.UUID,
        conversation_id: Optional[uuid.UUID] = None,
        ip_address: Optional[str] = None,
    ) -> dict[str, Any]:
        realm, _ = _identity_for_auth(auth)
        if realm != "STAFF" or not auth.tenant_id or not _is_tool_authorized(auth, "confirm_gate_pass_checkin"):
            raise HTTPException(status_code=403, detail="Insufficient permissions to stage gate check-in")
        clean_args, preview = await AgentService._build_mutation_preview(
            db, auth, "confirm_gate_pass_checkin", {"pass_id": str(pass_id)}
        )
        ttl_mins = max(5, int(getattr(settings, "AGENT_ACTION_TTL_MINUTES", 30) or 30))
        act = AgentActionAudit(
            tenant_id=auth.tenant_id,
            portal_realm=realm,
            user_id=auth.user.id,
            conversation_id=conversation_id,
            tool_name="confirm_gate_pass_checkin",
            arguments_json=redact_agent_payload(clean_args),
            preview_summary=redact_agent_payload(preview),
            confirmed_by_user=False,
            execution_status="PENDING_CONFIRM",
            expires_at=utcnow() + timedelta(minutes=ttl_mins),
            ip_address=ip_address,
        )
        db.add(act)
        await db.commit()
        await db.refresh(act)
        return _serialize_action_audit(act)

    # -----------------------------------------------------------------------
    # Mutating Tool Proposals & Confirmation Execution
    # -----------------------------------------------------------------------

    @staticmethod
    async def _build_mutation_preview(
        db: AsyncSession,
        auth: AuthContext,
        tool_name: str,
        raw_args: dict[str, Any],
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        args = dict(raw_args or {})
        if tool_name == "confirm_gate_pass_checkin":
            assert auth.tenant_id is not None
            gp: Optional[GatePass] = None
            if args.get("pass_id"):
                gp = (
                    await db.execute(
                        select(GatePass).where(
                            GatePass.id == uuid.UUID(str(args["pass_id"])),
                            GatePass.tenant_id == auth.tenant_id,
                        )
                    )
                ).scalar_one_or_none()
            else:
                parsed = extract_and_sanitize_qr_token(
                    str(args.get("qr_token") or args.get("qr_payload") or args.get("raw_message") or "")
                )
                if parsed["token"]:
                    gp = (
                        await db.execute(
                            select(GatePass).where(
                                func.upper(GatePass.qr_token) == parsed["token"].upper(),
                                GatePass.tenant_id == auth.tenant_id,
                            )
                        )
                    ).scalar_one_or_none()
            if not gp:
                raise HTTPException(status_code=404, detail="Gate pass not found in active workspace")
            if (gp.clearance_status or "APPROVED").upper() != "APPROVED":
                raise HTTPException(status_code=400, detail=f"Gate pass clearance is {gp.clearance_status}")
            if gp.is_checked_in:
                raise HTTPException(status_code=409, detail="Gate pass has already been checked in")
            now = utcnow()
            if now > gp.valid_until:
                raise HTTPException(status_code=400, detail="Gate pass has expired (PASS_EXPIRED)")
            if now < gp.valid_from:
                raise HTTPException(status_code=400, detail="Gate pass is not yet active (PASS_NOT_YET_VALID)")
            ev = (
                await db.execute(select(Event).where(Event.id == gp.event_id, Event.tenant_id == auth.tenant_id))
            ).scalar_one_or_none()
            hall = (
                (
                    await db.execute(select(Hall).where(Hall.id == ev.hall_id, Hall.tenant_id == auth.tenant_id))
                ).scalar_one_or_none()
                if ev and ev.hall_id
                else None
            )
            masked = _mask_qr_preview(gp.qr_token)
            clean_args = {
                "pass_id": str(gp.id),
                "event_id": str(gp.event_id),
                "event_code": ev.event_code if ev else None,
                "qr_masked": masked,
            }
            preview = {
                "action_title_ar": TOOL_METADATA[tool_name]["title_ar"],
                "action_title_en": TOOL_METADATA[tool_name]["title_en"],
                "guest_display_name": redact_agent_text(gp.holder_name),
                "vip_tier": "VIP" if "VIP" in (gp.pass_type or "").upper() else (gp.clearance_category or "GUEST"),
                "pass_type": gp.pass_type,
                "party_count": 1,
                "event_code": ev.event_code if ev else None,
                "hall_name": hall.name if hall else None,
                "qr_masked": masked,
            }
            return clean_args, preview

        if tool_name in ("release_provisional_hold", "extend_provisional_hold"):
            assert auth.tenant_id is not None
            ev: Optional[Event] = None
            if args.get("event_id"):
                ev = (
                    await db.execute(
                        select(Event).where(
                            Event.id == uuid.UUID(str(args["event_id"])),
                            Event.tenant_id == auth.tenant_id,
                        )
                    )
                ).scalar_one_or_none()
            elif args.get("event_code"):
                ev = (
                    await db.execute(
                        select(Event).where(
                            Event.tenant_id == auth.tenant_id,
                            func.upper(Event.event_code) == str(args["event_code"]).strip().upper(),
                        )
                    )
                ).scalar_one_or_none()
            else:
                ev = (
                    await db.execute(
                        select(Event)
                        .where(Event.tenant_id == auth.tenant_id, Event.status.in_(HOLD_EVENT_STATUSES))
                        .order_by(Event.hold_expires_at.asc())
                        .limit(1)
                    )
                ).scalar_one_or_none()
            if not ev:
                raise HTTPException(status_code=404, detail="No provisional hold event matched in this workspace")
            if not is_hold_status(ev.status):
                raise HTTPException(
                    status_code=400,
                    detail=f"Event {ev.event_code} is {normalize_event_status_value(ev.status)}, not a provisional hold",
                )
            clean_args: dict[str, Any] = {
                "event_id": str(ev.id),
                "event_code": ev.event_code,
                "reason": str(args.get("reason") or "Staff confirmed via AI Coworker"),
            }
            if tool_name == "extend_provisional_hold":
                extra = max(1, min(24, int(args.get("extra_hours") or 6)))
                clean_args["extra_hours"] = extra
            preview = {
                "action_title_ar": TOOL_METADATA[tool_name]["title_ar"],
                "action_title_en": TOOL_METADATA[tool_name]["title_en"],
                "event_code": ev.event_code,
                "event_title": ev.title,
                "current_status": normalize_event_status_value(ev.status),
                "hold_expires_at": ev.hold_expires_at.isoformat() if ev.hold_expires_at else None,
            }
            return clean_args, preview

        if tool_name in ("update_event_beo_note", "send_client_followup_reminder"):
            assert auth.tenant_id is not None
            ev: Optional[Event] = None
            if args.get("event_id"):
                ev = (
                    await db.execute(
                        select(Event).where(
                            Event.id == uuid.UUID(str(args["event_id"])),
                            Event.tenant_id == auth.tenant_id,
                        )
                    )
                ).scalar_one_or_none()
            elif args.get("event_code"):
                ev = (
                    await db.execute(
                        select(Event).where(
                            Event.tenant_id == auth.tenant_id,
                            func.upper(Event.event_code) == str(args["event_code"]).strip().upper(),
                        )
                    )
                ).scalar_one_or_none()
            else:
                ev = (
                    await db.execute(
                        select(Event).where(Event.tenant_id == auth.tenant_id).order_by(Event.start_time.asc()).limit(1)
                    )
                ).scalar_one_or_none()
            if not ev:
                raise HTTPException(status_code=404, detail="Target event not found in workspace")
            note = redact_agent_text(str(args.get("note") or args.get("message") or f"Follow-up note for {ev.event_code}"))[:1000]
            return (
                {"event_id": str(ev.id), "event_code": ev.event_code, "note": note},
                {
                    "action_title_ar": TOOL_METADATA[tool_name]["title_ar"],
                    "action_title_en": TOOL_METADATA[tool_name]["title_en"],
                    "event_code": ev.event_code,
                    "note": note,
                },
            )

        if tool_name == "propose_tenant_quota_override":
            slug = str(args.get("tenant_slug") or "").strip().lower()
            t = (
                (await db.execute(select(Tenant).where(Tenant.slug == slug))).scalar_one_or_none()
                if slug
                else (await db.execute(select(Tenant).order_by(Tenant.created_at.asc()).limit(1))).scalar_one_or_none()
            )
            if not t:
                raise HTTPException(status_code=404, detail="Target tenant not found")
            reason = str(args.get("reason") or "Approved via Platform AI Strategist").strip()
            clean_args = {
                "tenant_id": str(t.id),
                "tenant_slug": t.slug,
                "max_halls": int(args["max_halls"]) if args.get("max_halls") is not None else None,
                "max_staff_users": int(args["max_staff_users"]) if args.get("max_staff_users") is not None else None,
                "reason": reason,
            }
            return clean_args, {
                "action_title_ar": TOOL_METADATA[tool_name]["title_ar"],
                "action_title_en": TOOL_METADATA[tool_name]["title_en"],
                "tenant_slug": t.slug,
                "reason": reason,
            }

        if tool_name == "propose_platform_backup_run":
            trig = str(args.get("trigger_type") or "MANUAL").upper()
            if trig not in ("MANUAL", "DAILY", "WEEKLY"):
                trig = "MANUAL"
            clean_args = {"trigger_type": trig, "notes": str(args.get("notes") or "Triggered via Platform AI Strategist")[:300]}
            return clean_args, {
                "action_title_ar": TOOL_METADATA[tool_name]["title_ar"],
                "action_title_en": TOOL_METADATA[tool_name]["title_en"],
                "trigger_type": trig,
            }

        if tool_name in ("submit_client_event_request_note", "update_my_event_public_agenda_opt_in"):
            assert auth.tenant_id is not None
            ev: Optional[Event] = None
            if args.get("event_id"):
                ev = await verify_event_access(db, auth, uuid.UUID(str(args["event_id"])))
            else:
                ev = (
                    await db.execute(
                        select(Event)
                        .where(Event.tenant_id == auth.tenant_id, Event.primary_client_id == auth.user.id)
                        .order_by(Event.start_time.asc())
                        .limit(1)
                    )
                ).scalar_one_or_none()
            if not ev:
                raise HTTPException(status_code=404, detail="No authorized client event found")
            if tool_name == "submit_client_event_request_note":
                note = redact_agent_text(str(args.get("note") or args.get("message") or "Client coordination request"))[:800]
                return {"event_id": str(ev.id), "event_code": ev.event_code, "note": note}, {
                    "action_title_ar": TOOL_METADATA[tool_name]["title_ar"],
                    "action_title_en": TOOL_METADATA[tool_name]["title_en"],
                    "event_code": ev.event_code,
                    "note": note,
                }
            opt_in = bool(args.get("show_on_public_agenda", True))
            display_mode = PublicAgendaService.normalize_display_mode(args.get("public_agenda_display_mode"))
            return {
                "event_id": str(ev.id),
                "event_code": ev.event_code,
                "show_on_public_agenda": opt_in,
                "public_agenda_display_mode": display_mode,
            }, {
                "action_title_ar": TOOL_METADATA[tool_name]["title_ar"],
                "action_title_en": TOOL_METADATA[tool_name]["title_en"],
                "event_code": ev.event_code,
                "show_on_public_agenda": opt_in,
                "public_agenda_display_mode": display_mode,
            }

        raise HTTPException(status_code=400, detail=f"Unsupported mutating tool: {tool_name}")

    @staticmethod
    async def confirm_action(
        db: AsyncSession,
        auth: AuthContext,
        action_id: uuid.UUID,
        *,
        ip_address: Optional[str] = None,
    ) -> dict[str, Any]:
        realm, _ = _identity_for_auth(auth)
        stmt = select(AgentActionAudit).where(
            AgentActionAudit.id == action_id,
            AgentActionAudit.user_id == auth.user.id,
            AgentActionAudit.portal_realm == realm,
        )
        if realm == "PLATFORM":
            stmt = stmt.where(AgentActionAudit.tenant_id.is_(None))
        else:
            stmt = stmt.where(AgentActionAudit.tenant_id == auth.tenant_id)
        act = (await db.execute(stmt.with_for_update())).scalar_one_or_none()
        if not act:
            raise HTTPException(status_code=404, detail="Pending agent action not found")
        if act.execution_status != "PENDING_CONFIRM":
            raise HTTPException(status_code=400, detail=f"Action is already {act.execution_status}")
        if act.expires_at and act.expires_at <= utcnow():
            act.execution_status = "EXPIRED"
            await db.commit()
            raise HTTPException(status_code=400, detail="Pending action expired; please ask the agent again")

        args = dict(act.arguments_json or {})
        if act.tool_name == "adopt_attachment_data":
            from app.services.agent_ingestion_service import AgentIngestionService

            AgentIngestionService.check_adoption_authorized(auth, str(args.get("adoption_type") or ""))
        elif not _is_tool_authorized(auth, act.tool_name):
            raise HTTPException(status_code=403, detail="Insufficient permissions to confirm this action")

        result: dict[str, Any] = {}

        if act.tool_name == "release_provisional_hold":
            from app.models.accounting import Invoice, InvoiceStatus, JournalEntry, PaymentMilestone
            from app.services.accounting_service import DoubleEntryService

            ev = (
                await db.execute(
                    select(Event)
                    .where(Event.id == uuid.UUID(args["event_id"]), Event.tenant_id == auth.tenant_id)
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if not ev or not is_hold_status(ev.status):
                raise HTTPException(status_code=409, detail="Target event is no longer a provisional hold")
            inv = (
                await db.execute(
                    select(Invoice)
                    .where(Invoice.event_id == ev.id, Invoice.tenant_id == auth.tenant_id)
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if inv is not None:
                ms_rows = (
                    await db.execute(
                        select(PaymentMilestone)
                        .where(PaymentMilestone.invoice_id == inv.id, PaymentMilestone.tenant_id == auth.tenant_id)
                        .with_for_update()
                    )
                ).scalars().all()
                has_paid_or_review = any(
                    str(m.status or "").upper() in {"PAID", "VERIFIED", "UNDER_REVIEW"}
                    or (m.paid_amount is not None and float(m.paid_amount) > 0)
                    for m in ms_rows
                )
                if has_paid_or_review or inv.status == InvoiceStatus.PAID:
                    raise HTTPException(
                        status_code=409,
                        detail="Cannot release hold with paid or under-review payment milestones",
                    )
                if inv.status != InvoiceStatus.VOIDED:
                    accrual_je = (
                        await db.execute(
                            select(JournalEntry).where(
                                JournalEntry.tenant_id == auth.tenant_id,
                                JournalEntry.idempotency_key == f"INV_ACCRUAL:{inv.id}",
                            )
                        )
                    ).scalar_one_or_none()
                    if accrual_je is not None and accrual_je.status == "POSTED":
                        await DoubleEntryService.reverse_entry(
                            db,
                            auth.tenant_id,
                            accrual_je.id,
                            auth.user.id,
                            reason=f"Agent hold released: {args.get('reason') or ev.event_code}",
                        )
                    inv.status = InvoiceStatus.VOIDED
            prev_status = normalize_event_status_value(ev.status)
            ev.status = EventStatus.CANCELLED
            ev.hold_expires_at = utcnow()
            db.add(
                AuditLog(
                    tenant_id=auth.tenant_id,
                    event_id=ev.id,
                    actor_id=auth.user.id,
                    action="AGENT_HOLD_RELEASED",
                    old_value={"status": prev_status},
                    new_value={"status": "CANCELLED", "reason": args.get("reason")},
                    ip_address=ip_address,
                )
            )
            result = {"event_code": ev.event_code, "status": "CANCELLED"}

        elif act.tool_name == "extend_provisional_hold":
            ev = (
                await db.execute(
                    select(Event).where(Event.id == uuid.UUID(args["event_id"]), Event.tenant_id == auth.tenant_id)
                )
            ).scalar_one_or_none()
            if not ev or not is_hold_status(ev.status):
                raise HTTPException(status_code=409, detail="Target event is no longer a provisional hold")
            tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
            base_anchor = ev.hold_expires_at if (ev.hold_expires_at and ev.hold_expires_at > utcnow()) else utcnow()
            max_cap = utcnow() + timedelta(hours=24)
            new_exp = min(max_cap, base_anchor + timedelta(hours=int(args.get("extra_hours") or 6)))
            old_exp = ev.hold_expires_at.isoformat() if ev.hold_expires_at else None
            ev.hold_expires_at = new_exp
            db.add(
                AuditLog(
                    tenant_id=auth.tenant_id,
                    event_id=ev.id,
                    actor_id=auth.user.id,
                    action="AGENT_HOLD_EXTENDED",
                    old_value={"hold_expires_at": old_exp},
                    new_value={"hold_expires_at": new_exp.isoformat(), "tenant_slug": tenant.slug if tenant else None},
                    ip_address=ip_address,
                )
            )
            result = {"event_code": ev.event_code, "hold_expires_at": new_exp.isoformat()}

        elif act.tool_name == "update_event_beo_note":
            ev = (
                await db.execute(
                    select(Event).where(Event.id == uuid.UUID(args["event_id"]), Event.tenant_id == auth.tenant_id)
                )
            ).scalar_one_or_none()
            if not ev:
                raise HTTPException(status_code=404, detail="Event not found")
            max_ver = int(
                (
                    await db.execute(
                        select(func.coalesce(func.max(EventDraft.version_number), 0)).where(
                            EventDraft.event_id == ev.id,
                            EventDraft.tenant_id == auth.tenant_id,
                        )
                    )
                ).scalar()
                or 0
            )
            draft = EventDraft(
                tenant_id=auth.tenant_id,
                event_id=ev.id,
                created_by_id=auth.user.id,
                version_number=max_ver + 1,
                draft_type=DraftType.TIMELINE_BEO,
                payload={"note": args["note"], "source": "AI_COWORKER"},
                financial_delta=Decimal("0.00"),
                status=DraftStatus.APPROVED_SYNCED,
            )
            db.add(draft)
            db.add(
                AuditLog(
                    tenant_id=auth.tenant_id,
                    event_id=ev.id,
                    actor_id=auth.user.id,
                    action="AGENT_BEO_DRAFT_CREATED",
                    new_value={"event_code": ev.event_code, "note": args["note"]},
                    ip_address=ip_address,
                )
            )
            result = {"event_code": ev.event_code, "beo_version": max_ver + 1}

        elif act.tool_name == "confirm_gate_pass_checkin":
            pass_uuid = uuid.UUID(str(args["pass_id"]))
            gp = (
                await db.execute(
                    select(GatePass).where(GatePass.id == pass_uuid, GatePass.tenant_id == auth.tenant_id)
                )
            ).scalar_one_or_none()
            if not gp:
                raise HTTPException(status_code=404, detail="Gate pass not found in workspace")
            if (gp.clearance_status or "APPROVED").upper() != "APPROVED":
                raise HTTPException(status_code=400, detail=f"Gate pass clearance is {gp.clearance_status}")
            if gp.is_checked_in:
                raise HTTPException(status_code=409, detail="Gate pass has already been checked in")
            now = utcnow()
            if now < gp.valid_from - timedelta(hours=6) or now > gp.valid_until + timedelta(hours=6):
                raise HTTPException(status_code=400, detail="Gate pass is outside valid check-in window")
            ev = (
                await db.execute(select(Event).where(Event.id == gp.event_id, Event.tenant_id == auth.tenant_id))
            ).scalar_one_or_none()
            gp.is_checked_in = True
            gp.checked_in_at = now
            masked = _mask_qr_preview(gp.qr_token)
            db.add(
                AuditLog(
                    tenant_id=auth.tenant_id,
                    event_id=gp.event_id,
                    actor_id=auth.user.id,
                    action="AGENT_GATE_PASS_CHECKED_IN",
                    old_value={"is_checked_in": False},
                    new_value={
                        "pass_id": str(gp.id),
                        "event_code": ev.event_code if ev else None,
                        "qr_masked": masked,
                        "checked_in_at": now.isoformat(),
                    },
                    ip_address=ip_address,
                )
            )
            result = {
                "pass_id": str(gp.id),
                "event_code": ev.event_code if ev else None,
                "guest_display_name": redact_agent_text(gp.holder_name),
                "qr_masked": masked,
                "checked_in_at": now.isoformat(),
                "status": "CHECKED_IN",
            }

        elif act.tool_name == "send_client_followup_reminder":
            ev = (
                await db.execute(
                    select(Event).where(Event.id == uuid.UUID(args["event_id"]), Event.tenant_id == auth.tenant_id)
                )
            ).scalar_one_or_none()
            if not ev:
                raise HTTPException(status_code=404, detail="Event not found")
            client = (await db.execute(select(User).where(User.id == ev.primary_client_id))).scalar_one_or_none()
            dispatch = await CommsService.notify_and_whatsapp(
                db,
                auth.tenant_id,
                title=f"تذكير بخصوص الفعالية {ev.event_code}",
                content=args["note"],
                category="AGENT_FOLLOWUP",
                event_id=ev.id,
                recipient_user_id=client.id if client else None,
                recipient_phone=client.phone if client else None,
                recipient_email=client.email if client else None,
                send_whatsapp=True,
                create_in_app=True,
                locale="ar",
            )
            db.add(
                AuditLog(
                    tenant_id=auth.tenant_id,
                    event_id=ev.id,
                    actor_id=auth.user.id,
                    action="AGENT_CLIENT_REMINDER_SENT",
                    new_value={"event_code": ev.event_code, "delivery_status": dispatch.get("delivery_status")},
                    ip_address=ip_address,
                )
            )
            result = {"event_code": ev.event_code, "delivery": dispatch}

        elif act.tool_name == "propose_tenant_quota_override":
            t = (await db.execute(select(Tenant).where(Tenant.id == uuid.UUID(args["tenant_id"])))).scalar_one_or_none()
            if not t:
                raise HTTPException(status_code=404, detail="Tenant not found")
            prev = {"max_halls": t.max_halls, "max_staff_users": t.max_staff_users}
            if args.get("max_halls") is not None:
                t.max_halls = int(args["max_halls"])
            if args.get("max_staff_users") is not None:
                t.max_staff_users = int(args["max_staff_users"])
            log_platform_audit(
                db,
                actor_id=auth.user.id,
                actor_email=auth.user.email or auth.user.phone,
                target_tenant_id=t.id,
                action="AGENT_TENANT_QUOTA_OVERRIDE",
                reason=args.get("reason") or "Confirmed via Platform AI Strategist",
                previous_state=prev,
                new_state={"max_halls": t.max_halls, "max_staff_users": t.max_staff_users},
            )
            result = {"tenant_slug": t.slug, "max_halls": t.max_halls, "max_staff_users": t.max_staff_users}

        elif act.tool_name == "propose_platform_backup_run":
            rec = await BackupService.create_platform_backup(
                db,
                trigger_type=args.get("trigger_type") or "MANUAL",
                actor=auth.user,
                notes=args.get("notes"),
                ip_address=ip_address,
            )
            result = {"backup_id": str(rec.id), "sha256_checksum": rec.sha256_checksum}

        elif act.tool_name == "submit_client_event_request_note":
            ev = await verify_event_access(db, auth, uuid.UUID(args["event_id"]))
            msg = EventMessage(
                tenant_id=auth.tenant_id,
                event_id=ev.id,
                sender_id=auth.user.id,
                channel="IN_APP",
                department="SALES",
                content=args["note"],
                is_internal=False,
            )
            db.add(msg)
            db.add(
                AuditLog(
                    tenant_id=auth.tenant_id,
                    event_id=ev.id,
                    actor_id=auth.user.id,
                    action="AGENT_CLIENT_NOTE_SUBMITTED",
                    new_value={"event_code": ev.event_code, "note": args["note"]},
                    ip_address=ip_address,
                )
            )
            result = {"event_code": ev.event_code, "message_posted": True}

        elif act.tool_name == "update_my_event_public_agenda_opt_in":
            ev = await verify_event_access(db, auth, uuid.UUID(args["event_id"]))
            tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
            PublicAgendaService.apply_client_opt_in(
                ev,
                tenant,
                opt_in=bool(args["show_on_public_agenda"]),
                display_mode=args.get("public_agenda_display_mode"),
            )
            db.add(
                AuditLog(
                    tenant_id=auth.tenant_id,
                    event_id=ev.id,
                    actor_id=auth.user.id,
                    action="AGENT_CLIENT_AGENDA_UPDATED",
                    new_value={
                        "event_code": ev.event_code,
                        "show_on_public_agenda": ev.show_on_public_agenda,
                        "public_agenda_status": ev.public_agenda_status,
                    },
                    ip_address=ip_address,
                )
            )
            result = {
                "event_code": ev.event_code,
                "show_on_public_agenda": ev.show_on_public_agenda,
                "public_agenda_status": ev.public_agenda_status,
            }

        elif act.tool_name == "adopt_attachment_data":
            adoption_type = str(args.get("adoption_type") or "").upper()
            att_id = uuid.UUID(str(args["attachment_id"]))
            att = (
                await db.execute(
                    select(AgentAttachment).where(
                        AgentAttachment.id == att_id,
                        AgentAttachment.tenant_id == auth.tenant_id,
                    )
                )
            ).scalar_one_or_none()
            if not att:
                raise HTTPException(status_code=404, detail="Source attachment no longer exists")

            if adoption_type == "IMPORT_GUESTS":
                ev_id = uuid.UUID(str(args["event_id"]))
                ev = (
                    await verify_event_access(db, auth, ev_id)
                    if realm == "CLIENT"
                    else (
                        await db.execute(
                            select(Event).where(Event.id == ev_id, Event.tenant_id == auth.tenant_id)
                        )
                    ).scalar_one_or_none()
                )
                if not ev:
                    raise HTTPException(status_code=404, detail="Target event not found")
                added_guests = 0
                for g in args.get("guests") or []:
                    full_name = str(g.get("full_name") or "").strip()[:255]
                    if not full_name:
                        continue
                    pass_id: Optional[uuid.UUID] = None
                    if realm == "STAFF":
                        gp = GatePass(
                            tenant_id=auth.tenant_id,
                            event_id=ev.id,
                            pass_type=str(g.get("pass_type") or "VIP_PASS")[:40],
                            clearance_category="GUEST",
                            holder_name=full_name,
                            holder_phone=str(g.get("phone") or "")[:40] or None,
                            clearance_status="APPROVED",
                            requested_by_id=auth.user.id,
                            reviewed_by_id=auth.user.id,
                            qr_token=f"QR-{ev.event_code}-{uuid.uuid4().hex[:8].upper()}",
                            valid_from=ev.start_time,
                            valid_until=ev.end_time,
                        )
                        db.add(gp)
                        await db.flush()
                        pass_id = gp.id
                    db.add(
                        EventGuest(
                            tenant_id=auth.tenant_id,
                            event_id=ev.id,
                            full_name=full_name,
                            phone=str(g.get("phone") or "")[:40] or None,
                            vip_tier=str(g.get("pass_type") or "VIP_PASS")[:40],
                            gate_pass_id=pass_id,
                        )
                    )
                    added_guests += 1
                db.add(
                    AuditLog(
                        tenant_id=auth.tenant_id,
                        event_id=ev.id,
                        actor_id=auth.user.id,
                        action="AGENT_ATTACHMENT_GUESTS_ADOPTED",
                        new_value={"attachment_id": str(att.id), "imported_guests": added_guests},
                        ip_address=ip_address,
                    )
                )
                result = {"adoption_type": adoption_type, "event_code": ev.event_code, "imported_guests": added_guests}

            elif adoption_type == "IMPORT_INVENTORY":
                added_items = 0
                for item in args.get("inventory_items") or []:
                    name = str(item.get("name") or "").strip()[:255]
                    if not name:
                        continue
                    db.add(
                        InventoryItem(
                            tenant_id=auth.tenant_id,
                            name=name,
                            name_ar=str(item.get("name_ar") or "")[:255] or None,
                            category=str(item.get("category") or "GENERAL").upper()[:80],
                            total_stock=max(0, int(item.get("total_stock") or 0)),
                            unit_addon_price=Decimal(str(item.get("unit_addon_price") or "0.00")),
                        )
                    )
                    added_items += 1
                db.add(
                    AuditLog(
                        tenant_id=auth.tenant_id,
                        actor_id=auth.user.id,
                        action="AGENT_ATTACHMENT_INVENTORY_ADOPTED",
                        new_value={"attachment_id": str(att.id), "imported_items": added_items},
                        ip_address=ip_address,
                    )
                )
                result = {"adoption_type": adoption_type, "imported_items": added_items}

            elif adoption_type == "RECORD_RECEIPT_DRAFT":
                ev_id = uuid.UUID(str(args["event_id"]))
                ev = (
                    await verify_event_access(db, auth, ev_id)
                    if realm == "CLIENT"
                    else (
                        await db.execute(
                            select(Event).where(Event.id == ev_id, Event.tenant_id == auth.tenant_id)
                        )
                    ).scalar_one_or_none()
                )
                if not ev:
                    raise HTTPException(status_code=404, detail="Target event not found")
                rf = dict(args.get("receipt_fields") or {})
                provider = str(rf.get("provider") or "BANK_TRANSFER")[:60]
                ref_no = str(rf.get("reference_number") or "OCR-DRAFT")
                amt_txt = f"{rf.get('amount')} {rf.get('currency') or ''}".strip() if rf.get("amount") is not None else "N/A"
                summary_line = f"AI OCR Receipt Draft ({provider} | Ref: {ref_no} | Amt: {amt_txt})"

                inv = (
                    await db.execute(
                        select(Invoice).where(Invoice.event_id == ev.id, Invoice.tenant_id == auth.tenant_id)
                    )
                ).scalar_one_or_none()
                ms_id: Optional[str] = None
                if inv is not None:
                    ms = (
                        await db.execute(
                            select(PaymentMilestone)
                            .where(
                                PaymentMilestone.invoice_id == inv.id,
                                PaymentMilestone.tenant_id == auth.tenant_id,
                            )
                            .order_by(PaymentMilestone.due_date.asc())
                            .limit(1)
                        )
                    ).scalar_one_or_none()
                    if ms is None:
                        due_amt = Decimal(str(rf.get("amount") or inv.total_amount or "0.00"))
                        ms = PaymentMilestone(
                            tenant_id=auth.tenant_id,
                            invoice_id=inv.id,
                            title=f"OCR Receipt Proof ({provider})",
                            amount_due=due_amt,
                            due_date=utcnow() + timedelta(days=1),
                            payment_method=provider,
                            status="UNDER_REVIEW",
                            reviewer_remarks=summary_line,
                        )
                        db.add(ms)
                        await db.flush()
                    else:
                        ms.payment_method = provider
                        if str(ms.status or "").upper() in ("PENDING", "RETURNED"):
                            ms.status = "UNDER_REVIEW"
                        ms.reviewer_remarks = summary_line
                    ms_id = str(ms.id)

                db.add(
                    EventMessage(
                        tenant_id=auth.tenant_id,
                        event_id=ev.id,
                        sender_id=auth.user.id,
                        channel="IN_APP",
                        department="FINANCE",
                        content=summary_line,
                        is_internal=False,
                    )
                )
                db.add(
                    AuditLog(
                        tenant_id=auth.tenant_id,
                        event_id=ev.id,
                        actor_id=auth.user.id,
                        action="AGENT_ATTACHMENT_RECEIPT_RECORDED",
                        new_value={"attachment_id": str(att.id), "milestone_id": ms_id, "provider": provider, "reference": ref_no},
                        ip_address=ip_address,
                    )
                )
                result = {"adoption_type": adoption_type, "event_code": ev.event_code, "milestone_id": ms_id, "status": "UNDER_REVIEW"}

            elif adoption_type == "UPDATE_BEO_DRAFT":
                ev_id = uuid.UUID(str(args["event_id"]))
                ev = (
                    await db.execute(select(Event).where(Event.id == ev_id, Event.tenant_id == auth.tenant_id))
                ).scalar_one_or_none()
                if not ev:
                    raise HTTPException(status_code=404, detail="Target event not found")
                max_ver = int(
                    (
                        await db.execute(
                            select(func.coalesce(func.max(EventDraft.version_number), 0)).where(
                                EventDraft.event_id == ev.id,
                                EventDraft.tenant_id == auth.tenant_id,
                            )
                        )
                    ).scalar()
                    or 0
                )
                db.add(
                    EventDraft(
                        tenant_id=auth.tenant_id,
                        event_id=ev.id,
                        created_by_id=auth.user.id,
                        version_number=max_ver + 1,
                        draft_type=DraftType.TIMELINE_BEO,
                        payload={"note": args.get("beo_note") or "", "source": "ATTACHMENT_ADOPTION", "attachment_id": str(att.id)},
                        financial_delta=Decimal("0.00"),
                        status=DraftStatus.APPROVED_SYNCED,
                    )
                )
                db.add(
                    AuditLog(
                        tenant_id=auth.tenant_id,
                        event_id=ev.id,
                        actor_id=auth.user.id,
                        action="AGENT_ATTACHMENT_BEO_ADOPTED",
                        new_value={"attachment_id": str(att.id), "beo_version": max_ver + 1},
                        ip_address=ip_address,
                    )
                )
                result = {"adoption_type": adoption_type, "event_code": ev.event_code, "beo_version": max_ver + 1}

            att.adoption_status = AgentAttachmentAdoptionStatus.ADOPTED.value

        act.confirmed_by_user = True
        act.execution_status = "CONFIRMED_EXECUTED"
        act.executed_at = utcnow()
        act.result_summary = redact_agent_payload(result)
        if act.message_id is not None:
            parent_msg = (
                await db.execute(select(AgentMessage).where(AgentMessage.id == act.message_id))
            ).scalar_one_or_none()
            if parent_msg is not None:
                parent_msg.action_status = AgentActionStatus.EXECUTED.value
        await db.commit()
        return {
            "status": "EXECUTED",
            "action": _serialize_action_audit(act),
        }

    @staticmethod
    async def cancel_action(
        db: AsyncSession,
        auth: AuthContext,
        action_id: uuid.UUID,
    ) -> dict[str, Any]:
        realm, _ = _identity_for_auth(auth)
        stmt = select(AgentActionAudit).where(
            AgentActionAudit.id == action_id,
            AgentActionAudit.user_id == auth.user.id,
            AgentActionAudit.portal_realm == realm,
        )
        if realm == "PLATFORM":
            stmt = stmt.where(AgentActionAudit.tenant_id.is_(None))
        else:
            stmt = stmt.where(AgentActionAudit.tenant_id == auth.tenant_id)
        act = (await db.execute(stmt.with_for_update())).scalar_one_or_none()
        if not act:
            raise HTTPException(status_code=404, detail="Pending agent action not found")
        if act.execution_status != "PENDING_CONFIRM":
            raise HTTPException(status_code=400, detail=f"Action is already {act.execution_status}")
        act.execution_status = "CANCELLED"
        if act.tool_name == "adopt_attachment_data":
            att_id_raw = (act.arguments_json or {}).get("attachment_id")
            if att_id_raw:
                try:
                    att = (
                        await db.execute(
                            select(AgentAttachment).where(AgentAttachment.id == uuid.UUID(str(att_id_raw)))
                        )
                    ).scalar_one_or_none()
                    if att is not None:
                        att.adoption_status = AgentAttachmentAdoptionStatus.EXTRACTED.value
                except (ValueError, TypeError):
                    pass
        if act.message_id is not None:
            parent_msg = (
                await db.execute(select(AgentMessage).where(AgentMessage.id == act.message_id))
            ).scalar_one_or_none()
            if parent_msg is not None:
                parent_msg.action_status = AgentActionStatus.CANCELLED.value
        await db.commit()
        return {"status": "CANCELLED", "action": _serialize_action_audit(act)}

    # -----------------------------------------------------------------------
    # Turn Planning, Bilingual Yemeni Response Synthesis & SSE Streaming
    # -----------------------------------------------------------------------

    @staticmethod
    def _classify_conversational_intent(sanitized_text: str) -> Optional[str]:
        norm = _normalize_intent_text(sanitized_text)
        if not norm:
            return "GENERAL_ASSIST"
        op_guards = (
            "ملخص",
            "ايجاز",
            "قاعات",
            "القاعات",
            "فاتوره",
            "الفواتير",
            "تصريح",
            "حجز",
            "الحجوزات",
            "امر التشغيل",
            "briefing",
            "availability",
            "invoice",
            "p&l",
            "pnl",
            "gate pass",
            "beo",
        )
        model_identity_markers = (
            "argon",
            "ارجون",
            "ارغون",
            "gemini",
            "جيميني",
            "جيمني",
            "الموديل",
            "اي موديل",
            "باي موديل",
            "ما هو النموذج",
            "ما النموذج",
            "اي نموذج",
            "تعمل باي نموذج",
            "نوع النموذج",
            "نموذج الذكاء",
            "محرك الذكاء",
            "الذكاء الاصطناعي المستخدم",
            "what model",
            "which model",
            "what llm",
            "which llm",
            "what ai model",
            "which ai model",
            "ai engine",
            "underlying model",
            "powered by",
            "backed by",
        )
        if not any(g in norm for g in op_guards) and any(m in norm for m in model_identity_markers):
            return "MODEL_IDENTITY"
        overview_markers = (
            "تحدثني",
            "حدثني",
            "اخبرني عن",
            "عرفني عن",
            "عن هذا النظام",
            "عن النظام",
            "عن المنصه",
            "عن البرنامج",
            "ما هو النظام",
            "ما هو هذا النظام",
            "ما هي المنصه",
            "ما هي هذه المنصه",
            "ايش هذا النظام",
            "شو هذا النظام",
            "كيف يعمل",
            "شرح النظام",
            "نبذه عن",
            "فكره عن",
            "ما الذي يمكنك",
            "ماذا يمكنك",
            "ما هي قدراتك",
            "ما هي مهامك",
            "ايش تقدر",
            "بماذا تساعدني",
            "كيف تساعدني",
            "من انت",
            "عرف بنفسك",
            "ما اسمك",
            "tell me about",
            "about this system",
            "about the system",
            "about eventledger",
            "what is this system",
            "what is eventledger",
            "how does this system work",
            "explain this system",
            "system overview",
            "what can you do",
            "how can you help",
            "who are you",
            "what is your name",
            "your capabilities",
        )
        if any(m in norm for m in overview_markers):
            return "SYSTEM_OVERVIEW"

        howto_media_markers = (
            "كيف ارفع",
            "كيف استخدم الكاميرا",
            "قراءه ايصال",
            "رفع ايصال",
            "ملف ضيوف",
            "ملف اكسل",
            "how can i scan",
            "how do i upload",
            "upload a receipt",
            "scan a payment receipt",
            "import a file",
        )
        if any(m in norm for m in howto_media_markers):
            return "HOWTO_MEDIA"

        return None

    @staticmethod
    def _plan_intent(
        realm: str,
        sanitized_text: str,
        requested_tool: Optional[str],
    ) -> tuple[Optional[str], bool, str]:
        """Return (tool_name, is_explicit_request, conversational_intent)."""
        if requested_tool and requested_tool.strip():
            return requested_tool.strip(), True, "TOOL"

        low = (sanitized_text or "").lower()
        norm = _normalize_intent_text(sanitized_text)

        if realm == "STAFF" and _QR_PREF_TOKEN_RE.search(sanitized_text or ""):
            return "verify_gate_pass_clearance", False, "TOOL"

        conv_intent = AgentService._classify_conversational_intent(sanitized_text)
        if conv_intent is not None:
            return None, False, conv_intent

        def _has_any(*terms: str) -> bool:
            return any((t in low) or (t in norm) for t in terms)

        if realm == "PLATFORM":
            if _has_any("backup now", "run backup", "نسخه احتياطيه الان", "انشاء نسخه"):
                return "propose_platform_backup_run", False, "TOOL"
            if _has_any("override", "quota", "تجاوز", "حصه القاعات"):
                return "propose_tenant_quota_override", False, "TOOL"
            if _has_any("backup", "purge", "النسخ الاحتياطي", "7 ايام"):
                return "platform_backup_status", False, "TOOL"
            if _has_any("tier", "pricing", "plan", "باقه", "الباقات", "اسعار"):
                return "platform_tier_catalog_lookup", False, "TOOL"
            if _has_any("health", "tenant", "tenants", "summary", "status", "governance", "subscription", "منشاه", "منشات", "صحه", "الاشتراكات", "الحوكمه", "ملخص", "احصائيات"):
                return "platform_tenant_health_summary", False, "TOOL"

        elif realm == "STAFF":
            if _has_any("confirm checkin", "confirm check-in", "log gate entry", "تاكيد الدخول", "تسجيل دخول الضيف"):
                return "confirm_gate_pass_checkin", False, "TOOL"
            if (
                "qr-" in low
                or _has_any("gate pass", "clearance", "verify pass", "scan qr", "check-in", "تصريح البوابه", "فحص تصريح", "فحص التصريح", "التصريح", "بوابه الامن")
            ):
                return "verify_gate_pass_clearance", False, "TOOL"
            if _has_any("release hold", "cancel hold", "تحرير الحجز", "الغاء الحجز المؤقت"):
                return "release_provisional_hold", False, "TOOL"
            if _has_any("extend hold", "تمديد الحجز", "تمديد المهله"):
                return "extend_provisional_hold", False, "TOOL"
            if _has_any("beo", "امر التشغيل", "ملاحظه تشغيل", "تحديث التشغيل"):
                return "update_event_beo_note", False, "TOOL"
            if _has_any("send reminder", "ارسل تذكير", "واتساب للعميل"):
                return "send_client_followup_reminder", False, "TOOL"
            if _has_any("p&l", "pnl", "revenue", "finance", "financial", "deposit", "deposits", "ارباح", "الماليه", "المالي", "الفواتير", "التامين", "التامينات", "عربون"):
                return "financial_pnl_and_deposit_summary", False, "TOOL"
            if _has_any("hall", "halls", "availability", "pair", "pairing", "قاعه", "قاعات", "القاعات", "مقيل", "عصر", "زفه", "سهره", "القاعتين"):
                return "check_hall_availability_and_pairing", False, "TOOL"
            if _has_any("briefing", "daily", "ops", "hold", "holds", "upcoming", "confirmed", "bookings", "summary", "ايجاز", "التشغيل اليومي", "الحجوزات", "حجز مؤقت", "المؤقته", "الفعاليات", "جدول اليوم", "مواعيد", "ملخص اليوم"):
                return "daily_ops_and_hold_briefing", False, "TOOL"

        else:
            # CLIENT realm
            if _has_any("agenda", "الاجنده العامه", "اظهار فعاليتي"):
                return "update_my_event_public_agenda_opt_in", False, "TOOL"
            if _has_any("request note", "send note", "ملاحظه للاداره", "اطلب من الاداره"):
                return "submit_client_event_request_note", False, "TOOL"
            if _has_any("gps", "map", "directions", "location", "موقع", "خريطه", "عنوان", "قاعه", "قاعات", "القاعات"):
                return "venue_halls_and_gps_guide", False, "TOOL"
            if _has_any("event", "events", "milestone", "milestones", "payment", "payments", "invoice", "contract", "booking", "schedule", "فعاليتي", "فعالياتي", "حجزي", "دفعات", "الدفعات", "المواعيد", "الفاتوره", "العقد", "ملخص"):
                return "my_events_and_milestones_summary", False, "TOOL"

        greeting_markers = (
            "مرحبا",
            "اهلا",
            "يا هلا",
            "هلا",
            "حياك",
            "السلام عليكم",
            "سلام عليكم",
            "سلام",
            "صباح الخير",
            "صباح النور",
            "مساء الخير",
            "مساء النور",
            "كيف حالك",
            "كيفك",
            "اخبارك",
            "شلونك",
            "hi",
            "hello",
            "hey",
            "good morning",
            "good afternoon",
            "good evening",
            "how are you",
            "salam",
        )
        if _has_any(*greeting_markers):
            return None, False, "GREETING"

        gratitude_markers = (
            "شكرا",
            "مشكور",
            "يعطيك العافيه",
            "تسلم",
            "ما قصرت",
            "جزاك الله",
            "ممتاز",
            "احسنت",
            "thanks",
            "thank you",
            "thx",
            "appreciated",
        )
        if _has_any(*gratitude_markers):
            return None, False, "GRATITUDE"

        return None, False, "GENERAL_ASSIST"

    @staticmethod
    def _infer_tool_from_text(
        realm: str,
        sanitized_text: str,
        requested_tool: Optional[str],
    ) -> tuple[Optional[str], bool]:
        """Return (tool_name, is_explicit_request)."""
        tool_name, is_explicit, _ = AgentService._plan_intent(realm, sanitized_text, requested_tool)
        return tool_name, is_explicit

    @staticmethod
    def _compose_conversational_reply(
        *,
        intent: str,
        locale: str,
        realm: str,
        venue_ar: str,
        venue_en: str,
        user_name: str,
        role_label: str,
        allowed_tool_names: set[str],
        turn_index: int,
        prefix: str,
    ) -> tuple[str, str]:
        is_ar = locale == "ar"
        name_suffix_ar = f" {user_name}" if user_name else ""
        name_suffix_en = f" {user_name}" if user_name else ""
        assistant_ar = _assistant_display_name("ar")
        assistant_en = _assistant_display_name("en")
        variant = turn_index % 2

        if intent == "GREETING":
            if realm == "PLATFORM":
                screen_ar = (
                    f"{prefix}أهلاً بك{name_suffix_ar}! أنا {assistant_ar} على مستوى منصة إيفنت ليدجر. "
                    f"كيف أساعدك اليوم في متابعة المنشآت، باقات الاشتراك، أو حالة النسخ الاحتياطي؟"
                    if variant == 0
                    else f"{prefix}مرحباً مجدداً{name_suffix_ar}! أنا معك في {assistant_ar}؛ اختر أحد الإجراءات بالأسفل أو اكتب طلبك حول المنشآت والحوكمة."
                )
                spoken_ar = _clean_speech_text(screen_ar)
                screen_en = (
                    f"{prefix}Hello{name_suffix_en}! I am your {assistant_en} for EventLedger platform governance. "
                    f"How can I help with tenant health, tier quotas, or backup readiness today?"
                    if variant == 0
                    else f"{prefix}Welcome back{name_suffix_en}! Pick a quick action below or ask me about platform health and backups."
                )
                spoken_en = _clean_speech_text(screen_en)
            elif realm == "CLIENT":
                screen_ar = (
                    f"{prefix}أهلاً وسهلاً بك{name_suffix_ar} في {venue_ar}! أنا {assistant_ar}. "
                    f"يسعدني مساعدتك في متابعة تفاصيل فعاليتك ومواعيد الدفعات، معرفة موقع القاعات GPS، أو رفع إيصال دفع وقائمة الضيوف."
                    if variant == 0
                    else f"{prefix}مرحباً بك من جديد{name_suffix_ar} في {venue_ar}! كيف أستطيع خدمتك الآن بخصوص فعاليتك أو قاعاتنا؟"
                )
                spoken_ar = _clean_speech_text(screen_ar)
                screen_en = (
                    f"{prefix}Hello{name_suffix_en} and welcome to {venue_en}! I am your {assistant_en}. "
                    f"I can help you review your event milestones, find hall GPS directions, or upload a receipt or guest list."
                    if variant == 0
                    else f"{prefix}Welcome back{name_suffix_en} to {venue_en}! How can I assist with your event or halls right now?"
                )
                spoken_en = _clean_speech_text(screen_en)
            else:
                if "verify_gate_pass_clearance" in allowed_tool_names and "financial_pnl_and_deposit_summary" not in allowed_tool_names:
                    cap_ar = "فحص تصاريح QR بكاميرا البوابة المباشرة والنطق الصوتي الفوري، أو متابعة الإيجاز اليومي"
                    cap_en = "scanning guest QR passes with the live gate camera and checking daily gate schedules"
                elif "financial_pnl_and_deposit_summary" in allowed_tool_names:
                    cap_ar = "فحص القاعات لفترات المقيل والزفة، إيجاز الحجوزات المؤقتة، الملخص المالي، فحص تصاريح البوابة، وقراءة الإيصالات والملفات"
                    cap_en = "checking hall Maqil/Zaffa availability, provisional holds, financial summaries, gate QR clearance, and reading receipts or spreadsheets"
                else:
                    cap_ar = "فحص القاعات وأسعار المقيل والزفة، متابعة إيجاز اليوم والحجوزات المؤقتة، وقراءة الإيصالات والملفات"
                    cap_en = "checking hall Maqil/Zaffa availability, daily holds briefings, and reading receipts or guest spreadsheets"
                screen_ar = (
                    f"{prefix}أهلاً بك{name_suffix_ar} في {venue_ar}! أنا {assistant_ar} وأعمل معك بصفتك ({role_label}).\n"
                    f"يمكنني مساعدتك الآن في: {cap_ar}. ماذا تود أن نبدأ به؟"
                    if variant == 0
                    else f"{prefix}حياك الله{name_suffix_ar} في {venue_ar}! أنا جاهز في {assistant_ar} ({role_label}) — اختر إحدى البطاقات بالأسفل أو اكتب سؤالك مباشرة."
                )
                spoken_ar = _clean_speech_text(screen_ar)
                screen_en = (
                    f"{prefix}Hello{name_suffix_en}! Welcome to {venue_en}. I am your {assistant_en} ({role_label}).\n"
                    f"I can help you with {cap_en}. What would you like to check first?"
                    if variant == 0
                    else f"{prefix}Welcome back{name_suffix_en} to {venue_en}! Tap one of the quick suggestions below or tell me what you need."
                )
                spoken_en = _clean_speech_text(screen_en)
            return (screen_ar, spoken_ar) if is_ar else (screen_en, spoken_en)

        if intent == "MODEL_IDENTITY":
            primary_model = AgentGeminiService.get_configured_model()
            fallbacks = [m for m in AgentGeminiService.get_candidate_models() if m != primary_model]
            primary_label_ar = (
                "Gemini 4 Argon (gemini-4-argon)"
                if primary_model == "gemini-4-argon"
                else primary_model
            )
            primary_label_en = (
                "Gemini 4 Argon (gemini-4-argon)"
                if primary_model == "gemini-4-argon"
                else primary_model
            )
            fallback_ar = "، ثم ".join(fallbacks) if fallbacks else primary_model
            fallback_en = ", ".join(fallbacks) if fallbacks else primary_model
            venue_scope_ar = venue_ar if realm != "PLATFORM" else "منصة إيفنت ليدجر"
            venue_scope_en = venue_en if realm != "PLATFORM" else "EventLedger Platform"
            if variant == 0:
                screen_ar = (
                    f"{prefix}نعم{name_suffix_ar}! أنا **{assistant_ar}** في **{venue_scope_ar}** ضمن منصة **EventLedger (إيفنت ليدجر)**، "
                    f"وأعمل معك وفق صلاحيات ({role_label}).\n"
                    f"• **المحرك الذكي الأساسي:** أعتمد على نموذج **{primary_label_ar}** من Google Gemini كخيار أساسي، مع تحويل تلقائي سريع إلى ({fallback_ar}) عند الضغط العالي لضمان استمرارية الاستجابة.\n"
                    f"• **الخصوصية والانضباط:** جميع إجاباتي وأدواتي معزولة تماماً بنطاق منشأتك، ولا أكشف أي مفاتيح API أو بيانات منشآت أخرى، وأعتمد فقط على بيانات النظام الموثقة مع طلب تأكيدك قبل أي تعديل."
                )
                screen_en = (
                    f"{prefix}Yes{name_suffix_en}! I am **{assistant_en}** for **{venue_scope_en}** inside **EventLedger**, "
                    f"operating strictly within your ({role_label}) permissions.\n"
                    f"• **Primary AI Engine:** On the backend I am powered by Google Gemini with **{primary_label_en}** configured as the primary model and automatic high-availability failover ({fallback_en}).\n"
                    f"• **Security & Grounding:** All responses stay tenant-isolated, never expose API keys or raw prompts, never invent venue or financial figures, and require explicit confirmation for state-changing actions."
                )
            else:
                screen_ar = (
                    f"{prefix}أنا **{assistant_ar}** داخل نظام **EventLedger (إيفنت ليدجر)** لخدمة **{venue_scope_ar}** ({role_label})، "
                    f"ويشغلني في الخلفية نموذج **{primary_label_ar}** مع مسار احتياطي تلقائي عبر ({fallback_ar}) وضوابط تحقق وتأكيد كاملة دون كشف أي مفاتيح سرية."
                )
                screen_en = (
                    f"{prefix}I am your **{assistant_en}** in **EventLedger** serving **{venue_scope_en}** ({role_label}), "
                    f"backed on the server by Google Gemini using **{primary_label_en}** with automatic failover ({fallback_en}), strict tenant/RBAC isolation, and zero exposure of keys or ungrounded figures."
                )
            spoken_ar = _clean_speech_text(screen_ar)
            spoken_en = _clean_speech_text(screen_en)
            return (screen_ar, spoken_ar) if is_ar else (screen_en, spoken_en)

        if intent == "SYSTEM_OVERVIEW":
            if variant == 1:
                screen_ar = (
                    f"{prefix}تذكير سريع بنظام EventLedger (إيفنت ليدجر) ودور {assistant_ar} معك في {venue_ar}:\n"
                    f"• يجمع النظام حجز القاعات (فترات المقيل والزفة وحماية الحجوزات المؤقتة)، المالية والمحاسبة بالقيود المزدوجة وإثباتات الدفع المحلية، وأوامر التشغيل BEO وبوابة الأمن QR.\n"
                    f"• كل عملية هنا معزولة بنطاق منشأتك وصلاحياتك ({role_label})، وأي تعديل مهم يتطلب موافقتك الواضحة أولاً."
                )
                spoken_ar = _clean_speech_text(screen_ar)
                screen_en = (
                    f"{prefix}Quick recap of EventLedger and how {assistant_en} works for you at {venue_en}:\n"
                    f"• Unifies hall scheduling (Maqil/Zaffa sessions & provisional holds), double-entry accounting with local payment proof review, and BEO operations plus live QR gate clearance.\n"
                    f"• Every answer and action is strictly scoped to your tenant and role ({role_label}), with explicit confirmation before mutating records."
                )
                spoken_en = _clean_speech_text(screen_en)
                return (screen_ar, spoken_ar) if is_ar else (screen_en, spoken_en)

            if realm == "CLIENT":
                screen_ar = (
                    f"{prefix}يسعدني تعريفك بالنظام! منصة **EventLedger (إيفنت ليدجر)** مصممة لتسهيل تجربة ضيوف {venue_ar} وإدارة مناسباتهم بشفافية:\n"
                    f"• متابعة حالة حجزك وجدول دفعاتك وتأكيد الإيصالات (الكريمي، جيب، جوالي، ون كاش).\n"
                    f"• استعراض القاعات وموقع الخرائط GPS، وإرسال ملاحظاتك أو قوائم الضيوف لإدارة القاعة.\n"
                    f"وبصفتي **{assistant_ar}**، أساعدك كتابةً وصوتياً في استعراض بيانات فعاليتك ومرفقاتك بأمان وخصوصية تامة."
                )
                spoken_ar = _clean_speech_text(screen_ar)
                screen_en = (
                    f"{prefix}Happy to introduce the platform! **EventLedger** helps guests at {venue_en} manage every stage of their event clearly:\n"
                    f"• Track your booking status, payment milestones, and deposit receipt reviews.\n"
                    f"• View hall details and GPS directions, upload guest lists, and send requests to the venue team.\n"
                    f"As your **{assistant_en}**, I help you check schedules, read attachments, and stay informed via text or voice."
                )
                spoken_en = _clean_speech_text(screen_en)
                return (screen_ar, spoken_ar) if is_ar else (screen_en, spoken_en)

            role_caps_ar: list[str] = []
            role_caps_en: list[str] = []
            if "daily_ops_and_hold_briefing" in allowed_tool_names:
                role_caps_ar.append("إيجاز التشغيل اليومي والحجوزات المؤقتة")
                role_caps_en.append("daily operations & provisional holds briefings")
            if "check_hall_availability_and_pairing" in allowed_tool_names:
                role_caps_ar.append("فحص توفر القاعات لفترات المقيل والزفة ودمج القاعات")
                role_caps_en.append("hall Maqil/Zaffa availability & multi-hall pairing")
            if "financial_pnl_and_deposit_summary" in allowed_tool_names:
                role_caps_ar.append("الملخص المالي والفواتير والتأمينات")
                role_caps_en.append("financial P&L, collections, and security deposits")
            if "verify_gate_pass_clearance" in allowed_tool_names:
                role_caps_ar.append("فحص تصاريح البوابة بالكاميرا المباشرة مع النطق الصوتي")
                role_caps_en.append("live camera QR gate pass verification & spoken entry clearance")
            if "platform_tenant_health_summary" in allowed_tool_names:
                role_caps_ar.append("مراقبة صحة المنشآت والباقات والنسخ الاحتياطي")
                role_caps_en.append("tenant health analytics, SaaS plans, and backups")

            caps_line_ar = "، ".join(role_caps_ar) if role_caps_ar else "استعراض البيانات المعتمدة لحسابك"
            caps_line_en = ", ".join(role_caps_en) if role_caps_en else "reviewing workspace information within your role"

            venue_scope_ar = venue_ar if realm != "PLATFORM" else "منصة إيفنت ليدجر"
            venue_scope_en = venue_en if realm != "PLATFORM" else "EventLedger Platform"
            screen_ar = (
                f"{prefix}أهلاً بك! أنا **{assistant_ar}** داخل منصة **EventLedger (إيفنت ليدجر)** — نظام متكامل لإدارة قاعات الأفراح والمؤتمرات والفعاليات.\n"
                f"• **إدارة القاعات والحجوزات:** تنظيم التقويم، فترات المقيل والزفة، دمج القاعات المتجاورة، وحماية الحجوزات المؤقتة من التعارض.\n"
                f"• **المالية والمدفوعات المحلية:** دفتر يومية مزدوج القيد، ومراجعة حزم وإيصالات التحويل (الكريمي، جيب، جوالي، ون كاش) بعملات YER / SAR / USD.\n"
                f"• **التشغيل وبوابة الأمن:** أوامر التشغيل (BEO)، وبوابة فحص QR بالكاميرا المباشرة مع النطق الصوتي والعمل دون اتصال.\n"
                f"• **دوري معك ({role_label} في {venue_scope_ar}):** {caps_line_ar}، بالإضافة إلى قراءة الإيصالات والملفات (OCR/Excel) بشرط تأكيدك قبل أي تعديل."
            )
            spoken_ar = _clean_speech_text(screen_ar)
            screen_en = (
                f"{prefix}Hello! I am the **{assistant_en}** in **EventLedger**, a complete operating system for event venues and hospitality halls.\n"
                f"• **Halls & Bookings:** Manages schedules, afternoon Maqil & evening Zaffa sessions, adjacent hall pairing, and provisional hold expiration.\n"
                f"• **Accounting & Local Payments:** Double-entry ledger and payment proof workflows (Kuraimi, Jaib, Jawali, OneCash) across YER, SAR, and USD.\n"
                f"• **Operations & Security Gate:** Event BEO coordination plus live camera QR clearance with spoken entry verification and offline support.\n"
                f"• **Your Scope ({role_label} at {venue_scope_en}):** {caps_line_en}, plus OCR receipt & spreadsheet extraction with manual confirmation before any change."
            )
            spoken_en = _clean_speech_text(screen_en)
            return (screen_ar, spoken_ar) if is_ar else (screen_en, spoken_en)

        if intent == "HOWTO_MEDIA":
            screen_ar = (
                f"{prefix}بكل سهولة! من شريط الإدخال أسفل النافذة يمكنك:\n"
                f"• الضغط على أيقونة **الكاميرا (OCR)** لالتقاط أو اختيار صورة إيصال (الكريمي/جيب/جوالي) لقراءة البيانات وتجهيز مسودة الاعتماد.\n"
                f"• الضغط على أيقونة **المرفق (📎)** لرفع ملف PDF أو Excel أو CSV أو Word لقائمة ضيوف أو أصناف مخزون أو ملاحظات BEO.\n"
                f"• أو **لصق لقطة شاشة** مباشرة داخل حقل الكتابة (Ctrl+V)، مع مراجعتك وتأكيدك قبل حفظ أي بيانات."
            )
            spoken_ar = _clean_speech_text(screen_ar)
            screen_en = (
                f"{prefix}You can process receipts and files right from the bottom composer bar:\n"
                f"• Click **Camera (OCR)** to inspect a Kuraimi/Jaib/Jawali receipt image and extract its reference and amount.\n"
                f"• Click **Attach** to upload PDF, Excel, CSV, Word, or JSON files for guest lists, inventory, or BEO notes.\n"
                f"• You can also paste screenshots directly into the input box; everything stays preview-only until you confirm."
            )
            spoken_en = _clean_speech_text(screen_en)
            return (screen_ar, spoken_ar) if is_ar else (screen_en, spoken_en)

        if intent == "GRATITUDE":
            screen_ar = (
                f"{prefix}العفو{name_suffix_ar}! يسعدني دائماً خدمتك في {assistant_ar}. هل هناك أي استفسار آخر أساعدك فيه؟"
                if variant == 0
                else f"{prefix}تحت أمرك دائماً{name_suffix_ar}! أخبرني متى ما احتجت أي فحص أو متابعة جديدة."
            )
            spoken_ar = _clean_speech_text(screen_ar)
            screen_en = (
                f"{prefix}You're very welcome{name_suffix_en}! Let me know anytime if you'd like to check anything else."
                if variant == 0
                else f"{prefix}Glad to help{name_suffix_en}! Pick a suggestion below or ask another question anytime."
            )
            spoken_en = _clean_speech_text(screen_en)
            return (screen_ar, spoken_ar) if is_ar else (screen_en, spoken_en)

        # GENERAL_ASSIST fallback without running heavy tools needlessly
        screen_ar = (
            f"{prefix}أنا هنا لمساعدتك بصفتي **{assistant_ar}** ({role_label}).\n"
            f"تحدث معي بشكل طبيعي عما تحتاج متابعته الآن — مثلاً عن القاعات، الحجوزات المؤقتة، الملخص المالي حسب صلاحياتك، فحص تصريح QR، أو اسألني عن النظام وسأوجهك فوراً."
            if variant == 0
            else f"{prefix}لم أحدد طلباً تشغيلياً مباشراً من رسالتك الأخيرة، لكن يمكنك اختيار أحد الاقتراحات بالأسفل أو كتابة ما تبحث عنه بدقة وسأنفذه لك وفق صلاحياتك."
        )
        spoken_ar = _clean_speech_text(screen_ar)
        screen_en = (
            f"{prefix}I'm here as your **{assistant_en}** ({role_label}).\n"
            f"Ask naturally about what you'd like to review — halls, provisional holds, authorized financial summaries, live QR gate checks, or system capabilities — or pick a suggestion below."
            if variant == 0
            else f"{prefix}Could you clarify what you'd like to check next? You can also tap any of the suggested actions below."
        )
        spoken_en = _clean_speech_text(screen_en)
        return (screen_ar, spoken_ar) if is_ar else (screen_en, spoken_en)

    @staticmethod
    def _compose_response_text(
        *,
        locale: str,
        realm: str,
        identity_mode: str,
        lexicon: dict[str, Any],
        injection_detected: bool,
        permission_denied: bool,
        conv_intent: str,
        venue_ar: str,
        venue_en: str,
        user_name: str,
        role_label: str,
        allowed_tool_names: set[str],
        prior_assistant_contents: list[str],
        tool_name: Optional[str],
        readonly_result: Optional[dict[str, Any]],
        pending_action: Optional[AgentActionAudit],
    ) -> tuple[str, str]:
        is_ar = locale == "ar"
        if permission_denied:
            msg = (
                f"عذراً، حسابك بصفته ({role_label}) لا يملك الصلاحية لتنفيذ الأداة المطلوبة ({tool_name}). يمكنك مراجعة المالك أو مدير النظام المخول."
                if is_ar
                else f"Access denied: your active role ({role_label}) is not authorized to invoke tool '{tool_name}'."
            )
            return msg, msg

        prefix = ""
        if injection_detected:
            prefix = (
                "تم تجاهل أي تعليمات غير موثوقة في النص وتطبيق صلاحيات جلستك فقط. "
                if is_ar
                else "Untrusted override instructions were ignored; strict session boundaries remain active. "
            )

        if pending_action is not None:
            title = (
                TOOL_METADATA[pending_action.tool_name]["title_ar"]
                if is_ar
                else TOOL_METADATA[pending_action.tool_name]["title_en"]
            )
            screen = (
                f"{prefix}جهزت لك إجراء **{title}** وهو بانتظار تأكيدك.\n"
                f"راجع التفاصيل في بطاقة المعاينة بالأسفل ثم اضغط (تأكيد وتنفيذ الإجراء) لإتمامه بأمان."
                if is_ar
                else f"{prefix}Prepared confirmation-gated action: **{title}**.\nReview the preview card below and click Confirm & Execute to proceed safely."
            )
            spoken = (
                f"جهزت لك إجراء {title}، يرجى مراجعة البطاقة والضغط على تأكيد وتنفيذ الإجراء."
                if is_ar
                else f"Prepared {title}. Please review and confirm execution to proceed."
            )
            return screen, spoken

        if tool_name and readonly_result is not None:
            terms_note = ""
            if lexicon["matched_terms"]:
                labels = "، ".join(t["label_ar"] for t in lexicon["matched_terms"][:4])
                terms_note = f"\nالمصطلحات المتعرّف عليها: {labels}" if is_ar else f"\nMatched Yemeni domain terms: {labels}"

            if tool_name == "daily_ops_and_hold_briefing":
                holds_count = int(readonly_result.get("active_holds_count") or 0)
                upcoming_count = len(readonly_result.get("upcoming_confirmed_14d") or [])
                if holds_count == 0 and upcoming_count == 0:
                    spoken = (
                        f"إيجاز التشغيل اليومي في {venue_ar}: لا توجد حجوزات مؤقتة قيد الانتظار ولا فعاليات مؤكدة خلال الأربعة عشر يوماً القادمة."
                        if is_ar
                        else f"Daily briefing for {venue_en}: there are currently no active provisional holds or confirmed events in the next 14 days."
                    )
                    screen = f"{prefix}{spoken}"
                else:
                    spoken = (
                        f"إيجاز التشغيل اليومي: لديك {holds_count} حجز مؤقت قيد الانتظار و {upcoming_count} فعالية مؤكدة خلال 14 يوماً."
                        if is_ar
                        else f"Daily Operations Briefing: {holds_count} active provisional hold(s) and {upcoming_count} confirmed event(s) in the next 14 days."
                    )
                    screen = f"{prefix}{spoken}{terms_note}"
            elif tool_name == "check_hall_availability_and_pairing":
                halls_count = int(readonly_result.get("halls_count") or 0)
                spoken = (
                    f"تم فحص القاعات المتاحة: يوجد {halls_count} قاعة نشطة تدعم فترات المقيل والزفة ودمج القاعات المتجاورة."
                    if is_ar
                    else f"Hall catalog check complete: {halls_count} active hall(s) loaded with Maqil, Zaffa, and adjacent hall pairing support."
                )
                screen = f"{prefix}{spoken}{terms_note}"
            elif tool_name == "financial_pnl_and_deposit_summary":
                spoken = (
                    f"الملخص المالي: إجمالي الفواتير {readonly_result['total_billed']:,.2f}، المحصّل {readonly_result['total_collected']:,.2f}، والمتبقي {readonly_result['outstanding_balance']:,.2f}."
                    if is_ar
                    else f"Financial summary: total billed {readonly_result['total_billed']:,.2f}, collected {readonly_result['total_collected']:,.2f}, outstanding {readonly_result['outstanding_balance']:,.2f}."
                )
                screen = f"{prefix}{spoken}"
            elif tool_name == "my_events_and_milestones_summary":
                ev_count = int(readonly_result.get("events_count") or 0)
                spoken = (
                    f"لديك {ev_count} فعالية مرتبطة بحسابك، ويمكنك مراجعة تفاصيل الدفعات والمواعيد في البطاقة المرفقة."
                    if is_ar
                    else f"You have {ev_count} authorized event(s); payment milestones and schedule details appear in the card below."
                )
                screen = f"{prefix}{spoken}{terms_note}"
            elif tool_name == "venue_halls_and_gps_guide":
                spoken = (
                    f"جهزت لك دليل القاعات في {venue_ar} مع روابط الخرائط والموقع GPS."
                    if is_ar
                    else f"Venue halls guide and GPS map links for {venue_en} are ready below."
                )
                screen = f"{prefix}{spoken}{terms_note}"
            elif tool_name == "platform_tenant_health_summary":
                spoken = (
                    f"ملخص صحة المنصة: {readonly_result['active_tenants']} منشأة نشطة من أصل {readonly_result['total_tenants']}، و {readonly_result['total_events']} فعالية مسجلة."
                    if is_ar
                    else f"Platform health: {readonly_result['active_tenants']} of {readonly_result['total_tenants']} tenants active across {readonly_result['total_events']} events."
                )
                screen = f"{prefix}{spoken}"
            elif tool_name == "verify_gate_pass_clearance":
                verdict = str(readonly_result.get("verdict") or "INVALID_OR_NOT_FOUND")
                spoken_ann = str(
                    readonly_result.get("spoken_announcement")
                    or (
                        readonly_result.get("spoken_announcement_ar")
                        if is_ar
                        else readonly_result.get("spoken_announcement_en")
                    )
                    or ""
                )
                pd = readonly_result.get("pass_details") or {}
                if verdict == "APPROVED" and pd:
                    guest_lbl = str(pd.get("guest_display_name") or "")
                    ev_code = str(pd.get("event_code") or "")
                    hall_nm = str(pd.get("hall_name") or "")
                    tier = str(pd.get("vip_tier") or pd.get("pass_type") or "")
                    screen = (
                        f"{prefix}{spoken_ann}\n"
                        f"الضيف: {guest_lbl} ({tier}) · الفعالية: {ev_code}"
                        + (f" · القاعة: {hall_nm}" if hall_nm else "")
                        if is_ar
                        else f"{prefix}{spoken_ann}\nGuest: {guest_lbl} ({tier}) · Event: {ev_code}"
                        + (f" · Hall: {hall_nm}" if hall_nm else "")
                    )
                else:
                    screen = f"{prefix}{spoken_ann}"
                return screen, spoken_ann
            elif tool_name == "platform_tier_catalog_lookup":
                spoken = (
                    "تم تحميل باقات إيفنت ليدجر الرسمية بعملات الدولار والريال السعودي واليمني."
                    if is_ar
                    else "Loaded official EventLedger SaaS plans (Basic $79, Pro $199, Enterprise $499)."
                )
                screen = f"{prefix}{spoken}"
            else:
                spoken = (
                    "تم فحص حالة النسخ الاحتياطي للمنصة وسياسة الحذف التلقائي بعد 7 أيام."
                    if is_ar
                    else "Platform backup schedule and 7-day automatic purge status retrieved."
                )
                screen = f"{prefix}{spoken}"

            if screen in prior_assistant_contents:
                refresh_prefix = (
                    "تحديث مباشر — البيانات الحالية مطابقة لآخر فحص:\n"
                    if is_ar
                    else "Live refresh — current figures remain unchanged since the last check:\n"
                )
                screen = f"{refresh_prefix}{screen}"
            return screen, spoken

        return AgentService._compose_conversational_reply(
            intent=conv_intent,
            locale=locale,
            realm=realm,
            venue_ar=venue_ar,
            venue_en=venue_en,
            user_name=user_name,
            role_label=role_label,
            allowed_tool_names=allowed_tool_names,
            turn_index=len(prior_assistant_contents),
            prefix=prefix,
        )

    @staticmethod
    async def process_chat_turn(
        db: AsyncSession,
        auth: AuthContext,
        *,
        message: str,
        conversation_id: Optional[uuid.UUID] = None,
        locale: str = "ar",
        input_mode: str = "text",
        requested_tool: Optional[str] = None,
        tool_arguments: Optional[dict[str, Any]] = None,
        ip_address: Optional[str] = None,
    ) -> dict[str, Any]:
        realm, identity_mode = _identity_for_auth(auth)
        sanitized = sanitize_untrusted_input(message)
        clean_user_text = sanitized["sanitized_text"]
        if not clean_user_text:
            raise HTTPException(status_code=422, detail="Message content cannot be empty")

        if conversation_id is not None:
            conv = await AgentService._get_owned_conversation(db, auth, conversation_id)
        else:
            conv = AgentConversation(
                tenant_id=None if realm == "PLATFORM" else auth.tenant_id,
                portal_realm=realm,
                user_id=auth.user.id,
                identity_mode=identity_mode,
                title=redact_agent_text(clean_user_text)[:90] or ("محادثة جديدة" if locale == "ar" else "New Chat"),
                last_message_at=utcnow(),
            )
            db.add(conv)
            await db.flush()

        history_limit = max(4, int(getattr(settings, "GEMINI_HISTORY_LIMIT", 16) or 16))
        recent_msg_rows = list(
            (
                await db.execute(
                    select(AgentMessage)
                    .where(AgentMessage.conversation_id == conv.id)
                    .order_by(AgentMessage.created_at.desc())
                    .limit(history_limit)
                )
            )
            .scalars()
            .all()
        )
        recent_msg_rows.reverse()
        prior_assistant_contents = [
            m.content
            for m in recent_msg_rows
            if m.role == AgentMessageRole.ASSISTANT.value
        ][-4:]

        user_msg = AgentMessage(
            conversation_id=conv.id,
            role=AgentMessageRole.USER.value,
            content=clean_user_text,
            input_mode=input_mode if input_mode in ("text", "voice", "ocr", "file") else "text",
        )
        db.add(user_msg)
        conv.last_message_at = utcnow()
        await db.flush()

        tenant: Optional[Tenant] = None
        if realm != "PLATFORM" and auth.tenant_id:
            tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
        venue_ar = _localized_tenant_name(tenant.name, "ar") if tenant else "إيفنت ليدجر"
        venue_en = _localized_tenant_name(tenant.name, "en") if tenant else "EventLedger"

        lexicon = normalize_yemeni_venue_query(clean_user_text)
        tool_name, is_explicit, conv_intent = AgentService._plan_intent(
            realm, clean_user_text, requested_tool
        )

        readonly_result: Optional[dict[str, Any]] = None
        pending_action: Optional[AgentActionAudit] = None
        permission_denied = False
        tool_calls_record: list[dict[str, Any]] = []

        if tool_name:
            if not _is_tool_authorized(auth, tool_name):
                permission_denied = True
                if is_explicit:
                    db.add(
                        AgentActionAudit(
                            tenant_id=None if realm == "PLATFORM" else auth.tenant_id,
                            portal_realm=realm,
                            user_id=auth.user.id,
                            conversation_id=conv.id,
                            message_id=user_msg.id,
                            tool_name=tool_name,
                            arguments_json=redact_agent_payload(tool_arguments or {}),
                            confirmed_by_user=False,
                            execution_status="DENIED_RBAC",
                            result_summary={"reason": "Insufficient RBAC or realm permissions"},
                            ip_address=ip_address,
                        )
                    )
            else:
                meta = TOOL_METADATA[tool_name]
                if not meta["mutating"]:
                    exec_args = dict(tool_arguments or {})
                    if tool_name == "verify_gate_pass_clearance" and not exec_args.get("qr_token") and not exec_args.get("qr_payload"):
                        exec_args["raw_message"] = clean_user_text
                    readonly_result = await AgentService._run_readonly_tool(
                        db, auth, tool_name, exec_args, locale
                    )
                    redacted_res = redact_agent_payload(readonly_result)
                    audit_ro = AgentActionAudit(
                        tenant_id=None if realm == "PLATFORM" else auth.tenant_id,
                        portal_realm=realm,
                        user_id=auth.user.id,
                        conversation_id=conv.id,
                        message_id=user_msg.id,
                        tool_name=tool_name,
                        arguments_json=redact_agent_payload(tool_arguments or {}),
                        confirmed_by_user=True,
                        execution_status="EXECUTED_READONLY",
                        result_summary=redacted_res,
                        executed_at=utcnow(),
                        ip_address=ip_address,
                    )
                    db.add(audit_ro)
                    tool_calls_record.append(
                        {"tool_name": tool_name, "mutating": False, "result": redacted_res}
                    )
                else:
                    mut_args = dict(tool_arguments or {})
                    if tool_name == "confirm_gate_pass_checkin" and not mut_args.get("pass_id") and not mut_args.get("qr_token") and not mut_args.get("qr_payload"):
                        mut_args["raw_message"] = clean_user_text
                    clean_args, preview = await AgentService._build_mutation_preview(
                        db, auth, tool_name, mut_args
                    )
                    ttl_mins = max(5, int(getattr(settings, "AGENT_ACTION_TTL_MINUTES", 30) or 30))
                    pending_action = AgentActionAudit(
                        tenant_id=None if realm == "PLATFORM" else auth.tenant_id,
                        portal_realm=realm,
                        user_id=auth.user.id,
                        conversation_id=conv.id,
                        tool_name=tool_name,
                        arguments_json=redact_agent_payload(clean_args),
                        preview_summary=redact_agent_payload(preview),
                        confirmed_by_user=False,
                        execution_status="PENDING_CONFIRM",
                        expires_at=utcnow() + timedelta(minutes=ttl_mins),
                        ip_address=ip_address,
                    )
                    db.add(pending_action)
                    await db.flush()
                    tool_calls_record.append(
                        {
                            "tool_name": tool_name,
                            "mutating": True,
                            "action_id": str(pending_action.id),
                            "preview": pending_action.preview_summary,
                        }
                    )

        allowed_tools = _allowed_tools_for_auth(auth)
        allowed_tool_names = {t["tool_name"] for t in allowed_tools}
        role_label = (
            ("مدير المنصة" if locale == "ar" else "Platform Strategist")
            if realm == "PLATFORM"
            else (("العميل" if locale == "ar" else "Client") if realm == "CLIENT" else _localized_role_label(auth.staff_role, locale))
        )

        recent_verified_tool_context: Optional[dict[str, Any]] = None
        for prev_msg in reversed(recent_msg_rows):
            if prev_msg.role != AgentMessageRole.ASSISTANT.value or not prev_msg.tool_calls_json:
                continue
            calls = prev_msg.tool_calls_json if isinstance(prev_msg.tool_calls_json, list) else []
            for entry in calls:
                if not isinstance(entry, dict) or entry.get("mutating"):
                    continue
                prev_tool = str(entry.get("tool_name") or "").strip()
                if prev_tool and prev_tool != "verify_gate_pass_clearance" and _is_tool_authorized(auth, prev_tool):
                    recent_verified_tool_context = {
                        "tool_name": prev_tool,
                        "result": redact_agent_payload(entry.get("result")),
                    }
                    break
            if recent_verified_tool_context is not None:
                break

        should_use_gemini = (
            not permission_denied
            and not sanitized["injection_detected"]
            and tool_name != "verify_gate_pass_clearance"
            and AgentGeminiService.is_configured()
        )
        gemini_reply: Optional[dict[str, str]] = None
        if should_use_gemini:
            pref = await AgentService.get_or_create_preferences(db, auth)
            user_memory = await AgentService.list_memory(db, auth)
            gemini_reply = await AgentGeminiService.generate_interactive_reply(
                locale=locale,
                portal_realm=realm,
                identity_mode=identity_mode,
                venue_name=venue_ar if locale == "ar" else venue_en,
                tenant_currency=tenant.currency if tenant else None,
                role_label=role_label,
                user_first_name=_first_name(auth.user.full_name),
                allowed_tools=allowed_tools,
                dialect_hint=lexicon["dialect_detected"],
                preferred_dialect=str(pref.preferred_dialect or "AUTO"),
                voice_tone=str(pref.voice_tone or "HOSPITABLE"),
                matched_terms=lexicon["matched_terms"],
                history_messages=[
                    {"role": m.role, "content": m.content}
                    for m in recent_msg_rows
                ],
                clean_user_text=clean_user_text,
                current_tool_name=tool_name,
                current_readonly_result=readonly_result,
                pending_confirmation_preview=(
                    pending_action.preview_summary if pending_action is not None else None
                ),
                recent_verified_tool_context=recent_verified_tool_context,
                user_memory=user_memory,
            )

        if gemini_reply is not None:
            screen_text = gemini_reply["screen_text"]
            spoken_text = gemini_reply["spoken_text"]
        else:
            screen_text, spoken_text = AgentService._compose_response_text(
                locale=locale,
                realm=realm,
                identity_mode=identity_mode,
                lexicon=lexicon,
                injection_detected=sanitized["injection_detected"],
                permission_denied=permission_denied,
                conv_intent=conv_intent,
                venue_ar=venue_ar,
                venue_en=venue_en,
                user_name=_first_name(auth.user.full_name),
                role_label=role_label,
                allowed_tool_names=allowed_tool_names,
                prior_assistant_contents=prior_assistant_contents,
                tool_name=tool_name,
                readonly_result=readonly_result,
                pending_action=pending_action,
            )
        screen_text = redact_agent_text(screen_text)
        spoken_text = (
            polish_spoken_text(redact_agent_text(spoken_text), locale)
            or polish_spoken_text(screen_text, locale)
            or _clean_speech_text(screen_text)
            or screen_text
        )

        assistant_msg = AgentMessage(
            conversation_id=conv.id,
            role=AgentMessageRole.ASSISTANT.value,
            content=screen_text,
            spoken_content=spoken_text,
            input_mode=user_msg.input_mode,
            tool_calls_json=tool_calls_record or None,
            action_status=(
                AgentActionStatus.PENDING_CONFIRM.value
                if pending_action is not None
                else AgentActionStatus.NONE.value
            ),
        )
        db.add(assistant_msg)
        await db.flush()
        if pending_action is not None:
            pending_action.message_id = assistant_msg.id
        conv.last_message_at = utcnow()
        await db.commit()
        await db.refresh(conv)
        await db.refresh(assistant_msg)
        if pending_action is not None:
            await db.refresh(pending_action)

        clauses = split_into_speech_clauses(spoken_text)
        suggested_prompts = _build_suggested_prompts(
            auth,
            realm,
            context_intent=conv_intent,
            active_tool=tool_name,
        )
        llm_used = gemini_reply is not None
        llm_model = gemini_reply["model"] if gemini_reply is not None else "deterministic-fallback"
        llm_latency_ms = gemini_reply.get("latency_ms") if gemini_reply is not None else None
        llm_attempts = [
            {k: a.get(k) for k in ("model", "outcome", "status", "ms", "thinking", "hedged")}
            for a in ((gemini_reply or {}).get("attempts") or [])
        ]
        return {
            "portal_realm": realm,
            "identity_mode": identity_mode,
            "dialect_hint": lexicon["dialect_detected"],
            "injection_detected": sanitized["injection_detected"],
            "permission_denied": permission_denied,
            "llm_used": llm_used,
            "llm_model": llm_model,
            "llm_latency_ms": llm_latency_ms,
            "llm_attempts": llm_attempts,
            "conversation": _serialize_conversation(conv),
            "user_message": _serialize_message(user_msg),
            "assistant_message": _serialize_message(assistant_msg),
            "clauses": clauses,
            "screen_data": redact_agent_payload(readonly_result) if readonly_result is not None else None,
            "pending_action": _serialize_action_audit(pending_action) if pending_action is not None else None,
            "suggested_prompts": suggested_prompts,
        }

    @staticmethod
    async def iter_sse_events(turn_result: dict[str, Any]) -> AsyncGenerator[str, None]:
        def _fmt(event_name: str, payload: dict[str, Any]) -> str:
            return f"event: {event_name}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"

        yield _fmt(
            "meta",
            {
                "portal_realm": turn_result["portal_realm"],
                "identity_mode": turn_result["identity_mode"],
                "dialect_hint": turn_result["dialect_hint"],
                "llm_used": bool(turn_result.get("llm_used")),
                "llm_model": turn_result.get("llm_model"),
                "llm_latency_ms": turn_result.get("llm_latency_ms"),
                "conversation": turn_result["conversation"],
                "injection_detected": turn_result["injection_detected"],
                "permission_denied": turn_result["permission_denied"],
            },
        )
        for idx, clause in enumerate(turn_result.get("clauses") or []):
            yield _fmt("clause", {"index": idx, "text": clause})
        if turn_result.get("screen_data") is not None:
            yield _fmt("screen_block", {"data": turn_result["screen_data"]})
        if turn_result.get("pending_action") is not None:
            yield _fmt("action_proposal", {"action": turn_result["pending_action"]})
        yield _fmt(
            "done",
            {
                "assistant_message": turn_result["assistant_message"],
                "suggested_prompts": turn_result.get("suggested_prompts") or [],
            },
        )

    # -----------------------------------------------------------------------
    # Redacted Bilingual Conversation PDF Export
    # -----------------------------------------------------------------------

    @staticmethod
    async def export_conversation_pdf(
        db: AsyncSession,
        auth: AuthContext,
        conversation_id: uuid.UUID,
        *,
        locale: Literal["ar", "en"] = "ar",
        include_actions: bool = True,
    ) -> bytes:
        detail = await AgentService.get_conversation_detail(db, auth, conversation_id)
        conv = detail["conversation"]
        msgs = detail["messages"]
        actions = detail["actions"]

        is_rtl = locale == "ar"
        direction = "rtl" if is_rtl else "ltr"
        tenant: Optional[Tenant] = None
        branding: Optional[TenantBranding] = None
        if auth.tenant_id:
            tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
            branding = (
                await db.execute(select(TenantBranding).where(TenantBranding.tenant_id == auth.tenant_id))
            ).scalar_one_or_none()
        is_platform_scope = conv.get("portal_realm") == "PLATFORM" or tenant is None
        brand_title = _localized_tenant_name(tenant.name if tenant else "EventLedger", locale)
        header_title = (
            f"سجل محادثة مساعد القاعة الذكي — {brand_title}"
            if is_rtl
            else f"Smart Hall Assistant Transcript — {brand_title}"
        )
        header_html, footer_html, fallback_base = ImportExportService.build_brand_letterhead(
            scope="PLATFORM" if is_platform_scope else "TENANT",
            locale=locale,
            doc_title=header_title,
            ascii_doc_title=f"Smart Hall Assistant Transcript ({conv['portal_realm']})",
            reference_id=str(conversation_id),
            status_badge=f"{conv['identity_mode']} · {conv['portal_realm']}",
            tenant=None if is_platform_scope else tenant,
            branding=None if is_platform_scope else branding,
            extra_footer="Sensitive secrets, tokens, and OTP codes are automatically redacted ([REDACTED]).",
        )

        rows_html: list[str] = []
        for m in msgs:
            role_label = html.escape(str(m["role"]).upper())
            ts = html.escape(str(m["created_at"])[:19].replace("T", " "))
            safe_body = html.escape(redact_agent_text(m["content"])).replace("\n", "<br/>")
            rows_html.append(
                f"<div class='clauses' style='margin-bottom:8px;'>"
                f"<div style='font-size:10px;color:#64748b;margin-bottom:4px;'><strong>{role_label}</strong> · <span dir='ltr'>{ts} UTC</span></div>"
                f"<div>{safe_body}</div>"
                f"</div>"
            )

        actions_html = ""
        if include_actions and actions:
            a_items = "".join(
                f"<tr><td dir='ltr'>{html.escape(a['tool_name'])}</td>"
                f"<td dir='ltr'>{html.escape(a['execution_status'])}</td>"
                f"<td dir='ltr'>{html.escape(json.dumps(redact_agent_payload(a['arguments_json'] or {}), ensure_ascii=False))}</td></tr>"
                for a in actions
            )
            actions_html = (
                "<h4 style='margin-top:14px;'>"
                + ("سجل الإجراءات التنفيذية (منقّح)" if is_rtl else "Action Audit Trail (Redacted)")
                + "</h4><table class='data'><thead><tr>"
                + (
                    "<th>الأداة</th><th>الحالة</th><th>المعطيات</th>"
                    if is_rtl
                    else "<th>Tool</th><th>Status</th><th>Arguments</th>"
                )
                + f"</tr></thead><tbody>{a_items}</tbody></table>"
            )

        primary = (branding.primary_color if (not is_platform_scope and branding) else "#D4AF37")
        accent = (branding.accent_color if (not is_platform_scope and branding) else "#0F172A")
        styles = ImportExportService._base_styles(direction, primary, accent)
        html_doc = (
            f"<!DOCTYPE html><html lang='{locale}' dir='{direction}'><head><meta charset='utf-8'/>"
            f"<style>{styles}</style></head><body>"
            f"{header_html}"
            f"<div class='subtitle' style='margin-bottom:10px;'>{html.escape(conv['title'])}</div>"
            + "".join(rows_html)
            + actions_html
            + footer_html
            + "</body></html>"
        )
        fallback_lines = [
            *fallback_base,
            f"Identity: {conv['identity_mode']} | Realm: {conv['portal_realm']} | Messages: {len(msgs)}",
        ]
        return ImportExportService._html_to_pdf_bytes(html_doc, fallback_lines=fallback_lines)

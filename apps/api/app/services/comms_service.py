import asyncio
from datetime import datetime, timedelta
from email.message import EmailMessage
import os
import re
import smtplib
import urllib.parse
import uuid
from typing import Iterable, Optional

import httpx
from fastapi import HTTPException
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.accounting import Invoice, PaymentMilestone
from app.models.base import utcnow
from app.models.events import Event, EventMessage, EventStatus, HOLD_EVENT_STATUSES
from app.models.events_extensions import NotificationLog
from app.models.tenant import PlatformCommunicationSettings, Tenant, TenantCommunicationSettings
from app.models.users import StaffProfile, StaffRole, User, UserType
from app.services.entitlement_service import check_and_consume_whatsapp_quota
from app.services.hold_policy_service import HoldPolicyService

MENTION_PATTERN = re.compile(r"@(Kitchen|Finance|Ops|Security|Sales)\b", re.IGNORECASE)
_OTP_PHRASE_RE = re.compile(r"((?:OTP|code|رمز[^\n:]{0,25})[:\s]+)(\d{4,8})", re.IGNORECASE)
_DIGITS_OTP_RE = re.compile(r"\b\d{4,8}\b")


def redact_sensitive_log_content(
    content: str,
    template_key: Optional[str] = None,
    category: Optional[str] = None,
) -> str:
    if not content:
        return content
    tpl = (template_key or "").strip().upper()
    cat = (category or "").strip().upper()
    out = _OTP_PHRASE_RE.sub(r"\1••••••", content)
    if cat == "AUTH_SECURITY" or tpl.startswith("AUTH_"):
        out = _DIGITS_OTP_RE.sub("••••••", out)
    return out


class _SafeFormatDict(dict):
    def __missing__(self, key: str) -> str:
        return "{" + key + "}"


DEFAULT_TENANT_TEMPLATES: dict[str, dict[str, str]] = {
    "CLIENT_WELCOME": {
        "label_ar": "ترحيب العميل الجديد",
        "label_en": "New Client Welcome",
        "title_ar": "مرحباً بك في {venue_name}",
        "title_en": "Welcome to {venue_name}",
        "body_ar": (
            "أهلاً {client_name}، يسعدنا انضمامك إلى {venue_name}.\n"
            "يمكنك متابعة حجوزاتك والفواتير والعقود وتصاريح الضيوف عبر بوابة العميل:\n{portal_url}"
        ),
        "body_en": (
            "Hello {client_name}, welcome to {venue_name}.\n"
            "Track your bookings, invoices, contracts, and guest passes anytime via your Client Portal:\n{portal_url}"
        ),
    },
    "BOOKING_CREATED_CLIENT": {
        "label_ar": "تأكيد إنشاء حجز (للعميل)",
        "label_en": "New Booking Created (Client)",
        "title_ar": "تم تسجيل حجزك المؤقت {event_code}",
        "title_en": "Provisional Hold Created · {event_code}",
        "body_ar": (
            "تم تسجيل حجزك رقم {event_code} في {venue_name} ({hall_name}) بتاريخ {start_time}.\n"
            "الإجمالي: {total_amount} {currency}. صلاحية الحجز المؤقت {hold_hours} ساعة حتى سداد دفعة التأكيد."
        ),
        "body_en": (
            "Your booking {event_code} at {venue_name} ({hall_name}) on {start_time} is reserved on a {hold_hours}-hour provisional hold.\n"
            "Total: {total_amount} {currency}. Please upload your deposit receipt within {hold_hours} hours."
        ),
    },
    "BOOKING_CREATED_STAFF": {
        "label_ar": "تنبيه حجز جديد للإدارة",
        "label_en": "New Booking Alert (Staff/Owner)",
        "title_ar": "حجز جديد {event_code} · {client_name}",
        "title_en": "New Booking {event_code} · {client_name}",
        "body_ar": (
            "حجز جديد في {venue_name}!\n"
            "العميل: {client_name} ({client_phone})\n"
            "القاعة: {hall_name} | الموعد: {start_time}\n"
            "رقم الفعالية: {event_code} | الإجمالي: {total_amount} {currency}"
        ),
        "body_en": (
            "New booking created at {venue_name}!\n"
            "Client: {client_name} ({client_phone})\n"
            "Hall: {hall_name} | Date: {start_time}\n"
            "Event Code: {event_code} | Total: {total_amount} {currency}"
        ),
    },
    "AUTH_2FA_OTP": {
        "label_ar": "رمز التحقق الثنائي 2FA",
        "label_en": "2FA WhatsApp Verification OTP",
        "title_ar": "رمز التحقق الثنائي — {brand_name}",
        "title_en": "2FA Verification Code — {brand_name}",
        "body_ar": "رمز التحقق الثنائي للدخول إلى {brand_name} هو: {otp_code} (صالح لمدة 5 دقائق). لا تشارك هذا الرمز مع أي شخص.",
        "body_en": "Your {brand_name} 2FA verification code is: {otp_code} (valid for 5 minutes). Never share this code.",
    },
    "AUTH_PASSWORD_RESET": {
        "label_ar": "إعادة تعيين كلمة المرور OTP",
        "label_en": "Password Reset OTP",
        "title_ar": "استعادة كلمة المرور — {brand_name}",
        "title_en": "Password Reset Code — {brand_name}",
        "body_ar": "رمز إعادة تعيين كلمة المرور لحسابك في {brand_name} هو: {otp_code} (صالح لمدة 5 دقائق).",
        "body_en": "Your password reset code for {brand_name} is: {otp_code} (valid for 5 minutes).",
    },
    "HOLD_REMINDER_48H": {
        "label_ar": "تذكير مهلة الحجز المؤقت",
        "label_en": "Provisional Hold Reminder",
        "title_ar": "تذكير مهلة تثبيت الحجز · {event_code}",
        "title_en": "{hold_hours}h Hold Reminder · {event_code}",
        "body_ar": "تنبيه: يرجى سداد ورفع إيصال دفعة التأكيد للحجز {event_code} قبل انتهاء مهلة الـ {hold_hours} ساعة.",
        "body_en": "Reminder: Please settle and upload your confirmation deposit receipt for {event_code} before the {hold_hours}-hour hold expires.",
    },
    "HOLD_EXPIRED_48H": {
        "label_ar": "انتهاء مهلة الحجز المؤقت",
        "label_en": "Provisional Hold Expired",
        "title_ar": "انتهاء مهلة الحجز المؤقت · {event_code}",
        "title_en": "Provisional Hold Expired · {event_code}",
        "body_ar": "تم إلغاء الحجز المؤقت {event_code} تلقائياً لانتهاء مهلة الـ {hold_hours} ساعة دون سداد دفعة التأكيد.",
        "body_en": "Provisional hold {event_code} expired automatically after {hold_hours} hours without deposit settlement.",
    },
    "PAYMENT_RECEIPT_UPLOADED": {
        "label_ar": "رفع إيصال دفع للمراجعة",
        "label_en": "Payment Receipt Uploaded",
        "title_ar": "إيصال سداد جديد للمراجعة · {event_code}",
        "title_en": "Payment Receipt Under Review · {event_code}",
        "body_ar": "قام العميل {client_name} برفع إيصال سداد ({amount} {currency}) للفعالية {event_code}. يرجى المراجعة والاعتماد المحاسبي.",
        "body_en": "Client {client_name} uploaded a payment receipt ({amount} {currency}) for {event_code}. Ready for Finance verification.",
    },
    "PAYMENT_VERIFIED": {
        "label_ar": "اعتماد الدفعة المالية",
        "label_en": "Payment Verified",
        "title_ar": "تم اعتماد الدفعة المالية · {entry_number}",
        "title_en": "Payment Verified · {entry_number}",
        "body_ar": "تم التحقق المحاسبي من الدفعة ({milestone_title}) بمبلغ {amount} {currency} للفعالية {event_code}.",
        "body_en": "Payment verified ({milestone_title}) for {amount} {currency} on event {event_code} (GL {entry_number}).",
    },
    "PAYMENT_RETURNED": {
        "label_ar": "إعادة إيصال للتعديل",
        "label_en": "Payment Receipt Returned",
        "title_ar": "إيصال دفعة يحتاج تعديل · {event_code}",
        "title_en": "Payment Receipt Returned · {event_code}",
        "body_ar": "يرجى إعادة رفع إيصال ({milestone_title}): {remarks}",
        "body_en": "Please re-upload receipt for ({milestone_title}): {remarks}",
    },
    "CONTRACT_READY": {
        "label_ar": "جاهزية العقد للتوقيع",
        "label_en": "Contract Ready for Review/Sign",
        "title_ar": "العقد جاهز للمراجعة والتوقيع · {contract_number}",
        "title_en": "Contract Ready · {contract_number}",
        "body_ar": "تم تجهيز عقد الفعالية {event_code} ({contract_number}) للمراجعة والتوقيع الإلكتروني.",
        "body_en": "Event contract {contract_number} for {event_code} is ready for your review and e-signature.",
    },
    "CONTRACT_SIGNED": {
        "label_ar": "توقيع العميل على العقد",
        "label_en": "Contract E-Signed by Client",
        "title_ar": "تم توقيع العقد إلكترونياً · {contract_number}",
        "title_en": "Contract Signed · {contract_number}",
        "body_ar": "وقّع العميل {client_name} العقد {contract_number} للفعالية {event_code}.",
        "body_en": "Client {client_name} signed contract {contract_number} for event {event_code}.",
    },
    "CONTRACT_COUNTERSIGNED": {
        "label_ar": "اعتماد العقد من الإدارة",
        "label_en": "Contract Countersigned",
        "title_ar": "اعتماد العقد من الإدارة · {contract_number}",
        "title_en": "Contract Countersigned · {contract_number}",
        "body_ar": "تم اعتماد وتوقيع عقد الفعالية {event_code} ({contract_number}) من إدارة {venue_name}.",
        "body_en": "Management countersigned contract {contract_number} for {event_code} at {venue_name}.",
    },
    "GATE_PASS_ISSUED": {
        "label_ar": "إصدار تصريح البوابة QR",
        "label_en": "Gate Pass Issued",
        "title_ar": "تصريح دخول البوابة · {event_code}",
        "title_en": "Security Gate Pass · {event_code}",
        "body_ar": "مرحباً {holder_name}، تم إصدار تصريح الدخول ({pass_type}) للفعالية {event_code}. رمز QR: {qr_token}",
        "body_en": "Hello {holder_name}, your {pass_type} for {event_code} is ready. QR Token: {qr_token}",
    },
    "EVENT_REMINDER": {
        "label_ar": "تذكير يوم الفعالية",
        "label_en": "Event Day Reminder",
        "title_ar": "تذكير موعد الفعالية · {event_code}",
        "title_en": "Upcoming Event Reminder · {event_code}",
        "body_ar": "نذكّركم بموعد فعاليتكم {event_code} في {venue_name} بتاريخ {start_time}. نتمنى لكم مناسبة مميزة.",
        "body_en": "Reminder: Your event {event_code} at {venue_name} begins on {start_time}. Our team is ready for you.",
    },
    "INSPECTION_COMPLETED": {
        "label_ar": "اعتماد فحص ما بعد الفعالية",
        "label_en": "Post-Event Inspection Update",
        "title_ar": "فحص ما بعد الفعالية · {event_code}",
        "title_en": "Post-Event Inspection · {event_code}",
        "body_ar": "تحديث فحص ما بعد الفعالية للفعالية {event_code}: {status} (الخصم: {deduction_amount}).",
        "body_en": "Post-event inspection update for {event_code}: {status} (Deduction: {deduction_amount}).",
    },
    "DEPOSIT_REFUNDED": {
        "label_ar": "رد وتسوية مبلغ التأمين",
        "label_en": "Security Deposit Settled & Refunded",
        "title_ar": "تم رد وتسوية التأمين · {voucher_number}",
        "title_en": "Security Deposit Refunded · {voucher_number}",
        "body_ar": "تم إصدار سند تسوية ورد التأمين {voucher_number} بمبلغ {refund_amount} عبر {payment_method} للفعالية {event_code}.",
        "body_en": "Security deposit settlement {voucher_number} for {refund_amount} via {payment_method} issued for {event_code}.",
    },
    "OPERATION_CLOSED": {
        "label_ar": "إغلاق ملف التشغيل",
        "label_en": "Event Operation Closed",
        "title_ar": "إغلاق تشغيل الفعالية رسمياً · {event_code}",
        "title_en": "Event Operation Closed · {event_code}",
        "body_ar": "تم إغلاق ملف التشغيل للفعالية {event_code}: {closing_remarks}",
        "body_en": "Event operation closed for {event_code}: {closing_remarks}",
    },
}

DEFAULT_PLATFORM_TEMPLATES: dict[str, dict[str, str]] = {
    "TENANT_ONBOARDED": {
        "label_ar": "ترحيب اشتراك منشأة جديدة",
        "label_en": "New Venue Workspace Onboarded",
        "title_ar": "تم تسجيل منشأة جديدة · {venue_name}",
        "title_en": "Workspace Created · {venue_name}",
        "body_ar": "مرحباً {owner_name}، تم إنشاء مساحة عمل {venue_name} (/{slug}) وإصدار فاتورة الاشتراك {invoice_number} بمبلغ {amount} {currency}.",
        "body_en": "Welcome {owner_name}! Workspace {venue_name} (/{slug}) is created with subscription invoice {invoice_number} ({amount} {currency}).",
    },
    "SUBSCRIPTION_UPDATED": {
        "label_ar": "تحديث الاشتراك والفوترة",
        "label_en": "Subscription & Billing Update",
        "title_ar": "تحديث اشتراك المنشأة · {venue_name}",
        "title_en": "Platform Billing Update · {venue_name}",
        "body_ar": "تحديث اشتراك {venue_name} (الباقة: {tier} · الحالة: {status}): {detail}",
        "body_en": "Subscription update for {venue_name} (Tier: {tier} · Status: {status}): {detail}",
    },
    "AUTH_2FA_OTP": DEFAULT_TENANT_TEMPLATES["AUTH_2FA_OTP"],
    "AUTH_PASSWORD_RESET": DEFAULT_TENANT_TEMPLATES["AUTH_PASSWORD_RESET"],
}

DEFAULT_TENANT_TRIGGERS: dict[str, bool] = {
    "client_welcome": True,
    "booking_created_client": True,
    "booking_created_staff": True,
    "hold_48h_reminders": True,
    "payment_receipt_uploaded": True,
    "payment_verified_or_returned": True,
    "contract_lifecycle": True,
    "gate_pass_and_event_reminders": True,
    "inspection_deposit_close": True,
}


def _localized_name(raw_name: Optional[str], locale: str = "ar") -> str:
    raw = (raw_name or "").strip()
    if not raw:
        return settings.BRAND_NAME_AR if locale == "ar" else settings.BRAND_NAME_EN
    parts = [p.strip() for p in raw.split("|") if p.strip()]
    if len(parts) > 1:
        if locale == "ar":
            ar_part = next((p for p in parts if re.search(r"[\u0600-\u06FF]", p)), None)
            if ar_part:
                return ar_part
        else:
            en_part = next((p for p in parts if re.search(r"[A-Za-z]", p) and not re.search(r"[\u0600-\u06FF]", p)), None)
            if en_part:
                return en_part
    return parts[0] if parts else raw


_ARABIC_DIGITS_TRANS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")


def normalize_e164_phone(raw_phone: Optional[str], default_country_code: str = "967") -> tuple[str, str]:
    raw = (raw_phone or "").translate(_ARABIC_DIGITS_TRANS).strip()
    if not raw or re.search(r"[A-Za-z]", raw):
        return ("", "")
    cleaned = re.sub(r"[\s\-\(\)\.]", "", raw)
    if cleaned.startswith("+"):
        digits = re.sub(r"[^0-9]", "", cleaned[1:])
        if len(digits) >= 7 and not (digits.startswith("967") and len(digits) != 12):
            return (f"+{digits}", digits)
        return ("", "")
    if cleaned.startswith("00"):
        digits = re.sub(r"[^0-9]", "", cleaned[2:])
    else:
        digits = re.sub(r"[^0-9]", "", cleaned)
        if len(digits) == 9 and digits.startswith("7"):
            digits = f"{default_country_code}{digits}"
        elif len(digits) == 10 and digits.startswith("07"):
            digits = f"{default_country_code}{digits[1:]}"
        elif len(digits) == 10 and digits.startswith("05"):
            digits = f"966{digits[1:]}"
    if 7 <= len(digits) <= 15:
        return (f"+{digits}", digits)
    return ("", "")


def mask_phone_number(raw_phone: Optional[str]) -> str:
    e164, _ = normalize_e164_phone(raw_phone)
    target = e164 or (raw_phone or "").strip()
    if not target:
        return ""
    if len(target) <= 6:
        return f"{target[:2]}•••"
    return f"{target[:4]}••••••{target[-3:]}"


def mask_email_address(raw_email: Optional[str]) -> str:
    clean = (raw_email or "").strip()
    if "@" not in clean:
        return ""
    local, domain = clean.split("@", 1)
    prefix = local[:2] if len(local) >= 2 else local[:1]
    return f"{prefix}•••@{domain}"


def mask_secret(val: Optional[str]) -> str:
    clean = (val or "").strip()
    if not clean:
        return ""
    if len(clean) <= 4:
        return "••••"
    return f"••••••{clean[-4:]}"


def is_masked_secret_placeholder(val: Optional[str]) -> bool:
    return bool(val and val.strip().startswith("••••"))


def _default_platform_whatsapp_sender() -> str:
    raw = (os.getenv("PLATFORM_WHATSAPP_NUMBER") or settings.SUPER_ADMIN_PHONE or "+967735736733").strip()
    e164, _ = normalize_e164_phone(raw)
    return e164 or "+967735736733"


class CommsService:
    @staticmethod
    def extract_mentions(content: str) -> list[str]:
        return list({m.capitalize() for m in MENTION_PATTERN.findall(content or "")})

    @staticmethod
    def build_whatsapp_deep_link(phone: Optional[str], message: str) -> Optional[str]:
        if not phone:
            return None
        _, digits = normalize_e164_phone(phone)
        if not digits:
            digits = re.sub(r"[^0-9]", "", phone)
        if not digits:
            return None
        return f"https://wa.me/{digits}?text={urllib.parse.quote(message)}"

    @staticmethod
    async def ensure_platform_comm_settings(db: AsyncSession) -> PlatformCommunicationSettings:
        row = (
            await db.execute(
                select(PlatformCommunicationSettings).where(PlatformCommunicationSettings.singleton_key == "DEFAULT")
            )
        ).scalar_one_or_none()
        if row:
            return row
        env_wa_id = os.getenv("WHATSAPP_PHONE_NUMBER_ID", "").strip() or None
        env_wa_tok = os.getenv("WHATSAPP_ACCESS_TOKEN", "").strip() or None
        row = PlatformCommunicationSettings(
            singleton_key="DEFAULT",
            whatsapp_enabled=True,
            sms_enabled=False,
            email_enabled=True,
            in_app_enabled=True,
            whatsapp_provider="META_CLOUD_API",
            whatsapp_sender_number=_default_platform_whatsapp_sender(),
            whatsapp_phone_number_id=env_wa_id,
            whatsapp_api_url=settings.WHATSAPP_API_URL,
            whatsapp_access_token=env_wa_tok,
            sms_provider="GENERIC_HTTP",
            sms_sender_id="EventLedger",
            email_provider="SMTP",
            email_from_address=f"noreply@{settings.ROOT_DOMAIN.split(':')[0]}",
            email_from_name_ar=settings.BRAND_NAME_AR,
            email_from_name_en=settings.BRAND_NAME_EN,
            alert_whatsapp_numbers=[],
            alert_emails=[],
            signature_ar=f"— فريق منصة {settings.BRAND_NAME_AR}",
            signature_en=f"— {settings.BRAND_NAME_EN} Platform Team",
            templates_json=dict(DEFAULT_PLATFORM_TEMPLATES),
        )
        db.add(row)
        await db.flush()
        return row

    @staticmethod
    async def ensure_tenant_comm_settings(db: AsyncSession, tenant: Tenant) -> TenantCommunicationSettings:
        row = (
            await db.execute(
                select(TenantCommunicationSettings).where(TenantCommunicationSettings.tenant_id == tenant.id)
            )
        ).scalar_one_or_none()
        if row:
            return row

        t_meta = ((tenant.settings or {}).get("storefront_meta") or {}) if isinstance(tenant.settings, dict) else {}
        wa_cfg = tenant.whatsapp_config or {}
        seed_wa = ""
        for raw_cand in (
            (wa_cfg.get("sender_number") if isinstance(wa_cfg, dict) else None),
            (t_meta.get("whatsappNumber") if isinstance(t_meta, dict) else None),
        ):
            cand = (raw_cand or "").strip()
            if cand and not re.search(r"[A-Za-z]", cand):
                e164, _ = normalize_e164_phone(cand)
                if e164:
                    seed_wa = e164
                    break
        if not seed_wa:
            owner_phone = (
                await db.execute(
                    select(User.phone)
                    .join(StaffProfile, StaffProfile.user_id == User.id)
                    .where(
                        User.tenant_id == tenant.id,
                        StaffProfile.role.in_([StaffRole.OWNER, StaffRole.ADMIN]),
                        User.is_active == True,  # noqa: E712
                    )
                    .limit(1)
                )
            ).scalar_one_or_none()
            cand = (owner_phone or "").strip()
            if cand and not re.search(r"[A-Za-z]", cand):
                e164, _ = normalize_e164_phone(cand)
                if e164:
                    seed_wa = e164
        if not seed_wa:
            p_cfg = await CommsService.ensure_platform_comm_settings(db)
            p_e164, _ = normalize_e164_phone(p_cfg.whatsapp_sender_number)
            seed_wa = p_e164 or _default_platform_whatsapp_sender()

        ar_name = _localized_name(tenant.name, "ar")
        en_name = _localized_name(tenant.name, "en")
        row = TenantCommunicationSettings(
            tenant_id=tenant.id,
            whatsapp_enabled=True,
            sms_enabled=False,
            email_enabled=True,
            in_app_enabled=True,
            use_platform_fallback=True,
            whatsapp_provider="META_CLOUD_API",
            whatsapp_sender_number=seed_wa,
            whatsapp_api_url=settings.WHATSAPP_API_URL,
            sms_provider="GENERIC_HTTP",
            sms_sender_id=(en_name[:11] or "EventLedger"),
            email_provider="SMTP",
            email_from_address=f"{tenant.slug}@{settings.ROOT_DOMAIN.split(':')[0]}",
            email_from_name_ar=ar_name,
            email_from_name_en=en_name,
            alert_whatsapp_numbers=[],
            alert_emails=[],
            signature_ar=f"— فريق {ar_name}",
            signature_en=f"— {en_name} Team",
            templates_json=dict(DEFAULT_TENANT_TEMPLATES),
            triggers_json=dict(DEFAULT_TENANT_TRIGGERS),
        )
        db.add(row)
        await db.flush()
        return row

    @staticmethod
    def serialize_comm_settings(row: TenantCommunicationSettings | PlatformCommunicationSettings, tenant: Optional[Tenant] = None) -> dict:
        is_platform = isinstance(row, PlatformCommunicationSettings)
        base_templates = DEFAULT_PLATFORM_TEMPLATES if is_platform else DEFAULT_TENANT_TEMPLATES
        merged_templates: dict[str, dict[str, str]] = {}
        saved_tpls = row.templates_json if isinstance(row.templates_json, dict) else {}
        for key, defaults in base_templates.items():
            custom = saved_tpls.get(key) if isinstance(saved_tpls.get(key), dict) else {}
            merged_templates[key] = {**defaults, **custom}
        for key, val in saved_tpls.items():
            if key not in merged_templates and isinstance(val, dict):
                merged_templates[key] = val

        out = {
            "id": str(row.id),
            "scope": "PLATFORM" if is_platform else "TENANT",
            "tenant_id": None if is_platform else str(row.tenant_id),
            "tenant_slug": None if not tenant else tenant.slug,
            "tenant_name": None if not tenant else tenant.name,
            "whatsapp_enabled": bool(row.whatsapp_enabled),
            "sms_enabled": bool(row.sms_enabled),
            "email_enabled": bool(row.email_enabled),
            "in_app_enabled": bool(row.in_app_enabled),
            "use_platform_fallback": True if is_platform else bool(row.use_platform_fallback),
            "whatsapp_provider": row.whatsapp_provider or "META_CLOUD_API",
            "whatsapp_sender_number": row.whatsapp_sender_number or "",
            "whatsapp_phone_number_id": row.whatsapp_phone_number_id or "",
            "whatsapp_business_account_id": row.whatsapp_business_account_id or "",
            "whatsapp_api_url": row.whatsapp_api_url or settings.WHATSAPP_API_URL,
            "whatsapp_access_token_masked": mask_secret(row.whatsapp_access_token),
            "has_whatsapp_token": bool((row.whatsapp_access_token or "").strip()),
            "sms_provider": row.sms_provider or "GENERIC_HTTP",
            "sms_sender_id": row.sms_sender_id or "",
            "sms_api_url": row.sms_api_url or "",
            "sms_api_key_masked": mask_secret(row.sms_api_key),
            "has_sms_api_key": bool((row.sms_api_key or "").strip()),
            "email_provider": row.email_provider or "SMTP",
            "email_from_address": row.email_from_address or "",
            "email_from_name_ar": row.email_from_name_ar or "",
            "email_from_name_en": row.email_from_name_en or "",
            "email_reply_to": row.email_reply_to or "",
            "smtp_host": row.smtp_host or "",
            "smtp_port": int(row.smtp_port or 587),
            "smtp_username": row.smtp_username or "",
            "smtp_password_masked": mask_secret(row.smtp_password),
            "has_smtp_password": bool((row.smtp_password or "").strip()),
            "smtp_use_tls": bool(row.smtp_use_tls),
            "email_api_url": row.email_api_url or "",
            "email_api_key_masked": mask_secret(row.email_api_key),
            "has_email_api_key": bool((row.email_api_key or "").strip()),
            "alert_whatsapp_numbers": [str(x) for x in (row.alert_whatsapp_numbers or []) if x],
            "alert_emails": [str(x) for x in (row.alert_emails or []) if x],
            "signature_ar": row.signature_ar or "",
            "signature_en": row.signature_en or "",
            "templates_json": merged_templates,
            "triggers_json": (
                {}
                if is_platform
                else {**DEFAULT_TENANT_TRIGGERS, **(row.triggers_json if isinstance(row.triggers_json, dict) else {})}
            ),
            "updated_at": row.updated_at.isoformat() if row.updated_at else None,
        }
        if tenant is not None:
            out["monthly_whatsapp_quota"] = int(
                (tenant.settings or {}).get("whatsapp_monthly_quota", tenant.monthly_whatsapp_quota or 2000)
            )
            out["whatsapp_used_this_month"] = int(tenant.whatsapp_used_this_month or 0)
        return out

    @staticmethod
    def serialize_log(r: NotificationLog, tenant_slug: Optional[str] = None) -> dict:
        cat = getattr(r, "category", None)
        tpl = getattr(r, "template_key", None)
        is_auth = (str(cat or "").upper() == "AUTH_SECURITY") or str(tpl or "").upper().startswith("AUTH_")
        safe_content = redact_sensitive_log_content(r.content or "", template_key=tpl, category=cat)
        return {
            "id": str(r.id),
            "tenant_id": str(r.tenant_id) if r.tenant_id else None,
            "tenant_slug": tenant_slug,
            "scope": getattr(r, "scope", "TENANT") or ("PLATFORM" if r.tenant_id is None else "TENANT"),
            "event_id": str(r.event_id) if r.event_id else None,
            "recipient_user_id": str(r.recipient_user_id) if r.recipient_user_id else None,
            "recipient_address": r.recipient_address,
            "sender_address": getattr(r, "sender_address", None),
            "channel": r.channel,
            "category": r.category,
            "template_key": tpl,
            "subject": getattr(r, "subject", None),
            "title": r.title,
            "content": safe_content,
            "delivery_status": r.delivery_status,
            "provider_message_id": r.provider_message_id,
            "error_detail": getattr(r, "error_detail", None),
            "retry_count": int(getattr(r, "retry_count", 0) or 0),
            "last_attempt_at": r.last_attempt_at.isoformat() if getattr(r, "last_attempt_at", None) else None,
            "whatsapp_url": (
                None
                if is_auth
                else (
                    CommsService.build_whatsapp_deep_link(r.recipient_address, safe_content)
                    if r.channel == "WHATSAPP" and r.recipient_address
                    else None
                )
            ),
            "is_read": bool(r.is_read),
            "created_at": r.created_at.isoformat(),
        }

    @staticmethod
    def _render_template(
        tpl_map: dict,
        template_key: str,
        locale: str,
        fallback_title: str,
        fallback_body: str,
        signature: Optional[str],
        variables: dict,
    ) -> tuple[str, str]:
        lang = "en" if str(locale).lower().startswith("en") else "ar"
        tpl = tpl_map.get(template_key) if isinstance(tpl_map, dict) else None
        raw_title = (tpl.get(f"title_{lang}") if isinstance(tpl, dict) else None) or fallback_title
        raw_body = (tpl.get(f"body_{lang}") if isinstance(tpl, dict) else None) or fallback_body
        fmt_vars = _SafeFormatDict({k: "" if v is None else str(v) for k, v in variables.items()})
        title = raw_title.format_map(fmt_vars)[:250]
        body = raw_body.format_map(fmt_vars).strip()
        if signature and signature.strip() and signature.strip() not in body:
            body = f"{body}\n{signature.strip()}"
        return title, body

    @staticmethod
    async def _dispatch_whatsapp(
        db: AsyncSession,
        recipient_phone: Optional[str],
        message: str,
        *,
        tenant: Optional[Tenant] = None,
        t_cfg: Optional[TenantCommunicationSettings] = None,
        p_cfg: Optional[PlatformCommunicationSettings] = None,
        scope: str = "TENANT",
    ) -> tuple[str, Optional[str], Optional[str], Optional[str]]:
        if p_cfg is None:
            p_cfg = await CommsService.ensure_platform_comm_settings(db)

        sender_number: Optional[str] = None
        provider = "META_CLOUD_API"
        token = ""
        phone_number_id = ""
        api_url = settings.WHATSAPP_API_URL

        if scope == "TENANT" and t_cfg is not None:
            sender_number = (t_cfg.whatsapp_sender_number or "").strip() or None
            if not sender_number and tenant:
                wa_cfg = tenant.whatsapp_config or {}
                meta = (tenant.settings or {}).get("storefront_meta") or {}
                sender_number = (
                    (wa_cfg.get("sender_number") if isinstance(wa_cfg, dict) else None)
                    or (meta.get("whatsappNumber") if isinstance(meta, dict) else None)
                )
            if (t_cfg.whatsapp_access_token or "").strip() and (
                (t_cfg.whatsapp_phone_number_id or "").strip() or (t_cfg.whatsapp_api_url or "").strip()
            ):
                provider = (t_cfg.whatsapp_provider or "META_CLOUD_API").strip().upper()
                token = (t_cfg.whatsapp_access_token or "").strip()
                phone_number_id = (t_cfg.whatsapp_phone_number_id or "").strip()
                api_url = (t_cfg.whatsapp_api_url or settings.WHATSAPP_API_URL).strip()
            elif t_cfg.use_platform_fallback:
                provider = (p_cfg.whatsapp_provider or "META_CLOUD_API").strip().upper()
                token = (p_cfg.whatsapp_access_token or os.getenv("WHATSAPP_ACCESS_TOKEN", "")).strip()
                phone_number_id = (p_cfg.whatsapp_phone_number_id or os.getenv("WHATSAPP_PHONE_NUMBER_ID", "")).strip()
                api_url = (p_cfg.whatsapp_api_url or settings.WHATSAPP_API_URL).strip()
                if not sender_number:
                    sender_number = (p_cfg.whatsapp_sender_number or "").strip() or _default_platform_whatsapp_sender()
        else:
            sender_number = (p_cfg.whatsapp_sender_number or "").strip() or _default_platform_whatsapp_sender()
            provider = (p_cfg.whatsapp_provider or "META_CLOUD_API").strip().upper()
            token = (p_cfg.whatsapp_access_token or os.getenv("WHATSAPP_ACCESS_TOKEN", "")).strip()
            phone_number_id = (p_cfg.whatsapp_phone_number_id or os.getenv("WHATSAPP_PHONE_NUMBER_ID", "")).strip()
            api_url = (p_cfg.whatsapp_api_url or settings.WHATSAPP_API_URL).strip()

        if not sender_number:
            sender_number = (p_cfg.whatsapp_sender_number or "").strip() or _default_platform_whatsapp_sender()

        _, digits = normalize_e164_phone(recipient_phone)
        if not digits:
            digits = re.sub(r"[^0-9]", "", recipient_phone or "")
        if not digits:
            return ("FAILED", None, sender_number, "Recipient WhatsApp phone number is missing or invalid")

        if scope == "TENANT" and tenant is not None:
            allowed, used, limit = check_and_consume_whatsapp_quota(tenant, increment=True)
            if not allowed:
                return (
                    "QUOTA_EXCEEDED",
                    None,
                    sender_number,
                    f"Monthly WhatsApp quota reached ({used}/{limit})",
                )

        has_live_creds = bool(token and (phone_number_id if provider == "META_CLOUD_API" else api_url))
        if not has_live_creds:
            return ("SIMULATED_FALLBACK", f"sim-wa-{uuid.uuid4().hex[:12]}", sender_number, None)

        try:
            from app.core.validators import validate_outbound_http_url

            validate_outbound_http_url(api_url, require_https=True, allow_empty=False, max_len=255)
            async with httpx.AsyncClient(timeout=6.0, follow_redirects=False) as client:
                if provider == "META_CLOUD_API":
                    url = f"{api_url.rstrip('/')}/{phone_number_id}/messages"
                    resp = await client.post(
                        url,
                        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
                        json={
                            "messaging_product": "whatsapp",
                            "to": digits,
                            "type": "text",
                            "text": {"body": message},
                        },
                    )
                else:
                    resp = await client.post(
                        api_url,
                        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
                        json={"sender": sender_number, "to": recipient_phone, "message": message, "provider": provider},
                    )
            if 200 <= resp.status_code < 300:
                msg_id = None
                try:
                    data = resp.json()
                    msg_id = ((data.get("messages") or [{}])[0]).get("id") or data.get("id") or data.get("sid")
                except Exception:
                    msg_id = None
                return ("SENT", str(msg_id or f"wa-{uuid.uuid4().hex[:10]}"), sender_number, None)
            return ("FAILED", None, sender_number, f"Provider HTTP {resp.status_code}")
        except ValueError as exc:
            return ("FAILED", None, sender_number, str(exc)[:160])
        except Exception:
            return ("FAILED", None, sender_number, "WhatsApp transport error")

    @staticmethod
    async def _dispatch_sms(
        db: AsyncSession,
        recipient_phone: Optional[str],
        message: str,
        *,
        t_cfg: Optional[TenantCommunicationSettings] = None,
        p_cfg: Optional[PlatformCommunicationSettings] = None,
        scope: str = "TENANT",
    ) -> tuple[str, Optional[str], Optional[str], Optional[str]]:
        if p_cfg is None:
            p_cfg = await CommsService.ensure_platform_comm_settings(db)

        sender_id = "EventLedger"
        api_url = ""
        api_key = ""
        if scope == "TENANT" and t_cfg is not None:
            sender_id = (t_cfg.sms_sender_id or "").strip() or (p_cfg.sms_sender_id or "EventLedger")
            if (t_cfg.sms_api_url or "").strip() and (t_cfg.sms_api_key or "").strip():
                api_url = t_cfg.sms_api_url.strip()
                api_key = t_cfg.sms_api_key.strip()
            elif t_cfg.use_platform_fallback and (p_cfg.sms_api_url or "").strip() and (p_cfg.sms_api_key or "").strip():
                api_url = p_cfg.sms_api_url.strip()
                api_key = p_cfg.sms_api_key.strip()
        else:
            sender_id = (p_cfg.sms_sender_id or "EventLedger").strip()
            api_url = (p_cfg.sms_api_url or "").strip()
            api_key = (p_cfg.sms_api_key or "").strip()

        clean_phone = (recipient_phone or "").strip()
        if not clean_phone:
            return ("FAILED", None, sender_id, "Recipient SMS phone number missing")
        if not api_url or not api_key:
            return ("SIMULATED_FALLBACK", f"sim-sms-{uuid.uuid4().hex[:12]}", sender_id, None)

        try:
            from app.core.validators import validate_outbound_http_url

            validate_outbound_http_url(api_url, require_https=True, allow_empty=False, max_len=255)
            async with httpx.AsyncClient(timeout=6.0, follow_redirects=False) as client:
                resp = await client.post(
                    api_url,
                    headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                    json={"sender_id": sender_id, "to": clean_phone, "message": message},
                )
            if 200 <= resp.status_code < 300:
                return ("SENT", f"sms-{uuid.uuid4().hex[:10]}", sender_id, None)
            return ("FAILED", None, sender_id, f"SMS HTTP {resp.status_code}")
        except ValueError as exc:
            return ("FAILED", None, sender_id, str(exc)[:160])
        except Exception:
            return ("FAILED", None, sender_id, "SMS transport error")

    @staticmethod
    def _smtp_send_sync(
        host: str,
        port: int,
        username: str,
        password: str,
        use_tls: bool,
        from_header: str,
        to_email: str,
        subject: str,
        body: str,
        reply_to: Optional[str] = None,
    ) -> None:
        from app.core.validators import validate_smtp_target

        validate_smtp_target(host, port)
        msg = EmailMessage()
        msg["Subject"] = subject
        msg["From"] = from_header
        msg["To"] = to_email
        if reply_to:
            msg["Reply-To"] = reply_to
        msg.set_content(body)
        with smtplib.SMTP(host, port, timeout=6) as server:
            if use_tls:
                server.starttls()
            if username and password:
                server.login(username, password)
            server.send_message(msg)

    @staticmethod
    async def _dispatch_email(
        db: AsyncSession,
        recipient_email: Optional[str],
        subject: str,
        body: str,
        *,
        t_cfg: Optional[TenantCommunicationSettings] = None,
        p_cfg: Optional[PlatformCommunicationSettings] = None,
        scope: str = "TENANT",
        locale: str = "ar",
    ) -> tuple[str, Optional[str], Optional[str], Optional[str]]:
        if p_cfg is None:
            p_cfg = await CommsService.ensure_platform_comm_settings(db)

        clean_to = (recipient_email or "").strip()
        cfg = t_cfg if (scope == "TENANT" and t_cfg is not None) else p_cfg
        use_fallback = bool(t_cfg and t_cfg.use_platform_fallback and scope == "TENANT")

        from_addr = (
            (cfg.email_from_address or "").strip()
            or ((p_cfg.email_from_address or "").strip() if use_fallback else "")
            or f"noreply@{settings.ROOT_DOMAIN.split(':')[0]}"
        )
        from_name = (
            (cfg.email_from_name_ar if locale == "ar" else cfg.email_from_name_en)
            or cfg.email_from_name_en
            or cfg.email_from_name_ar
            or settings.BRAND_NAME_EN
        )
        reply_to = (cfg.email_reply_to or "").strip() or None
        from_header = f"{from_name} <{from_addr}>" if from_name else from_addr

        if not clean_to:
            return ("FAILED", None, from_addr, "Recipient email address missing")

        api_url = (cfg.email_api_url or "").strip()
        api_key = (cfg.email_api_key or "").strip()
        smtp_host = (cfg.smtp_host or "").strip()
        smtp_port = int(cfg.smtp_port or 587)
        smtp_user = (cfg.smtp_username or "").strip()
        smtp_pw = (cfg.smtp_password or "").strip()
        smtp_tls = bool(cfg.smtp_use_tls)

        if not (api_url and api_key) and not (smtp_host and smtp_pw) and use_fallback:
            api_url = (p_cfg.email_api_url or "").strip()
            api_key = (p_cfg.email_api_key or "").strip()
            smtp_host = (p_cfg.smtp_host or "").strip()
            smtp_port = int(p_cfg.smtp_port or 587)
            smtp_user = (p_cfg.smtp_username or "").strip()
            smtp_pw = (p_cfg.smtp_password or "").strip()
            smtp_tls = bool(p_cfg.smtp_use_tls)

        if api_url and api_key:
            try:
                from app.core.validators import validate_outbound_http_url

                validate_outbound_http_url(api_url, require_https=True, allow_empty=False, max_len=255)
                async with httpx.AsyncClient(timeout=6.0, follow_redirects=False) as client:
                    resp = await client.post(
                        api_url,
                        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                        json={"from": from_header, "to": clean_to, "subject": subject, "text": body, "reply_to": reply_to},
                    )
                if 200 <= resp.status_code < 300:
                    return ("SENT", f"mail-{uuid.uuid4().hex[:10]}", from_addr, None)
                return ("FAILED", None, from_addr, f"Email HTTP {resp.status_code}")
            except ValueError as exc:
                return ("FAILED", None, from_addr, str(exc)[:160])
            except Exception:
                return ("FAILED", None, from_addr, "Email transport error")

        if smtp_host and smtp_pw:
            try:
                from app.core.validators import validate_smtp_target

                validate_smtp_target(smtp_host, smtp_port)
                await asyncio.to_thread(
                    CommsService._smtp_send_sync,
                    smtp_host,
                    smtp_port,
                    smtp_user,
                    smtp_pw,
                    smtp_tls,
                    from_header,
                    clean_to,
                    subject,
                    body,
                    reply_to,
                )
                return ("SENT", f"smtp-{uuid.uuid4().hex[:10]}", from_addr, None)
            except ValueError as exc:
                return ("FAILED", None, from_addr, str(exc)[:160])
            except Exception:
                return ("FAILED", None, from_addr, "SMTP delivery error")

        return ("SIMULATED_FALLBACK", f"sim-mail-{uuid.uuid4().hex[:12]}", from_addr, None)

    @staticmethod
    async def send_whatsapp_with_fallback(
        phone: str,
        message: str,
        *,
        access_token: Optional[str] = None,
        phone_number_id: Optional[str] = None,
    ) -> tuple[str, str]:
        """Legacy helper preserved for backward compatibility."""
        token = (access_token or os.getenv("WHATSAPP_ACCESS_TOKEN", "")).strip()
        pn_id = (phone_number_id or os.getenv("WHATSAPP_PHONE_NUMBER_ID", "")).strip()
        digits = re.sub(r"[^0-9]", "", phone or "")
        if not token or not pn_id or not digits:
            return ("SIMULATED_FALLBACK", f"sim-wa-{uuid.uuid4().hex[:12]}")

        url = f"{settings.WHATSAPP_API_URL.rstrip('/')}/{pn_id}/messages"
        payload = {"messaging_product": "whatsapp", "to": digits, "type": "text", "text": {"body": message}}
        try:
            async with httpx.AsyncClient(timeout=8.0) as client:
                resp = await client.post(
                    url,
                    headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
                    json=payload,
                )
            if 200 <= resp.status_code < 300:
                data = resp.json()
                msg_id = ((data.get("messages") or [{}])[0]).get("id") or f"wa-{uuid.uuid4().hex[:10]}"
                return ("SENT_PROVIDER", str(msg_id))
            return ("SIMULATED_FALLBACK", f"fallback-http-{resp.status_code}")
        except Exception:
            return ("SIMULATED_FALLBACK", f"fallback-err-{uuid.uuid4().hex[:8]}")

    @staticmethod
    async def dispatch_and_log(
        db: AsyncSession,
        *,
        channel: str,
        title: str,
        content: str,
        category: str = "STATUS_UPDATE",
        template_key: Optional[str] = None,
        subject: Optional[str] = None,
        tenant: Optional[Tenant] = None,
        tenant_id: Optional[uuid.UUID] = None,
        scope: str = "TENANT",
        event_id: Optional[uuid.UUID] = None,
        recipient_user_id: Optional[uuid.UUID] = None,
        recipient_address: Optional[str] = None,
        t_cfg: Optional[TenantCommunicationSettings] = None,
        p_cfg: Optional[PlatformCommunicationSettings] = None,
        locale: str = "ar",
        metadata_json: Optional[dict] = None,
        existing_log: Optional[NotificationLog] = None,
    ) -> NotificationLog:
        ch = (channel or "IN_APP").strip().upper()
        eff_tid = tenant.id if tenant else tenant_id
        if scope == "TENANT" and eff_tid and t_cfg is None:
            if tenant is None:
                tenant = (await db.execute(select(Tenant).where(Tenant.id == eff_tid))).scalar_one_or_none()
            if tenant is not None:
                t_cfg = await CommsService.ensure_tenant_comm_settings(db, tenant)
        if p_cfg is None:
            p_cfg = await CommsService.ensure_platform_comm_settings(db)

        sender_address: Optional[str] = None
        delivery_status = "DELIVERED"
        provider_id: Optional[str] = None
        error_detail: Optional[str] = None

        if ch == "WHATSAPP":
            delivery_status, provider_id, sender_address, error_detail = await CommsService._dispatch_whatsapp(
                db, recipient_address, content, tenant=tenant, t_cfg=t_cfg, p_cfg=p_cfg, scope=scope
            )
        elif ch == "SMS":
            delivery_status, provider_id, sender_address, error_detail = await CommsService._dispatch_sms(
                db, recipient_address, content, t_cfg=t_cfg, p_cfg=p_cfg, scope=scope
            )
        elif ch == "EMAIL":
            delivery_status, provider_id, sender_address, error_detail = await CommsService._dispatch_email(
                db, recipient_address, subject or title, content, t_cfg=t_cfg, p_cfg=p_cfg, scope=scope, locale=locale
            )
        else:
            ch = "IN_APP"
            sender_address = _localized_name(tenant.name if tenant else None, locale)

        stored_content = redact_sensitive_log_content(content, template_key=template_key, category=category)

        if existing_log is not None:
            existing_log.content = stored_content
            existing_log.sender_address = sender_address
            existing_log.delivery_status = delivery_status
            existing_log.provider_message_id = provider_id
            existing_log.error_detail = error_detail
            existing_log.retry_count = int(existing_log.retry_count or 0) + 1
            existing_log.last_attempt_at = utcnow()
            await db.flush()
            return existing_log

        row = NotificationLog(
            tenant_id=eff_tid,
            scope=scope,
            event_id=event_id,
            recipient_user_id=recipient_user_id,
            recipient_address=recipient_address,
            sender_address=sender_address,
            channel=ch,
            category=category,
            template_key=template_key,
            subject=subject[:250] if subject else None,
            title=title[:250],
            content=stored_content,
            delivery_status=delivery_status,
            provider_message_id=provider_id,
            error_detail=error_detail,
            retry_count=0,
            last_attempt_at=utcnow(),
            metadata_json=metadata_json,
            is_read=(ch != "IN_APP"),
        )
        db.add(row)
        await db.flush()
        return row

    @staticmethod
    async def notify_and_whatsapp(
        db: AsyncSession,
        tenant_id: Optional[uuid.UUID],
        *,
        title: str,
        content: str,
        category: str = "STATUS_UPDATE",
        template_key: Optional[str] = None,
        subject: Optional[str] = None,
        event_id: Optional[uuid.UUID] = None,
        recipient_user_id: Optional[uuid.UUID] = None,
        recipient_phone: Optional[str] = None,
        recipient_email: Optional[str] = None,
        send_whatsapp: bool = False,
        send_sms: bool = False,
        send_email: bool = False,
        create_in_app: bool = True,
        channel: str = "IN_APP",
        scope: str = "TENANT",
        locale: str = "ar",
        metadata_json: Optional[dict] = None,
    ) -> dict:
        """Create in-app notification + dispatch configured omnichannel alerts safely."""
        tenant = (
            (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
            if tenant_id
            else None
        )
        t_cfg = (
            await CommsService.ensure_tenant_comm_settings(db, tenant)
            if (tenant and scope == "TENANT")
            else None
        )
        p_cfg = await CommsService.ensure_platform_comm_settings(db)
        cfg = t_cfg if (t_cfg and scope == "TENANT") else p_cfg

        sig = ((cfg.signature_ar if locale == "ar" else cfg.signature_en) or "").strip() if cfg else ""
        full_content = content.strip()
        if sig and sig not in full_content:
            full_content = f"{full_content}\n{sig}"

        in_app_log: Optional[NotificationLog] = None
        if create_in_app and (not cfg or cfg.in_app_enabled):
            in_app_log = await CommsService.dispatch_and_log(
                db,
                channel="IN_APP" if channel in ("IN_APP", "WHATSAPP", "SMS", "EMAIL") else channel,
                title=title,
                content=full_content,
                category=category,
                template_key=template_key,
                tenant=tenant,
                tenant_id=tenant_id,
                scope=scope,
                event_id=event_id,
                recipient_user_id=recipient_user_id,
                recipient_address=recipient_phone or recipient_email,
                t_cfg=t_cfg,
                p_cfg=p_cfg,
                locale=locale,
                metadata_json=metadata_json,
            )

        wa_log: Optional[NotificationLog] = None
        if send_whatsapp and recipient_phone and (not cfg or cfg.whatsapp_enabled):
            wa_log = await CommsService.dispatch_and_log(
                db,
                channel="WHATSAPP",
                title=title,
                content=full_content,
                category=category,
                template_key=template_key,
                tenant=tenant,
                tenant_id=tenant_id,
                scope=scope,
                event_id=event_id,
                recipient_user_id=recipient_user_id,
                recipient_address=recipient_phone,
                t_cfg=t_cfg,
                p_cfg=p_cfg,
                locale=locale,
                metadata_json=metadata_json,
            )

        sms_log: Optional[NotificationLog] = None
        if send_sms and recipient_phone and cfg and cfg.sms_enabled:
            sms_log = await CommsService.dispatch_and_log(
                db,
                channel="SMS",
                title=title,
                content=full_content,
                category=category,
                template_key=template_key,
                tenant=tenant,
                tenant_id=tenant_id,
                scope=scope,
                event_id=event_id,
                recipient_user_id=recipient_user_id,
                recipient_address=recipient_phone,
                t_cfg=t_cfg,
                p_cfg=p_cfg,
                locale=locale,
                metadata_json=metadata_json,
            )

        email_log: Optional[NotificationLog] = None
        if send_email and recipient_email and cfg and cfg.email_enabled:
            email_log = await CommsService.dispatch_and_log(
                db,
                channel="EMAIL",
                title=title,
                content=full_content,
                subject=subject or title,
                category=category,
                template_key=template_key,
                tenant=tenant,
                tenant_id=tenant_id,
                scope=scope,
                event_id=event_id,
                recipient_user_id=recipient_user_id,
                recipient_address=recipient_email,
                t_cfg=t_cfg,
                p_cfg=p_cfg,
                locale=locale,
                metadata_json=metadata_json,
            )

        primary_ext = wa_log or email_log or sms_log or in_app_log
        return {
            "notification_id": str(in_app_log.id) if in_app_log else (str(primary_ext.id) if primary_ext else None),
            "delivery_status": (wa_log.delivery_status if wa_log else (primary_ext.delivery_status if primary_ext else "DELIVERED")),
            "provider_message_id": wa_log.provider_message_id if wa_log else (primary_ext.provider_message_id if primary_ext else None),
            "sender_address": primary_ext.sender_address if primary_ext else None,
            "whatsapp_url": CommsService.build_whatsapp_deep_link(recipient_phone, full_content),
        }

    @staticmethod
    async def notify_tenant_staff(
        db: AsyncSession,
        tenant: Tenant,
        *,
        title: str,
        content: str,
        category: str = "NEW_BOOKING",
        template_key: Optional[str] = None,
        event_id: Optional[uuid.UUID] = None,
        roles: Optional[Iterable[StaffRole]] = None,
        send_whatsapp_alert: bool = True,
        send_email_alert: bool = True,
        locale: str = "ar",
    ) -> dict:
        t_cfg = await CommsService.ensure_tenant_comm_settings(db, tenant)
        p_cfg = await CommsService.ensure_platform_comm_settings(db)
        target_roles = set(
            roles or {StaffRole.OWNER, StaffRole.ADMIN, StaffRole.SALES_MANAGER, StaffRole.SALES_REP, StaffRole.SALES, StaffRole.OPS_MANAGER}
        ) | {StaffRole.OWNER, StaffRole.ADMIN}

        staff_rows = (
            await db.execute(
                select(User, StaffProfile)
                .join(StaffProfile, StaffProfile.user_id == User.id)
                .where(
                    User.tenant_id == tenant.id,
                    User.user_type == UserType.INTERNAL_STAFF,
                    User.is_active == True,  # noqa: E712
                    StaffProfile.role.in_(list(target_roles)),
                )
            )
        ).all()

        sig = ((t_cfg.signature_ar if locale == "ar" else t_cfg.signature_en) or "").strip()
        full_content = f"{content.strip()}\n{sig}" if sig and sig not in content else content.strip()

        in_app_ids: list[str] = []
        if t_cfg.in_app_enabled:
            if staff_rows:
                seen_uid: set[uuid.UUID] = set()
                for u, _ in staff_rows:
                    if u.id in seen_uid:
                        continue
                    seen_uid.add(u.id)
                    lg = await CommsService.dispatch_and_log(
                        db,
                        channel="IN_APP",
                        title=title,
                        content=full_content,
                        category=category,
                        template_key=template_key,
                        tenant=tenant,
                        scope="TENANT",
                        event_id=event_id,
                        recipient_user_id=u.id,
                        recipient_address=u.phone,
                        t_cfg=t_cfg,
                        p_cfg=p_cfg,
                        locale=locale,
                    )
                    in_app_ids.append(str(lg.id))
            else:
                lg = await CommsService.dispatch_and_log(
                    db,
                    channel="IN_APP",
                    title=title,
                    content=full_content,
                    category=category,
                    template_key=template_key,
                    tenant=tenant,
                    scope="TENANT",
                    event_id=event_id,
                    recipient_user_id=None,
                    t_cfg=t_cfg,
                    p_cfg=p_cfg,
                    locale=locale,
                )
                in_app_ids.append(str(lg.id))

        wa_logs: list[dict] = []
        if send_whatsapp_alert and t_cfg.whatsapp_enabled:
            raw_phones = [str(p).strip() for p in (t_cfg.alert_whatsapp_numbers or []) if str(p).strip()]
            if not raw_phones:
                owner_admin_phones = [
                    u.phone
                    for u, sp in staff_rows
                    if sp.role in (StaffRole.OWNER, StaffRole.ADMIN) and u.phone
                ]
                raw_phones = owner_admin_phones or ([u.phone for u, _ in staff_rows if u.phone][:2])
            if not raw_phones and (t_cfg.whatsapp_sender_number or "").strip():
                raw_phones = [t_cfg.whatsapp_sender_number.strip()]

            seen_phones: set[str] = set()
            for ph in raw_phones:
                norm = re.sub(r"\s+", "", ph)
                if not norm or norm in seen_phones:
                    continue
                seen_phones.add(norm)
                wl = await CommsService.dispatch_and_log(
                    db,
                    channel="WHATSAPP",
                    title=title,
                    content=full_content,
                    category=category,
                    template_key=template_key,
                    tenant=tenant,
                    scope="TENANT",
                    event_id=event_id,
                    recipient_address=norm,
                    t_cfg=t_cfg,
                    p_cfg=p_cfg,
                    locale=locale,
                )
                wa_logs.append({"id": str(wl.id), "to": norm, "status": wl.delivery_status})
                if t_cfg.sms_enabled:
                    await CommsService.dispatch_and_log(
                        db,
                        channel="SMS",
                        title=title,
                        content=full_content,
                        category=category,
                        template_key=template_key,
                        tenant=tenant,
                        scope="TENANT",
                        event_id=event_id,
                        recipient_address=norm,
                        t_cfg=t_cfg,
                        p_cfg=p_cfg,
                        locale=locale,
                    )

        if send_email_alert and t_cfg.email_enabled:
            raw_emails = [str(em).strip() for em in (t_cfg.alert_emails or []) if str(em).strip()]
            if not raw_emails:
                raw_emails = [u.email for u, sp in staff_rows if sp.role in (StaffRole.OWNER, StaffRole.ADMIN) and u.email]
            for em in dict.fromkeys(raw_emails):
                await CommsService.dispatch_and_log(
                    db,
                    channel="EMAIL",
                    title=title,
                    content=full_content,
                    subject=title,
                    category=category,
                    template_key=template_key,
                    tenant=tenant,
                    scope="TENANT",
                    event_id=event_id,
                    recipient_address=em,
                    t_cfg=t_cfg,
                    p_cfg=p_cfg,
                    locale=locale,
                )

        return {"in_app_count": len(in_app_ids), "whatsapp_alerts": wa_logs}

    @staticmethod
    async def send_client_welcome(
        db: AsyncSession,
        tenant: Tenant,
        client_user: User,
        locale: Optional[str] = None,
    ) -> dict:
        lang = (locale or client_user.preferred_lang or "ar")[:2].lower()
        lang = "en" if lang == "en" else "ar"
        t_cfg = await CommsService.ensure_tenant_comm_settings(db, tenant)
        triggers = t_cfg.triggers_json if isinstance(t_cfg.triggers_json, dict) else {}
        if triggers.get("client_welcome") is False:
            return {"status": "TRIGGER_DISABLED"}

        venue_name = _localized_name(tenant.name, lang)
        root_domain = settings.ROOT_DOMAIN.split(":")[0]
        portal_url = f"https://{root_domain}/{lang}/t/{tenant.slug}/portal/dashboard"
        title, body = CommsService._render_template(
            t_cfg.templates_json,
            "CLIENT_WELCOME",
            lang,
            f"مرحباً بك في {venue_name}" if lang == "ar" else f"Welcome to {venue_name}",
            "",
            None,
            {
                "client_name": client_user.full_name,
                "venue_name": venue_name,
                "portal_url": portal_url,
            },
        )
        return await CommsService.notify_and_whatsapp(
            db,
            tenant.id,
            title=title,
            content=body,
            category="CLIENT_WELCOME",
            template_key="CLIENT_WELCOME",
            recipient_user_id=client_user.id,
            recipient_phone=client_user.phone,
            recipient_email=client_user.email,
            send_whatsapp=True,
            send_sms=True,
            send_email=bool(client_user.email),
            locale=lang,
        )

    @staticmethod
    async def send_new_booking_notifications(
        db: AsyncSession,
        tenant: Tenant,
        event: Event,
        hall_ar: str,
        hall_en: str,
        invoice: Invoice,
        client_user: User,
        is_new_client: bool = False,
    ) -> None:
        t_cfg = await CommsService.ensure_tenant_comm_settings(db, tenant)
        triggers = t_cfg.triggers_json if isinstance(t_cfg.triggers_json, dict) else {}
        lang = "en" if (client_user.preferred_lang or "ar").lower().startswith("en") else "ar"

        if is_new_client:
            await CommsService.send_client_welcome(db, tenant, client_user, locale=lang)

        start_str = event.start_time.strftime("%Y-%m-%d %H:%M")
        total_str = f"{float(invoice.total_amount):,.2f}"
        venue_ar = _localized_name(tenant.name, "ar")
        venue_en = _localized_name(tenant.name, "en")

        if triggers.get("booking_created_staff", True):
            st_title, st_body = CommsService._render_template(
                t_cfg.templates_json,
                "BOOKING_CREATED_STAFF",
                "ar",
                f"حجز جديد {event.event_code}",
                "",
                None,
                {
                    "venue_name": venue_ar,
                    "event_code": event.event_code,
                    "hall_name": hall_ar or hall_en,
                    "client_name": client_user.full_name,
                    "client_phone": client_user.phone,
                    "start_time": start_str,
                    "total_amount": total_str,
                    "currency": tenant.currency,
                },
            )
            await CommsService.notify_tenant_staff(
                db,
                tenant,
                title=st_title,
                content=st_body,
                category="NEW_BOOKING",
                template_key="BOOKING_CREATED_STAFF",
                event_id=event.id,
                roles={StaffRole.OWNER, StaffRole.ADMIN, StaffRole.SALES_MANAGER, StaffRole.SALES_REP, StaffRole.SALES, StaffRole.OPS_MANAGER},
                send_whatsapp_alert=True,
                send_email_alert=True,
                locale="ar",
            )

        if triggers.get("booking_created_client", True):
            hold_hours = int(HoldPolicyService.get_policy(tenant)["hold_window_hours"])
            cl_title, cl_body = CommsService._render_template(
                t_cfg.templates_json,
                "BOOKING_CREATED_CLIENT",
                lang,
                f"Provisional Hold {event.event_code}",
                "",
                None,
                {
                    "venue_name": venue_en if lang == "en" else venue_ar,
                    "event_code": event.event_code,
                    "hall_name": hall_en if lang == "en" else (hall_ar or hall_en),
                    "client_name": client_user.full_name,
                    "start_time": start_str,
                    "total_amount": total_str,
                    "currency": tenant.currency,
                    "hold_hours": hold_hours,
                },
            )
            await CommsService.notify_and_whatsapp(
                db,
                tenant.id,
                title=cl_title,
                content=cl_body,
                category="BOOKING_CREATED",
                template_key="BOOKING_CREATED_CLIENT",
                event_id=event.id,
                recipient_user_id=client_user.id,
                recipient_phone=client_user.phone,
                recipient_email=client_user.email,
                send_whatsapp=True,
                send_sms=True,
                send_email=bool(client_user.email),
                locale=lang,
            )

    @staticmethod
    async def send_auth_otp_message(
        db: AsyncSession,
        user: User,
        otp_code: str,
        *,
        purpose: str = "AUTH_2FA_OTP",
        tenant: Optional[Tenant] = None,
        locale: Optional[str] = None,
    ) -> dict:
        lang = "en" if (locale or user.preferred_lang or "ar").lower().startswith("en") else "ar"
        is_platform_user = (user.user_type == UserType.SUPER_ADMIN) or (tenant is None)
        eff_tenant = None if is_platform_user else tenant
        scope = "PLATFORM" if is_platform_user else "TENANT"
        t_cfg = await CommsService.ensure_tenant_comm_settings(db, eff_tenant) if eff_tenant else None
        p_cfg = await CommsService.ensure_platform_comm_settings(db)
        cfg = p_cfg if is_platform_user else (t_cfg or p_cfg)

        norm_e164, _ = normalize_e164_phone(user.phone)
        masked_phone = mask_phone_number(norm_e164 or user.phone)
        brand_name = _localized_name(eff_tenant.name if eff_tenant else None, lang)
        title, body = CommsService._render_template(
            cfg.templates_json,
            purpose,
            lang,
            "Verification Code" if lang == "en" else "رمز التحقق",
            f"OTP: {otp_code}",
            cfg.signature_en if lang == "en" else cfg.signature_ar,
            {"brand_name": brand_name, "otp_code": otp_code, "full_name": user.full_name},
        )

        wa_log = None
        if norm_e164 and cfg.whatsapp_enabled:
            wa_log = await CommsService.dispatch_and_log(
                db,
                channel="WHATSAPP",
                title=title,
                content=body,
                category="AUTH_SECURITY",
                template_key=purpose,
                tenant=eff_tenant,
                tenant_id=eff_tenant.id if eff_tenant else None,
                scope=scope,
                recipient_user_id=user.id,
                recipient_address=norm_e164,
                t_cfg=t_cfg,
                p_cfg=p_cfg,
                locale=lang,
                metadata_json={
                    "purpose": purpose,
                    "recipient_phone": norm_e164,
                    "masked_phone": masked_phone,
                    "user_type": user.user_type.value,
                },
            )

        wa_failed = wa_log is None or wa_log.delivery_status == "FAILED"
        fallback_log = None
        if wa_failed:
            if norm_e164 and cfg.sms_enabled:
                fallback_log = await CommsService.dispatch_and_log(
                    db,
                    channel="SMS",
                    title=title,
                    content=body,
                    category="AUTH_SECURITY",
                    template_key=purpose,
                    tenant=eff_tenant,
                    tenant_id=eff_tenant.id if eff_tenant else None,
                    scope=scope,
                    recipient_user_id=user.id,
                    recipient_address=norm_e164,
                    t_cfg=t_cfg,
                    p_cfg=p_cfg,
                    locale=lang,
                    metadata_json={"purpose": purpose, "fallback": True},
                )
            if (fallback_log is None or fallback_log.delivery_status == "FAILED") and user.email and cfg.email_enabled:
                mail_log = await CommsService.dispatch_and_log(
                    db,
                    channel="EMAIL",
                    title=title,
                    subject=title,
                    content=body,
                    category="AUTH_SECURITY",
                    template_key=purpose,
                    tenant=eff_tenant,
                    tenant_id=eff_tenant.id if eff_tenant else None,
                    scope=scope,
                    recipient_user_id=user.id,
                    recipient_address=user.email,
                    t_cfg=t_cfg,
                    p_cfg=p_cfg,
                    locale=lang,
                    metadata_json={"purpose": purpose, "fallback": True},
                )
                fallback_log = fallback_log or mail_log

        if wa_log is None and fallback_log is None:
            wa_log = await CommsService.dispatch_and_log(
                db,
                channel="WHATSAPP",
                title=title,
                content=body,
                category="AUTH_SECURITY",
                template_key=purpose,
                tenant=eff_tenant,
                tenant_id=eff_tenant.id if eff_tenant else None,
                scope=scope,
                recipient_user_id=user.id,
                recipient_address=user.phone or user.email,
                t_cfg=t_cfg,
                p_cfg=p_cfg,
                locale=lang,
                metadata_json={"purpose": purpose, "user_type": user.user_type.value},
            )

        chosen = wa_log if (wa_log and wa_log.delivery_status != "FAILED") else (fallback_log or wa_log)
        return {
            "delivery_channel": chosen.channel if chosen else "WHATSAPP",
            "delivery_status": chosen.delivery_status if chosen else "FAILED",
            "sender_address": chosen.sender_address if chosen else None,
            "recipient_phone": norm_e164 or (user.phone or ""),
            "masked_phone": masked_phone,
            "masked_destination": (
                mask_email_address(user.email)
                if (chosen and chosen.channel == "EMAIL")
                else masked_phone
            ),
            "notification_log_id": str(chosen.id) if chosen else None,
            "scope": scope,
        }

    @staticmethod
    async def send_tenant_onboarded_notifications(
        db: AsyncSession,
        tenant: Tenant,
        owner: User,
        platform_invoice,
    ) -> None:
        p_cfg = await CommsService.ensure_platform_comm_settings(db)
        lang = "en" if (owner.preferred_lang or "ar").lower().startswith("en") else "ar"
        title, body = CommsService._render_template(
            p_cfg.templates_json,
            "TENANT_ONBOARDED",
            lang,
            f"Workspace Ready · {tenant.name}",
            "",
            p_cfg.signature_en if lang == "en" else p_cfg.signature_ar,
            {
                "owner_name": owner.full_name,
                "venue_name": _localized_name(tenant.name, lang),
                "slug": tenant.slug,
                "invoice_number": platform_invoice.invoice_number,
                "amount": f"{float(platform_invoice.amount):,.2f}",
                "currency": platform_invoice.currency,
            },
        )
        if owner.phone and p_cfg.whatsapp_enabled:
            await CommsService.dispatch_and_log(
                db,
                channel="WHATSAPP",
                title=title,
                content=body,
                category="PLATFORM_BILLING",
                template_key="TENANT_ONBOARDED",
                tenant=tenant,
                tenant_id=tenant.id,
                scope="PLATFORM",
                recipient_user_id=owner.id,
                recipient_address=owner.phone,
                p_cfg=p_cfg,
                locale=lang,
            )
        if owner.email and p_cfg.email_enabled:
            await CommsService.dispatch_and_log(
                db,
                channel="EMAIL",
                title=title,
                subject=title,
                content=body,
                category="PLATFORM_BILLING",
                template_key="TENANT_ONBOARDED",
                tenant=tenant,
                tenant_id=tenant.id,
                scope="PLATFORM",
                recipient_user_id=owner.id,
                recipient_address=owner.email,
                p_cfg=p_cfg,
                locale=lang,
            )
        await CommsService.dispatch_and_log(
            db,
            channel="IN_APP",
            title=f"منشأة جديدة مسجلة · {tenant.slug}",
            content=f"تم تسجيل منشأة {tenant.name} (/{tenant.slug}) بباقة {tenant.subscription_tier.value} وفاتورة {platform_invoice.invoice_number}.",
            category="PLATFORM_ONBOARDING",
            template_key="TENANT_ONBOARDED",
            tenant=tenant,
            tenant_id=tenant.id,
            scope="PLATFORM",
            p_cfg=p_cfg,
        )

    @staticmethod
    async def send_platform_subscription_update(
        db: AsyncSession,
        tenant: Tenant,
        detail: str,
        *,
        status_label: Optional[str] = None,
    ) -> None:
        p_cfg = await CommsService.ensure_platform_comm_settings(db)
        owner = (
            await db.execute(
                select(User)
                .join(StaffProfile, StaffProfile.user_id == User.id)
                .where(
                    User.tenant_id == tenant.id,
                    StaffProfile.role.in_([StaffRole.OWNER, StaffRole.ADMIN]),
                    User.is_active == True,  # noqa: E712
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        lang = "en" if (owner and (owner.preferred_lang or "ar").lower().startswith("en")) else "ar"
        title, body = CommsService._render_template(
            p_cfg.templates_json,
            "SUBSCRIPTION_UPDATED",
            lang,
            f"Subscription Update · {tenant.name}",
            detail,
            p_cfg.signature_en if lang == "en" else p_cfg.signature_ar,
            {
                "venue_name": _localized_name(tenant.name, lang),
                "tier": tenant.subscription_tier.value,
                "status": status_label or tenant.subscription_status.value,
                "detail": detail,
            },
        )
        await CommsService.dispatch_and_log(
            db,
            channel="IN_APP",
            title=title,
            content=body,
            category="PLATFORM_BILLING",
            template_key="SUBSCRIPTION_UPDATED",
            tenant=tenant,
            tenant_id=tenant.id,
            scope="PLATFORM",
            recipient_user_id=owner.id if owner else None,
            recipient_address=owner.phone if owner else None,
            p_cfg=p_cfg,
            locale=lang,
        )
        if owner and owner.phone and p_cfg.whatsapp_enabled:
            await CommsService.dispatch_and_log(
                db,
                channel="WHATSAPP",
                title=title,
                content=body,
                category="PLATFORM_BILLING",
                template_key="SUBSCRIPTION_UPDATED",
                tenant=tenant,
                tenant_id=tenant.id,
                scope="PLATFORM",
                recipient_user_id=owner.id,
                recipient_address=owner.phone,
                p_cfg=p_cfg,
                locale=lang,
            )
        if owner and owner.email and p_cfg.email_enabled:
            await CommsService.dispatch_and_log(
                db,
                channel="EMAIL",
                title=title,
                subject=title,
                content=body,
                category="PLATFORM_BILLING",
                template_key="SUBSCRIPTION_UPDATED",
                tenant=tenant,
                tenant_id=tenant.id,
                scope="PLATFORM",
                recipient_user_id=owner.id,
                recipient_address=owner.email,
                p_cfg=p_cfg,
                locale=lang,
            )

    @staticmethod
    async def retry_log(
        db: AsyncSession,
        log: NotificationLog,
    ) -> NotificationLog:
        tenant = (
            (await db.execute(select(Tenant).where(Tenant.id == log.tenant_id))).scalar_one_or_none()
            if log.tenant_id
            else None
        )
        scope = getattr(log, "scope", None) or ("TENANT" if tenant else "PLATFORM")
        t_cfg = await CommsService.ensure_tenant_comm_settings(db, tenant) if (tenant and scope == "TENANT") else None
        p_cfg = await CommsService.ensure_platform_comm_settings(db)
        return await CommsService.dispatch_and_log(
            db,
            channel=log.channel,
            title=log.title,
            content=log.content,
            subject=log.subject,
            category=log.category,
            template_key=log.template_key,
            tenant=tenant,
            tenant_id=log.tenant_id,
            scope=scope,
            event_id=log.event_id,
            recipient_user_id=log.recipient_user_id,
            recipient_address=log.recipient_address,
            t_cfg=t_cfg,
            p_cfg=p_cfg,
            existing_log=log,
        )

    @staticmethod
    async def send_test_message(
        db: AsyncSession,
        *,
        channel: str,
        recipient: str,
        message: Optional[str] = None,
        locale: str = "ar",
        tenant: Optional[Tenant] = None,
        actor_id: Optional[uuid.UUID] = None,
    ) -> NotificationLog:
        is_platform = tenant is None
        scope = "PLATFORM" if is_platform else "TENANT"
        label = _localized_name(tenant.name if tenant else None, locale)
        default_msg = (
            f"رسالة اختبار قنوات التواصل من {label} — الاتصال جاهز ويعمل بنجاح."
            if locale == "ar"
            else f"Omnichannel test dispatch from {label} — gateway configuration verified."
        )
        title = (
            f"اختبار قناة {channel} · {label}"
            if locale == "ar"
            else f"{channel} Test Dispatch · {label}"
        )
        return await CommsService.dispatch_and_log(
            db,
            channel=channel,
            title=title,
            subject=title,
            content=(message or "").strip() or default_msg,
            category="TEST_DISPATCH",
            template_key="TEST_MESSAGE",
            tenant=tenant,
            tenant_id=tenant.id if tenant else None,
            scope=scope,
            recipient_user_id=actor_id if channel == "IN_APP" else None,
            recipient_address=recipient.strip(),
            locale=locale,
        )

    @staticmethod
    async def process_tenant_lifecycle_reminders(db: AsyncSession, tenant: Tenant) -> dict:
        t_cfg = await CommsService.ensure_tenant_comm_settings(db, tenant)
        now = utcnow()
        reminded_holds = 0
        reminded_events = 0

        hold_hours = int(HoldPolicyService.get_policy(tenant)["hold_window_hours"])
        reminder_threshold_hours = max(1.0, float(hold_hours) * 0.5)
        holds = (
            await db.execute(
                select(Event).where(Event.tenant_id == tenant.id, Event.status.in_(HOLD_EVENT_STATUSES))
            )
        ).scalars().all()
        for ev in holds:
            age_hours = (now - ev.created_at).total_seconds() / 3600.0
            if age_hours < reminder_threshold_hours:
                continue
            already = (
                await db.execute(
                    select(NotificationLog.id)
                    .where(
                        NotificationLog.tenant_id == tenant.id,
                        NotificationLog.event_id == ev.id,
                        NotificationLog.template_key == "HOLD_REMINDER_48H",
                    )
                    .limit(1)
                )
            ).scalars().first()
            if already:
                continue
            client = (await db.execute(select(User).where(User.id == ev.primary_client_id))).scalar_one_or_none()
            if not client:
                continue
            lang = "en" if (client.preferred_lang or "ar").lower().startswith("en") else "ar"
            title, body = CommsService._render_template(
                t_cfg.templates_json,
                "HOLD_REMINDER_48H",
                lang,
                f"{hold_hours}h Hold Reminder · {ev.event_code}",
                "",
                None,
                {"event_code": ev.event_code, "venue_name": _localized_name(tenant.name, lang), "hold_hours": hold_hours},
            )
            await CommsService.notify_and_whatsapp(
                db,
                tenant.id,
                title=title,
                content=body,
                category="HOLD_REMINDER",
                template_key="HOLD_REMINDER_48H",
                event_id=ev.id,
                recipient_user_id=client.id,
                recipient_phone=client.phone,
                recipient_email=client.email,
                send_whatsapp=True,
                send_email=bool(client.email),
                locale=lang,
            )
            reminded_holds += 1

        window_end = now + timedelta(hours=12)
        upcoming = (
            await db.execute(
                select(Event).where(
                    Event.tenant_id == tenant.id,
                    Event.status == EventStatus.CONFIRMED,
                    Event.start_time >= now,
                    Event.start_time <= window_end,
                )
            )
        ).scalars().all()
        for ev in upcoming:
            already = (
                await db.execute(
                    select(NotificationLog.id)
                    .where(
                        NotificationLog.tenant_id == tenant.id,
                        NotificationLog.event_id == ev.id,
                        NotificationLog.template_key == "EVENT_REMINDER",
                    )
                    .limit(1)
                )
            ).scalars().first()
            if already:
                continue
            client = (await db.execute(select(User).where(User.id == ev.primary_client_id))).scalar_one_or_none()
            if not client:
                continue
            lang = "en" if (client.preferred_lang or "ar").lower().startswith("en") else "ar"
            title, body = CommsService._render_template(
                t_cfg.templates_json,
                "EVENT_REMINDER",
                lang,
                f"Event Reminder · {ev.event_code}",
                "",
                None,
                {
                    "event_code": ev.event_code,
                    "venue_name": _localized_name(tenant.name, lang),
                    "start_time": ev.start_time.strftime("%Y-%m-%d %H:%M"),
                },
            )
            await CommsService.notify_and_whatsapp(
                db,
                tenant.id,
                title=title,
                content=body,
                category="EVENT_REMINDER",
                template_key="EVENT_REMINDER",
                event_id=ev.id,
                recipient_user_id=client.id,
                recipient_phone=client.phone,
                recipient_email=client.email,
                send_whatsapp=True,
                send_email=bool(client.email),
                locale=lang,
            )
            reminded_events += 1

        return {"reminded_holds": reminded_holds, "reminded_events": reminded_events}

    @staticmethod
    async def post_message(
        db: AsyncSession,
        tenant_id: uuid.UUID,
        event_id: uuid.UUID,
        sender_id: uuid.UUID,
        content: str,
        channel: str = "IN_APP",
        department: Optional[str] = "ALL",
        is_internal: bool = False,
        external_id: Optional[str] = None,
    ) -> EventMessage:
        event = (
            await db.execute(select(Event).where(Event.id == event_id, Event.tenant_id == tenant_id))
        ).scalar_one_or_none()
        if not event:
            raise HTTPException(status_code=404, detail="Event not found")

        mentions = CommsService.extract_mentions(content)
        resolved_dept = mentions[0].upper() if mentions and (not department or department == "ALL") else department

        msg = EventMessage(
            tenant_id=tenant_id,
            event_id=event_id,
            sender_id=sender_id,
            channel=channel,
            department=resolved_dept,
            content=content,
            is_internal=is_internal,
            external_id=external_id,
        )
        db.add(msg)
        await db.commit()
        await db.refresh(msg)
        return msg

    @staticmethod
    async def ingest_whatsapp_webhook(db: AsyncSession, payload: dict) -> dict:
        entry = (payload.get("entry") or [{}])[0]
        change = (entry.get("changes") or [{}])[0]
        val_obj = change.get("value") or {}
        messages = val_obj.get("messages") or []
        if not messages:
            return {"status": "ignored"}

        wa_msg = messages[0]
        raw_phone = str(wa_msg.get("from", "")).strip()
        variants = [raw_phone, f"+{raw_phone}"] if not raw_phone.startswith("+") else [raw_phone, raw_phone[1:]]
        text_body = (wa_msg.get("text") or {}).get("body") or "[WhatsApp Media]"

        pn_id = str(((val_obj.get("metadata") or {}).get("phone_number_id") or "")).strip()
        scoped_tid = None
        if pn_id:
            scoped_tid = (
                await db.execute(
                    select(TenantCommunicationSettings.tenant_id).where(
                        TenantCommunicationSettings.whatsapp_phone_number_id == pn_id
                    )
                )
            ).scalar_one_or_none()

        user_q = select(User).where(User.phone.in_(variants), User.is_active == True)  # noqa: E712
        if scoped_tid:
            user_q = user_q.where(User.tenant_id == scoped_tid)
        user = (
            await db.execute(user_q.order_by(User.last_login_at.desc().nullslast(), User.created_at.desc()))
        ).scalars().first()
        if not user or not user.tenant_id:
            return {"status": "unknown_sender"}

        ev = (
            await db.execute(
                select(Event)
                .where(
                    Event.tenant_id == user.tenant_id,
                    or_(Event.primary_client_id == user.id, Event.assigned_sales_id == user.id),
                    Event.status.in_([*HOLD_EVENT_STATUSES, EventStatus.CONTRACT_PENDING, EventStatus.CONFIRMED]),
                )
                .order_by(Event.start_time.asc())
                .limit(1)
            )
        ).scalars().first()
        if not ev:
            return {"status": "no_active_event"}

        created = await CommsService.post_message(
            db=db,
            tenant_id=user.tenant_id,
            event_id=ev.id,
            sender_id=user.id,
            content=text_body,
            channel="WHATSAPP",
            external_id=wa_msg.get("id"),
        )
        return {"status": "SYNCED", "message_id": str(created.id)}

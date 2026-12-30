"""Omnichannel Communication Settings, Delivery Logs, Retry & Test-Send Router."""
from typing import Literal, Optional
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import AuthContext, require_roles
from app.core.validators import (
    validate_email_strict,
    validate_optional_strict_phone,
    validate_outbound_http_url,
    validate_smtp_target,
    validate_strict_phone,
)
from app.models.base import utcnow
from app.models.events import AuditLog
from app.models.events_extensions import NotificationLog
from app.models.tenant import PlatformCommunicationSettings, Tenant, TenantCommunicationSettings
from app.models.users import StaffRole, UserType
from app.services.comms_service import (
    CommsService,
    DEFAULT_PLATFORM_TEMPLATES,
    DEFAULT_TENANT_TEMPLATES,
    DEFAULT_TENANT_TRIGGERS,
    is_masked_secret_placeholder,
)

router = APIRouter(prefix="/api/v1", tags=["Omnichannel Communications Settings & Logs"])

COMMS_READ_ROLES = {
    StaffRole.OWNER,
    StaffRole.ADMIN,
    StaffRole.OPS_MANAGER,
    StaffRole.SALES_MANAGER,
    StaffRole.FINANCE,
}
COMMS_WRITE_ROLES = {StaffRole.OWNER, StaffRole.ADMIN}


class UpdateCommSettingsBody(BaseModel):
    whatsapp_enabled: Optional[bool] = None
    sms_enabled: Optional[bool] = None
    email_enabled: Optional[bool] = None
    in_app_enabled: Optional[bool] = None
    use_platform_fallback: Optional[bool] = None

    whatsapp_provider: Optional[str] = Field(default=None, max_length=40)
    whatsapp_sender_number: Optional[str] = Field(default=None, max_length=40)
    whatsapp_phone_number_id: Optional[str] = Field(default=None, max_length=120)
    whatsapp_business_account_id: Optional[str] = Field(default=None, max_length=120)
    whatsapp_api_url: Optional[str] = Field(default=None, max_length=255)
    whatsapp_access_token: Optional[str] = None
    clear_whatsapp_token: bool = False

    sms_provider: Optional[str] = Field(default=None, max_length=40)
    sms_sender_id: Optional[str] = Field(default=None, max_length=40)
    sms_api_url: Optional[str] = Field(default=None, max_length=255)
    sms_api_key: Optional[str] = None
    clear_sms_api_key: bool = False

    email_provider: Optional[str] = Field(default=None, max_length=40)
    email_from_address: Optional[str] = Field(default=None, max_length=255)
    email_from_name_ar: Optional[str] = Field(default=None, max_length=255)
    email_from_name_en: Optional[str] = Field(default=None, max_length=255)
    email_reply_to: Optional[str] = Field(default=None, max_length=255)
    smtp_host: Optional[str] = Field(default=None, max_length=255)
    smtp_port: Optional[int] = Field(default=None, ge=1, le=65535)
    smtp_username: Optional[str] = Field(default=None, max_length=255)
    smtp_password: Optional[str] = None
    clear_smtp_password: bool = False
    smtp_use_tls: Optional[bool] = None
    email_api_url: Optional[str] = Field(default=None, max_length=255)
    email_api_key: Optional[str] = None
    clear_email_api_key: bool = False

    alert_whatsapp_numbers: Optional[list[str]] = None
    alert_emails: Optional[list[str]] = None
    signature_ar: Optional[str] = Field(default=None, max_length=2000)
    signature_en: Optional[str] = Field(default=None, max_length=2000)
    templates_json: Optional[dict] = None
    triggers_json: Optional[dict] = None

    @field_validator("whatsapp_sender_number")
    @classmethod
    def _check_sender_phone(cls, v: Optional[str]) -> Optional[str]:
        return validate_optional_strict_phone(v)

    @field_validator("alert_whatsapp_numbers")
    @classmethod
    def _check_alert_phones(cls, v: Optional[list[str]]) -> Optional[list[str]]:
        if v is None:
            return None
        out = []
        for item in v:
            s = str(item or "").strip()
            if s:
                out.append(validate_strict_phone(s))
        return out

    @field_validator("email_from_address", "email_reply_to")
    @classmethod
    def _check_comm_email(cls, v: Optional[str]) -> Optional[str]:
        return validate_email_strict(v)

    @field_validator("whatsapp_api_url", "sms_api_url", "email_api_url")
    @classmethod
    def _check_provider_urls(cls, v: Optional[str]) -> Optional[str]:
        return validate_outbound_http_url(v, require_https=True, allow_empty=True, max_len=255)

    @model_validator(mode="after")
    def _check_smtp_target(self):
        if self.smtp_host is not None or self.smtp_port is not None:
            clean_host, clean_port = validate_smtp_target(self.smtp_host, self.smtp_port)
            if self.smtp_host is not None:
                self.smtp_host = clean_host
            if self.smtp_port is not None:
                self.smtp_port = clean_port
        return self

    @field_validator("alert_emails")
    @classmethod
    def _check_alert_emails(cls, v: Optional[list[str]]) -> Optional[list[str]]:
        if v is None:
            return None
        out = []
        for item in v:
            s = validate_email_strict(str(item or "").strip())
            if s:
                out.append(s)
        return out


class TestSendBody(BaseModel):
    channel: Literal["WHATSAPP", "SMS", "EMAIL", "IN_APP"] = "WHATSAPP"
    recipient: str = Field(..., min_length=2, max_length=160)
    message: Optional[str] = Field(default=None, max_length=2000)
    locale: Literal["ar", "en"] = "ar"

    @model_validator(mode="after")
    def _check_recipient(self):
        if self.channel in ("WHATSAPP", "SMS"):
            self.recipient = validate_strict_phone(self.recipient)
        elif self.channel == "EMAIL":
            checked = validate_email_strict(self.recipient)
            if not checked:
                raise ValueError("البريد الإلكتروني للمستلم مطلوب | Recipient email is required")
            self.recipient = checked
        else:
            self.recipient = self.recipient.strip()[:160]
        return self


def _apply_comm_updates(
    row: TenantCommunicationSettings | PlatformCommunicationSettings,
    body: UpdateCommSettingsBody,
    *,
    is_platform: bool = False,
) -> None:
    simple_bools = ("whatsapp_enabled", "sms_enabled", "email_enabled", "in_app_enabled", "smtp_use_tls")
    for field in simple_bools:
        val = getattr(body, field)
        if val is not None:
            setattr(row, field, bool(val))
    if not is_platform and body.use_platform_fallback is not None:
        row.use_platform_fallback = bool(body.use_platform_fallback)

    str_fields = (
        "whatsapp_provider",
        "whatsapp_sender_number",
        "whatsapp_phone_number_id",
        "whatsapp_business_account_id",
        "whatsapp_api_url",
        "sms_provider",
        "sms_sender_id",
        "sms_api_url",
        "email_provider",
        "email_from_address",
        "email_from_name_ar",
        "email_from_name_en",
        "email_reply_to",
        "smtp_host",
        "smtp_username",
        "email_api_url",
        "signature_ar",
        "signature_en",
    )
    for field in str_fields:
        val = getattr(body, field)
        if val is not None:
            clean = val.strip()
            if field in ("whatsapp_provider", "sms_provider", "email_provider") and clean:
                clean = clean.upper()
            setattr(row, field, clean or None)

    if body.smtp_port is not None:
        row.smtp_port = int(body.smtp_port)

    if body.clear_whatsapp_token:
        row.whatsapp_access_token = None
    elif body.whatsapp_access_token and not is_masked_secret_placeholder(body.whatsapp_access_token):
        row.whatsapp_access_token = body.whatsapp_access_token.strip()

    if body.clear_sms_api_key:
        row.sms_api_key = None
    elif body.sms_api_key and not is_masked_secret_placeholder(body.sms_api_key):
        row.sms_api_key = body.sms_api_key.strip()

    if body.clear_smtp_password:
        row.smtp_password = None
    elif body.smtp_password and not is_masked_secret_placeholder(body.smtp_password):
        row.smtp_password = body.smtp_password.strip()

    if body.clear_email_api_key:
        row.email_api_key = None
    elif body.email_api_key and not is_masked_secret_placeholder(body.email_api_key):
        row.email_api_key = body.email_api_key.strip()

    if body.alert_whatsapp_numbers is not None:
        row.alert_whatsapp_numbers = [str(x).strip() for x in body.alert_whatsapp_numbers if str(x).strip()]
    if body.alert_emails is not None:
        row.alert_emails = [str(x).strip().lower() for x in body.alert_emails if str(x).strip()]
    if body.templates_json is not None and isinstance(body.templates_json, dict):
        base = DEFAULT_PLATFORM_TEMPLATES if is_platform else DEFAULT_TENANT_TEMPLATES
        row.templates_json = {**base, **(row.templates_json or {}), **body.templates_json}
    if not is_platform and body.triggers_json is not None and isinstance(body.triggers_json, dict):
        row.triggers_json = {**DEFAULT_TENANT_TRIGGERS, **(row.triggers_json or {}), **body.triggers_json}
    row.updated_at = utcnow()


def _build_logs_summary(rows: list[NotificationLog]) -> dict:
    return {
        "total": len(rows),
        "sent": sum(1 for r in rows if r.delivery_status in ("SENT", "SENT_PROVIDER")),
        "simulated_fallback": sum(1 for r in rows if r.delivery_status == "SIMULATED_FALLBACK"),
        "failed": sum(1 for r in rows if r.delivery_status == "FAILED"),
        "in_app": sum(1 for r in rows if r.channel == "IN_APP"),
    }


@router.get("/erp/settings/communications")
async def get_tenant_communication_settings(
    auth: AuthContext = Depends(require_roles({UserType.INTERNAL_STAFF}, COMMS_READ_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")
    cfg = await CommsService.ensure_tenant_comm_settings(db, tenant)
    await db.commit()
    return CommsService.serialize_comm_settings(cfg, tenant)


@router.put("/erp/settings/communications")
async def update_tenant_communication_settings(
    body: UpdateCommSettingsBody,
    auth: AuthContext = Depends(require_roles({UserType.INTERNAL_STAFF}, COMMS_WRITE_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")
    cfg = await CommsService.ensure_tenant_comm_settings(db, tenant)
    _apply_comm_updates(cfg, body, is_platform=False)

    # Mirror WhatsApp sender number & enabled flag into tenant.whatsapp_config for storefront/metadata parity
    wa_cfg = dict(tenant.whatsapp_config or {}) if isinstance(tenant.whatsapp_config, dict) else {}
    wa_cfg["sender_number"] = cfg.whatsapp_sender_number
    wa_cfg["provider"] = cfg.whatsapp_provider
    wa_cfg["enabled"] = cfg.whatsapp_enabled
    tenant.whatsapp_config = wa_cfg

    db.add(
        AuditLog(
            tenant_id=tenant.id,
            actor_id=auth.user.id,
            action="TENANT_COMMS_SETTINGS_UPDATED",
            new_value={
                "whatsapp_enabled": cfg.whatsapp_enabled,
                "sms_enabled": cfg.sms_enabled,
                "email_enabled": cfg.email_enabled,
                "whatsapp_sender_number": cfg.whatsapp_sender_number,
                "alert_whatsapp_numbers": cfg.alert_whatsapp_numbers,
            },
        )
    )
    await db.commit()
    await db.refresh(cfg)
    return CommsService.serialize_comm_settings(cfg, tenant)


@router.get("/erp/comms/logs")
async def list_tenant_comms_logs(
    channel: Optional[str] = Query(default=None),
    delivery_status: Optional[str] = Query(default=None),
    template_key: Optional[str] = Query(default=None),
    search: Optional[str] = Query(default=None),
    limit: int = Query(default=80, ge=1, le=200),
    auth: AuthContext = Depends(require_roles({UserType.INTERNAL_STAFF}, COMMS_READ_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
    q = select(NotificationLog).where(NotificationLog.tenant_id == auth.tenant_id)
    if channel and channel.strip() and channel.strip().upper() != "ALL":
        q = q.where(NotificationLog.channel == channel.strip().upper())
    if delivery_status and delivery_status.strip() and delivery_status.strip().upper() != "ALL":
        q = q.where(NotificationLog.delivery_status == delivery_status.strip().upper())
    if template_key and template_key.strip() and template_key.strip().upper() != "ALL":
        q = q.where(NotificationLog.template_key == template_key.strip())
    if search and search.strip():
        pat = f"%{search.strip()}%"
        q = q.where(
            or_(
                NotificationLog.recipient_address.ilike(pat),
                NotificationLog.title.ilike(pat),
                NotificationLog.content.ilike(pat),
                NotificationLog.template_key.ilike(pat),
            )
        )
    rows = (await db.execute(q.order_by(NotificationLog.created_at.desc()).limit(limit))).scalars().all()
    return {
        "summary": _build_logs_summary(rows),
        "items": [CommsService.serialize_log(r, tenant.slug if tenant else None) for r in rows],
    }


@router.post("/erp/comms/logs/{log_id}/retry")
async def retry_tenant_comms_log(
    log_id: uuid.UUID,
    auth: AuthContext = Depends(require_roles({UserType.INTERNAL_STAFF}, COMMS_READ_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    row = (
        await db.execute(
            select(NotificationLog).where(
                NotificationLog.id == log_id,
                NotificationLog.tenant_id == auth.tenant_id,
            )
        )
    ).scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="Communication log not found in tenant")
    if row.category == "AUTH_SECURITY" or (row.template_key or "").upper().startswith("AUTH_"):
        raise HTTPException(
            status_code=400,
            detail="Authentication and OTP security messages cannot be retried; request a new verification code instead.",
        )
    updated = await CommsService.retry_log(db, row)
    db.add(
        AuditLog(
            tenant_id=auth.tenant_id,
            event_id=updated.event_id,
            actor_id=auth.user.id,
            action="COMMS_LOG_RETRIED",
            new_value={"log_id": str(updated.id), "channel": updated.channel, "status": updated.delivery_status, "retry_count": updated.retry_count},
        )
    )
    await db.commit()
    await db.refresh(updated)
    return CommsService.serialize_log(updated)


@router.post("/erp/comms/test-send")
async def test_send_tenant_comms(
    body: TestSendBody,
    auth: AuthContext = Depends(
        require_roles({UserType.INTERNAL_STAFF}, {StaffRole.OWNER, StaffRole.ADMIN, StaffRole.OPS_MANAGER})
    ),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")
    log = await CommsService.send_test_message(
        db,
        channel=body.channel,
        recipient=body.recipient,
        message=body.message,
        locale=body.locale,
        tenant=tenant,
        actor_id=auth.user.id,
    )
    await db.commit()
    await db.refresh(log)
    return CommsService.serialize_log(log, tenant.slug)


@router.post("/erp/comms/process-lifecycle-reminders")
async def trigger_tenant_lifecycle_reminders(
    auth: AuthContext = Depends(
        require_roles({UserType.INTERNAL_STAFF}, {StaffRole.OWNER, StaffRole.ADMIN, StaffRole.OPS_MANAGER, StaffRole.SALES_MANAGER})
    ),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")
    stats = await CommsService.process_tenant_lifecycle_reminders(db, tenant)
    await db.commit()
    return {"status": "PROCESSED", **stats}


@router.get("/admin/communications/settings")
async def get_platform_communication_settings_admin(
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    cfg = await CommsService.ensure_platform_comm_settings(db)
    await db.commit()
    return CommsService.serialize_comm_settings(cfg)


@router.put("/admin/communications/settings")
async def update_platform_communication_settings_admin(
    body: UpdateCommSettingsBody,
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    cfg = await CommsService.ensure_platform_comm_settings(db)
    _apply_comm_updates(cfg, body, is_platform=True)
    await db.commit()
    await db.refresh(cfg)
    return CommsService.serialize_comm_settings(cfg)


@router.get("/admin/communications/logs")
async def list_platform_comms_logs_admin(
    scope: Optional[str] = Query(default="ALL"),
    tenant_id: Optional[uuid.UUID] = Query(default=None),
    channel: Optional[str] = Query(default=None),
    delivery_status: Optional[str] = Query(default=None),
    search: Optional[str] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=200),
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    q = select(NotificationLog)
    if scope and scope.strip().upper() in ("PLATFORM", "TENANT"):
        q = q.where(NotificationLog.scope == scope.strip().upper())
    if tenant_id:
        q = q.where(NotificationLog.tenant_id == tenant_id)
    if channel and channel.strip() and channel.strip().upper() != "ALL":
        q = q.where(NotificationLog.channel == channel.strip().upper())
    if delivery_status and delivery_status.strip() and delivery_status.strip().upper() != "ALL":
        q = q.where(NotificationLog.delivery_status == delivery_status.strip().upper())
    if search and search.strip():
        pat = f"%{search.strip()}%"
        q = q.where(
            or_(
                NotificationLog.recipient_address.ilike(pat),
                NotificationLog.title.ilike(pat),
                NotificationLog.content.ilike(pat),
                NotificationLog.template_key.ilike(pat),
            )
        )
    rows = (await db.execute(q.order_by(NotificationLog.created_at.desc()).limit(limit))).scalars().all()
    tenants_map = {t.id: t.slug for t in (await db.execute(select(Tenant))).scalars().all()}
    return {
        "summary": _build_logs_summary(rows),
        "items": [
            CommsService.serialize_log(r, tenants_map.get(r.tenant_id) if r.tenant_id else None)
            for r in rows
        ],
    }


@router.post("/admin/communications/logs/{log_id}/retry")
async def retry_platform_comms_log_admin(
    log_id: uuid.UUID,
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    row = (await db.execute(select(NotificationLog).where(NotificationLog.id == log_id))).scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="Communication log not found")
    if row.category == "AUTH_SECURITY" or (row.template_key or "").upper().startswith("AUTH_"):
        raise HTTPException(
            status_code=400,
            detail="Authentication and OTP security messages cannot be retried; request a new verification code instead.",
        )
    updated = await CommsService.retry_log(db, row)
    await db.commit()
    await db.refresh(updated)
    return CommsService.serialize_log(updated)


@router.post("/admin/communications/test-send")
async def test_send_platform_comms_admin(
    body: TestSendBody,
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    log = await CommsService.send_test_message(
        db,
        channel=body.channel,
        recipient=body.recipient,
        message=body.message,
        locale=body.locale,
        tenant=None,
        actor_id=auth.user.id,
    )
    await db.commit()
    await db.refresh(log)
    return CommsService.serialize_log(log, None)

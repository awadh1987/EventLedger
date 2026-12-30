import os
import uuid
from datetime import timedelta
from pathlib import Path
from typing import Literal, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db
from app.core.idempotency import IdempotencyGuard, extract_idempotency_key
from app.core.security import AuthContext, check_endpoint_rate_limit, ensure_client_realm, get_accessible_event_ids, get_current_auth, verify_event_access
from app.core.validators import (
    validate_account_or_iban,
    validate_email_strict,
    validate_strict_phone,
)
from app.models.accounting import Invoice, PaymentMilestone
from app.models.events import AuditLog, Event, EventStatus, is_hold_status, normalize_event_status_value
from app.models.events_extensions import DamageInspection, EventSecurityProfile
from app.models.tenant import Tenant
from app.models.users import ClientCategory, ClientProfile, DelegateRole, EventDelegate, StaffRole, User, UserType
from app.models.venue import Hall
from app.routers.auth import sanitize_avatar_url
from app.services.availability_service import AvailabilityService
from app.services.comms_service import CommsService
from app.services.hold_policy_service import HoldPolicyService
from app.services.payment_methods_service import PaymentMethodsService
from app.services.public_agenda_service import PublicAgendaService

portal_router = APIRouter(prefix="/api/v1/portal", tags=["Client Account Control Panel"])


class UpdateClientProfileBody(BaseModel):
    full_name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    preferred_lang: Optional[str] = Field(default=None, max_length=10)
    avatar_url: Optional[str] = Field(default=None, max_length=512)
    is_2fa_enabled: Optional[bool] = None
    client_category: Optional[ClientCategory] = None
    national_id_or_cr: Optional[str] = Field(default=None, max_length=60)
    tax_id: Optional[str] = Field(default=None, max_length=60)
    company_name: Optional[str] = Field(default=None, max_length=120)
    billing_address: Optional[str] = Field(default=None, max_length=500)
    refund_bank_details: Optional[dict] = None

    @field_validator("full_name")
    @classmethod
    def _clean_full_name(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        s = v.strip()
        if len(s) < 2 or len(s) > 120:
            raise ValueError("الاسم الكامل يجب أن يكون بين 2 و 120 حرفاً | Full name must be 2–120 characters")
        return s

    @field_validator("refund_bank_details")
    @classmethod
    def _check_refund_bank(cls, v: Optional[dict]) -> Optional[dict]:
        if not v:
            return v
        cleaned = dict(v)
        for key in ("account_number", "iban"):
            if key in cleaned and cleaned[key] is not None and str(cleaned[key]).strip():
                cleaned[key] = validate_account_or_iban(str(cleaned[key]))
        return cleaned


class UpdateClientEventAgendaBody(BaseModel):
    show_on_public_agenda: Optional[bool] = None
    agenda_visibility_opt_in: Optional[bool] = None
    public_agenda_display_mode: Literal["EVENT_AND_HALL", "CATEGORY_ONLY"] = "EVENT_AND_HALL"


class DelegateUserBody(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=120)
    phone: str = Field(..., min_length=7, max_length=32)
    email: Optional[str] = Field(default=None, max_length=160)
    delegate_role: DelegateRole
    permissions: dict

    @field_validator("full_name")
    @classmethod
    def _clean_full_name(cls, v: str) -> str:
        s = v.strip()
        if len(s) < 2 or len(s) > 120:
            raise ValueError("الاسم الكامل يجب أن يكون بين 2 و 120 حرفاً | Full name must be 2–120 characters")
        return s

    @field_validator("phone")
    @classmethod
    def _check_phone(cls, v: str) -> str:
        return validate_strict_phone(v)

    @field_validator("email")
    @classmethod
    def _check_email(cls, v: Optional[str]) -> Optional[str]:
        return validate_email_strict(v)


@portal_router.get("/me")
async def get_portal_me(auth: AuthContext = Depends(get_current_auth), db: AsyncSession = Depends(get_db)):
    ensure_client_realm(auth)
    cp = (await db.execute(select(ClientProfile).where(ClientProfile.user_id == auth.user.id))).scalar_one_or_none()
    tenant = (
        (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
        if auth.tenant_id
        else None
    )
    t_settings = (tenant.settings or {}) if tenant else {}
    return {
        "user": {
            "id": str(auth.user.id),
            "tenant_id": str(auth.user.tenant_id) if auth.user.tenant_id else None,
            "full_name": auth.user.full_name,
            "avatar_url": getattr(auth.user, "avatar_url", None),
            "email": auth.user.email,
            "phone": auth.user.phone,
            "user_type": auth.user.user_type.value,
            "staff_role": auth.staff_role.value if auth.staff_role else None,
            "preferred_lang": auth.user.preferred_lang,
            "is_2fa_enabled": auth.user.is_2fa_enabled,
        },
        "profile": (
            {
                "client_category": cp.client_category.value,
                "national_id_or_cr": cp.national_id_or_cr,
                "tax_id": cp.tax_id,
                "company_name": cp.company_name,
                "billing_address": cp.billing_address,
                "refund_bank_details": cp.refund_bank_details,
                "vip_tier": cp.vip_tier,
            }
            if cp
            else None
        ),
        "tenant_payment_instructions": (
            {
                "ar": t_settings.get("payment_general_instructions_ar") or "",
                "en": t_settings.get("payment_general_instructions_en") or "",
                "currency": tenant.currency,
            }
            if tenant
            else None
        ),
    }


@portal_router.patch("/profile")
async def update_client_profile(
    body: UpdateClientProfileBody,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    ensure_client_realm(auth)
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    user = auth.user
    if body.full_name is not None:
        user.full_name = body.full_name
    if body.preferred_lang is not None:
        user.preferred_lang = body.preferred_lang
    if body.avatar_url is not None:
        cleaned_avatar = sanitize_avatar_url(body.avatar_url)
        user.avatar_url = cleaned_avatar or None
    if body.is_2fa_enabled is not None:
        if not body.is_2fa_enabled and user.is_2fa_enabled:
            raise HTTPException(
                status_code=400,
                detail="Disabling 2FA requires password re-authentication via POST /auth/2fa",
            )
        user.is_2fa_enabled = body.is_2fa_enabled

    cp = (await db.execute(select(ClientProfile).where(ClientProfile.user_id == user.id))).scalar_one_or_none()
    if not cp:
        cp = ClientProfile(user_id=user.id, client_category=body.client_category or ClientCategory.INDIVIDUAL_B2C)
        db.add(cp)
    for field in ["client_category", "national_id_or_cr", "tax_id", "company_name", "billing_address", "refund_bank_details"]:
        val = getattr(body, field)
        if val is not None:
            setattr(cp, field, val)

    db.add(
        AuditLog(
            tenant_id=auth.tenant_id,
            actor_id=user.id,
            action="CLIENT_PROFILE_UPDATED",
            new_value=body.model_dump(exclude_none=True),
        )
    )
    await db.commit()
    return {"status": "UPDATED"}


@portal_router.get("/events")
async def list_portal_events(auth: AuthContext = Depends(get_current_auth), db: AsyncSession = Depends(get_db)):
    ensure_client_realm(auth)
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")

    tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
    halls = {
        h.id: h
        for h in (await db.execute(select(Hall).where(Hall.tenant_id == auth.tenant_id))).scalars().all()
    }

    primary_events = (
        await db.execute(
            select(Event).where(Event.tenant_id == auth.tenant_id, Event.primary_client_id == auth.user.id)
        )
    ).scalars().all()
    delegations = (
        await db.execute(
            select(EventDelegate).where(
                EventDelegate.tenant_id == auth.tenant_id,
                EventDelegate.user_id == auth.user.id,
            )
        )
    ).scalars().all()
    del_ids = [d.event_id for d in delegations]
    del_events = (
        (await db.execute(select(Event).where(Event.id.in_(del_ids), Event.tenant_id == auth.tenant_id))).scalars().all()
        if del_ids
        else []
    )
    del_by_ev = {d.event_id: d for d in delegations}
    events_by_id = {e.id: e for e in del_events}
    role_map = {e.id: (del_by_ev[e.id].delegate_role.value, del_by_ev[e.id].permissions or {}) for e in del_events}
    for e in primary_events:
        events_by_id[e.id] = e
        role_map[e.id] = (
            "PRIMARY",
            {"canViewFinance": True, "canEditFloorplan": True, "canRequestAddons": True, "canChat": True},
        )
    events = sorted(events_by_id.values(), key=lambda x: x.start_time)

    out = []
    sec_by_ev = {
        sp.event_id: sp.security_status
        for sp in (
            await db.execute(select(EventSecurityProfile).where(EventSecurityProfile.tenant_id == auth.tenant_id))
        )
        .scalars()
        .all()
    }
    insp_by_ev = {
        di.event_id: di
        for di in (
            await db.execute(select(DamageInspection).where(DamageInspection.tenant_id == auth.tenant_id))
        )
        .scalars()
        .all()
    }
    inv_by_ev = {
        inv.event_id: inv
        for inv in (
            await db.execute(
                select(Invoice).where(
                    Invoice.tenant_id == auth.tenant_id,
                    Invoice.event_id.in_([e.id for e in events]),
                )
            )
        )
        .scalars()
        .all()
    } if events else {}
    agenda_policy = PublicAgendaService.get_policy(tenant)
    active_halls_list = [h for h in halls.values() if getattr(h, "lifecycle", None) is None or h.lifecycle.value == "ACTIVE"]
    for ev in events:
        my_role, perms = role_map[ev.id]
        inv = inv_by_ev.get(ev.id)
        ev_hall_ids = AvailabilityService.extract_booked_hall_ids(
            ev, inv.line_items_json if inv else None, active_halls_list
        )
        hall = halls.get(ev.hall_id)
        combined_hall_en = " + ".join(halls[hid].name for hid in ev_hall_ids if hid in halls) or (hall.name if hall else "")
        combined_hall_ar = " + ".join(halls[hid].name_ar for hid in ev_hall_ids if hid in halls) or (hall.name_ar if hall else "")
        inv_payload = None
        if perms.get("canViewFinance", my_role == "PRIMARY"):
            if inv:
                milestones = (
                    await db.execute(
                        select(PaymentMilestone)
                        .where(PaymentMilestone.invoice_id == inv.id, PaymentMilestone.tenant_id == auth.tenant_id)
                        .order_by(PaymentMilestone.due_date.asc())
                    )
                ).scalars().all()
                inv_payload = {
                    "id": str(inv.id),
                    "invoice_number": inv.invoice_number,
                    "subtotal": float(inv.subtotal),
                    "discount_percent": float(getattr(inv, "discount_percent", 0) or 0),
                    "discount_amount": float(inv.discount_amount),
                    "tax_amount": float(inv.tax_amount),
                    "total_amount": float(inv.total_amount),
                    "security_deposit_amount": float(inv.security_deposit_amount),
                    "deposit_status": inv.deposit_status.value,
                    "refund_voucher_number": getattr(inv, "refund_voucher_number", None),
                    "refund_payment_method": getattr(inv, "refund_payment_method", None),
                    "status": inv.status.value,
                    "line_items": inv.line_items_json,
                    "milestones": [
                        {
                            "id": str(m.id),
                            "title": m.title,
                            "amount_due": float(m.amount_due),
                            "due_date": m.due_date.isoformat(),
                            "paid_amount": float(m.paid_amount),
                            "payment_method": m.payment_method,
                            "receipt_url": m.receipt_url,
                            "status": m.status,
                            "reviewer_remarks": getattr(m, "reviewer_remarks", None),
                            "is_security_deposit": bool(m.is_security_deposit),
                        }
                        for m in milestones
                    ],
                }
        di = insp_by_ev.get(ev.id)
        out.append(
            {
                "id": str(ev.id),
                "event_code": ev.event_code,
                "title": ev.title,
                "event_type": ev.event_type,
                "hall_id": str(ev.hall_id),
                "hall_ids": [str(hid) for hid in ev_hall_ids],
                "hall_name": combined_hall_en,
                "hall_name_ar": combined_hall_ar,
                "start_time": ev.start_time.isoformat(),
                "end_time": ev.end_time.isoformat(),
                "status": normalize_event_status_value(ev.status),
                "created_at": ev.created_at.isoformat(),
                "hold_expires_at": (
                    (
                        ev.hold_expires_at.isoformat()
                        if getattr(ev, "hold_expires_at", None)
                        else HoldPolicyService.compute_hold_expires_at(tenant, ev.created_at).isoformat()
                    )
                    if is_hold_status(ev.status)
                    else None
                ),
                "guest_count": ev.guest_count,
                "client_phone": auth.user.phone,
                "is_locked": ev.is_locked,
                "closed_at": ev.closed_at.isoformat() if ev.closed_at else None,
                "closing_remarks": ev.closing_remarks,
                "security_status": sec_by_ev.get(ev.id, "DRAFT"),
                "inspection": (
                    {
                        "status": di.status.value,
                        "approval_status": di.approval_status,
                        "deduction_amount": float(di.deduction_amount),
                        "deduction_items": di.deduction_items_json or [],
                        "notes": di.notes,
                        "client_remarks": di.client_remarks,
                        "amendment_remarks": di.amendment_remarks,
                    }
                    if di
                    else None
                ),
                "my_role": my_role,
                "permissions": perms,
                "invoice": inv_payload,
                **PublicAgendaService.serialize_admin_state(ev, tenant),
                "tenant_public_agenda_enabled": agenda_policy["public_agenda_enabled"],
                "tenant_public_agenda_requires_approval": agenda_policy["public_agenda_requires_approval"],
            }
        )
    return out


@portal_router.patch("/events/{event_id}/public-agenda")
async def update_client_event_public_agenda(
    event_id: uuid.UUID,
    body: UpdateClientEventAgendaBody,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    ensure_client_realm(auth)
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    if auth.user.user_type not in (UserType.CLIENT_PRIMARY, UserType.CLIENT_DELEGATE):
        raise HTTPException(
            status_code=403,
            detail="Only the authenticated primary client may update public Agenda visibility",
        )
    await verify_event_access(db, auth, event_id, primary_client_only=True)
    ev = (
        await db.execute(
            select(Event).where(Event.id == event_id, Event.tenant_id == auth.tenant_id).with_for_update()
        )
    ).scalar_one_or_none()
    if not ev:
        raise HTTPException(status_code=404, detail="Event not found")
    if ev.status in (EventStatus.CANCELLED, EventStatus.CLOSED):
        raise HTTPException(status_code=409, detail="Cancelled or closed events cannot be listed on the public Agenda")

    tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
    old_state = PublicAgendaService.serialize_admin_state(ev, tenant)
    resolved_opt_in = (
        body.agenda_visibility_opt_in
        if body.agenda_visibility_opt_in is not None
        else (body.show_on_public_agenda if body.show_on_public_agenda is not None else bool(ev.show_on_public_agenda))
    )
    PublicAgendaService.apply_client_opt_in(
        ev,
        tenant,
        opt_in=bool(resolved_opt_in),
        display_mode=body.public_agenda_display_mode,
    )
    new_state = PublicAgendaService.serialize_admin_state(ev, tenant)
    db.add(
        AuditLog(
            tenant_id=auth.tenant_id,
            event_id=ev.id,
            actor_id=auth.user.id,
            action="CLIENT_PUBLIC_AGENDA_UPDATED",
            old_value=old_state,
            new_value=new_state,
        )
    )
    await db.commit()
    return {
        "status": "UPDATED",
        "event_id": str(ev.id),
        **new_state,
    }


@portal_router.get("/events/{event_id}/calendar.ics")
async def export_portal_event_ics(
    event_id: uuid.UUID,
    locale: str = Query(default="ar", pattern="^(ar|en)$"),
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    ensure_client_realm(auth)
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    ev = await verify_event_access(db, auth, event_id)
    if ev.status not in (EventStatus.CONFIRMED, EventStatus.CONTRACT_PENDING):
        raise HTTPException(
            status_code=409,
            detail="Calendar (.ics) export is available for confirmed or contract-pending reservations",
        )
    tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
    hall = (
        (await db.execute(select(Hall).where(Hall.id == ev.hall_id, Hall.tenant_id == auth.tenant_id))).scalar_one_or_none()
        if ev.hall_id
        else None
    )
    is_rtl = locale == "ar"
    hall_label = ((hall.name_ar if is_rtl else hall.name) if hall else "")
    venue_label = tenant.name if tenant else ""
    summary = f"{ev.title or ev.event_code} — {hall_label}" if hall_label else (ev.title or ev.event_code)
    location = " · ".join(p for p in (venue_label, hall_label) if p)
    desc = f"{'رمز الحجز:' if is_rtl else 'Booking Ref:'} {ev.event_code}"
    ics_bytes = PublicAgendaService.build_ics_calendar_bytes(
        uid=f"booking-{ev.id}",
        summary=summary,
        start_time=ev.start_time,
        end_time=ev.end_time,
        location=location,
        description=desc,
    )
    return Response(
        content=ics_bytes,
        media_type="text/calendar; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{ev.event_code}.ics"'},
    )


@portal_router.get("/events/{event_id}/delegates")
async def list_event_delegates(
    event_id: uuid.UUID, auth: AuthContext = Depends(get_current_auth), db: AsyncSession = Depends(get_db)
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    await verify_event_access(db, auth, event_id)
    rows = (
        await db.execute(
            select(EventDelegate, User)
            .join(User, EventDelegate.user_id == User.id)
            .where(EventDelegate.event_id == event_id, EventDelegate.tenant_id == auth.tenant_id)
        )
    ).all()
    return [
        {
            "id": str(d.id),
            "user_id": str(u.id),
            "full_name": u.full_name,
            "phone": u.phone,
            "email": u.email,
            "delegate_role": d.delegate_role.value,
            "permissions": d.permissions,
        }
        for d, u in rows
    ]


@portal_router.post("/events/{event_id}/delegates")
async def upsert_event_delegate(
    event_id: uuid.UUID,
    body: DelegateUserBody,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    event = (
        await db.execute(select(Event).where(Event.id == event_id, Event.tenant_id == auth.tenant_id))
    ).scalar_one_or_none()
    if not event:
        raise HTTPException(status_code=404, detail="Event not found")
    if (
        auth.user.user_type not in (UserType.CLIENT_PRIMARY, UserType.CLIENT_DELEGATE)
        or event.primary_client_id != auth.user.id
    ):
        raise HTTPException(
            status_code=403,
            detail="Only the authenticated primary client may manage event delegates",
        )

    delegate_user = (
        await db.execute(select(User).where(User.phone == body.phone.strip(), User.tenant_id == auth.tenant_id))
    ).scalar_one_or_none()
    if not delegate_user:
        delegate_user = User(
            tenant_id=auth.tenant_id,
            user_type=UserType.CLIENT_DELEGATE,
            phone=body.phone.strip(),
            email=body.email.lower().strip() if body.email else None,
            full_name=body.full_name.strip(),
            preferred_lang="ar",
        )
        db.add(delegate_user)
        await db.flush()

    existing = (
        await db.execute(
            select(EventDelegate).where(
                EventDelegate.event_id == event_id,
                EventDelegate.user_id == delegate_user.id,
                EventDelegate.tenant_id == auth.tenant_id,
            )
        )
    ).scalar_one_or_none()
    if existing:
        existing.delegate_role = body.delegate_role
        existing.permissions = body.permissions
        delegate_id = existing.id
    else:
        new_del = EventDelegate(
            tenant_id=auth.tenant_id,
            event_id=event_id,
            user_id=delegate_user.id,
            delegate_role=body.delegate_role,
            permissions=body.permissions,
        )
        db.add(new_del)
        await db.flush()
        delegate_id = new_del.id

    db.add(
        AuditLog(
            tenant_id=auth.tenant_id,
            event_id=event_id,
            actor_id=auth.user.id,
            action="DELEGATE_UPDATED",
            new_value={"phone": body.phone, "role": body.delegate_role.value, "permissions": body.permissions},
        )
    )
    await db.commit()
    return {"status": "SAVED", "delegate_id": str(delegate_id)}


@portal_router.delete("/events/{event_id}/delegates/{delegate_id}")
async def remove_event_delegate(
    event_id: uuid.UUID,
    delegate_id: uuid.UUID,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    await verify_event_access(db, auth, event_id, primary_client_only=True)
    deleg = (
        await db.execute(
            select(EventDelegate).where(
                EventDelegate.id == delegate_id,
                EventDelegate.event_id == event_id,
                EventDelegate.tenant_id == auth.tenant_id,
            )
        )
    ).scalar_one_or_none()
    if not deleg:
        raise HTTPException(status_code=404, detail="Delegate not found")
    await db.delete(deleg)
    await db.commit()
    return {"status": "REMOVED"}


def _redact_audit_payload(data):
    sensitive = ("password", "secret", "token", "api_key", "otp", "upload_token_jti")
    if isinstance(data, dict):
        out = {}
        for k, v in data.items():
            if any(s in str(k).lower() for s in sensitive):
                out[k] = "<REDACTED>"
            else:
                out[k] = _redact_audit_payload(v)
        return out
    if isinstance(data, list):
        return [_redact_audit_payload(x) for x in data]
    return data


@portal_router.get("/audit-logs")
async def list_audit_logs(
    event_id: Optional[uuid.UUID] = Query(default=None),
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    is_client = auth.user.user_type not in (UserType.INTERNAL_STAFF, UserType.SUPER_ADMIN)
    query = select(AuditLog, User.full_name).join(User, AuditLog.actor_id == User.id).where(AuditLog.tenant_id == auth.tenant_id)
    if is_client:
        if event_id:
            await verify_event_access(db, auth, event_id, required_delegate_perm="canViewFinance")
            query = query.where(AuditLog.event_id == event_id)
        else:
            if auth.user.user_type == UserType.CLIENT_DELEGATE:
                raise HTTPException(status_code=403, detail="event_id is required for delegate audit log access")
            accessible_ids = await get_accessible_event_ids(db, auth)
            if not accessible_ids:
                return []
            query = query.where(AuditLog.event_id.in_(accessible_ids))
    elif event_id:
        query = query.where(AuditLog.event_id == event_id)
    rows = (await db.execute(query.order_by(AuditLog.created_at.desc()).limit(100))).all()
    return [
        {
            "id": str(r.id),
            "action": r.action,
            "actor_name": actor_name,
            "event_id": str(r.event_id) if r.event_id else None,
            "old_value": _redact_audit_payload(r.old_value) if is_client else r.old_value,
            "new_value": _redact_audit_payload(r.new_value) if is_client else r.new_value,
            "created_at": r.created_at.isoformat(),
        }
        for r, actor_name in rows
    ]


ALLOWED_RECEIPT_EXT = {".jpg", ".jpeg", ".png", ".webp", ".pdf"}
MAX_RECEIPT_BYTES = 8 * 1024 * 1024


async def save_milestone_receipt(
    db: AsyncSession,
    milestone: PaymentMilestone,
    upload: UploadFile,
    payment_method: Optional[str],
    transfer_reference: Optional[str],
    actor_id: Optional[uuid.UUID] = None,
) -> dict:
    """Validate + store a receipt, flag the milestone UNDER_REVIEW and commit."""
    ext = Path(upload.filename or "receipt.jpg").suffix.lower() or ".jpg"
    if ext not in ALLOWED_RECEIPT_EXT:
        raise HTTPException(status_code=400, detail="Unsupported receipt file type")
    data = await upload.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty receipt file")
    if len(data) > MAX_RECEIPT_BYTES:
        raise HTTPException(status_code=413, detail="Receipt file too large (max 8MB)")

    # AUD-SEC-026: Verify receipt magic bytes and derive extension strictly from content.
    detected_ext: Optional[str] = None
    if data[:3] == b"\xff\xd8\xff":
        detected_ext = ".jpg"
    elif data[:8] == b"\x89PNG\r\n\x1a\n":
        detected_ext = ".png"
    elif len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        detected_ext = ".webp"
    elif data[:5] == b"%PDF-":
        detected_ext = ".pdf"
    if not detected_ext:
        raise HTTPException(status_code=400, detail="Invalid or unsupported receipt file content")
    ext = detected_ext

    upload_dir = Path(settings.UPLOAD_DIR) / "receipts"
    os.makedirs(upload_dir, exist_ok=True)
    fname = f"{milestone.id}_{uuid.uuid4().hex[:8]}{ext}"
    (upload_dir / fname).write_bytes(data)

    milestone.receipt_url = f"/api/v1/portal/milestones/{milestone.id}/receipt?file={fname}"
    milestone.status = "UNDER_REVIEW"
    milestone.reviewer_remarks = None
    milestone.upload_token_jti = None
    if payment_method and payment_method.strip():
        milestone.payment_method = payment_method.strip()[:60]
    ref = (transfer_reference or "").strip()[:80]
    if ref and ref not in milestone.title:
        milestone.title = f"{milestone.title} | Ref: {ref}"[:255]
    if actor_id:
        db.add(
            AuditLog(
                tenant_id=milestone.tenant_id,
                actor_id=actor_id,
                action="MILESTONE_RECEIPT_UPLOADED",
                new_value={"milestone_id": str(milestone.id), "transfer_reference": ref or None},
            )
        )
    inv_row = (
        await db.execute(select(Invoice).where(Invoice.id == milestone.invoice_id, Invoice.tenant_id == milestone.tenant_id))
    ).scalar_one_or_none()
    tenant_row = (await db.execute(select(Tenant).where(Tenant.id == milestone.tenant_id))).scalar_one_or_none()
    ev_row = (
        (await db.execute(select(Event).where(Event.id == inv_row.event_id, Event.tenant_id == milestone.tenant_id))).scalar_one_or_none()
        if inv_row
        else None
    )
    if tenant_row:
        await CommsService.notify_tenant_staff(
            db,
            tenant_row,
            title=f"تم رفع إيصال دفع للمراجعة · {ev_row.event_code if ev_row else milestone.title[:30]}",
            content=f"قام العميل برفع إيصال سداد ({milestone.amount_due} {tenant_row.currency}) للمراجعة المحاسبية ({milestone.title[:80]}).",
            category="PAYMENT_PROOF_UPLOADED",
            template_key="PAYMENT_RECEIPT_UPLOADED",
            event_id=inv_row.event_id if inv_row else None,
            roles={StaffRole.OWNER, StaffRole.ADMIN, StaffRole.FINANCE},
            send_whatsapp_alert=True,
            send_email_alert=True,
        )
    else:
        await CommsService.notify_and_whatsapp(
            db,
            milestone.tenant_id,
            title=f"تم رفع إيصال دفع للمراجعة · {milestone.title[:40]}",
            content=f"قام العميل برفع إيصال سداد ({milestone.amount_due}) وهو قيد المراجعة المحاسبية.",
            category="PAYMENT_PROOF_UPLOADED",
            template_key="PAYMENT_RECEIPT_UPLOADED",
            event_id=inv_row.event_id if inv_row else None,
            recipient_user_id=None,
            send_whatsapp=False,
        )
    await db.commit()
    return {
        "status": "UNDER_REVIEW",
        "milestone_id": str(milestone.id),
        "receipt_url": milestone.receipt_url,
        "payment_method": milestone.payment_method,
        "transfer_reference": ref or None,
    }


@portal_router.post("/milestones/{milestone_id}/receipt")
async def upload_milestone_receipt(
    milestone_id: uuid.UUID,
    request: Request,
    receipt: Optional[UploadFile] = File(default=None),
    file: Optional[UploadFile] = File(default=None),
    payment_method: Optional[str] = Form(default=None),
    transfer_reference: Optional[str] = Form(default=None),
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    check_endpoint_rate_limit(request, "milestones.receipt", max_requests=25, window_seconds=60)
    upload = receipt or file
    if upload is None:
        raise HTTPException(status_code=422, detail="receipt file is required")
    idem_key = extract_idempotency_key(request)
    async with IdempotencyGuard(f"portal.receipt:{auth.tenant_id}:{milestone_id}", idem_key) as guard:
        if guard.replayed:
            return guard.cached_response
        milestone = (
            await db.execute(
                select(PaymentMilestone)
                .where(
                    PaymentMilestone.id == milestone_id,
                    PaymentMilestone.tenant_id == auth.tenant_id,
                )
                .with_for_update()
            )
        ).scalar_one_or_none()
        if not milestone:
            raise HTTPException(status_code=404, detail="Milestone not found")
        if milestone.status == "PAID":
            raise HTTPException(status_code=409, detail="This payment milestone has already been verified and settled.")
        inv = (
            await db.execute(select(Invoice).where(Invoice.id == milestone.invoice_id, Invoice.tenant_id == auth.tenant_id))
        ).scalar_one_or_none()
        if inv:
            await verify_event_access(db, auth, inv.event_id, required_delegate_perm="canViewFinance")
        res = await save_milestone_receipt(db, milestone, upload, payment_method, transfer_reference, auth.user.id)
        return await guard.save(res)


@portal_router.get("/milestones/{milestone_id}/receipt")
async def download_milestone_receipt(
    milestone_id: uuid.UUID,
    file: Optional[str] = Query(default=None),
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    milestone = (
        await db.execute(
            select(PaymentMilestone).where(
                PaymentMilestone.id == milestone_id,
                PaymentMilestone.tenant_id == auth.tenant_id,
            )
        )
    ).scalar_one_or_none()
    if not milestone or not milestone.receipt_url:
        raise HTTPException(status_code=404, detail="Receipt not found")

    inv = (
        await db.execute(select(Invoice).where(Invoice.id == milestone.invoice_id, Invoice.tenant_id == auth.tenant_id))
    ).scalar_one_or_none()
    if not inv:
        raise HTTPException(status_code=404, detail="Invoice not found")
    await verify_event_access(db, auth, inv.event_id, required_delegate_perm="canViewFinance")

    upload_dir = (Path(settings.UPLOAD_DIR) / "receipts").resolve()
    target_name = Path(file).name if file else Path(milestone.receipt_url.split("file=")[-1]).name
    if not target_name or not target_name.startswith(f"{milestone.id}_"):
        raise HTTPException(status_code=403, detail="Invalid receipt filename")
    target_path = (upload_dir / target_name).resolve()
    if upload_dir not in target_path.parents or not target_path.is_file():
        raise HTTPException(status_code=404, detail="Receipt file missing on disk")
    return FileResponse(
        target_path,
        filename=target_name,
        content_disposition_type="attachment",
        headers={"X-Content-Type-Options": "nosniff"},
    )


@portal_router.get("/payment-accounts")
async def get_payment_accounts(auth: AuthContext = Depends(get_current_auth), db: AsyncSession = Depends(get_db)):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one()
    methods = await PaymentMethodsService.ensure_tenant_payment_methods(db, tenant)
    await db.commit()
    return [PaymentMethodsService.serialize_tenant_method(m, tenant.name) for m in methods if m.is_active]

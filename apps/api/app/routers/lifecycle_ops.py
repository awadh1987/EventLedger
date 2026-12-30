import secrets
import uuid
from datetime import timedelta
from decimal import Decimal
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import AuthContext, get_current_auth, require_roles, verify_event_access
from app.core.validators import validate_optional_strict_phone
from app.models.accounting import AccountingConfig, DepositStatus, Invoice, JournalEntry
from app.models.base import utcnow
from app.models.events import AuditLog, Event, EventStatus, GatePass
from app.models.events_extensions import DamageInspection, EventContract, EventGuest, InspectionStatus, RsvpStatus
from app.models.tenant import Tenant
from app.models.users import StaffRole, User, UserType
from app.routers.security_ops import compute_pass_validity_state
from app.services.accounting_service import DoubleEntryService
from app.services.comms_service import CommsService

router = APIRouter(prefix="/api/v1", tags=["Tier 2: Contracts, Guests, Receipt Verify & Deposit Vault"])


class SignContractBody(BaseModel):
    signature_name: str = Field(..., min_length=2, max_length=120)


class AddGuestBody(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=120)
    phone: Optional[str] = Field(default=None, max_length=32)
    vip_tier: str = Field(default="STANDARD", max_length=40)
    dietary_notes: Optional[str] = Field(default=None, max_length=2000)
    table_label: Optional[str] = Field(default=None, max_length=80)

    @field_validator("full_name")
    @classmethod
    def _clean_full_name(cls, v: str) -> str:
        s = v.strip()
        if len(s) < 2 or len(s) > 120:
            raise ValueError("الاسم الكامل يجب أن يكون بين 2 و 120 حرفاً | Full name must be 2–120 characters")
        return s

    @field_validator("phone")
    @classmethod
    def _check_phone(cls, v: Optional[str]) -> Optional[str]:
        return validate_optional_strict_phone(v)


class VerifyMilestoneBody(BaseModel):
    payment_method: str = Field(default="KURAIMI_BANK", max_length=60)
    is_security_deposit: bool = False
    reference: str = Field(default="Verified Transfer", max_length=120)


class DamageInspectionBody(BaseModel):
    status: InspectionStatus
    deduction_amount: Decimal = Field(default=Decimal("0.00"), ge=0, allow_inf_nan=False)
    deduction_items: list[dict] = []
    notes: Optional[str] = Field(default=None, max_length=2000)
    amendment_remarks: Optional[str] = Field(default=None, max_length=2000)
    checklist_json: dict = {}
    workflow_action: str = Field(default="FINALIZE", max_length=40)

    @field_validator("deduction_items")
    @classmethod
    def _check_deduction_items(cls, items: list[dict]) -> list[dict]:
        for item in items:
            amt = Decimal(str(item.get("amount", 0)))
            if not amt.is_finite() or amt < 0:
                raise ValueError("مبلغ الخصم يجب أن يكون أكبر من أو يساوي 0 | Deduction amount must be >= 0")
        return items


@router.get("/portal/events/{event_id}/contract")
async def get_event_contract(
    event_id: uuid.UUID,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    await verify_event_access(db, auth, event_id)

    contract = (
        await db.execute(
            select(EventContract).where(
                EventContract.event_id == event_id,
                EventContract.tenant_id == auth.tenant_id,
            )
        )
    ).scalar_one_or_none()
    if not contract:
        raise HTTPException(status_code=404, detail="Contract not found")
    if contract.client_signed_at is not None:
        return {
            "id": str(contract.id),
            "event_id": str(contract.event_id),
            "status": "SIGNED",
            "idempotent": True,
            "contract_number": contract.contract_number,
            "signed_at": contract.client_signed_at.isoformat(),
            "client_signed_at": contract.client_signed_at.isoformat(),
            "client_signature_name": contract.client_signature_name,
            "staff_countersigned_at": contract.staff_countersigned_at.isoformat() if contract.staff_countersigned_at else None,
            "terms_ar": contract.terms_ar,
            "terms_en": contract.terms_en,
            "pdf_url": contract.pdf_url or f"/api/v1/exports/contracts/{contract.event_id}/pdf",
        }

    return {
        "id": str(contract.id),
        "event_id": str(contract.event_id),
        "contract_number": contract.contract_number,
        "status": getattr(contract, "status", "DRAFT") or "DRAFT",
        "terms_ar": contract.terms_ar,
        "terms_en": contract.terms_en,
        "remarks": getattr(contract, "remarks", None),
        "amendment_remarks": getattr(contract, "amendment_remarks", None),
        "ai_metadata_json": getattr(contract, "ai_metadata_json", None),
        "client_signed_at": contract.client_signed_at.isoformat() if contract.client_signed_at else None,
        "client_signature_name": contract.client_signature_name,
        "staff_countersigned_at": contract.staff_countersigned_at.isoformat() if contract.staff_countersigned_at else None,
        "pdf_url": contract.pdf_url or f"/api/v1/exports/contracts/{contract.event_id}/pdf",
    }


@router.post("/portal/events/{event_id}/contract/sign")
async def sign_event_contract(
    event_id: uuid.UUID,
    body: SignContractBody,
    request: Request,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    await verify_event_access(db, auth, event_id, primary_client_only=True)

    contract = (
        await db.execute(
            select(EventContract).where(
                EventContract.event_id == event_id,
                EventContract.tenant_id == auth.tenant_id,
            )
        )
    ).scalar_one_or_none()
    if not contract:
        raise HTTPException(status_code=404, detail="Contract not found")
    if contract.client_signed_at is not None:
        return {
            "id": str(contract.id),
            "event_id": str(contract.event_id),
            "status": "SIGNED",
            "idempotent": True,
            "contract_number": contract.contract_number,
            "signed_at": contract.client_signed_at.isoformat(),
            "client_signed_at": contract.client_signed_at.isoformat(),
            "client_signature_name": contract.client_signature_name,
            "staff_countersigned_at": contract.staff_countersigned_at.isoformat() if contract.staff_countersigned_at else None,
            "terms_ar": contract.terms_ar,
            "terms_en": contract.terms_en,
            "pdf_url": contract.pdf_url or f"/api/v1/exports/contracts/{contract.event_id}/pdf",
        }

    contract.client_signed_at = utcnow()
    contract.client_signature_name = body.signature_name.strip()
    contract.client_signature_ip = request.client.host if request.client else "unknown"
    contract.status = "SIGNED"

    db.add(
        AuditLog(
            tenant_id=auth.tenant_id,
            event_id=event_id,
            actor_id=auth.user.id,
            action="CONTRACT_ESIGNED_BY_CLIENT",
            new_value={"contract_number": contract.contract_number, "signed_by": contract.client_signature_name},
        )
    )
    tenant_row = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
    ev_row = (await db.execute(select(Event).where(Event.id == event_id, Event.tenant_id == auth.tenant_id))).scalar_one_or_none()
    if tenant_row:
        await CommsService.notify_tenant_staff(
            db,
            tenant_row,
            title=f"تم توقيع العقد إلكترونياً · {contract.contract_number}",
            content=f"وقّع العميل {contract.client_signature_name} العقد {contract.contract_number} للفعالية {ev_row.event_code if ev_row else ''}.",
            category="STATUS_UPDATE",
            template_key="CONTRACT_SIGNED",
            event_id=event_id,
            send_whatsapp_alert=True,
            send_email_alert=True,
        )
    else:
        await CommsService.notify_and_whatsapp(
            db,
            auth.tenant_id,
            title=f"تم توقيع العقد إلكترونياً · {contract.contract_number}",
            content=f"وقّع العميل {contract.client_signature_name} العقد {contract.contract_number}.",
            category="STATUS_UPDATE",
            template_key="CONTRACT_SIGNED",
            event_id=event_id,
            recipient_user_id=None,
            send_whatsapp=False,
        )
    client_row = (
        (await db.execute(select(User).where(User.id == ev_row.primary_client_id))).scalar_one_or_none()
        if ev_row
        else None
    )
    if client_row:
        await CommsService.notify_and_whatsapp(
            db,
            auth.tenant_id,
            title=f"تأكيد استلام توقيعك على العقد · {contract.contract_number}",
            content=f"تم تسجيل توقيعك الإلكتروني على العقد {contract.contract_number}. رابط العقد PDF: /api/v1/exports/contracts/{event_id}/pdf",
            category="STATUS_UPDATE",
            template_key="CONTRACT_SIGNED",
            event_id=event_id,
            recipient_user_id=client_row.id,
            recipient_phone=client_row.phone,
            recipient_email=client_row.email,
            send_whatsapp=True,
            send_email=bool(client_row.email),
            locale=client_row.preferred_lang or "ar",
        )
    await db.commit()
    return {
        "status": "SIGNED",
        "contract_number": contract.contract_number,
        "signed_at": contract.client_signed_at.isoformat(),
    }


@router.get("/portal/events/{event_id}/guests")
async def list_event_guests(
    event_id: uuid.UUID,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    await verify_event_access(db, auth, event_id)

    rows = (
        await db.execute(
            select(EventGuest, GatePass)
            .outerjoin(GatePass, EventGuest.gate_pass_id == GatePass.id)
            .where(EventGuest.event_id == event_id, EventGuest.tenant_id == auth.tenant_id)
            .order_by(EventGuest.created_at.desc())
        )
    ).all()
    return [
        {
            "id": str(g.id),
            "full_name": g.full_name,
            "phone": g.phone,
            "vip_tier": g.vip_tier,
            "dietary_notes": g.dietary_notes,
            "table_label": g.table_label,
            "rsvp_status": g.rsvp_status.value,
            "pass_id": str(gp.id) if gp else None,
            "qr_token": gp.qr_token if gp else None,
            "pass_type": gp.pass_type if gp else None,
            "clearance_status": gp.clearance_status if gp else None,
            "valid_from": gp.valid_from.isoformat() if gp else None,
            "valid_until": gp.valid_until.isoformat() if gp else None,
            "entry_allowance": "SINGLE_ENTRY",
            "validity_state": compute_pass_validity_state(gp) if gp else None,
            "is_checked_in": gp.is_checked_in if gp else False,
            "checked_in_at": gp.checked_in_at.isoformat() if (gp and gp.checked_in_at) else None,
            "pdf_url": f"/api/v1/exports/passes/{gp.id}/pdf" if gp else None,
        }
        for g, gp in rows
    ]


@router.post("/portal/events/{event_id}/guests")
async def add_guest_with_qr_pass(
    event_id: uuid.UUID,
    body: AddGuestBody,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    ev = await verify_event_access(db, auth, event_id, required_delegate_perm="canManageGuests")

    qr_token = f"QR-{ev.event_code}-{secrets.token_hex(12).upper()}"
    gate_pass = GatePass(
        tenant_id=auth.tenant_id,
        event_id=ev.id,
        pass_type="VIP_PASS" if body.vip_tier == "VIP" else "GUEST_PASS",
        holder_name=body.full_name.strip(),
        qr_token=qr_token,
        valid_from=ev.start_time - timedelta(hours=2),
        valid_until=ev.end_time + timedelta(hours=2),
    )
    db.add(gate_pass)
    await db.flush()

    guest = EventGuest(
        tenant_id=auth.tenant_id,
        event_id=ev.id,
        full_name=body.full_name.strip(),
        phone=body.phone,
        vip_tier=body.vip_tier,
        dietary_notes=body.dietary_notes,
        table_label=body.table_label,
        rsvp_status=RsvpStatus.CONFIRMED,
        gate_pass_id=gate_pass.id,
    )
    db.add(guest)
    if body.phone and body.phone.strip():
        await CommsService.notify_and_whatsapp(
            db,
            auth.tenant_id,
            title=f"تصريح دخول البوابة · {ev.event_code}",
            content=f"مرحباً {guest.full_name}، تم إصدار تصريح الدخول ({gate_pass.pass_type}) للفعالية {ev.event_code}. رمز QR: {qr_token}",
            category="GATE_PASS",
            template_key="GATE_PASS_ISSUED",
            event_id=ev.id,
            recipient_phone=body.phone.strip(),
            send_whatsapp=True,
            create_in_app=False,
        )
    await db.commit()
    return {
        "guest_id": str(guest.id),
        "pass_id": str(gate_pass.id),
        "qr_token": qr_token,
        "pass_type": gate_pass.pass_type,
        "clearance_status": gate_pass.clearance_status,
        "valid_from": gate_pass.valid_from.isoformat(),
        "valid_until": gate_pass.valid_until.isoformat(),
        "entry_allowance": "SINGLE_ENTRY",
        "validity_state": compute_pass_validity_state(gate_pass),
        "pdf_url": f"/api/v1/exports/passes/{gate_pass.id}/pdf",
    }


@router.patch("/erp/finance/milestones/{milestone_id}/verify")
async def verify_payment_milestone(
    milestone_id: uuid.UUID,
    body: VerifyMilestoneBody,
    auth: AuthContext = Depends(
        require_roles({UserType.INTERNAL_STAFF}, {StaffRole.OWNER, StaffRole.ADMIN, StaffRole.FINANCE})
    ),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    res = await DoubleEntryService.verify_milestone_payment(
        db=db,
        tenant_id=auth.tenant_id,
        user_id=auth.user.id,
        milestone_id=milestone_id,
        payment_method=body.payment_method,
        is_security_deposit=body.is_security_deposit,
        reference=body.reference,
    )
    return res


@router.post("/erp/ops/events/{event_id}/inspection")
async def submit_damage_inspection(
    event_id: uuid.UUID,
    body: DamageInspectionBody,
    auth: AuthContext = Depends(
        require_roles(
            {UserType.INTERNAL_STAFF},
            {StaffRole.OWNER, StaffRole.ADMIN, StaffRole.OPS_MANAGER, StaffRole.FINANCE, StaffRole.SECURITY},
        )
    ),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")

    ev = (
        await db.execute(select(Event).where(Event.id == event_id, Event.tenant_id == auth.tenant_id))
    ).scalar_one_or_none()
    if not ev:
        raise HTTPException(status_code=404, detail="Event not found")

    raw_ded = Decimal(str(body.deduction_amount)).quantize(Decimal("0.01"))
    if raw_ded <= Decimal("0.00") and body.deduction_items:
        item_sum = sum(
            (Decimal(str(it.get("amount", 0) or 0)) for it in body.deduction_items if isinstance(it, dict)),
            Decimal("0.00"),
        )
        deduction = item_sum.quantize(Decimal("0.01"))
    else:
        deduction = raw_ded

    if deduction < Decimal("0.00"):
        raise HTTPException(status_code=400, detail="deduction_amount cannot be negative")

    inv = (
        await db.execute(
            select(Invoice)
            .where(Invoice.event_id == event_id, Invoice.tenant_id == auth.tenant_id)
            .with_for_update()
        )
    ).scalar_one_or_none()

    if inv and body.status == InspectionStatus.DAMAGE_CLAIMED and deduction > Decimal(str(inv.security_deposit_amount)):
        raise HTTPException(
            status_code=400,
            detail="Deduction amount cannot exceed held security deposit amount",
        )

    action_mode = (body.workflow_action or "FINALIZE").strip().upper()
    inspection = (
        await db.execute(
            select(DamageInspection).where(
                DamageInspection.event_id == event_id,
                DamageInspection.tenant_id == auth.tenant_id,
            )
        )
    ).scalar_one_or_none()
    if inspection:
        if inspection.approval_status == "FINALIZED" or (
            inv is not None and inv.deposit_status in {DepositStatus.REFUNDED, DepositStatus.FORFEITED}
        ):
            raise HTTPException(
                status_code=409,
                detail="Finalized damage inspection or settled deposit cannot be modified",
            )
        inspection.inspected_by_id = auth.user.id
        inspection.checklist_json = body.checklist_json
        inspection.deduction_items_json = body.deduction_items
        inspection.deduction_amount = deduction
        inspection.notes = body.notes
        if body.amendment_remarks is not None:
            inspection.amendment_remarks = body.amendment_remarks
        inspection.status = body.status
        inspection.inspected_at = utcnow()
    else:
        inspection = DamageInspection(
            tenant_id=auth.tenant_id,
            event_id=event_id,
            inspected_by_id=auth.user.id,
            checklist_json=body.checklist_json,
            deduction_items_json=body.deduction_items,
            deduction_amount=deduction,
            notes=body.notes,
            amendment_remarks=body.amendment_remarks,
            status=body.status,
            approval_status="FINALIZED" if action_mode == "FINALIZE" else "DRAFT",
        )
        db.add(inspection)

    if action_mode != "FINALIZE":
        if action_mode == "SUBMIT_FOR_CLIENT_REVIEW":
            inspection.approval_status = "PENDING_CLIENT_REVIEW"
        elif action_mode == "RETURN_FOR_AMENDMENT":
            inspection.approval_status = "RETURNED_FOR_AMENDMENT"
        else:
            inspection.approval_status = "DRAFT"
        db.add(
            AuditLog(
                tenant_id=auth.tenant_id,
                event_id=event_id,
                actor_id=auth.user.id,
                action="POST_EVENT_INSPECTION_SAVED",
                new_value={
                    "status": body.status.value,
                    "approval_status": inspection.approval_status,
                    "deduction_amount": float(deduction),
                },
            )
        )
        if action_mode == "SUBMIT_FOR_CLIENT_REVIEW":
            client_rev = (await db.execute(select(User).where(User.id == ev.primary_client_id))).scalar_one_or_none()
            if client_rev:
                await CommsService.notify_and_whatsapp(
                    db,
                    auth.tenant_id,
                    title=f"تقرير فحص ما بعد الفعالية بانتظار مراجعتك · {ev.event_code}",
                    content=f"تم رفع تقرير فحص ما بعد الفعالية {ev.event_code} للمراجعة والاعتماد (إجمالي الخصم المقترح: {deduction:,.2f}).",
                    category="DEPOSIT_INSPECTION",
                    template_key="INSPECTION_COMPLETED",
                    event_id=ev.id,
                    recipient_user_id=client_rev.id,
                    recipient_phone=client_rev.phone,
                    recipient_email=client_rev.email,
                    send_whatsapp=True,
                    send_email=bool(client_rev.email),
                    locale=client_rev.preferred_lang or "ar",
                )
        await db.commit()
        return {
            "status": body.status.value,
            "approval_status": inspection.approval_status,
            "deposit_status": inv.deposit_status.value if inv else None,
            "deduction_amount": float(deduction),
        }

    inspection.approval_status = "FINALIZED"
    if inv:
        if body.status == InspectionStatus.DAMAGE_CLAIMED and deduction > Decimal("0.00"):
            existing_je = (
                await db.execute(
                    select(JournalEntry.id).where(
                        JournalEntry.tenant_id == auth.tenant_id,
                        JournalEntry.idempotency_key == f"DAMAGE_DEDUCT:{event_id}",
                    )
                )
            ).scalar_one_or_none()
            if not existing_je:
                cfg = (
                    await db.execute(select(AccountingConfig).where(AccountingConfig.tenant_id == auth.tenant_id))
                ).scalar_one_or_none()
                if not cfg or not cfg.security_deposit_liab_id:
                    raise HTTPException(status_code=400, detail="AccountingConfig missing security deposit account")
                recovery_acc = cfg.damage_recovery_account_id or cfg.hall_revenue_account_id
                if not recovery_acc:
                    raise HTTPException(status_code=400, detail="AccountingConfig missing damage recovery revenue account")

                await DoubleEntryService.post_balanced_entry(
                    db=db,
                    tenant_id=auth.tenant_id,
                    created_by_id=auth.user.id,
                    reference=f"DMG-{inv.invoice_number}",
                    description=f"Post-event damage deduction for {ev.event_code}",
                    event_id=event_id,
                    is_system_posting=True,
                    idempotency_key=f"DAMAGE_DEDUCT:{event_id}",
                    lines=[
                        {
                            "account_id": cfg.security_deposit_liab_id,
                            "debit": deduction,
                            "credit": Decimal("0.00"),
                            "memo": "Deduct damage claim from security deposit 2100",
                        },
                        {
                            "account_id": recovery_acc,
                            "debit": Decimal("0.00"),
                            "credit": deduction,
                            "memo": "Damage recovery revenue",
                        },
                    ],
                )
            inv.deposit_status = DepositStatus.DEDUCTED
        else:
            inv.deposit_status = (
                DepositStatus.INSPECTION_PASSED if body.status == InspectionStatus.PASSED else DepositStatus.DEDUCTED
            )

    if ev.status != EventStatus.CLOSED:
        ev.status = EventStatus.COMPLETED

    db.add(
        AuditLog(
            tenant_id=auth.tenant_id,
            event_id=event_id,
            actor_id=auth.user.id,
            action="POST_EVENT_DAMAGE_INSPECTION",
            new_value={
                "status": body.status.value,
                "approval_status": "FINALIZED",
                "deduction_amount": float(deduction),
            },
        )
    )
    client = (await db.execute(select(User).where(User.id == ev.primary_client_id))).scalar_one_or_none()
    if client:
        await CommsService.notify_and_whatsapp(
            db,
            auth.tenant_id,
            title=f"اعتماد فحص ما بعد الفعالية · {ev.event_code}",
            content=f"تم اعتماد تقرير الفحص للفعالية {ev.event_code} ({body.status.value}) — إجمالي الخصم: {deduction:,.2f}.",
            category="DEPOSIT_INSPECTION",
            template_key="INSPECTION_COMPLETED",
            event_id=ev.id,
            recipient_user_id=client.id,
            recipient_phone=client.phone,
            recipient_email=client.email,
            send_whatsapp=True,
            send_email=bool(client.email),
            locale=client.preferred_lang or "ar",
        )
    await db.commit()
    return {
        "status": body.status.value,
        "approval_status": inspection.approval_status,
        "deposit_status": inv.deposit_status.value if inv else None,
        "deduction_amount": float(deduction),
    }

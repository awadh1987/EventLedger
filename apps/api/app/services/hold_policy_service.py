"""Tenant Hold Control Panel Policy & Anti-Abuse Validation Service."""
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any, Optional

from fastapi import HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import verify_otp_code_async
from app.models.accounting import Invoice, PaymentMilestone
from app.models.base import utcnow
from app.models.events import Event, EventStatus, HOLD_EVENT_STATUSES, is_hold_status
from app.models.tenant import Tenant
from app.models.users import User


DEFAULT_HOLD_POLICY: dict[str, Any] = {
    "holds_enabled": True,
    "hold_window_hours": 12,
    "max_active_holds_per_client": 3,
    "max_active_holds_per_phone": 3,
    "max_holds_per_ip_per_day": 15,
    "require_phone_otp": False,
    "require_transfer_reference": False,
    "min_deposit_percent": 50.0,
    "auto_release_enabled": True,
}


class HoldPolicyUpdateBody(BaseModel):
    holds_enabled: Optional[bool] = None
    hold_window_hours: Optional[int] = Field(default=None, ge=1, le=24)
    max_active_holds_per_client: Optional[int] = Field(default=None, ge=1, le=20)
    max_active_holds_per_phone: Optional[int] = Field(default=None, ge=1, le=20)
    max_holds_per_ip_per_day: Optional[int] = Field(default=None, ge=1, le=100)
    require_phone_otp: Optional[bool] = None
    require_transfer_reference: Optional[bool] = None
    min_deposit_percent: Optional[float] = Field(default=None, ge=10.0, le=100.0, allow_inf_nan=False)
    auto_release_enabled: Optional[bool] = None


class HoldPolicyService:
    @staticmethod
    def get_policy(tenant: Optional[Tenant]) -> dict[str, Any]:
        policy = dict(DEFAULT_HOLD_POLICY)
        if not tenant:
            return policy
        s = tenant.settings or {}
        if "holdExpiryHours" in s and s["holdExpiryHours"] is not None:
            try:
                raw_h = int(s["holdExpiryHours"])
                policy["hold_window_hours"] = max(1, min(24, raw_h))
            except (TypeError, ValueError):
                pass
        stored = s.get("hold_policy")
        if isinstance(stored, dict):
            if "holds_enabled" in stored:
                policy["holds_enabled"] = bool(stored["holds_enabled"])
            if "hold_window_hours" in stored and stored["hold_window_hours"] is not None:
                policy["hold_window_hours"] = max(1, min(24, int(stored["hold_window_hours"])))
            if "max_active_holds_per_client" in stored and stored["max_active_holds_per_client"] is not None:
                policy["max_active_holds_per_client"] = max(1, min(20, int(stored["max_active_holds_per_client"])))
            if "max_active_holds_per_phone" in stored and stored["max_active_holds_per_phone"] is not None:
                policy["max_active_holds_per_phone"] = max(1, min(20, int(stored["max_active_holds_per_phone"])))
            if "max_holds_per_ip_per_day" in stored and stored["max_holds_per_ip_per_day"] is not None:
                policy["max_holds_per_ip_per_day"] = max(1, min(100, int(stored["max_holds_per_ip_per_day"])))
            if "require_phone_otp" in stored:
                policy["require_phone_otp"] = bool(stored["require_phone_otp"])
            if "require_transfer_reference" in stored:
                policy["require_transfer_reference"] = bool(stored["require_transfer_reference"])
            if "min_deposit_percent" in stored and stored["min_deposit_percent"] is not None:
                policy["min_deposit_percent"] = max(10.0, min(100.0, float(stored["min_deposit_percent"])))
            if "auto_release_enabled" in stored:
                policy["auto_release_enabled"] = bool(stored["auto_release_enabled"])
        return policy

    @staticmethod
    def save_policy(tenant: Tenant, body: HoldPolicyUpdateBody) -> dict[str, Any]:
        current = HoldPolicyService.get_policy(tenant)
        updates = body.model_dump(exclude_none=True)
        merged = {**current, **updates}
        merged["hold_window_hours"] = max(1, min(24, int(merged["hold_window_hours"])))
        s = dict(tenant.settings or {})
        s["hold_policy"] = merged
        s["holdExpiryHours"] = merged["hold_window_hours"]
        tenant.settings = s
        return merged

    @staticmethod
    def compute_hold_expires_at(tenant: Optional[Tenant], base_time: Optional[datetime] = None) -> datetime:
        policy = HoldPolicyService.get_policy(tenant)
        anchor = base_time or utcnow()
        return anchor + timedelta(hours=int(policy["hold_window_hours"]))

    @staticmethod
    def is_hold_expired_unpaid(
        ev: Event,
        tenant: Optional[Tenant],
        *,
        paid_amount: Optional[Decimal] = None,
        now: Optional[datetime] = None,
    ) -> bool:
        if not is_hold_status(ev.status):
            return False
        if paid_amount is not None and paid_amount > Decimal("0.00"):
            return False
        policy = HoldPolicyService.get_policy(tenant)
        if not policy.get("auto_release_enabled", True):
            return False
        deadline = getattr(ev, "hold_expires_at", None) or (
            ev.created_at + timedelta(hours=int(policy["hold_window_hours"]))
        )
        return (now or utcnow()) >= deadline

    @staticmethod
    async def normalize_legacy_hold_records(db: AsyncSession) -> int:
        """Convert legacy HOLD_48H rows in the events table to HOLD_12H safely."""
        legacy_rows = (
            await db.execute(select(Event).where(Event.status == EventStatus.HOLD_48H))
        ).scalars().all()
        if not legacy_rows:
            return 0
        updated = 0
        for ev in legacy_rows:
            ev.status = EventStatus.HOLD_12H
            if ev.hold_expires_at is None:
                ev.hold_expires_at = ev.created_at + timedelta(hours=int(DEFAULT_HOLD_POLICY["hold_window_hours"]))
            updated += 1
        await db.flush()
        return updated

    @staticmethod
    async def validate_public_hold_creation(
        db: AsyncSession,
        tenant: Tenant,
        *,
        payment_mode: str,
        transfer_reference: Optional[str],
        client_phone: str,
        client_ip: Optional[str],
        client_user_id: Optional[Any],
        hold_otp_code: Optional[str],
        is_staff_actor: bool = False,
    ) -> dict[str, Any]:
        policy = HoldPolicyService.get_policy(tenant)
        now = utcnow()
        clean_mode = (payment_mode or "HOLD_12H").strip().upper()
        is_hold_mode = clean_mode in ("HOLD_12H", "HOLD_48H", "HOLD_WINDOW", "HOLD")

        if is_hold_mode and not policy["holds_enabled"]:
            raise HTTPException(
                status_code=403,
                detail={
                    "code": "TEMPORARY_HOLDS_DISABLED",
                    "message": (
                        "تم إيقاف الحجوزات المؤقتة غير المدفوعة من قبل إدارة المنشأة. يرجى إتمام السداد الفوري أو التواصل مع الإدارة. | "
                        "Temporary unpaid holds are disabled by this venue's administration. Payment proof or immediate confirmation is required."
                    ),
                },
            )

        if policy["require_transfer_reference"] and not (transfer_reference and transfer_reference.strip()):
            raise HTTPException(
                status_code=422,
                detail={
                    "code": "TRANSFER_REFERENCE_REQUIRED",
                    "message": "Transfer reference is required by venue hold policy",
                },
            )

        if not is_staff_actor and is_hold_mode:
            if policy["require_phone_otp"]:
                if not hold_otp_code or not hold_otp_code.strip():
                    raise HTTPException(
                        status_code=403,
                        detail={
                            "code": "HOLD_OTP_REQUIRED",
                            "message": "Phone OTP verification is required before creating a temporary hold",
                        },
                    )
                otp_ok = await verify_otp_code_async(
                    client_phone.strip(),
                    hold_otp_code.strip(),
                    tenant_scope=f"hold:{tenant.id}",
                )
                if not otp_ok:
                    raise HTTPException(
                        status_code=403,
                        detail={
                            "code": "HOLD_OTP_INVALID",
                            "message": "Invalid or expired hold verification OTP code",
                        },
                    )

            # Active unpaid non-expired hold filter
            active_hold_filter = or_(Event.hold_expires_at.is_(None), Event.hold_expires_at > now)

            if client_user_id is not None:
                client_holds = (
                    await db.execute(
                        select(func.count(Event.id)).where(
                            Event.tenant_id == tenant.id,
                            Event.primary_client_id == client_user_id,
                            Event.status.in_(HOLD_EVENT_STATUSES),
                            active_hold_filter,
                        )
                    )
                ).scalar_one()
                if int(client_holds) >= int(policy["max_active_holds_per_client"]):
                    raise HTTPException(
                        status_code=429,
                        detail={
                            "code": "CLIENT_ACTIVE_HOLD_LIMIT_REACHED",
                            "limit": int(policy["max_active_holds_per_client"]),
                            "message": "Active temporary hold limit reached for this client account",
                        },
                    )

            phone_holds = (
                await db.execute(
                    select(func.count(Event.id))
                    .join(User, Event.primary_client_id == User.id)
                    .where(
                        Event.tenant_id == tenant.id,
                        User.phone == client_phone.strip(),
                        Event.status.in_(HOLD_EVENT_STATUSES),
                        active_hold_filter,
                    )
                )
            ).scalar_one()
            if int(phone_holds) >= int(policy["max_active_holds_per_phone"]):
                raise HTTPException(
                    status_code=429,
                    detail={
                        "code": "PHONE_ACTIVE_HOLD_LIMIT_REACHED",
                        "limit": int(policy["max_active_holds_per_phone"]),
                        "message": "Active temporary hold limit reached for this phone number",
                    },
                )

            if client_ip and client_ip != "local":
                since = now - timedelta(hours=24)
                ip_holds = (
                    await db.execute(
                        select(func.count(Event.id)).where(
                            Event.tenant_id == tenant.id,
                            Event.client_ip == client_ip,
                            Event.status.in_(HOLD_EVENT_STATUSES),
                            Event.created_at >= since,
                        )
                    )
                ).scalar_one()
                if int(ip_holds) >= int(policy["max_holds_per_ip_per_day"]):
                    raise HTTPException(
                        status_code=429,
                        detail={
                            "code": "IP_DAILY_HOLD_LIMIT_REACHED",
                            "limit": int(policy["max_holds_per_ip_per_day"]),
                            "message": "Daily temporary hold limit exceeded from your network address",
                        },
                    )

        return policy


async def filter_active_blocking_events(
    db: AsyncSession,
    tenant: Optional[Tenant],
    events: list[Event],
) -> list[Event]:
    """Exclude unpaid expired provisional hold events even if background sweep hasn't run yet."""
    if not events:
        return []
    hold_ids = [ev.id for ev in events if is_hold_status(ev.status)]
    paid_by_event: dict[Any, Decimal] = {}
    if hold_ids:
        ms_rows = (
            await db.execute(
                select(Invoice.event_id, PaymentMilestone.paid_amount, PaymentMilestone.status)
                .join(PaymentMilestone, PaymentMilestone.invoice_id == Invoice.id)
                .where(Invoice.event_id.in_(hold_ids))
            )
        ).all()
        for ev_id, paid_amt, ms_status in ms_rows:
            if (ms_status or "").upper() in {"PAID", "UNDER_REVIEW", "VERIFIED"}:
                paid_by_event[ev_id] = max(paid_by_event.get(ev_id, Decimal("0.00")), Decimal("1.00"))
            paid_by_event[ev_id] = paid_by_event.get(ev_id, Decimal("0.00")) + Decimal(str(paid_amt or 0))
    now = utcnow()
    kept: list[Event] = []
    for ev in events:
        if is_hold_status(ev.status) and HoldPolicyService.is_hold_expired_unpaid(
            ev, tenant, paid_amount=paid_by_event.get(ev.id, Decimal("0.00")), now=now
        ):
            continue
        kept.append(ev)
    return kept

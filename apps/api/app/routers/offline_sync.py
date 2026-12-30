from datetime import datetime, timedelta
import hashlib
import hmac
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import AuthContext, require_roles
from app.models.base import utcnow
from app.models.events import AuditLog, Event, GatePass, normalize_event_status_value
from app.models.tenant import Tenant
from app.models.users import StaffRole, UserType
from app.models.venue import Hall
from app.services.entitlement_service import require_feature

router = APIRouter(prefix="/api/v1", tags=["Security Gate & Offline Sync"])

_GATE_SYNC_ROLES = {StaffRole.OWNER, StaffRole.ADMIN, StaffRole.OPS_MANAGER, StaffRole.SECURITY}
_CLOCK_SKEW_TOLERANCE = timedelta(minutes=15)


class GateCheckInBody(BaseModel):
    qr_token: str = Field(..., min_length=1, max_length=128)


class OfflineMutationItem(BaseModel):
    mutation_id: str = Field(..., min_length=1, max_length=128)
    action_type: str = Field(..., min_length=1, max_length=64)
    payload: dict
    recorded_at: datetime


class BatchSyncRequest(BaseModel):
    device_id: str = Field(..., min_length=1, max_length=64)
    mutations: list[OfflineMutationItem] = Field(..., max_length=200)
    device_signature: Optional[str] = Field(default=None, max_length=128)


@router.post("/gate/check-in")
async def gate_check_in(
    body: GateCheckInBody,
    auth: AuthContext = Depends(require_roles({UserType.INTERNAL_STAFF}, _GATE_SYNC_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    token = body.qr_token.strip()
    gp = (
        await db.execute(
            select(GatePass)
            .where(GatePass.qr_token == token, GatePass.tenant_id == auth.tenant_id)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if not gp:
        return {"result": "INVALID", "holder_name": "", "pass_type": "", "event_code": "", "checked_in_at": None}

    ev = (await db.execute(select(Event).where(Event.id == gp.event_id, Event.tenant_id == auth.tenant_id))).scalar_one_or_none()
    if (gp.clearance_status or "APPROVED") != "APPROVED":
        return {
            "result": f"CLEARANCE_{gp.clearance_status}",
            "holder_name": gp.holder_name,
            "pass_type": gp.pass_type,
            "event_code": ev.event_code if ev else "",
            "remarks": gp.remarks,
            "checked_in_at": None,
        }
    now = utcnow()
    if gp.is_checked_in:
        return {
            "result": "ALREADY_CHECKED_IN",
            "holder_name": gp.holder_name,
            "pass_type": gp.pass_type,
            "event_code": ev.event_code if ev else "",
            "checked_in_at": gp.checked_in_at.isoformat() if gp.checked_in_at else None,
        }
    if now > gp.valid_until:
        return {
            "result": "EXPIRED",
            "holder_name": gp.holder_name,
            "pass_type": gp.pass_type,
            "event_code": ev.event_code if ev else "",
            "valid_from": gp.valid_from.isoformat(),
            "valid_until": gp.valid_until.isoformat(),
            "checked_in_at": None,
        }
    if now < gp.valid_from:
        return {
            "result": "NOT_YET_VALID",
            "holder_name": gp.holder_name,
            "pass_type": gp.pass_type,
            "event_code": ev.event_code if ev else "",
            "valid_from": gp.valid_from.isoformat(),
            "valid_until": gp.valid_until.isoformat(),
            "checked_in_at": None,
        }

    gp.is_checked_in = True
    gp.checked_in_at = now
    await db.commit()
    return {
        "result": "ADMITTED",
        "holder_name": gp.holder_name,
        "pass_type": gp.pass_type,
        "event_code": ev.event_code if ev else "",
        "checked_in_at": now.isoformat(),
    }


@router.get("/sync/manifest")
async def get_offline_manifest(
    days_ahead: int = Query(default=60, ge=1, le=365),
    # AUD-BIZ-007: Restrict offline pass manifest strictly to gate/ops roles.
    auth: AuthContext = Depends(require_roles({UserType.INTERNAL_STAFF}, _GATE_SYNC_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")
    require_feature(tenant, "offline_gate_sync")
    window_start = utcnow() - timedelta(hours=6)
    window_end = utcnow() + timedelta(days=days_ahead)
    events = (
        await db.execute(
            select(Event).where(
                Event.tenant_id == auth.tenant_id,
                Event.start_time >= window_start,
                Event.start_time <= window_end,
            )
        )
    ).scalars().all()
    event_ids = [e.id for e in events]
    ev_by_id = {e.id: e for e in events}
    halls_by_id = {
        h.id: h
        for h in (
            await db.execute(select(Hall).where(Hall.tenant_id == auth.tenant_id))
        ).scalars().all()
    }
    passes = (
        (
            await db.execute(
                select(GatePass).where(GatePass.tenant_id == auth.tenant_id, GatePass.event_id.in_(event_ids))
            )
        )
        .scalars()
        .all()
        if event_ids
        else []
    )
    return {
        "tenant_id": str(auth.tenant_id),
        "synced_at": utcnow().isoformat(),
        "events": [
            {
                "id": str(e.id),
                "event_code": e.event_code,
                "title": e.title,
                "status": normalize_event_status_value(e.status),
                "hall_id": str(e.hall_id) if e.hall_id else None,
                "hall_name": halls_by_id[e.hall_id].name if e.hall_id in halls_by_id else None,
                "hall_name_ar": halls_by_id[e.hall_id].name_ar if e.hall_id in halls_by_id else None,
                "start_time": e.start_time.isoformat(),
                "end_time": e.end_time.isoformat(),
                "guest_count": e.guest_count,
            }
            for e in events
        ],
        "gate_passes": [
            {
                "id": str(p.id),
                "event_id": str(p.event_id),
                "event_code": ev_by_id[p.event_id].event_code if p.event_id in ev_by_id else "",
                "event_title": ev_by_id[p.event_id].title if p.event_id in ev_by_id else None,
                "hall_id": str(ev_by_id[p.event_id].hall_id) if (p.event_id in ev_by_id and ev_by_id[p.event_id].hall_id) else None,
                "hall_name": (
                    halls_by_id[ev_by_id[p.event_id].hall_id].name
                    if (p.event_id in ev_by_id and ev_by_id[p.event_id].hall_id in halls_by_id)
                    else None
                ),
                "hall_name_ar": (
                    halls_by_id[ev_by_id[p.event_id].hall_id].name_ar
                    if (p.event_id in ev_by_id and ev_by_id[p.event_id].hall_id in halls_by_id)
                    else None
                ),
                "qr_token": p.qr_token,
                "holder_name": p.holder_name,
                "organization": p.organization,
                "vehicle_plate": p.vehicle_plate,
                "pass_type": p.pass_type,
                "vip_tier": "VIP" if "VIP" in (p.pass_type or "").upper() else (p.clearance_category or "GUEST"),
                "clearance_category": p.clearance_category,
                "clearance_status": p.clearance_status,
                "valid_from": p.valid_from.isoformat(),
                "valid_until": p.valid_until.isoformat(),
                "is_checked_in": p.is_checked_in,
                "checked_in_at": p.checked_in_at.isoformat() if p.checked_in_at else None,
            }
            for p in passes
        ],
    }


@router.post("/sync/batch")
async def process_offline_batch(
    body: BatchSyncRequest,
    x_device_signature: Optional[str] = Header(default=None, alias="X-Device-Signature"),
    auth: AuthContext = Depends(require_roles({UserType.INTERNAL_STAFF}, _GATE_SYNC_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")
    require_feature(tenant, "offline_gate_sync")

    # AUD-BIZ-007: Optional tenant-configured HMAC-SHA256 verification for offline devices.
    hmac_secret = str((tenant.settings or {}).get("offline_sync_hmac_secret") or "").strip()
    if hmac_secret:
        provided_sig = (x_device_signature or body.device_signature or "").strip()
        first_mid = body.mutations[0].mutation_id if body.mutations else ""
        signed_msg = f"{body.device_id}:{len(body.mutations)}:{first_mid}".encode("utf-8")
        expected_sig = hmac.new(hmac_secret.encode("utf-8"), signed_msg, hashlib.sha256).hexdigest()
        if not provided_sig or not hmac.compare_digest(provided_sig.lower(), expected_sig.lower()):
            raise HTTPException(status_code=401, detail="Invalid offline device HMAC signature")

    sec_acts = auth.permissions.get("security") if "security" in auth.permissions else None
    has_gate_perm = auth.staff_role == StaffRole.OWNER or (
        ("edit" in sec_acts or "approve" in sec_acts)
        if sec_acts is not None
        else (auth.staff_role in _GATE_SYNC_ROLES)
    )

    # Preload recent offline sync mutation_ids for replay deduplication
    existing_logs = (
        await db.execute(
            select(AuditLog.new_value)
            .where(
                AuditLog.tenant_id == auth.tenant_id,
                AuditLog.action == "GATE_OFFLINE_SYNC_CHECKIN",
            )
            .order_by(AuditLog.created_at.desc())
            .limit(2000)
        )
    ).scalars().all()
    seen_keys: set[tuple[str, str]] = set()
    for nv in existing_logs:
        if isinstance(nv, dict) and nv.get("device_id") and nv.get("mutation_id"):
            seen_keys.add((str(nv["device_id"])[:64], str(nv["mutation_id"])[:64]))

    now = utcnow()
    processed_ids: list[str] = []
    results: list[dict] = []
    for item in body.mutations:
        dedup_key = (body.device_id[:64], item.mutation_id[:64])
        if dedup_key in seen_keys:
            processed_ids.append(item.mutation_id)
            results.append({"mutation_id": item.mutation_id, "result": "DUPLICATE_IGNORED"})
            continue

        res_status = "IGNORED"
        if item.action_type == "GATE_QR_CHECKIN":
            if not has_gate_perm:
                raise HTTPException(status_code=403, detail="Insufficient security gate permissions for batch check-in")
            token = str((item.payload or {}).get("qr_token", "")).strip()
            if token:
                gp = (
                    await db.execute(
                        select(GatePass)
                        .where(GatePass.qr_token == token, GatePass.tenant_id == auth.tenant_id)
                        .with_for_update()
                    )
                ).scalar_one_or_none()
                recorded = item.recorded_at.replace(tzinfo=None) if item.recorded_at.tzinfo else item.recorded_at
                if not gp:
                    res_status = "INVALID"
                elif (gp.clearance_status or "APPROVED") != "APPROVED":
                    res_status = f"CLEARANCE_{gp.clearance_status}"
                elif gp.is_checked_in:
                    res_status = "ALREADY_CHECKED_IN"
                elif recorded > now + _CLOCK_SKEW_TOLERANCE:
                    res_status = "INVALID_TIMESTAMP"
                elif recorded > gp.valid_until + _CLOCK_SKEW_TOLERANCE:
                    res_status = "EXPIRED"
                elif recorded < gp.valid_from - _CLOCK_SKEW_TOLERANCE:
                    res_status = "NOT_YET_VALID"
                else:
                    gp.is_checked_in = True
                    gp.checked_in_at = recorded
                    db.add(
                        AuditLog(
                            tenant_id=auth.tenant_id,
                            event_id=gp.event_id,
                            actor_id=auth.user.id,
                            action="GATE_OFFLINE_SYNC_CHECKIN",
                            old_value={"is_checked_in": False},
                            new_value={
                                "pass_id": str(gp.id),
                                "device_id": dedup_key[0],
                                "mutation_id": dedup_key[1],
                                "checked_in_at": recorded.isoformat(),
                            },
                        )
                    )
                    seen_keys.add(dedup_key)
                    res_status = "ADMITTED"
        processed_ids.append(item.mutation_id)
        results.append({"mutation_id": item.mutation_id, "result": res_status})
    await db.commit()
    return {
        "status": "SYNCED",
        "device_id": body.device_id,
        "processed_count": len(processed_ids),
        "processed_ids": processed_ids,
        "results": results,
    }

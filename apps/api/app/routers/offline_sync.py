from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import AuthContext, require_roles
from app.models.base import utcnow
from app.models.events import AuditLog, Event, GatePass, normalize_event_status_value
from app.models.tenant import Tenant
from app.models.users import StaffRole, UserType
from app.models.venue import Hall
from app.services.entitlement_service import enforce_tenant_active_for_mutation, require_feature

router = APIRouter(prefix="/api/v1", tags=["Security Gate & Offline Sync"])


class GateCheckInBody(BaseModel):
    qr_token: str


class OfflineMutationItem(BaseModel):
    mutation_id: str
    action_type: str
    payload: dict
    recorded_at: datetime


class BatchSyncRequest(BaseModel):
    device_id: str
    mutations: list[OfflineMutationItem]


@router.post("/gate/check-in")
async def gate_check_in(
    body: GateCheckInBody,
    auth: AuthContext = Depends(
        require_roles({UserType.INTERNAL_STAFF}, {StaffRole.OWNER, StaffRole.ADMIN, StaffRole.OPS_MANAGER, StaffRole.SECURITY})
    ),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    token = body.qr_token.strip()
    gp = (
        await db.execute(select(GatePass).where(GatePass.qr_token == token, GatePass.tenant_id == auth.tenant_id))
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
    auth: AuthContext = Depends(require_roles({UserType.INTERNAL_STAFF})),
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
    auth: AuthContext = Depends(require_roles({UserType.INTERNAL_STAFF})),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")
    require_feature(tenant, "offline_gate_sync")

    sec_acts = auth.permissions.get("security") if "security" in auth.permissions else None
    has_gate_perm = auth.staff_role == StaffRole.OWNER or (
        ("edit" in sec_acts or "approve" in sec_acts)
        if sec_acts is not None
        else (auth.staff_role in {StaffRole.OWNER, StaffRole.ADMIN, StaffRole.OPS_MANAGER, StaffRole.SECURITY})
    )

    processed_ids: list[str] = []
    results: list[dict] = []
    for item in body.mutations:
        res_status = "IGNORED"
        if item.action_type == "GATE_QR_CHECKIN":
            if not has_gate_perm:
                raise HTTPException(status_code=403, detail="Insufficient security gate permissions for batch check-in")
            token = str((item.payload or {}).get("qr_token", "")).strip()
            if token:
                gp = (
                    await db.execute(
                        select(GatePass).where(GatePass.qr_token == token, GatePass.tenant_id == auth.tenant_id)
                    )
                ).scalar_one_or_none()
                if not gp:
                    res_status = "INVALID"
                elif (gp.clearance_status or "APPROVED") != "APPROVED":
                    res_status = f"CLEARANCE_{gp.clearance_status}"
                elif gp.is_checked_in:
                    res_status = "ALREADY_CHECKED_IN"
                else:
                    recorded = item.recorded_at.replace(tzinfo=None) if item.recorded_at.tzinfo else item.recorded_at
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
                                "device_id": body.device_id[:64],
                                "mutation_id": item.mutation_id[:64],
                                "checked_in_at": recorded.isoformat(),
                            },
                        )
                    )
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

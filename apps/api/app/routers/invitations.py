"""Wedding Invitation & Editorial RSVP integration router (/api/v1/invitations/*).

Strictly multi-tenant: every database query filters by resolved Tenant.id, cross-tenant
event references return 404, public mutating endpoints are rate-limited, and PII roster /
door check-in / guestbook deletion endpoints require JWT authentication + event access.
"""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db
from app.core.security import AuthContext, check_endpoint_rate_limit, get_current_auth, verify_event_access
from app.core.tenant_middleware import resolve_active_tenant_by_slug
from app.models.events import AuditLog, Event, GatePass
from app.models.events_extensions import EventGuest, RsvpStatus
from app.models.invitations import InvitationGuestbookEntry, InvitationRegistryItem
from app.models.tenant import Tenant, TenantBranding
from app.models.users import StaffRole, UserType
from app.models.venue import Hall

_INVITATION_MANAGE_ROLES = frozenset(
    {StaffRole.OWNER, StaffRole.ADMIN, StaffRole.OPS_MANAGER, StaffRole.SECURITY}
)


def _check_invitation_staff_role(auth: AuthContext) -> None:
    if auth.user.user_type == UserType.INTERNAL_STAFF:
        has_perm = "edit" in (auth.permissions.get("events") or []) or "manage" in (auth.permissions.get("guests") or [])
        if auth.staff_role not in _INVITATION_MANAGE_ROLES and not has_perm:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Insufficient role permissions to manage wedding invitation guests.",
            )

router = APIRouter(prefix="/api/v1/invitations", tags=["Wedding Invitations"])

_SAFE_ID_RE = re.compile(r"^[a-zA-Z0-9._-]{1,80}$")
_EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
_ALLOWED_DIETARY = frozenset(
    {"halal", "vegetarian", "vegan", "gluten-free", "nut-allergy", "dairy-free"}
)
_ALLOWED_SEALS = frozenset({"olive", "lemon", "rings"})
_ALLOWED_CATEGORIES = frozenset({"Tableware", "Kitchen", "Linen & Home", "Honeymoon"})
_ALLOWED_MOTIFS = frozenset(
    {"plate", "carafe", "espresso", "linen", "oliveoil", "boat", "vase", "pan", "glasses", "blanket"}
)
_DEFAULT_CATALOG_KEYS = frozenset(
    {
        "gift-sanaa-dallah",
        "gift-sidr-honey-set",
        "gift-harad-cookware",
        "gift-zabid-linen",
        "gift-silver-mabkhara",
        "gift-socotra-honeymoon",
        "gift-qamariyah-lantern",
        "gift-haraz-roaster",
        "gift-bakhoor-chest",
        "gift-shibam-throw",
    }
)
_MAX_REGISTRY_ITEMS_PER_EVENT = 100


def _hash_manage_token(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _compute_registry_manage_token(
    tenant_id: uuid.UUID,
    event_id: uuid.UUID,
    item_key: str,
    reserved_by: str,
    reserved_at: str,
) -> str:
    msg = f"{tenant_id}:{event_id}:{item_key}:{reserved_by}:{reserved_at}".encode("utf-8")
    return hmac.new(settings.JWT_SECRET.encode("utf-8"), msg, hashlib.sha256).hexdigest()


def _sanitize_image_url(value: Any) -> Optional[str]:
    if value is None or value == "":
        return None
    if not isinstance(value, str):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid image URL.")
    s = value.strip()
    if not s:
        return None
    if len(s) > 500:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Image URL is too long.")
    lower = s.lower()
    if lower.startswith("https://") or lower.startswith("/media/") or lower.startswith("/invitations/images/"):
        if any(ch in s for ch in ("\r", "\n", '"', "'", "<", ">")):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid characters in image URL.")
        return s
    raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unsupported image URL scheme.")


async def _has_event_auth(request: Request, db: AsyncSession, event_id: uuid.UUID) -> bool:
    auth_header = (request.headers.get("authorization") or "").strip()
    if not auth_header.lower().startswith("bearer "):
        return False
    token = auth_header[7:].strip()
    if not token:
        return False
    try:
        creds = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)
        auth = await get_current_auth(request, creds, db)
        await verify_event_access(db, auth, event_id)
        return True
    except HTTPException:
        return False


def _sanitize_id(value: Any, max_len: int = 80) -> str:
    if not isinstance(value, str):
        return ""
    s = value.strip()
    if not s or len(s) > max_len or not _SAFE_ID_RE.match(s):
        return ""
    return s


def _sanitize_text(value: Any, max_len: int) -> str:
    if not isinstance(value, str):
        return ""
    return value.strip()[:max_len]


def _generate_pass_code(name: str = "", email: str = "") -> str:
    year = datetime.now(timezone.utc).year
    return f"EL-{year}-{secrets.token_hex(4).upper()}"


def _extract_body_ctx(body: dict[str, Any], request: Request) -> tuple[str, str, str]:
    tenant_slug = (
        _sanitize_id(body.get("tenant"))
        or _sanitize_id(request.query_params.get("tenant"))
        or _sanitize_id(request.headers.get("x-eventledger-tenant"))
        or _sanitize_id(request.headers.get("x-tenant-slug"))
    )
    event_ref = (
        _sanitize_id(body.get("eventId"))
        or _sanitize_id(request.query_params.get("eventId"))
        or _sanitize_id(request.query_params.get("event"))
        or _sanitize_id(request.headers.get("x-eventledger-event-id"))
    )
    invite_token = (
        _sanitize_id(body.get("inviteToken"))
        or _sanitize_id(request.query_params.get("invite"))
        or _sanitize_id(request.query_params.get("token"))
    )
    return tenant_slug.lower(), event_ref, invite_token


async def _resolve_tenant_and_event(
    request: Request,
    db: AsyncSession,
    *,
    tenant_slug: Optional[str] = None,
    event_ref: Optional[str] = None,
    require_event: bool = False,
) -> tuple[Optional[Tenant], Optional[Event]]:
    tenant: Optional[Tenant] = getattr(getattr(request, "state", None), "tenant", None)
    clean_slug = _sanitize_id(tenant_slug or "").lower()
    if tenant is None and clean_slug:
        tenant = await resolve_active_tenant_by_slug(db, clean_slug)
    elif tenant is not None and clean_slug and tenant.slug.lower() != clean_slug:
        # Never allow mismatched host/header vs requested tenant slug to leak data
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tenant context mismatch.")

    clean_event = _sanitize_id(event_ref or "")
    event: Optional[Event] = None
    if clean_event:
        if tenant is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Event not found.")
        parsed_uuid: Optional[uuid.UUID] = None
        try:
            parsed_uuid = uuid.UUID(clean_event)
        except ValueError:
            parsed_uuid = None

        if parsed_uuid is not None:
            stmt = select(Event).where(
                Event.tenant_id == tenant.id,
                or_(Event.id == parsed_uuid, Event.event_code == clean_event),
            )
        else:
            stmt = select(Event).where(
                Event.tenant_id == tenant.id,
                Event.event_code == clean_event,
            )
        event = (await db.execute(stmt)).scalar_one_or_none()
        if event is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Event not found.")
    elif require_event:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="eventId is required.")

    return tenant, event


def _serialize_registry_item(item: InvitationRegistryItem) -> dict[str, Any]:
    return {
        "id": item.item_key,
        "dbId": str(item.id),
        "title": item.title,
        "titleAr": item.title_ar or item.title,
        "maker": item.maker,
        "makerAr": item.maker_ar or item.maker,
        "category": item.category if item.category in _ALLOWED_CATEGORIES else "Tableware",
        "price": float(item.price or Decimal("0.00")),
        "note": item.note,
        "noteAr": item.note_ar or item.note,
        "image": item.image_url or None,
        "svgMotif": item.svg_motif if item.svg_motif in _ALLOWED_MOTIFS else "plate",
        "reservedBy": item.reserved_by,
        "reservedAt": item.reserved_at,
        "reservedNote": item.reserved_note or None,
    }


def _serialize_guestbook_entry(entry: InvitationGuestbookEntry) -> dict[str, Any]:
    return {
        "id": entry.entry_key,
        "dbId": str(entry.id),
        "name": entry.name,
        "relation": entry.relation,
        "message": entry.message,
        "seal": entry.seal if entry.seal in _ALLOWED_SEALS else "olive",
        "createdAt": entry.created_date,
        "isSeed": bool(entry.is_seed),
    }


def _serialize_rsvp_record(guest: EventGuest, gate_pass: Optional[GatePass]) -> dict[str, Any]:
    meta = guest.invitation_meta_json if isinstance(guest.invitation_meta_json, dict) else {}
    choice = "decline" if guest.rsvp_status == RsvpStatus.DECLINED else "accept"
    travel = meta.get("travel") if isinstance(meta.get("travel"), dict) else {}
    dietary = meta.get("dietaryRequirements") if isinstance(meta.get("dietaryRequirements"), list) else []
    events = meta.get("events") if isinstance(meta.get("events"), list) else []
    pass_code = guest.pass_code or (gate_pass.qr_token if gate_pass else f"EL-G-{str(guest.id)[:8].upper()}")

    return {
        "id": str(guest.id),
        "eventId": str(guest.event_id),
        "passCode": pass_code,
        "name": guest.full_name,
        "email": guest.email or "",
        "choice": choice,
        "guests": str(meta.get("guests") or ("1" if choice == "accept" else "0")),
        "events": [str(e) for e in events[:10]],
        "menu": str(meta.get("menu") or ""),
        "dietaryRequirements": [d for d in dietary if d in _ALLOWED_DIETARY],
        "note": str(meta.get("note") or guest.dietary_notes or ""),
        "travel": {
            "arrivalDate": str(travel.get("arrivalDate") or ""),
            "arrivalTime": str(travel.get("arrivalTime") or ""),
            "arrivalHub": str(travel.get("arrivalHub") or ""),
            "flightNumber": str(travel.get("flightNumber") or ""),
            "hotel": str(travel.get("hotel") or ""),
            "needsShuttle": bool(travel.get("needsShuttle")),
        },
        "checkedIn": bool(gate_pass.is_checked_in) if gate_pass else False,
        "qrToken": gate_pass.qr_token if gate_pass else None,
        "updatedAt": str(meta.get("updatedAt") or guest.created_at.isoformat()),
    }


@router.get("/config")
async def get_invitation_config(
    request: Request,
    tenant: Optional[str] = Query(default=None),
    eventId: Optional[str] = Query(default=None),
    db: AsyncSession = Depends(get_db),
):
    slug, ev_ref, _ = _extract_body_ctx({"tenant": tenant, "eventId": eventId}, request)
    resolved_tenant, resolved_event = await _resolve_tenant_and_event(
        request, db, tenant_slug=slug, event_ref=ev_ref
    )
    return {
        "provider": "EventLedger",
        "baseUrl": "https://events-ye.services",
        "liveConfigured": True,
        "webhookConfigured": False,
        "tenantConfigured": resolved_tenant is not None,
        "eventIdConfigured": resolved_event is not None,
        "defaultTenant": resolved_tenant.slug if resolved_tenant else None,
        "defaultEventId": str(resolved_event.id) if resolved_event else None,
    }


@router.get("/event")
async def get_invitation_event(
    request: Request,
    tenant: Optional[str] = Query(default=None),
    eventId: Optional[str] = Query(default=None),
    db: AsyncSession = Depends(get_db),
):
    slug, ev_ref, _ = _extract_body_ctx({"tenant": tenant, "eventId": eventId}, request)
    resolved_tenant, resolved_event = await _resolve_tenant_and_event(
        request, db, tenant_slug=slug, event_ref=ev_ref
    )
    if resolved_tenant is None or resolved_event is None:
        return {"ok": True, "synced": False, "mode": "standalone", "event": None}

    hall = (
        await db.execute(
            select(Hall).where(Hall.id == resolved_event.hall_id, Hall.tenant_id == resolved_tenant.id)
        )
    ).scalar_one_or_none()
    branding = (
        await db.execute(
            select(TenantBranding).where(TenantBranding.tenant_id == resolved_tenant.id)
        )
    ).scalar_one_or_none()
    return {
        "ok": True,
        "synced": True,
        "mode": "live",
        "event": {
            "id": str(resolved_event.id),
            "eventCode": resolved_event.event_code,
            "title": resolved_event.title or resolved_event.event_code,
            "eventType": resolved_event.event_type,
            "startTime": resolved_event.start_time.isoformat(),
            "endTime": resolved_event.end_time.isoformat(),
            "hallName": hall.name if hall else "",
            "hallNameAr": hall.name_ar if hall else "",
            "tenantSlug": resolved_tenant.slug,
            "tenantName": resolved_tenant.name,
            "branding": {
                "primaryColor": branding.primary_color if branding else None,
                "accentColor": branding.accent_color if branding else None,
                "logoLightUrl": branding.logo_light_url if branding else None,
                "logoDarkUrl": branding.logo_dark_url if branding else None,
            },
        },
    }


@router.post("/rsvp")
async def submit_invitation_rsvp(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    check_endpoint_rate_limit(request, "invitations_rsvp", max_requests=20, window_seconds=60)
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid JSON payload.")
    if not isinstance(body, dict):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid request body.")

    slug, ev_ref, invite_token = _extract_body_ctx(body, request)
    record = body.get("record") if isinstance(body.get("record"), dict) else body

    name = _sanitize_text(record.get("name"), 120)
    email = _sanitize_text(record.get("email"), 160).lower()
    raw_choice = record.get("choice")
    choice = raw_choice if raw_choice in ("accept", "decline") else None
    if not name or not email or not _EMAIL_RE.match(email) or choice is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Valid guest name, email, and attendance choice are required.",
        )

    events = []
    if isinstance(record.get("events"), list):
        events = [_sanitize_text(e, 80) for e in record["events"][:10] if isinstance(e, str)]
    dietary = []
    if isinstance(record.get("dietaryRequirements"), list):
        seen: set[str] = set()
        for d in record["dietaryRequirements"][:8]:
            if isinstance(d, str) and d in _ALLOWED_DIETARY and d not in seen:
                seen.add(d)
                dietary.append(d)

    raw_travel = record.get("travel") if isinstance(record.get("travel"), dict) else {}
    clean_travel = {
        "arrivalDate": _sanitize_text(raw_travel.get("arrivalDate"), 60),
        "arrivalTime": _sanitize_text(raw_travel.get("arrivalTime"), 20),
        "arrivalHub": _sanitize_text(raw_travel.get("arrivalHub"), 120),
        "flightNumber": _sanitize_text(raw_travel.get("flightNumber"), 40).upper(),
        "hotel": _sanitize_text(raw_travel.get("hotel"), 140),
        "needsShuttle": bool(raw_travel.get("needsShuttle")),
    }
    guests_val = _sanitize_text(record.get("guests"), 20) or ("1" if choice == "accept" else "0")
    menu_val = _sanitize_text(record.get("menu"), 160)
    note_val = _sanitize_text(record.get("note"), 400)
    pass_code = _generate_pass_code()

    resolved_tenant, resolved_event = await _resolve_tenant_and_event(
        request, db, tenant_slug=slug, event_ref=ev_ref
    )
    if resolved_tenant is None or resolved_event is None:
        return {"ok": True, "synced": False, "mode": "local", "passCode": pass_code}

    # Upsert EventGuest strictly within (tenant_id, event_id) by email only.
    # Client-supplied passCode is never accepted for lookup or takeover.
    existing = (
        await db.execute(
            select(EventGuest)
            .where(
                EventGuest.tenant_id == resolved_tenant.id,
                EventGuest.event_id == resolved_event.id,
                func.lower(EventGuest.email) == email,
            )
            .order_by(EventGuest.id.asc())
        )
    ).scalars().first()

    supplied_manage_token = _sanitize_text(
        body.get("manageToken") or record.get("manageToken") or invite_token, 128
    )
    returned_manage_token: Optional[str] = None
    if existing is not None:
        existing_meta = dict(existing.invitation_meta_json or {})
        stored_hash = existing_meta.get("manageTokenHash")
        has_token_match = bool(
            stored_hash
            and supplied_manage_token
            and hmac.compare_digest(str(stored_hash), _hash_manage_token(supplied_manage_token))
        )
        if not has_token_match and not await _has_event_auth(request, db, resolved_event.id):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="An RSVP for this email already exists. Provide the RSVP manageToken or authenticate to update it.",
            )
        manage_token_hash = str(stored_hash) if stored_hash else None
    else:
        returned_manage_token = secrets.token_urlsafe(24)
        manage_token_hash = _hash_manage_token(returned_manage_token)

    dietary_summary_parts = list(dietary)
    if note_val:
        dietary_summary_parts.append(note_val)
    dietary_notes_str = " | ".join(dietary_summary_parts)[:255] or None
    now_iso = datetime.now(timezone.utc).isoformat()
    meta_payload = {
        "guests": guests_val if choice == "accept" else "0",
        "events": events if choice == "accept" else [],
        "menu": menu_val if choice == "accept" else "",
        "dietaryRequirements": dietary if choice == "accept" else [],
        "note": note_val,
        "travel": clean_travel if choice == "accept" else {},
        "inviteToken": invite_token,
        "updatedAt": now_iso,
    }
    if manage_token_hash:
        meta_payload["manageTokenHash"] = manage_token_hash

    if existing is None:
        guest = EventGuest(
            tenant_id=resolved_tenant.id,
            event_id=resolved_event.id,
            full_name=name,
            email=email,
            pass_code=pass_code,
            dietary_notes=dietary_notes_str,
            rsvp_status=RsvpStatus.CONFIRMED if choice == "accept" else RsvpStatus.DECLINED,
            invitation_meta_json=meta_payload,
        )
        db.add(guest)
        await db.flush()
    else:
        guest = existing
        guest.full_name = name
        guest.email = email
        if not guest.pass_code:
            guest.pass_code = pass_code
        guest.dietary_notes = dietary_notes_str
        guest.rsvp_status = RsvpStatus.CONFIRMED if choice == "accept" else RsvpStatus.DECLINED
        guest.invitation_meta_json = meta_payload

    gate_pass: Optional[GatePass] = None
    if choice == "accept":
        if guest.gate_pass_id:
            gate_pass = (
                await db.execute(
                    select(GatePass).where(
                        GatePass.id == guest.gate_pass_id,
                        GatePass.tenant_id == resolved_tenant.id,
                    )
                )
            ).scalar_one_or_none()
        if gate_pass is None:
            qr_token = f"INV-{resolved_event.event_code}-{guest.pass_code}-{secrets.token_hex(12).upper()}"
            gate_pass = GatePass(
                tenant_id=resolved_tenant.id,
                event_id=resolved_event.id,
                pass_type="GUEST_PASS",
                holder_name=name,
                qr_token=qr_token,
                valid_from=resolved_event.start_time - timedelta(hours=2),
                valid_until=resolved_event.end_time + timedelta(hours=6),
            )
            db.add(gate_pass)
            await db.flush()
            guest.gate_pass_id = gate_pass.id
        else:
            gate_pass.holder_name = name

    await db.commit()
    resp_payload: dict[str, Any] = {
        "ok": True,
        "synced": True,
        "mode": "live",
        "guestId": str(guest.id),
        "passCode": guest.pass_code,
        "qrToken": gate_pass.qr_token if gate_pass else None,
        "upstreamStatus": 200,
    }
    if returned_manage_token:
        resp_payload["manageToken"] = returned_manage_token
    return resp_payload


@router.get("/rsvp")
@router.get("/rsvps")
async def list_invitation_rsvps(
    request: Request,
    response: Response,
    eventId: Optional[str] = Query(default=None),
    event: Optional[str] = Query(default=None),
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    response.headers["Cache-Control"] = "private, no-store, no-cache, must-revalidate"
    if not auth.tenant_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Tenant context required.")

    event_ref = _sanitize_id(eventId or event or "")
    stmt = (
        select(EventGuest, GatePass)
        .outerjoin(GatePass, EventGuest.gate_pass_id == GatePass.id)
        .where(EventGuest.tenant_id == auth.tenant_id)
        .order_by(EventGuest.created_at.desc())
    )
    if event_ref:
        parsed_uuid: Optional[uuid.UUID] = None
        try:
            parsed_uuid = uuid.UUID(event_ref)
        except ValueError:
            parsed_uuid = None
        if parsed_uuid is not None:
            ev = (
                await db.execute(
                    select(Event).where(
                        Event.tenant_id == auth.tenant_id,
                        or_(Event.id == parsed_uuid, Event.event_code == event_ref),
                    )
                )
            ).scalar_one_or_none()
        else:
            ev = (
                await db.execute(
                    select(Event).where(Event.tenant_id == auth.tenant_id, Event.event_code == event_ref)
                )
            ).scalar_one_or_none()
        if ev is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Event not found.")
        await verify_event_access(db, auth, ev.id, required_delegate_perm="canManageGuests")
        _check_invitation_staff_role(auth)
        stmt = stmt.where(EventGuest.event_id == ev.id)
    else:
        if auth.user.user_type == UserType.SUPER_ADMIN:
            pass
        elif auth.user.user_type == UserType.INTERNAL_STAFF:
            _check_invitation_staff_role(auth)
        else:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="eventId is required.")

    rows = (await db.execute(stmt)).all()
    return {
        "ok": True,
        "synced": True,
        "mode": "live",
        "rsvps": [_serialize_rsvp_record(g, gp) for g, gp in rows],
    }


@router.post("/rsvp/checkin")
@router.post("/checkin")
async def checkin_invitation_guest(
    request: Request,
    response: Response,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    response.headers["Cache-Control"] = "private, no-store, no-cache, must-revalidate"
    if not auth.tenant_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Tenant context required.")

    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid JSON payload.")
    if not isinstance(body, dict):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid request body.")

    pass_code = _sanitize_id(body.get("passCode"), 60)
    if not pass_code:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Valid passCode is required.")
    checked_in = bool(body.get("checkedIn"))
    event_ref = _sanitize_id(body.get("eventId") or "")

    stmt = select(EventGuest).where(
        EventGuest.tenant_id == auth.tenant_id,
        EventGuest.pass_code == pass_code,
    )
    if event_ref:
        try:
            ev_uuid = uuid.UUID(event_ref)
            stmt = stmt.where(EventGuest.event_id == ev_uuid)
        except ValueError:
            ev = (
                await db.execute(
                    select(Event).where(Event.tenant_id == auth.tenant_id, Event.event_code == event_ref)
                )
            ).scalar_one_or_none()
            if ev is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Event not found.")
            stmt = stmt.where(EventGuest.event_id == ev.id)

    guest = (await db.execute(stmt.order_by(EventGuest.id.asc()))).scalars().first()
    if guest is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Guest pass not found.")

    await verify_event_access(db, auth, guest.event_id, required_delegate_perm="canManageGuests")
    _check_invitation_staff_role(auth)

    gate_pass: Optional[GatePass] = None
    if guest.gate_pass_id:
        gate_pass = (
            await db.execute(
                select(GatePass).where(
                    GatePass.id == guest.gate_pass_id,
                    GatePass.tenant_id == auth.tenant_id,
                )
            )
        ).scalar_one_or_none()
    if gate_pass is None:
        ev = (
            await db.execute(
                select(Event).where(Event.id == guest.event_id, Event.tenant_id == auth.tenant_id)
            )
        ).scalar_one_or_none()
        if ev is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Event not found.")
        gate_pass = GatePass(
            tenant_id=auth.tenant_id,
            event_id=ev.id,
            pass_type="GUEST_PASS",
            holder_name=guest.full_name,
            qr_token=f"INV-{ev.event_code}-{pass_code}-{secrets.token_hex(12).upper()}",
            valid_from=ev.start_time - timedelta(hours=2),
            valid_until=ev.end_time + timedelta(hours=6),
        )
        db.add(gate_pass)
        await db.flush()
        guest.gate_pass_id = gate_pass.id

    gate_pass.is_checked_in = checked_in
    gate_pass.checked_in_at = datetime.utcnow() if checked_in else None
    db.add(
        AuditLog(
            tenant_id=auth.tenant_id,
            event_id=guest.event_id,
            actor_id=auth.user.id,
            action="INVITATION_GUEST_CHECKIN",
            new_value={"pass_code": pass_code, "guest_id": str(guest.id), "checked_in": checked_in},
        )
    )
    await db.commit()
    return {
        "ok": True,
        "synced": True,
        "mode": "live",
        "passCode": pass_code,
        "checkedIn": checked_in,
    }


@router.get("/registry")
async def list_invitation_registry(
    request: Request,
    tenant: Optional[str] = Query(default=None),
    eventId: Optional[str] = Query(default=None),
    db: AsyncSession = Depends(get_db),
):
    slug, ev_ref, _ = _extract_body_ctx({"tenant": tenant, "eventId": eventId}, request)
    resolved_tenant, resolved_event = await _resolve_tenant_and_event(
        request, db, tenant_slug=slug, event_ref=ev_ref
    )
    if resolved_tenant is None or resolved_event is None:
        return {"ok": True, "synced": False, "mode": "local", "items": None}

    rows = (
        await db.execute(
            select(InvitationRegistryItem)
            .where(
                InvitationRegistryItem.tenant_id == resolved_tenant.id,
                InvitationRegistryItem.event_id == resolved_event.id,
                InvitationRegistryItem.lifecycle == "ACTIVE",
            )
            .order_by(InvitationRegistryItem.created_at.asc())
        )
    ).scalars().all()
    if not rows:
        return {"ok": True, "synced": True, "mode": "live", "items": None}

    return {
        "ok": True,
        "synced": True,
        "mode": "live",
        "items": [_serialize_registry_item(r) for r in rows],
    }


@router.post("/registry/reserve")
async def reserve_invitation_gift(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    check_endpoint_rate_limit(request, "invitations_registry", max_requests=20, window_seconds=60)
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid JSON payload.")
    if not isinstance(body, dict):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid request body.")

    slug, ev_ref, _ = _extract_body_ctx(body, request)
    gift_id = _sanitize_id(body.get("giftId"), 80)
    guest_name = _sanitize_text(body.get("guestName"), 120)
    guest_note = _sanitize_text(body.get("guestNote"), 240)
    if not gift_id or not guest_name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Valid giftId and guestName are required.",
        )

    resolved_tenant, resolved_event = await _resolve_tenant_and_event(
        request, db, tenant_slug=slug, event_ref=ev_ref
    )
    if resolved_tenant is None or resolved_event is None:
        return {"ok": True, "synced": False, "mode": "local"}

    item = (
        await db.execute(
            select(InvitationRegistryItem)
            .where(
                InvitationRegistryItem.tenant_id == resolved_tenant.id,
                InvitationRegistryItem.event_id == resolved_event.id,
                InvitationRegistryItem.item_key == gift_id,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()

    today_str = datetime.now(timezone.utc).date().isoformat()
    safe_image_url = _sanitize_image_url(body.get("image"))
    if item is None:
        is_authed = await _has_event_auth(request, db, resolved_event.id)
        if not is_authed and gift_id not in _DEFAULT_CATALOG_KEYS:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Registry item not found.",
            )
        current_count = (
            await db.execute(
                select(func.count(InvitationRegistryItem.id)).where(
                    InvitationRegistryItem.tenant_id == resolved_tenant.id,
                    InvitationRegistryItem.event_id == resolved_event.id,
                )
            )
        ).scalar() or 0
        if not is_authed and current_count >= _MAX_REGISTRY_ITEMS_PER_EVENT:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Registry catalog limit reached for this event.",
            )
        raw_cat = _sanitize_text(body.get("category"), 60)
        raw_motif = _sanitize_text(body.get("svgMotif"), 40)
        try:
            price_val = Decimal(str(body.get("price") or "0")).quantize(Decimal("0.01"))
        except Exception:
            price_val = Decimal("0.00")
        item = InvitationRegistryItem(
            tenant_id=resolved_tenant.id,
            event_id=resolved_event.id,
            item_key=gift_id,
            title=_sanitize_text(body.get("title"), 255) or gift_id,
            title_ar=_sanitize_text(body.get("titleAr"), 255),
            maker=_sanitize_text(body.get("maker"), 255),
            maker_ar=_sanitize_text(body.get("makerAr"), 255),
            category=raw_cat if raw_cat in _ALLOWED_CATEGORIES else "Tableware",
            price=max(Decimal("0.00"), price_val),
            note=_sanitize_text(body.get("note"), 500),
            note_ar=_sanitize_text(body.get("noteAr"), 500),
            image_url=safe_image_url,
            svg_motif=raw_motif if raw_motif in _ALLOWED_MOTIFS else "plate",
            reserved_by=guest_name,
            reserved_at=today_str,
            reserved_note=guest_note or None,
            lifecycle="ACTIVE",
        )
        db.add(item)
    else:
        if item.reserved_by:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="This gift has already been reserved by another guest.",
            )
        item.reserved_by = guest_name
        item.reserved_at = today_str
        item.reserved_note = guest_note or None
        item.lifecycle = "ACTIVE"

    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This gift has already been reserved by another guest.",
        )

    manage_token = _compute_registry_manage_token(
        resolved_tenant.id,
        resolved_event.id,
        item.item_key,
        item.reserved_by or "",
        item.reserved_at or "",
    )
    return {
        "ok": True,
        "synced": True,
        "mode": "live",
        "manageToken": manage_token,
        "item": _serialize_registry_item(item),
    }


@router.post("/registry/release")
async def release_invitation_gift(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    check_endpoint_rate_limit(request, "invitations_registry", max_requests=20, window_seconds=60)
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid JSON payload.")
    if not isinstance(body, dict):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid request body.")

    slug, ev_ref, _ = _extract_body_ctx(body, request)
    gift_id = _sanitize_id(body.get("giftId"), 80)
    if not gift_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Valid giftId is required.")

    resolved_tenant, resolved_event = await _resolve_tenant_and_event(
        request, db, tenant_slug=slug, event_ref=ev_ref
    )
    if resolved_tenant is None or resolved_event is None:
        return {"ok": True, "synced": False, "mode": "local"}

    item = (
        await db.execute(
            select(InvitationRegistryItem)
            .where(
                InvitationRegistryItem.tenant_id == resolved_tenant.id,
                InvitationRegistryItem.event_id == resolved_event.id,
                InvitationRegistryItem.item_key == gift_id,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if item is not None and item.reserved_by:
        supplied_token = _sanitize_text(body.get("manageToken"), 128)
        expected_token = _compute_registry_manage_token(
            resolved_tenant.id,
            resolved_event.id,
            item.item_key,
            item.reserved_by or "",
            item.reserved_at or "",
        )
        token_ok = bool(supplied_token and hmac.compare_digest(expected_token, supplied_token))
        if not token_ok:
            has_auth_header = bool((request.headers.get("authorization") or "").strip())
            if not await _has_event_auth(request, db, resolved_event.id):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN
                    if (supplied_token or has_auth_header)
                    else status.HTTP_401_UNAUTHORIZED,
                    detail="Valid manageToken or authenticated event access is required to release a reserved gift.",
                )
        item.reserved_by = None
        item.reserved_at = None
        item.reserved_note = None
        await db.commit()

    return {"ok": True, "synced": True, "mode": "live"}


@router.get("/guestbook")
async def list_invitation_guestbook(
    request: Request,
    tenant: Optional[str] = Query(default=None),
    eventId: Optional[str] = Query(default=None),
    db: AsyncSession = Depends(get_db),
):
    slug, ev_ref, _ = _extract_body_ctx({"tenant": tenant, "eventId": eventId}, request)
    resolved_tenant, resolved_event = await _resolve_tenant_and_event(
        request, db, tenant_slug=slug, event_ref=ev_ref
    )
    if resolved_tenant is None or resolved_event is None:
        return {"ok": True, "synced": False, "mode": "local", "entries": None}

    rows = (
        await db.execute(
            select(InvitationGuestbookEntry)
            .where(
                InvitationGuestbookEntry.tenant_id == resolved_tenant.id,
                InvitationGuestbookEntry.event_id == resolved_event.id,
                InvitationGuestbookEntry.lifecycle == "ACTIVE",
            )
            .order_by(InvitationGuestbookEntry.created_at.desc())
        )
    ).scalars().all()
    return {
        "ok": True,
        "synced": True,
        "mode": "live",
        "entries": [_serialize_guestbook_entry(r) for r in rows] if rows else None,
    }


@router.post("/guestbook")
async def create_invitation_guestbook_entry(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    check_endpoint_rate_limit(request, "invitations_guestbook", max_requests=15, window_seconds=60)
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid JSON payload.")
    if not isinstance(body, dict):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid request body.")

    slug, ev_ref, _ = _extract_body_ctx(body, request)
    raw = body.get("entry") if isinstance(body.get("entry"), dict) else body
    entry_key = _sanitize_id(raw.get("id"), 80) or f"gb-{secrets.token_hex(8)}"
    name = _sanitize_text(raw.get("name"), 120)
    relation = _sanitize_text(raw.get("relation"), 80) or "Wedding Guest"
    message = _sanitize_text(raw.get("message"), 500)
    seal = raw.get("seal") if isinstance(raw.get("seal"), str) and raw.get("seal") in _ALLOWED_SEALS else "olive"

    if not name or len(message) < 2:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Valid name and congratulatory message are required.",
        )

    resolved_tenant, resolved_event = await _resolve_tenant_and_event(
        request, db, tenant_slug=slug, event_ref=ev_ref
    )
    if resolved_tenant is None or resolved_event is None:
        return {"ok": True, "synced": False, "mode": "local"}

    existing = (
        await db.execute(
            select(InvitationGuestbookEntry).where(
                InvitationGuestbookEntry.tenant_id == resolved_tenant.id,
                InvitationGuestbookEntry.event_id == resolved_event.id,
                InvitationGuestbookEntry.entry_key == entry_key,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Guestbook entry already exists.",
        )

    today_str = datetime.now(timezone.utc).date().isoformat()
    entry = InvitationGuestbookEntry(
        tenant_id=resolved_tenant.id,
        event_id=resolved_event.id,
        entry_key=entry_key,
        name=name,
        relation=relation,
        message=message,
        seal=seal,
        created_date=_sanitize_text(raw.get("createdAt"), 20) or today_str,
        is_seed=False,
        lifecycle="ACTIVE",
    )
    db.add(entry)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Guestbook entry already exists.",
        )
    return {
        "ok": True,
        "synced": True,
        "mode": "live",
        "entry": _serialize_guestbook_entry(entry),
    }


@router.delete("/guestbook/{entry_id}")
async def delete_invitation_guestbook_entry(
    entry_id: str,
    response: Response,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    response.headers["Cache-Control"] = "private, no-store, no-cache, must-revalidate"
    if not auth.tenant_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Tenant context required.")

    clean_id = _sanitize_id(entry_id, 80)
    if not clean_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Valid entry id is required.")

    parsed_uuid: Optional[uuid.UUID] = None
    try:
        parsed_uuid = uuid.UUID(clean_id)
    except ValueError:
        parsed_uuid = None

    if parsed_uuid is not None:
        stmt = select(InvitationGuestbookEntry).where(
            InvitationGuestbookEntry.tenant_id == auth.tenant_id,
            or_(
                InvitationGuestbookEntry.id == parsed_uuid,
                InvitationGuestbookEntry.entry_key == clean_id,
            ),
        )
    else:
        stmt = select(InvitationGuestbookEntry).where(
            InvitationGuestbookEntry.tenant_id == auth.tenant_id,
            InvitationGuestbookEntry.entry_key == clean_id,
        )

    entry = (await db.execute(stmt)).scalar_one_or_none()
    if entry is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Guestbook entry not found.")

    await verify_event_access(db, auth, entry.event_id, required_delegate_perm="canManageGuests")
    _check_invitation_staff_role(auth)
    entry.lifecycle = "DELETED"
    db.add(
        AuditLog(
            tenant_id=auth.tenant_id,
            event_id=entry.event_id,
            actor_id=auth.user.id,
            action="INVITATION_GUESTBOOK_DELETED",
            new_value={"entry_key": entry.entry_key, "deleted_id": clean_id},
        )
    )
    await db.commit()
    return {"ok": True, "synced": True, "mode": "live", "deleted": clean_id}

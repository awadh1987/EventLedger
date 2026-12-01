"""Public Agenda client opt-in, tenant admin moderation, and privacy-safe query service."""
import re
import uuid
from datetime import date, datetime, time, timedelta, timezone
from typing import Any, Literal, Optional

from fastapi import HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.tenant_middleware import resolve_active_tenant_by_slug
from app.models.base import RecordLifecycle, utcnow
from app.models.events import Event, EventStatus, PublicAgendaDisplayMode, PublicAgendaStatus
from app.models.tenant import SubscriptionStatus, SystemLookup, Tenant
from app.models.venue import Hall
from app.services.availability_service import AvailabilityService

DEFAULT_PUBLIC_AGENDA_POLICY: dict[str, Any] = {
    "public_agenda_enabled": True,
    "public_agenda_requires_approval": True,
}

BUILTIN_EVENT_TYPE_LABELS: dict[str, tuple[str, str]] = {
    "WEDDING": ("حفل زفاف", "Wedding"),
    "CONFERENCE": ("مؤتمر / ندوة", "Conference / Summit"),
    "GALA": ("حفل عشاء رسمي", "Gala Dinner"),
    "ENGAGEMENT": ("حفل خطوبة", "Engagement"),
    "GRADUATION": ("حفل تخرج", "Graduation Ceremony"),
    "EXHIBITION": ("معرض / فعالية", "Exhibition / Expo"),
}

_EMAIL_RE = re.compile(r"\S+@\S+\.\S+")
_PHONE_RE = re.compile(r"\+?(?:\d[\s().-]*){7,}")


class PublicAgendaPolicyUpdateBody(BaseModel):
    public_agenda_enabled: Optional[bool] = None
    public_agenda_requires_approval: Optional[bool] = None


class PublicAgendaService:
    """Encapsulates tenant policy, client opt-in, admin moderation, and privacy-safe public queries."""

    @staticmethod
    def get_policy(tenant: Optional[Tenant]) -> dict[str, bool]:
        policy = {k: bool(v) for k, v in DEFAULT_PUBLIC_AGENDA_POLICY.items()}
        if not tenant:
            return policy
        if getattr(tenant, "public_agenda_enabled", None) is not None:
            policy["public_agenda_enabled"] = bool(tenant.public_agenda_enabled)
        if getattr(tenant, "public_agenda_requires_approval", None) is not None:
            policy["public_agenda_requires_approval"] = bool(tenant.public_agenda_requires_approval)
        stored = (tenant.settings or {}).get("public_agenda")
        if isinstance(stored, dict):
            if "public_agenda_enabled" in stored and getattr(tenant, "public_agenda_enabled", None) is None:
                policy["public_agenda_enabled"] = bool(stored["public_agenda_enabled"])
            if (
                "public_agenda_requires_approval" in stored
                and getattr(tenant, "public_agenda_requires_approval", None) is None
            ):
                policy["public_agenda_requires_approval"] = bool(stored["public_agenda_requires_approval"])
        return policy

    @staticmethod
    def save_policy(tenant: Tenant, body: PublicAgendaPolicyUpdateBody) -> dict[str, bool]:
        current = PublicAgendaService.get_policy(tenant)
        updates = body.model_dump(exclude_none=True)
        merged = {
            "public_agenda_enabled": bool(updates.get("public_agenda_enabled", current["public_agenda_enabled"])),
            "public_agenda_requires_approval": bool(
                updates.get("public_agenda_requires_approval", current["public_agenda_requires_approval"])
            ),
        }
        tenant.public_agenda_enabled = merged["public_agenda_enabled"]
        tenant.public_agenda_requires_approval = merged["public_agenda_requires_approval"]
        settings_dict = dict(tenant.settings or {})
        settings_dict["public_agenda"] = dict(merged)
        tenant.settings = settings_dict
        return merged

    @staticmethod
    def sanitize_public_title(title: Optional[str]) -> Optional[str]:
        if not title:
            return None
        cleaned = _EMAIL_RE.sub("", title)
        cleaned = _PHONE_RE.sub("", cleaned)
        cleaned = re.sub(r"\s{2,}", " ", cleaned).strip(" -|/,.")
        return cleaned[:160] if cleaned else None

    @staticmethod
    def normalize_display_mode(display_mode: Optional[str]) -> str:
        clean = (display_mode or PublicAgendaDisplayMode.EVENT_AND_HALL.value).strip().upper()
        if clean == PublicAgendaDisplayMode.CATEGORY_ONLY.value:
            return PublicAgendaDisplayMode.CATEGORY_ONLY.value
        return PublicAgendaDisplayMode.EVENT_AND_HALL.value

    @staticmethod
    def resolve_event_category_labels(
        event_type: Optional[str],
        lookup_map: dict[tuple[uuid.UUID, str], tuple[str, str]],
        tenant_id: uuid.UUID,
    ) -> tuple[str, str]:
        code = (event_type or "").strip().upper()
        if (tenant_id, code) in lookup_map:
            return lookup_map[(tenant_id, code)]
        if code in BUILTIN_EVENT_TYPE_LABELS:
            return BUILTIN_EVENT_TYPE_LABELS[code]
        return ("مناسبة خاصة", "Special Event")

    @staticmethod
    def apply_client_opt_in(
        ev: Event,
        tenant: Optional[Tenant],
        *,
        opt_in: bool,
        display_mode: Optional[str] = None,
    ) -> None:
        policy = PublicAgendaService.get_policy(tenant)
        prev_mode = getattr(ev, "public_agenda_display_mode", PublicAgendaDisplayMode.EVENT_AND_HALL.value)
        clean_mode = PublicAgendaService.normalize_display_mode(display_mode or prev_mode)
        current_status = (getattr(ev, "public_agenda_status", None) or PublicAgendaStatus.NONE.value).upper()

        ev.show_on_public_agenda = bool(opt_in)
        ev.public_agenda_display_mode = clean_mode

        if current_status == PublicAgendaStatus.HIDDEN.value:
            ev.public_agenda_status = PublicAgendaStatus.HIDDEN.value
            return

        if not opt_in:
            ev.public_agenda_status = PublicAgendaStatus.NONE.value
            return

        if policy["public_agenda_requires_approval"]:
            if (
                current_status == PublicAgendaStatus.APPROVED.value
                and prev_mode == PublicAgendaDisplayMode.CATEGORY_ONLY.value
                and clean_mode == PublicAgendaDisplayMode.EVENT_AND_HALL.value
            ):
                ev.public_agenda_status = PublicAgendaStatus.PENDING.value
            elif current_status == PublicAgendaStatus.APPROVED.value:
                ev.public_agenda_status = PublicAgendaStatus.APPROVED.value
            else:
                ev.public_agenda_status = PublicAgendaStatus.PENDING.value
        else:
            ev.public_agenda_status = PublicAgendaStatus.APPROVED.value

    @staticmethod
    def moderate_event(
        ev: Event,
        tenant: Optional[Tenant],
        *,
        action: Literal["APPROVE", "HIDE", "RESET"],
        actor_id: uuid.UUID,
    ) -> str:
        policy = PublicAgendaService.get_policy(tenant)
        clean_action = action.strip().upper()
        if clean_action == "APPROVE":
            if not getattr(ev, "show_on_public_agenda", False):
                raise HTTPException(
                    status_code=409,
                    detail=(
                        "لا يمكن نشر الفعالية في الأجندة العامة بدون موافقة العميل المسبقة | "
                        "Cannot approve public Agenda display unless the client has opted in"
                    ),
                )
            ev.public_agenda_status = PublicAgendaStatus.APPROVED.value
            ev.public_agenda_moderated_by_id = actor_id
            ev.public_agenda_moderated_at = utcnow()
        elif clean_action == "HIDE":
            ev.public_agenda_status = PublicAgendaStatus.HIDDEN.value
            ev.public_agenda_moderated_by_id = actor_id
            ev.public_agenda_moderated_at = utcnow()
        elif clean_action == "RESET":
            ev.public_agenda_moderated_by_id = None
            ev.public_agenda_moderated_at = None
            if getattr(ev, "show_on_public_agenda", False):
                ev.public_agenda_status = (
                    PublicAgendaStatus.PENDING.value
                    if policy["public_agenda_requires_approval"]
                    else PublicAgendaStatus.APPROVED.value
                )
            else:
                ev.public_agenda_status = PublicAgendaStatus.NONE.value
        else:
            raise HTTPException(status_code=400, detail=f"Unsupported moderation action: {action}")
        return ev.public_agenda_status

    @staticmethod
    def is_publicly_visible(ev: Event, tenant: Optional[Tenant]) -> bool:
        if not tenant or not tenant.is_active:
            return False
        if getattr(tenant, "subscription_status", None) == SubscriptionStatus.SUSPENDED:
            return False
        policy = PublicAgendaService.get_policy(tenant)
        if not policy["public_agenda_enabled"]:
            return False
        if ev.status != EventStatus.CONFIRMED:
            return False
        if not getattr(ev, "show_on_public_agenda", False):
            return False
        agenda_status = (getattr(ev, "public_agenda_status", None) or PublicAgendaStatus.NONE.value).upper()
        if agenda_status == PublicAgendaStatus.HIDDEN.value:
            return False
        if policy["public_agenda_requires_approval"]:
            return agenda_status == PublicAgendaStatus.APPROVED.value
        return agenda_status in (PublicAgendaStatus.APPROVED.value, PublicAgendaStatus.PENDING.value)

    @staticmethod
    def compute_effective_state(ev: Event, tenant: Optional[Tenant]) -> str:
        agenda_status = (getattr(ev, "public_agenda_status", None) or PublicAgendaStatus.NONE.value).upper()
        if agenda_status == PublicAgendaStatus.HIDDEN.value:
            return "HIDDEN_BY_ADMIN"
        if not getattr(ev, "show_on_public_agenda", False):
            return "OPTED_OUT"
        policy = PublicAgendaService.get_policy(tenant)
        if not policy["public_agenda_enabled"]:
            return "AGENDA_DISABLED_BY_VENUE"
        if policy["public_agenda_requires_approval"] and agenda_status != PublicAgendaStatus.APPROVED.value:
            return "AWAITING_ADMIN_APPROVAL"
        if ev.status != EventStatus.CONFIRMED:
            return "AWAITING_BOOKING_CONFIRMATION"
        return "VISIBLE"

    @staticmethod
    def serialize_admin_state(ev: Event, tenant: Optional[Tenant]) -> dict[str, Any]:
        moderated_at = getattr(ev, "public_agenda_moderated_at", None)
        return {
            "show_on_public_agenda": bool(getattr(ev, "show_on_public_agenda", False)),
            "public_agenda_display_mode": PublicAgendaService.normalize_display_mode(
                getattr(ev, "public_agenda_display_mode", None)
            ),
            "public_agenda_status": (getattr(ev, "public_agenda_status", None) or PublicAgendaStatus.NONE.value).upper(),
            "public_agenda_moderated_at": moderated_at.isoformat() if moderated_at else None,
            "public_agenda_effective_state": PublicAgendaService.compute_effective_state(ev, tenant),
        }

    @staticmethod
    async def query_public_agenda(
        db: AsyncSession,
        *,
        tenant_slug: Optional[str] = None,
        hall_id: Optional[uuid.UUID] = None,
        from_date: Optional[date] = None,
        days: int = 180,
        limit: int = 100,
    ) -> dict[str, Any]:
        today_utc = datetime.now(timezone.utc).date()
        start_d = from_date or today_utc
        win_start = datetime.combine(start_d, time.min)
        win_end = win_start + timedelta(days=max(1, min(365, days)))

        if tenant_slug:
            tenant = await resolve_active_tenant_by_slug(db, tenant_slug)
            if not tenant:
                raise HTTPException(status_code=404, detail="Venue workspace not found or inactive")
            policy = PublicAgendaService.get_policy(tenant)
            if not policy["public_agenda_enabled"]:
                return {
                    "scope": "TENANT",
                    "tenant_slug": tenant.slug,
                    "public_agenda_enabled": False,
                    "requires_approval": policy["public_agenda_requires_approval"],
                    "items": [],
                    "total": 0,
                }
            eligible_tenants = [tenant]
            scope = "TENANT"
        else:
            all_active = (
                await db.execute(
                    select(Tenant)
                    .where(Tenant.is_active == True, Tenant.subscription_status != SubscriptionStatus.SUSPENDED)  # noqa: E712
                    .order_by(Tenant.name.asc())
                )
            ).scalars().all()
            eligible_tenants = [t for t in all_active if PublicAgendaService.get_policy(t)["public_agenda_enabled"]]
            scope = "PLATFORM"

        if not eligible_tenants:
            return {
                "scope": scope,
                "tenant_slug": tenant_slug,
                "public_agenda_enabled": True,
                "items": [],
                "total": 0,
            }

        tenants_by_id = {t.id: t for t in eligible_tenants}
        tenant_ids = list(tenants_by_id.keys())

        candidate_events = (
            await db.execute(
                select(Event)
                .where(
                    Event.tenant_id.in_(tenant_ids),
                    Event.status == EventStatus.CONFIRMED,
                    Event.show_on_public_agenda == True,  # noqa: E712
                    Event.public_agenda_status != PublicAgendaStatus.HIDDEN.value,
                    Event.end_time >= win_start,
                    Event.start_time <= win_end,
                )
                .order_by(Event.start_time.asc(), Event.id.asc())
            )
        ).scalars().all()

        filtered_events = [
            ev for ev in candidate_events if PublicAgendaService.is_publicly_visible(ev, tenants_by_id.get(ev.tenant_id))
        ]
        if not filtered_events:
            resp: dict[str, Any] = {
                "scope": scope,
                "tenant_slug": eligible_tenants[0].slug if scope == "TENANT" else None,
                "public_agenda_enabled": True,
                "items": [],
                "total": 0,
            }
            if scope == "TENANT":
                resp["requires_approval"] = PublicAgendaService.get_policy(eligible_tenants[0])[
                    "public_agenda_requires_approval"
                ]
            return resp

        all_halls = (
            await db.execute(
                select(Hall).where(Hall.tenant_id.in_(tenant_ids), Hall.lifecycle == RecordLifecycle.ACTIVE)
            )
        ).scalars().all()
        halls_by_id = {h.id: h for h in all_halls}
        halls_by_tenant: dict[uuid.UUID, list[Hall]] = {}
        for h in all_halls:
            halls_by_tenant.setdefault(h.tenant_id, []).append(h)

        lookup_rows = (
            await db.execute(
                select(SystemLookup).where(
                    SystemLookup.tenant_id.in_(tenant_ids),
                    SystemLookup.category == "EVENT_TYPE",
                    SystemLookup.lifecycle == RecordLifecycle.ACTIVE,
                )
            )
        ).scalars().all()
        lookup_map = {
            (row.tenant_id, (row.code or "").strip().upper()): (row.label_ar, row.label_en) for row in lookup_rows
        }

        ev_halls_map: dict[uuid.UUID, list[uuid.UUID]] = {}
        evs_by_tenant: dict[uuid.UUID, list[Event]] = {}
        for ev in filtered_events:
            evs_by_tenant.setdefault(ev.tenant_id, []).append(ev)
        for tid, t_evs in evs_by_tenant.items():
            ev_halls_map.update(
                await AvailabilityService.load_event_hall_ids_map(db, tid, t_evs, halls_by_tenant.get(tid, []))
            )

        items: list[dict[str, Any]] = []
        for ev in filtered_events:
            booked_hall_ids = ev_halls_map.get(ev.id, [ev.hall_id])
            if hall_id and hall_id not in booked_hall_ids:
                continue
            tenant = tenants_by_id[ev.tenant_id]
            mode = PublicAgendaService.normalize_display_mode(getattr(ev, "public_agenda_display_mode", None))
            cat_ar, cat_en = PublicAgendaService.resolve_event_category_labels(ev.event_type, lookup_map, ev.tenant_id)
            hall_names_en = [halls_by_id[hid].name for hid in booked_hall_ids if hid in halls_by_id]
            hall_names_ar = [halls_by_id[hid].name_ar for hid in booked_hall_ids if hid in halls_by_id]
            items.append(
                {
                    "id": str(ev.id),
                    "tenant_slug": tenant.slug,
                    "venue_name": tenant.name,
                    "city_ar": tenant.city_ar,
                    "city_en": tenant.city_en,
                    "hall_id": str(ev.hall_id),
                    "hall_ids": [str(hid) for hid in booked_hall_ids],
                    "hall_name": " + ".join(hall_names_en) if hall_names_en else tenant.name,
                    "hall_name_ar": " + ".join(hall_names_ar) if hall_names_ar else tenant.name,
                    "start_time": ev.start_time.isoformat(),
                    "end_time": ev.end_time.isoformat(),
                    "event_type": (ev.event_type or "").strip().upper() or "EVENT",
                    "category_label_ar": cat_ar,
                    "category_label_en": cat_en,
                    "display_mode": mode,
                    "public_title": (
                        None
                        if mode == PublicAgendaDisplayMode.CATEGORY_ONLY.value
                        else PublicAgendaService.sanitize_public_title(ev.title)
                    ),
                }
            )
            if len(items) >= max(1, min(200, limit)):
                break

        out: dict[str, Any] = {
            "scope": scope,
            "tenant_slug": eligible_tenants[0].slug if scope == "TENANT" else None,
            "public_agenda_enabled": True,
            "items": items,
            "total": len(items),
        }
        if scope == "TENANT":
            out["requires_approval"] = PublicAgendaService.get_policy(eligible_tenants[0])[
                "public_agenda_requires_approval"
            ]
        return out

    @staticmethod
    def build_ics_calendar_bytes(
        *,
        uid: str,
        summary: str,
        start_time: datetime,
        end_time: datetime,
        location: str = "",
        description: str = "",
    ) -> bytes:
        """Build a privacy-safe RFC-5545 .ics calendar payload."""
        def _esc(val: str) -> str:
            return (
                (val or "")
                .replace("\\", "\\\\")
                .replace(";", "\\;")
                .replace(",", "\\,")
                .replace("\r\n", "\\n")
                .replace("\n", "\\n")
            )

        dt_stamp = utcnow().strftime("%Y%m%dT%H%M%SZ")
        dt_start = start_time.strftime("%Y%m%dT%H%M%S")
        dt_end = end_time.strftime("%Y%m%dT%H%M%S")
        lines = [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//EventLedger//Calendar//EN",
            "CALSCALE:GREGORIAN",
            "METHOD:PUBLISH",
            "BEGIN:VEVENT",
            f"UID:{_esc(uid)}@eventledger.local",
            f"DTSTAMP:{dt_stamp}",
            f"DTSTART:{dt_start}",
            f"DTEND:{dt_end}",
            f"SUMMARY:{_esc(summary)}",
            f"LOCATION:{_esc(location)}",
            f"DESCRIPTION:{_esc(description)}",
            "STATUS:CONFIRMED",
            "END:VEVENT",
            "END:VCALENDAR",
        ]
        return ("\r\n".join(lines) + "\r\n").encode("utf-8")

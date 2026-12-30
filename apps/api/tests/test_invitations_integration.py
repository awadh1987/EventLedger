import os
import tempfile
import uuid
from datetime import datetime, timedelta

_TEST_DB = os.path.join(tempfile.gettempdir(), "eventledger_invitations_test.db")
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{_TEST_DB}"
os.environ["APP_ENV"] = "test"
os.environ["DEBUG"] = "true"

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from app.core.database import AsyncSessionLocal, engine
from app.main import app
from app.models.base import Base
from app.models.events import Event, EventStatus, GatePass
from app.models.events_extensions import EventGuest, RsvpStatus
from app.models.users import User
from app.models.venue import Hall
from seed import seed_all


async def _reset_and_seed() -> None:
    assert "sqlite" in str(engine.url), f"Refusing destructive reset on non-SQLite DB: {engine.url}"
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    await seed_all()


@pytest.mark.asyncio
async def test_invitations_full_flow_auth_and_tenant_isolation():
    await _reset_and_seed()
    transport = ASGITransport(app=app)

    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        # 1. Standalone config & event (no tenant/event)
        r_cfg = await client.get("/api/v1/invitations/config")
        assert r_cfg.status_code == 200
        cfg = r_cfg.json()
        assert cfg["provider"] == "EventLedger"
        assert cfg["liveConfigured"] is True
        assert cfg["tenantConfigured"] is False

        r_ev_standalone = await client.get("/api/v1/invitations/event")
        assert r_ev_standalone.status_code == 200
        assert r_ev_standalone.json()["mode"] == "standalone"

        # 2. Register Tenant A and Tenant B
        r_a = await client.post(
            "/api/v1/public/tenants/register",
            json={
                "venue_name": "Palace Alpha",
                "slug": "palace-alpha",
                "owner_name": "Owner Alpha",
                "owner_phone": "+967771112233",
                "owner_email": "alpha@palace.local",
                "owner_password": "AlphaOwner@2026",
                "currency": "YER",
                "subscription_tier": "ENTERPRISE",
            },
        )
        assert r_a.status_code == 200, r_a.text
        a_data = r_a.json()
        a_tid = uuid.UUID(a_data["tenant_id"])
        a_owner_headers = {
            "Authorization": f"Bearer {a_data['access_token']}",
            "X-Tenant-Slug": "palace-alpha",
        }
        a_public_headers = {"X-Tenant-Slug": "palace-alpha"}

        r_b = await client.post(
            "/api/v1/public/tenants/register",
            json={
                "venue_name": "Palace Beta",
                "slug": "palace-beta",
                "owner_name": "Owner Beta",
                "owner_phone": "+967774445566",
                "owner_email": "beta@palace.local",
                "owner_password": "BetaOwner@2026",
                "currency": "YER",
                "subscription_tier": "ENTERPRISE",
            },
        )
        assert r_b.status_code == 200, r_b.text
        b_data = r_b.json()
        b_tid = uuid.UUID(b_data["tenant_id"])
        b_owner_headers = {
            "Authorization": f"Bearer {b_data['access_token']}",
            "X-Tenant-Slug": "palace-beta",
        }
        b_public_headers = {"X-Tenant-Slug": "palace-beta"}

        # Create one event in Tenant A
        async with AsyncSessionLocal() as db:
            hall_a = (await db.execute(select(Hall).where(Hall.tenant_id == a_tid))).scalars().first()
            owner_a = (
                await db.execute(select(User).where(User.tenant_id == a_tid, User.email == "alpha@palace.local"))
            ).scalar_one()
            if hall_a is None:
                hall_a = Hall(
                    tenant_id=a_tid,
                    name="Grand Courtyard",
                    name_ar="الفناء الكبير",
                    capacity_banquet=400,
                    capacity_theater=600,
                    base_price=500000,
                )
                db.add(hall_a)
                await db.flush()
            ev_a = Event(
                tenant_id=a_tid,
                hall_id=hall_a.id,
                primary_client_id=owner_a.id,
                event_code="WED-2027-A1",
                title="Arwa & Zaid Wedding",
                event_type="WEDDING",
                start_time=datetime.utcnow() + timedelta(days=30),
                end_time=datetime.utcnow() + timedelta(days=30, hours=6),
                status=EventStatus.CONFIRMED,
                guest_count=250,
            )
            db.add(ev_a)
            await db.commit()
            ev_a_id = str(ev_a.id)

        # 3. Event hydration works for Tenant A, returns 404 for Tenant B
        r_ev_a = await client.get(
            f"/api/v1/invitations/event?eventId={ev_a_id}", headers=a_public_headers
        )
        assert r_ev_a.status_code == 200, r_ev_a.text
        assert r_ev_a.json()["synced"] is True
        assert r_ev_a.json()["event"]["eventCode"] == "WED-2027-A1"

        r_ev_cross = await client.get(
            f"/api/v1/invitations/event?eventId={ev_a_id}", headers=b_public_headers
        )
        assert r_ev_cross.status_code == 404

        # 4. Unauthenticated auth-gated endpoints return 401
        assert (await client.get(f"/api/v1/invitations/rsvp?eventId={ev_a_id}", headers=a_public_headers)).status_code == 401
        assert (
            await client.post(
                "/api/v1/invitations/rsvp/checkin",
                headers=a_public_headers,
                json={"passCode": "EL-2027-1234", "checkedIn": True},
            )
        ).status_code == 401
        assert (
            await client.delete("/api/v1/invitations/guestbook/gb-test-1", headers=a_public_headers)
        ).status_code == 401

        # 5. Public RSVP submission persists EventGuest + GatePass
        r_rsvp = await client.post(
            "/api/v1/invitations/rsvp",
            headers=a_public_headers,
            json={
                "tenant": "palace-alpha",
                "eventId": ev_a_id,
                "record": {
                    "name": "Sofia Guest",
                    "email": "sofia@guest.example",
                    "choice": "accept",
                    "guests": "2",
                    "events": ["ceremony-banquet"],
                    "menu": "Royal Banquet",
                    "dietaryRequirements": ["halal", "nut-allergy", "invalid-tag"],
                    "note": "No pistachios please",
                    "travel": {
                        "arrivalDate": "2027-09-17",
                        "arrivalTime": "14:00",
                        "flightNumber": "iy 601",
                        "hotel": "Taj Sheba",
                        "needsShuttle": True,
                    },
                },
            },
        )
        assert r_rsvp.status_code == 200, r_rsvp.text
        rsvp_json = r_rsvp.json()
        assert rsvp_json["synced"] is True
        pass_code = rsvp_json["passCode"]
        rsvp_manage_token = rsvp_json["manageToken"]
        assert rsvp_json["qrToken"] is not None
        assert len(pass_code.split("-")[-1]) >= 8

        # Unauthenticated overwrite without manageToken is rejected (409) and leaks no qrToken
        r_rsvp_hijack = await client.post(
            "/api/v1/invitations/rsvp",
            headers=a_public_headers,
            json={
                "tenant": "palace-alpha",
                "eventId": ev_a_id,
                "record": {
                    "name": "Hijacker",
                    "email": "SOFIA@guest.example",
                    "choice": "decline",
                },
            },
        )
        assert r_rsvp_hijack.status_code == 409
        assert "qrToken" not in r_rsvp_hijack.text

        # Authorized RSVP update using manageToken succeeds
        r_rsvp_update = await client.post(
            "/api/v1/invitations/rsvp",
            headers=a_public_headers,
            json={
                "tenant": "palace-alpha",
                "eventId": ev_a_id,
                "manageToken": rsvp_manage_token,
                "record": {
                    "name": "Sofia Guest Updated",
                    "email": "SOFIA@guest.example",
                    "choice": "accept",
                    "guests": "3",
                    "dietaryRequirements": ["halal"],
                },
            },
        )
        assert r_rsvp_update.status_code == 200

        async with AsyncSessionLocal() as db:
            guests = (
                await db.execute(select(EventGuest).where(EventGuest.tenant_id == a_tid, EventGuest.event_id == uuid.UUID(ev_a_id)))
            ).scalars().all()
            assert len(guests) == 1
            assert guests[0].full_name == "Sofia Guest Updated"
            assert guests[0].rsvp_status == RsvpStatus.CONFIRMED
            assert guests[0].gate_pass_id is not None

        # 6. Authenticated owner reads RSVP list and checks in guest; Tenant B denied
        r_roster_b = await client.get(
            f"/api/v1/invitations/rsvp?eventId={ev_a_id}", headers=b_owner_headers
        )
        assert r_roster_b.status_code == 404

        r_roster_a = await client.get(
            f"/api/v1/invitations/rsvp?eventId={ev_a_id}", headers=a_owner_headers
        )
        assert r_roster_a.status_code == 200, r_roster_a.text
        assert r_roster_a.headers.get("cache-control", "").startswith("private, no-store")
        roster = r_roster_a.json()["rsvps"]
        assert len(roster) == 1
        assert roster[0]["checkedIn"] is False

        r_checkin = await client.post(
            "/api/v1/invitations/rsvp/checkin",
            headers=a_owner_headers,
            json={"eventId": ev_a_id, "passCode": pass_code, "checkedIn": True},
        )
        assert r_checkin.status_code == 200, r_checkin.text
        assert r_checkin.json()["checkedIn"] is True

        async with AsyncSessionLocal() as db:
            gp = (
                await db.execute(select(GatePass).where(GatePass.tenant_id == a_tid, GatePass.event_id == uuid.UUID(ev_a_id)))
            ).scalar_one()
            assert gp.is_checked_in is True
            assert gp.checked_in_at is not None

        # 7. Gift Registry reserve -> arbitrary item 404 -> duplicate 409 -> unauth release 401 -> token release 200
        r_res_arb = await client.post(
            "/api/v1/invitations/registry/reserve",
            headers=a_public_headers,
            json={
                "tenant": "palace-alpha",
                "eventId": ev_a_id,
                "giftId": "evil-arbitrary-item",
                "guestName": "Intruder",
            },
        )
        assert r_res_arb.status_code == 404

        r_res = await client.post(
            "/api/v1/invitations/registry/reserve",
            headers=a_public_headers,
            json={
                "tenant": "palace-alpha",
                "eventId": ev_a_id,
                "giftId": "gift-sanaa-dallah",
                "guestName": "Tariq",
                "guestNote": "Mabrook!",
            },
        )
        assert r_res.status_code == 200, r_res.text
        assert r_res.json()["synced"] is True
        reg_manage_token = r_res.json()["manageToken"]

        r_res_dup = await client.post(
            "/api/v1/invitations/registry/reserve",
            headers=a_public_headers,
            json={
                "tenant": "palace-alpha",
                "eventId": ev_a_id,
                "giftId": "gift-sanaa-dallah",
                "guestName": "Another Guest",
            },
        )
        assert r_res_dup.status_code == 409

        r_reg_list = await client.get(
            f"/api/v1/invitations/registry?eventId={ev_a_id}", headers=a_public_headers
        )
        assert r_reg_list.status_code == 200
        assert len(r_reg_list.json()["items"]) == 1
        assert r_reg_list.json()["items"][0]["reservedBy"] == "Tariq"

        r_rel_unauth = await client.post(
            "/api/v1/invitations/registry/release",
            headers=a_public_headers,
            json={"tenant": "palace-alpha", "eventId": ev_a_id, "giftId": "gift-sanaa-dallah"},
        )
        assert r_rel_unauth.status_code == 401

        r_rel = await client.post(
            "/api/v1/invitations/registry/release",
            headers=a_public_headers,
            json={
                "tenant": "palace-alpha",
                "eventId": ev_a_id,
                "giftId": "gift-sanaa-dallah",
                "manageToken": reg_manage_token,
            },
        )
        assert r_rel.status_code == 200

        # 8. Guestbook create -> duplicate overwrite 409 -> list -> cross-tenant delete 404 -> owner delete 200 -> resurrection 409
        r_gb = await client.post(
            "/api/v1/invitations/guestbook",
            headers=a_public_headers,
            json={
                "tenant": "palace-alpha",
                "eventId": ev_a_id,
                "entry": {
                    "id": "gb-test-1",
                    "name": "Fatima",
                    "relation": "Family",
                    "message": "Wishing you both endless blessings!",
                    "seal": "olive",
                },
            },
        )
        assert r_gb.status_code == 200, r_gb.text

        r_gb_dup = await client.post(
            "/api/v1/invitations/guestbook",
            headers=a_public_headers,
            json={
                "tenant": "palace-alpha",
                "eventId": ev_a_id,
                "entry": {
                    "id": "gb-test-1",
                    "name": "Defacer",
                    "message": "Overwritten!",
                    "seal": "olive",
                },
            },
        )
        assert r_gb_dup.status_code == 409

        r_gb_list = await client.get(
            f"/api/v1/invitations/guestbook?eventId={ev_a_id}", headers=a_public_headers
        )
        assert r_gb_list.status_code == 200
        assert len(r_gb_list.json()["entries"]) == 1

        r_gb_del_b = await client.delete(
            "/api/v1/invitations/guestbook/gb-test-1", headers=b_owner_headers
        )
        assert r_gb_del_b.status_code == 404

        r_gb_del_a = await client.delete(
            "/api/v1/invitations/guestbook/gb-test-1", headers=a_owner_headers
        )
        assert r_gb_del_a.status_code == 200

        r_gb_after = await client.get(
            f"/api/v1/invitations/guestbook?eventId={ev_a_id}", headers=a_public_headers
        )
        assert r_gb_after.json()["entries"] is None

        # Deleted guestbook entry cannot be resurrected via POST
        r_gb_resurrect = await client.post(
            "/api/v1/invitations/guestbook",
            headers=a_public_headers,
            json={
                "tenant": "palace-alpha",
                "eventId": ev_a_id,
                "entry": {
                    "id": "gb-test-1",
                    "name": "Resurrector",
                    "message": "Back from the dead!",
                    "seal": "olive",
                },
            },
        )
        assert r_gb_resurrect.status_code == 409

        # Cross-tenant RSVP attempt fails 404
        r_rsvp_cross = await client.post(
            "/api/v1/invitations/rsvp",
            headers=b_public_headers,
            json={
                "tenant": "palace-beta",
                "eventId": ev_a_id,
                "record": {"name": "Intruder", "email": "x@y.com", "choice": "accept"},
            },
        )
        assert r_rsvp_cross.status_code == 404

"""Regression tests for the 5-part Combined UI, Calendar, Hold Normalization, QR-Print & PDF-Letterhead Pass."""
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import os
import secrets
import tempfile
import uuid

_RUN_ID = uuid.uuid4().hex[:8]
_TEST_DB = os.path.join(tempfile.gettempdir(), f"eventledger_test_ui_pdf_{_RUN_ID}.db")
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{_TEST_DB}"
os.environ["APP_ENV"] = "test"
os.environ["DEBUG"] = "true"

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import select

from app.core.config import settings
from app.core.database import AsyncSessionLocal, engine
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.accounting import (
    DepositStatus,
    Invoice,
    InvoiceStatus,
    PaymentMilestone,
)
from app.models.base import Base, utcnow
from app.models.events import Event, EventStatus, GatePass
from app.models.events_extensions import EventContract, EventGuest
from app.models.tenant import (
    PlatformInvoice,
    SubscriptionStatus,
    SubscriptionTier,
    Tenant,
    TenantBranding,
)
from app.models.users import ClientProfile, StaffProfile, StaffRole, User, UserType
from app.models.venue import Hall
from app.routers.public_onboarding import seed_tenant_defaults
from app.services.hold_policy_service import HoldPolicyService, filter_active_blocking_events
from app.workers.celery_tasks import _expire_hold_async

settings.DEBUG = True


@pytest_asyncio.fixture(scope="module", autouse=True)
async def setup_ui_pdf_db():
    assert "sqlite" in str(engine.url), f"Refusing test DDL on non-sqlite URL: {engine.url}"
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    yield
    await engine.dispose()
    if os.path.exists(_TEST_DB):
        os.remove(_TEST_DB)


def _hdr(user: User, realm: str, tenant_slug: str | None = None, staff_role: StaffRole | None = None) -> dict[str, str]:
    tok = create_access_token(user.id, user.tenant_id, user.user_type, staff_role)
    h = {"Authorization": f"Bearer {tok}", "X-Portal-Realm": realm}
    if tenant_slug:
        h["X-Tenant-Slug"] = tenant_slug
    return h


def _rand_phone(prefix: str = "+96777") -> str:
    return f"{prefix}{secrets.randbelow(9000000) + 1000000}"


async def _seed_bundle(slug_prefix: str = "alrawdah", *, corrupt_logo: bool = False):
    slug = f"{slug_prefix}-{uuid.uuid4().hex[:6]}"
    async with AsyncSessionLocal() as db:
        sa = User(
            tenant_id=None,
            user_type=UserType.SUPER_ADMIN,
            email=f"sa-{slug}@eventledger.test",
            phone=_rand_phone("+96770"),
            password_hash=hash_password("SuperPass123!"),
            full_name="Platform Super Admin",
            phone_verified=True,
            is_active=True,
        )
        db.add(sa)

        t = Tenant(
            name=f"قصر الروضة | Al-Rawdah Palace ({slug})",
            slug=slug,
            subscription_tier=SubscriptionTier.PRO,
            subscription_status=SubscriptionStatus.ACTIVE,
            max_halls=5,
            max_staff_users=25,
            max_monthly_bookings=200,
            monthly_whatsapp_quota=2000,
            currency="YER",
            tax_rate=Decimal("5.00"),
            is_active=True,
            settings={
                "publicAgendaEnabled": True,
                "publicAgendaRequiresApproval": True,
                "city_ar": "صنعاء",
                "city_en": "Sana'a",
                "address_ar": "شارع حدة",
                "address_en": "Hadda Street",
                "phone": "+9671234567",
            },
        )
        db.add(t)
        await db.flush()
        await seed_tenant_defaults(db, t.id)

        if corrupt_logo:
            branding = (
                await db.execute(select(TenantBranding).where(TenantBranding.tenant_id == t.id))
            ).scalar_one_or_none()
            if branding:
                branding.logo_light_url = "/media/does-not-exist-corrupt-logo.png"
                branding.logo_dark_url = "/media/missing-dark-logo.png"

        hall_main = Hall(
            tenant_id=t.id,
            name="Grand Hall A",
            name_ar="القاعة الكبرى",
            capacity_banquet=400,
            capacity_theater=600,
            base_price=Decimal("200000.00"),
            morning_price=Decimal("100000.00"),
            evening_price=Decimal("140000.00"),
            full_day_price=Decimal("200000.00"),
            cleaning_buffer_minutes=0,
        )
        hall_vip = Hall(
            tenant_id=t.id,
            name="Royal Lounge",
            name_ar="الديوان الملكي",
            capacity_banquet=150,
            capacity_theater=220,
            base_price=Decimal("120000.00"),
            cleaning_buffer_minutes=0,
        )
        db.add_all([hall_main, hall_vip])
        await db.flush()

        pw = hash_password("Pass12345!")
        owner = User(
            tenant_id=t.id,
            user_type=UserType.INTERNAL_STAFF,
            email=f"owner-{slug}@eventledger.test",
            phone=_rand_phone("+96771"),
            password_hash=pw,
            full_name="مدير القاعة",
            phone_verified=True,
            is_active=True,
        )
        sec_user = User(
            tenant_id=t.id,
            user_type=UserType.INTERNAL_STAFF,
            email=f"sec-{slug}@eventledger.test",
            phone=_rand_phone("+96772"),
            password_hash=pw,
            full_name="مشرف البوابة",
            phone_verified=True,
            is_active=True,
        )
        client_u = User(
            tenant_id=t.id,
            user_type=UserType.CLIENT_PRIMARY,
            email=f"secret-client-{slug}@example.com",
            phone=_rand_phone("+96777"),
            password_hash=pw,
            full_name="العميل السري الخاص",
            phone_verified=True,
            is_active=True,
        )
        db.add_all([owner, sec_user, client_u])
        await db.flush()

        db.add_all(
            [
                StaffProfile(user_id=owner.id, role=StaffRole.OWNER, department="Management"),
                StaffProfile(user_id=sec_user.id, role=StaffRole.SECURITY, department="Security"),
                ClientProfile(user_id=client_u.id),
            ]
        )

        # Anchor inside next 30 days so months=3 calendar window always includes ev_day and full_day
        today_utc = datetime.now(timezone.utc).date()
        ev_day = today_utc + timedelta(days=16)
        full_day = today_utc + timedelta(days=17)

        ev_evening = Event(
            tenant_id=t.id,
            hall_id=hall_main.id,
            primary_client_id=client_u.id,
            event_code=f"EV-EVE-{uuid.uuid4().hex[:5].upper()}",
            title="حفل زفاف مسائي معتمد",
            event_type="WEDDING",
            start_time=datetime.combine(ev_day, datetime.min.time()).replace(hour=17, minute=0),
            end_time=datetime.combine(ev_day, datetime.min.time()).replace(hour=23, minute=0),
            status=EventStatus.CONFIRMED,
            guest_count=320,
            show_on_public_agenda=True,
            public_agenda_status="PENDING",
            public_agenda_display_mode="EVENT_AND_HALL",
        )
        ev_fullday = Event(
            tenant_id=t.id,
            hall_id=hall_main.id,
            primary_client_id=client_u.id,
            event_code=f"EV-FULL-{uuid.uuid4().hex[:5].upper()}",
            title="مؤتمر يوم كامل",
            event_type="CONFERENCE",
            start_time=datetime.combine(full_day, datetime.min.time()).replace(hour=9, minute=0),
            end_time=datetime.combine(full_day, datetime.min.time()).replace(hour=23, minute=0),
            status=EventStatus.CONFIRMED,
            guest_count=380,
            show_on_public_agenda=False,
            public_agenda_status="NONE",
        )
        db.add_all([ev_evening, ev_fullday])
        await db.flush()

        inv = Invoice(
            tenant_id=t.id,
            event_id=ev_evening.id,
            invoice_number=f"INV-{slug.upper()}-001",
            subtotal=Decimal("140000.00"),
            discount_percent=Decimal("0.00"),
            discount_amount=Decimal("0.00"),
            tax_amount=Decimal("7000.00"),
            total_amount=Decimal("147000.00"),
            security_deposit_amount=Decimal("25000.00"),
            deposit_status=DepositStatus.UNPAID,
            status=InvoiceStatus.ISSUED,
            line_items_json=[
                {"label_ar": "القاعة الكبرى - الفترة المسائية", "label_en": "Grand Hall Evening", "quantity": 1, "unit_price": 140000, "total": 140000}
            ],
        )
        db.add(inv)
        await db.flush()

        ms = PaymentMilestone(
            tenant_id=t.id,
            invoice_id=inv.id,
            title="Booking Deposit",
            amount_due=Decimal("73500.00"),
            due_date=utcnow() + timedelta(days=3),
            is_security_deposit=False,
        )
        contract = EventContract(
            tenant_id=t.id,
            event_id=ev_evening.id,
            contract_number=f"CNT-{slug.upper()}-001",
            terms_ar="شروط التعاقد المعتمدة",
            terms_en="Approved Venue Agreement Terms",
            status="DRAFT",
        )
        now = utcnow()
        pass_valid = GatePass(
            tenant_id=t.id,
            event_id=ev_evening.id,
            pass_type="VIP_PASS",
            clearance_category="VIP",
            holder_name="ضيف كبار الشخصيات",
            clearance_status="APPROVED",
            qr_token=f"QR-{ev_evening.event_code}-VAL01",
            valid_from=now - timedelta(hours=1),
            valid_until=now + timedelta(hours=5),
            is_checked_in=False,
        )
        pass_expired = GatePass(
            tenant_id=t.id,
            event_id=ev_evening.id,
            pass_type="GUEST_PASS",
            clearance_category="GUEST",
            holder_name="تصريح منتهي الصلاحية",
            clearance_status="APPROVED",
            qr_token=f"QR-{ev_evening.event_code}-EXP02",
            valid_from=now - timedelta(hours=8),
            valid_until=now - timedelta(hours=2),
            is_checked_in=False,
        )
        pass_future = GatePass(
            tenant_id=t.id,
            event_id=ev_evening.id,
            pass_type="GUEST_PASS",
            clearance_category="GUEST",
            holder_name="تصريح مستقبلي",
            clearance_status="APPROVED",
            qr_token=f"QR-{ev_evening.event_code}-FUT03",
            valid_from=now + timedelta(hours=4),
            valid_until=now + timedelta(hours=9),
            is_checked_in=False,
        )
        plat_inv = PlatformInvoice(
            tenant_id=t.id,
            invoice_number=f"SUB-{now.year}-{uuid.uuid4().hex[:5].upper()}",
            subscription_tier=SubscriptionTier.PRO.value,
            billing_cycle="MONTHLY",
            amount=Decimal("199.00"),
            currency="USD",
            status="ISSUED",
            issued_at=now,
            due_date=now + timedelta(days=14),
        )
        db.add_all([ms, contract, pass_valid, pass_expired, pass_future, plat_inv])
        await db.flush()
        db.add_all(
            [
                EventGuest(
                    tenant_id=t.id,
                    event_id=ev_evening.id,
                    full_name=pass_valid.holder_name,
                    vip_tier="VIP",
                    gate_pass_id=pass_valid.id,
                ),
                EventGuest(
                    tenant_id=t.id,
                    event_id=ev_evening.id,
                    full_name=pass_expired.holder_name,
                    vip_tier="STANDARD",
                    gate_pass_id=pass_expired.id,
                ),
                EventGuest(
                    tenant_id=t.id,
                    event_id=ev_evening.id,
                    full_name=pass_future.holder_name,
                    vip_tier="STANDARD",
                    gate_pass_id=pass_future.id,
                ),
            ]
        )
        await db.commit()

        return {
            "slug": slug,
            "tenant": t,
            "hall_main": hall_main,
            "hall_vip": hall_vip,
            "sa": sa,
            "owner": owner,
            "sec": sec_user,
            "client": client_u,
            "ev_day": ev_day,
            "full_day": full_day,
            "ev_evening": ev_evening,
            "ev_fullday": ev_fullday,
            "inv": inv,
            "contract": contract,
            "pass_valid": pass_valid,
            "pass_expired": pass_expired,
            "pass_future": pass_future,
            "plat_inv": plat_inv,
        }


@pytest.mark.asyncio
async def test_three_month_booked_rose_status_and_public_agenda_alignment():
    b = await _seed_bundle("alrawdah")
    owner_hdr = _hdr(b["owner"], "STAFF", b["slug"], StaffRole.OWNER)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        # Approve public agenda for evening booking
        r_app = await ac.post(
            f"/api/v1/erp/bookings/{b['ev_evening'].id}/public-agenda",
            headers=owner_hdr,
            json={"action": "APPROVE"},
        )
        assert r_app.status_code == 200, r_app.text

        # Query 3-month calendar and public tenant agenda
        r_cal = await ac.get(
            f"/api/v1/public/calendar/three-month?tenant_slug={b['slug']}&months=3"
        )
        assert r_cal.status_code == 200, r_cal.text
        cal_data = r_cal.json()
        hall_days = cal_data["days"][str(b["hall_main"].id)]

        eve_entry = next(d for d in hall_days if d["date"] == b["ev_day"].isoformat())
        assert eve_entry["status"] == "PARTIALLY_BOOKED"
        assert eve_entry["booking_state"] == "PARTIALLY_BOOKED"
        assert eve_entry["has_confirmed_booking"] is True
        assert "EVENING_17_23" in eve_entry["booked_slots"]
        assert eve_entry["available_slots"] == ["MORNING_09_15"]
        assert len(eve_entry["occupied_events"]) == 1
        assert eve_entry["occupied_events"][0]["public_status"] == "BOOKED"
        assert eve_entry["occupied_events"][0]["slot_window"] == "17:00\u201323:00"

        full_entry = next(d for d in hall_days if d["date"] == b["full_day"].isoformat())
        assert full_entry["status"] == "BOOKED"
        assert full_entry["booking_state"] == "BOOKED"
        assert full_entry["has_confirmed_booking"] is True
        assert full_entry["available_slots"] == []

        r_ag = await ac.get(f"/api/v1/public/tenants/{b['slug']}/agenda")
        assert r_ag.status_code == 200, r_ag.text
        ag_items = r_ag.json()["items"]
        assert any(it["id"] == str(b["ev_evening"].id) for it in ag_items)

        # Ensure zero PII/financial leakage on both public endpoints
        raw_cal = str(cal_data)
        raw_ag = str(ag_items)
        for pii in (b["client"].phone, b["client"].email, b["client"].full_name):
            assert pii not in raw_cal
            assert pii not in raw_ag
        assert "guest_count" not in str(eve_entry["occupied_events"])
        assert "total_amount" not in str(eve_entry["occupied_events"])


@pytest.mark.asyncio
async def test_hold_48h_record_and_api_normalization_to_hold_12h():
    b = await _seed_bundle("holdnorm")
    owner_hdr = _hdr(b["owner"], "STAFF", b["slug"], StaffRole.OWNER)
    client_hdr = _hdr(b["client"], "CLIENT", b["slug"])

    legacy_day = datetime.now(timezone.utc).date() + timedelta(days=24)
    async with AsyncSessionLocal() as db:
        legacy_ev = Event(
            tenant_id=b["tenant"].id,
            hall_id=b["hall_vip"].id,
            primary_client_id=b["client"].id,
            event_code=f"EV-LEG-{uuid.uuid4().hex[:5].upper()}",
            title="Legacy Hold Row",
            event_type="WEDDING",
            start_time=datetime.combine(legacy_day, datetime.min.time()).replace(hour=17, minute=0),
            end_time=datetime.combine(legacy_day, datetime.min.time()).replace(hour=22, minute=0),
            status=EventStatus.HOLD_48H,
            hold_expires_at=None,
            guest_count=80,
        )
        db.add(legacy_ev)
        await db.commit()
        legacy_id = legacy_ev.id

        updated_count = await HoldPolicyService.normalize_legacy_hold_records(db)
        assert updated_count >= 1
        refreshed = (await db.execute(select(Event).where(Event.id == legacy_id))).scalar_one()
        assert refreshed.status == EventStatus.HOLD_12H
        assert refreshed.hold_expires_at is not None

    hold_day = datetime.now(timezone.utc).date() + timedelta(days=27)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        r_hold = await ac.post(
            "/api/v1/bookings/hold",
            headers={"X-Tenant-Slug": b["slug"]},
            json={
                "hall_id": str(b["hall_vip"].id),
                "event_title": "Normalized New Hold",
                "event_type": "CONFERENCE",
                "start_time": f"{hold_day.isoformat()}T17:00:00",
                "end_time": f"{hold_day.isoformat()}T23:00:00",
                "guest_count": 100,
                "client_full_name": b["client"].full_name,
                "client_phone": b["client"].phone,
                "client_email": b["client"].email,
                "payment_mode": "HOLD_48H",
            },
        )
        assert r_hold.status_code == 200, r_hold.text
        h_json = r_hold.json()
        assert h_json["status"] == "HOLD_12H"
        assert h_json["booking"]["status"] == "HOLD_12H"

        # Query both legacy status filter and normalized filter
        for filter_status in ("HOLD_48H", "HOLD_12H"):
            r_list = await ac.get(
                f"/api/v1/bookings/events?status={filter_status}",
                headers=owner_hdr,
            )
            assert r_list.status_code == 200, r_list.text
            items = r_list.json()
            assert len(items) >= 2
            assert all(it["status"] == "HOLD_12H" for it in items)
            assert "HOLD_48H" not in str(items)

        r_portal = await ac.get("/api/v1/portal/events", headers=client_hdr)
        assert r_portal.status_code == 200, r_portal.text
        assert "HOLD_48H" not in str(r_portal.json())


@pytest.mark.asyncio
async def test_qr_pass_pdf_validity_window_gate_expiry_guards_and_ics_exports():
    b = await _seed_bundle("qrpdf")
    b_other = await _seed_bundle("other")
    owner_hdr = _hdr(b["owner"], "STAFF", b["slug"], StaffRole.OWNER)
    sec_hdr = _hdr(b["sec"], "STAFF", b["slug"], StaffRole.SECURITY)
    client_hdr = _hdr(b["client"], "CLIENT", b["slug"])
    other_owner_hdr = _hdr(b_other["owner"], "STAFF", b_other["slug"], StaffRole.OWNER)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        # Approve evening event on public agenda for public .ics test
        assert (
            await ac.post(
                f"/api/v1/erp/bookings/{b['ev_evening'].id}/public-agenda",
                headers=owner_hdr,
                json={"action": "APPROVE"},
            )
        ).status_code == 200

        # 1. Pass payloads include validity windows, SINGLE_ENTRY, validity_state, and pdf_url
        r_ov = await ac.get(f"/api/v1/security/events/{b['ev_evening'].id}/overview", headers=sec_hdr)
        assert r_ov.status_code == 200, r_ov.text
        ov_passes = r_ov.json()["passes"]
        p_val_ov = next(p for p in ov_passes if p["id"] == str(b["pass_valid"].id))
        assert p_val_ov["entry_allowance"] == "SINGLE_ENTRY"
        assert p_val_ov["validity_state"] == "VALID"
        assert p_val_ov["valid_from"]
        assert p_val_ov["valid_until"]
        assert f"/api/v1/exports/passes/{b['pass_valid'].id}/pdf" in p_val_ov["pdf_url"]

        r_guests = await ac.get(f"/api/v1/portal/events/{b['ev_evening'].id}/guests", headers=client_hdr)
        assert r_guests.status_code == 200, r_guests.text
        guest_payload = r_guests.json()
        guest_passes = guest_payload["items"] if isinstance(guest_payload, dict) else guest_payload
        p_exp_cl = next(
            p
            for p in guest_passes
            if str(b["pass_expired"].id) in (str(p.get("pass_id") or ""), str(p.get("gate_pass_id") or ""), str(p.get("id") or ""))
        )
        assert p_exp_cl["entry_allowance"] == "SINGLE_ENTRY"
        assert p_exp_cl["validity_state"] == "EXPIRED"

        # 2. Printable Gate Pass PDF for staff & owning client; blocked for other tenant
        for hdr in (sec_hdr, client_hdr):
            for loc in ("ar", "en"):
                r_pdf = await ac.get(
                    f"/api/v1/exports/passes/{b['pass_valid'].id}/pdf?locale={loc}",
                    headers=hdr,
                )
                assert r_pdf.status_code == 200, r_pdf.text
                assert r_pdf.headers["content-type"].startswith("application/pdf")
                assert r_pdf.content.startswith(b"%PDF-")
                assert b["pass_valid"].qr_token.encode() in r_pdf.content
                assert b"SINGLE_ENTRY" in r_pdf.content
                assert b"Powered by EventLedger" in r_pdf.content

        assert (
            await ac.get(
                f"/api/v1/exports/passes/{b['pass_valid'].id}/pdf?locale=en",
                headers=other_owner_hdr,
            )
        ).status_code == 404

        # 3. AI Gate verify & Gate check-in enforce EXPIRED and NOT_YET_VALID
        r_v_exp = await ac.post(
            "/api/v1/agent/gate/verify",
            headers=sec_hdr,
            json={"qr_payload": b["pass_expired"].qr_token, "locale": "ar", "stage_checkin_proposal": True},
        )
        assert r_v_exp.status_code == 200, r_v_exp.text
        v_exp = r_v_exp.json()
        assert v_exp["verdict"] == "EXPIRED"
        assert v_exp["reason_code"] == "PASS_EXPIRED"
        assert v_exp["can_enter"] is False
        assert v_exp["pending_action"] is None
        assert bool(v_exp["spoken_announcement"])

        r_v_fut = await ac.post(
            "/api/v1/agent/gate/verify",
            headers=sec_hdr,
            json={"qr_payload": b["pass_future"].qr_token, "locale": "en", "stage_checkin_proposal": True},
        )
        assert r_v_fut.status_code == 200, r_v_fut.text
        v_fut = r_v_fut.json()
        assert v_fut["verdict"] == "NOT_YET_VALID"
        assert v_fut["reason_code"] == "PASS_NOT_YET_VALID"
        assert v_fut["can_enter"] is False
        assert v_fut["pending_action"] is None
        assert bool(v_fut["spoken_announcement"])

        r_ci_exp = await ac.post(
            "/api/v1/gate/check-in",
            headers=sec_hdr,
            json={"qr_token": b["pass_expired"].qr_token},
        )
        assert r_ci_exp.status_code == 200, r_ci_exp.text
        assert r_ci_exp.json()["result"] == "EXPIRED"

        r_ci_fut = await ac.post(
            "/api/v1/gate/check-in",
            headers=sec_hdr,
            json={"qr_token": b["pass_future"].qr_token},
        )
        assert r_ci_fut.status_code == 200, r_ci_fut.text
        assert r_ci_fut.json()["result"] == "NOT_YET_VALID"

        # 4. Privacy-safe .ics exports (Public Agenda & Client Portal)
        r_ics_pub = await ac.get(f"/api/v1/public/agenda/{b['ev_evening'].id}/calendar.ics?locale=ar")
        assert r_ics_pub.status_code == 200, r_ics_pub.text
        assert r_ics_pub.headers["content-type"].startswith("text/calendar")
        ics_pub_txt = r_ics_pub.text
        assert "BEGIN:VCALENDAR" in ics_pub_txt
        assert "BEGIN:VEVENT" in ics_pub_txt
        assert b["client"].phone not in ics_pub_txt
        assert b["client"].email not in ics_pub_txt
        assert b["client"].full_name not in ics_pub_txt

        # Unapproved/private event blocked from public .ics
        assert (
            await ac.get(f"/api/v1/public/agenda/{b['ev_fullday'].id}/calendar.ics")
        ).status_code == 404

        r_ics_port = await ac.get(
            f"/api/v1/portal/events/{b['ev_evening'].id}/calendar.ics?locale=en",
            headers=client_hdr,
        )
        assert r_ics_port.status_code == 200, r_ics_port.text
        assert r_ics_port.headers["content-type"].startswith("text/calendar")
        assert "BEGIN:VCALENDAR" in r_ics_port.text
        assert "BEGIN:VEVENT" in r_ics_port.text


@pytest.mark.asyncio
async def test_unified_brand_letterhead_across_platform_and_tenant_pdfs_with_safe_logo_fallback():
    b = await _seed_bundle("letterhead", corrupt_logo=True)
    sa_hdr = _hdr(b["sa"], "PLATFORM")
    owner_hdr = _hdr(b["owner"], "STAFF", b["slug"], StaffRole.OWNER)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        # Create one Platform agent conversation and one Tenant staff agent conversation
        r_sa_chat = await ac.post(
            "/api/v1/agent/chat/stream?stream=false",
            headers=sa_hdr,
            json={"message": "Summarize active venues across the platform", "locale": "en"},
        )
        assert r_sa_chat.status_code == 200, r_sa_chat.text
        sa_j = r_sa_chat.json()
        sa_conv_id = sa_j.get("conversation_id") or (sa_j.get("conversation") or {}).get("id")
        if not sa_conv_id:
            sa_conv_id = (await ac.get("/api/v1/agent/conversations", headers=sa_hdr)).json()["items"][0]["id"]

        r_st_chat = await ac.post(
            "/api/v1/agent/chat/stream?stream=false",
            headers=owner_hdr,
            json={"message": "Summarize today bookings", "locale": "en"},
        )
        assert r_st_chat.status_code == 200, r_st_chat.text
        st_j = r_st_chat.json()
        staff_conv_id = st_j.get("conversation_id") or (st_j.get("conversation") or {}).get("id")
        if not staff_conv_id:
            staff_conv_id = (await ac.get("/api/v1/agent/conversations", headers=owner_hdr)).json()["items"][0]["id"]

        # Platform-scoped PDFs
        for plat_url in (
            f"/api/v1/exports/platform-invoices/{b['plat_inv'].id}/pdf?locale=ar",
            f"/api/v1/exports/platform-invoices/{b['plat_inv'].id}/pdf?locale=en",
            f"/api/v1/agent/conversations/{sa_conv_id}/export/pdf?locale=ar",
            f"/api/v1/agent/conversations/{sa_conv_id}/export/pdf?locale=en",
        ):
            rp = await ac.get(plat_url, headers=sa_hdr)
            assert rp.status_code == 200, f"Platform PDF failed ({plat_url}): {rp.status_code} {rp.text}"
            assert rp.headers["content-type"].startswith("application/pdf")
            assert rp.content.startswith(b"%PDF-")
            assert b"EventLedger" in rp.content
            assert b"PLATFORM SOVEREIGN" in rp.content

        # Tenant-scoped PDFs with missing/corrupt logo_light_url falling back cleanly
        for tenant_url, hdr in (
            (f"/api/v1/exports/invoices/{b['inv'].id}/pdf?locale=en", owner_hdr),
            (f"/api/v1/exports/invoices/{b['inv'].id}/pdf?locale=ar", owner_hdr),
            (f"/api/v1/exports/contracts/{b['ev_evening'].id}/pdf?locale=en", owner_hdr),
            (f"/api/v1/exports/events/{b['ev_evening'].id}/deposit-settlement.pdf?locale=en", owner_hdr),
            (f"/api/v1/exports/events/{b['ev_evening'].id}/beo.pdf?locale=en", owner_hdr),
            (f"/api/v1/exports/passes/{b['pass_valid'].id}/pdf?locale=en", owner_hdr),
            (f"/api/v1/agent/conversations/{staff_conv_id}/export/pdf?locale=en", owner_hdr),
        ):
            rt = await ac.get(tenant_url, headers=hdr)
            assert rt.status_code == 200, f"Tenant PDF failed ({tenant_url}): {rt.status_code} {rt.text}"
            assert rt.headers["content-type"].startswith("application/pdf")
            assert rt.content.startswith(b"%PDF-")
            assert b"Al-Rawdah Palace" in rt.content
            assert b"Powered by EventLedger" in rt.content


@pytest.mark.asyncio
async def test_immediate_deposit_under_review_hold_protection():
    b = await _seed_bundle("underrev")
    imm_day = datetime.now(timezone.utc).date() + timedelta(days=29)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        r_imm = await ac.post(
            "/api/v1/bookings/hold",
            headers={"X-Tenant-Slug": b["slug"]},
            json={
                "hall_id": str(b["hall_vip"].id),
                "event_title": "Immediate Deposit Under Review",
                "event_type": "WEDDING",
                "start_time": f"{imm_day.isoformat()}T17:00:00",
                "end_time": f"{imm_day.isoformat()}T23:00:00",
                "guest_count": 120,
                "client_full_name": b["client"].full_name,
                "client_phone": b["client"].phone,
                "client_email": b["client"].email,
                "payment_mode": "IMMEDIATE_DEPOSIT",
                "selected_payment_method": "KURAIMI_BANK",
                "transfer_reference": "TXN-998877",
            },
        )
        assert r_imm.status_code == 200, r_imm.text
        imm_json = r_imm.json()
        assert imm_json["status"] == "HOLD_12H"
        assert imm_json["invoice"]["invoice_number"].startswith("INV-")
        assert imm_json["contract"]["contract_number"].startswith("CTR-")
        assert imm_json["milestones"][0]["status"] == "UNDER_REVIEW"
        imm_event_id = uuid.UUID(imm_json["event_id"])

    # Simulate past hold deadline -> UNDER_REVIEW deposit proof protects hold from auto-expiration
    async with AsyncSessionLocal() as db:
        ev = (await db.execute(select(Event).where(Event.id == imm_event_id))).scalar_one()
        ev.hold_expires_at = utcnow() - timedelta(hours=2)
        await db.commit()

        kept = await filter_active_blocking_events(db, b["tenant"], [ev])
        assert any(x.id == imm_event_id for x in kept)

    exp_res = await _expire_hold_async(str(imm_event_id))
    assert exp_res == "PAID_OR_UNDER_REVIEW"

    async with AsyncSessionLocal() as db:
        ev_after = (await db.execute(select(Event).where(Event.id == imm_event_id))).scalar_one()
        assert ev_after.status == EventStatus.HOLD_12H


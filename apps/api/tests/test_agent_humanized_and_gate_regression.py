"""Regression suite for humanized Smart Hall Assistant (مساعد القاعة الذكي) & Gate QR clearance."""
from datetime import timedelta
from decimal import Decimal
import io
import json
import os
import shutil
import tempfile
import uuid

_RUN_ID = uuid.uuid4().hex[:8]
_TEST_DB = os.path.join(tempfile.gettempdir(), f"eventledger_test_agent_human_{_RUN_ID}.db")
_TEST_AGENT_STORAGE = os.path.join(tempfile.gettempdir(), f"eventledger_agent_human_{_RUN_ID}")
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{_TEST_DB}"
os.environ["APP_ENV"] = "test"
os.environ["DEBUG"] = "true"
os.environ["AGENT_STORAGE_DIR"] = _TEST_AGENT_STORAGE

from httpx import ASGITransport, AsyncClient
from PIL import Image, PngImagePlugin
import pytest
import pytest_asyncio

from app.core.config import settings
from app.core.database import AsyncSessionLocal, engine
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.base import Base, utcnow
from app.models.events import Event, EventStatus, GatePass
from app.models.tenant import SubscriptionStatus, SubscriptionTier, Tenant
from app.models.users import ClientProfile, StaffProfile, StaffRole, User, UserType
from app.models.venue import Hall
from app.routers.public_onboarding import seed_tenant_defaults

settings.DEBUG = True
settings.AGENT_STORAGE_DIR = _TEST_AGENT_STORAGE


@pytest_asyncio.fixture(scope="module", autouse=True)
async def setup_agent_human_db():
    assert "sqlite" in str(engine.url)
    os.makedirs(_TEST_AGENT_STORAGE, exist_ok=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    yield
    await engine.dispose()
    if os.path.exists(_TEST_DB):
        os.remove(_TEST_DB)
    shutil.rmtree(_TEST_AGENT_STORAGE, ignore_errors=True)


def _make_blank_png() -> bytes:
    img = Image.new("RGB", (120, 60), color=(248, 245, 238))
    meta = PngImagePlugin.PngInfo()
    meta.add_text("OCR_TEXT", "Gate camera capture")
    buf = io.BytesIO()
    img.save(buf, format="PNG", pnginfo=meta)
    return buf.getvalue()


def _hdr(user: User, realm: str, tenant_slug: str | None = None, staff_role: StaffRole | None = None) -> dict[str, str]:
    tok = create_access_token(user.id, user.tenant_id, user.user_type, staff_role=staff_role)
    h = {"Authorization": f"Bearer {tok}", "X-Portal-Realm": realm}
    if tenant_slug and realm != "PLATFORM":
        h["X-Tenant-Slug"] = tenant_slug
    return h


def _parse_sse_events(body_text: str) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    for block in body_text.strip().split("\n\n"):
        if not block.strip():
            continue
        ev_name = "message"
        data_lines: list[str] = []
        for line in block.splitlines():
            if line.startswith("event:"):
                ev_name = line.split(":", 1)[1].strip()
            elif line.startswith("data:"):
                data_lines.append(line.split(":", 1)[1].strip())
        if data_lines:
            events.append((ev_name, json.loads("\n".join(data_lines))))
    return events


@pytest.mark.asyncio
async def test_humanized_assistant_persona_routing_suggestions_and_gate_guards():
    async with AsyncSessionLocal() as db:
        sa = User(
            tenant_id=None,
            user_type=UserType.SUPER_ADMIN,
            email="sa-human@el.test",
            phone="+967770110001",
            password_hash=hash_password("Pass123!"),
            full_name="Platform Admin",
            phone_verified=True,
            is_active=True,
        )
        t = Tenant(
            name="قصر الأمراء | Qasr Al-Omara",
            slug=f"qasr-human-{uuid.uuid4().hex[:5]}",
            subscription_tier=SubscriptionTier.PRO,
            subscription_status=SubscriptionStatus.ACTIVE,
            is_active=True,
            currency="YER",
            tax_rate=Decimal("5.00"),
            max_halls=4,
            max_staff_users=20,
        )
        t_other = Tenant(
            name="قصر النخيل | Nakheel Palace",
            slug=f"nakheel-{uuid.uuid4().hex[:5]}",
            subscription_tier=SubscriptionTier.PRO,
            subscription_status=SubscriptionStatus.ACTIVE,
            is_active=True,
            currency="YER",
            tax_rate=Decimal("5.00"),
            max_halls=2,
        )
        db.add_all([sa, t, t_other])
        await db.flush()
        await seed_tenant_defaults(db, t.id)
        await seed_tenant_defaults(db, t_other.id)

        hall = Hall(
            tenant_id=t.id,
            name="Royal Hall",
            name_ar="القاعة الملكية",
            capacity_banquet=300,
            capacity_theater=450,
            base_price=Decimal("400000"),
        )
        hall_other = Hall(
            tenant_id=t_other.id,
            name="Other Hall",
            name_ar="القاعة الأخرى",
            capacity_banquet=200,
            capacity_theater=300,
            base_price=Decimal("300000"),
        )
        db.add_all([hall, hall_other])
        await db.flush()

        pw = hash_password("Pass123!")
        owner = User(
            tenant_id=t.id,
            user_type=UserType.INTERNAL_STAFF,
            email="owner-human@el.test",
            phone="+967771110001",
            password_hash=pw,
            full_name="أحمد العريقي",
            phone_verified=True,
            is_active=True,
        )
        sales = User(
            tenant_id=t.id,
            user_type=UserType.INTERNAL_STAFF,
            email="sales-human@el.test",
            phone="+967771110002",
            password_hash=pw,
            full_name="منال السقاف",
            phone_verified=True,
            is_active=True,
        )
        sec = User(
            tenant_id=t.id,
            user_type=UserType.INTERNAL_STAFF,
            email="sec-human@el.test",
            phone="+967771110003",
            password_hash=pw,
            full_name="سالم الحرازي",
            phone_verified=True,
            is_active=True,
        )
        chef = User(
            tenant_id=t.id,
            user_type=UserType.INTERNAL_STAFF,
            email="chef-human@el.test",
            phone="+967771110004",
            password_hash=pw,
            full_name="خالد المقطري",
            phone_verified=True,
            is_active=True,
        )
        client_user = User(
            tenant_id=t.id,
            user_type=UserType.CLIENT_PRIMARY,
            email="client-human@el.test",
            phone="+967771110009",
            password_hash=pw,
            full_name="ياسر الحميري",
            phone_verified=True,
            is_active=True,
        )
        db.add_all([owner, sales, sec, chef, client_user])
        await db.flush()
        db.add_all(
            [
                StaffProfile(user_id=owner.id, role=StaffRole.OWNER, department="Management"),
                StaffProfile(user_id=sales.id, role=StaffRole.SALES_REP, department="Sales"),
                StaffProfile(user_id=sec.id, role=StaffRole.SECURITY, department="Security"),
                StaffProfile(user_id=chef.id, role=StaffRole.HEAD_CHEF, department="Kitchen"),
                ClientProfile(user_id=client_user.id),
            ]
        )

        now = utcnow()
        ev = Event(
            tenant_id=t.id,
            hall_id=hall.id,
            primary_client_id=client_user.id,
            event_code="EV-HUM-101",
            title="حفل زفاف الحميري",
            event_type="WEDDING",
            start_time=now + timedelta(hours=1),
            end_time=now + timedelta(hours=6),
            status=EventStatus.CONFIRMED,
            guest_count=200,
        )
        ev_other = Event(
            tenant_id=t_other.id,
            hall_id=hall_other.id,
            primary_client_id=client_user.id,
            event_code="EV-OTH-901",
            title="حفل منشأة ثانية",
            event_type="WEDDING",
            start_time=now + timedelta(hours=1),
            end_time=now + timedelta(hours=5),
            status=EventStatus.CONFIRMED,
            guest_count=100,
        )
        db.add_all([ev, ev_other])
        await db.flush()

        p_valid = GatePass(
            tenant_id=t.id,
            event_id=ev.id,
            pass_type="VIP_PASS",
            clearance_category="VIP",
            holder_name="ضيف مميز",
            clearance_status="APPROVED",
            qr_token="QR-EV-HUM-101-LIVE01",
            valid_from=now - timedelta(hours=1),
            valid_until=now + timedelta(hours=5),
            is_checked_in=False,
        )
        p_future = GatePass(
            tenant_id=t.id,
            event_id=ev.id,
            pass_type="GUEST_PASS",
            clearance_category="GUEST",
            holder_name="ضيف مبكر",
            clearance_status="APPROVED",
            qr_token="QR-EV-HUM-101-FUTURE02",
            valid_from=now + timedelta(hours=3),
            valid_until=now + timedelta(hours=8),
            is_checked_in=False,
        )
        p_expired = GatePass(
            tenant_id=t.id,
            event_id=ev.id,
            pass_type="GUEST_PASS",
            clearance_category="GUEST",
            holder_name="ضيف منتهي",
            clearance_status="APPROVED",
            qr_token="QR-EV-HUM-101-EXP003",
            valid_from=now - timedelta(days=2),
            valid_until=now - timedelta(hours=2),
            is_checked_in=False,
        )
        p_other = GatePass(
            tenant_id=t_other.id,
            event_id=ev_other.id,
            pass_type="VIP_PASS",
            clearance_category="VIP",
            holder_name="ضيف منشأة ثانية",
            clearance_status="APPROVED",
            qr_token="QR-EV-OTH-901-TENB",
            valid_from=now - timedelta(hours=1),
            valid_until=now + timedelta(hours=4),
            is_checked_in=False,
        )
        db.add_all([p_valid, p_future, p_expired, p_other])
        await db.commit()

    owner_h = _hdr(owner, "STAFF", t.slug, StaffRole.OWNER)
    sales_h = _hdr(sales, "STAFF", t.slug, StaffRole.SALES_REP)
    sec_h = _hdr(sec, "STAFF", t.slug, StaffRole.SECURITY)
    chef_h = _hdr(chef, "STAFF", t.slug, StaffRole.HEAD_CHEF)
    client_h = _hdr(client_user, "CLIENT", t.slug)
    sa_h = _hdr(sa, "PLATFORM")

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Persona naming across realms + role-scoped suggested_prompts
        for hdrs in (owner_h, sales_h, sec_h, client_h, sa_h):
            r_ar = await client.post("/api/v1/agent/session/resolve?locale=ar", headers=hdrs)
            assert r_ar.status_code == 200
            d_ar = r_ar.json()
            assert "مساعد القاعة الذكي" in d_ar["persona_title"]
            assert "المساعد التشغيلي" not in d_ar["persona_title"]

            r_en = await client.post("/api/v1/agent/session/resolve?locale=en", headers=hdrs)
            assert r_en.status_code == 200
            d_en = r_en.json()
            assert "Smart Hall Assistant" in d_en["persona_title"]
            assert "Venue Operations Coworker" not in d_en["persona_title"]

        sales_prof = (await client.post("/api/v1/agent/session/resolve?locale=ar", headers=sales_h)).json()
        sales_chip_tools = {c.get("tool_name") for c in sales_prof["suggested_prompts"] if c.get("tool_name")}
        assert "financial_pnl_and_deposit_summary" not in sales_chip_tools

        client_prof = (await client.post("/api/v1/agent/session/resolve?locale=ar", headers=client_h)).json()
        client_chip_tools = {c.get("tool_name") for c in client_prof["suggested_prompts"] if c.get("tool_name")}
        assert "daily_ops_and_hold_briefing" not in client_chip_tools
        assert "verify_gate_pass_clearance" not in client_chip_tools

        # 2. Greetings -> warm human reply, no canned 0 holds / 0 events brief, varies across turns
        g1 = await client.post(
            "/api/v1/agent/chat/stream?stream=false",
            headers=owner_h,
            json={"message": "مرحبا", "locale": "ar"},
        )
        assert g1.status_code == 200
        dg1 = g1.json()
        conv_id = dg1["conversation"]["id"]
        assert dg1["screen_data"] is None
        assert "مساعد القاعة الذكي" in dg1["assistant_message"]["content"]
        assert "0 حجز مؤقت" not in dg1["assistant_message"]["content"]
        assert len(dg1["suggested_prompts"]) >= 2

        g2 = await client.post(
            "/api/v1/agent/chat/stream?stream=false",
            headers=owner_h,
            json={"message": "السلام عليكم", "conversation_id": conv_id, "locale": "ar"},
        )
        assert g2.status_code == 200
        dg2 = g2.json()
        assert dg2["screen_data"] is None
        assert dg2["assistant_message"]["content"] != dg1["assistant_message"]["content"]

        # 3. System overview -> natural explanation of EventLedger, voice-aligned spoken summary, anti-repetition
        ov1 = await client.post(
            "/api/v1/agent/chat/stream?stream=false",
            headers=owner_h,
            json={"message": "تحدثني قليلا عن هذا النظام", "conversation_id": conv_id, "locale": "ar"},
        )
        assert ov1.status_code == 200
        dov1 = ov1.json()
        assert dov1["screen_data"] is None
        assert "مساعد القاعة الذكي" in dov1["assistant_message"]["content"]
        assert "EventLedger" in dov1["assistant_message"]["content"]
        assert "•" not in (dov1["assistant_message"]["spoken_content"] or "")
        assert "**" not in (dov1["assistant_message"]["spoken_content"] or "")
        assert all("**" not in c and "•" not in c for c in (dov1.get("clauses") or []))
        assert "إيفنت ليدجر" in (dov1["assistant_message"]["spoken_content"] or "")

        ov2 = await client.post(
            "/api/v1/agent/chat/stream?stream=false",
            headers=owner_h,
            json={"message": "what can you do in this system?", "conversation_id": conv_id, "locale": "en"},
        )
        assert ov2.status_code == 200
        dov2 = ov2.json()
        assert dov2["screen_data"] is None
        assert "Smart Hall Assistant" in dov2["assistant_message"]["content"]
        assert "**" not in (dov2["assistant_message"]["spoken_content"] or "")
        assert dov2["assistant_message"]["content"] != dov1["assistant_message"]["content"]

        # 4. Daily ops briefing keyword fix ("التشغيل" no longer hijacked by BEO note) + SSE suggested_prompts
        sse_ops = await client.post(
            "/api/v1/agent/chat/stream",
            headers=owner_h,
            json={"message": "إيجاز التشغيل اليومي", "conversation_id": conv_id, "locale": "ar"},
        )
        assert sse_ops.status_code == 200
        events = _parse_sse_events(sse_ops.text)
        ev_map = {name: payload for name, payload in events}
        assert "screen_block" in ev_map
        assert "holds_enabled" in ev_map["screen_block"]["data"]
        assert isinstance(ev_map["done"].get("suggested_prompts"), list)

        # 5. Live Gate QR clearance guards: APPROVED, NOT_YET_VALID, EXPIRED, WRONG_EVENT_OR_TENANT, SINGLE_ENTRY, RBAC 403
        r_future = await client.post(
            "/api/v1/agent/gate/verify",
            headers=sec_h,
            json={"qr_payload": p_future.qr_token, "locale": "ar"},
        )
        assert r_future.status_code == 200
        assert r_future.json()["verdict"] == "NOT_YET_VALID"
        assert r_future.json()["can_enter"] is False
        assert r_future.json()["pending_action"] is None

        r_exp = await client.post(
            "/api/v1/agent/gate/verify",
            headers=sec_h,
            json={"qr_payload": p_expired.qr_token, "locale": "en"},
        )
        assert r_exp.status_code == 200
        assert r_exp.json()["verdict"] == "EXPIRED"
        assert r_exp.json()["can_enter"] is False

        r_other = await client.post(
            "/api/v1/agent/gate/verify",
            headers=sec_h,
            json={"qr_payload": p_other.qr_token, "locale": "ar"},
        )
        assert r_other.status_code == 200
        assert r_other.json()["verdict"] == "WRONG_EVENT_OR_TENANT"
        assert r_other.json()["pass_details"] is None

        # verify-image with decoded qr_hint from client camera/jsQR
        r_img = await client.post(
            "/api/v1/agent/gate/verify-image",
            headers=sec_h,
            data={"qr_hint": p_valid.qr_token, "locale": "ar", "stage_checkin_proposal": "true"},
            files={"file": ("cam_frame.png", _make_blank_png(), "image/png")},
        )
        assert r_img.status_code == 200
        d_img = r_img.json()
        assert d_img["verdict"] == "APPROVED"
        assert d_img["pass_details"]["entry_allowance"] == "SINGLE_ENTRY"
        action_id = d_img["pending_action"]["action_id"]

        conf = await client.post(f"/api/v1/agent/actions/{action_id}/confirm", headers=sec_h)
        assert conf.status_code == 200
        assert conf.json()["status"] == "EXECUTED"

        # Single-entry guard blocks re-use
        r_reuse = await client.post(
            "/api/v1/agent/gate/verify",
            headers=sec_h,
            json={"qr_payload": p_valid.qr_token, "locale": "ar"},
        )
        assert r_reuse.json()["verdict"] == "ALREADY_USED"
        assert r_reuse.json()["can_enter"] is False

        # Unauthorized roles blocked (403)
        for denied in (chef_h, client_h, sa_h):
            r_den = await client.post(
                "/api/v1/agent/gate/verify",
                headers=denied,
                json={"qr_payload": p_valid.qr_token, "locale": "ar"},
            )
            assert r_den.status_code == 403

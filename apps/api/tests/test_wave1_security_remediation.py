import os
import tempfile
import uuid

_TEST_DB = os.path.join(tempfile.gettempdir(), "eventledger_wave1_sec_test.db")
if not os.environ.get("DATABASE_URL") or "eventledger_prod" in os.environ.get("DATABASE_URL", ""):
    os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{_TEST_DB}"
os.environ["APP_ENV"] = "test"
os.environ["DEBUG"] = "false"

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from app.core.config import Settings
from app.core.database import AsyncSessionLocal, engine
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.base import Base
from app.models.tenant import SubscriptionStatus, Tenant
from app.models.users import ClientProfile, StaffProfile, StaffRole, User, UserType


async def _reset_db() -> None:
    assert "sqlite" in str(engine.url), f"Refusing non-SQLite test reset: {engine.url}"
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)


@pytest.mark.asyncio
async def test_wave1_sec_001_debug_default_and_prod_guard():
    # AUD-SEC-001: Settings.DEBUG defaults False and production forces False
    s_default = Settings(_env_file=None)
    assert s_default.DEBUG is False
    assert s_default.allow_debug_otp is False

    s_prod = Settings(_env_file=None, APP_ENV="production", DEBUG=True)
    assert s_prod.DEBUG is False
    assert s_prod.allow_debug_otp is False


@pytest.mark.asyncio
async def test_wave1_sec_002_cors_rejects_untrusted_origin():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
        r_bad = await client.get("/health", headers={"Origin": "https://evil.example"})
        assert r_bad.status_code == 200
        assert r_bad.headers.get("access-control-allow-origin") is None

        r_good = await client.get("/health", headers={"Origin": "https://events-ye.services"})
        assert r_good.status_code == 200
        assert r_good.headers.get("access-control-allow-origin") == "https://events-ye.services"
        assert r_good.headers.get("access-control-allow-credentials") == "true"


@pytest.mark.asyncio
async def test_wave1_sec_003_onboarding_requires_password_and_review():
    await _reset_db()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
        r_nopw = await client.post(
            "/api/v1/public/tenants/register",
            json={
                "venue_name": "No Password Palace",
                "slug": "nopw-palace",
                "owner_name": "Owner One",
                "owner_phone": "+967771000111",
                "registration_mode": "paid_permanent",
            },
        )
        assert r_nopw.status_code == 422

        r_paid = await client.post(
            "/api/v1/public/tenants/register",
            json={
                "venue_name": "Paid Pending Palace",
                "slug": "paid-pending",
                "owner_name": "Owner Two",
                "owner_phone": "+967771000222",
                "owner_email": "owner2@paid.local",
                "owner_password": "StrongPassword!123",
                "registration_mode": "paid_permanent",
                "plan_tier": "enterprise",
                "payment_amount": 0.01,
            },
        )
        assert r_paid.status_code == 200, r_paid.text
        data = r_paid.json()
        assert data["billing_status"] == "paid_pending_verification"
        assert data["platform_invoice"]["status"] == "UNDER_REVIEW"
        assert data["platform_invoice"]["amount"] > 1.0

        # AUD-SEC-011: Suspended tenant user calling protected endpoint WITHOUT X-Tenant-Slug gets 402
        token = data["access_token"]
        r_402 = await client.get(
            "/api/v1/tenant/users",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r_402.status_code == 402


@pytest.mark.asyncio
async def test_wave1_sec_004_005_008_010_biz_001():
    await _reset_db()
    async with AsyncSessionLocal() as db:
        t_a = Tenant(name="Alpha", slug="alpha-w1", currency="YER", subscription_status=SubscriptionStatus.ACTIVE)
        t_b = Tenant(name="Beta", slug="beta-w1", currency="YER", subscription_status=SubscriptionStatus.ACTIVE)
        db.add_all([t_a, t_b])
        await db.flush()

        owner_a = User(
            tenant_id=t_a.id, user_type=UserType.INTERNAL_STAFF,
            full_name="Owner A", phone="+967771111001", email="ownera@w1.local",
            password_hash=hash_password("Pass!12345"),
        )
        admin_a = User(
            tenant_id=t_a.id, user_type=UserType.INTERNAL_STAFF,
            full_name="Admin A", phone="+967771111002", email="admina@w1.local",
            password_hash=hash_password("Pass!12345"),
        )
        client_a = User(
            tenant_id=t_a.id, user_type=UserType.CLIENT_PRIMARY,
            full_name="Client A", phone="+967771111003", email="clienta@w1.local",
            password_hash=hash_password("Pass!12345"),
        )
        owner_b = User(
            tenant_id=t_b.id, user_type=UserType.INTERNAL_STAFF,
            full_name="Owner B", phone="+967772222001", email="ownerb@w1.local",
            password_hash=hash_password("Pass!12345"),
        )
        db.add_all([owner_a, admin_a, client_a, owner_b])
        await db.flush()
        db.add_all([
            StaffProfile(user_id=owner_a.id, role=StaffRole.OWNER, department="MANAGEMENT"),
            StaffProfile(user_id=admin_a.id, role=StaffRole.ADMIN, department="MANAGEMENT"),
            StaffProfile(user_id=owner_b.id, role=StaffRole.OWNER, department="MANAGEMENT"),
            ClientProfile(user_id=client_a.id),
        ])
        await db.commit()
        t_a_id, t_b_id = t_a.id, t_b.id
        owner_a_id = owner_a.id

    tok_owner_a = create_access_token(owner_a.id, t_a_id, UserType.INTERNAL_STAFF, StaffRole.OWNER)
    tok_admin_a = create_access_token(admin_a.id, t_a_id, UserType.INTERNAL_STAFF, StaffRole.ADMIN)
    tok_client_a = create_access_token(client_a.id, t_a_id, UserType.CLIENT_PRIMARY)
    hdr_owner_a = {"Authorization": f"Bearer {tok_owner_a}", "X-Tenant-Slug": "alpha-w1"}
    hdr_admin_a = {"Authorization": f"Bearer {tok_admin_a}", "X-Tenant-Slug": "alpha-w1"}
    hdr_client_a = {"Authorization": f"Bearer {tok_client_a}", "X-Tenant-Slug": "alpha-w1"}

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
        # AUD-SEC-004: Reject spoofed .html and unsanitized SVG uploads
        r_html = await client.post(
            "/api/v1/erp/uploads/media",
            headers=hdr_owner_a,
            files={"file": ("evil.html", b"<script>alert(1)</script>", "image/png")},
        )
        assert r_html.status_code == 400
        r_svg = await client.post(
            "/api/v1/erp/uploads/media",
            headers=hdr_owner_a,
            files={"file": ("x.svg", b"<svg onload=alert(1)></svg>", "image/svg+xml")},
        )
        assert r_svg.status_code == 400
        r_av_svg = await client.post(
            "/api/v1/auth/me/avatar",
            headers=hdr_owner_a,
            files={"file": ("x.png", b"<svg onload=alert(1)></svg>", "image/png")},
        )
        assert r_av_svg.status_code == 400

        # Valid PNG succeeds and gets .png extension derived from magic bytes
        png_bytes = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
        r_png = await client.post(
            "/api/v1/erp/uploads/media",
            headers=hdr_owner_a,
            files={"file": ("sneaky.html", png_bytes, "image/png")},
        )
        assert r_png.status_code == 200, r_png.text
        assert r_png.json()["url"].endswith(".png")

        # serve_public_media emits CSP sandbox header
        r_get_media = await client.get(r_png.json()["url"])
        assert r_get_media.status_code == 200
        assert "sandbox" in (r_get_media.headers.get("content-security-policy") or "")

        # AUD-SEC-005: /api/ai/concierge-chat & /api/ai/concierge-tts require auth; /context fixes UserType.CLIENT
        assert (await client.post("/api/ai/concierge-chat", json={"message": "hi"})).status_code == 401
        assert (await client.post("/api/ai/concierge-tts", json={"text": "hi"})).status_code == 401
        r_ctx = await client.get("/api/ai/context", headers=hdr_client_a)
        assert r_ctx.status_code == 200
        assert r_ctx.json()["contextEnvelope"]["actorType"] == "client"

        # AUD-SEC-008: ADMIN cannot reset OWNER password, edit OWNER, or delete OWNER
        r_rst = await client.post(
            f"/api/v1/tenant/users/{owner_a_id}/reset-password",
            headers=hdr_admin_a,
            json={"new_password": "NewPassword!999"},
        )
        assert r_rst.status_code == 403
        r_upd = await client.patch(
            f"/api/v1/tenant/users/{owner_a_id}",
            headers=hdr_admin_a,
            json={"email": "hijack@w1.local"},
        )
        assert r_upd.status_code == 403
        r_del = await client.delete(
            f"/api/v1/tenant/users/{owner_a_id}",
            headers=hdr_admin_a,
        )
        assert r_del.status_code == 403

        # AUD-SEC-010: Cross-tenant governance request denied & resubmit rejects subscription_status
        r_idor = await client.post(
            "/api/v1/governance/change-requests",
            headers=hdr_owner_a,
            json={
                "target_entity_type": "TENANT",
                "target_entity_id": str(t_b_id),
                "proposed_values": {"name": "Tampered Beta"},
            },
        )
        assert r_idor.status_code == 403
        r_ok_gov = await client.post(
            "/api/v1/governance/change-requests",
            headers=hdr_owner_a,
            json={
                "target_entity_type": "TENANT",
                "target_entity_id": str(t_a_id),
                "proposed_values": {"name": "Alpha Renamed"},
            },
        )
        assert r_ok_gov.status_code == 200, r_ok_gov.text
        req_id = r_ok_gov.json()["id"]
        r_resub = await client.patch(
            f"/api/v1/governance/change-requests/{req_id}/resubmit",
            headers=hdr_owner_a,
            json={"proposed_values": {"subscription_status": "ACTIVE"}},
        )
        assert r_resub.status_code == 400

        # AUD-BIZ-001: OWNER can access workspace webhooks without 403 or AttributeError
        r_wh = await client.get("/api/v1/workspace/webhooks", headers=hdr_owner_a)
        assert r_wh.status_code == 200, r_wh.text

import os
import uuid
from decimal import Decimal

_TEST_DB = "/tmp/eventledger_test_phase_d.db"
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
from app.models.base import Base
from app.models.events_extensions import NotificationLog
from app.models.tenant import SubscriptionTier, Tenant
from app.models.users import StaffProfile, StaffRole, User, UserType
from app.routers.auth import clear_otp_cooldowns
from app.routers.public_onboarding import seed_tenant_defaults

settings.DEBUG = True


@pytest_asyncio.fixture(scope="module", autouse=True)
async def setup_phase_d_db():
    assert "sqlite" in str(engine.url), f"Refusing test DDL on non-sqlite URL: {engine.url}"
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    yield
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    if os.path.exists(_TEST_DB):
        os.remove(_TEST_DB)


@pytest.mark.asyncio
async def test_super_admin_whatsapp_2fa_login_and_platform_scope_isolation():
    clear_otp_cooldowns()
    slug = f"pd-stale-{uuid.uuid4().hex[:6]}"
    sa_email = f"admin-{uuid.uuid4().hex[:6]}@events-ye.services"
    async with AsyncSessionLocal() as db:
        tenant = Tenant(
            name="Stale Workspace | قاعة مؤقتة",
            slug=slug,
            subscription_tier=SubscriptionTier.PRO,
            currency="YER",
            tax_rate=Decimal("10.00"),
        )
        db.add(tenant)
        await db.flush()
        await seed_tenant_defaults(db, tenant.id)

        sa = User(
            tenant_id=None,
            user_type=UserType.SUPER_ADMIN,
            email=sa_email,
            phone="+967770000000",
            password_hash=hash_password("SuperPass123!"),
            full_name="EventLedger Super Admin",
            preferred_lang="en",
            is_2fa_enabled=True,
            is_active=True,
        )
        db.add(sa)
        await db.commit()
        sa_id = sa.id

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Configure Platform WhatsApp sender via temporary Super Admin token
        seed_hdr = {"Authorization": f"Bearer {create_access_token(sa_id, None, UserType.SUPER_ADMIN)}"}
        r_cfg = await client.put(
            "/api/v1/admin/communications/settings",
            headers=seed_hdr,
            json={"whatsapp_sender_number": "+967770001111", "email_enabled": True, "sms_enabled": False},
        )
        assert r_cfg.status_code == 200

        # Login with password EVEN WITH stale X-Tenant-Slug header -> must route under PLATFORM scope via WhatsApp
        r_login = await client.post(
            "/api/v1/auth/login",
            headers={"X-Tenant-Slug": slug},
            json={"identifier": sa_email, "password": "SuperPass123!"},
        )
        assert r_login.status_code == 200, r_login.text
        d_login = r_login.json()
        assert d_login["status"] == "OTP_REQUIRED"
        assert d_login["otp_channel"] == "WHATSAPP"
        assert d_login["scope"] == "PLATFORM"
        assert d_login["delivery_status"] == "SIMULATED_FALLBACK"
        assert d_login["masked_phone"] == "+967••••••000"
        otp_code = d_login["dev_otp"]

        async with AsyncSessionLocal() as db:
            logs = (
                await db.execute(
                    select(NotificationLog).where(
                        NotificationLog.recipient_user_id == sa_id,
                        NotificationLog.template_key == "AUTH_2FA_OTP",
                    )
                )
            ).scalars().all()
            assert len(logs) == 1
            wa_log = logs[0]
            assert wa_log.channel == "WHATSAPP"
            assert wa_log.scope == "PLATFORM"
            assert wa_log.tenant_id is None
            assert wa_log.recipient_address == "+967770000000"
            assert wa_log.sender_address == "+967770001111"
            assert otp_code not in wa_log.content
            assert "••••••" in wa_log.content

        # Complete 2FA sign-in with OTP (also resilient if stale X-Tenant-Slug is present)
        r_otp = await client.post(
            "/api/v1/auth/otp-login",
            headers={"X-Tenant-Slug": slug},
            json={"identifier": sa_email, "otp_code": otp_code},
        )
        assert r_otp.status_code == 200, r_otp.text
        d_otp = r_otp.json()
        assert d_otp["user"]["user_type"] == "SUPER_ADMIN"
        assert d_otp["user"]["tenant_id"] is None
        assert d_otp["user"]["phone_verified"] is True

        sa_hdr = {"Authorization": f"Bearer {d_otp['access_token']}"}
        assert (await client.get("/api/v1/admin/tenants", headers=sa_hdr)).status_code == 200
        r_plogs = await client.get("/api/v1/admin/communications/logs?scope=PLATFORM", headers=sa_hdr)
        assert r_plogs.status_code == 200
        assert any(
            it["template_key"] == "AUTH_2FA_OTP" and it["channel"] == "WHATSAPP"
            for it in r_plogs.json()["items"]
        )


@pytest.mark.asyncio
async def test_tenant_staff_whatsapp_2fa_and_e164_phone_normalization():
    clear_otp_cooldowns()
    slug = f"pd-staff-{uuid.uuid4().hex[:6]}"
    async with AsyncSessionLocal() as db:
        tenant = Tenant(
            name="قاعة السعادة | Al-Saada Hall",
            slug=slug,
            subscription_tier=SubscriptionTier.PRO,
            currency="YER",
            tax_rate=Decimal("10.00"),
        )
        db.add(tenant)
        await db.flush()
        await seed_tenant_defaults(db, tenant.id)

        staff = User(
            tenant_id=tenant.id,
            user_type=UserType.INTERNAL_STAFF,
            email=f"mgr-{slug}@phase-d.test",
            phone="0771234567",
            password_hash=hash_password("StaffPass123!"),
            full_name="Al-Saada Manager",
            preferred_lang="ar",
            is_2fa_enabled=False,
            is_active=True,
        )
        db.add(staff)
        await db.flush()
        db.add(StaffProfile(user_id=staff.id, role=StaffRole.OWNER, department="ADMIN"))
        await db.commit()
        staff_id = staff.id
        tid = tenant.id

    staff_tok = create_access_token(staff_id, tid, UserType.INTERNAL_STAFF, StaffRole.OWNER)
    staff_hdr = {"Authorization": f"Bearer {staff_tok}", "X-Tenant-Slug": slug}

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        r_en = await client.post("/api/v1/auth/2fa", headers=staff_hdr, json={"enabled": True})
        assert r_en.status_code == 200, r_en.text
        assert r_en.json()["is_2fa_enabled"] is True
        assert r_en.json()["phone"] == "+967771234567"

        # Login typing un-prefixed local format "771234567"
        r_lgn = await client.post(
            "/api/v1/auth/login",
            headers={"X-Tenant-Slug": slug},
            json={"identifier": "771234567", "password": "StaffPass123!", "tenant_slug": slug},
        )
        assert r_lgn.status_code == 200, r_lgn.text
        d_lgn = r_lgn.json()
        assert d_lgn["status"] == "OTP_REQUIRED"
        assert d_lgn["scope"] == "TENANT"
        assert d_lgn["otp_channel"] == "WHATSAPP"
        assert d_lgn["masked_phone"] == "+967••••••567"
        otp_code = d_lgn["dev_otp"]

        # Verify NotificationLog recorded normalized E.164 recipient
        async with AsyncSessionLocal() as db:
            lg = (
                await db.execute(
                    select(NotificationLog).where(
                        NotificationLog.tenant_id == tid,
                        NotificationLog.recipient_user_id == staff_id,
                        NotificationLog.template_key == "AUTH_2FA_OTP",
                    )
                )
            ).scalar_one()
            assert lg.channel == "WHATSAPP"
            assert lg.recipient_address == "+967771234567"

        # Complete login typing international 00967... format
        r_ok = await client.post(
            "/api/v1/auth/otp-login",
            headers={"X-Tenant-Slug": slug},
            json={"identifier": "00967771234567", "otp_code": otp_code, "tenant_slug": slug},
        )
        assert r_ok.status_code == 200, r_ok.text
        assert r_ok.json()["user"]["tenant_slug"] == slug


@pytest.mark.asyncio
async def test_2fa_resend_idempotency_cooldown_and_email_fallback():
    clear_otp_cooldowns()
    slug = f"pd-fb-{uuid.uuid4().hex[:6]}"
    async with AsyncSessionLocal() as db:
        tenant = Tenant(
            name="Fallback Palace | قصر البديل",
            slug=slug,
            subscription_tier=SubscriptionTier.PRO,
            currency="YER",
        )
        db.add(tenant)
        await db.flush()
        await seed_tenant_defaults(db, tenant.id)

        owner = User(
            tenant_id=tenant.id,
            user_type=UserType.INTERNAL_STAFF,
            email=f"fb-{slug}@phase-d.test",
            phone="+967775551234",
            password_hash=hash_password("PassWord123!"),
            full_name="Fallback Owner",
            is_2fa_enabled=True,
            is_active=True,
        )
        db.add(owner)
        await db.flush()
        db.add(StaffProfile(user_id=owner.id, role=StaffRole.OWNER, department="ADMIN"))
        await db.commit()
        owner_id = owner.id
        tid = tenant.id

    owner_hdr = {
        "Authorization": f"Bearer {create_access_token(owner_id, tid, UserType.INTERNAL_STAFF, StaffRole.OWNER)}",
        "X-Tenant-Slug": slug,
    }

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 2FA resend requires valid password
        r_bad = await client.post(
            "/api/v1/auth/otp-request",
            headers={"X-Tenant-Slug": slug},
            json={"identifier": f"fb-{slug}@phase-d.test", "password": "WrongPassword!", "purpose": "2FA"},
        )
        assert r_bad.status_code == 401

        # Idempotent 2FA resend
        r1 = await client.post(
            "/api/v1/auth/otp-request",
            headers={"X-Tenant-Slug": slug, "X-Idempotency-Key": f"idem-{slug}-1"},
            json={"identifier": f"fb-{slug}@phase-d.test", "password": "PassWord123!", "purpose": "2FA"},
        )
        assert r1.status_code == 200, r1.text
        r2 = await client.post(
            "/api/v1/auth/otp-request",
            headers={"X-Tenant-Slug": slug, "X-Idempotency-Key": f"idem-{slug}-1"},
            json={"identifier": f"fb-{slug}@phase-d.test", "password": "PassWord123!", "purpose": "2FA"},
        )
        assert r2.status_code == 200
        assert r2.json()["challenge_id"] == r1.json()["challenge_id"]

        # Distinct key immediately after hits 429 cooldown
        r3 = await client.post(
            "/api/v1/auth/otp-request",
            headers={"X-Tenant-Slug": slug, "X-Idempotency-Key": f"idem-{slug}-2"},
            json={"identifier": f"fb-{slug}@phase-d.test", "password": "PassWord123!", "purpose": "2FA"},
        )
        assert r3.status_code == 429

        # Disable WhatsApp + SMS on tenant comms -> login 2FA falls back cleanly to EMAIL
        clear_otp_cooldowns()
        r_put = await client.put(
            "/api/v1/erp/settings/communications",
            headers=owner_hdr,
            json={"whatsapp_enabled": False, "sms_enabled": False, "email_enabled": True},
        )
        assert r_put.status_code == 200

        r_mail_lgn = await client.post(
            "/api/v1/auth/login",
            headers={"X-Tenant-Slug": slug},
            json={"identifier": f"fb-{slug}@phase-d.test", "password": "PassWord123!", "tenant_slug": slug},
        )
        assert r_mail_lgn.status_code == 200
        assert r_mail_lgn.json()["otp_channel"] == "EMAIL"
        assert r_mail_lgn.json()["masked_destination"].startswith("fb•••@")

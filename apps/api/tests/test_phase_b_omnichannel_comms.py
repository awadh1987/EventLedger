import datetime as dt
import os
import uuid
from decimal import Decimal

_TEST_DB = "/tmp/eventledger_test_phase_b.db"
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
from app.models.events import Event, EventStatus
from app.models.events_extensions import NotificationLog
from app.models.tenant import SubscriptionTier, Tenant
from app.models.users import StaffProfile, StaffRole, User, UserType
from app.models.venue import Hall
from app.routers.public_onboarding import seed_tenant_defaults

settings.DEBUG = True


@pytest_asyncio.fixture(scope="module", autouse=True)
async def setup_phase_b_db():
    assert "sqlite" in str(engine.url), f"Refusing test DDL on non-sqlite URL: {engine.url}"
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    yield
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    if os.path.exists(_TEST_DB):
        os.remove(_TEST_DB)


async def _seed_tenant_for_phase_b(slug: str):
    async with AsyncSessionLocal() as db:
        tenant = Tenant(
            name="قصر النخبة | Elite Palace",
            slug=slug,
            subscription_tier=SubscriptionTier.ENTERPRISE,
            currency="YER",
            tax_rate=Decimal("10.00"),
            settings={"defaultSecurityDeposit": 25000, "whatsapp_monthly_quota": 5000},
        )
        db.add(tenant)
        await db.flush()
        await seed_tenant_defaults(db, tenant.id)

        hall = Hall(
            tenant_id=tenant.id,
            name="Elite Ballroom",
            name_ar="قاعة النخبة الكبرى",
            capacity_banquet=400,
            capacity_theater=600,
            base_price=Decimal("2000.00"),
        )
        db.add(hall)

        owner = User(
            tenant_id=tenant.id,
            user_type=UserType.INTERNAL_STAFF,
            phone=f"+967771{uuid.uuid4().int % 1000000:06d}",
            email=f"owner-{slug}@elite.test",
            password_hash=hash_password("OwnerPass123!"),
            full_name="Elite Owner",
        )
        sales = User(
            tenant_id=tenant.id,
            user_type=UserType.INTERNAL_STAFF,
            phone=f"+967772{uuid.uuid4().int % 1000000:06d}",
            email=f"sales-{slug}@elite.test",
            password_hash=hash_password("SalesPass123!"),
            full_name="Elite Sales",
        )
        db.add_all([owner, sales])
        await db.flush()
        db.add(StaffProfile(user_id=owner.id, role=StaffRole.OWNER, department="ADMIN"))
        db.add(StaffProfile(user_id=sales.id, role=StaffRole.SALES, department="SALES"))
        await db.commit()
        return tenant, hall, owner, sales


@pytest.mark.asyncio
async def test_comms_settings_new_client_welcome_and_booking_alerts():
    slug_a = f"pb-a-{uuid.uuid4().hex[:6]}"
    slug_b = f"pb-b-{uuid.uuid4().hex[:6]}"
    t_a, hall_a, owner_a, sales_a = await _seed_tenant_for_phase_b(slug_a)
    t_b, _, owner_b, _ = await _seed_tenant_for_phase_b(slug_b)

    hdr_a = {
        "Authorization": f"Bearer {create_access_token(owner_a.id, t_a.id, UserType.INTERNAL_STAFF, StaffRole.OWNER)}",
        "X-Tenant-Slug": slug_a,
    }
    hdr_b = {
        "Authorization": f"Bearer {create_access_token(owner_b.id, t_b.id, UserType.INTERNAL_STAFF, StaffRole.OWNER)}",
        "X-Tenant-Slug": slug_b,
    }

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Configure Tenant A WhatsApp number, alert recipient, SMS/Email & secret token
        r_put = await client.put(
            "/api/v1/erp/settings/communications",
            headers=hdr_a,
            json={
                "whatsapp_enabled": True,
                "sms_enabled": True,
                "email_enabled": True,
                "in_app_enabled": True,
                "whatsapp_sender_number": "+967779001122",
                "whatsapp_access_token": "secret-token-xyz9876",
                "sms_sender_id": "ELITEHALL",
                "email_from_address": "concierge@elite.test",
                "alert_whatsapp_numbers": ["+967778889999"],
                "alert_emails": ["alerts@elite.test"],
                "signature_ar": "— مع تحيات قصر النخبة",
            },
        )
        assert r_put.status_code == 200, r_put.text
        cfg = r_put.json()
        assert cfg["whatsapp_sender_number"] == "+967779001122"
        assert cfg["has_whatsapp_token"] is True
        assert cfg["whatsapp_access_token_masked"].endswith("9876")
        assert cfg["alert_whatsapp_numbers"] == ["+967778889999"]

        # Subsequent non-secret update preserves stored token
        r_put2 = await client.put(
            "/api/v1/erp/settings/communications",
            headers=hdr_a,
            json={"signature_en": "— Elite Palace Concierge"},
        )
        assert r_put2.status_code == 200
        assert r_put2.json()["has_whatsapp_token"] is True
        assert r_put2.json()["whatsapp_access_token_masked"].endswith("9876")

        # 2. Register new client -> branded WhatsApp welcome from Tenant A's configured WhatsApp number
        reg_phone = f"+967773{uuid.uuid4().int % 1000000:06d}"
        r_reg = await client.post(
            "/api/v1/auth/register-client",
            headers={"X-Tenant-Slug": slug_a},
            json={
                "full_name": "Nadia Client",
                "phone": reg_phone,
                "email": f"nadia-{uuid.uuid4().hex[:5]}@client.test",
                "password": "Password123!",
                "tenant_slug": slug_a,
            },
        )
        assert r_reg.status_code == 200, r_reg.text

        async with AsyncSessionLocal() as db:
            welcome_logs = (
                await db.execute(
                    select(NotificationLog).where(
                        NotificationLog.tenant_id == t_a.id,
                        NotificationLog.template_key == "CLIENT_WELCOME",
                        NotificationLog.recipient_address == reg_phone,
                    )
                )
            ).scalars().all()
            wa_wel = next((l for l in welcome_logs if l.channel == "WHATSAPP"), None)
            assert wa_wel is not None
            assert wa_wel.sender_address == "+967779001122"
            assert "قصر النخبة" in wa_wel.content

        # 3. Create new booking/hold for a fresh client -> staff IN_APP + alert WhatsApp + client WhatsApp
        hold_phone = f"+967774{uuid.uuid4().int % 1000000:06d}"
        start_dt = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=12)).replace(hour=17, minute=0, second=0, microsecond=0)
        r_hold = await client.post(
            "/api/v1/bookings/hold",
            headers={"X-Tenant-Slug": slug_a},
            json={
                "hall_id": str(hall_a.id),
                "event_type": "WEDDING",
                "start_time": start_dt.isoformat(),
                "end_time": (start_dt + dt.timedelta(hours=5)).isoformat(),
                "guest_count": 150,
                "client_full_name": "Yasser Groom",
                "client_phone": hold_phone,
                "client_email": f"yasser-{uuid.uuid4().hex[:5]}@client.test",
                "client_password": "Password123!",
            },
        )
        assert r_hold.status_code == 200, r_hold.text
        ev_code = r_hold.json()["event_code"]

        async with AsyncSessionLocal() as db:
            bk_logs = (
                await db.execute(
                    select(NotificationLog).where(
                        NotificationLog.tenant_id == t_a.id,
                        NotificationLog.event_id == uuid.UUID(r_hold.json()["event_id"]),
                    )
                )
            ).scalars().all()
            assert any(
                l.channel == "IN_APP" and l.recipient_user_id == owner_a.id and l.template_key == "BOOKING_CREATED_STAFF"
                for l in bk_logs
            )
            assert any(
                l.channel == "IN_APP" and l.recipient_user_id == sales_a.id and l.template_key == "BOOKING_CREATED_STAFF"
                for l in bk_logs
            )
            staff_wa = next(
                (l for l in bk_logs if l.channel == "WHATSAPP" and l.template_key == "BOOKING_CREATED_STAFF"),
                None,
            )
            assert staff_wa is not None
            assert staff_wa.recipient_address == "+967778889999"
            assert staff_wa.sender_address == "+967779001122"
            assert ev_code in staff_wa.content

            client_wa = next(
                (l for l in bk_logs if l.channel == "WHATSAPP" and l.template_key == "BOOKING_CREATED_CLIENT"),
                None,
            )
            assert client_wa is not None
            assert client_wa.recipient_address == hold_phone
            assert client_wa.sender_address == "+967779001122"

        # 4. Cross-tenant log isolation
        r_logs_a = await client.get("/api/v1/erp/comms/logs", headers=hdr_a)
        assert r_logs_a.status_code == 200
        assert r_logs_a.json()["summary"]["total"] >= 4
        some_log_id = r_logs_a.json()["items"][0]["id"]

        r_logs_b = await client.get("/api/v1/erp/comms/logs", headers=hdr_b)
        assert r_logs_b.status_code == 200
        assert all(it["id"] != some_log_id for it in r_logs_b.json()["items"])

        r_retry_cross = await client.post(f"/api/v1/erp/comms/logs/{some_log_id}/retry", headers=hdr_b)
        assert r_retry_cross.status_code == 404


@pytest.mark.asyncio
async def test_whatsapp_2fa_otp_and_password_reset_and_retry():
    slug = f"pb-auth-{uuid.uuid4().hex[:6]}"
    tenant, _, owner, _ = await _seed_tenant_for_phase_b(slug)
    owner_hdr = {
        "Authorization": f"Bearer {create_access_token(owner.id, tenant.id, UserType.INTERNAL_STAFF, StaffRole.OWNER)}",
        "X-Tenant-Slug": slug,
    }

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        await client.put(
            "/api/v1/erp/settings/communications",
            headers=owner_hdr,
            json={"whatsapp_sender_number": "+967770555444", "sms_enabled": True, "email_enabled": True},
        )

        # Register client, enable 2FA, login -> OTP_REQUIRED via WhatsApp -> verify -> token
        cl_phone = f"+967775{uuid.uuid4().int % 1000000:06d}"
        r_reg = await client.post(
            "/api/v1/auth/register-client",
            headers={"X-Tenant-Slug": slug},
            json={
                "full_name": "TwoFA Client",
                "phone": cl_phone,
                "email": f"2fa-{uuid.uuid4().hex[:5]}@client.test",
                "password": "InitPassword1!",
                "tenant_slug": slug,
            },
        )
        assert r_reg.status_code == 200
        cl_token = r_reg.json()["access_token"]
        cl_hdr = {"Authorization": f"Bearer {cl_token}", "X-Tenant-Slug": slug}

        assert (await client.post("/api/v1/auth/2fa", headers=cl_hdr, json={"enabled": True})).status_code == 200

        r_login = await client.post(
            "/api/v1/auth/login",
            headers={"X-Tenant-Slug": slug},
            json={"identifier": cl_phone, "password": "InitPassword1!", "tenant_slug": slug},
        )
        assert r_login.status_code == 200, r_login.text
        d_login = r_login.json()
        assert d_login["status"] == "OTP_REQUIRED"
        assert d_login["otp_channel"] == "WHATSAPP"
        dev_otp = d_login["dev_otp"]

        async with AsyncSessionLocal() as db:
            wa_2fa = (
                await db.execute(
                    select(NotificationLog).where(
                        NotificationLog.tenant_id == tenant.id,
                        NotificationLog.template_key == "AUTH_2FA_OTP",
                        NotificationLog.channel == "WHATSAPP",
                        NotificationLog.recipient_address == cl_phone,
                    )
                )
            ).scalar_one_or_none()
            assert wa_2fa is not None
            assert dev_otp not in wa_2fa.content
            assert "••••••" in wa_2fa.content
            assert wa_2fa.sender_address == "+967770555444"

        r_otp_ok = await client.post(
            "/api/v1/auth/otp-login",
            headers={"X-Tenant-Slug": slug},
            json={"identifier": cl_phone, "otp_code": dev_otp, "tenant_slug": slug},
        )
        assert r_otp_ok.status_code == 200
        assert r_otp_ok.json()["access_token"]

        # Password reset via WhatsApp OTP
        r_req = await client.post(
            "/api/v1/auth/otp-request",
            headers={"X-Tenant-Slug": slug},
            json={"identifier": cl_phone, "tenant_slug": slug, "purpose": "PASSWORD_RESET"},
        )
        assert r_req.status_code == 200, r_req.text
        reset_otp = r_req.json()["dev_otp"]
        assert r_req.json()["otp_channel"] == "WHATSAPP"

        r_rst = await client.post(
            "/api/v1/auth/reset-password",
            headers={"X-Tenant-Slug": slug},
            json={"identifier": cl_phone, "otp_code": reset_otp, "new_password": "NewStrongPass9!", "tenant_slug": slug},
        )
        assert r_rst.status_code == 200
        assert r_rst.json()["status"] == "PASSWORD_RESET"

        # AUD-SEC-017: Prior JWT must be revoked after password reset
        assert (await client.post("/api/v1/auth/2fa", headers=cl_hdr, json={"enabled": False, "current_password": "NewStrongPass9!"})).status_code == 401

        # Re-login with new password + 2FA OTP, then require current_password to disable 2FA
        r_relogin = await client.post(
            "/api/v1/auth/login",
            headers={"X-Tenant-Slug": slug},
            json={"identifier": cl_phone, "password": "NewStrongPass9!", "tenant_slug": slug},
        )
        assert r_relogin.status_code == 200 and r_relogin.json()["status"] == "OTP_REQUIRED"
        r_reotp = await client.post(
            "/api/v1/auth/otp-login",
            headers={"X-Tenant-Slug": slug},
            json={"identifier": cl_phone, "otp_code": r_relogin.json()["dev_otp"], "tenant_slug": slug},
        )
        assert r_reotp.status_code == 200
        cl_hdr_new = {"Authorization": f"Bearer {r_reotp.json()['access_token']}", "X-Tenant-Slug": slug}
        assert (await client.post("/api/v1/auth/2fa", headers=cl_hdr_new, json={"enabled": False})).status_code == 401
        assert (await client.post("/api/v1/auth/2fa", headers=cl_hdr_new, json={"enabled": False, "current_password": "NewStrongPass9!"})).status_code == 200
        r_new_login = await client.post(
            "/api/v1/auth/login",
            headers={"X-Tenant-Slug": slug},
            json={"identifier": cl_phone, "password": "NewStrongPass9!", "tenant_slug": slug},
        )
        assert r_new_login.status_code == 200
        assert r_new_login.json()["status"] == "OK"

        # Test-send + failed log retry check
        r_test = await client.post(
            "/api/v1/erp/comms/test-send",
            headers=owner_hdr,
            json={"channel": "WHATSAPP", "recipient": "+967776111222", "locale": "ar"},
        )
        assert r_test.status_code == 200
        test_log_id = uuid.UUID(r_test.json()["id"])

        async with AsyncSessionLocal() as db:
            lg = (await db.execute(select(NotificationLog).where(NotificationLog.id == test_log_id))).scalar_one()
            lg.delivery_status = "FAILED"
            lg.error_detail = "Simulated temporary timeout"
            await db.commit()

        r_retry = await client.post(f"/api/v1/erp/comms/logs/{test_log_id}/retry", headers=owner_hdr)
        assert r_retry.status_code == 200
        assert r_retry.json()["retry_count"] == 1
        assert r_retry.json()["delivery_status"] == "SIMULATED_FALLBACK"


@pytest.mark.asyncio
async def test_platform_comms_settings_onboarding_and_lifecycle_reminders():
    slug = f"pb-plat-{uuid.uuid4().hex[:6]}"
    async with AsyncSessionLocal() as db:
        sa = User(
            tenant_id=None,
            user_type=UserType.SUPER_ADMIN,
            full_name="Phase B Super Admin",
            phone=f"+967770{uuid.uuid4().int % 1000000:06d}",
            email=f"sa-{uuid.uuid4().hex[:6]}@events-ye.services",
            password_hash=hash_password("SuperPass123!"),
        )
        db.add(sa)
        await db.commit()
        sa_id = sa.id

    sa_hdr = {"Authorization": f"Bearer {create_access_token(sa_id, None, UserType.SUPER_ADMIN)}"}

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Super Admin configures Platform Communication Settings & sends platform test
        r_pc = await client.put(
            "/api/v1/admin/communications/settings",
            headers=sa_hdr,
            json={
                "whatsapp_sender_number": "+967770009999",
                "sms_sender_id": "EVENTLEDGER",
                "email_from_address": "platform@events-ye.services",
            },
        )
        assert r_pc.status_code == 200
        assert r_pc.json()["whatsapp_sender_number"] == "+967770009999"

        r_pt = await client.post(
            "/api/v1/admin/communications/test-send",
            headers=sa_hdr,
            json={"channel": "EMAIL", "recipient": "ops@events-ye.services", "locale": "en"},
        )
        assert r_pt.status_code == 200
        assert r_pt.json()["scope"] == "PLATFORM"
        assert r_pt.json()["sender_address"] == "platform@events-ye.services"

        # 2. Tenant registration triggers TENANT_ONBOARDED Platform WhatsApp/Email + In-App alert
        owner_phone = f"+967779{uuid.uuid4().int % 1000000:06d}"
        r_onb = await client.post(
            "/api/v1/public/tenants/register",
            json={
                "venue_name": "Diwan Hall | قاعة الديوان",
                "slug": slug,
                "owner_name": "Diwan Owner",
                "owner_phone": owner_phone,
                "owner_email": f"owner@{slug}.test",
                "owner_password": "OwnerPass123!",
                "currency": "YER",
                "subscription_tier": "PRO",
            },
        )
        assert r_onb.status_code == 200, r_onb.text
        plat_inv_id = r_onb.json()["platform_invoice"]["id"]

        # Marking platform invoice PAID triggers SUBSCRIPTION_UPDATED to tenant owner
        r_paid = await client.patch(
            f"/api/v1/admin/billing/invoices/{plat_inv_id}",
            headers=sa_hdr,
            json={"status": "PAID"},
        )
        assert r_paid.status_code == 200

        r_alogs = await client.get("/api/v1/admin/communications/logs?scope=PLATFORM", headers=sa_hdr)
        assert r_alogs.status_code == 200
        tpls = {it["template_key"] for it in r_alogs.json()["items"]}
        assert "TENANT_ONBOARDED" in tpls
        assert "SUBSCRIPTION_UPDATED" in tpls
        assert "TEST_MESSAGE" in tpls

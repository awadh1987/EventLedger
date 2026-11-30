import datetime as dt
import os
import uuid
from decimal import Decimal

_TEST_DB = "/tmp/eventledger_test_phase_e.db"
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{_TEST_DB}"
os.environ["APP_ENV"] = "test"
os.environ["DEBUG"] = "true"

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import select

from app.core.config import settings
from app.core.database import AsyncSessionLocal, engine
from app.core.security import _AUTH_FAILURES, clear_endpoint_rate_limits, create_access_token, hash_password
from app.main import app
from app.models.accounting import Invoice, InvoiceStatus, JournalEntry
from app.models.base import Base
from app.models.events import Event, EventStatus
from app.models.tenant import SubscriptionTier, Tenant
from app.models.users import StaffProfile, StaffRole, User, UserType
from app.routers.public_onboarding import seed_tenant_defaults
from app.workers.celery_tasks import sweep_overdue_48h_holds_async

settings.DEBUG = True


@pytest_asyncio.fixture(scope="module", autouse=True)
async def setup_phase_e_db():
    assert "sqlite" in str(engine.url), f"Refusing test DDL on non-sqlite URL: {engine.url}"
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    yield
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await engine.dispose()
    if os.path.exists(_TEST_DB):
        os.remove(_TEST_DB)


@pytest.mark.asyncio
async def test_single_hall_enforcement_and_storefront_media_gallery():
    slug_1 = f"pe-one-{uuid.uuid4().hex[:6]}"
    slug_2 = f"pe-two-{uuid.uuid4().hex[:6]}"
    async with AsyncSessionLocal() as db:
        t1 = Tenant(
            name="قصر الأمراء للتجربة | Qasr Test Palace",
            slug=slug_1,
            subscription_tier=SubscriptionTier.PRO,
            currency="YER",
            tax_rate=Decimal("10.00"),
            max_halls=1,
            settings={"holdExpiryHours": 48, "defaultSecurityDeposit": 50000},
        )
        t2 = Tenant(
            name="Emerald Venue | قاعة الزمرد",
            slug=slug_2,
            subscription_tier=SubscriptionTier.BASIC,
            currency="YER",
            tax_rate=Decimal("5.00"),
            max_halls=1,
        )
        db.add_all([t1, t2])
        await db.flush()
        await seed_tenant_defaults(db, t1.id)
        await seed_tenant_defaults(db, t2.id)

        owner_1 = User(
            tenant_id=t1.id,
            user_type=UserType.INTERNAL_STAFF,
            phone=f"+967771{uuid.uuid4().int % 1000000:06d}",
            email=f"owner1-{slug_1}@pe.test",
            password_hash=hash_password("OwnerPass123!"),
            full_name="Palace Owner",
        )
        sa = User(
            tenant_id=None,
            user_type=UserType.SUPER_ADMIN,
            phone=f"+967770{uuid.uuid4().int % 1000000:06d}",
            email=f"sa-{slug_1}@events-ye.services",
            password_hash=hash_password("SuperPass123!"),
            full_name="Platform Super Admin",
        )
        db.add_all([owner_1, sa])
        await db.flush()
        db.add(StaffProfile(user_id=owner_1.id, role=StaffRole.OWNER, department="ADMIN"))
        await db.commit()
        t1_id, t2_id = t1.id, t2.id
        owner1_id, sa_id = owner_1.id, sa.id

    owner1_hdr = {
        "Authorization": f"Bearer {create_access_token(owner1_id, t1_id, UserType.INTERNAL_STAFF, StaffRole.OWNER)}",
        "X-Tenant-Slug": slug_1,
    }
    sa_hdr = {"Authorization": f"Bearer {create_access_token(sa_id, None, UserType.SUPER_ADMIN)}"}

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Create single primary hall with Morning / Evening / Full-Day pricing via /api/v1/erp/halls
        r_h1 = await client.post(
            "/api/v1/erp/halls",
            headers=owner1_hdr,
            json={
                "name": "Grand Ballroom",
                "name_ar": "القاعة الملكية الكبرى",
                "capacity_banquet": 450,
                "capacity_theater": 700,
                "base_price": 1000000,
                "morning_price": 650000,
                "evening_price": 1080000,
                "full_day_price": 1500000,
                "cleaning_buffer_minutes": 120,
                "lifecycle": "ACTIVE",
            },
        )
        assert r_h1.status_code == 200, r_h1.text
        hall1_id = r_h1.json()["id"]
        assert r_h1.json()["morning_price"] == 650000.0
        assert r_h1.json()["evening_price"] == 1080000.0
        assert r_h1.json()["full_day_price"] == 1500000.0

        # 2. Second hall creation via /erp/halls, /venue/halls, and /admin/tenants/{id}/halls all return 409
        for ep in ("/api/v1/erp/halls", "/api/v1/venue/halls"):
            r_dup = await client.post(
                ep,
                headers=owner1_hdr,
                json={"name": "Second Hall", "name_ar": "قاعة إضافية", "base_price": 500000},
            )
            assert r_dup.status_code == 409, f"{ep} should reject 2nd hall: {r_dup.status_code}"

        r_sa_dup = await client.post(
            f"/api/v1/admin/tenants/{t1_id}/halls",
            headers=sa_hdr,
            json={"name": "Admin Extra Hall", "name_ar": "قاعة أدمن ثانية", "base_price": 500000},
        )
        assert r_sa_dup.status_code == 409

        # Super admin can create the 1st hall on t2, then 2nd attempt on t2 returns 409
        r_sa_t2 = await client.post(
            f"/api/v1/admin/tenants/{t2_id}/halls",
            headers=sa_hdr,
            json={"name": "Emerald Hall", "name_ar": "قاعة الزمرد", "base_price": 450000},
        )
        assert r_sa_t2.status_code == 200, r_sa_t2.text
        r_sa_t2_dup = await client.post(
            f"/api/v1/admin/tenants/{t2_id}/halls",
            headers=sa_hdr,
            json={"name": "Emerald Two", "name_ar": "الزمرد 2", "base_price": 450000},
        )
        assert r_sa_t2_dup.status_code == 409

        # Existing hall update preserves single-hall rule and updates slot rates cleanly
        r_patch = await client.patch(
            f"/api/v1/erp/halls/{hall1_id}",
            headers=owner1_hdr,
            json={"morning_price": 700000},
        )
        assert r_patch.status_code == 200

        # 3. Attach photos + YouTube + MP4 video to primary hall and verify rich storefront payload
        r_media = await client.put(
            f"/api/v1/venue/halls/{hall1_id}/media",
            headers=owner1_hdr,
            json={
                "cover_image_url": "/media/qasralomara/halls/cover.jpg",
                "items": [
                    {
                        "url": "/media/qasralomara/halls/setup1.jpg",
                        "media_type": "image",
                        "caption_ar": "تجهيز كوشة الأعراس",
                        "caption_en": "Royal Bridal Setup",
                    },
                    {
                        "url": "https://youtu.be/dQw4w9WgXcQ",
                        "media_type": "youtube",
                        "caption_ar": "جولة يوتيوب في القاعة",
                        "caption_en": "YouTube Hall Walkthrough",
                    },
                    {
                        "url": "/media/qasralomara/halls/walkthrough.mp4",
                        "media_type": "video",
                        "caption_ar": "فيديو القاعة المباشر",
                        "caption_en": "MP4 Hall Tour",
                    },
                ],
            },
        )
        assert r_media.status_code == 200, r_media.text

        r_sf = await client.get(f"/api/v1/public/tenants/{slug_1}/storefront")
        assert r_sf.status_code == 200, r_sf.text
        sf = r_sf.json()
        assert len(sf["halls"]) == 1
        assert sf["halls"][0]["morning_price"] == 700000.0
        media_urls = [m["url"] for m in sf["media_gallery"]]
        assert "/media/qasralomara/halls/cover.jpg" in media_urls
        assert "/media/qasralomara/halls/setup1.jpg" in media_urls
        assert "https://youtu.be/dQw4w9WgXcQ" in media_urls
        assert "/media/qasralomara/halls/walkthrough.mp4" in media_urls


@pytest.mark.asyncio
async def test_readiness_health_overdue_hold_sweep_and_rate_limits():
    clear_endpoint_rate_limits()
    slug = f"pe-ops-{uuid.uuid4().hex[:6]}"
    async with AsyncSessionLocal() as db:
        tenant = Tenant(
            name="قصر الجاهزية | Readiness Palace",
            slug=slug,
            subscription_tier=SubscriptionTier.PRO,
            currency="YER",
            tax_rate=Decimal("10.00"),
            max_halls=1,
            settings={"holdExpiryHours": 48, "defaultSecurityDeposit": 25000},
        )
        db.add(tenant)
        await db.flush()
        await seed_tenant_defaults(db, tenant.id)

        from app.models.venue import Hall

        hall = Hall(
            tenant_id=tenant.id,
            name="Readiness Hall",
            name_ar="قاعة الجاهزية",
            capacity_banquet=250,
            capacity_theater=400,
            base_price=Decimal("500000.00"),
        )
        db.add(hall)
        await db.commit()
        tid, hid = tenant.id, hall.id

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        for ep in ("/health", "/api/v1/health/ready"):
            r_h = await client.get(ep)
            assert r_h.status_code == 200
            body = r_h.json()
            assert body["status"] == "ok"
            assert body["database"] == "ok"
            assert body["worker_broker"] == "configured"

        # Create 48h hold booking, backdate creation by 50 hours, verify sweep expires & voids it
        start_dt = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=20)).replace(
            hour=17, minute=0, second=0, microsecond=0
        )
        r_hold = await client.post(
            "/api/v1/bookings/hold",
            headers={"X-Tenant-Slug": slug},
            json={
                "hall_id": str(hid),
                "event_type": "WEDDING",
                "start_time": start_dt.isoformat(),
                "end_time": (start_dt + dt.timedelta(hours=5)).isoformat(),
                "guest_count": 120,
                "client_full_name": "Sweep Test Client",
                "client_phone": f"+967774{uuid.uuid4().int % 1000000:06d}",
                "client_password": "ClientPass123!",
                "client_auth_mode": "REGISTER",
            },
        )
        assert r_hold.status_code == 200, r_hold.text
        ev_id = uuid.UUID(r_hold.json()["event_id"])

        async with AsyncSessionLocal() as db:
            ev = (await db.execute(select(Event).where(Event.id == ev_id))).scalar_one()
            ev.created_at = dt.datetime.utcnow() - dt.timedelta(hours=50)
            ev.hold_expires_at = dt.datetime.utcnow() - dt.timedelta(hours=2)
            await db.commit()

        sweep_res = await sweep_overdue_48h_holds_async()
        assert sweep_res["expired"] >= 1

        async with AsyncSessionLocal() as db:
            ev_after = (await db.execute(select(Event).where(Event.id == ev_id))).scalar_one()
            assert ev_after.status == EventStatus.CANCELLED
            inv_after = (await db.execute(select(Invoice).where(Invoice.event_id == ev_id))).scalar_one()
            assert inv_after.status == InvoiceStatus.VOIDED
            jes = (
                await db.execute(select(JournalEntry).where(JournalEntry.tenant_id == tid))
            ).scalars().all()
            assert any("REV" in (je.entry_number or "") or "REVERSED" in (je.status or "") for je in jes)

        # Reset-password rate limiting check (15 bad OTP attempts -> 16th returns 429)
        target_id = f"rst-{uuid.uuid4().hex[:6]}@phasee.test"
        try:
            for _ in range(15):
                r_bad = await client.post(
                    "/api/v1/auth/reset-password",
                    headers={"X-Tenant-Slug": slug},
                    json={"identifier": target_id, "otp_code": "000000", "new_password": "NewStrongPassword1!"},
                )
                assert r_bad.status_code == 401
            r_blk = await client.post(
                "/api/v1/auth/reset-password",
                headers={"X-Tenant-Slug": slug},
                json={"identifier": target_id, "otp_code": "000000", "new_password": "NewStrongPassword1!"},
            )
            assert r_blk.status_code == 429
        finally:
            _AUTH_FAILURES.clear()
            clear_endpoint_rate_limits()

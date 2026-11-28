import os
import uuid
from decimal import Decimal

_TEST_DB = "/tmp/eventledger_test_phase_g.db"
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{_TEST_DB}"
os.environ["APP_ENV"] = "test"
os.environ["DEBUG"] = "true"

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio

from app.core.config import settings
from app.core.database import AsyncSessionLocal, engine
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.base import Base
from app.models.tenant import SubscriptionTier, Tenant
from app.models.users import StaffProfile, StaffRole, User, UserType
from app.routers.public_onboarding import seed_tenant_defaults

settings.DEBUG = True


@pytest_asyncio.fixture(scope="module", autouse=True)
async def setup_phase_g_db():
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
async def test_phase_g_super_admin_platform_routes_and_tenant_switch():
    slug = f"pg-v-{uuid.uuid4().hex[:6]}"
    async with AsyncSessionLocal() as db:
        tenant = Tenant(
            name="قاعة السراب | Mirage Hall",
            slug=slug,
            subscription_tier=SubscriptionTier.PRO,
            currency="YER",
            tax_rate=Decimal("10.00"),
            max_halls=1,
            is_active=True,
        )
        db.add(tenant)
        await db.flush()
        await seed_tenant_defaults(db, tenant.id)

        sa = User(
            tenant_id=None,
            user_type=UserType.SUPER_ADMIN,
            email=f"sa-{uuid.uuid4().hex[:6]}@events-ye.services",
            phone="+967735736733",
            password_hash=hash_password("SuperPass123!"),
            full_name="EventLedger Super Admin",
            preferred_lang="en",
            is_2fa_enabled=True,
            is_active=True,
        )
        staff_no_tenant = User(
            tenant_id=None,
            user_type=UserType.INTERNAL_STAFF,
            email=f"orphan-{uuid.uuid4().hex[:6]}@pg.test",
            phone=f"+967779{uuid.uuid4().int % 1000000:06d}",
            password_hash=hash_password("StaffPass123!"),
            full_name="Unscoped Staff",
            is_active=True,
        )
        db.add_all([sa, staff_no_tenant])
        await db.commit()
        sa_id = sa.id
        orphan_id = staff_no_tenant.id

    sa_hdr = {"Authorization": f"Bearer {create_access_token(sa_id, None, UserType.SUPER_ADMIN)}"}
    orphan_hdr = {"Authorization": f"Bearer {create_access_token(orphan_id, None, UserType.INTERNAL_STAFF, StaffRole.ADMIN)}"}

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. SUPER_ADMIN header/platform calls WITHOUT X-Tenant-Slug -> zero 400/404 errors
        r_me = await client.get("/api/v1/auth/me", headers=sa_hdr)
        assert r_me.status_code == 200
        assert r_me.json()["tenant_id"] is None

        r_notif = await client.get("/api/v1/notifications?limit=8", headers=sa_hdr)
        assert r_notif.status_code == 200
        assert "items" in r_notif.json()

        r_gov = await client.get("/api/v1/governance/change-requests?status=PENDING", headers=sa_hdr)
        assert r_gov.status_code == 200
        assert isinstance(r_gov.json(), list)

        r_app = await client.get("/api/v1/approvals?status=PENDING", headers=sa_hdr)
        assert r_app.status_code == 200
        assert r_app.json() == []

        # 2. Non-SUPER_ADMIN without tenant context is rejected cleanly (403)
        r_orphan = await client.get("/api/v1/approvals?status=PENDING", headers=orphan_hdr)
        assert r_orphan.status_code == 403

        # 3. SUPER_ADMIN with explicit X-Tenant-Slug gets tenant-scoped 200 OK
        r_scoped_app = await client.get(
            "/api/v1/approvals?status=PENDING",
            headers={**sa_hdr, "X-Tenant-Slug": slug},
        )
        assert r_scoped_app.status_code == 200
        assert isinstance(r_scoped_app.json(), list)

        # 4. Public tenants listing for PlatformWorkspaceSelectorCard
        r_pub = await client.get("/api/v1/public/tenants")
        assert r_pub.status_code == 200
        assert any(t["slug"] == slug for t in r_pub.json().get("tenants", []))

import os
import uuid
from decimal import Decimal

_TEST_DB = "/tmp/eventledger_test_phase_c.db"
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{_TEST_DB}"
os.environ["APP_ENV"] = "test"
os.environ["DEBUG"] = "true"

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import select

from app.core.config import settings
from app.core.database import AsyncSessionLocal, engine
from app.core.security import _AUTH_FAILURES, clear_auth_failures, hash_password
from app.main import app
from app.models.base import Base
from app.models.events import AuditLog
from app.models.tenant import SubscriptionTier, Tenant
from app.models.users import ClientProfile, StaffProfile, StaffRole, User, UserType
from app.routers.public_onboarding import seed_tenant_defaults

settings.DEBUG = True


@pytest_asyncio.fixture(scope="module", autouse=True)
async def setup_phase_c_db():
    assert "sqlite" in str(engine.url), f"Refusing test DDL on non-sqlite URL: {engine.url}"
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    yield
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    if os.path.exists(_TEST_DB):
        os.remove(_TEST_DB)


async def _seed_phase_c_actors(slug: str):
    async with AsyncSessionLocal() as db:
        tenant = Tenant(
            name=f"قاعة الاختبار | Test Hall {slug}",
            slug=slug,
            subscription_tier=SubscriptionTier.PRO,
            currency="YER",
            tax_rate=Decimal("10.00"),
            settings={"defaultSecurityDeposit": 10000},
        )
        db.add(tenant)
        await db.flush()
        await seed_tenant_defaults(db, tenant.id)

        owner = User(
            tenant_id=tenant.id,
            user_type=UserType.INTERNAL_STAFF,
            phone=f"+967770{uuid.uuid4().int % 1000000:06d}",
            email=f"owner-{slug}@phasec.test",
            password_hash=hash_password("OwnerPass123!"),
            full_name="Phase C Owner",
        )
        client = User(
            tenant_id=tenant.id,
            user_type=UserType.CLIENT_PRIMARY,
            phone=f"+967771{uuid.uuid4().int % 1000000:06d}",
            email=f"client-{slug}@phasec.test",
            password_hash=hash_password("ClientPass123!"),
            full_name="Phase C Client",
        )
        super_admin = User(
            tenant_id=None,
            user_type=UserType.SUPER_ADMIN,
            phone=f"+967779{uuid.uuid4().int % 1000000:06d}",
            email=f"sa-{slug}@phasec.test",
            password_hash=hash_password("SuperPass123!"),
            full_name="Phase C Super Admin",
        )
        db.add_all([owner, client, super_admin])
        await db.flush()
        db.add(StaffProfile(user_id=owner.id, role=StaffRole.OWNER, department="ADMIN"))
        db.add(ClientProfile(user_id=client.id))
        await db.commit()
        return tenant, owner, client, super_admin


@pytest.mark.asyncio
async def test_logout_revokes_token_and_audits_across_roles():
    slug = f"pc-{uuid.uuid4().hex[:6]}"
    tenant, owner, client, super_admin = await _seed_phase_c_actors(slug)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        # Anonymous logout returns clean 200 idempotently
        anon_res = await ac.post("/api/v1/auth/logout")
        assert anon_res.status_code == 200
        assert anon_res.json()["revoked"] is False
        assert "no-store" in anon_res.headers.get("cache-control", "").lower()

        # 1. Owner login -> verify -> logout -> revoked -> 401
        login_res = await ac.post(
            "/api/v1/auth/login",
            json={"identifier": owner.email, "password": "OwnerPass123!", "tenant_slug": slug},
        )
        assert login_res.status_code == 200
        owner_token = login_res.json()["access_token"]
        owner_headers = {"Authorization": f"Bearer {owner_token}", "X-Tenant-Slug": slug}

        assert (await ac.get("/api/v1/auth/me", headers=owner_headers)).status_code == 200
        assert (await ac.get("/api/v1/erp/settings/communications", headers=owner_headers)).status_code == 200

        out_res = await ac.post("/api/v1/auth/logout", headers=owner_headers)
        assert out_res.status_code == 200
        assert out_res.json()["status"] == "LOGGED_OUT"
        assert out_res.json()["revoked"] is True

        for protected_path in (
            "/api/v1/auth/me",
            "/api/v1/bookings/events",
            "/api/v1/erp/settings/communications",
            "/api/v1/finance/accounts",
        ):
            r = await ac.get(protected_path, headers=owner_headers)
            assert r.status_code == 401, f"{protected_path} did not reject revoked token: {r.status_code}"

        # 2. Client login -> portal/me -> logout -> 401
        c_login = await ac.post(
            "/api/v1/auth/login",
            json={"identifier": client.email, "password": "ClientPass123!", "tenant_slug": slug},
        )
        assert c_login.status_code == 200
        c_headers = {"Authorization": f"Bearer {c_login.json()['access_token']}", "X-Tenant-Slug": slug}
        assert (await ac.get("/api/v1/portal/me", headers=c_headers)).status_code == 200
        assert (await ac.post("/api/v1/auth/logout", headers=c_headers)).json()["revoked"] is True
        assert (await ac.get("/api/v1/portal/me", headers=c_headers)).status_code == 401

        # 3. Super Admin login -> admin/tenants -> logout -> 401
        sa_login = await ac.post(
            "/api/v1/auth/login",
            json={"identifier": super_admin.email, "password": "SuperPass123!"},
        )
        assert sa_login.status_code == 200
        sa_headers = {"Authorization": f"Bearer {sa_login.json()['access_token']}"}
        assert (await ac.get("/api/v1/admin/tenants", headers=sa_headers)).status_code == 200
        assert (await ac.post("/api/v1/auth/logout", headers=sa_headers)).json()["revoked"] is True
        assert (await ac.get("/api/v1/admin/tenants", headers=sa_headers)).status_code == 401

    async with AsyncSessionLocal() as db:
        logs = (
            await db.execute(
                select(AuditLog).where(
                    AuditLog.tenant_id == tenant.id,
                    AuditLog.action == "USER_LOGGED_OUT",
                )
            )
        ).scalars().all()
        assert len(logs) >= 2


@pytest.mark.asyncio
async def test_role_and_tenant_route_protection_matrix():
    slug_a = f"pca-{uuid.uuid4().hex[:6]}"
    slug_b = f"pcb-{uuid.uuid4().hex[:6]}"
    _, owner_a, client_a, _ = await _seed_phase_c_actors(slug_a)
    await _seed_phase_c_actors(slug_b)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        # Unauthenticated must return 401 across protected scopes
        for path in (
            "/api/v1/auth/me",
            "/api/v1/portal/me",
            "/api/v1/admin/tenants",
            "/api/v1/erp/settings/communications",
            "/api/v1/ops/beo",
            "/api/v1/sync/manifest",
        ):
            res = await ac.get(path)
            assert res.status_code == 401, f"Expected 401 for unauthenticated {path}, got {res.status_code}"

        c_token = (
            await ac.post(
                "/api/v1/auth/login",
                json={"identifier": client_a.email, "password": "ClientPass123!", "tenant_slug": slug_a},
            )
        ).json()["access_token"]
        c_headers = {"Authorization": f"Bearer {c_token}", "X-Tenant-Slug": slug_a}

        # Client cannot call ERP or Admin routes
        for path in (
            "/api/v1/admin/tenants",
            "/api/v1/erp/settings/communications",
            "/api/v1/finance/accounts",
            "/api/v1/ops/beo",
        ):
            res = await ac.get(path, headers=c_headers)
            assert res.status_code == 403, f"Expected 403 for client on {path}, got {res.status_code}"

        o_token = (
            await ac.post(
                "/api/v1/auth/login",
                json={"identifier": owner_a.email, "password": "OwnerPass123!", "tenant_slug": slug_a},
            )
        ).json()["access_token"]

        # Tenant owner cannot access Super Admin routes
        for path in ("/api/v1/admin/tenants", "/api/v1/admin/communications/settings"):
            res = await ac.get(path, headers={"Authorization": f"Bearer {o_token}", "X-Tenant-Slug": slug_a})
            assert res.status_code == 403

        # Cross-tenant staff isolation
        cross = await ac.get(
            "/api/v1/bookings/events",
            headers={"Authorization": f"Bearer {o_token}", "X-Tenant-Slug": slug_b},
        )
        assert cross.status_code == 403


@pytest.mark.asyncio
async def test_security_headers_health_and_auth_rate_limiting():
    slug = f"pcr-{uuid.uuid4().hex[:6]}"
    _, owner, _, _ = await _seed_phase_c_actors(slug)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        h = await ac.get("/health")
        assert h.status_code == 200
        assert h.json()["status"] == "ok"
        assert h.json()["database"] == "ok"
        assert h.headers.get("x-content-type-options") == "nosniff"
        assert h.headers.get("x-frame-options") == "SAMEORIGIN"
        assert h.headers.get("referrer-policy") == "strict-origin-when-cross-origin"

        token = (
            await ac.post(
                "/api/v1/auth/login",
                json={"identifier": owner.email, "password": "OwnerPass123!", "tenant_slug": slug},
            )
        ).json()["access_token"]
        me = await ac.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}", "X-Tenant-Slug": slug})
        assert me.status_code == 200
        assert "no-store" in me.headers.get("cache-control", "").lower()

        # Rate-limit check after 15 invalid password attempts
        brute_id = f"brute-{uuid.uuid4().hex[:6]}@phasec.test"
        try:
            for _ in range(15):
                bad = await ac.post(
                    "/api/v1/auth/login",
                    json={"identifier": brute_id, "password": "WrongPassword999!", "tenant_slug": slug},
                )
                assert bad.status_code == 401
            blocked = await ac.post(
                "/api/v1/auth/login",
                json={"identifier": brute_id, "password": "WrongPassword999!", "tenant_slug": slug},
            )
            assert blocked.status_code == 429
        finally:
            _AUTH_FAILURES.clear()
            clear_auth_failures(brute_id)

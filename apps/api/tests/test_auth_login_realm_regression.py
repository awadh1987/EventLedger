"""Regression tests for native APK vs web tenant/realm login and case-insensitive email resolution."""
from decimal import Decimal
import os
import secrets
import tempfile
import uuid

_RUN_ID = uuid.uuid4().hex[:8]
_TEST_DB = os.path.join(tempfile.gettempdir(), f"eventledger_test_auth_realm_{_RUN_ID}.db")
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{_TEST_DB}"
os.environ["APP_ENV"] = "test"
os.environ["DEBUG"] = "true"

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio

from app.core.config import settings
from app.core.database import AsyncSessionLocal, engine
from app.core.security import hash_password
from app.main import app
from app.models.base import Base
from app.models.tenant import SubscriptionTier, Tenant
from app.models.users import StaffProfile, StaffRole, User, UserType
from app.routers.public_onboarding import seed_tenant_defaults

settings.DEBUG = True


@pytest_asyncio.fixture(scope="module", autouse=True)
async def setup_auth_realm_db():
    assert "sqlite" in str(engine.url), f"Refusing test DDL on non-sqlite URL: {engine.url}"
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    try:
        yield
    finally:
        await engine.dispose()
        if os.path.exists(_TEST_DB):
            os.remove(_TEST_DB)


def _rand_phone(prefix: str = "+96777") -> str:
    return f"{prefix}{secrets.randbelow(9000000) + 1000000}"


@pytest.mark.asyncio
async def test_native_and_web_tenant_realm_login_paths():
    staff_pw = f"StaffPass!{secrets.token_hex(4)}"
    client_pw = f"ClientPass!{secrets.token_hex(4)}"
    other_pw = f"OtherPass!{secrets.token_hex(4)}"

    async with AsyncSessionLocal() as db:
        t_qasr = Tenant(
            name="قصر الأمراء | Qasr Alomara",
            slug="qasralomara",
            subscription_tier=SubscriptionTier.PRO,
            currency="YER",
            tax_rate=Decimal("10.00"),
            max_halls=1,
            is_active=True,
        )
        t_other = Tenant(
            name="قاعة أخرى | Other Hall",
            slug="otherhall",
            subscription_tier=SubscriptionTier.PRO,
            currency="YER",
            tax_rate=Decimal("10.00"),
            max_halls=1,
            is_active=True,
        )
        db.add_all([t_qasr, t_other])
        await db.flush()
        await seed_tenant_defaults(db, t_qasr.id)
        await seed_tenant_defaults(db, t_other.id)

        owner_qasr = User(
            tenant_id=t_qasr.id,
            user_type=UserType.INTERNAL_STAFF,
            email="owner@qasralomara.ye",
            phone=_rand_phone("+96777"),
            password_hash=hash_password(staff_pw),
            full_name="Qasr Owner",
            phone_verified=True,
            is_active=True,
        )
        client_qasr = User(
            tenant_id=t_qasr.id,
            user_type=UserType.CLIENT_PRIMARY,
            email="client@qasralomara.ye",
            phone=_rand_phone("+96773"),
            password_hash=hash_password(client_pw),
            full_name="Qasr Client",
            phone_verified=True,
            is_active=True,
        )
        owner_other = User(
            tenant_id=t_other.id,
            user_type=UserType.INTERNAL_STAFF,
            email="Owner@OtherHall.YE",
            phone=_rand_phone("+96771"),
            password_hash=hash_password(other_pw),
            full_name="Other Owner",
            phone_verified=True,
            is_active=True,
        )
        db.add_all([owner_qasr, client_qasr, owner_other])
        await db.flush()

        db.add_all(
            [
                StaffProfile(
                    user_id=owner_qasr.id,
                    role=StaffRole.OWNER,
                    department="OPS",
                    max_discount_percent=Decimal("100.00"),
                ),
                StaffProfile(
                    user_id=owner_other.id,
                    role=StaffRole.OWNER,
                    department="OPS",
                    max_discount_percent=Decimal("100.00"),
                ),
            ]
        )
        await db.commit()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1a. Explicit tenant_slug + X-Tenant-Slug (web portal path)
        r_web = await client.post(
            "/api/v1/auth/login",
            headers={"X-Tenant-Slug": "qasralomara"},
            json={
                "identifier": "owner@qasralomara.ye",
                "password": staff_pw,
                "tenant_slug": "qasralomara",
            },
        )
        assert r_web.status_code == 200, r_web.text
        d_web = r_web.json()
        assert d_web["user"]["realm"] == "STAFF"
        assert d_web["user"]["tenant_slug"] == "qasralomara"

        # 1b. Apex/root auto-detect from Capacitor APK origin (no tenant_slug / X-Tenant-Slug)
        r_apk_root = await client.post(
            "/api/v1/auth/login",
            headers={"Origin": "https://localhost"},
            json={
                "identifier": "owner@qasralomara.ye",
                "password": staff_pw,
            },
        )
        assert r_apk_root.status_code == 200, r_apk_root.text
        d_apk_root = r_apk_root.json()
        assert d_apk_root["user"]["realm"] == "STAFF"
        assert d_apk_root["user"]["tenant_slug"] == "qasralomara"

        # 1c. Subdomain host resolution (matching APK pinned cloud workspace origin)
        r_sub = await client.post(
            "/api/v1/auth/login",
            headers={
                "Origin": "https://localhost",
                "Host": f"qasralomara.{settings.ROOT_DOMAIN}",
                "X-Forwarded-Host": f"qasralomara.{settings.ROOT_DOMAIN}",
            },
            json={
                "identifier": "owner@qasralomara.ye",
                "password": staff_pw,
            },
        )
        assert r_sub.status_code == 200, r_sub.text
        d_sub = r_sub.json()
        assert d_sub["user"]["realm"] == "STAFF"
        assert d_sub["user"]["tenant_slug"] == "qasralomara"

        # 1d. Case-insensitive + whitespace-padded identifier
        r_case = await client.post(
            "/api/v1/auth/login",
            headers={"Origin": "https://localhost"},
            json={
                "identifier": "  Owner@QasrAlomara.YE  ",
                "password": staff_pw,
            },
        )
        assert r_case.status_code == 200, r_case.text
        assert r_case.json()["user"]["tenant_slug"] == "qasralomara"

        # 2. Domain typo (g instead of q) returns clean 401 Invalid credentials
        r_typo = await client.post(
            "/api/v1/auth/login",
            headers={"Origin": "https://localhost"},
            json={
                "identifier": "owner@gasralomara.ye",
                "password": staff_pw,
            },
        )
        assert r_typo.status_code == 401
        assert r_typo.json()["detail"] == "Invalid credentials"

        # 3. Mixed-case stored email resolves cleanly for lowercase login input
        r_mixed_db = await client.post(
            "/api/v1/auth/login",
            headers={"Origin": "https://localhost"},
            json={
                "identifier": "owner@otherhall.ye",
                "password": other_pw,
            },
        )
        assert r_mixed_db.status_code == 200, r_mixed_db.text
        assert r_mixed_db.json()["user"]["tenant_slug"] == "otherhall"
        assert r_mixed_db.json()["user"]["realm"] == "STAFF"

        # 4. Client portal login returns CLIENT realm
        r_cli = await client.post(
            "/api/v1/auth/login",
            headers={"X-Tenant-Slug": "qasralomara"},
            json={
                "identifier": "client@qasralomara.ye",
                "password": client_pw,
                "tenant_slug": "qasralomara",
            },
        )
        assert r_cli.status_code == 200, r_cli.text
        assert r_cli.json()["user"]["realm"] == "CLIENT"
        assert r_cli.json()["user"]["user_type"] == "CLIENT_PRIMARY"
        assert r_cli.json()["user"]["tenant_slug"] == "qasralomara"

        # 5. Cross-tenant scoping rejects owner@qasralomara.ye under otherhall
        r_cross_hdr = await client.post(
            "/api/v1/auth/login",
            headers={"X-Tenant-Slug": "otherhall"},
            json={
                "identifier": "owner@qasralomara.ye",
                "password": staff_pw,
            },
        )
        assert r_cross_hdr.status_code == 401
        assert r_cross_hdr.json()["detail"] == "Invalid credentials"

        r_cross_body = await client.post(
            "/api/v1/auth/login",
            json={
                "identifier": "owner@qasralomara.ye",
                "password": staff_pw,
                "tenant_slug": "otherhall",
            },
        )
        assert r_cross_body.status_code == 401
        assert r_cross_body.json()["detail"] == "Invalid credentials"

        # 6. Unknown tenant_slug returns 401 Invalid credentials
        r_unknown = await client.post(
            "/api/v1/auth/login",
            json={
                "identifier": "owner@qasralomara.ye",
                "password": staff_pw,
                "tenant_slug": "nonexistent-hall-xyz",
            },
        )
        assert r_unknown.status_code == 401
        assert r_unknown.json()["detail"] == "Invalid credentials"

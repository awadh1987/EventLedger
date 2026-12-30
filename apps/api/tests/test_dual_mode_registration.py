import os
import uuid

_TEST_DB = "/tmp/eventledger_test_dual_mode.db"
if not os.environ.get("DATABASE_URL") or "eventledger_prod" in os.environ.get("DATABASE_URL", ""):
    os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{_TEST_DB}"
os.environ["APP_ENV"] = "test"
os.environ["DEBUG"] = "true"
os.environ.pop("WHATSAPP_ACCESS_TOKEN", None)
os.environ.pop("WHATSAPP_PHONE_NUMBER_ID", None)

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import select

from app.core.database import AsyncSessionLocal, engine
from app.core.idempotency import clear_idempotency_cache
from app.main import app
from app.models.base import Base
from app.models.tenant import PlatformInvoice, SubscriptionStatus, SubscriptionTier, Tenant


@pytest_asyncio.fixture(scope="module", autouse=True)
async def setup_dual_mode_db():
    url_str = str(engine.url)
    assert "sqlite" in url_str or url_str.endswith("_test"), f"Refusing test DDL on non-test URL: {url_str}"
    clear_idempotency_cache()
    if "sqlite" in url_str:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.drop_all)
            await conn.run_sync(Base.metadata.create_all)
    yield
    clear_idempotency_cache()
    if "sqlite" in url_str:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.drop_all)
        if os.path.exists(_TEST_DB):
            os.remove(_TEST_DB)


@pytest.mark.asyncio
async def test_trial_30d_default_and_explicit():
    slug_default = f"el-trial-{uuid.uuid4().hex[:6]}"
    slug_explicit = f"el-trial2-{uuid.uuid4().hex[:6]}"

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://localhost") as client:
        res_def = await client.post(
            "/api/v1/public/tenants/register",
            json={
                "venue_name": "قاعة السعادة",
                "slug": slug_default,
                "owner_name": "خالد السعيد",
                "owner_phone": f"+967771{uuid.uuid4().int % 1000000:06d}",
                "owner_email": f"{slug_default}@example.test",
                "owner_password": "Password123!",
            },
        )
        assert res_def.status_code == 200, res_def.text
        data_def = res_def.json()
        assert data_def["registration_mode"] == "trial_30d"
        assert data_def["billing_status"] == "trial"
        assert data_def["billing_cycle"] == "monthly"
        assert isinstance(data_def["trial_ends_at"], str) and len(data_def["trial_ends_at"]) >= 10
        assert data_def["platform_invoice"]["amount"] == 0.0
        assert data_def["platform_invoice"]["status"] == "TRIAL_FREE"

        res_exp = await client.post(
            "/api/v1/public/tenants/register",
            json={
                "venue_name": "قاعة النور",
                "slug": slug_explicit,
                "owner_name": "علي النور",
                "owner_phone": f"+967772{uuid.uuid4().int % 1000000:06d}",
                "owner_email": f"{slug_explicit}@example.test",
                "owner_password": "Password123!",
                "registration_mode": "trial_30d",
                "plan_tier": "starter",
                "default_currency": "YER",
            },
        )
        assert res_exp.status_code == 200, res_exp.text
        data_exp = res_exp.json()
        assert data_exp["registration_mode"] == "trial_30d"
        assert data_exp["plan_tier"] == "starter"
        assert data_exp["subscription_tier"] == "BASIC"
        assert data_exp["billing_status"] == "trial"
        assert data_exp["platform_invoice"]["amount"] == 0.0

    async with AsyncSessionLocal() as db:
        t = (await db.execute(select(Tenant).where(Tenant.slug == slug_default))).scalar_one()
        assert t.subscription_status == SubscriptionStatus.TRIAL
        assert t.trial_ends_at is not None


@pytest.mark.asyncio
async def test_paid_permanent_with_and_without_reference():
    slug_ref = f"el-paidref-{uuid.uuid4().hex[:6]}"
    slug_cash = f"el-paidcash-{uuid.uuid4().hex[:6]}"

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://localhost") as client:
        res_ref = await client.post(
            "/api/v1/public/tenants/register",
            json={
                "venue_name": "قاعة الفخامة الملكية",
                "slug": slug_ref,
                "owner_name": "ماجد الحميري",
                "owner_phone": f"+967773{uuid.uuid4().int % 1000000:06d}",
                "owner_email": f"{slug_ref}@example.test",
                "owner_password": "Password123!",
                "registration_mode": "paid_permanent",
                "plan_tier": "pro",
                "billing_cycle": "annual",
                "default_currency": "SAR",
                "payment_method": "kuraimi",
                "payment_reference": "KRM-EL-9901",
            },
        )
        assert res_ref.status_code == 200, res_ref.text
        data_ref = res_ref.json()
        assert data_ref["registration_mode"] == "paid_permanent"
        assert data_ref["plan_tier"] == "pro"
        assert data_ref["subscription_tier"] == "PRO"
        assert data_ref["billing_cycle"] == "yearly"
        assert data_ref["billing_status"] == "paid_pending_verification"
        assert data_ref["trial_ends_at"] is None
        assert data_ref["default_currency"] == "SAR"
        assert data_ref["payment_method"] == "kuraimi"
        assert data_ref["payment_reference"] == "KRM-EL-9901"
        assert data_ref["platform_invoice"]["status"] == "UNDER_REVIEW"
        assert data_ref["platform_invoice"]["transfer_reference"] == "KRM-EL-9901"

        res_cash = await client.post(
            "/api/v1/public/tenants/register",
            json={
                "venue_name": "مجمع القاعات الكبرى",
                "slug": slug_cash,
                "owner_name": "ياسر العولقي",
                "owner_phone": f"+967774{uuid.uuid4().int % 1000000:06d}",
                "owner_email": f"{slug_cash}@example.test",
                "owner_password": "Password123!",
                "registration_mode": "paid_permanent",
                "plan_tier": "enterprise",
                "billing_cycle": "monthly",
                "default_currency": "USD",
                "payment_method": "cash",
                "payment_amount": 0.01,
            },
        )
        assert res_cash.status_code == 200, res_cash.text
        data_cash = res_cash.json()
        assert data_cash["registration_mode"] == "paid_permanent"
        assert data_cash["plan_tier"] == "enterprise"
        assert data_cash["subscription_tier"] == "ENTERPRISE"
        assert data_cash["billing_cycle"] == "monthly"
        assert data_cash["billing_status"] == "paid_pending_verification"
        assert data_cash["trial_ends_at"] is None
        assert data_cash["payment_method"] == "cash"
        assert data_cash["payment_reference"] is None
        assert data_cash["platform_invoice"]["status"] == "UNDER_REVIEW"
        assert data_cash["platform_invoice"]["amount"] > 1.0

    async with AsyncSessionLocal() as db:
        t_ref = (await db.execute(select(Tenant).where(Tenant.slug == slug_ref))).scalar_one()
        assert t_ref.subscription_status == SubscriptionStatus.SUSPENDED
        assert t_ref.subscription_tier == SubscriptionTier.PRO
        assert t_ref.trial_ends_at is None
        t_cash = (await db.execute(select(Tenant).where(Tenant.slug == slug_cash))).scalar_one()
        assert t_cash.subscription_status == SubscriptionStatus.SUSPENDED
        assert t_cash.suspension_reason == "PAYMENT_PENDING_VERIFICATION"
        inv_ref = (
            await db.execute(select(PlatformInvoice).where(PlatformInvoice.tenant_id == t_ref.id))
        ).scalar_one()
        assert inv_ref.status == "UNDER_REVIEW"
        assert inv_ref.transfer_reference == "KRM-EL-9901"
        assert inv_ref.billing_cycle == "YEARLY"
        assert inv_ref.paid_at is None

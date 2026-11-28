import os
import uuid
from decimal import Decimal

_TEST_DB = "/tmp/eventledger_test_phase_f.db"
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{_TEST_DB}"
os.environ["APP_ENV"] = "test"
os.environ["DEBUG"] = "true"

import pytest
import pytest_asyncio
from sqlalchemy import select

from app.core.config import settings
from app.core.database import AsyncSessionLocal, engine
from app.core.security import hash_password
from app.models.base import Base
from app.models.tenant import SubscriptionTier, Tenant
from app.models.users import StaffProfile, StaffRole, User, UserType
from app.services.comms_service import CommsService, _default_platform_whatsapp_sender
from app.workers.celery_tasks import celery_app

settings.DEBUG = True


@pytest_asyncio.fixture(scope="module", autouse=True)
async def setup_phase_f_db():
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
async def test_phase_f_single_hall_default_and_whatsapp_phone_alignment(monkeypatch):
    monkeypatch.delenv("PLATFORM_WHATSAPP_NUMBER", raising=False)
    monkeypatch.setattr(settings, "SUPER_ADMIN_PHONE", "+967735736733")
    monkeypatch.delenv("WHATSAPP_ACCESS_TOKEN", raising=False)
    monkeypatch.delenv("WHATSAPP_PHONE_NUMBER_ID", raising=False)

    assert _default_platform_whatsapp_sender() == "+967735736733"

    slug_qasr = f"pf-qasr-{uuid.uuid4().hex[:6]}"
    slug_bad = f"pf-bad-{uuid.uuid4().hex[:6]}"
    async with AsyncSessionLocal() as db:
        t_qasr = Tenant(
            name="Qasr Alomara Test",
            slug=slug_qasr,
            subscription_tier=SubscriptionTier.PRO,
            currency="YER",
            tax_rate=Decimal("10.00"),
            settings={"storefront_meta": {"whatsappNumber": "775599883"}},
        )
        t_bad = Tenant(
            name="Bad Phone Fallback Test",
            slug=slug_bad,
            subscription_tier=SubscriptionTier.BASIC,
            currency="YER",
            tax_rate=Decimal("5.00"),
            settings={},
        )
        assert t_qasr.max_halls in (None, 1)
        db.add_all([t_qasr, t_bad])
        await db.flush()
        assert t_qasr.max_halls == 1
        assert t_bad.max_halls == 1

        bad_owner = User(
            tenant_id=t_bad.id,
            user_type=UserType.INTERNAL_STAFF,
            phone="73673573e",
            email=f"owner-{slug_bad}@pf.test",
            password_hash=hash_password("Pass12345!"),
            full_name="Malformed Phone Staff",
        )
        db.add(bad_owner)
        await db.flush()
        db.add(StaffProfile(user_id=bad_owner.id, role=StaffRole.OWNER, department="Management"))
        await db.flush()

        p_cfg = await CommsService.ensure_platform_comm_settings(db)
        assert p_cfg.whatsapp_sender_number == "+967735736733"

        q_cfg = await CommsService.ensure_tenant_comm_settings(db, t_qasr)
        b_cfg = await CommsService.ensure_tenant_comm_settings(db, t_bad)
        assert q_cfg.whatsapp_sender_number == "+967775599883"
        assert b_cfg.whatsapp_sender_number == "+967735736733"

        status, ext_id, sender, err = await CommsService._dispatch_whatsapp(
            db,
            "+967735736733",
            "Go-Live Readiness Check",
            p_cfg=p_cfg,
            scope="PLATFORM",
        )
        assert status == "SIMULATED_FALLBACK"
        assert ext_id and ext_id.startswith("sim-wa-")
        assert sender == "+967735736733"
        assert err is None
        await db.commit()


def test_phase_f_celery_beat_schedule_registered():
    sched = celery_app.conf.beat_schedule or {}
    assert "sweep-overdue-48h-holds" in sched
    assert sched["sweep-overdue-48h-holds"]["task"] == "eventledger.sweep_overdue_48h_holds"
    assert "send-lifecycle-reminders" in sched
    assert sched["send-lifecycle-reminders"]["task"] == "eventledger.send_lifecycle_reminders"


def test_phase_f_rate_limit_respects_x_real_ip_and_tenant_slug():
    from fastapi import HTTPException
    from starlette.requests import Request
    from app.core.security import check_endpoint_rate_limit, clear_endpoint_rate_limits

    clear_endpoint_rate_limits()
    try:
        def _make_req(ip: str, slug: str) -> Request:
            return Request(
                {
                    "type": "http",
                    "method": "POST",
                    "path": "/api/v1/bookings/hold",
                    "headers": [
                        (b"x-real-ip", ip.encode()),
                        (b"x-tenant-slug", slug.encode()),
                    ],
                }
            )

        for _ in range(3):
            check_endpoint_rate_limit(_make_req("203.0.113.10", "tenant-a"), "phase_f:test", max_requests=3, window_seconds=60)
        # Same tenant + different client IP must have an independent bucket
        check_endpoint_rate_limit(_make_req("203.0.113.11", "tenant-a"), "phase_f:test", max_requests=3, window_seconds=60)
        # Different tenant + same client IP must have an independent bucket
        check_endpoint_rate_limit(_make_req("203.0.113.10", "tenant-b"), "phase_f:test", max_requests=3, window_seconds=60)

        with pytest.raises(HTTPException) as exc_info:
            check_endpoint_rate_limit(_make_req("203.0.113.10", "tenant-a"), "phase_f:test", max_requests=3, window_seconds=60)
        assert exc_info.value.status_code == 429
    finally:
        clear_endpoint_rate_limits()

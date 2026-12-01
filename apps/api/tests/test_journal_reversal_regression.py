"""Regression tests for POST /api/v1/finance/journal-entries/{entry_id}/reverse and audit FK hardening."""
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import os
import secrets
import tempfile
import uuid

_RUN_ID = uuid.uuid4().hex[:8]
_TEST_DB = os.path.join(tempfile.gettempdir(), f"eventledger_test_je_rev_{_RUN_ID}.db")
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{_TEST_DB}"
os.environ["APP_ENV"] = "test"
os.environ["DEBUG"] = "true"

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import event, select, text

from app.core.config import settings
from app.core.database import AsyncSessionLocal, engine
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.accounting import AccountingPeriod, ChartOfAccount, JournalEntry, JournalLine, PeriodStatus
from app.models.base import Base, utcnow
from app.models.events import AuditLog, Event, EventStatus
from app.models.tenant import SubscriptionTier, Tenant
from app.models.users import StaffProfile, StaffRole, User, UserType
from app.models.venue import Hall
from app.routers.public_onboarding import seed_tenant_defaults
from app.services.accounting_service import DoubleEntryService

settings.DEBUG = True


def _enable_sqlite_fk(dbapi_connection, _connection_record):
    cursor = dbapi_connection.cursor()
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.close()


@pytest_asyncio.fixture(scope="module", autouse=True)
async def setup_journal_reversal_db():
    assert "sqlite" in str(engine.url), f"Refusing test DDL on non-sqlite URL: {engine.url}"
    async with engine.begin() as conn:
        await conn.execute(text("PRAGMA foreign_keys=OFF"))
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)

    event.listen(engine.sync_engine, "connect", _enable_sqlite_fk)
    await engine.dispose()
    try:
        yield
    finally:
        if event.contains(engine.sync_engine, "connect", _enable_sqlite_fk):
            event.remove(engine.sync_engine, "connect", _enable_sqlite_fk)
        await engine.dispose()
        if os.path.exists(_TEST_DB):
            os.remove(_TEST_DB)


def _staff_headers(user: User, tenant_slug: str, role: StaffRole) -> dict[str, str]:
    tok = create_access_token(user.id, user.tenant_id, user.user_type, role)
    return {
        "Authorization": f"Bearer {tok}",
        "X-Portal-Realm": "STAFF",
        "X-Tenant-Slug": tenant_slug,
    }


def _rand_phone(prefix: str = "+96777") -> str:
    return f"{prefix}{secrets.randbelow(9000000) + 1000000}"


async def _seed_tenant_finance(slug_prefix: str):
    slug = f"{slug_prefix}-{uuid.uuid4().hex[:6]}"
    async with AsyncSessionLocal() as db:
        tenant = Tenant(
            name=f"قصر الأمراء | {slug}",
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

        fin_user = User(
            tenant_id=tenant.id,
            user_type=UserType.INTERNAL_STAFF,
            email=f"fin-{slug}@eventledger.test",
            phone=_rand_phone("+96771"),
            password_hash=hash_password("FinancePass123!"),
            full_name="Finance Officer",
            phone_verified=True,
            is_active=True,
        )
        client_user = User(
            tenant_id=tenant.id,
            user_type=UserType.CLIENT_PRIMARY,
            email=f"cli-{slug}@eventledger.test",
            phone=_rand_phone("+96773"),
            password_hash=hash_password("ClientPass123!"),
            full_name="Event Client",
            phone_verified=True,
            is_active=True,
        )
        db.add_all([fin_user, client_user])
        await db.flush()
        db.add(
            StaffProfile(
                user_id=fin_user.id,
                role=StaffRole.FINANCE,
                department="FINANCE",
                max_discount_percent=Decimal("15.00"),
            )
        )
        hall = Hall(
            tenant_id=tenant.id,
            name="Royal Hall",
            name_ar="القاعة الملكية",
            capacity_banquet=250,
            capacity_theater=400,
            base_price=Decimal("250000.00"),
        )
        db.add(hall)
        await db.flush()

        start_dt = (datetime.now(timezone.utc) + timedelta(days=20)).replace(tzinfo=None)
        ev = Event(
            tenant_id=tenant.id,
            hall_id=hall.id,
            primary_client_id=client_user.id,
            event_code=f"EVT-{uuid.uuid4().hex[:6].upper()}",
            title="Annual Gala",
            event_type="WEDDING",
            start_time=start_dt,
            end_time=start_dt + timedelta(hours=5),
            status=EventStatus.CONFIRMED,
            guest_count=200,
        )
        db.add(ev)
        await db.flush()

        accs = {
            c.code: c.id
            for c in (
                await db.execute(select(ChartOfAccount).where(ChartOfAccount.tenant_id == tenant.id))
            )
            .scalars()
            .all()
        }
        await db.commit()
        return {
            "tenant_id": tenant.id,
            "slug": slug,
            "fin_user": fin_user,
            "fin_headers": _staff_headers(fin_user, slug, StaffRole.FINANCE),
            "event_id": ev.id,
            "accounts": accs,
        }


@pytest.mark.asyncio
async def test_reverse_journal_entry_deleted_event_and_edge_guards():
    a = await _seed_tenant_finance("qasralomara")
    b = await _seed_tenant_finance("otherhall")

    deleted_event_id = uuid.uuid4()
    async with AsyncSessionLocal() as db:
        # Entry #1 points to a historical deleted/non-existent event_id (exact production trigger for audit_logs_event_id_fkey)
        je_orphan = await DoubleEntryService.post_balanced_entry(
            db=db,
            tenant_id=a["tenant_id"],
            created_by_id=a["fin_user"].id,
            reference="REV-ORPHAN-01",
            description="Historical booking posting after event cleanup",
            event_id=deleted_event_id,
            lines=[
                {"account_id": a["accounts"]["1020"], "debit": Decimal("50000.00"), "credit": Decimal("0.00")},
                {"account_id": a["accounts"]["4000"], "debit": Decimal("0.00"), "credit": Decimal("50000.00")},
            ],
            is_system_posting=True,
        )
        # Entry #2 points to a live Event row
        je_live = await DoubleEntryService.post_balanced_entry(
            db=db,
            tenant_id=a["tenant_id"],
            created_by_id=a["fin_user"].id,
            reference="REV-LIVE-02",
            description="Active event entry",
            event_id=a["event_id"],
            lines=[
                {"account_id": a["accounts"]["1010"], "debit": Decimal("25000.00"), "credit": Decimal("0.00")},
                {"account_id": a["accounts"]["3000"], "debit": Decimal("0.00"), "credit": Decimal("25000.00")},
            ],
            is_system_posting=False,
        )
        # Entry #3 for closed fiscal period test
        je_period = await DoubleEntryService.post_balanced_entry(
            db=db,
            tenant_id=a["tenant_id"],
            created_by_id=a["fin_user"].id,
            reference="REV-PERIOD-03",
            description="Period lock guard test entry",
            event_id=a["event_id"],
            lines=[
                {"account_id": a["accounts"]["1010"], "debit": Decimal("10000.00"), "credit": Decimal("0.00")},
                {"account_id": a["accounts"]["3000"], "debit": Decimal("0.00"), "credit": Decimal("10000.00")},
            ],
            is_system_posting=False,
        )
        await db.commit()
        orphan_id = str(je_orphan.id)
        live_id = str(je_live.id)
        period_je_id = str(je_period.id)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Reversing an entry whose event_id no longer exists in events MUST return 200 (not 500)
        r_orphan = await client.post(
            f"/api/v1/finance/journal-entries/{orphan_id}/reverse",
            headers=a["fin_headers"],
            json={"reason": "Historical event removed"},
        )
        assert r_orphan.status_code == 200, r_orphan.text
        rev_orphan_id = r_orphan.json()["reversal_entry_id"]

        async with AsyncSessionLocal() as db:
            orig_row = (
                await db.execute(select(JournalEntry).where(JournalEntry.id == uuid.UUID(orphan_id)))
            ).scalar_one()
            rev_row = (
                await db.execute(select(JournalEntry).where(JournalEntry.id == uuid.UUID(rev_orphan_id)))
            ).scalar_one()
            rev_lines = (
                await db.execute(
                    select(JournalLine).where(
                        JournalLine.journal_entry_id == rev_row.id,
                        JournalLine.tenant_id == a["tenant_id"],
                    )
                )
            ).scalars().all()
            audit_row = (
                await db.execute(
                    select(AuditLog).where(
                        AuditLog.tenant_id == a["tenant_id"],
                        AuditLog.action == "JOURNAL_ENTRY_REVERSED",
                    )
                )
            ).scalars().all()
            orphan_audits = [x for x in audit_row if (x.new_value or {}).get("original_entry_id") == orphan_id]
            assert len(orphan_audits) == 1
            assert orphan_audits[0].event_id is None
            assert orphan_audits[0].new_value["original_event_id"] == str(deleted_event_id)
            assert orig_row.status == "REVERSED"
            assert rev_row.reversed_entry_id == orig_row.id
            assert sum((Decimal(str(l.debit)) for l in rev_lines), Decimal("0.00")) == Decimal("50000.00")
            assert sum((Decimal(str(l.credit)) for l in rev_lines), Decimal("0.00")) == Decimal("50000.00")

        # 2. Reversing an entry with a live Event links AuditLog.event_id cleanly
        r_live = await client.post(
            f"/api/v1/finance/journal-entries/{live_id}/reverse",
            headers=a["fin_headers"],
            json={"reason": "Live event reversal"},
        )
        assert r_live.status_code == 200, r_live.text
        async with AsyncSessionLocal() as db:
            all_rev_audits = (
                await db.execute(
                    select(AuditLog).where(
                        AuditLog.tenant_id == a["tenant_id"],
                        AuditLog.action == "JOURNAL_ENTRY_REVERSED",
                    )
                )
            ).scalars().all()
            live_audits = [x for x in all_rev_audits if (x.new_value or {}).get("original_entry_id") == live_id]
            assert len(live_audits) == 1
            assert live_audits[0].event_id == a["event_id"]

        # Trial Balance remains balanced after reversals
        r_tb = await client.get("/api/v1/finance/trial-balance", headers=a["fin_headers"])
        assert r_tb.status_code == 200
        assert r_tb.json()["is_balanced"] is True

        # 3. Duplicate reversal & reversing a reversal entry both return 409
        r_dup = await client.post(
            f"/api/v1/finance/journal-entries/{orphan_id}/reverse",
            headers=a["fin_headers"],
            json={"reason": "Retry duplicate"},
        )
        assert r_dup.status_code == 409

        r_rev_of_rev = await client.post(
            f"/api/v1/finance/journal-entries/{rev_orphan_id}/reverse",
            headers=a["fin_headers"],
            json={"reason": "Reverse the reversal"},
        )
        assert r_rev_of_rev.status_code == 409

        # 4. Missing UUID -> 404; invalid UUID -> 422
        assert (
            await client.post(
                f"/api/v1/finance/journal-entries/{uuid.uuid4()}/reverse",
                headers=a["fin_headers"],
                json={},
            )
        ).status_code == 404
        assert (
            await client.post(
                "/api/v1/finance/journal-entries/not-a-uuid/reverse",
                headers=a["fin_headers"],
                json={},
            )
        ).status_code == 422

        # 5. Cross-tenant reversal returns 404 and leaves Tenant A entry untouched
        r_cross = await client.post(
            f"/api/v1/finance/journal-entries/{period_je_id}/reverse",
            headers=b["fin_headers"],
            json={"reason": "Cross tenant attempt"},
        )
        assert r_cross.status_code == 404

        # 6. Closed accounting period blocks reversal cleanly with 400 and preserves POSTED status
        async with AsyncSessionLocal() as db:
            now_utc = utcnow()
            period = (
                await db.execute(
                    select(AccountingPeriod).where(
                        AccountingPeriod.tenant_id == a["tenant_id"],
                        AccountingPeriod.period_number == now_utc.month,
                        AccountingPeriod.name.startswith(str(now_utc.year)),
                    )
                )
            ).scalar_one()
            period.status = PeriodStatus.CLOSED
            await db.commit()

        r_closed = await client.post(
            f"/api/v1/finance/journal-entries/{period_je_id}/reverse",
            headers=a["fin_headers"],
            json={"reason": "Closed period check"},
        )
        assert r_closed.status_code == 400

        async with AsyncSessionLocal() as db:
            still_posted = (
                await db.execute(select(JournalEntry).where(JournalEntry.id == uuid.UUID(period_je_id)))
            ).scalar_one()
            assert still_posted.status == "POSTED"

            # Reopen period for post_journal_entry test
            period = (
                await db.execute(
                    select(AccountingPeriod).where(
                        AccountingPeriod.tenant_id == a["tenant_id"],
                        AccountingPeriod.period_number == now_utc.month,
                        AccountingPeriod.name.startswith(str(now_utc.year)),
                    )
                )
            ).scalar_one()
            period.status = PeriodStatus.OPEN
            await db.commit()

        # 7. Posting manual journal entry with non-existent event_id returns 404 rather than FK 500
        r_missing_ev = await client.post(
            "/api/v1/finance/journal-entries",
            headers=a["fin_headers"],
            json={
                "reference": "MISSING-EVT",
                "description": "Missing event guard",
                "event_id": str(uuid.uuid4()),
                "lines": [
                    {"account_id": str(a["accounts"]["1010"]), "debit": 1000, "credit": 0},
                    {"account_id": str(a["accounts"]["3000"]), "debit": 0, "credit": 1000},
                ],
            },
        )
        assert r_missing_ev.status_code == 404

import io
import os
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal

_TEST_DB = "/tmp/eventledger_test_interaction_safety.db"
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{_TEST_DB}"
os.environ["APP_ENV"] = "test"
os.environ["DEBUG"] = "true"
os.environ.pop("WHATSAPP_ACCESS_TOKEN", None)
os.environ.pop("WHATSAPP_PHONE_NUMBER_ID", None)

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import func, select

from app.core.database import AsyncSessionLocal, engine
from app.core.idempotency import clear_idempotency_cache
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.accounting import (
    AccountingConfig,
    AccountType,
    ChartOfAccount,
    DepositStatus,
    EventExpense,
    Invoice,
    InvoiceStatus,
    JournalEntry,
    PaymentMilestone,
    default_normal_balance,
)
from app.models.base import Base, utcnow
from app.models.events import AuditLog, Event, EventStatus
from app.models.tenant import SubscriptionTier, Tenant, TenantBranding
from app.models.users import ClientCategory, ClientProfile, StaffProfile, StaffRole, User, UserType
from app.models.venue import Hall
from app.services.accounting_service import DoubleEntryService


@pytest_asyncio.fixture(scope="module", autouse=True)
async def setup_idempotency_db():
    assert "sqlite" in str(engine.url), f"Refusing test DDL on non-sqlite URL: {engine.url}"
    clear_idempotency_cache()
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    yield
    clear_idempotency_cache()
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    if os.path.exists(_TEST_DB):
        os.remove(_TEST_DB)


async def _seed_tenant_with_coa(db, slug: str):
    tenant = Tenant(
        name="قصر الأمان التجريبي | Safety Test Palace",
        slug=slug,
        currency="USD",
        tax_rate=Decimal("0.00"),
        subscription_tier=SubscriptionTier.ENTERPRISE,
        settings={"defaultSecurityDeposit": 300},
    )
    db.add(tenant)
    await db.flush()
    db.add(TenantBranding(tenant_id=tenant.id))

    accounts = [
        ("1010", "الصندوق الرئيسي", "Main Cash Drawer", AccountType.ASSET, True, False),
        ("1020", "البنك والمحافظ", "Bank & E-Wallets", AccountType.ASSET, True, False),
        ("1100", "ذمم العملاء", "Accounts Receivable", AccountType.ASSET, True, True),
        ("2100", "تأمينات الأضرار", "Refundable Security Deposits", AccountType.LIABILITY, True, True),
        ("2200", "ضريبة القيمة المضافة", "Tax Payable", AccountType.LIABILITY, True, True),
        ("4000", "إيرادات القاعات", "Hall Rental Revenue", AccountType.REVENUE, True, False),
        ("4100", "إيرادات الضيافة", "Catering Revenue", AccountType.REVENUE, True, False),
        ("4200", "إيرادات الأضرار", "Damage Recovery Revenue", AccountType.REVENUE, True, False),
        ("5000", "تكلفة الضيافة", "Catering COGS", AccountType.EXPENSE, True, False),
        ("5100", "مصروفات التشغيل", "Event Operating Expenses", AccountType.EXPENSE, True, False),
    ]
    acc_ids = {}
    for code, ar, en, atype, is_sys, is_ctrl in accounts:
        acc = ChartOfAccount(
            tenant_id=tenant.id,
            code=code,
            name_ar=ar,
            name_en=en,
            account_type=atype,
            normal_balance=default_normal_balance(atype),
            is_control_account=is_ctrl,
            is_system=is_sys,
        )
        db.add(acc)
        await db.flush()
        acc_ids[code] = acc.id

    db.add(
        AccountingConfig(
            tenant_id=tenant.id,
            cash_account_id=acc_ids["1010"],
            bank_account_id=acc_ids["1020"],
            accounts_receivable_id=acc_ids["1100"],
            security_deposit_liab_id=acc_ids["2100"],
            tax_payable_account_id=acc_ids["2200"],
            hall_revenue_account_id=acc_ids["4000"],
            catering_revenue_account_id=acc_ids["4100"],
            catering_cogs_account_id=acc_ids["5000"],
            damage_recovery_account_id=acc_ids["4200"],
            general_expense_account_id=acc_ids["5100"],
        )
    )
    await DoubleEntryService.ensure_fiscal_year_with_periods(db, tenant.id, utcnow().year)

    hall = Hall(
        tenant_id=tenant.id,
        name="Grand Safety Hall",
        name_ar="القاعة الكبرى",
        capacity_banquet=500,
        capacity_theater=800,
        base_price=Decimal("1200.00"),
    )
    admin_u = User(
        tenant_id=tenant.id,
        user_type=UserType.INTERNAL_STAFF,
        phone=f"+967770{uuid.uuid4().int % 1000000:06d}",
        email=f"admin@{slug}.test",
        password_hash=hash_password("Pass12345!"),
        full_name="Tenant Admin",
    )
    client_u = User(
        tenant_id=tenant.id,
        user_type=UserType.CLIENT_PRIMARY,
        phone=f"+967771{uuid.uuid4().int % 1000000:06d}",
        email=f"client@{slug}.test",
        password_hash=hash_password("Pass12345!"),
        full_name="Idempotency Client",
    )
    db.add_all([hall, admin_u, client_u])
    await db.flush()
    db.add(StaffProfile(user_id=admin_u.id, role=StaffRole.ADMIN, department="MANAGEMENT"))
    db.add(ClientProfile(user_id=client_u.id, client_category=ClientCategory.INDIVIDUAL_B2C))
    await db.commit()
    return tenant, hall, admin_u, client_u, acc_ids


def _png_bytes() -> bytes:
    return (
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
        b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc```\x00\x00"
        b"\x00\x04\x00\x01\xf6\x178U\x00\x00\x00\x00IEND\xaeB`\x82"
    )


@pytest.mark.asyncio
async def test_booking_hold_and_receipt_upload_idempotency():
    slug = f"idem-bk-{uuid.uuid4().hex[:6]}"
    async with AsyncSessionLocal() as db:
        tenant, hall, admin_u, _, _ = await _seed_tenant_with_coa(db, slug)
        tenant_id, hall_id = tenant.id, hall.id
        admin_hdr = {
            "Authorization": f"Bearer {create_access_token(admin_u.id, tenant_id, UserType.INTERNAL_STAFF, StaffRole.ADMIN)}",
            "X-Tenant-Slug": slug,
        }

    start_dt = (datetime.now(timezone.utc) + timedelta(days=30)).replace(hour=17, minute=0, second=0, microsecond=0)
    hold_payload = {
        "hall_id": str(hall_id),
        "event_type": "WEDDING",
        "start_time": start_dt.isoformat(),
        "end_time": (start_dt + timedelta(hours=5)).isoformat(),
        "guest_count": 250,
        "client_full_name": "Double Click Client",
        "client_phone": f"+967772{uuid.uuid4().int % 1000000:06d}",
        "client_password": "Password123!",
    }
    idem_hold_hdr = {"X-Tenant-Slug": slug, "X-Idempotency-Key": f"hold-{uuid.uuid4().hex}"}

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Duplicate booking/hold with same X-Idempotency-Key replays exact event & creates 1 row
        r1 = await client.post("/api/v1/bookings/hold", headers=idem_hold_hdr, json=hold_payload)
        assert r1.status_code == 200, r1.text
        r2 = await client.post("/api/v1/bookings/hold", headers=idem_hold_hdr, json=hold_payload)
        assert r2.status_code == 200, r2.text
        assert r1.json()["event_id"] == r2.json()["event_id"]
        assert r1.json() == r2.json()

        # New key for same overlapping slot hits 409 slot conflict
        r_conflict = await client.post(
            "/api/v1/bookings/hold",
            headers={"X-Tenant-Slug": slug, "X-Idempotency-Key": f"hold-new-{uuid.uuid4().hex}"},
            json=hold_payload,
        )
        assert r_conflict.status_code == 409

        hold_data = r1.json()
        first_ms = next(m for m in hold_data["milestones"] if not m["is_security_deposit"])
        ms_id = str(first_ms["id"])

        async with AsyncSessionLocal() as db:
            ev_count = await db.scalar(select(func.count(Event.id)).where(Event.tenant_id == tenant_id))
            assert ev_count == 1
            ms_rows = (
                await db.execute(
                    select(PaymentMilestone).where(
                        PaymentMilestone.tenant_id == tenant_id,
                        PaymentMilestone.invoice_id == uuid.UUID(hold_data["invoice"]["id"]),
                    )
                )
            ).scalars().all()
            assert len(ms_rows) >= 1

        # 2. Public receipt upload replay with same X-Idempotency-Key
        pub_key = f"pub-rcpt-{uuid.uuid4().hex}"
        up1 = await client.post(
            f"/api/v1/public/milestones/{ms_id}/receipt",
            headers={"X-Tenant-Slug": slug, "X-Idempotency-Key": pub_key},
            data={
                "upload_token": first_ms["upload_token"],
                "payment_method": "KURAIMI_BANK",
                "transfer_reference": "REF-IDEM-1",
            },
            files={"receipt": ("receipt.png", io.BytesIO(_png_bytes()), "image/png")},
        )
        assert up1.status_code == 200, up1.text
        up2 = await client.post(
            f"/api/v1/public/milestones/{ms_id}/receipt",
            headers={"X-Tenant-Slug": slug, "X-Idempotency-Key": pub_key},
            data={
                "upload_token": first_ms["upload_token"],
                "payment_method": "KURAIMI_BANK",
                "transfer_reference": "REF-IDEM-1",
            },
            files={"receipt": ("receipt.png", io.BytesIO(_png_bytes()), "image/png")},
        )
        assert up2.status_code == 200, up2.text
        assert up1.json() == up2.json()

        # Portal receipt upload replay on same milestone before verify
        portal_key = f"portal-rcpt-{uuid.uuid4().hex}"
        pr1 = await client.post(
            f"/api/v1/portal/milestones/{ms_id}/receipt",
            headers={**admin_hdr, "X-Idempotency-Key": portal_key},
            data={"payment_method": "KURAIMI_BANK", "transfer_reference": "REF-IDEM-PORTAL"},
            files={"receipt": ("receipt.png", io.BytesIO(_png_bytes()), "image/png")},
        )
        pr2 = await client.post(
            f"/api/v1/portal/milestones/{ms_id}/receipt",
            headers={**admin_hdr, "X-Idempotency-Key": portal_key},
            data={"payment_method": "KURAIMI_BANK", "transfer_reference": "REF-IDEM-PORTAL"},
            files={"receipt": ("receipt.png", io.BytesIO(_png_bytes()), "image/png")},
        )
        assert pr1.status_code == 200, pr1.text
        assert pr2.status_code == 200, pr2.text
        assert pr1.json() == pr2.json()

        # Verify milestone -> marks PAID
        ver = await client.patch(
            f"/api/v1/erp/finance/milestones/{ms_id}/verify",
            headers=admin_hdr,
            json={"payment_method": "KURAIMI_BANK", "is_security_deposit": False, "reference": "REF-VER-1"},
        )
        assert ver.status_code == 200, ver.text

        # New receipt upload after PAID must return 409 on portal route (and 409 or 403 on consumed public token)
        r_paid_portal = await client.post(
            f"/api/v1/portal/milestones/{ms_id}/receipt",
            headers={**admin_hdr, "X-Idempotency-Key": f"portal-rcpt-after-{uuid.uuid4().hex}"},
            data={"payment_method": "CASH", "transfer_reference": "LATE"},
            files={"receipt": ("receipt.png", io.BytesIO(_png_bytes()), "image/png")},
        )
        assert r_paid_portal.status_code == 409


@pytest.mark.asyncio
async def test_journal_expense_contract_close_and_client_archive_idempotency():
    slug = f"idem-ops-{uuid.uuid4().hex[:6]}"
    async with AsyncSessionLocal() as db:
        tenant, hall, admin_u, client_u, acc_ids = await _seed_tenant_with_coa(db, slug)
        start = utcnow() - timedelta(days=2)
        ev = Event(
            tenant_id=tenant.id,
            hall_id=hall.id,
            primary_client_id=client_u.id,
            event_code="EVT-IDEM-001",
            title="Idempotency Gala",
            event_type="CONFERENCE",
            start_time=start,
            end_time=start + timedelta(hours=4),
            guest_count=150,
            status=EventStatus.CONFIRMED,
        )
        db.add(ev)
        await db.flush()

        inv = Invoice(
            tenant_id=tenant.id,
            event_id=ev.id,
            invoice_number="INV-IDEM-001",
            subtotal=Decimal("1000.00"),
            discount_percent=Decimal("0.00"),
            discount_amount=Decimal("0.00"),
            tax_amount=Decimal("0.00"),
            security_deposit_amount=Decimal("300.00"),
            deposit_status=DepositStatus.UNPAID,
            total_amount=Decimal("1000.00"),
            status=InvoiceStatus.ISSUED,
        )
        db.add(inv)
        await db.flush()

        ms_dep = PaymentMilestone(
            tenant_id=tenant.id,
            invoice_id=inv.id,
            title="Refundable Security Deposit",
            amount_due=Decimal("300.00"),
            due_date=start,
            is_security_deposit=True,
        )
        db.add(ms_dep)
        await DoubleEntryService.post_invoice_accrual(
            db, tenant.id, admin_u.id, inv, Decimal("1000.00"), Decimal("300.00"), ev.event_code
        )
        await db.commit()

        tenant_id, event_id, ms_dep_id, client_id = tenant.id, ev.id, ms_dep.id, client_u.id

    admin_hdr = {
        "Authorization": f"Bearer {create_access_token(admin_u.id, tenant_id, UserType.INTERNAL_STAFF, StaffRole.ADMIN)}",
        "X-Tenant-Slug": slug,
    }
    client_hdr = {
        "Authorization": f"Bearer {create_access_token(client_id, tenant_id, UserType.CLIENT_PRIMARY)}",
        "X-Tenant-Slug": slug,
    }

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Manual Journal Post & Reverse with X-Idempotency-Key header
        je_key = f"je-{uuid.uuid4().hex}"
        je_body = {
            "reference": "IDEM-JE-01",
            "description": "Idempotent manual journal",
            "lines": [
                {"account_id": str(acc_ids["5100"]), "debit": 50.0, "credit": 0},
                {"account_id": str(acc_ids["1010"]), "debit": 0, "credit": 50.0},
            ],
        }
        r_je1 = await client.post("/api/v1/finance/journal-entries", headers={**admin_hdr, "X-Idempotency-Key": je_key}, json=je_body)
        r_je2 = await client.post("/api/v1/finance/journal-entries", headers={**admin_hdr, "X-Idempotency-Key": je_key}, json=je_body)
        assert r_je1.status_code == 200, r_je1.text
        assert r_je2.status_code == 200, r_je2.text
        assert r_je1.json()["id"] == r_je2.json()["id"]

        rev_key = f"rev-{uuid.uuid4().hex}"
        r_rev1 = await client.post(
            f"/api/v1/finance/journal-entries/{r_je1.json()['id']}/reverse",
            headers={**admin_hdr, "X-Idempotency-Key": rev_key},
            json={"reason": "Duplicate reverse safety"},
        )
        r_rev2 = await client.post(
            f"/api/v1/finance/journal-entries/{r_je1.json()['id']}/reverse",
            headers={**admin_hdr, "X-Idempotency-Key": rev_key},
            json={"reason": "Duplicate reverse safety"},
        )
        assert r_rev1.status_code == 200, r_rev1.text
        assert r_rev2.status_code == 200, r_rev2.text
        assert r_rev1.json() == r_rev2.json()

        # 2. Event Expense Create (same X-Idempotency-Key -> 1 row) & Delete twice cleanly
        exp_key = f"exp-{uuid.uuid4().hex}"
        exp_body = {
            "category": "DECOR",
            "description": "Stage floral arrangement",
            "amount": 120.0,
            "payment_method": "CASH",
        }
        r_ex1 = await client.post(
            f"/api/v1/erp/finance/events/{event_id}/expenses",
            headers={**admin_hdr, "X-Idempotency-Key": exp_key},
            json=exp_body,
        )
        r_ex2 = await client.post(
            f"/api/v1/erp/finance/events/{event_id}/expenses",
            headers={**admin_hdr, "X-Idempotency-Key": exp_key},
            json=exp_body,
        )
        assert r_ex1.status_code == 200, r_ex1.text
        assert r_ex2.status_code == 200, r_ex2.text
        exp_id = r_ex1.json()["id"]
        assert exp_id == r_ex2.json()["id"]

        async with AsyncSessionLocal() as db:
            exp_count = await db.scalar(select(func.count(EventExpense.id)).where(EventExpense.event_id == event_id))
            assert exp_count == 1
            je_count_for_ref = await db.scalar(
                select(func.count(JournalEntry.id)).where(
                    JournalEntry.tenant_id == tenant_id, JournalEntry.reference == "IDEM-JE-01"
                )
            )
            assert je_count_for_ref == 1

        d1 = await client.delete(f"/api/v1/erp/finance/events/{event_id}/expenses/{exp_id}", headers=admin_hdr)
        d2 = await client.delete(f"/api/v1/erp/finance/events/{event_id}/expenses/{exp_id}", headers=admin_hdr)
        assert d1.status_code == 200, d1.text
        assert d2.status_code == 404, d2.text

        # 3. AI Contract Generate + Countersign + Sign idempotency
        ai_key = f"ai-{uuid.uuid4().hex}"
        ai1 = await client.post(
            f"/api/v1/events/{event_id}/contract/generate-ai",
            headers={**admin_hdr, "X-Idempotency-Key": ai_key},
            json={"custom_clauses_notes": "Idempotent contract test."},
        )
        ai2 = await client.post(
            f"/api/v1/events/{event_id}/contract/generate-ai",
            headers={**admin_hdr, "X-Idempotency-Key": ai_key},
            json={"custom_clauses_notes": "Idempotent contract test."},
        )
        assert ai1.status_code == 200, ai1.text
        assert ai2.status_code == 200, ai2.text
        assert ai1.json()["id"] == ai2.json()["id"]

        cs1 = await client.post(f"/api/v1/erp/events/{event_id}/contract/countersign", headers=admin_hdr)
        cs2 = await client.post(f"/api/v1/erp/events/{event_id}/contract/countersign", headers=admin_hdr)
        assert cs1.status_code == 200 and cs2.status_code == 200
        assert cs1.json()["staff_countersigned_at"] == cs2.json()["staff_countersigned_at"]

        sg1 = await client.post(
            f"/api/v1/portal/events/{event_id}/contract/sign",
            headers=client_hdr,
            json={"signature_name": "Idempotency Client"},
        )
        sg2 = await client.post(
            f"/api/v1/portal/events/{event_id}/contract/sign",
            headers=client_hdr,
            json={"signature_name": "Idempotency Client"},
        )
        assert sg1.status_code == 200 and sg2.status_code == 200
        assert sg1.json()["status"] == sg2.json()["status"] == "SIGNED"
        assert sg1.json()["signed_at"] == sg2.json()["signed_at"]
        assert sg2.json().get("idempotent") is True

        # 4. Verify & Refund Security Deposit with X-Idempotency-Key + Close/Reopen + Client Archive/Unarchive
        assert (
            await client.patch(
                f"/api/v1/erp/finance/milestones/{ms_dep_id}/verify",
                headers=admin_hdr,
                json={"payment_method": "KURAIMI_BANK", "is_security_deposit": True, "reference": "DEP-IDEM"},
            )
        ).status_code == 200

        ref_key = f"ref-{uuid.uuid4().hex}"
        rf1 = await client.post(
            f"/api/v1/erp/finance/events/{event_id}/refund-deposit",
            headers={**admin_hdr, "X-Idempotency-Key": ref_key},
            json={"payment_method": "KURAIMI_BANK", "reference": "REFUND-IDEM"},
        )
        rf2 = await client.post(
            f"/api/v1/erp/finance/events/{event_id}/refund-deposit",
            headers={**admin_hdr, "X-Idempotency-Key": ref_key},
            json={"payment_method": "KURAIMI_BANK", "reference": "REFUND-IDEM"},
        )
        assert rf1.status_code == 200 and rf2.status_code == 200
        assert rf1.json()["voucher_number"] == rf2.json()["voucher_number"]

        cl1 = await client.post(
            f"/api/v1/erp/ops/events/{event_id}/close-operation",
            headers=admin_hdr,
            json={"closing_remarks": "Settled cleanly"},
        )
        cl2 = await client.post(
            f"/api/v1/erp/ops/events/{event_id}/close-operation",
            headers=admin_hdr,
            json={"closing_remarks": "Settled cleanly"},
        )
        assert cl1.status_code == 200 and cl2.status_code == 200
        assert cl2.json()["status"] == "CLOSED"

        reopen_key = f"reopen-{uuid.uuid4().hex}"
        ro1 = await client.post(
            f"/api/v1/erp/ops/events/{event_id}/reopen-operation",
            headers={**admin_hdr, "X-Idempotency-Key": reopen_key},
            json={"reason": "Verify idempotent reopen"},
        )
        ro2 = await client.post(
            f"/api/v1/erp/ops/events/{event_id}/reopen-operation",
            headers={**admin_hdr, "X-Idempotency-Key": reopen_key},
            json={"reason": "Verify idempotent reopen"},
        )
        assert ro1.status_code == 200 and ro2.status_code == 200
        assert ro1.json() == ro2.json()

        # Re-close before archiving one-time client
        assert (
            await client.post(
                f"/api/v1/erp/ops/events/{event_id}/close-operation",
                headers=admin_hdr,
                json={"closing_remarks": "Re-closed for archive"},
            )
        ).status_code == 200

        ar1 = await client.post(f"/api/v1/tenant/clients/{client_id}/archive", headers=admin_hdr, json={})
        ar2 = await client.post(f"/api/v1/tenant/clients/{client_id}/archive", headers=admin_hdr, json={})
        assert ar1.status_code == 200 and ar2.status_code == 200
        assert ar1.json()["status"] == ar2.json()["status"] == "ARCHIVED"
        assert ar2.json().get("idempotent") is True

        ua1 = await client.post(f"/api/v1/tenant/clients/{client_id}/unarchive", headers=admin_hdr)
        ua2 = await client.post(f"/api/v1/tenant/clients/{client_id}/unarchive", headers=admin_hdr)
        assert ua1.status_code == 200 and ua2.status_code == 200
        assert ua1.json()["status"] == ua2.json()["status"] == "ACTIVE"
        assert ua2.json().get("idempotent") is True

        async with AsyncSessionLocal() as db:
            # No duplicate audit logs on idempotent countersign / sign / archive / unarchive
            for action_name, expected_max in [
                ("CONTRACT_COUNTERSIGNED_BY_STAFF", 1),
                ("CONTRACT_ESIGNED_BY_CLIENT", 1),
                ("EVENT_OPERATION_REOPENED", 1),
                ("EVENT_OPERATION_CLOSED", 2),
                ("ONE_TIME_CLIENT_ARCHIVED", 1),
                ("CLIENT_UNARCHIVED", 1),
            ]:
                cnt = await db.scalar(
                    select(func.count(AuditLog.id)).where(
                        AuditLog.tenant_id == tenant_id, AuditLog.action == action_name
                    )
                )
                assert cnt == expected_max, f"Expected 1 {action_name} audit row, got {cnt}"

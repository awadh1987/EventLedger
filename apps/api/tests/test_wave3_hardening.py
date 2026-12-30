"""Wave 3 regression tests covering:
- AUD-FE-004: Real ISO/IEC 18004 QR SVG encoder in Python
- AUD-BIZ-005: Delayed hold expiration respects extended hold_expires_at
- AUD-BIZ-006: Deposit flag sync, negative delta/EXPENSE account checks, finalized inspection lock
- AUD-BIZ-007: Offline sync replay idempotency, expired timestamp rejection, HEAD_CHEF 403, batch cap
- AUD-SEC-024..026: upload_tenant_logo_admin audit fix, PBKDF2 600k/120k compat & SHA-256 reject, receipt magic bytes + attachment
- AUD-DB-003: normalize_db_url preserves sslmode while stripping schema
- AUD-OPS-005: purge_expired_backups preserves latest COMPLETED backup per scope
"""

from datetime import datetime, timedelta
from decimal import Decimal
import hashlib
import io
import os
import tempfile
import uuid

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import select

from app.core.database import AsyncSessionLocal, engine, normalize_db_url
from app.models.base import Base
from app.core.qr_svg import encode_qr_matrix, qr_svg_markup
from app.core.security import create_access_token, hash_password, verify_password
from app.main import app
from app.models.accounting import AccountType, AccountingConfig, ChartOfAccount, Invoice, InvoiceStatus, PaymentMilestone
from app.models.backups import BackupRecord
from app.models.events import Event, EventStatus, GatePass
from app.models.events_extensions import DamageInspection, EventContract, InspectionStatus
from app.models.tenant import Tenant
from app.models.users import StaffProfile, StaffRole, User, UserType
from app.models.venue import Hall
from app.services.accounting_service import DoubleEntryService
from app.services.backup_service import BackupService
from app.workers.celery_tasks import _expire_hold_async


@pytest_asyncio.fixture(scope="module", autouse=True)
async def _setup_wave3_db():
    assert "sqlite" in str(engine.url)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    yield


def test_wave3_qr_svg_and_password_hashing_and_db_url():
    # AUD-FE-004: Pure-Python ISO/IEC 18004 QR matrix & SVG
    mat = encode_qr_matrix("EL-2027-AB12CD34")
    assert len(mat) == 25 and len(mat[0]) == 25  # Version 2-M (16 bytes)
    svg = qr_svg_markup("EL-2027-AB12CD34")
    assert svg.startswith("<svg ") and "<rect " in svg

    # AUD-SEC-025: PBKDF2 600k default, 120k backward compat, legacy SHA-256 rejected
    h_new = hash_password("StrongPass1!")
    assert h_new.startswith("pbkdf2_sha256$600000$")
    assert verify_password("StrongPass1!", h_new) is True
    assert verify_password("WrongPass!", h_new) is False

    salt = "abcdef0123456789"
    dk120 = hashlib.pbkdf2_hmac("sha256", b"LegacyOk1!", salt.encode(), 120_000).hex()
    assert verify_password("LegacyOk1!", f"pbkdf2_sha256${salt}${dk120}") is True

    sha_legacy = hashlib.sha256(b"eventledger_salt_v3:WeakPass").hexdigest()
    assert verify_password("WeakPass", sha_legacy) is False

    # AUD-DB-003: normalize_db_url strips only schema, preserves sslmode
    out = normalize_db_url("postgresql://u:p@db.example:5432/app?schema=public&sslmode=require")
    assert out.startswith("postgresql+asyncpg://")
    assert "schema=" not in out
    assert "sslmode=require" in out


@pytest.mark.asyncio
async def test_wave3_biz_005_006_007_sec_024_026_ops_005():
    slug = f"w3-{uuid.uuid4().hex[:6]}"
    now = datetime.utcnow()
    async with AsyncSessionLocal() as db:
        t = Tenant(
            slug=slug,
            name="Wave3 Hall",
            is_active=True,
            subscription_tier="ENTERPRISE",
            settings={"hold_window_hours": 48, "auto_release_enabled": True},
        )
        db.add(t)
        await db.flush()
        owner = User(tenant_id=t.id, full_name="Owner", email=f"owner-{slug}@test.local", phone=f"+96777{uuid.uuid4().int % 10000000:07d}", password_hash=hash_password("Pw123456!"), user_type=UserType.INTERNAL_STAFF)
        chef = User(tenant_id=t.id, full_name="Chef", email=f"chef-{slug}@test.local", phone=f"+96777{uuid.uuid4().int % 10000000:07d}", password_hash=hash_password("Pw123456!"), user_type=UserType.INTERNAL_STAFF)
        sec = User(tenant_id=t.id, full_name="Sec", email=f"sec-{slug}@test.local", phone=f"+96777{uuid.uuid4().int % 10000000:07d}", password_hash=hash_password("Pw123456!"), user_type=UserType.INTERNAL_STAFF)
        super_admin = User(tenant_id=None, full_name="SA", email=f"sa-{slug}@test.local", phone=f"+96777{uuid.uuid4().int % 10000000:07d}", password_hash=hash_password("Pw123456!"), user_type=UserType.SUPER_ADMIN)
        db.add_all([owner, chef, sec, super_admin])
        await db.flush()
        db.add_all([
            StaffProfile(user_id=owner.id, role=StaffRole.OWNER, department="MANAGEMENT"),
            StaffProfile(user_id=chef.id, role=StaffRole.HEAD_CHEF, department="CATERING"),
            StaffProfile(user_id=sec.id, role=StaffRole.SECURITY, department="SECURITY"),
        ])
        hall = Hall(tenant_id=t.id, name="Main Hall", name_ar="القاعة الكبرى", capacity_banquet=300, capacity_theater=400, base_price=Decimal("1000.00"))
        cash = ChartOfAccount(tenant_id=t.id, code="1000", name_en="Cash", name_ar="نقد", account_type=AccountType.ASSET, normal_balance="DEBIT")
        bank = ChartOfAccount(tenant_id=t.id, code="1010", name_en="Bank", name_ar="بنك", account_type=AccountType.ASSET, normal_balance="DEBIT")
        ar = ChartOfAccount(tenant_id=t.id, code="1200", name_en="AR", name_ar="ذمم", account_type=AccountType.ASSET, normal_balance="DEBIT")
        rev = ChartOfAccount(tenant_id=t.id, code="4000", name_en="Rev", name_ar="إيراد", account_type=AccountType.REVENUE, normal_balance="CREDIT")
        dep_liab = ChartOfAccount(tenant_id=t.id, code="2100", name_en="Deposit", name_ar="تأمين", account_type=AccountType.LIABILITY, normal_balance="CREDIT")
        exp = ChartOfAccount(tenant_id=t.id, code="5000", name_en="Expense", name_ar="مصروف", account_type=AccountType.EXPENSE, normal_balance="DEBIT")
        db.add_all([hall, cash, bank, ar, rev, dep_liab, exp])
        await db.flush()
        db.add(AccountingConfig(
            tenant_id=t.id,
            cash_account_id=cash.id,
            bank_account_id=bank.id,
            accounts_receivable_id=ar.id,
            hall_revenue_account_id=rev.id,
            security_deposit_liab_id=dep_liab.id,
            general_expense_account_id=exp.id,
        ))
        # AUD-BIZ-005: Extended hold must NOT be expired by delayed task
        ev_hold = Event(
            tenant_id=t.id, hall_id=hall.id, primary_client_id=owner.id,
            event_code=f"W3H-{slug[:4]}", title="Extended Hold", event_type="WEDDING",
            start_time=now + timedelta(days=20), end_time=now + timedelta(days=20, hours=4),
            status=EventStatus.HOLD_48H, guest_count=120,
            hold_expires_at=now + timedelta(hours=12),
        )
        ev_conf = Event(
            tenant_id=t.id, hall_id=hall.id, primary_client_id=owner.id,
            event_code=f"W3C-{slug[:4]}", title="Confirmed Event", event_type="WEDDING",
            start_time=now + timedelta(days=2), end_time=now + timedelta(days=2, hours=4),
            status=EventStatus.CONFIRMED, guest_count=120,
        )
        db.add_all([ev_hold, ev_conf])
        await db.flush()
        inv = Invoice(
            tenant_id=t.id, event_id=ev_conf.id, invoice_number=f"INV-{slug}",
            subtotal=Decimal("1000.00"), discount_percent=Decimal("0.00"), discount_amount=Decimal("0.00"),
            tax_amount=Decimal("0.00"), total_amount=Decimal("1000.00"), security_deposit_amount=Decimal("200.00"),
            status=InvoiceStatus.ISSUED,
        )
        ctr = EventContract(
            tenant_id=t.id, event_id=ev_conf.id, contract_number=f"CTR-{slug}",
            terms_ar="شروط", terms_en="Terms", status="SIGNED",
            client_signed_at=now, client_signature_name="Owner",
        )
        insp = DamageInspection(
            tenant_id=t.id, event_id=ev_conf.id, inspected_by_id=owner.id,
            status=InspectionStatus.PASSED, approval_status="FINALIZED", deduction_amount=Decimal("0.00"),
        )
        gp_ok = GatePass(
            tenant_id=t.id, event_id=ev_conf.id, holder_name="Guest OK", pass_type="VIP",
            qr_token=f"QROK-{slug}", clearance_status="APPROVED",
            valid_from=now - timedelta(hours=2), valid_until=now + timedelta(hours=2),
        )
        gp_exp = GatePass(
            tenant_id=t.id, event_id=ev_conf.id, holder_name="Guest EXP", pass_type="GUEST",
            qr_token=f"QREX-{slug}", clearance_status="APPROVED",
            valid_from=now - timedelta(days=3), valid_until=now - timedelta(days=2),
        )
        db.add_all([inv, ctr, insp, gp_ok, gp_exp])
        await db.flush()
        ms = PaymentMilestone(
            tenant_id=t.id, invoice_id=inv.id, title="Deposit Check",
            amount_due=Decimal("200.00"), due_date=now + timedelta(days=1),
            is_security_deposit=False, status="PENDING",
        )
        ms_rcpt = PaymentMilestone(
            tenant_id=t.id, invoice_id=inv.id, title="Receipt Magic Check",
            amount_due=Decimal("100.00"), due_date=now + timedelta(days=3),
            is_security_deposit=False, status="PENDING",
        )
        # AUD-OPS-005: Expired COMPLETED backup that is the only snapshot for its scope must be kept
        b_rec = BackupRecord(
            tenant_id=t.id, scope="TENANT", trigger_type="MANUAL", status="COMPLETED",
            file_path=os.path.join(tempfile.gettempdir(), f"w3_nonexistent_{slug}.json.gz"),
            file_size_bytes=123, sha256_checksum="0" * 64,
            expires_at=now - timedelta(days=2),
        )
        db.add_all([ms, ms_rcpt, b_rec])
        await db.commit()
        tid, ev_hold_id, ev_conf_id, ms_id, ms_rcpt_id, rev_id, b_id = t.id, ev_hold.id, ev_conf.id, ms.id, ms_rcpt.id, rev.id, b_rec.id

    # AUD-BIZ-005: Extended hold returns NOT_EXPIRED
    assert await _expire_hold_async(str(ev_hold_id)) == "NOT_EXPIRED"

    # AUD-BIZ-006: verify_milestone_payment syncs is_security_deposit=True
    async with AsyncSessionLocal() as db:
        await DoubleEntryService.verify_milestone_payment(
            db=db, tenant_id=tid, user_id=owner.id, milestone_id=ms_id,
            payment_method="CASH", is_security_deposit=True, reference="DEP-SYNC-TEST",
        )
        ms_ref = (await db.execute(select(PaymentMilestone).where(PaymentMilestone.id == ms_id))).scalar_one()
        assert ms_ref.is_security_deposit is True

    # AUD-OPS-005: purge keeps last COMPLETED backup per scope
    async with AsyncSessionLocal() as db:
        res = await BackupService.purge_expired_backups(db, sweep_orphans=False)
        assert res["purged_records"] == 0
        kept = (await db.execute(select(BackupRecord).where(BackupRecord.id == b_id))).scalar_one_or_none()
        assert kept is not None

    hdr_owner = {"Authorization": f"Bearer {create_access_token(owner.id, tid, UserType.INTERNAL_STAFF, StaffRole.OWNER)}", "X-Tenant-Slug": slug}
    hdr_chef = {"Authorization": f"Bearer {create_access_token(chef.id, tid, UserType.INTERNAL_STAFF, StaffRole.HEAD_CHEF)}", "X-Tenant-Slug": slug}
    hdr_sec = {"Authorization": f"Bearer {create_access_token(sec.id, tid, UserType.INTERNAL_STAFF, StaffRole.SECURITY)}", "X-Tenant-Slug": slug}
    hdr_sa = {"Authorization": f"Bearer {create_access_token(super_admin.id, None, UserType.SUPER_ADMIN)}"}

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
        # AUD-BIZ-006: Expense rejects non-EXPENSE account_id (REVENUE)
        r_exp = await client.post(
            f"/api/v1/erp/finance/events/{ev_conf_id}/expenses",
            headers=hdr_owner,
            json={"category": "OTHER", "description": "Bad acc", "amount": 50, "payment_method": "CASH", "account_id": str(rev_id)},
        )
        assert r_exp.status_code == 400

        # AUD-BIZ-006: Finalized damage inspection cannot be modified
        r_insp = await client.post(
            f"/api/v1/erp/ops/events/{ev_conf_id}/inspection",
            headers=hdr_owner,
            json={"status": "DAMAGE_CLAIMED", "deduction_amount": 50, "workflow_action": "FINALIZE"},
        )
        assert r_insp.status_code == 409

        # AUD-BIZ-008: Signed GET contract returns full contract text
        r_ctr = await client.get(f"/api/v1/portal/events/{ev_conf_id}/contract", headers=hdr_owner)
        assert r_ctr.status_code == 200
        assert r_ctr.json()["status"] == "SIGNED"
        assert r_ctr.json()["terms_en"] == "Terms"

        # AUD-BIZ-007: HEAD_CHEF blocked from offline manifest; oversized batch returns 422
        assert (await client.get("/api/v1/sync/manifest", headers=hdr_chef)).status_code == 403
        big_batch = {
            "device_id": "dev-1",
            "mutations": [
                {"mutation_id": f"m{i}", "action_type": "GATE_QR_CHECKIN", "payload": {}, "recorded_at": now.isoformat()}
                for i in range(201)
            ],
        }
        assert (await client.post("/api/v1/sync/batch", headers=hdr_sec, json=big_batch)).status_code == 422

        # AUD-BIZ-007: Valid check-in admitted once, replay returns DUPLICATE_IGNORED, expired timestamp rejected
        b1 = await client.post("/api/v1/sync/batch", headers=hdr_sec, json={
            "device_id": "dev-1",
            "mutations": [
                {"mutation_id": f"mid-ok-{slug}", "action_type": "GATE_QR_CHECKIN", "payload": {"qr_token": f"QROK-{slug}"}, "recorded_at": now.isoformat()},
                {"mutation_id": f"mid-ex-{slug}", "action_type": "GATE_QR_CHECKIN", "payload": {"qr_token": f"QREX-{slug}"}, "recorded_at": now.isoformat()},
            ],
        })
        assert b1.status_code == 200, b1.text
        res_map = {r["mutation_id"]: r["result"] for r in b1.json()["results"]}
        assert res_map[f"mid-ok-{slug}"] == "ADMITTED"
        assert res_map[f"mid-ex-{slug}"] == "EXPIRED"

        b2 = await client.post("/api/v1/sync/batch", headers=hdr_sec, json={
            "device_id": "dev-1",
            "mutations": [
                {"mutation_id": f"mid-ok-{slug}", "action_type": "GATE_QR_CHECKIN", "payload": {"qr_token": f"QROK-{slug}"}, "recorded_at": now.isoformat()},
            ],
        })
        assert b2.status_code == 200
        assert b2.json()["results"][0]["result"] == "DUPLICATE_IGNORED"

        # AUD-SEC-026: Receipt upload rejects spoofed HTML disguised as .jpg
        r_bad_rcpt = await client.post(
            f"/api/v1/portal/milestones/{ms_rcpt_id}/receipt",
            headers=hdr_owner,
            files={"file": ("fake.jpg", io.BytesIO(b"<html><script>alert(1)</script></html>"), "image/jpeg")},
        )
        assert r_bad_rcpt.status_code == 400, r_bad_rcpt.text

        # AUD-SEC-024: Super admin logo upload logs audit cleanly (no 500 TypeError)
        png_1x1 = (
            b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
            b"\x08\x06\x00\x00\x00\x1f\x15c4\x00\x00\x00\rIDATx\x9cc\xf8\x0f\x00"
            b"\x01\x01\x01\x00\x18\xdd\x8d\xb0\x00\x00\x00\x00IEND\xaeB`\x82"
        )
        r_logo = await client.post(
            f"/api/v1/admin/tenants/{tid}/logo",
            headers=hdr_sa,
            files={"file": ("logo.png", io.BytesIO(png_1x1), "image/png")},
        )
        assert r_logo.status_code == 200, r_logo.text

import os
import tempfile
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from unittest.mock import patch

_TEST_DB = os.path.join(tempfile.gettempdir(), "eventledger_wave2_test.db")
if not os.environ.get("DATABASE_URL") or "eventledger_prod" in os.environ.get("DATABASE_URL", ""):
    os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{_TEST_DB}"
os.environ["APP_ENV"] = "test"
os.environ["DEBUG"] = "false"

import pytest
from cryptography.fernet import Fernet
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from starlette.requests import Request

from app.core.config import Settings, settings
from app.core.database import AsyncSessionLocal, engine
from app.core.security import (
    create_access_token,
    extract_client_ip,
    hash_password,
    issue_otp_code,
    revoke_user_tokens_async,
    verify_otp_code,
)
from app.core.validators import validate_outbound_http_url, validate_smtp_target
from app.main import app
from app.models.accounting import AccountType, AccountingConfig, ChartOfAccount, Invoice, InvoiceStatus, PaymentMilestone
from app.models.base import Base
from app.models.events import AuditLog, Event, EventStatus
from app.models.events_extensions import EventContract
from app.models.invitations import InvitationGuestbookEntry
from app.models.tenant import SubscriptionStatus, Tenant
from app.models.users import StaffProfile, StaffRole, User, UserType
from app.models.venue import Hall
from app.services.accounting_service import DoubleEntryService
from app.services.backup_service import _read_json_gz_sync, _write_json_gz_sync
from app.services.import_export_service import ImportExportService


async def _reset_db() -> None:
    assert "sqlite" in str(engine.url)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)


def test_wave2_sec_009_012_ssrf_validators():
    for bad in [
        "http://127.0.0.1:6379",
        "https://127.0.0.1/hook",
        "https://169.254.169.254/latest/meta-data/",
        "https://10.0.0.5/api",
        "https://100.64.0.1/cgnat",
        "https://[::1]/hook",
        "https://[::ffff:127.0.0.1]/hook",
        "https://localhost/hook",
        "https://user:pass@example.com/hook",
        "file:///etc/passwd",
        "https://nonexistent.invalid.localtest/",
    ]:
        with pytest.raises(ValueError):
            validate_outbound_http_url(bad, require_https=True, allow_empty=False)

    for bad_host, bad_port in [("127.0.0.1", 587), ("169.254.169.254", 25), ("smtp.example.com", 6379)]:
        with pytest.raises(ValueError):
            validate_smtp_target(bad_host, bad_port)


def test_wave2_sec_013_otp_lockout_and_trusted_proxy_ip():
    code, _ = issue_otp_code("locktest@example.com", tenant_scope="t1")
    for _ in range(5):
        assert verify_otp_code("locktest@example.com", "000000", tenant_scope="t1") is False
    # 6th attempt even with real code must fail (challenge invalidated)
    assert verify_otp_code("locktest@example.com", code, tenant_scope="t1") is False

    def _mk_req(client_host: str, x_real_ip: str) -> Request:
        scope = {
            "type": "http",
            "method": "GET",
            "path": "/health",
            "headers": [(b"x-real-ip", x_real_ip.encode())],
            "client": (client_host, 12345),
        }
        return Request(scope)

    # Untrusted peer cannot spoof X-Real-IP
    assert extract_client_ip(_mk_req("203.0.113.5", "198.51.100.9")) == "203.0.113.5"
    # Loopback proxy X-Real-IP is honored
    assert extract_client_ip(_mk_req("127.0.0.1", "198.51.100.9")) == "198.51.100.9"


def test_wave2_sec_017_jwt_ttl_and_prod_secret_guard():
    s = Settings(_env_file=None, JWT_EXPIRES_IN="2h")
    assert s.JWT_EXPIRE_MINUTES == 120

    with pytest.raises(ValueError):
        Settings(_env_file=None, APP_ENV="production", JWT_SECRET="short")
    with pytest.raises(ValueError):
        Settings(_env_file=None, APP_ENV="production", JWT_SECRET="change-this-to-a-64-char-random-secret-key-for-eventledger")


def test_wave2_api_001_csv_and_weasyprint_guard(tmp_path):
    csv_bytes = ImportExportService.encode_csv_utf8_bom([{"a": "=CMD('calc')", "b": "normal"}], ["a", "b"])
    csv_text = csv_bytes.decode("utf-8-sig")
    assert "'=CMD('calc')" in csv_text

    with pytest.raises(ValueError):
        ImportExportService._safe_weasyprint_url_fetcher("file:///etc/passwd")
    with pytest.raises(ValueError):
        ImportExportService._safe_weasyprint_url_fetcher("http://169.254.169.254/latest/meta-data/")
    with pytest.raises(ValueError):
        ImportExportService._safe_weasyprint_url_fetcher("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")

    # AUD-OPS-002: Fernet backup encryption/decryption roundtrip
    key = Fernet.generate_key().decode("ascii")
    out_file = tmp_path / "tenant.json.gz"
    with patch.object(settings, "BACKUP_ENCRYPTION_KEY", key):
        _write_json_gz_sync({"hello": "eventledger"}, out_file)
        assert out_file.read_bytes().startswith(b"ELENC1:")
        assert _read_json_gz_sync(out_file) == {"hello": "eventledger"}


@pytest.mark.asyncio
async def test_wave2_sec_015_016_017_022_023_biz_002_004():
    await _reset_db()
    async with AsyncSessionLocal() as db:
        t = Tenant(name="Wave2 Hall", slug="wave2-hall", currency="YER", tax_rate=Decimal("5.00"), subscription_status=SubscriptionStatus.ACTIVE)
        db.add(t)
        await db.flush()
        owner = User(tenant_id=t.id, user_type=UserType.INTERNAL_STAFF, full_name="Owner", phone="+967773000001", email="o@w2.local", password_hash=hash_password("Pass!12345"))
        chef = User(tenant_id=t.id, user_type=UserType.INTERNAL_STAFF, full_name="Chef", phone="+967773000002", email="c@w2.local", password_hash=hash_password("Pass!12345"))
        db.add_all([owner, chef])
        await db.flush()
        db.add_all([
            StaffProfile(user_id=owner.id, role=StaffRole.OWNER, department="MANAGEMENT"),
            StaffProfile(user_id=chef.id, role=StaffRole.HEAD_CHEF, department="KITCHEN"),
        ])
        hall = Hall(tenant_id=t.id, name="Main", name_ar="الرئيسية", capacity_banquet=200, capacity_theater=300, base_price=Decimal("1000.00"))
        db.add(hall)
        await db.flush()
        ev = Event(
            tenant_id=t.id, hall_id=hall.id, primary_client_id=owner.id,
            event_code="W2-EVT-1", title="Test Event", event_type="WEDDING",
            start_time=datetime.utcnow() + timedelta(days=10),
            end_time=datetime.utcnow() + timedelta(days=10, hours=4),
            status=EventStatus.CONFIRMED, guest_count=100,
        )
        db.add(ev)
        await db.flush()
        gb = InvitationGuestbookEntry(tenant_id=t.id, event_id=ev.id, entry_key="gb-w2-1", name="Guest", message="Congrats!", seal="olive", created_date="2026-12-30")
        ctr = EventContract(
            tenant_id=t.id, event_id=ev.id, contract_number="CTR-W2-1",
            terms_ar="شروط", terms_en="Terms", status="SIGNED",
            client_signed_at=datetime.utcnow(),
        )
        inv = Invoice(
            tenant_id=t.id, event_id=ev.id, invoice_number="INV-W2-1",
            subtotal=Decimal("1000.00"), discount_percent=Decimal("0.00"), discount_amount=Decimal("0.00"),
            tax_amount=Decimal("50.00"), total_amount=Decimal("1050.00"), status=InvoiceStatus.ISSUED,
        )
        db.add_all([gb, ctr, inv])
        await db.flush()
        db.add(PaymentMilestone(tenant_id=t.id, invoice_id=inv.id, title="Deposit", amount_due=Decimal("1050.00"), due_date=datetime.utcnow() + timedelta(days=2), status="PENDING"))
        await db.commit()
        tid, ev_id, inv_id, owner_id = t.id, ev.id, inv.id, owner.id

    tok_owner = create_access_token(owner.id, tid, UserType.INTERNAL_STAFF, StaffRole.OWNER)
    tok_chef = create_access_token(chef.id, tid, UserType.INTERNAL_STAFF, StaffRole.HEAD_CHEF)
    hdr_owner = {"Authorization": f"Bearer {tok_owner}", "X-Tenant-Slug": "wave2-hall"}
    hdr_chef = {"Authorization": f"Bearer {tok_chef}", "X-Tenant-Slug": "wave2-hall"}

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
        # AUD-SEC-015: HEAD_CHEF blocked from invitation roster & guestbook delete; OWNER delete writes AuditLog
        assert (await client.get(f"/api/v1/invitations/rsvp?eventId={ev_id}", headers=hdr_chef)).status_code == 403
        assert (await client.delete("/api/v1/invitations/guestbook/gb-w2-1", headers=hdr_chef)).status_code == 403
        r_del = await client.delete("/api/v1/invitations/guestbook/gb-w2-1", headers=hdr_owner)
        assert r_del.status_code == 200
        async with AsyncSessionLocal() as db:
            aud = (await db.execute(select(AuditLog).where(AuditLog.action == "INVITATION_GUESTBOOK_DELETED"))).scalar_one_or_none()
            assert aud is not None

        # AUD-SEC-016: HEAD_CHEF blocked from finance read endpoints
        assert (await client.get("/api/v1/finance/invoices", headers=hdr_chef)).status_code == 403
        assert (await client.get("/api/v1/finance/invoices", headers=hdr_owner)).status_code == 200

        # AUD-SEC-019: Security headers present on API
        r_h = await client.get("/health")
        assert "max-age=31536000" in (r_h.headers.get("strict-transport-security") or "")
        assert "frame-ancestors 'none'" in (r_h.headers.get("content-security-policy") or "")

        # AUD-SEC-023: profile-media rejects javascript: and .svg
        assert (await client.put("/api/v1/erp/settings/profile-media", headers=hdr_owner, json={"logo_light_url": "javascript:alert(1)"})).status_code == 400
        assert (await client.put("/api/v1/erp/settings/profile-media", headers=hdr_owner, json={"logo_light_url": "/media/wave2-hall/logo.svg"})).status_code == 400

        # AUD-BIZ-002: Discount adjustment preserves net subtotal invariant (no double-counting in P&L)
        r_disc = await client.patch(
            f"/api/v1/erp/finance/invoices/{inv_id}/discount",
            headers=hdr_owner,
            json={"discount_percent": 10, "reason": "Promo"},
        )
        assert r_disc.status_code == 200, r_disc.text
        async with AsyncSessionLocal() as db:
            pnl = await DoubleEntryService.get_event_pnl(db, tid, ev_id)
            assert pnl["gross_revenue"] == 1000.0
            assert pnl["discounts"] == 100.0
            assert pnl["net_revenue"] == 900.0

        # AUD-BIZ-004: HEAD_CHEF gets 403 and OWNER gets 409 editing signed contract
        assert (await client.patch(f"/api/v1/events/{ev_id}/contract", headers=hdr_chef, json={"terms_en": "Hack"})).status_code == 403
        assert (await client.patch(f"/api/v1/events/{ev_id}/contract", headers=hdr_owner, json={"terms_en": "Tamper"})).status_code == 409

        # AUD-SEC-017: Revoke user tokens invalidates pre-revocation JWT
        await revoke_user_tokens_async(owner_id)
        assert (await client.get("/api/v1/finance/invoices", headers=hdr_owner)).status_code == 401

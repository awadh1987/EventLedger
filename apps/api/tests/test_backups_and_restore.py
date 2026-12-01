"""Comprehensive tests for Platform & Tenant Backup/Restore, Isolation, Checksums & 7-Day Purge."""
from datetime import datetime, timedelta
from decimal import Decimal
import gzip
import json
import os
from pathlib import Path
import shutil
import tempfile
import uuid

_RUN_ID = uuid.uuid4().hex[:8]
_TEST_DB = os.path.join(tempfile.gettempdir(), f"eventledger_test_backups_{_RUN_ID}.db")
_TEST_BACKUP_DIR = os.path.join(tempfile.gettempdir(), f"eventledger_backup_dir_{_RUN_ID}")
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{_TEST_DB}"
os.environ["APP_ENV"] = "test"
os.environ["DEBUG"] = "true"
os.environ["BACKUP_DIR"] = _TEST_BACKUP_DIR

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import select

from app.core.config import settings
from app.core.database import AsyncSessionLocal, engine
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.backups import BackupRecord, BackupScope, BackupTriggerType
from app.models.base import Base, utcnow
from app.models.events import AuditLog, Event, EventStatus
from app.models.governance import PlatformAuditLog
from app.models.tenant import (
    SubscriptionStatus,
    SubscriptionTier,
    Tenant,
    TenantCommunicationSettings,
)
from app.models.users import ClientProfile, StaffProfile, StaffRole, User, UserType
from app.models.venue import Hall
from app.routers.public_onboarding import seed_tenant_defaults
from app.services.backup_service import BackupService

settings.DEBUG = True
settings.BACKUP_DIR = _TEST_BACKUP_DIR


@pytest_asyncio.fixture(scope="module", autouse=True)
async def setup_backups_db():
    assert "sqlite" in str(engine.url)
    os.makedirs(_TEST_BACKUP_DIR, exist_ok=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    yield
    await engine.dispose()
    if os.path.exists(_TEST_DB):
        os.remove(_TEST_DB)
    shutil.rmtree(_TEST_BACKUP_DIR, ignore_errors=True)


async def _seed_fixtures():
    async with AsyncSessionLocal() as db:
        super_admin = User(
            tenant_id=None,
            user_type=UserType.SUPER_ADMIN,
            email="platform-backup@eventledger.test",
            phone="+967770000001",
            password_hash=hash_password("SuperPass123!"),
            full_name="Platform Super Admin",
            phone_verified=True,
            is_active=True,
        )
        db.add(super_admin)

        async def _mk_tenant(slug: str, phone_base: str):
            t = Tenant(
                name=f"قاعة {slug} | Hall {slug}",
                slug=slug,
                subscription_tier=SubscriptionTier.PRO,
                subscription_status=SubscriptionStatus.ACTIVE,
                max_halls=5,
                max_staff_users=20,
                max_monthly_bookings=200,
                monthly_whatsapp_quota=2000,
                currency="YER",
                tax_rate=Decimal("5.00"),
                is_active=True,
            )
            db.add(t)
            await db.flush()
            await seed_tenant_defaults(db, t.id)

            seeded_comm = (
                await db.execute(
                    select(TenantCommunicationSettings).where(TenantCommunicationSettings.tenant_id == t.id)
                )
            ).scalar_one()
            seeded_comm.whatsapp_enabled = True
            seeded_comm.whatsapp_access_token = f"super_secret_token_{slug}"
            seeded_comm.smtp_password = f"secret_smtp_{slug}"
            seeded_comm.alert_whatsapp_numbers = [phone_base]

            owner = User(
                tenant_id=t.id,
                user_type=UserType.INTERNAL_STAFF,
                email=f"owner-{slug}@eventledger.test",
                phone=phone_base,
                password_hash=hash_password("OwnerPass123!"),
                full_name=f"Owner {slug}",
                phone_verified=True,
                is_active=True,
            )
            sales = User(
                tenant_id=t.id,
                user_type=UserType.INTERNAL_STAFF,
                email=f"sales-{slug}@eventledger.test",
                phone=phone_base[:-1] + "2",
                password_hash=hash_password("SalesPass123!"),
                full_name=f"Sales {slug}",
                phone_verified=True,
                is_active=True,
            )
            client = User(
                tenant_id=t.id,
                user_type=UserType.CLIENT_PRIMARY,
                email=f"client-{slug}@eventledger.test",
                phone=phone_base[:-1] + "9",
                password_hash=hash_password("ClientSecretPass!"),
                full_name=f"Client {slug}",
                phone_verified=True,
                is_active=True,
            )
            db.add_all([owner, sales, client])
            await db.flush()
            db.add_all(
                [
                    StaffProfile(user_id=owner.id, role=StaffRole.OWNER, department="Management"),
                    StaffProfile(user_id=sales.id, role=StaffRole.SALES_REP, department="Sales"),
                    ClientProfile(user_id=client.id),
                ]
            )
            hall = Hall(
                tenant_id=t.id,
                name=f"Grand Hall {slug}",
                name_ar=f"القاعة الكبرى {slug}",
                capacity_banquet=350,
                capacity_theater=500,
                base_price=Decimal("450000.00"),
            )
            db.add(hall)
            await db.flush()
            ev = Event(
                tenant_id=t.id,
                hall_id=hall.id,
                primary_client_id=client.id,
                assigned_sales_id=owner.id,
                event_code=f"EV-{slug.upper()}-001",
                title=f"Wedding {slug}",
                event_type="WEDDING",
                start_time=utcnow() + timedelta(days=20),
                end_time=utcnow() + timedelta(days=20, hours=5),
                status=EventStatus.CONFIRMED,
                guest_count=200,
            )
            db.add(ev)
            await db.flush()
            return t, owner, sales, client, hall, ev

        ta_tuple = await _mk_tenant("alpha-backup", "+967771110001")
        tb_tuple = await _mk_tenant("beta-backup", "+967772220001")
        await db.commit()
        return super_admin, ta_tuple, tb_tuple


def _headers(user: User, tenant: Tenant | None, realm: str, staff_role: StaffRole | None = None) -> dict[str, str]:
    tok = create_access_token(
        user.id,
        tenant.id if tenant else None,
        user.user_type,
        staff_role=staff_role,
    )
    hdrs = {
        "Authorization": f"Bearer {tok}",
        "X-Portal-Realm": realm,
    }
    if tenant is not None:
        hdrs["X-Tenant-Slug"] = tenant.slug
    return hdrs


@pytest.mark.asyncio
async def test_backup_restore_isolation_checksum_and_7day_purge():
    super_admin, ta_tuple, tb_tuple = await _seed_fixtures()
    tenant_a, owner_a, sales_a, client_a, hall_a, event_a = ta_tuple
    tenant_b, owner_b, _sales_b, _client_b, hall_b, _event_b = tb_tuple

    plat_hdrs = _headers(super_admin, None, "PLATFORM")
    owner_a_hdrs = _headers(owner_a, tenant_a, "STAFF", StaffRole.OWNER)
    sales_a_hdrs = _headers(sales_a, tenant_a, "STAFF", StaffRole.SALES_REP)
    client_a_hdrs = _headers(client_a, tenant_a, "CLIENT")
    owner_b_hdrs = _headers(owner_b, tenant_b, "STAFF", StaffRole.OWNER)

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # 1. Enforce strict RBAC & realm isolation
        assert (await client.get("/api/v1/admin/backups", headers=owner_a_hdrs)).status_code == 403
        assert (await client.get("/api/v1/admin/backups", headers=client_a_hdrs)).status_code == 403
        assert (await client.get("/api/v1/erp/settings/backups", headers=sales_a_hdrs)).status_code == 403
        assert (await client.get("/api/v1/erp/settings/backups", headers=client_a_hdrs)).status_code == 403
        assert (await client.get("/api/v1/erp/settings/backups", headers=plat_hdrs)).status_code == 403

        # 2. Tenant A creates & downloads an isolated tenant backup
        create_ta = await client.post(
            "/api/v1/erp/settings/backups/run",
            json={"notes": "Before summer catalog edit"},
            headers=owner_a_hdrs,
        )
        assert create_ta.status_code == 200, create_ta.text
        ta_backup = create_ta.json()["backup"]
        ta_backup_id = ta_backup["id"]
        assert ta_backup["scope"] == "TENANT_DATA"
        assert ta_backup["is_downloaded"] is False
        assert len(ta_backup["sha256_checksum"]) == 64

        # Verify archive strips password_hash, whatsapp_access_token, smtp_password & contains zero Tenant B data
        async with AsyncSessionLocal() as db:
            ta_rec = (
                await db.execute(select(BackupRecord).where(BackupRecord.id == uuid.UUID(ta_backup_id)))
            ).scalar_one()
            ta_archive_path = Path(ta_rec.file_path)
            assert ta_archive_path.exists()
            with gzip.open(ta_archive_path, "rb") as fh:
                exported = json.loads(fh.read().decode("utf-8"))
        assert exported["tenant_id"] == str(tenant_a.id)
        assert exported["tenant_slug"] == tenant_a.slug
        assert "password_hash" not in exported["clients"][0]
        assert "whatsapp_access_token" not in (exported["communication_settings"] or {})
        assert "smtp_password" not in (exported["communication_settings"] or {})
        raw_dump_str = json.dumps(exported)
        assert str(tenant_b.id) not in raw_dump_str
        assert f"Grand Hall {tenant_b.slug}" not in raw_dump_str

        # Tenant list shows off-site reminder attention needed
        list_ta = await client.get("/api/v1/erp/settings/backups", headers=owner_a_hdrs)
        assert list_ta.status_code == 200
        assert list_ta.json()["offsite_reminder"]["needs_attention"] is True
        assert list_ta.json()["offsite_reminder"]["undownloaded_count"] >= 1

        # Tenant B cannot see, download, or restore Tenant A's backup
        list_tb = await client.get("/api/v1/erp/settings/backups", headers=owner_b_hdrs)
        assert list_tb.status_code == 200
        assert all(it["id"] != ta_backup_id for it in list_tb.json()["items"])
        assert (
            await client.get(f"/api/v1/erp/settings/backups/{ta_backup_id}/download", headers=owner_b_hdrs)
        ).status_code == 404
        assert (
            await client.post(
                f"/api/v1/erp/settings/backups/{ta_backup_id}/restore",
                json={"confirm_slug": tenant_b.slug},
                headers=owner_b_hdrs,
            )
        ).status_code == 404

        # Download updates downloaded_at & clears reminder attention
        dl_ta = await client.get(f"/api/v1/erp/settings/backups/{ta_backup_id}/download", headers=owner_a_hdrs)
        assert dl_ta.status_code == 200
        assert dl_ta.headers.get("X-Backup-SHA256") == ta_backup["sha256_checksum"]
        list_ta_after_dl = await client.get("/api/v1/erp/settings/backups", headers=owner_a_hdrs)
        assert list_ta_after_dl.json()["items"][0]["is_downloaded"] is True
        assert list_ta_after_dl.json()["offsite_reminder"]["needs_attention"] is False

        # Mutate Tenant A operational data after backup, then test wrong slug + safe restore + PRE_RESTORE
        async with AsyncSessionLocal() as db:
            ha = (await db.execute(select(Hall).where(Hall.id == hall_a.id))).scalar_one()
            ha.name = "MUTATED HALL NAME"
            db.add(
                Hall(
                    tenant_id=tenant_a.id,
                    name="Post-Backup Hall Should Disappear",
                    name_ar="قاعة بعد النسخ",
                    capacity_banquet=100,
                    capacity_theater=120,
                    base_price=Decimal("1000.00"),
                )
            )
            await db.commit()

        bad_slug = await client.post(
            f"/api/v1/erp/settings/backups/{ta_backup_id}/restore",
            json={"confirm_slug": "wrong-slug"},
            headers=owner_a_hdrs,
        )
        assert bad_slug.status_code == 400

        ok_restore_ta = await client.post(
            f"/api/v1/erp/settings/backups/{ta_backup_id}/restore",
            json={"confirm_slug": tenant_a.slug},
            headers=owner_a_hdrs,
        )
        assert ok_restore_ta.status_code == 200, ok_restore_ta.text
        ta_pre_restore_id = ok_restore_ta.json()["pre_restore_backup_id"]

        async with AsyncSessionLocal() as db:
            restored_halls = (await db.execute(select(Hall).where(Hall.tenant_id == tenant_a.id))).scalars().all()
            assert len(restored_halls) == 1
            assert restored_halls[0].name == f"Grand Hall {tenant_a.slug}"
            # Live comm secret & client password preserved, and Tenant B untouched
            live_comm_a = (
                await db.execute(select(TenantCommunicationSettings).where(TenantCommunicationSettings.tenant_id == tenant_a.id))
            ).scalar_one()
            assert live_comm_a.whatsapp_access_token == f"super_secret_token_{tenant_a.slug}"
            live_client_a = (await db.execute(select(User).where(User.id == client_a.id))).scalar_one()
            assert live_client_a.password_hash is not None
            tb_hall_check = (await db.execute(select(Hall).where(Hall.id == hall_b.id))).scalar_one()
            assert tb_hall_check.name == f"Grand Hall {tenant_b.slug}"
            pre_row = (
                await db.execute(select(BackupRecord).where(BackupRecord.id == uuid.UUID(ta_pre_restore_id)))
            ).scalar_one()
            assert pre_row.trigger_type == BackupTriggerType.PRE_RESTORE.value
            audit_actions = set(
                (
                    await db.execute(select(AuditLog.action).where(AuditLog.tenant_id == tenant_a.id))
                ).scalars().all()
            )
            assert {"BACKUP_CREATED", "BACKUP_DOWNLOADED", "BACKUP_RESTORED"}.issubset(audit_actions)

        # 3. Platform Super Admin full-DB backup, tamper detection, PRE_RESTORE & restore round-trip
        create_plat = await client.post(
            "/api/v1/admin/backups/run",
            json={"trigger_type": "WEEKLY", "notes": "Weekly sovereign snapshot"},
            headers=plat_hdrs,
        )
        assert create_plat.status_code == 200, create_plat.text
        plat_backup = create_plat.json()["backup"]
        plat_backup_id = plat_backup["id"]
        assert plat_backup["scope"] == "PLATFORM_DB"
        assert plat_backup["trigger_type"] == "WEEKLY"

        # Tenant A cannot access PLATFORM_DB backup
        assert (
            await client.get(f"/api/v1/erp/settings/backups/{plat_backup_id}/download", headers=owner_a_hdrs)
        ).status_code == 404

        dl_plat = await client.get(f"/api/v1/admin/backups/{plat_backup_id}/download", headers=plat_hdrs)
        assert dl_plat.status_code == 200
        assert dl_plat.headers.get("X-Backup-SHA256") == plat_backup["sha256_checksum"]

        # Create a disposable platform backup and tamper with its file to confirm SHA-256 protection
        tamper_res = await client.post("/api/v1/admin/backups/run", json={"trigger_type": "MANUAL"}, headers=plat_hdrs)
        tamper_id = tamper_res.json()["backup"]["id"]
        async with AsyncSessionLocal() as db:
            t_rec = (await db.execute(select(BackupRecord).where(BackupRecord.id == uuid.UUID(tamper_id)))).scalar_one()
            with open(t_rec.file_path, "ab") as fh:
                fh.write(b"TAMPERED")

        bad_tamper_restore = await client.post(
            f"/api/v1/admin/backups/{tamper_id}/restore",
            json={"confirm_phrase": "RESTORE PLATFORM", "reason": "Should fail checksum"},
            headers=plat_hdrs,
        )
        assert bad_tamper_restore.status_code == 400
        assert "checksum" in bad_tamper_restore.text.lower()

        # Insert post-backup tenant to verify full-DB restore rolls back DB while keeping PRE_RESTORE snapshot
        post_tenant_id = uuid.uuid4()
        async with AsyncSessionLocal() as db:
            db.add(
                Tenant(
                    id=post_tenant_id,
                    name="Disposable Tenant",
                    slug="disposable-after-snap",
                    subscription_tier=SubscriptionTier.BASIC,
                    subscription_status=SubscriptionStatus.ACTIVE,
                )
            )
            await db.commit()

        bad_phrase = await client.post(
            f"/api/v1/admin/backups/{plat_backup_id}/restore",
            json={"confirm_phrase": "WRONG"},
            headers=plat_hdrs,
        )
        assert bad_phrase.status_code == 400

        ok_plat_restore = await client.post(
            f"/api/v1/admin/backups/{plat_backup_id}/restore",
            json={"confirm_phrase": "RESTORE PLATFORM", "reason": "Verified DR drill"},
            headers=plat_hdrs,
        )
        assert ok_plat_restore.status_code == 200, ok_plat_restore.text
        plat_pre_id = ok_plat_restore.json()["pre_restore_backup_id"]

        async with AsyncSessionLocal() as db:
            gone_tenant = (await db.execute(select(Tenant).where(Tenant.id == post_tenant_id))).scalar_one_or_none()
            assert gone_tenant is None
            kept_pre = (
                await db.execute(select(BackupRecord).where(BackupRecord.id == uuid.UUID(plat_pre_id)))
            ).scalar_one_or_none()
            assert kept_pre is not None
            assert Path(kept_pre.file_path).exists()
            plat_actions = set((await db.execute(select(PlatformAuditLog.action))).scalars().all())
            assert {"BACKUP_CREATED", "BACKUP_DOWNLOADED", "BACKUP_RESTORED"}.issubset(plat_actions)

        # 4. Scheduled daily/weekly idempotency + 7-day auto-purge cleanup
        sched_res = await BackupService.run_scheduled_backups_and_cleanup(force_trigger="DAILY")
        assert sched_res["platform_created"] is True
        assert sched_res["tenants_backed_up"] >= 2

        expired_file_path = None
        async with AsyncSessionLocal() as db:
            old_rec = (
                await db.execute(select(BackupRecord).where(BackupRecord.id == uuid.UUID(tamper_id)))
            ).scalar_one_or_none()
            if old_rec is None:
                old_rec = (
                    await db.execute(
                        select(BackupRecord).where(BackupRecord.scope == BackupScope.PLATFORM_DB.value).limit(1)
                    )
                ).scalar_one()
            old_rec.expires_at = utcnow() - timedelta(minutes=10)
            expired_id = old_rec.id
            expired_file_path = Path(old_rec.file_path)
            await db.commit()

        cleanup_res = await client.post("/api/v1/admin/backups/cleanup", headers=plat_hdrs)
        assert cleanup_res.status_code == 200, cleanup_res.text
        assert cleanup_res.json()["purged_records"] >= 1
        assert not expired_file_path.exists()

        async with AsyncSessionLocal() as db:
            gone_rec = (await db.execute(select(BackupRecord).where(BackupRecord.id == expired_id))).scalar_one_or_none()
            assert gone_rec is None
            plat_actions_after = set((await db.execute(select(PlatformAuditLog.action))).scalars().all())
            assert "BACKUP_PURGED" in plat_actions_after

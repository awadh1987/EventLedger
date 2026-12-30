"""Automated & manual backup, verification, retention cleanup, and restore engine."""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import enum
import gzip
import hashlib
import hmac
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
from typing import Any, Optional
import uuid

from fastapi import HTTPException
from sqlalchemy import delete, func, select, update
from sqlalchemy.engine.url import make_url
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import database as db_core
from app.core.config import settings
from app.models.accounting import (
    AccountingConfig,
    AccountingPeriod,
    ChartOfAccount,
    EventExpense,
    FiscalYear,
    Invoice,
    JournalEntry,
    JournalLine,
    PaymentMilestone,
    SequenceCounter,
)
from app.models.backups import (
    BackupRecord,
    BackupScope,
    BackupStatus,
    BackupTriggerType,
)
from app.models.base import utcnow
from app.models.events import (
    ApprovalRequest,
    AuditLog,
    Event,
    EventDraft,
    EventMessage,
    GatePass,
)
from app.models.events_extensions import (
    DamageInspection,
    EventContract,
    EventGuest,
    EventSecurityProfile,
    NotificationLog,
)
from app.models.governance import PlatformAuditLog
from app.models.tenant import (
    SystemLookup,
    Tenant,
    TenantBranding,
    TenantCommunicationSettings,
    TenantPaymentMethod,
)
from app.models.users import (
    ClientProfile,
    EventDelegate,
    StaffProfile,
    StaffRole,
    User,
    UserType,
)
from app.models.venue import (
    CateringMenuItem,
    EventInventoryAllocation,
    Hall,
    InventoryItem,
    PricingRule,
)

CLIENT_USER_TYPES = (
    UserType.CLIENT_PRIMARY,
    UserType.CLIENT_DELEGATE,
    UserType.EXTERNAL_VENDOR,
)

_TENANT_COMM_SECRET_FIELDS = (
    "whatsapp_access_token",
    "sms_api_key",
    "smtp_password",
    "email_api_key",
)

_SENSITIVE_DICT_TOKENS = ("token", "secret", "password", "api_key", "apikey", "private_key")


def get_backup_root() -> Path:
    cfg = (getattr(settings, "BACKUP_DIR", None) or "").strip()
    if cfg:
        root = Path(cfg)
    elif Path("/opt/eventledger").exists():
        root = Path("/opt/eventledger/backups")
    else:
        root = Path(__file__).resolve().parents[2] / "backups"
    resolved = root.resolve()
    (resolved / "platform").mkdir(parents=True, exist_ok=True)
    (resolved / "tenants").mkdir(parents=True, exist_ok=True)
    return resolved


def _resolve_contained_path(file_path: str) -> Path:
    root = get_backup_root()
    candidate = Path(file_path).resolve()
    if not candidate.is_relative_to(root):
        raise HTTPException(status_code=400, detail="Backup file path outside managed backup directory")
    return candidate


def _compute_file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def _sanitize_nested_secrets(val: Any) -> Any:
    if isinstance(val, dict):
        cleaned: dict[str, Any] = {}
        for k, v in val.items():
            key_lower = str(k).lower()
            if any(tok in key_lower for tok in _SENSITIVE_DICT_TOKENS):
                continue
            cleaned[k] = _sanitize_nested_secrets(v)
        return cleaned
    if isinstance(val, list):
        return [_sanitize_nested_secrets(item) for item in val]
    return val


def _serialize_value(val: Any) -> Any:
    if val is None:
        return None
    if isinstance(val, enum.Enum):
        return val.value
    if isinstance(val, uuid.UUID):
        return str(val)
    if isinstance(val, datetime):
        return val.isoformat()
    if isinstance(val, Decimal):
        return str(val)
    if isinstance(val, dict):
        return {str(k): _serialize_value(v) for k, v in val.items()}
    if isinstance(val, list):
        return [_serialize_value(item) for item in val]
    return val


def _dump_model_row(obj: Any, *, exclude_cols: set[str] | None = None) -> dict[str, Any]:
    excl = exclude_cols or set()
    data: dict[str, Any] = {}
    for col in obj.__table__.columns:
        if col.name in excl:
            continue
        data[col.name] = _serialize_value(getattr(obj, col.name))
    return data


def _parse_uuid(raw: Any) -> Optional[uuid.UUID]:
    if raw is None or raw == "":
        return None
    if isinstance(raw, uuid.UUID):
        return raw
    return uuid.UUID(str(raw))


def _parse_dt(raw: Any) -> Optional[datetime]:
    if raw is None or raw == "":
        return None
    if isinstance(raw, datetime):
        return raw.replace(tzinfo=None) if raw.tzinfo else raw
    parsed = datetime.fromisoformat(str(raw))
    return parsed.replace(tzinfo=None) if parsed.tzinfo else parsed


def _parse_dec(raw: Any, default: str = "0.00") -> Decimal:
    if raw is None or raw == "":
        return Decimal(default)
    return Decimal(str(raw))


def _retention_days() -> int:
    return max(1, int(getattr(settings, "BACKUP_RETENTION_DAYS", 7) or 7))


def _max_per_scope() -> int:
    return max(3, int(getattr(settings, "BACKUP_MAX_PER_SCOPE", 30) or 30))


def _min_free_bytes() -> int:
    mb = max(0, int(getattr(settings, "BACKUP_MIN_FREE_DISK_MB", 128) or 0))
    return mb * 1024 * 1024


def _active_db_url_str() -> str:
    try:
        if db_core.engine is not None:
            return db_core.engine.url.render_as_string(hide_password=False)
    except Exception:
        pass
    return db_core.normalize_db_url(settings.DATABASE_URL)


def _sqlite_path_from_url(url_str: str) -> Path:
    parsed = make_url(url_str)
    db_name = parsed.database or ""
    if not db_name or db_name == ":memory:":
        raise HTTPException(status_code=400, detail="In-memory SQLite databases cannot be archived to disk")
    return Path(db_name).resolve()


def _sqlite_backup_to_gz_sync(src_db_path: Path, final_gz_path: Path) -> None:
    if not src_db_path.exists():
        raise HTTPException(status_code=500, detail="SQLite database file not found for backup")
    tmp_sqlite = final_gz_path.with_name(f"{final_gz_path.name}.sqlite.tmp")
    tmp_gz = final_gz_path.with_name(f"{final_gz_path.name}.gz.tmp")
    src_conn = sqlite3.connect(str(src_db_path), timeout=30.0)
    dst_conn = sqlite3.connect(str(tmp_sqlite))
    try:
        src_conn.backup(dst_conn)
    finally:
        dst_conn.close()
        src_conn.close()

    try:
        with tmp_sqlite.open("rb") as src_fh, gzip.open(tmp_gz, "wb", compresslevel=6) as gz_fh:
            shutil.copyfileobj(src_fh, gz_fh, length=1024 * 1024)
        tmp_gz.replace(final_gz_path)
    finally:
        tmp_sqlite.unlink(missing_ok=True)
        tmp_gz.unlink(missing_ok=True)


def _sqlite_restore_from_gz_sync(gz_path: Path, dst_db_path: Path) -> None:
    tmp_sqlite = gz_path.with_name(f"{gz_path.name}.restore.tmp")
    try:
        with gzip.open(gz_path, "rb") as gz_fh, tmp_sqlite.open("wb") as out_fh:
            shutil.copyfileobj(gz_fh, out_fh, length=1024 * 1024)

        src_conn = sqlite3.connect(str(tmp_sqlite), timeout=30.0)
        try:
            row = src_conn.execute("PRAGMA integrity_check").fetchone()
            if not row or str(row[0]).lower() != "ok":
                raise HTTPException(status_code=400, detail="SQLite backup integrity check failed")
            dst_conn = sqlite3.connect(str(dst_db_path), timeout=30.0)
            try:
                src_conn.backup(dst_conn)
            finally:
                dst_conn.close()
        finally:
            src_conn.close()
    finally:
        tmp_sqlite.unlink(missing_ok=True)


def _pg_dump_to_file_sync(url_str: str, final_dump_path: Path) -> None:
    pg_dump_bin = shutil.which("pg_dump")
    if not pg_dump_bin:
        raise HTTPException(status_code=500, detail="pg_dump binary is not installed on this host")
    parsed = make_url(url_str)
    tmp_dump = final_dump_path.with_name(f"{final_dump_path.name}.pgdump.tmp")
    cmd = [pg_dump_bin, "-Fc", "-Z", "6", "-f", str(tmp_dump)]
    if parsed.host:
        cmd.extend(["-h", str(parsed.host)])
    if parsed.port:
        cmd.extend(["-p", str(parsed.port)])
    if parsed.username:
        cmd.extend(["-U", str(parsed.username)])
    if parsed.database:
        cmd.extend(["-d", str(parsed.database)])

    env = os.environ.copy()
    if parsed.password:
        env["PGPASSWORD"] = str(parsed.password)
    try:
        res = subprocess.run(cmd, env=env, capture_output=True, text=True, check=False, timeout=600)
        if res.returncode != 0:
            import logging

            logging.getLogger(__name__).error("pg_dump failed (rc=%s): %s", res.returncode, (res.stderr or res.stdout or "").strip()[:400])
            raise HTTPException(status_code=500, detail="PostgreSQL backup failed; check server logs for details")
        tmp_dump.replace(final_dump_path)
    finally:
        tmp_dump.unlink(missing_ok=True)


def _pg_restore_from_file_sync(url_str: str, dump_path: Path) -> None:
    pg_restore_bin = shutil.which("pg_restore")
    if not pg_restore_bin:
        raise HTTPException(status_code=500, detail="pg_restore binary is not installed on this host")
    parsed = make_url(url_str)
    cmd = [
        pg_restore_bin,
        "--clean",
        "--if-exists",
        "--no-owner",
        "--no-privileges",
        "--single-transaction",
        "--exit-on-error",
    ]
    if parsed.host:
        cmd.extend(["-h", str(parsed.host)])
    if parsed.port:
        cmd.extend(["-p", str(parsed.port)])
    if parsed.username:
        cmd.extend(["-U", str(parsed.username)])
    if parsed.database:
        cmd.extend(["-d", str(parsed.database)])
    cmd.append(str(dump_path))

    env = os.environ.copy()
    if parsed.password:
        env["PGPASSWORD"] = str(parsed.password)
    res = subprocess.run(cmd, env=env, capture_output=True, text=True, check=False, timeout=600)
    if res.returncode != 0:
        import logging

        logging.getLogger(__name__).error("pg_restore failed (rc=%s): %s", res.returncode, (res.stderr or res.stdout or "").strip()[:400])
        raise HTTPException(status_code=500, detail="PostgreSQL restore failed; database transaction rolled back")


_BACKUP_ENC_MAGIC = b"ELENC1:"


def _get_backup_fernet():
    key = (getattr(settings, "BACKUP_ENCRYPTION_KEY", "") or "").strip()
    if not key:
        return None
    from cryptography.fernet import Fernet

    return Fernet(key.encode("utf-8"))


def _write_json_gz_sync(payload: dict[str, Any], final_gz_path: Path) -> None:
    tmp_gz = final_gz_path.with_name(f"{final_gz_path.name}.gz.tmp")
    encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    try:
        compressed = gzip.compress(encoded, compresslevel=6)
        fernet = _get_backup_fernet()
        out_bytes = (_BACKUP_ENC_MAGIC + fernet.encrypt(compressed)) if fernet is not None else compressed
        with tmp_gz.open("wb") as fh:
            fh.write(out_bytes)
        tmp_gz.replace(final_gz_path)
    finally:
        tmp_gz.unlink(missing_ok=True)


def _read_json_gz_sync(gz_path: Path) -> dict[str, Any]:
    try:
        raw_file = gz_path.read_bytes()
        if raw_file.startswith(_BACKUP_ENC_MAGIC):
            fernet = _get_backup_fernet()
            if fernet is None:
                raise ValueError("BACKUP_ENCRYPTION_KEY is required to decrypt this archive")
            compressed = fernet.decrypt(raw_file[len(_BACKUP_ENC_MAGIC):])
        else:
            compressed = raw_file
        raw = gzip.decompress(compressed)
        data = json.loads(raw.decode("utf-8"))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Backup archive is unreadable or corrupted: {exc}") from exc
    if not isinstance(data, dict):
        raise HTTPException(status_code=400, detail="Invalid backup archive structure")
    return data


async def _resolve_tenant_audit_actor_id(
    db: AsyncSession,
    tenant_id: uuid.UUID,
    actor: Optional[User] = None,
) -> Optional[uuid.UUID]:
    if actor is not None:
        return actor.id
    owner_row = (
        await db.execute(
            select(User.id)
            .join(StaffProfile, StaffProfile.user_id == User.id)
            .where(
                User.tenant_id == tenant_id,
                User.user_type == UserType.INTERNAL_STAFF,
                StaffProfile.role.in_([StaffRole.OWNER, StaffRole.ADMIN]),
            )
            .order_by(User.created_at.asc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if owner_row:
        return owner_row
    any_user = (
        await db.execute(
            select(User.id).where(User.tenant_id == tenant_id).order_by(User.created_at.asc()).limit(1)
        )
    ).scalar_one_or_none()
    return any_user


def _add_platform_audit(
    db: AsyncSession,
    *,
    action: str,
    reason: str,
    actor: Optional[User] = None,
    target_tenant_id: Optional[uuid.UUID] = None,
    previous_state: Optional[dict] = None,
    new_state: Optional[dict] = None,
    ip_address: Optional[str] = None,
) -> None:
    db.add(
        PlatformAuditLog(
            actor_id=actor.id if actor is not None else None,
            actor_email=(actor.email or actor.phone) if actor is not None else "system@eventledger.local",
            target_tenant_id=target_tenant_id,
            action=action,
            reason=reason,
            previous_state=previous_state,
            new_state=new_state,
            ip_address=ip_address,
        )
    )


async def _add_tenant_audit(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID,
    action: str,
    new_value: Optional[dict] = None,
    old_value: Optional[dict] = None,
    actor: Optional[User] = None,
    ip_address: Optional[str] = None,
) -> None:
    actor_id = await _resolve_tenant_audit_actor_id(db, tenant_id, actor=actor)
    if actor_id is None:
        return
    db.add(
        AuditLog(
            tenant_id=tenant_id,
            event_id=None,
            actor_id=actor_id,
            action=action,
            old_value=old_value,
            new_value=new_value,
            ip_address=ip_address,
        )
    )


class BackupService:
    """Service encapsulating platform full-DB and tenant-isolated backup/restore operations."""

    @staticmethod
    def serialize_record(rec: BackupRecord) -> dict[str, Any]:
        now = utcnow()
        remaining = rec.expires_at - now
        remaining_seconds = max(0, int(remaining.total_seconds()))
        return {
            "id": str(rec.id),
            "scope": rec.scope,
            "tenant_id": str(rec.tenant_id) if rec.tenant_id else None,
            "trigger_type": rec.trigger_type,
            "status": rec.status,
            "filename": Path(rec.file_path).name,
            "file_size_bytes": int(rec.file_size_bytes or 0),
            "sha256_checksum": rec.sha256_checksum,
            "created_by_id": str(rec.created_by_id) if rec.created_by_id else None,
            "created_at": rec.created_at.isoformat(),
            "expires_at": rec.expires_at.isoformat(),
            "downloaded_at": rec.downloaded_at.isoformat() if rec.downloaded_at else None,
            "is_downloaded": rec.downloaded_at is not None,
            "is_expired": rec.expires_at <= now,
            "expires_in_seconds": remaining_seconds,
            "notes": rec.notes,
        }

    @staticmethod
    def get_disk_usage_summary(tenant_id: Optional[uuid.UUID] = None, tenant_slug: Optional[str] = None) -> dict[str, Any]:
        root = get_backup_root()
        usage = shutil.disk_usage(root)
        scope_dir = (root / "tenants" / tenant_slug) if (tenant_id and tenant_slug) else root
        scope_bytes = 0
        scope_files = 0
        if scope_dir.exists():
            for p in scope_dir.rglob("*"):
                if p.is_file() and not p.name.endswith(".tmp"):
                    try:
                        scope_bytes += p.stat().st_size
                        scope_files += 1
                    except OSError:
                        pass
        return {
            "total_bytes": int(usage.total),
            "used_bytes": int(usage.used),
            "free_bytes": int(usage.free),
            "backup_dir_bytes": scope_bytes,
            "archive_files_count": scope_files,
            "retention_days": _retention_days(),
            "max_per_scope": _max_per_scope(),
        }

    @staticmethod
    def build_offsite_reminder(records: list[BackupRecord]) -> dict[str, Any]:
        now = utcnow()
        active = [r for r in records if r.status == BackupStatus.COMPLETED.value and r.expires_at > now]
        undownloaded = [r for r in active if r.downloaded_at is None]
        undownloaded_weekly = [r for r in undownloaded if r.trigger_type == BackupTriggerType.WEEKLY.value]
        downloaded = [r for r in active if r.downloaded_at is not None]
        latest_dl = max((r.downloaded_at for r in downloaded if r.downloaded_at is not None), default=None)
        recommended = (
            undownloaded_weekly[0]
            if undownloaded_weekly
            else (undownloaded[0] if undownloaded else None)
        )
        next_exp = min((r.expires_at for r in active), default=None)
        return {
            "retention_days": _retention_days(),
            "needs_attention": len(undownloaded) > 0,
            "undownloaded_count": len(undownloaded),
            "undownloaded_weekly_count": len(undownloaded_weekly),
            "downloaded_count": len(downloaded),
            "latest_downloaded_at": latest_dl.isoformat() if latest_dl else None,
            "recommended_backup_id": str(recommended.id) if recommended else None,
            "recommended_trigger_type": recommended.trigger_type if recommended else None,
            "next_expiring_at": next_exp.isoformat() if next_exp else None,
        }

    @staticmethod
    def build_schedule_status(records: list[BackupRecord]) -> dict[str, Any]:
        completed = [r for r in records if r.status == BackupStatus.COMPLETED.value]
        latest_daily = next((r for r in completed if r.trigger_type == BackupTriggerType.DAILY.value), None)
        latest_weekly = next((r for r in completed if r.trigger_type == BackupTriggerType.WEEKLY.value), None)
        latest_manual = next((r for r in completed if r.trigger_type == BackupTriggerType.MANUAL.value), None)
        latest_pre_restore = next((r for r in completed if r.trigger_type == BackupTriggerType.PRE_RESTORE.value), None)
        return {
            "daily_enabled": True,
            "weekly_enabled": True,
            "retention_days": _retention_days(),
            "max_per_scope": _max_per_scope(),
            "latest_daily_at": latest_daily.created_at.isoformat() if latest_daily else None,
            "latest_weekly_at": latest_weekly.created_at.isoformat() if latest_weekly else None,
            "latest_manual_at": latest_manual.created_at.isoformat() if latest_manual else None,
            "latest_pre_restore_at": latest_pre_restore.created_at.isoformat() if latest_pre_restore else None,
        }

    @staticmethod
    async def purge_expired_backups(
        db: AsyncSession,
        *,
        actor: Optional[User] = None,
        ip_address: Optional[str] = None,
        sweep_orphans: bool = True,
    ) -> dict[str, int]:
        now = utcnow()
        # AUD-OPS-005: Always keep at least the latest COMPLETED backup per (scope, tenant_id).
        all_completed = (
            await db.execute(
                select(BackupRecord)
                .where(BackupRecord.status == "COMPLETED")
                .order_by(BackupRecord.created_at.desc())
            )
        ).scalars().all()
        protected_latest_ids: set[uuid.UUID] = set()
        seen_scopes: set[tuple[str, Optional[uuid.UUID]]] = set()
        for c_rec in all_completed:
            key = (str(c_rec.scope), c_rec.tenant_id)
            if key not in seen_scopes:
                seen_scopes.add(key)
                protected_latest_ids.add(c_rec.id)

        expired_rows = (
            await db.execute(select(BackupRecord).where(BackupRecord.expires_at <= now))
        ).scalars().all()

        purged_records = 0
        freed_bytes = 0
        for rec in expired_rows:
            if rec.id in protected_latest_ids:
                continue
            file_bytes = int(rec.file_size_bytes or 0)
            try:
                path = _resolve_contained_path(rec.file_path)
                if path.exists():
                    file_bytes = max(file_bytes, path.stat().st_size)
                    path.unlink(missing_ok=True)
            except HTTPException:
                pass
            except OSError:
                pass

            freed_bytes += file_bytes
            purged_records += 1
            rec_info = {
                "backup_id": str(rec.id),
                "scope": rec.scope,
                "trigger_type": rec.trigger_type,
                "file_path": Path(rec.file_path).name,
                "expired_at": rec.expires_at.isoformat(),
                "downloaded": rec.downloaded_at is not None,
            }
            _add_platform_audit(
                db,
                action="BACKUP_PURGED",
                reason=f"7-day retention purge for {rec.scope} ({rec.trigger_type})",
                actor=actor,
                target_tenant_id=rec.tenant_id,
                previous_state=rec_info,
                ip_address=ip_address,
            )
            if rec.tenant_id is not None:
                await _add_tenant_audit(
                    db,
                    tenant_id=rec.tenant_id,
                    action="BACKUP_PURGED",
                    old_value=rec_info,
                    actor=actor,
                    ip_address=ip_address,
                )
            await db.delete(rec)

        orphan_files_removed = 0
        if sweep_orphans:
            root = get_backup_root()
            known_paths = {
                str(Path(p).resolve())
                for p in (await db.execute(select(BackupRecord.file_path))).scalars().all()
            }
            cutoff_ts = (now - timedelta(days=_retention_days())).timestamp()
            tmp_cutoff_ts = (now - timedelta(hours=1)).timestamp()
            for p in root.rglob("*"):
                if not p.is_file():
                    continue
                try:
                    st = p.stat()
                except OSError:
                    continue
                if p.name.endswith(".tmp"):
                    if st.st_mtime < tmp_cutoff_ts:
                        p.unlink(missing_ok=True)
                        orphan_files_removed += 1
                    continue
                if str(p.resolve()) not in known_paths and st.st_mtime < cutoff_ts:
                    freed_bytes += st.st_size
                    p.unlink(missing_ok=True)
                    orphan_files_removed += 1

        if purged_records > 0:
            await db.flush()
        return {
            "purged_records": purged_records,
            "freed_bytes": freed_bytes,
            "orphan_files_removed": orphan_files_removed,
        }

    @staticmethod
    async def _enforce_scope_cap(
        db: AsyncSession,
        *,
        scope: str,
        tenant_id: Optional[uuid.UUID],
        actor: Optional[User] = None,
    ) -> int:
        cap = _max_per_scope()
        stmt = select(BackupRecord).where(BackupRecord.scope == scope)
        if tenant_id is None:
            stmt = stmt.where(BackupRecord.tenant_id.is_(None))
        else:
            stmt = stmt.where(BackupRecord.tenant_id == tenant_id)
        rows = (await db.execute(stmt.order_by(BackupRecord.created_at.desc()))).scalars().all()
        if len(rows) <= cap:
            return 0

        # Protect the newest weekly backup when pruning old excess snapshots
        latest_weekly_id = next(
            (r.id for r in rows if r.trigger_type == BackupTriggerType.WEEKLY.value),
            None,
        )
        candidates = [r for r in rows[cap:] if r.id != latest_weekly_id]
        pruned = 0
        for rec in candidates:
            try:
                p = _resolve_contained_path(rec.file_path)
                p.unlink(missing_ok=True)
            except Exception:
                pass
            _add_platform_audit(
                db,
                action="BACKUP_PURGED",
                reason=f"Per-scope retention cap ({cap}) pruning for {scope}",
                actor=actor,
                target_tenant_id=tenant_id,
                previous_state={"backup_id": str(rec.id), "trigger_type": rec.trigger_type},
            )
            if tenant_id is not None:
                await _add_tenant_audit(
                    db,
                    tenant_id=tenant_id,
                    action="BACKUP_PURGED",
                    old_value={"backup_id": str(rec.id), "reason": "per_scope_cap"},
                    actor=actor,
                )
            await db.delete(rec)
            pruned += 1
        return pruned

    @staticmethod
    async def _ensure_disk_space(db: AsyncSession, actor: Optional[User] = None) -> None:
        root = get_backup_root()
        min_free = _min_free_bytes()
        if min_free <= 0:
            return
        usage = shutil.disk_usage(root)
        if usage.free < min_free:
            await BackupService.purge_expired_backups(db, actor=actor)
            usage = shutil.disk_usage(root)
            if usage.free < min_free:
                raise HTTPException(
                    status_code=507,
                    detail="Insufficient free server disk space to write backup archive",
                )

    @staticmethod
    async def create_platform_backup(
        db: AsyncSession,
        *,
        trigger_type: str = BackupTriggerType.MANUAL.value,
        actor: Optional[User] = None,
        notes: Optional[str] = None,
        ip_address: Optional[str] = None,
    ) -> BackupRecord:
        await BackupService._ensure_disk_space(db, actor=actor)
        now = utcnow()
        expires_at = now + timedelta(days=_retention_days())
        url_str = _active_db_url_str()
        backend = make_url(url_str).get_backend_name()
        ext = ".sqlite3.gz" if backend == "sqlite" else ".pgdump"
        stamp = now.strftime("%Y%m%dT%H%M%SZ")
        trig = str(trigger_type).upper()
        filename = f"eventledger_platform_{trig.lower()}_{stamp}_{uuid.uuid4().hex[:8]}{ext}"
        dest_path = (get_backup_root() / "platform" / filename).resolve()

        if backend == "sqlite":
            src_db = _sqlite_path_from_url(url_str)
            await asyncio.to_thread(_sqlite_backup_to_gz_sync, src_db, dest_path)
        elif backend == "postgresql":
            await asyncio.to_thread(_pg_dump_to_file_sync, url_str, dest_path)
        else:
            raise HTTPException(status_code=500, detail=f"Unsupported database backend for backup: {backend}")

        size_bytes = dest_path.stat().st_size
        checksum = _compute_file_sha256(dest_path)

        rec = BackupRecord(
            scope=BackupScope.PLATFORM_DB.value,
            tenant_id=None,
            trigger_type=trig,
            status=BackupStatus.COMPLETED.value,
            file_path=str(dest_path),
            file_size_bytes=size_bytes,
            sha256_checksum=checksum,
            created_by_id=actor.id if actor is not None else None,
            created_at=now,
            expires_at=expires_at,
            downloaded_at=None,
            notes=(notes or "").strip()[:500] or None,
        )
        db.add(rec)
        await db.flush()
        _add_platform_audit(
            db,
            action="BACKUP_CREATED",
            reason=f"Created {trig} platform database backup ({filename})",
            actor=actor,
            target_tenant_id=None,
            new_state={
                "backup_id": str(rec.id),
                "trigger_type": trig,
                "file_size_bytes": size_bytes,
                "sha256_checksum": checksum,
                "expires_at": expires_at.isoformat(),
            },
            ip_address=ip_address,
        )
        await BackupService._enforce_scope_cap(db, scope=BackupScope.PLATFORM_DB.value, tenant_id=None, actor=actor)
        await db.commit()
        await db.refresh(rec)
        return rec

    @staticmethod
    async def restore_platform_backup(
        db: AsyncSession,
        *,
        backup_id: uuid.UUID,
        actor: User,
        confirm_phrase: str,
        reason: Optional[str] = None,
        ip_address: Optional[str] = None,
    ) -> dict[str, Any]:
        if (confirm_phrase or "").strip() != "RESTORE PLATFORM":
            raise HTTPException(
                status_code=400,
                detail="Confirmation phrase must match 'RESTORE PLATFORM' exactly",
            )

        rec = (
            await db.execute(
                select(BackupRecord).where(
                    BackupRecord.id == backup_id,
                    BackupRecord.scope == BackupScope.PLATFORM_DB.value,
                )
            )
        ).scalar_one_or_none()
        if not rec or rec.status != BackupStatus.COMPLETED.value:
            raise HTTPException(status_code=404, detail="Completed platform backup not found")

        archive_path = _resolve_contained_path(rec.file_path)
        if not archive_path.exists():
            raise HTTPException(status_code=404, detail="Backup archive file is missing on disk")
        actual_sha = _compute_file_sha256(archive_path)
        if not hmac.compare_digest(actual_sha.lower(), (rec.sha256_checksum or "").lower()):
            raise HTTPException(status_code=400, detail="Backup SHA-256 checksum mismatch; restore aborted")

        pre_rec = await BackupService.create_platform_backup(
            db,
            trigger_type=BackupTriggerType.PRE_RESTORE.value,
            actor=actor,
            notes=f"Auto safety snapshot before restoring {Path(rec.file_path).name}",
            ip_address=ip_address,
        )

        # Preserve backup catalog rows created after the target snapshot so newer files stay tracked
        post_snapshot_rows = (
            await db.execute(
                select(BackupRecord).where(BackupRecord.created_at > rec.created_at)
            )
        ).scalars().all()
        preserved_records = [
            {
                "id": r.id,
                "scope": r.scope,
                "tenant_id": r.tenant_id,
                "trigger_type": r.trigger_type,
                "status": BackupStatus.COMPLETED.value,
                "file_path": r.file_path,
                "file_size_bytes": r.file_size_bytes,
                "sha256_checksum": r.sha256_checksum,
                "created_by_id": r.created_by_id,
                "created_at": r.created_at,
                "expires_at": r.expires_at,
                "downloaded_at": r.downloaded_at,
                "notes": r.notes,
            }
            for r in post_snapshot_rows
            if Path(r.file_path).exists()
        ]
        target_rec_id = rec.id
        pre_rec_id = pre_rec.id
        target_filename = Path(rec.file_path).name
        actor_id = actor.id
        actor_email = actor.email or actor.phone

        rec.status = BackupStatus.RESTORING.value
        await db.commit()
        await db.close()

        url_str = _active_db_url_str()
        backend = make_url(url_str).get_backend_name()
        if db_core.engine is not None:
            await db_core.engine.dispose()

        if backend == "sqlite":
            dst_db = _sqlite_path_from_url(url_str)
            await asyncio.to_thread(_sqlite_restore_from_gz_sync, archive_path, dst_db)
        elif backend == "postgresql":
            await asyncio.to_thread(_pg_restore_from_file_sync, url_str, archive_path)
        else:
            raise HTTPException(status_code=500, detail=f"Unsupported database backend for restore: {backend}")

        if db_core.engine is not None:
            await db_core.engine.dispose()

        async with db_core.AsyncSessionLocal() as fresh_db:
            restored_target = (
                await fresh_db.execute(select(BackupRecord).where(BackupRecord.id == target_rec_id))
            ).scalar_one_or_none()
            if restored_target is not None:
                restored_target.status = BackupStatus.COMPLETED.value

            for row_dict in preserved_records:
                existing = (
                    await fresh_db.execute(select(BackupRecord).where(BackupRecord.id == row_dict["id"]))
                ).scalar_one_or_none()
                if existing is None:
                    # Verify optional FKs exist in restored DB before re-inserting
                    t_id = row_dict["tenant_id"]
                    if t_id is not None:
                        t_ok = (await fresh_db.execute(select(Tenant.id).where(Tenant.id == t_id))).scalar_one_or_none()
                        if t_ok is None:
                            continue
                    u_id = row_dict["created_by_id"]
                    if u_id is not None:
                        u_ok = (await fresh_db.execute(select(User.id).where(User.id == u_id))).scalar_one_or_none()
                        if u_ok is None:
                            row_dict["created_by_id"] = None
                    fresh_db.add(BackupRecord(**row_dict))

            fresh_db.add(
                PlatformAuditLog(
                    actor_id=(
                        actor_id
                        if (await fresh_db.execute(select(User.id).where(User.id == actor_id))).scalar_one_or_none()
                        else None
                    ),
                    actor_email=actor_email,
                    target_tenant_id=None,
                    action="BACKUP_RESTORED",
                    reason=(reason or "").strip() or f"Restored platform DB from {target_filename}",
                    new_state={
                        "restored_backup_id": str(target_rec_id),
                        "pre_restore_backup_id": str(pre_rec_id),
                        "sha256_checksum": actual_sha,
                    },
                    ip_address=ip_address,
                )
            )
            await fresh_db.commit()

        return {
            "status": "RESTORED",
            "restored_backup_id": str(target_rec_id),
            "pre_restore_backup_id": str(pre_rec_id),
            "sha256_checksum": actual_sha,
        }

    @staticmethod
    async def create_tenant_backup(
        db: AsyncSession,
        *,
        tenant: Tenant,
        trigger_type: str = BackupTriggerType.MANUAL.value,
        actor: Optional[User] = None,
        notes: Optional[str] = None,
        ip_address: Optional[str] = None,
    ) -> BackupRecord:
        await BackupService._ensure_disk_space(db, actor=actor)
        now = utcnow()
        expires_at = now + timedelta(days=_retention_days())
        trig = str(trigger_type).upper()
        tid = tenant.id

        branding = (await db.execute(select(TenantBranding).where(TenantBranding.tenant_id == tid))).scalar_one_or_none()
        comm = (
            await db.execute(select(TenantCommunicationSettings).where(TenantCommunicationSettings.tenant_id == tid))
        ).scalar_one_or_none()
        pay_methods = (
            await db.execute(select(TenantPaymentMethod).where(TenantPaymentMethod.tenant_id == tid))
        ).scalars().all()
        lookups = (await db.execute(select(SystemLookup).where(SystemLookup.tenant_id == tid))).scalars().all()

        halls = (await db.execute(select(Hall).where(Hall.tenant_id == tid))).scalars().all()
        pricing_rules = (await db.execute(select(PricingRule).where(PricingRule.tenant_id == tid))).scalars().all()
        inventory_items = (await db.execute(select(InventoryItem).where(InventoryItem.tenant_id == tid))).scalars().all()
        catering_items = (
            await db.execute(select(CateringMenuItem).where(CateringMenuItem.tenant_id == tid))
        ).scalars().all()

        client_users = (
            await db.execute(
                select(User).where(User.tenant_id == tid, User.user_type.in_(CLIENT_USER_TYPES))
            )
        ).scalars().all()
        client_user_ids = [u.id for u in client_users]
        client_profiles = (
            (
                await db.execute(
                    select(ClientProfile).where(ClientProfile.user_id.in_(client_user_ids))
                )
            )
            .scalars()
            .all()
            if client_user_ids
            else []
        )

        coa_rows = (await db.execute(select(ChartOfAccount).where(ChartOfAccount.tenant_id == tid))).scalars().all()
        acc_cfg = (
            await db.execute(select(AccountingConfig).where(AccountingConfig.tenant_id == tid))
        ).scalar_one_or_none()
        seq_rows = (await db.execute(select(SequenceCounter).where(SequenceCounter.tenant_id == tid))).scalars().all()
        fy_rows = (await db.execute(select(FiscalYear).where(FiscalYear.tenant_id == tid))).scalars().all()
        period_rows = (await db.execute(select(AccountingPeriod).where(AccountingPeriod.tenant_id == tid))).scalars().all()

        events = (await db.execute(select(Event).where(Event.tenant_id == tid))).scalars().all()
        delegates = (await db.execute(select(EventDelegate).where(EventDelegate.tenant_id == tid))).scalars().all()
        allocations = (
            await db.execute(select(EventInventoryAllocation).where(EventInventoryAllocation.tenant_id == tid))
        ).scalars().all()
        drafts = (await db.execute(select(EventDraft).where(EventDraft.tenant_id == tid))).scalars().all()
        approvals = (await db.execute(select(ApprovalRequest).where(ApprovalRequest.tenant_id == tid))).scalars().all()
        messages = (await db.execute(select(EventMessage).where(EventMessage.tenant_id == tid))).scalars().all()
        gate_passes = (await db.execute(select(GatePass).where(GatePass.tenant_id == tid))).scalars().all()
        contracts = (await db.execute(select(EventContract).where(EventContract.tenant_id == tid))).scalars().all()
        guests = (await db.execute(select(EventGuest).where(EventGuest.tenant_id == tid))).scalars().all()
        inspections = (await db.execute(select(DamageInspection).where(DamageInspection.tenant_id == tid))).scalars().all()
        sec_profiles = (
            await db.execute(select(EventSecurityProfile).where(EventSecurityProfile.tenant_id == tid))
        ).scalars().all()

        journal_entries = (await db.execute(select(JournalEntry).where(JournalEntry.tenant_id == tid))).scalars().all()
        journal_lines = (await db.execute(select(JournalLine).where(JournalLine.tenant_id == tid))).scalars().all()
        invoices = (await db.execute(select(Invoice).where(Invoice.tenant_id == tid))).scalars().all()
        milestones = (await db.execute(select(PaymentMilestone).where(PaymentMilestone.tenant_id == tid))).scalars().all()
        expenses = (await db.execute(select(EventExpense).where(EventExpense.tenant_id == tid))).scalars().all()

        from app.routers.media import get_media_root

        media_files: list[dict[str, Any]] = []
        tenant_media_dir = get_media_root() / tenant.slug
        if tenant_media_dir.exists():
            for fp in sorted(tenant_media_dir.rglob("*")):
                if fp.is_file():
                    try:
                        st = fp.stat()
                        media_files.append(
                            {
                                "rel_path": fp.relative_to(tenant_media_dir).as_posix(),
                                "size_bytes": int(st.st_size),
                                "modified_at": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc)
                                .replace(tzinfo=None)
                                .isoformat(),
                            }
                        )
                    except OSError:
                        pass

        payload: dict[str, Any] = {
            "format_version": 1,
            "scope": BackupScope.TENANT_DATA.value,
            "tenant_id": str(tid),
            "tenant_slug": tenant.slug,
            "exported_at": now.isoformat(),
            "trigger_type": trig,
            "tenant_profile": {
                "name": tenant.name,
                "currency": tenant.currency,
                "tax_rate": _serialize_value(tenant.tax_rate),
                "latitude": _serialize_value(tenant.latitude),
                "longitude": _serialize_value(tenant.longitude),
                "map_zoom": tenant.map_zoom,
                "google_maps_url": tenant.google_maps_url,
                "plus_code": tenant.plus_code,
                "city_ar": tenant.city_ar,
                "city_en": tenant.city_en,
                "address_ar": tenant.address_ar,
                "address_en": tenant.address_en,
                "settings": _sanitize_nested_secrets(tenant.settings or {}),
                "public_agenda_enabled": bool(tenant.public_agenda_enabled),
                "public_agenda_requires_approval": bool(tenant.public_agenda_requires_approval),
                "payment_accounts": _sanitize_nested_secrets(tenant.payment_accounts),
                "whatsapp_config": _sanitize_nested_secrets(tenant.whatsapp_config),
            },
            "branding": _dump_model_row(branding) if branding else None,
            "communication_settings": (
                _dump_model_row(comm, exclude_cols=set(_TENANT_COMM_SECRET_FIELDS)) if comm else None
            ),
            "payment_methods": [_dump_model_row(r) for r in pay_methods],
            "system_lookups": [_dump_model_row(r) for r in lookups],
            "halls": [_dump_model_row(r) for r in halls],
            "pricing_rules": [_dump_model_row(r) for r in pricing_rules],
            "inventory_items": [_dump_model_row(r) for r in inventory_items],
            "catering_menu_items": [_dump_model_row(r) for r in catering_items],
            "clients": [_dump_model_row(u, exclude_cols={"password_hash"}) for u in client_users],
            "client_profiles": [_dump_model_row(cp) for cp in client_profiles],
            "chart_of_accounts": [_dump_model_row(r) for r in coa_rows],
            "accounting_config": _dump_model_row(acc_cfg) if acc_cfg else None,
            "sequence_counters": [_dump_model_row(r) for r in seq_rows],
            "fiscal_years": [_dump_model_row(r) for r in fy_rows],
            "accounting_periods": [_dump_model_row(r) for r in period_rows],
            "events": [_dump_model_row(r) for r in events],
            "event_delegates": [_dump_model_row(r) for r in delegates],
            "event_inventory_allocations": [_dump_model_row(r) for r in allocations],
            "event_drafts": [_dump_model_row(r) for r in drafts],
            "approval_requests": [_dump_model_row(r) for r in approvals],
            "event_messages": [_dump_model_row(r) for r in messages],
            "gate_passes": [_dump_model_row(r) for r in gate_passes],
            "event_contracts": [_dump_model_row(r) for r in contracts],
            "event_guests": [_dump_model_row(r) for r in guests],
            "damage_inspections": [_dump_model_row(r) for r in inspections],
            "event_security_profiles": [_dump_model_row(r) for r in sec_profiles],
            "journal_entries": [_dump_model_row(r) for r in journal_entries],
            "journal_lines": [_dump_model_row(r) for r in journal_lines],
            "invoices": [_dump_model_row(r) for r in invoices],
            "payment_milestones": [_dump_model_row(r, exclude_cols={"upload_token_jti"}) for r in milestones],
            "event_expenses": [_dump_model_row(r) for r in expenses],
            "media_manifest": {
                "gallery": (tenant.settings or {}).get("media_gallery") or [],
                "files": media_files,
            },
        }

        stamp = now.strftime("%Y%m%dT%H%M%SZ")
        tenant_dir = (get_backup_root() / "tenants" / tenant.slug).resolve()
        tenant_dir.mkdir(parents=True, exist_ok=True)
        filename = f"tenant_{tenant.slug}_{trig.lower()}_{stamp}_{uuid.uuid4().hex[:8]}.json.gz"
        dest_path = (tenant_dir / filename).resolve()

        await asyncio.to_thread(_write_json_gz_sync, payload, dest_path)
        size_bytes = dest_path.stat().st_size
        checksum = _compute_file_sha256(dest_path)

        rec = BackupRecord(
            scope=BackupScope.TENANT_DATA.value,
            tenant_id=tid,
            trigger_type=trig,
            status=BackupStatus.COMPLETED.value,
            file_path=str(dest_path),
            file_size_bytes=size_bytes,
            sha256_checksum=checksum,
            created_by_id=actor.id if actor is not None else None,
            created_at=now,
            expires_at=expires_at,
            downloaded_at=None,
            notes=(notes or "").strip()[:500] or None,
        )
        db.add(rec)
        await db.flush()
        await _add_tenant_audit(
            db,
            tenant_id=tid,
            action="BACKUP_CREATED",
            new_value={
                "backup_id": str(rec.id),
                "trigger_type": trig,
                "filename": filename,
                "file_size_bytes": size_bytes,
                "sha256_checksum": checksum,
                "expires_at": expires_at.isoformat(),
            },
            actor=actor,
            ip_address=ip_address,
        )
        _add_platform_audit(
            db,
            action="BACKUP_CREATED",
            reason=f"Created {trig} tenant backup for {tenant.slug}",
            actor=actor,
            target_tenant_id=tid,
            new_state={"backup_id": str(rec.id), "trigger_type": trig, "sha256_checksum": checksum},
            ip_address=ip_address,
        )
        await BackupService._enforce_scope_cap(db, scope=BackupScope.TENANT_DATA.value, tenant_id=tid, actor=actor)
        await db.commit()
        await db.refresh(rec)
        return rec

    @staticmethod
    async def restore_tenant_backup(
        db: AsyncSession,
        *,
        tenant: Tenant,
        backup_id: uuid.UUID,
        actor: User,
        confirm_slug: str,
        ip_address: Optional[str] = None,
    ) -> dict[str, Any]:
        if (confirm_slug or "").strip().lower() != tenant.slug.lower():
            raise HTTPException(
                status_code=400,
                detail="Confirmation slug must match your workspace slug exactly",
            )

        rec = (
            await db.execute(
                select(BackupRecord).where(
                    BackupRecord.id == backup_id,
                    BackupRecord.scope == BackupScope.TENANT_DATA.value,
                    BackupRecord.tenant_id == tenant.id,
                )
            )
        ).scalar_one_or_none()
        if not rec or rec.status != BackupStatus.COMPLETED.value:
            raise HTTPException(status_code=404, detail="Completed tenant backup not found")

        archive_path = _resolve_contained_path(rec.file_path)
        if not archive_path.exists():
            raise HTTPException(status_code=404, detail="Backup archive file is missing on disk")
        actual_sha = _compute_file_sha256(archive_path)
        if not hmac.compare_digest(actual_sha.lower(), (rec.sha256_checksum or "").lower()):
            raise HTTPException(status_code=400, detail="Backup SHA-256 checksum mismatch; restore aborted")

        payload = await asyncio.to_thread(_read_json_gz_sync, archive_path)
        if payload.get("scope") != BackupScope.TENANT_DATA.value or payload.get("tenant_id") != str(tenant.id):
            raise HTTPException(status_code=400, detail="Backup archive tenant scope mismatch")

        pre_rec = await BackupService.create_tenant_backup(
            db,
            tenant=tenant,
            trigger_type=BackupTriggerType.PRE_RESTORE.value,
            actor=actor,
            notes=f"Auto safety snapshot before restoring {Path(rec.file_path).name}",
            ip_address=ip_address,
        )

        tid = tenant.id
        rec.status = BackupStatus.RESTORING.value
        await db.flush()

        # Preserve live password hashes for existing clients & live comm secrets
        existing_clients = (
            await db.execute(
                select(User).where(User.tenant_id == tid, User.user_type.in_(CLIENT_USER_TYPES))
            )
        ).scalars().all()
        pw_by_id = {u.id: u.password_hash for u in existing_clients if u.password_hash}
        pw_by_phone = {u.phone: u.password_hash for u in existing_clients if u.password_hash}
        existing_client_map = {u.id: u for u in existing_clients}

        live_comm = (
            await db.execute(select(TenantCommunicationSettings).where(TenantCommunicationSettings.tenant_id == tid))
        ).scalar_one_or_none()
        live_comm_secrets = {
            f: getattr(live_comm, f, None) for f in _TENANT_COMM_SECRET_FIELDS
        } if live_comm else {}

        # Clear nullable FK references from preserved logs before replacing operational tables
        await db.execute(update(AuditLog).where(AuditLog.tenant_id == tid).values(event_id=None))
        await db.execute(update(NotificationLog).where(NotificationLog.tenant_id == tid).values(event_id=None))

        # Delete tenant operational data in reverse dependency order (never touching other tenants or staff)
        for model in (
            EventExpense,
            PaymentMilestone,
            Invoice,
            JournalLine,
        ):
            await db.execute(delete(model).where(model.tenant_id == tid))

        await db.execute(update(JournalEntry).where(JournalEntry.tenant_id == tid).values(reversed_entry_id=None))
        await db.execute(delete(JournalEntry).where(JournalEntry.tenant_id == tid))

        for model in (AccountingPeriod, FiscalYear, SequenceCounter, AccountingConfig):
            await db.execute(delete(model).where(model.tenant_id == tid))

        await db.execute(update(ChartOfAccount).where(ChartOfAccount.tenant_id == tid).values(parent_id=None))
        await db.execute(delete(ChartOfAccount).where(ChartOfAccount.tenant_id == tid))

        for model in (
            EventSecurityProfile,
            DamageInspection,
            EventGuest,
            GatePass,
            EventMessage,
            ApprovalRequest,
            EventDraft,
            EventInventoryAllocation,
            EventDelegate,
            Event,
            PricingRule,
            InventoryItem,
            CateringMenuItem,
            Hall,
            SystemLookup,
            TenantPaymentMethod,
            TenantBranding,
            TenantCommunicationSettings,
        ):
            await db.execute(delete(model).where(model.tenant_id == tid))
        await db.flush()

        # Restore tenant profile settings (SaaS tier/quotas remain untouched)
        tp = payload.get("tenant_profile") or {}
        if isinstance(tp, dict):
            if tp.get("name"):
                tenant.name = str(tp["name"])
            if tp.get("currency"):
                tenant.currency = str(tp["currency"])
            if "tax_rate" in tp:
                tenant.tax_rate = _parse_dec(tp.get("tax_rate"), "0.00")
            tenant.latitude = _parse_dec(tp.get("latitude")) if tp.get("latitude") is not None else None
            tenant.longitude = _parse_dec(tp.get("longitude")) if tp.get("longitude") is not None else None
            if tp.get("map_zoom") is not None:
                tenant.map_zoom = int(tp["map_zoom"])
            tenant.google_maps_url = tp.get("google_maps_url")
            tenant.plus_code = tp.get("plus_code")
            tenant.city_ar = tp.get("city_ar")
            tenant.city_en = tp.get("city_en")
            tenant.address_ar = tp.get("address_ar")
            tenant.address_en = tp.get("address_en")
            if isinstance(tp.get("settings"), dict):
                tenant.settings = dict(tp["settings"])
            if "public_agenda_enabled" in tp:
                tenant.public_agenda_enabled = bool(tp["public_agenda_enabled"])
            if "public_agenda_requires_approval" in tp:
                tenant.public_agenda_requires_approval = bool(tp["public_agenda_requires_approval"])
            if "payment_accounts" in tp:
                tenant.payment_accounts = tp["payment_accounts"]

        b_row = payload.get("branding")
        if isinstance(b_row, dict):
            db.add(
                TenantBranding(
                    id=_parse_uuid(b_row.get("id")) or uuid.uuid4(),
                    tenant_id=tid,
                    logo_light_url=b_row.get("logo_light_url"),
                    logo_dark_url=b_row.get("logo_dark_url"),
                    favicon_url=b_row.get("favicon_url"),
                    primary_color=b_row.get("primary_color") or "#D4AF37",
                    accent_color=b_row.get("accent_color") or "#0F172A",
                    default_theme=b_row.get("default_theme") or "SYSTEM",
                    enable_spotlight=bool(b_row.get("enable_spotlight", True)),
                    spotlight_color=b_row.get("spotlight_color") or "rgba(212, 175, 55, 0.18)",
                    hero_tagline_ar=b_row.get("hero_tagline_ar"),
                    hero_tagline_en=b_row.get("hero_tagline_en"),
                    invoice_footer_ar=b_row.get("invoice_footer_ar"),
                    invoice_footer_en=b_row.get("invoice_footer_en"),
                )
            )

        c_row = payload.get("communication_settings")
        if isinstance(c_row, dict):
            db.add(
                TenantCommunicationSettings(
                    id=_parse_uuid(c_row.get("id")) or uuid.uuid4(),
                    tenant_id=tid,
                    whatsapp_enabled=bool(c_row.get("whatsapp_enabled", True)),
                    sms_enabled=bool(c_row.get("sms_enabled", False)),
                    email_enabled=bool(c_row.get("email_enabled", True)),
                    in_app_enabled=bool(c_row.get("in_app_enabled", True)),
                    use_platform_fallback=bool(c_row.get("use_platform_fallback", True)),
                    whatsapp_provider=c_row.get("whatsapp_provider") or "META_CLOUD_API",
                    whatsapp_sender_number=c_row.get("whatsapp_sender_number"),
                    whatsapp_phone_number_id=c_row.get("whatsapp_phone_number_id"),
                    whatsapp_business_account_id=c_row.get("whatsapp_business_account_id"),
                    whatsapp_api_url=c_row.get("whatsapp_api_url"),
                    whatsapp_access_token=live_comm_secrets.get("whatsapp_access_token"),
                    sms_provider=c_row.get("sms_provider") or "GENERIC_HTTP",
                    sms_sender_id=c_row.get("sms_sender_id"),
                    sms_api_url=c_row.get("sms_api_url"),
                    sms_api_key=live_comm_secrets.get("sms_api_key"),
                    email_provider=c_row.get("email_provider") or "SMTP",
                    email_from_address=c_row.get("email_from_address"),
                    email_from_name_ar=c_row.get("email_from_name_ar"),
                    email_from_name_en=c_row.get("email_from_name_en"),
                    email_reply_to=c_row.get("email_reply_to"),
                    smtp_host=c_row.get("smtp_host"),
                    smtp_port=int(c_row.get("smtp_port") or 587),
                    smtp_username=c_row.get("smtp_username"),
                    smtp_password=live_comm_secrets.get("smtp_password"),
                    smtp_use_tls=bool(c_row.get("smtp_use_tls", True)),
                    email_api_url=c_row.get("email_api_url"),
                    email_api_key=live_comm_secrets.get("email_api_key"),
                    alert_whatsapp_numbers=list(c_row.get("alert_whatsapp_numbers") or []),
                    alert_emails=list(c_row.get("alert_emails") or []),
                    signature_ar=c_row.get("signature_ar"),
                    signature_en=c_row.get("signature_en"),
                    templates_json=dict(c_row.get("templates_json") or {}),
                    triggers_json=dict(c_row.get("triggers_json") or {}),
                    updated_at=_parse_dt(c_row.get("updated_at")) or utcnow(),
                )
            )

        for row in payload.get("payment_methods") or []:
            db.add(
                TenantPaymentMethod(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    code=row["code"],
                    provider_type=row.get("provider_type") or "BANK_ACCOUNT",
                    label_ar=row["label_ar"],
                    label_en=row["label_en"],
                    account_holder_name=row.get("account_holder_name"),
                    account_number=row.get("account_number"),
                    iban=row.get("iban"),
                    merchant_code=row.get("merchant_code"),
                    currency=row.get("currency"),
                    instructions_ar=row.get("instructions_ar"),
                    instructions_en=row.get("instructions_en"),
                    supports_booking_payment=bool(row.get("supports_booking_payment", True)),
                    supports_refund=bool(row.get("supports_refund", True)),
                    is_active=bool(row.get("is_active", True)),
                    sort_order=int(row.get("sort_order") or 0),
                    created_at=_parse_dt(row.get("created_at")) or utcnow(),
                )
            )

        for row in payload.get("system_lookups") or []:
            db.add(
                SystemLookup(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    category=row["category"],
                    code=row["code"],
                    label_ar=row["label_ar"],
                    label_en=row["label_en"],
                    sort_order=int(row.get("sort_order") or 0),
                    lifecycle=row.get("lifecycle") or "ACTIVE",
                )
            )

        for row in payload.get("halls") or []:
            db.add(
                Hall(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    name=row["name"],
                    name_ar=row["name_ar"],
                    capacity_banquet=int(row["capacity_banquet"]),
                    capacity_theater=int(row["capacity_theater"]),
                    base_price=_parse_dec(row.get("base_price")),
                    morning_price=_parse_dec(row.get("morning_price")) if row.get("morning_price") is not None else None,
                    evening_price=_parse_dec(row.get("evening_price")) if row.get("evening_price") is not None else None,
                    full_day_price=_parse_dec(row.get("full_day_price")) if row.get("full_day_price") is not None else None,
                    combined_hall_rate_percent=_parse_dec(row.get("combined_hall_rate_percent"), "85.00"),
                    cleaning_buffer_minutes=int(row.get("cleaning_buffer_minutes") or 120),
                    combinable_with_hall_id=_parse_uuid(row.get("combinable_with_hall_id")),
                    latitude=_parse_dec(row.get("latitude")) if row.get("latitude") is not None else None,
                    longitude=_parse_dec(row.get("longitude")) if row.get("longitude") is not None else None,
                    map_zoom=int(row["map_zoom"]) if row.get("map_zoom") is not None else None,
                    google_maps_url=row.get("google_maps_url"),
                    plus_code=row.get("plus_code"),
                    city_ar=row.get("city_ar"),
                    city_en=row.get("city_en"),
                    address_ar=row.get("address_ar"),
                    address_en=row.get("address_en"),
                    lifecycle=row.get("lifecycle") or "ACTIVE",
                )
            )
        await db.flush()

        for row in payload.get("pricing_rules") or []:
            db.add(
                PricingRule(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    hall_id=_parse_uuid(row.get("hall_id")),
                    name=row["name"],
                    days_of_week=list(row.get("days_of_week") or []),
                    start_date=_parse_dt(row.get("start_date")),
                    end_date=_parse_dt(row.get("end_date")),
                    multiplier=_parse_dec(row.get("multiplier"), "1.00"),
                    is_active=bool(row.get("is_active", True)),
                )
            )

        for row in payload.get("inventory_items") or []:
            db.add(
                InventoryItem(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    name=row["name"],
                    name_ar=row.get("name_ar"),
                    category=row["category"],
                    total_stock=int(row.get("total_stock") or 0),
                    unit_addon_price=_parse_dec(row.get("unit_addon_price"), "0.00"),
                    lifecycle=row.get("lifecycle") or "ACTIVE",
                )
            )

        for row in payload.get("catering_menu_items") or []:
            db.add(
                CateringMenuItem(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    name_ar=row["name_ar"],
                    name_en=row["name_en"],
                    price_per_guest=_parse_dec(row.get("price_per_guest")),
                    cost_per_guest=_parse_dec(row.get("cost_per_guest")),
                    recipe_bom=row.get("recipe_bom"),
                    lifecycle=row.get("lifecycle") or "ACTIVE",
                )
            )

        restored_client_ids: set[uuid.UUID] = set()
        for row in payload.get("clients") or []:
            uid = _parse_uuid(row["id"])
            assert uid is not None
            restored_client_ids.add(uid)
            preserved_hash = pw_by_id.get(uid) or pw_by_phone.get(row["phone"])
            existing_u = existing_client_map.get(uid)
            if existing_u is not None:
                existing_u.user_type = UserType(row["user_type"])
                existing_u.email = row.get("email")
                existing_u.phone = row["phone"]
                existing_u.full_name = row["full_name"]
                existing_u.avatar_url = row.get("avatar_url")
                existing_u.preferred_lang = row.get("preferred_lang") or "ar"
                existing_u.is_2fa_enabled = bool(row.get("is_2fa_enabled", False))
                existing_u.phone_verified = bool(row.get("phone_verified", False))
                existing_u.is_active = bool(row.get("is_active", True))
                if preserved_hash:
                    existing_u.password_hash = preserved_hash
            else:
                db.add(
                    User(
                        id=uid,
                        tenant_id=tid,
                        user_type=UserType(row["user_type"]),
                        email=row.get("email"),
                        phone=row["phone"],
                        password_hash=preserved_hash,
                        full_name=row["full_name"],
                        avatar_url=row.get("avatar_url"),
                        preferred_lang=row.get("preferred_lang") or "ar",
                        is_2fa_enabled=bool(row.get("is_2fa_enabled", False)),
                        phone_verified=bool(row.get("phone_verified", False)),
                        is_active=bool(row.get("is_active", True)),
                        last_login_at=_parse_dt(row.get("last_login_at")),
                        created_at=_parse_dt(row.get("created_at")) or utcnow(),
                    )
                )
        # Deactivate client accounts created after the snapshot instead of deleting FK-referenced user rows
        for uid, existing_u in existing_client_map.items():
            if uid not in restored_client_ids:
                existing_u.is_active = False
        await db.flush()

        valid_user_ids = (
            set((await db.execute(select(User.id).where(User.tenant_id == tid))).scalars().all()) | {actor.id}
        )

        for row in payload.get("client_profiles") or []:
            uid = _parse_uuid(row["user_id"])
            if uid is None or uid not in restored_client_ids:
                continue
            archived_by = _parse_uuid(row.get("archived_by_id"))
            safe_archived_by = archived_by if (archived_by is not None and archived_by in valid_user_ids) else None
            cp_existing = (await db.execute(select(ClientProfile).where(ClientProfile.user_id == uid))).scalar_one_or_none()
            if cp_existing is None:
                db.add(
                    ClientProfile(
                        user_id=uid,
                        client_category=row.get("client_category") or "INDIVIDUAL_B2C",
                        custom_category_label=row.get("custom_category_label"),
                        national_id_or_cr=row.get("national_id_or_cr"),
                        tax_id=row.get("tax_id"),
                        company_name=row.get("company_name"),
                        billing_address=row.get("billing_address"),
                        refund_bank_details=row.get("refund_bank_details"),
                        vip_tier=row.get("vip_tier") or "STANDARD",
                        notes=row.get("notes"),
                        is_archived=bool(row.get("is_archived", False)),
                        archived_at=_parse_dt(row.get("archived_at")),
                        archived_by_id=safe_archived_by,
                        archive_reason=row.get("archive_reason"),
                    )
                )
            else:
                cp_existing.client_category = row.get("client_category") or "INDIVIDUAL_B2C"
                cp_existing.custom_category_label = row.get("custom_category_label")
                cp_existing.national_id_or_cr = row.get("national_id_or_cr")
                cp_existing.tax_id = row.get("tax_id")
                cp_existing.company_name = row.get("company_name")
                cp_existing.billing_address = row.get("billing_address")
                cp_existing.refund_bank_details = row.get("refund_bank_details")
                cp_existing.vip_tier = row.get("vip_tier") or "STANDARD"
                cp_existing.notes = row.get("notes")
                cp_existing.is_archived = bool(row.get("is_archived", False))
                cp_existing.archived_at = _parse_dt(row.get("archived_at"))
                cp_existing.archived_by_id = safe_archived_by
                cp_existing.archive_reason = row.get("archive_reason")

        def _req_user(raw: Any) -> uuid.UUID:
            u = _parse_uuid(raw)
            return u if (u is not None and u in valid_user_ids) else actor.id

        def _opt_user(raw: Any) -> Optional[uuid.UUID]:
            u = _parse_uuid(raw)
            return u if (u is not None and u in valid_user_ids) else None

        coa_list = list(payload.get("chart_of_accounts") or [])
        coa_pending_parents: list[tuple[uuid.UUID, uuid.UUID]] = []
        for row in coa_list:
            cid = _parse_uuid(row["id"])
            assert cid is not None
            pid = _parse_uuid(row.get("parent_id"))
            if pid is not None:
                coa_pending_parents.append((cid, pid))
            db.add(
                ChartOfAccount(
                    id=cid,
                    tenant_id=tid,
                    code=row["code"],
                    name_ar=row["name_ar"],
                    name_en=row["name_en"],
                    account_type=row["account_type"],
                    normal_balance=row["normal_balance"],
                    parent_id=None,
                    is_control_account=bool(row.get("is_control_account", False)),
                    is_system=bool(row.get("is_system", False)),
                    lifecycle=row.get("lifecycle") or "ACTIVE",
                )
            )
        restored_coa_ids = {cid for cid in (_parse_uuid(row["id"]) for row in coa_list) if cid is not None}
        await db.flush()
        for cid, pid in coa_pending_parents:
            if pid in restored_coa_ids:
                await db.execute(
                    update(ChartOfAccount)
                    .where(ChartOfAccount.id == cid, ChartOfAccount.tenant_id == tid)
                    .values(parent_id=pid)
                )

        acfg = payload.get("accounting_config")
        if isinstance(acfg, dict):
            db.add(
                AccountingConfig(
                    id=_parse_uuid(acfg.get("id")) or uuid.uuid4(),
                    tenant_id=tid,
                    fiscal_year_start_month=int(acfg.get("fiscal_year_start_month") or 1),
                    auto_post_on_payment_verify=bool(acfg.get("auto_post_on_payment_verify", True)),
                    cash_account_id=_parse_uuid(acfg.get("cash_account_id")),
                    bank_account_id=_parse_uuid(acfg.get("bank_account_id")),
                    accounts_receivable_id=_parse_uuid(acfg.get("accounts_receivable_id")),
                    hall_revenue_account_id=_parse_uuid(acfg.get("hall_revenue_account_id")),
                    catering_revenue_account_id=_parse_uuid(acfg.get("catering_revenue_account_id")),
                    security_deposit_liab_id=_parse_uuid(acfg.get("security_deposit_liab_id")),
                    tax_payable_account_id=_parse_uuid(acfg.get("tax_payable_account_id")),
                    catering_cogs_account_id=_parse_uuid(acfg.get("catering_cogs_account_id")),
                    damage_recovery_account_id=_parse_uuid(acfg.get("damage_recovery_account_id")),
                    general_expense_account_id=_parse_uuid(acfg.get("general_expense_account_id")),
                )
            )

        for row in payload.get("sequence_counters") or []:
            db.add(
                SequenceCounter(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    doc_type=row["doc_type"],
                    year=int(row["year"]),
                    last_number=int(row["last_number"]),
                )
            )

        for row in payload.get("fiscal_years") or []:
            db.add(
                FiscalYear(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    year_label=row["year_label"],
                    start_date=_parse_dt(row["start_date"]),
                    end_date=_parse_dt(row["end_date"]),
                    status=row.get("status") or "OPEN",
                )
            )
        await db.flush()

        for row in payload.get("accounting_periods") or []:
            db.add(
                AccountingPeriod(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    fiscal_year_id=_parse_uuid(row["fiscal_year_id"]),
                    period_number=int(row["period_number"]),
                    name=row["name"],
                    start_date=_parse_dt(row["start_date"]),
                    end_date=_parse_dt(row["end_date"]),
                    status=row.get("status") or "OPEN",
                )
            )

        for row in payload.get("events") or []:
            db.add(
                Event(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    hall_id=_parse_uuid(row["hall_id"]),
                    primary_client_id=_req_user(row.get("primary_client_id")),
                    assigned_sales_id=_opt_user(row.get("assigned_sales_id")),
                    event_code=row["event_code"],
                    title=row.get("title"),
                    event_type=row["event_type"],
                    start_time=_parse_dt(row["start_time"]),
                    end_time=_parse_dt(row["end_time"]),
                    status=row["status"],
                    guest_count=int(row["guest_count"]),
                    is_locked=bool(row.get("is_locked", False)),
                    closed_at=_parse_dt(row.get("closed_at")),
                    closed_by_id=_opt_user(row.get("closed_by_id")),
                    closing_remarks=row.get("closing_remarks"),
                    reopened_reason=row.get("reopened_reason"),
                    hold_expires_at=_parse_dt(row.get("hold_expires_at")),
                    client_ip=row.get("client_ip"),
                    show_on_public_agenda=bool(row.get("show_on_public_agenda", False)),
                    public_agenda_display_mode=row.get("public_agenda_display_mode") or "EVENT_AND_HALL",
                    public_agenda_status=row.get("public_agenda_status") or "NONE",
                    public_agenda_moderated_by_id=_opt_user(row.get("public_agenda_moderated_by_id")),
                    public_agenda_moderated_at=_parse_dt(row.get("public_agenda_moderated_at")),
                    created_at=_parse_dt(row.get("created_at")) or utcnow(),
                )
            )
        await db.flush()

        for row in payload.get("event_delegates") or []:
            db.add(
                EventDelegate(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    event_id=_parse_uuid(row["event_id"]),
                    user_id=_req_user(row.get("user_id")),
                    delegate_role=row["delegate_role"],
                    permissions=dict(row.get("permissions") or {}),
                )
            )

        for row in payload.get("event_inventory_allocations") or []:
            db.add(
                EventInventoryAllocation(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    event_id=_parse_uuid(row["event_id"]),
                    item_id=_parse_uuid(row["item_id"]),
                    quantity_reserved=int(row["quantity_reserved"]),
                )
            )

        for row in payload.get("event_drafts") or []:
            db.add(
                EventDraft(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    event_id=_parse_uuid(row["event_id"]),
                    created_by_id=_req_user(row.get("created_by_id")),
                    version_number=int(row["version_number"]),
                    draft_type=row["draft_type"],
                    payload=dict(row.get("payload") or {}),
                    financial_delta=_parse_dec(row.get("financial_delta"), "0.00"),
                    status=row.get("status") or "DRAFT",
                    created_at=_parse_dt(row.get("created_at")) or utcnow(),
                )
            )
        await db.flush()

        for row in payload.get("approval_requests") or []:
            db.add(
                ApprovalRequest(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    event_id=_parse_uuid(row["event_id"]),
                    draft_id=_parse_uuid(row["draft_id"]),
                    requested_by_id=_req_user(row.get("requested_by_id")),
                    required_approver_role=row["required_approver_role"],
                    approved_by_id=_opt_user(row.get("approved_by_id")),
                    status=row.get("status") or "PENDING",
                    rejection_reason=row.get("rejection_reason"),
                    created_at=_parse_dt(row.get("created_at")) or utcnow(),
                    resolved_at=_parse_dt(row.get("resolved_at")),
                )
            )

        for row in payload.get("event_messages") or []:
            db.add(
                EventMessage(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    event_id=_parse_uuid(row["event_id"]),
                    sender_id=_req_user(row.get("sender_id")),
                    channel=row.get("channel") or "IN_APP",
                    department=row.get("department"),
                    content=row["content"],
                    attachments=row.get("attachments"),
                    external_id=row.get("external_id"),
                    is_internal=bool(row.get("is_internal", False)),
                    created_at=_parse_dt(row.get("created_at")) or utcnow(),
                )
            )

        for row in payload.get("gate_passes") or []:
            db.add(
                GatePass(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    event_id=_parse_uuid(row["event_id"]),
                    pass_type=row["pass_type"],
                    clearance_category=row.get("clearance_category") or "GUEST",
                    holder_name=row["holder_name"],
                    holder_phone=row.get("holder_phone"),
                    holder_id_number=row.get("holder_id_number"),
                    organization=row.get("organization"),
                    vehicle_plate=row.get("vehicle_plate"),
                    clearance_status=row.get("clearance_status") or "APPROVED",
                    remarks=row.get("remarks"),
                    requested_by_id=_opt_user(row.get("requested_by_id")),
                    reviewed_by_id=_opt_user(row.get("reviewed_by_id")),
                    qr_token=row["qr_token"],
                    valid_from=_parse_dt(row["valid_from"]),
                    valid_until=_parse_dt(row["valid_until"]),
                    is_checked_in=bool(row.get("is_checked_in", False)),
                    checked_in_at=_parse_dt(row.get("checked_in_at")),
                )
            )
        await db.flush()

        for row in payload.get("event_contracts") or []:
            db.add(
                EventContract(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    event_id=_parse_uuid(row["event_id"]),
                    contract_number=row["contract_number"],
                    terms_ar=row["terms_ar"],
                    terms_en=row["terms_en"],
                    client_signed_at=_parse_dt(row.get("client_signed_at")),
                    client_signature_name=row.get("client_signature_name"),
                    client_signature_ip=row.get("client_signature_ip"),
                    staff_countersigned_at=_parse_dt(row.get("staff_countersigned_at")),
                    staff_countersigned_by_id=_parse_uuid(row.get("staff_countersigned_by_id")),
                    pdf_url=row.get("pdf_url"),
                    status=row.get("status") or "DRAFT",
                    remarks=row.get("remarks"),
                    amendment_remarks=row.get("amendment_remarks"),
                    ai_metadata_json=row.get("ai_metadata_json"),
                    lifecycle=row.get("lifecycle") or "ACTIVE",
                    created_at=_parse_dt(row.get("created_at")) or utcnow(),
                )
            )

        for row in payload.get("event_guests") or []:
            db.add(
                EventGuest(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    event_id=_parse_uuid(row["event_id"]),
                    full_name=row["full_name"],
                    phone=row.get("phone"),
                    vip_tier=row.get("vip_tier") or "STANDARD",
                    dietary_notes=row.get("dietary_notes"),
                    table_label=row.get("table_label"),
                    rsvp_status=row.get("rsvp_status") or "INVITED",
                    gate_pass_id=_parse_uuid(row.get("gate_pass_id")),
                    lifecycle=row.get("lifecycle") or "ACTIVE",
                    created_at=_parse_dt(row.get("created_at")) or utcnow(),
                )
            )

        for row in payload.get("damage_inspections") or []:
            db.add(
                DamageInspection(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    event_id=_parse_uuid(row["event_id"]),
                    inspected_by_id=_req_user(row.get("inspected_by_id")),
                    checklist_json=dict(row.get("checklist_json") or {}),
                    photos_json=list(row.get("photos_json") or []),
                    deduction_items_json=list(row.get("deduction_items_json") or []),
                    deduction_amount=_parse_dec(row.get("deduction_amount"), "0.00"),
                    notes=row.get("notes"),
                    approval_status=row.get("approval_status") or "FINALIZED",
                    client_remarks=row.get("client_remarks"),
                    amendment_remarks=row.get("amendment_remarks"),
                    status=row.get("status") or "PASSED",
                    lifecycle=row.get("lifecycle") or "ACTIVE",
                    inspected_at=_parse_dt(row.get("inspected_at")) or utcnow(),
                )
            )

        for row in payload.get("event_security_profiles") or []:
            db.add(
                EventSecurityProfile(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    event_id=_parse_uuid(row["event_id"]),
                    readiness_checklist_json=dict(row.get("readiness_checklist_json") or {}),
                    guard_headcount=int(row.get("guard_headcount") or 4),
                    security_lead_name=row.get("security_lead_name"),
                    security_status=row.get("security_status") or "DRAFT",
                    tenant_remarks=row.get("tenant_remarks"),
                    client_remarks=row.get("client_remarks"),
                    amendment_reason=row.get("amendment_reason"),
                    updated_by_id=_opt_user(row.get("updated_by_id")),
                    updated_at=_parse_dt(row.get("updated_at")) or utcnow(),
                )
            )

        je_pending_reversals: list[tuple[uuid.UUID, uuid.UUID]] = []
        for row in payload.get("journal_entries") or []:
            je_id = _parse_uuid(row["id"])
            assert je_id is not None
            rev_id = _parse_uuid(row.get("reversed_entry_id"))
            if rev_id is not None:
                je_pending_reversals.append((je_id, rev_id))
            db.add(
                JournalEntry(
                    id=je_id,
                    tenant_id=tid,
                    entry_number=row["entry_number"],
                    entry_date=_parse_dt(row.get("entry_date")) or utcnow(),
                    reference=row.get("reference"),
                    description=row["description"],
                    event_id=_parse_uuid(row.get("event_id")),
                    fiscal_period_id=_parse_uuid(row.get("fiscal_period_id")),
                    reversed_entry_id=None,
                    is_system_posting=bool(row.get("is_system_posting", False)),
                    idempotency_key=row.get("idempotency_key"),
                    status=row.get("status") or "POSTED",
                    created_by_id=_req_user(row.get("created_by_id")),
                    created_at=_parse_dt(row.get("created_at")) or utcnow(),
                )
            )
        restored_je_ids = {
            jid for jid in (_parse_uuid(row["id"]) for row in (payload.get("journal_entries") or [])) if jid is not None
        }
        await db.flush()
        for je_id, rev_id in je_pending_reversals:
            if rev_id in restored_je_ids:
                await db.execute(
                    update(JournalEntry)
                    .where(JournalEntry.id == je_id, JournalEntry.tenant_id == tid)
                    .values(reversed_entry_id=rev_id)
                )

        for row in payload.get("journal_lines") or []:
            db.add(
                JournalLine(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    journal_entry_id=_parse_uuid(row["journal_entry_id"]),
                    account_id=_parse_uuid(row["account_id"]),
                    debit=_parse_dec(row.get("debit"), "0.00"),
                    credit=_parse_dec(row.get("credit"), "0.00"),
                    memo=row.get("memo"),
                )
            )

        for row in payload.get("invoices") or []:
            db.add(
                Invoice(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    event_id=_parse_uuid(row["event_id"]),
                    invoice_number=row["invoice_number"],
                    subtotal=_parse_dec(row.get("subtotal")),
                    discount_percent=_parse_dec(row.get("discount_percent"), "0.00"),
                    discount_amount=_parse_dec(row.get("discount_amount"), "0.00"),
                    tax_amount=_parse_dec(row.get("tax_amount"), "0.00"),
                    total_amount=_parse_dec(row.get("total_amount")),
                    security_deposit_amount=_parse_dec(row.get("security_deposit_amount"), "0.00"),
                    deposit_status=row.get("deposit_status") or "UNPAID",
                    status=row.get("status") or "DRAFT",
                    line_items_json=row.get("line_items_json"),
                    refund_voucher_number=row.get("refund_voucher_number"),
                    refund_payment_method=row.get("refund_payment_method"),
                    refund_reference=row.get("refund_reference"),
                    refund_journal_entry_id=_parse_uuid(row.get("refund_journal_entry_id")),
                    created_at=_parse_dt(row.get("created_at")) or utcnow(),
                )
            )
        await db.flush()

        for row in payload.get("payment_milestones") or []:
            db.add(
                PaymentMilestone(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    invoice_id=_parse_uuid(row["invoice_id"]),
                    title=row["title"],
                    amount_due=_parse_dec(row.get("amount_due")),
                    due_date=_parse_dt(row["due_date"]),
                    paid_amount=_parse_dec(row.get("paid_amount"), "0.00"),
                    payment_method=row.get("payment_method"),
                    receipt_url=row.get("receipt_url"),
                    is_security_deposit=bool(row.get("is_security_deposit", False)),
                    upload_token_jti=None,
                    status=row.get("status") or "PENDING",
                    reviewer_remarks=row.get("reviewer_remarks"),
                    paid_at=_parse_dt(row.get("paid_at")),
                )
            )

        for row in payload.get("event_expenses") or []:
            db.add(
                EventExpense(
                    id=_parse_uuid(row["id"]),
                    tenant_id=tid,
                    event_id=_parse_uuid(row["event_id"]),
                    category=row["category"],
                    description=row["description"],
                    amount=_parse_dec(row.get("amount")),
                    account_id=_parse_uuid(row.get("account_id")),
                    payment_method=row.get("payment_method") or "CASH",
                    journal_entry_id=_parse_uuid(row.get("journal_entry_id")),
                    recorded_by=_req_user(row.get("recorded_by")),
                    created_at=_parse_dt(row.get("created_at")) or utcnow(),
                )
            )

        rec.status = BackupStatus.COMPLETED.value
        await _add_tenant_audit(
            db,
            tenant_id=tid,
            action="BACKUP_RESTORED",
            new_value={
                "restored_backup_id": str(rec.id),
                "pre_restore_backup_id": str(pre_rec.id),
                "sha256_checksum": actual_sha,
            },
            actor=actor,
            ip_address=ip_address,
        )
        _add_platform_audit(
            db,
            action="BACKUP_RESTORED",
            reason=f"Restored tenant workspace {tenant.slug} from {Path(rec.file_path).name}",
            actor=actor,
            target_tenant_id=tid,
            new_state={
                "restored_backup_id": str(rec.id),
                "pre_restore_backup_id": str(pre_rec.id),
                "sha256_checksum": actual_sha,
            },
            ip_address=ip_address,
        )
        await db.commit()
        return {
            "status": "RESTORED",
            "restored_backup_id": str(rec.id),
            "pre_restore_backup_id": str(pre_rec.id),
            "sha256_checksum": actual_sha,
        }

    @staticmethod
    async def mark_backup_downloaded(
        db: AsyncSession,
        *,
        rec: BackupRecord,
        actor: User,
        ip_address: Optional[str] = None,
    ) -> tuple[Path, str, str]:
        archive_path = _resolve_contained_path(rec.file_path)
        if not archive_path.exists():
            raise HTTPException(status_code=404, detail="Backup archive file no longer exists on disk")
        actual_sha = _compute_file_sha256(archive_path)
        if not hmac.compare_digest(actual_sha.lower(), (rec.sha256_checksum or "").lower()):
            raise HTTPException(status_code=500, detail="Backup archive checksum verification failed")

        now = utcnow()
        rec.downloaded_at = now
        info = {
            "backup_id": str(rec.id),
            "scope": rec.scope,
            "filename": archive_path.name,
            "downloaded_at": now.isoformat(),
            "sha256_checksum": actual_sha,
        }
        _add_platform_audit(
            db,
            action="BACKUP_DOWNLOADED",
            reason=f"Downloaded backup archive {archive_path.name}",
            actor=actor,
            target_tenant_id=rec.tenant_id,
            new_state=info,
            ip_address=ip_address,
        )
        if rec.tenant_id is not None:
            await _add_tenant_audit(
                db,
                tenant_id=rec.tenant_id,
                action="BACKUP_DOWNLOADED",
                new_value=info,
                actor=actor,
                ip_address=ip_address,
            )
        await db.commit()
        return archive_path, archive_path.name, actual_sha

    @staticmethod
    async def run_scheduled_backups_and_cleanup(
        *,
        force_trigger: Optional[str] = None,
    ) -> dict[str, Any]:
        """Run 7-day auto-purge and idempotent DAILY / WEEKLY backups."""
        now = utcnow()
        day_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
        week_cutoff = now - timedelta(days=6)
        is_weekly_day = now.weekday() == 6  # Sunday in UTC

        trigger = force_trigger.upper() if force_trigger else (
            BackupTriggerType.WEEKLY.value if is_weekly_day else BackupTriggerType.DAILY.value
        )

        async with db_core.AsyncSessionLocal() as db:
            purge_stats = await BackupService.purge_expired_backups(db, actor=None)
            await db.commit()

            platform_created = False
            plat_cutoff = week_cutoff if trigger == BackupTriggerType.WEEKLY.value else day_start
            existing_plat = (
                await db.execute(
                    select(func.count(BackupRecord.id)).where(
                        BackupRecord.scope == BackupScope.PLATFORM_DB.value,
                        BackupRecord.tenant_id.is_(None),
                        BackupRecord.trigger_type == trigger,
                        BackupRecord.status == BackupStatus.COMPLETED.value,
                        BackupRecord.created_at >= plat_cutoff,
                    )
                )
            ).scalar() or 0
            if int(existing_plat) == 0 or force_trigger is not None:
                await BackupService.create_platform_backup(
                    db,
                    trigger_type=trigger,
                    actor=None,
                    notes=f"Automated {trigger.lower()} platform snapshot",
                )
                platform_created = True

            # Also ensure daily exists on Sundays when running without force_trigger
            if trigger == BackupTriggerType.WEEKLY.value and force_trigger is None:
                existing_daily = (
                    await db.execute(
                        select(func.count(BackupRecord.id)).where(
                            BackupRecord.scope == BackupScope.PLATFORM_DB.value,
                            BackupRecord.tenant_id.is_(None),
                            BackupRecord.trigger_type == BackupTriggerType.DAILY.value,
                            BackupRecord.status == BackupStatus.COMPLETED.value,
                            BackupRecord.created_at >= day_start,
                        )
                    )
                ).scalar() or 0
                if int(existing_daily) == 0:
                    await BackupService.create_platform_backup(
                        db,
                        trigger_type=BackupTriggerType.DAILY.value,
                        actor=None,
                        notes="Automated daily platform snapshot",
                    )

            tenants = (await db.execute(select(Tenant).where(Tenant.is_active == True))).scalars().all()  # noqa: E712
            tenants_backed_up = 0
            for tenant in tenants:
                t_cutoff = week_cutoff if trigger == BackupTriggerType.WEEKLY.value else day_start
                existing_t = (
                    await db.execute(
                        select(func.count(BackupRecord.id)).where(
                            BackupRecord.scope == BackupScope.TENANT_DATA.value,
                            BackupRecord.tenant_id == tenant.id,
                            BackupRecord.trigger_type == trigger,
                            BackupRecord.status == BackupStatus.COMPLETED.value,
                            BackupRecord.created_at >= t_cutoff,
                        )
                    )
                ).scalar() or 0
                if int(existing_t) == 0 or force_trigger is not None:
                    await BackupService.create_tenant_backup(
                        db,
                        tenant=tenant,
                        trigger_type=trigger,
                        actor=None,
                        notes=f"Automated {trigger.lower()} backup for {tenant.slug}",
                    )
                    tenants_backed_up += 1

        return {
            "trigger_type": trigger,
            "platform_created": platform_created,
            "tenants_backed_up": tenants_backed_up,
            "purge": purge_stats,
        }

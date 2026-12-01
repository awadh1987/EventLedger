"""Role-scoped backup & restore endpoints for Platform Super Admins and Tenant Owners/Admins."""
from typing import Literal, Optional
import uuid

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import AuthContext, get_current_auth
from app.models.backups import BackupRecord, BackupScope, BackupTriggerType
from app.models.tenant import Tenant
from app.models.users import StaffRole, UserType
from app.services.backup_service import BackupService
from app.services.entitlement_service import extract_client_ip

router = APIRouter(prefix="/api/v1", tags=["Backups & Disaster Recovery"])


class RunPlatformBackupBody(BaseModel):
    trigger_type: Literal["MANUAL", "DAILY", "WEEKLY"] = "MANUAL"
    notes: Optional[str] = Field(default=None, max_length=500)


class RunTenantBackupBody(BaseModel):
    notes: Optional[str] = Field(default=None, max_length=500)


class PlatformRestoreBody(BaseModel):
    confirm_phrase: str = Field(..., min_length=3, max_length=64)
    reason: Optional[str] = Field(default=None, max_length=500)


class TenantRestoreBody(BaseModel):
    confirm_slug: str = Field(..., min_length=2, max_length=100)


def _require_platform_admin(auth: AuthContext = Depends(get_current_auth)) -> AuthContext:
    if auth.user.user_type != UserType.SUPER_ADMIN or auth.realm != "PLATFORM":
        raise HTTPException(
            status_code=403,
            detail="Platform Super Admin authentication required",
        )
    return auth


async def _require_tenant_owner_or_admin(
    request: Request,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
) -> tuple[AuthContext, Tenant]:
    if auth.user.user_type != UserType.INTERNAL_STAFF or auth.realm != "STAFF":
        raise HTTPException(
            status_code=403,
            detail="Tenant staff authentication required",
        )
    if auth.staff_role not in (StaffRole.OWNER, StaffRole.ADMIN):
        raise HTTPException(
            status_code=403,
            detail="Only Tenant Owners and Admins may manage backups and restores",
        )
    if not auth.tenant_id:
        raise HTTPException(status_code=403, detail="Tenant context required")

    resolved_tenant = getattr(request.state, "tenant", None)
    if resolved_tenant is not None and resolved_tenant.id != auth.tenant_id:
        raise HTTPException(status_code=403, detail="Cross-tenant backup access denied")

    tenant = (
        await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))
    ).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant workspace not found")
    return auth, tenant


# ---------------------------------------------------------------------------
# Platform Super Admin Backups (PLATFORM_DB)
# ---------------------------------------------------------------------------


@router.get("/admin/backups")
async def list_platform_backups(
    scope: Literal["PLATFORM_DB", "TENANT_DATA", "ALL"] = Query(default="PLATFORM_DB"),
    limit: int = Query(default=60, ge=1, le=200),
    auth: AuthContext = Depends(_require_platform_admin),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(BackupRecord)
    if scope != "ALL":
        stmt = stmt.where(BackupRecord.scope == scope)
    rows = (
        await db.execute(stmt.order_by(BackupRecord.created_at.desc()).limit(limit))
    ).scalars().all()

    platform_rows = [r for r in rows if r.scope == BackupScope.PLATFORM_DB.value]
    summary_source = platform_rows if scope == "PLATFORM_DB" else rows
    return {
        "scope": scope,
        "items": [BackupService.serialize_record(r) for r in rows],
        "disk_usage": BackupService.get_disk_usage_summary(),
        "schedule": BackupService.build_schedule_status(summary_source),
        "offsite_reminder": BackupService.build_offsite_reminder(summary_source),
    }


@router.post("/admin/backups/run")
async def run_platform_backup(
    request: Request,
    body: Optional[RunPlatformBackupBody] = Body(default=None),
    auth: AuthContext = Depends(_require_platform_admin),
    db: AsyncSession = Depends(get_db),
):
    payload = body or RunPlatformBackupBody()
    rec = await BackupService.create_platform_backup(
        db,
        trigger_type=payload.trigger_type,
        actor=auth.user,
        notes=payload.notes,
        ip_address=extract_client_ip(request),
    )
    return {
        "status": "CREATED",
        "backup": BackupService.serialize_record(rec),
        "disk_usage": BackupService.get_disk_usage_summary(),
    }


@router.post("/admin/backups/cleanup")
async def run_platform_backup_cleanup(
    request: Request,
    auth: AuthContext = Depends(_require_platform_admin),
    db: AsyncSession = Depends(get_db),
):
    stats = await BackupService.purge_expired_backups(
        db,
        actor=auth.user,
        ip_address=extract_client_ip(request),
    )
    await db.commit()
    return {
        "status": "CLEANED",
        **stats,
        "disk_usage": BackupService.get_disk_usage_summary(),
    }


@router.get("/admin/backups/{backup_id}/download")
async def download_platform_backup(
    backup_id: uuid.UUID,
    request: Request,
    auth: AuthContext = Depends(_require_platform_admin),
    db: AsyncSession = Depends(get_db),
):
    rec = (
        await db.execute(select(BackupRecord).where(BackupRecord.id == backup_id))
    ).scalar_one_or_none()
    if not rec:
        raise HTTPException(status_code=404, detail="Backup record not found")

    archive_path, filename, sha256_checksum = await BackupService.mark_backup_downloaded(
        db,
        rec=rec,
        actor=auth.user,
        ip_address=extract_client_ip(request),
    )
    media_type = "application/gzip" if filename.endswith(".gz") else "application/octet-stream"
    return FileResponse(
        path=str(archive_path),
        filename=filename,
        media_type=media_type,
        headers={"X-Backup-SHA256": sha256_checksum},
    )


@router.post("/admin/backups/{backup_id}/restore")
async def restore_platform_backup(
    backup_id: uuid.UUID,
    body: PlatformRestoreBody,
    request: Request,
    auth: AuthContext = Depends(_require_platform_admin),
    db: AsyncSession = Depends(get_db),
):
    return await BackupService.restore_platform_backup(
        db,
        backup_id=backup_id,
        actor=auth.user,
        confirm_phrase=body.confirm_phrase,
        reason=body.reason,
        ip_address=extract_client_ip(request),
    )


# ---------------------------------------------------------------------------
# Tenant Owner/Admin Isolated Backups (TENANT_DATA)
# ---------------------------------------------------------------------------


@router.get("/erp/settings/backups")
async def list_tenant_backups(
    limit: int = Query(default=60, ge=1, le=200),
    ctx: tuple[AuthContext, Tenant] = Depends(_require_tenant_owner_or_admin),
    db: AsyncSession = Depends(get_db),
):
    _auth, tenant = ctx
    rows = (
        await db.execute(
            select(BackupRecord)
            .where(
                BackupRecord.scope == BackupScope.TENANT_DATA.value,
                BackupRecord.tenant_id == tenant.id,
            )
            .order_by(BackupRecord.created_at.desc())
            .limit(limit)
        )
    ).scalars().all()

    return {
        "scope": BackupScope.TENANT_DATA.value,
        "tenant_id": str(tenant.id),
        "tenant_slug": tenant.slug,
        "items": [BackupService.serialize_record(r) for r in rows],
        "disk_usage": BackupService.get_disk_usage_summary(tenant.id, tenant.slug),
        "schedule": BackupService.build_schedule_status(rows),
        "offsite_reminder": BackupService.build_offsite_reminder(rows),
    }


@router.post("/erp/settings/backups/run")
async def run_tenant_backup(
    request: Request,
    body: Optional[RunTenantBackupBody] = Body(default=None),
    ctx: tuple[AuthContext, Tenant] = Depends(_require_tenant_owner_or_admin),
    db: AsyncSession = Depends(get_db),
):
    auth, tenant = ctx
    payload = body or RunTenantBackupBody()
    rec = await BackupService.create_tenant_backup(
        db,
        tenant=tenant,
        trigger_type=BackupTriggerType.MANUAL.value,
        actor=auth.user,
        notes=payload.notes,
        ip_address=extract_client_ip(request),
    )
    return {
        "status": "CREATED",
        "backup": BackupService.serialize_record(rec),
        "disk_usage": BackupService.get_disk_usage_summary(tenant.id, tenant.slug),
    }


@router.get("/erp/settings/backups/{backup_id}/download")
async def download_tenant_backup(
    backup_id: uuid.UUID,
    request: Request,
    ctx: tuple[AuthContext, Tenant] = Depends(_require_tenant_owner_or_admin),
    db: AsyncSession = Depends(get_db),
):
    auth, tenant = ctx
    rec = (
        await db.execute(
            select(BackupRecord).where(
                BackupRecord.id == backup_id,
                BackupRecord.scope == BackupScope.TENANT_DATA.value,
                BackupRecord.tenant_id == tenant.id,
            )
        )
    ).scalar_one_or_none()
    if not rec:
        raise HTTPException(status_code=404, detail="Tenant backup record not found")

    archive_path, filename, sha256_checksum = await BackupService.mark_backup_downloaded(
        db,
        rec=rec,
        actor=auth.user,
        ip_address=extract_client_ip(request),
    )
    return FileResponse(
        path=str(archive_path),
        filename=filename,
        media_type="application/gzip",
        headers={"X-Backup-SHA256": sha256_checksum},
    )


@router.post("/erp/settings/backups/{backup_id}/restore")
async def restore_tenant_backup(
    backup_id: uuid.UUID,
    body: TenantRestoreBody,
    request: Request,
    ctx: tuple[AuthContext, Tenant] = Depends(_require_tenant_owner_or_admin),
    db: AsyncSession = Depends(get_db),
):
    auth, tenant = ctx
    return await BackupService.restore_tenant_backup(
        db,
        tenant=tenant,
        backup_id=backup_id,
        actor=auth.user,
        confirm_slug=body.confirm_slug,
        ip_address=extract_client_ip(request),
    )

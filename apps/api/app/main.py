import asyncio
from contextlib import asynccontextmanager
import os

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from app.core.config import settings
from app.core.database import AsyncSessionLocal
from app.core.tenant_middleware import TenantResolverMiddleware
import app.models.events_extensions  # noqa: F401
import app.models.governance  # noqa: F401
import app.models.backups  # noqa: F401
import app.models.agent  # noqa: F401
import app.models.invitations  # noqa: F401
from app.routers import (
    admin,
    agent,
    approvals,
    auth,
    backups,
    bookings,
    comms_settings,
    contracts_ai,
    finance,
    governance,
    invitations,
    lifecycle_ops,
    offline_sync,
    phase6_ops,
    portal,
    public_onboarding,
    releases,
    security_ops,
    tenant_settings,
    users_rbac,
)

@asynccontextmanager
async def _lifespan(_app: FastAPI):
    sweep_task = None
    backup_task = None
    if settings.APP_ENV != "test":
        try:
            from app.services.hold_policy_service import HoldPolicyService

            async with AsyncSessionLocal() as db:
                changed = await HoldPolicyService.normalize_legacy_hold_records(db)
                if changed:
                    await db.commit()
        except Exception:
            pass

        async def _periodic_hold_sweep():
            from app.workers.celery_tasks import sweep_overdue_holds_async

            while True:
                try:
                    await sweep_overdue_holds_async()
                except Exception:
                    pass
                await asyncio.sleep(300)

        async def _periodic_backup_maintenance():
            from app.services.backup_service import BackupService

            while True:
                try:
                    await BackupService.run_scheduled_backups_and_cleanup()
                except Exception:
                    pass
                await asyncio.sleep(3600)

        sweep_task = asyncio.create_task(_periodic_hold_sweep())
        backup_task = asyncio.create_task(_periodic_backup_maintenance())
    try:
        yield
    finally:
        for task in (sweep_task, backup_task):
            if task is not None:
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass


_is_prod = settings.APP_ENV.strip().lower() == "production"
app = FastAPI(
    title="EventLedger (إيفنت ليدجر) API",
    version="3.0.0",
    description="Multi-Tenant Venue, Wedding Hall & Conference ERP + Client Portal API",
    lifespan=_lifespan,
    docs_url=None if _is_prod else "/docs",
    redoc_url=None if _is_prod else "/redoc",
    openapi_url=None if _is_prod else "/openapi.json",
)

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^(https://([a-z0-9-]+\.)?events-ye\.services|https?://localhost(:\d+)?|https?://tauri\.localhost|tauri://localhost|capacitor://localhost|ionic://localhost)$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=[
        "Content-Range",
        "Accept-Ranges",
        "Content-Length",
        "Content-Disposition",
        "X-Artifact-SHA256",
        "X-Attachment-SHA256",
        "X-Backup-SHA256",
        "X-Release-Version",
    ],
)
app.add_middleware(TenantResolverMiddleware)

os.makedirs(settings.UPLOAD_DIR, exist_ok=True)

app.include_router(public_onboarding.router)
app.include_router(releases.router)
app.include_router(admin.router)
app.include_router(agent.router)
app.include_router(backups.router)
app.include_router(auth.auth_router)
app.include_router(portal.portal_router)
app.include_router(bookings.router)
app.include_router(approvals.router)
app.include_router(finance.router)
app.include_router(lifecycle_ops.router)
app.include_router(phase6_ops.router)
app.include_router(tenant_settings.router)
app.include_router(security_ops.router)
app.include_router(contracts_ai.router)
app.include_router(comms_settings.router)
app.include_router(users_rbac.router)
app.include_router(governance.router)
app.include_router(offline_sync.router)
app.include_router(invitations.router)


_PROTECTED_CACHE_PREFIXES = (
    "/api/v1/auth",
    "/api/v1/portal",
    "/api/v1/admin",
    "/api/v1/finance",
    "/api/v1/security",
    "/api/v1/governance",
    "/api/v1/ops",
    "/api/v1/gate",
    "/api/v1/sync",
    "/api/v1/comms",
    "/api/v1/users",
    "/api/v1/erp",
    "/api/v1/agent",
)


@app.middleware("http")
async def security_headers_and_no_store_middleware(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    response.headers.setdefault("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    if request.headers.get("authorization") or request.url.path.startswith(_PROTECTED_CACHE_PREFIXES):
        response.headers["Cache-Control"] = "private, no-store, no-cache, must-revalidate"
        response.headers["Pragma"] = "no-cache"
    return response


@app.get("/health")
@app.get("/api/v1/health/ready")
async def health_check():
    db_status = "ok"
    try:
        async with AsyncSessionLocal() as db:
            await db.execute(text("SELECT 1"))
    except Exception:
        db_status = "unavailable"

    if settings.APP_ENV == "test":
        redis_status = "test_mode"
    else:
        redis_status = "unavailable"
        try:
            import redis.asyncio as aioredis

            r = aioredis.from_url(settings.REDIS_URL, socket_connect_timeout=0.4, socket_timeout=0.4)
            pong = await r.ping()
            await r.aclose()
            redis_status = "ok" if pong else "unavailable"
        except Exception:
            redis_status = "unavailable"

    return {
        "status": "ok" if db_status == "ok" else "degraded",
        "service": "EventLedger Python FastAPI",
        "database": db_status,
        "redis": redis_status,
        "worker_broker": "configured" if settings.REDIS_URL else "unconfigured",
        "version": "3.0.0",
    }

from app.routers import media as media_router
from app.routers import ai_concierge as ai_concierge_router
from app.routers import workspace_webhooks_domains as workspace_webhooks_domains_router
app.include_router(media_router.router, prefix="/api/v1")
app.include_router(media_router.public_media_router)
app.include_router(ai_concierge_router.router)
app.include_router(workspace_webhooks_domains_router.router)

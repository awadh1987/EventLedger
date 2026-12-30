from datetime import datetime
from fastapi import Request
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.middleware.base import BaseHTTPMiddleware

from app.core.config import settings
from app.core.database import AsyncSessionLocal
from app.models.tenant import SubscriptionStatus, Tenant

ROOT_DOMAIN = settings.ROOT_DOMAIN.split(":")[0].lower()
TRIAL_EXPIRED_CODE = "TRIAL_EXPIRED_PAYMENT_REQUIRED"
EXEMPT_PATHS = (
    "/api/health",
    "/health",
    "/api/v1/auth",
    "/api/v1/public",
    "/api/v1/billing",
    "/api/v1/subscriptions",
    "/api/v1/payments",
    "/docs",
    "/redoc",
    "/openapi.json",
)


async def resolve_active_tenant_by_slug(db: AsyncSession, raw_slug: str) -> Tenant | None:
    clean = (raw_slug or "").strip().lower()
    if not clean or clean == "tenant":
        return None
    res = await db.execute(select(Tenant).where(Tenant.slug == clean, Tenant.is_active == True))  # noqa: E712
    tenant = res.scalar_one_or_none()
    if tenant and tenant.subscription_status == SubscriptionStatus.TRIAL and tenant.trial_ends_at:
        now = datetime.utcnow()
        if now >= tenant.trial_ends_at:
            tenant.subscription_status = SubscriptionStatus.SUSPENDED
            tenant.suspended_at = tenant.suspended_at or now
            tenant.suspension_reason = tenant.suspension_reason or TRIAL_EXPIRED_CODE
            await db.commit()
    return tenant


class TenantResolverMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(":")[0].lower()
        slug_header = (request.headers.get("x-tenant-slug") or "").strip().lower()
        custom_domain_header = (request.headers.get("x-tenant-custom-domain") or "").strip().lower()

        request.state.tenant = None
        request.state.tenant_mode = "PLATFORM_ROOT"

        is_prod = settings.APP_ENV.strip().lower() == "production"
        if host == f"admin.{ROOT_DOMAIN}" or (not is_prod and host == "admin.localhost"):
            request.state.tenant_mode = "PLATFORM_SUPER_ADMIN"
            if not slug_header and not custom_domain_header:
                return await call_next(request)

        async with AsyncSessionLocal() as db:
            tenant = None
            if slug_header:
                tenant = await resolve_active_tenant_by_slug(db, slug_header)
            elif custom_domain_header:
                res = await db.execute(
                    select(Tenant).where(
                        Tenant.custom_domain == custom_domain_header,
                        Tenant.custom_domain_verified == True,  # noqa: E712
                        Tenant.is_active == True,  # noqa: E712
                    )
                )
                tenant = res.scalar_one_or_none()
            elif host and host not in (ROOT_DOMAIN, f"www.{ROOT_DOMAIN}", "localhost", "127.0.0.1", "testserver"):
                if host.endswith(f".{ROOT_DOMAIN}"):
                    slug = host.replace(f".{ROOT_DOMAIN}", "")
                    tenant = await resolve_active_tenant_by_slug(db, slug)
                else:
                    res = await db.execute(
                        select(Tenant).where(
                            Tenant.custom_domain == host,
                            Tenant.custom_domain_verified == True,  # noqa: E712
                            Tenant.is_active == True,  # noqa: E712
                        )
                    )
                    tenant = res.scalar_one_or_none()

            if tenant:
                if tenant.subscription_status == SubscriptionStatus.TRIAL and tenant.trial_ends_at:
                    now = datetime.utcnow()
                    if now >= tenant.trial_ends_at:
                        tenant.subscription_status = SubscriptionStatus.SUSPENDED
                        tenant.suspended_at = tenant.suspended_at or now
                        tenant.suspension_reason = tenant.suspension_reason or TRIAL_EXPIRED_CODE
                        await db.commit()
                request.state.tenant = tenant
                request.state.tenant_mode = "TENANT_WORKSPACE"

        path = request.url.path or ""
        if request.state.tenant is not None and request.state.tenant.subscription_status == SubscriptionStatus.SUSPENDED:
            if not any(path.startswith(prefix) for prefix in EXEMPT_PATHS):
                return JSONResponse(
                    status_code=402,
                    content={
                        "detail": {
                            "code": TRIAL_EXPIRED_CODE,
                            "message": "30-day free trial has expired. Please select a plan and complete payment to reactivate.",
                        }
                    },
                )

        return await call_next(request)

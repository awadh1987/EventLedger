"""SaaS Subscription Tier Entitlements, Quotas, Currency Conversion, and Platform Audit Helper."""
from datetime import timedelta
from decimal import Decimal
from typing import Any, Optional
import uuid

from fastapi import HTTPException, Request
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import extract_client_ip
from app.models.base import RecordLifecycle, utcnow
from app.models.events import Event
from app.models.governance import PlatformAuditLog
from app.models.tenant import SubscriptionStatus, SubscriptionTier, Tenant
from app.models.users import User, UserType
from app.models.venue import Hall


FX_RATES: dict[str, Decimal] = {
    "USD": Decimal("1.00"),
    "SAR": Decimal("3.75"),
    "YER": Decimal("530.00"),
}

TIER_CATALOG: dict[SubscriptionTier, dict[str, Any]] = {
    SubscriptionTier.BASIC: {
        "name_ar": "الباقة الأساسية",
        "name_en": "Basic",
        "price_monthly_usd": Decimal("79.00"),
        "max_halls": 1,
        "max_staff_users": 5,
        "max_monthly_bookings": 50,
        "monthly_whatsapp_quota": 250,
        "features": {
            "ai_contracts": False,
            "multi_hall_combination": False,
            "custom_domain": False,
            "offline_gate_sync": False,
            "advanced_accounting": True,
            "media_gallery": True,
            "whatsapp_alerts": True,
            "hold_control_panel": True,
            "gps_maps": True,
        },
        "highlights_ar": [
            "قاعة واحدة، حتى 5 موظفين و50 حجزاً شهرياً",
            "بوابة العميل وفواتير PDF ثنائية اللغة",
            "لوحة تحكم الحجوزات المؤقتة وخرائط الموقع",
        ],
        "highlights_en": [
            "1 hall, up to 5 staff & 50 bookings/month",
            "Client portal & bilingual PDF invoices",
            "Hold Control Panel & GPS venue maps",
        ],
    },
    SubscriptionTier.PRO: {
        "name_ar": "الباقة الاحترافية",
        "name_en": "Pro",
        "price_monthly_usd": Decimal("199.00"),
        "max_halls": 3,
        "max_staff_users": 20,
        "max_monthly_bookings": 300,
        "monthly_whatsapp_quota": 1500,
        "features": {
            "ai_contracts": True,
            "multi_hall_combination": True,
            "custom_domain": False,
            "offline_gate_sync": False,
            "advanced_accounting": True,
            "media_gallery": True,
            "whatsapp_alerts": True,
            "hold_control_panel": True,
            "gps_maps": True,
        },
        "highlights_ar": [
            "حتى 3 قاعات، 20 موظفاً و300 حجز شهرياً",
            "عقود الذكاء الاصطناعي ودمج القاعات المتجاورة",
            "1,500 رسالة واتساب شهرياً وتسعير الفترات والوسائط",
        ],
        "highlights_en": [
            "Up to 3 halls, 20 staff & 300 bookings/month",
            "AI Contract Studio & combinable multi-hall bookings",
            "1,500 WhatsApp messages/month, slot pricing & media gallery",
        ],
    },
    SubscriptionTier.ENTERPRISE: {
        "name_ar": "باقة المؤسسات",
        "name_en": "Enterprise",
        "price_monthly_usd": Decimal("499.00"),
        "max_halls": 999,
        "max_staff_users": 999,
        "max_monthly_bookings": 999999,
        "monthly_whatsapp_quota": 10000,
        "features": {
            "ai_contracts": True,
            "multi_hall_combination": True,
            "custom_domain": True,
            "offline_gate_sync": True,
            "advanced_accounting": True,
            "media_gallery": True,
            "whatsapp_alerts": True,
            "hold_control_panel": True,
            "gps_maps": True,
        },
        "highlights_ar": [
            "قاعات وموظفون وحجوزات غير محدودة عملياً",
            "نطاق مخصص وهوية بيضاء + مزامنة البوابة بدون إنترنت",
            "10,000 رسالة واتساب شهرياً وأولوية الدعم والتدقيق",
        ],
        "highlights_en": [
            "Unlimited halls, staff & monthly bookings",
            "Custom white-label domain & offline Desktop/Android gate sync",
            "10,000 WhatsApp messages/month & priority SLA",
        ],
    },
}

FEATURE_DESCRIPTIONS: dict[str, dict[str, str]] = {
    "ai_contracts": {"ar": "توليد العقود بالذكاء الاصطناعي", "en": "AI Contract Studio"},
    "multi_hall_combination": {"ar": "دمج القاعات المتجاورة", "en": "Multi-Hall Combination"},
    "custom_domain": {"ar": "نطاق مخصص وهوية بيضاء", "en": "Custom Domain"},
    "offline_gate_sync": {"ar": "مزامنة البوابة والأجهزة بدون إنترنت", "en": "Offline Gate Sync (APK/EXE)"},
    "advanced_accounting": {"ar": "النظام المحاسبي المزدوج", "en": "Double-Entry Accounting"},
    "media_gallery": {"ar": "معرض الوسائط والفيديو", "en": "Media & Video Gallery"},
    "whatsapp_alerts": {"ar": "إشعارات وتنبيهات واتساب", "en": "WhatsApp Notifications"},
    "hold_control_panel": {"ar": "لوحة تحكم الحجوزات المؤقتة", "en": "Hold Control Panel"},
    "gps_maps": {"ar": "خرائط GPS وإحداثيات القاعات", "en": "GPS & Maps Pinning"},
}


def compute_currency_prices(usd_amount: Decimal) -> dict[str, float]:
    out: dict[str, float] = {}
    for code, rate in FX_RATES.items():
        val = (usd_amount * rate).quantize(Decimal("0.01"))
        out[code] = float(val)
    return out


def convert_usd_amount(usd_amount: Decimal, currency: str) -> Decimal:
    cur = (currency or "USD").strip().upper()
    rate = FX_RATES.get(cur, Decimal("1.00"))
    return (usd_amount * rate).quantize(Decimal("0.01"))


def _tier_spec(tier: SubscriptionTier | str) -> dict[str, Any]:
    t = tier if isinstance(tier, SubscriptionTier) else SubscriptionTier(str(tier).upper())
    return TIER_CATALOG.get(t, TIER_CATALOG[SubscriptionTier.BASIC])


def apply_tier_defaults(tenant: Tenant, tier: SubscriptionTier | str, *, sync_settings: bool = True) -> None:
    """Apply canonical SaaS quotas/defaults for a subscription tier to a Tenant."""
    t_enum = tier if isinstance(tier, SubscriptionTier) else SubscriptionTier(str(tier).upper())
    spec = _tier_spec(t_enum)
    tenant.subscription_tier = t_enum
    tenant.max_halls = int(spec["max_halls"])
    tenant.max_staff_users = int(spec["max_staff_users"])
    tenant.max_monthly_bookings = int(spec["max_monthly_bookings"])
    tenant.monthly_whatsapp_quota = int(spec["monthly_whatsapp_quota"])
    if sync_settings:
        tenant.settings = {
            **(tenant.settings or {}),
            "whatsapp_monthly_quota": int(spec["monthly_whatsapp_quota"]),
        }


def get_effective_quotas(tenant: Tenant) -> dict[str, int]:
    """Resolve effective numeric quotas blending tenant columns with Super Admin quota_overrides."""
    overrides = tenant.quota_overrides or {}
    base_staff = getattr(tenant, "max_staff_users", None)
    base_bookings = getattr(tenant, "max_monthly_bookings", None)
    spec = _tier_spec(tenant.subscription_tier)

    eff_halls = overrides.get("max_halls")
    eff_staff = overrides.get("max_staff_users")
    eff_bookings = overrides.get("max_monthly_bookings")
    eff_wa = overrides.get("monthly_whatsapp_quota")

    return {
        "max_halls": int(eff_halls if eff_halls is not None else (tenant.max_halls or spec["max_halls"])),
        "max_staff_users": int(
            eff_staff if eff_staff is not None else (base_staff if base_staff is not None else spec["max_staff_users"])
        ),
        "max_monthly_bookings": int(
            eff_bookings
            if eff_bookings is not None
            else (base_bookings if base_bookings is not None else spec["max_monthly_bookings"])
        ),
        "monthly_whatsapp_quota": int(
            eff_wa if eff_wa is not None else (tenant.monthly_whatsapp_quota or spec["monthly_whatsapp_quota"])
        ),
    }


def get_effective_features(tenant: Tenant) -> dict[str, bool]:
    spec = _tier_spec(tenant.subscription_tier)
    features = {k: bool(v) for k, v in spec["features"].items()}
    for k, v in (tenant.feature_overrides or {}).items():
        if isinstance(v, bool):
            features[k] = v
    return features


def get_entitlement_snapshot(tenant: Tenant) -> dict[str, Any]:
    spec = _tier_spec(tenant.subscription_tier)
    usd_price = (
        Decimal(str(tenant.custom_monthly_price))
        if getattr(tenant, "custom_monthly_price", None) is not None
        else spec["price_monthly_usd"]
    )
    billing_currency = (getattr(tenant, "billing_currency", None) or "USD").upper()
    return {
        "tenant_id": str(tenant.id),
        "subscription_tier": tenant.subscription_tier.value,
        "subscription_status": tenant.subscription_status.value,
        "billing_currency": billing_currency,
        "monthly_price_usd": float(usd_price),
        "custom_monthly_price": (
            float(tenant.custom_monthly_price) if getattr(tenant, "custom_monthly_price", None) is not None else None
        ),
        "prices": compute_currency_prices(usd_price),
        "trial_ends_at": tenant.trial_ends_at.isoformat() if tenant.trial_ends_at else None,
        "grace_ends_at": tenant.grace_ends_at.isoformat() if getattr(tenant, "grace_ends_at", None) else None,
        "quotas": get_effective_quotas(tenant),
        "quota_overrides": dict(getattr(tenant, "quota_overrides", None) or {}),
        "features": get_effective_features(tenant),
        "feature_overrides": dict(getattr(tenant, "feature_overrides", None) or {}),
        "whatsapp_used_this_month": int(tenant.whatsapp_used_this_month or 0),
        "whatsapp_quota_reset_at": (
            tenant.whatsapp_quota_reset_at.isoformat() if getattr(tenant, "whatsapp_quota_reset_at", None) else None
        ),
    }


def is_tenant_subscription_active(tenant: Tenant) -> bool:
    if not tenant.is_active:
        return False
    now = utcnow()
    if tenant.subscription_status == SubscriptionStatus.SUSPENDED:
        if getattr(tenant, "grace_ends_at", None) and tenant.grace_ends_at >= now:
            return True
        return False
    if tenant.subscription_status == SubscriptionStatus.TRIAL and tenant.trial_ends_at:
        if tenant.trial_ends_at < now:
            if getattr(tenant, "grace_ends_at", None) and tenant.grace_ends_at >= now:
                return True
            return False
    return True


def enforce_tenant_active_for_mutation(tenant: Optional[Tenant]) -> None:
    if tenant is None:
        return
    if not is_tenant_subscription_active(tenant):
        raise HTTPException(
            status_code=403,
            detail={
                "code": "SUBSCRIPTION_INACTIVE",
                "message": "Tenant subscription is suspended or trial has expired. Please renew or contact support.",
                "subscription_status": tenant.subscription_status.value,
            },
        )


def has_feature(tenant: Tenant, feature_key: str) -> bool:
    return bool(get_effective_features(tenant).get(feature_key, False))


def require_feature(tenant: Tenant, feature_key: str) -> None:
    enforce_tenant_active_for_mutation(tenant)
    if not has_feature(tenant, feature_key):
        label_en = FEATURE_DESCRIPTIONS.get(feature_key, {}).get("en", feature_key)
        raise HTTPException(
            status_code=403,
            detail={
                "code": "FEATURE_NOT_IN_PLAN",
                "feature": feature_key,
                "subscription_tier": tenant.subscription_tier.value,
                "message": (
                    f"Feature '{label_en}' requires a higher subscription plan or Super Admin entitlement override."
                ),
            },
        )


async def enforce_hall_quota(db: AsyncSession, tenant: Tenant) -> None:
    enforce_tenant_active_for_mutation(tenant)
    quotas = get_effective_quotas(tenant)
    limit = int(quotas["max_halls"])
    active_count = (
        await db.execute(
            select(func.count(Hall.id)).where(
                Hall.tenant_id == tenant.id,
                Hall.lifecycle != RecordLifecycle.ARCHIVED,
            )
        )
    ).scalar_one()
    if int(active_count) >= limit:
        raise HTTPException(
            status_code=409,
            detail=(
                f"Active hall limit reached ({active_count}/{limit}) for your "
                f"{tenant.subscription_tier.value} plan. Archive the existing hall or upgrade your plan."
            ),
        )


async def enforce_staff_quota(db: AsyncSession, tenant: Tenant) -> None:
    enforce_tenant_active_for_mutation(tenant)
    quotas = get_effective_quotas(tenant)
    limit = int(quotas["max_staff_users"])
    active_staff = (
        await db.execute(
            select(func.count(User.id)).where(
                User.tenant_id == tenant.id,
                User.user_type == UserType.INTERNAL_STAFF,
                User.is_active == True,  # noqa: E712
            )
        )
    ).scalar_one()
    if int(active_staff) >= limit:
        raise HTTPException(
            status_code=403,
            detail={
                "code": "STAFF_QUOTA_EXCEEDED",
                "used": int(active_staff),
                "limit": limit,
                "subscription_tier": tenant.subscription_tier.value,
                "message": f"Staff seat limit reached ({active_staff}/{limit}) for {tenant.subscription_tier.value} plan.",
            },
        )


async def enforce_monthly_bookings_quota(db: AsyncSession, tenant: Tenant) -> None:
    enforce_tenant_active_for_mutation(tenant)
    quotas = get_effective_quotas(tenant)
    limit = int(quotas["max_monthly_bookings"])
    now = utcnow()
    month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    monthly_count = (
        await db.execute(
            select(func.count(Event.id)).where(
                Event.tenant_id == tenant.id,
                Event.created_at >= month_start,
            )
        )
    ).scalar_one()
    if int(monthly_count) >= limit:
        raise HTTPException(
            status_code=403,
            detail={
                "code": "MONTHLY_BOOKINGS_QUOTA_EXCEEDED",
                "used": int(monthly_count),
                "limit": limit,
                "subscription_tier": tenant.subscription_tier.value,
                "message": f"Monthly booking limit reached ({monthly_count}/{limit}) for {tenant.subscription_tier.value} plan.",
            },
        )


def reset_whatsapp_quota_if_new_month(tenant: Tenant) -> None:
    now = utcnow()
    reset_at = getattr(tenant, "whatsapp_quota_reset_at", None)
    if reset_at is None or (reset_at.year, reset_at.month) != (now.year, now.month):
        if reset_at is not None:
            tenant.whatsapp_used_this_month = 0
        tenant.whatsapp_quota_reset_at = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0) + timedelta(days=32)
        tenant.whatsapp_quota_reset_at = tenant.whatsapp_quota_reset_at.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        # Store current month boundary when initializing or after resetting
        tenant.whatsapp_quota_reset_at = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


def check_and_consume_whatsapp_quota(tenant: Optional[Tenant], *, increment: bool = True) -> tuple[bool, int, int]:
    """Reset counter on month rollover, enforce quota limit, and optionally increment."""
    if tenant is None:
        return True, 0, 999999
    now = utcnow()
    month_anchor = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    reset_at = getattr(tenant, "whatsapp_quota_reset_at", None)
    if reset_at is None:
        tenant.whatsapp_quota_reset_at = month_anchor
    elif (reset_at.year, reset_at.month) != (now.year, now.month):
        tenant.whatsapp_used_this_month = 0
        tenant.whatsapp_quota_reset_at = month_anchor

    limit = int(get_effective_quotas(tenant)["monthly_whatsapp_quota"])
    used = int(tenant.whatsapp_used_this_month or 0)
    if used >= limit:
        return False, used, limit
    if increment:
        tenant.whatsapp_used_this_month = used + 1
        used += 1
    return True, used, limit


def log_platform_audit(
    db: AsyncSession,
    *,
    actor_id: Optional[uuid.UUID],
    actor_email: Optional[str],
    target_tenant_id: Optional[uuid.UUID],
    action: str,
    reason: str,
    previous_state: Optional[dict] = None,
    new_state: Optional[dict] = None,
    request: Optional[Request] = None,
) -> PlatformAuditLog:
    entry = PlatformAuditLog(
        actor_id=actor_id,
        actor_email=actor_email,
        target_tenant_id=target_tenant_id,
        action=action.strip().upper(),
        reason=reason.strip(),
        previous_state=previous_state,
        new_state=new_state,
        ip_address=extract_client_ip(request) if request is not None else None,
        user_agent=(request.headers.get("user-agent") or "")[:512] if request is not None else None,
    )
    db.add(entry)
    return entry

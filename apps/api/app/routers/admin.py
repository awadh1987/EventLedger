import random
import csv
import io
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from typing import Literal, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import AuthContext, hash_password, require_roles
from app.core.tenant_middleware import resolve_active_tenant_by_slug
from app.core.validators import validate_account_or_iban, validate_slug_strict
from app.models.accounting import Invoice
from app.models.base import RecordLifecycle, utcnow
from app.models.events import AuditLog, Event, GatePass
from app.models.events_extensions import EventContract
from app.models.governance import PlatformAuditLog
from app.models.tenant import (
    PlatformInvoice,
    PlatformPaymentMethod,
    SubscriptionStatus,
    SubscriptionTier,
    Tenant,
    TenantBranding,
)
from app.models.users import StaffProfile, StaffRole, User, UserType
from app.models.venue import CateringMenuItem, Hall, InventoryItem
from app.routers.tenant_settings import CreateHallBody, SINGLE_HALL_LIMIT_MSG, resolve_branding_tokens
from app.services.availability_service import AvailabilityService
from app.services.comms_service import CommsService
from app.services.entitlement_service import (
    FEATURE_DESCRIPTIONS,
    FX_RATES,
    TIER_CATALOG,
    apply_tier_defaults,
    compute_currency_prices,
    enforce_hall_quota,
    get_entitlement_snapshot,
    log_platform_audit,
)
from app.services.location_service import serialize_location, validate_and_resolve_gps
from app.services.payment_methods_service import PaymentMethodsService
from app.services.public_agenda_service import PublicAgendaService

router = APIRouter(prefix="/api/v1", tags=["Tier 1: SaaS Super-Admin & Tenant Directory"])


class UpdateTenantAdminBody(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    slug: Optional[str] = Field(default=None, min_length=3, max_length=40)
    currency: Optional[str] = Field(default=None, max_length=10)
    tax_rate: Optional[Decimal] = Field(default=None, ge=0, le=100, allow_inf_nan=False)
    is_active: Optional[bool] = None
    subscription_tier: Optional[SubscriptionTier] = None
    subscription_status: Optional[SubscriptionStatus] = None
    custom_domain: Optional[str] = Field(default=None, max_length=255)
    custom_domain_verified: Optional[bool] = None
    max_halls: Optional[int] = Field(default=None, ge=1, le=999)
    max_staff_users: Optional[int] = Field(default=None, ge=1, le=9999)
    max_monthly_bookings: Optional[int] = Field(default=None, ge=1, le=999999)
    monthly_whatsapp_quota: Optional[int] = Field(default=None, ge=0)
    whatsapp_monthly_quota: Optional[int] = Field(default=None, ge=0)
    whatsapp_used_this_month: Optional[int] = Field(default=None, ge=0)
    billing_currency: Optional[Literal["USD", "SAR", "YER"]] = None
    custom_monthly_price: Optional[Decimal] = Field(default=None, ge=0, allow_inf_nan=False)
    grace_ends_at: Optional[datetime] = None
    latitude: Optional[float] = Field(default=None, ge=-90, le=90, allow_inf_nan=False)
    longitude: Optional[float] = Field(default=None, ge=-180, le=180, allow_inf_nan=False)
    map_zoom: Optional[int] = Field(default=None, ge=1, le=21)
    google_maps_url: Optional[str] = Field(default=None, max_length=1024)
    plus_code: Optional[str] = Field(default=None, max_length=32)
    city_ar: Optional[str] = Field(default=None, max_length=120)
    city_en: Optional[str] = Field(default=None, max_length=120)
    address_ar: Optional[str] = Field(default=None, max_length=500)
    address_en: Optional[str] = Field(default=None, max_length=500)
    reason: Optional[str] = Field(default=None, max_length=1000)

    @field_validator("slug")
    @classmethod
    def _check_slug(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return validate_slug_strict(v)


class ResetOwnerPasswordBody(BaseModel):
    new_password: str = Field(..., min_length=8, max_length=128)


@router.get("/public/tenants")
async def list_public_tenants(response: Response, db: AsyncSession = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    tenants = (
        await db.execute(select(Tenant).where(Tenant.is_active == True))  # noqa: E712
    ).scalars().all()
    items = []
    for t in tenants:
        t_settings = t.settings if isinstance(t.settings, dict) else {}
        s_meta = t_settings.get("storefront_meta") if isinstance(t_settings.get("storefront_meta"), dict) else {}
        if s_meta.get("showOnHomepage") is False:
            continue
        branding = (
            await db.execute(select(TenantBranding).where(TenantBranding.tenant_id == t.id))
        ).scalar_one_or_none()
        halls_count = (
            await db.execute(
                select(func.count(Hall.id)).where(Hall.tenant_id == t.id, Hall.lifecycle == RecordLifecycle.ACTIVE)
            )
        ).scalar() or 0
        tokens = resolve_branding_tokens(t.settings)
        items.append(
            {
                "id": str(t.id),
                "name": t.name,
                "slug": t.slug,
                "currency": t.currency,
                "city_ar": t.city_ar,
                "city_en": t.city_en,
                "address_ar": t.address_ar,
                "address_en": t.address_en,
                "halls_count": halls_count,
                "public_agenda_enabled": PublicAgendaService.get_policy(t)["public_agenda_enabled"],
                "branding": {
                    "primaryColor": branding.primary_color if branding else "#D4AF37",
                    "accentColor": branding.accent_color if branding else "#0F172A",
                    "themePreset": tokens["theme_preset"],
                    "tokens": tokens,
                    "logoLightUrl": branding.logo_light_url if branding else None,
                    "logoDarkUrl": branding.logo_dark_url if branding else None,
                    "heroTaglineAr": branding.hero_tagline_ar if branding else None,
                    "heroTaglineEn": branding.hero_tagline_en if branding else None,
                },
            }
        )
    random.SystemRandom().shuffle(items)
    return {"tenants": items}


@router.get("/public/verify/{code}")
async def verify_public_document(code: str, request: Request, db: AsyncSession = Depends(get_db)):
    from app.core.security import check_endpoint_rate_limit

    check_endpoint_rate_limit(request, "public.verify", max_requests=30, window_seconds=60)
    clean = code.strip()

    async def _tenant_info(tid: uuid.UUID) -> dict:
        t = (await db.execute(select(Tenant).where(Tenant.id == tid))).scalar_one_or_none()
        return {"name": t.name, "slug": t.slug} if t else {}

    inv = (await db.execute(select(Invoice).where(Invoice.invoice_number == clean))).scalar_one_or_none()
    if inv:
        return {
            "valid": True,
            "document_type": "INVOICE",
            "number": inv.invoice_number,
            "status": inv.status.value,
            "total_amount": float(inv.total_amount),
            "issued_at": inv.created_at.isoformat(),
            "tenant": await _tenant_info(inv.tenant_id),
        }

    ctr = (
        await db.execute(select(EventContract).where(EventContract.contract_number == clean))
    ).scalar_one_or_none()
    if ctr:
        return {
            "valid": True,
            "document_type": "CONTRACT",
            "number": ctr.contract_number,
            "status": "SIGNED" if ctr.client_signed_at else "PENDING_SIGNATURE",
            "countersigned": ctr.staff_countersigned_at is not None,
            "issued_at": ctr.created_at.isoformat(),
            "tenant": await _tenant_info(ctr.tenant_id),
        }

    gp = (await db.execute(select(GatePass).where(GatePass.qr_token == clean))).scalar_one_or_none()
    if gp:
        return {
            "valid": True,
            "document_type": "GATE_PASS",
            "pass_type": gp.pass_type,
            "holder_name": gp.holder_name,
            "valid_from": gp.valid_from.isoformat(),
            "valid_until": gp.valid_until.isoformat(),
            "is_checked_in": gp.is_checked_in,
            "tenant": await _tenant_info(gp.tenant_id),
        }

    raise HTTPException(status_code=404, detail="Document code not recognized")


async def _build_public_storefront(db: AsyncSession, tenant: Tenant) -> dict:
    branding = (
        await db.execute(select(TenantBranding).where(TenantBranding.tenant_id == tenant.id))
    ).scalar_one_or_none()
    halls = (
        await db.execute(
            select(Hall).where(Hall.tenant_id == tenant.id, Hall.lifecycle == RecordLifecycle.ACTIVE)
        )
    ).scalars().all()
    catering_items = (
        await db.execute(
            select(CateringMenuItem).where(
                CateringMenuItem.tenant_id == tenant.id,
                CateringMenuItem.lifecycle == RecordLifecycle.ACTIVE,
            )
        )
    ).scalars().all()
    addon_items = (
        await db.execute(
            select(InventoryItem).where(
                InventoryItem.tenant_id == tenant.id,
                InventoryItem.lifecycle == RecordLifecycle.ACTIVE,
                InventoryItem.unit_addon_price > 0,
            )
        )
    ).scalars().all()

    settings_dict = tenant.settings or {}
    meta = settings_dict.get("storefront_meta") or {}
    hall_media = settings_dict.get("hall_media") or {}
    offers = settings_dict.get("storefront_offers") or []
    tokens = resolve_branding_tokens(settings_dict)
    profile_media = settings_dict.get("profile_media") or {}
    methods = await PaymentMethodsService.ensure_tenant_payment_methods(db, tenant)
    await db.commit()
    payment_accounts = [
        PaymentMethodsService.serialize_tenant_method(m, tenant.name)
        for m in methods
        if m.is_active and m.supports_booking_payment
    ]

    def _is_valid_media_ref(u: str) -> bool:
        return u.startswith("/") or u.startswith("http://") or u.startswith("https://") or u.startswith("data:image/")

    def _collect_hall_media(hm: dict) -> dict:
        items_out: list[dict] = []
        seen_urls: set[str] = set()

        def _push(url_val: Optional[str], mtype: str, cap_ar: Optional[str] = None, cap_en: Optional[str] = None):
            u = (url_val or "").strip()
            if not _is_valid_media_ref(u) or u in seen_urls:
                return
            seen_urls.add(u)
            lower_u = u.lower().split("?", 1)[0]
            if any(dom in lower_u for dom in ("youtube.com", "youtu.be", "vimeo.com")):
                resolved_type = "youtube"
            elif lower_u.endswith((".mp4", ".webm", ".mov", ".m4v")) or mtype == "video":
                resolved_type = "video"
            else:
                resolved_type = mtype if mtype in ("image", "video", "youtube") else "image"
            items_out.append(
                {
                    "url": u,
                    "media_type": resolved_type,
                    "caption_ar": cap_ar,
                    "caption_en": cap_en,
                }
            )

        _push(hm.get("cover_image_url"), "image")
        for g_url in (hm.get("gallery_urls") or []):
            if isinstance(g_url, str):
                _push(g_url, "image")
        for it in (hm.get("items") or []):
            if isinstance(it, dict):
                _push(
                    it.get("url"),
                    str(it.get("media_type") or "image").lower(),
                    it.get("caption_ar"),
                    it.get("caption_en"),
                )
        v_url = (hm.get("video_url") or "").strip()
        if v_url:
            is_yt = any(dom in v_url.lower() for dom in ("youtube.com", "youtu.be", "vimeo.com"))
            _push(v_url, "youtube" if is_yt else "video")

        gallery_urls = [it["url"] for it in items_out if it["media_type"] == "image"]
        first_vid = next((it["url"] for it in items_out if it["media_type"] in ("video", "youtube")), None)
        raw_cover = (hm.get("cover_image_url") or "").strip()
        return {
            "cover_image_url": raw_cover if _is_valid_media_ref(raw_cover) else None,
            "gallery_urls": gallery_urls,
            "video_url": hm.get("video_url") or first_vid,
            "amenities": hm.get("amenities") or [],
            "media_items": items_out,
        }

    hall_entries = [
        {
            "id": str(h.id),
            "name": h.name,
            "name_ar": h.name_ar,
            "capacity_banquet": h.capacity_banquet,
            "capacity_theater": h.capacity_theater,
            "base_price": float(h.base_price),
            "morning_price": float(h.morning_price) if getattr(h, "morning_price", None) is not None else None,
            "evening_price": float(h.evening_price) if getattr(h, "evening_price", None) is not None else None,
            "full_day_price": float(h.full_day_price) if getattr(h, "full_day_price", None) is not None else None,
            "combined_hall_rate_percent": float(getattr(h, "combined_hall_rate_percent", 85) or 85),
            "cleaning_buffer_minutes": h.cleaning_buffer_minutes,
            "combinable_with_hall_id": (
                lambda pids: str(pids[0]) if pids else None
            )(AvailabilityService.resolve_combinable_partner_ids(halls, h.id)),
            "location": serialize_location(h, fallback_tenant=tenant),
            **_collect_hall_media(hall_media.get(str(h.id)) or {}),
        }
        for h in halls
    ]

    media_gallery: list[dict] = []
    seen_gallery_urls: set[str] = set()
    for he in hall_entries:
        for item in he.get("media_items") or []:
            if item["url"] not in seen_gallery_urls:
                seen_gallery_urls.add(item["url"])
                media_gallery.append(item)
    hero_vid = (meta.get("heroVideoUrl") or "").strip()
    if _is_valid_media_ref(hero_vid) and hero_vid not in seen_gallery_urls:
        is_yt = any(dom in hero_vid.lower() for dom in ("youtube.com", "youtu.be", "vimeo.com"))
        media_gallery.append({"url": hero_vid, "media_type": "youtube" if is_yt else "video", "caption_ar": None, "caption_en": None})

    tenant_location = serialize_location(tenant)
    return {
        "id": str(tenant.id),
        "name": tenant.name,
        "slug": tenant.slug,
        "custom_domain": tenant.custom_domain,
        "custom_domain_verified": tenant.custom_domain_verified,
        "currency": tenant.currency,
        "tax_rate": float(tenant.tax_rate),
        "default_security_deposit": float(settings_dict.get("defaultSecurityDeposit", 0)),
        "subscription_tier": tenant.subscription_tier.value,
        "subscription_status": tenant.subscription_status.value,
        "public_agenda": PublicAgendaService.get_policy(tenant),
        "location": tenant_location,
        "payment_accounts": payment_accounts,
        "payment_instructions_ar": settings_dict.get("payment_general_instructions_ar") or "",
        "payment_instructions_en": settings_dict.get("payment_general_instructions_en") or "",
        "branding": {
            "primaryColor": branding.primary_color if branding else "#D4AF37",
            "accentColor": branding.accent_color if branding else "#0F172A",
            "defaultTheme": branding.default_theme if branding else "DARK",
            "enableSpotlight": branding.enable_spotlight if branding else True,
            "spotlightColor": branding.spotlight_color if branding else "rgba(212, 175, 55, 0.18)",
            "themePreset": tokens["theme_preset"],
            "tokens": tokens,
            "ownerAvatarUrl": profile_media.get("owner_avatar_url"),
            "logoLightUrl": branding.logo_light_url if branding else None,
            "logoDarkUrl": branding.logo_dark_url if branding else None,
            "faviconUrl": branding.favicon_url if branding else None,
            "heroTaglineAr": branding.hero_tagline_ar if branding else None,
            "heroTaglineEn": branding.hero_tagline_en if branding else None,
            "heroTitleAr": meta.get("heroTitleAr") or tenant.name,
            "heroTitleEn": meta.get("heroTitleEn") or tenant.name,
            "heroSubtitleAr": meta.get("heroSubtitleAr") or (branding.hero_tagline_ar if branding else None),
            "heroSubtitleEn": meta.get("heroSubtitleEn") or (branding.hero_tagline_en if branding else None),
            "heroVideoUrl": meta.get("heroVideoUrl"),
            "heroBannerUrl": meta.get("heroBannerUrl"),
            "contactPhone": meta.get("contactPhone"),
            "whatsappNumber": meta.get("whatsappNumber"),
            "addressAr": meta.get("addressAr") or tenant_location.get("address_ar"),
            "addressEn": meta.get("addressEn") or tenant_location.get("address_en"),
            "socialLinks": meta.get("socialLinks") or {},
        },
        "halls": hall_entries,
        "media_gallery": media_gallery,
        "offers": offers,
        "addon_items": [
            {
                "id": str(a.id),
                "name": a.name,
                "name_ar": getattr(a, "name_ar", None),
                "category": a.category,
                "total_stock": a.total_stock,
                "unit_addon_price": float(a.unit_addon_price),
            }
            for a in addon_items
        ],
        "catering_items": [
            {
                "id": str(c.id),
                "name_ar": c.name_ar,
                "name_en": c.name_en,
                "price_per_guest": float(c.price_per_guest),
            }
            for c in catering_items
        ],
    }


@router.get("/public/tenants/{slug}")
async def get_public_tenant_by_slug(slug: str, db: AsyncSession = Depends(get_db)):
    tenant = await resolve_active_tenant_by_slug(db, slug)
    if not tenant:
        raise HTTPException(status_code=404, detail="Venue workspace not found or inactive")
    return await _build_public_storefront(db, tenant)


@router.get("/public/tenants/{slug}/storefront")
async def get_public_tenant_storefront(slug: str, db: AsyncSession = Depends(get_db)):
    tenant = await resolve_active_tenant_by_slug(db, slug)
    if not tenant:
        raise HTTPException(status_code=404, detail="Venue workspace not found or inactive")
    return await _build_public_storefront(db, tenant)


@router.get("/admin/tenants")
async def list_all_tenants(
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    tenants = (await db.execute(select(Tenant).order_by(Tenant.created_at.desc()))).scalars().all()
    items = []
    total_events_all = 0
    total_gmv_all = 0.0
    active_tenants = 0
    for t in tenants:
        if t.is_active:
            active_tenants += 1
        halls_count = (
            await db.execute(
                select(func.count(Hall.id)).where(Hall.tenant_id == t.id, Hall.lifecycle == RecordLifecycle.ACTIVE)
            )
        ).scalar() or 0
        events_count = (await db.execute(select(func.count(Event.id)).where(Event.tenant_id == t.id))).scalar() or 0
        users_count = (await db.execute(select(func.count(User.id)).where(User.tenant_id == t.id))).scalar() or 0
        gmv = float(
            (
                await db.execute(select(func.coalesce(func.sum(Invoice.total_amount), 0)).where(Invoice.tenant_id == t.id))
            ).scalar()
            or 0
        )
        owner = (
            await db.execute(
                select(User)
                .join(StaffProfile, StaffProfile.user_id == User.id)
                .where(User.tenant_id == t.id, StaffProfile.role == StaffRole.OWNER)
                .limit(1)
            )
        ).scalar_one_or_none()
        branding = (
            await db.execute(select(TenantBranding).where(TenantBranding.tenant_id == t.id))
        ).scalar_one_or_none()
        wa_quota = int((t.settings or {}).get("whatsapp_monthly_quota", t.monthly_whatsapp_quota))
        total_events_all += events_count
        total_gmv_all += gmv
        items.append(
            {
                "id": str(t.id),
                "name": t.name,
                "slug": t.slug,
                "logo_url": (branding.logo_light_url or branding.logo_dark_url) if branding else None,
                "primary_color": branding.primary_color if branding else "#D4AF37",
                "custom_domain": t.custom_domain,
                "custom_domain_verified": t.custom_domain_verified,
                "subscription_tier": t.subscription_tier.value,
                "subscription_status": t.subscription_status.value,
                "max_halls": t.max_halls,
                "monthly_whatsapp_quota": wa_quota,
                "whatsapp_monthly_quota": wa_quota,
                "whatsapp_used_this_month": t.whatsapp_used_this_month,
                "whatsapp_used": t.whatsapp_used_this_month,
                "currency": t.currency,
                "tax_rate": float(t.tax_rate),
                "is_active": t.is_active,
                "halls_count": halls_count,
                "events_count": events_count,
                "users_count": users_count,
                "total_gmv": gmv,
                "owner_name": owner.full_name if owner else None,
                "owner_email": owner.email if owner else None,
                "owner_phone": owner.phone if owner else None,
                "entitlements": get_entitlement_snapshot(t),
                "location": serialize_location(t),
                "created_at": t.created_at.isoformat(),
            }
        )
    return {
        "kpis": {
            "total_tenants": len(tenants),
            "active_tenants": active_tenants,
            "total_events": total_events_all,
            "total_gmv": total_gmv_all,
        },
        "tenants": items,
    }


@router.post("/admin/tenants/{tenant_id}/logo")
async def upload_tenant_logo_admin(
    tenant_id: uuid.UUID,
    request: Request,
    file: UploadFile = File(...),
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    tenant = (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")

    raw = await file.read()
    if not raw or len(raw) > 2 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Logo must be between 1 byte and 2 MB.")

    ext = None
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        ext = "png"
    elif raw.startswith(b"\xff\xd8\xff"):
        ext = "jpeg"
    elif len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        ext = "webp"
    elif raw[:6] in (b"GIF87a", b"GIF89a"):
        ext = "gif"
    if not ext:
        raise HTTPException(status_code=400, detail="Unsupported or unsafe logo format. Use PNG, JPEG, WEBP, or GIF.")

    brand_dir = Path("/opt/eventledger/media") / tenant.slug / "branding"
    brand_dir.mkdir(parents=True, exist_ok=True)
    fname = f"{uuid.uuid4().hex}.{ext}"
    logo_path = brand_dir / fname
    logo_path.write_bytes(raw)
    public_url = f"/media/{tenant.slug}/branding/{fname}"

    try:
        branding = (
            await db.execute(select(TenantBranding).where(TenantBranding.tenant_id == tenant.id))
        ).scalar_one_or_none()
        if branding is None:
            branding = TenantBranding(
                tenant_id=tenant.id,
                logo_light_url=public_url,
                logo_dark_url=public_url,
                favicon_url=public_url,
            )
            db.add(branding)
        else:
            branding.logo_light_url = public_url
            branding.logo_dark_url = public_url
            if not branding.favicon_url:
                branding.favicon_url = public_url

        # AUD-SEC-024: log_platform_audit is synchronous with explicit keyword arguments.
        log_platform_audit(
            db,
            actor_id=auth.user.id,
            actor_email=auth.user.email,
            target_tenant_id=tenant.id,
            action="TENANT_LOGO_UPLOADED",
            reason="Super admin uploaded tenant branding logo",
            new_state={"slug": tenant.slug, "logo_url": public_url},
            request=request,
        )
        await db.commit()
    except Exception:
        await db.rollback()
        if logo_path.exists():
            try:
                logo_path.unlink()
            except OSError:
                pass
        raise
    return {"ok": True, "tenant_id": str(tenant.id), "logo_url": public_url}


@router.patch("/admin/tenants/{tenant_id}")
async def update_tenant_admin(
    tenant_id: uuid.UUID,
    body: UpdateTenantAdminBody,
    request: Request,
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    tenant = (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")

    prev_snap = get_entitlement_snapshot(tenant)
    updates = body.model_dump(exclude_none=True)
    reason_text = updates.pop("reason", None)
    if "name" in updates:
        updates["name"] = updates["name"].strip()
    if "slug" in updates:
        clean_slug = re.sub(r"[^a-z0-9-]", "", updates["slug"].lower().strip())
        if len(clean_slug) < 3 or clean_slug in {"www", "admin", "api", "app", "mail", "static"}:
            raise HTTPException(status_code=400, detail="Invalid or reserved tenant slug")
        if clean_slug != tenant.slug:
            dup = (
                await db.execute(select(Tenant.id).where(Tenant.slug == clean_slug, Tenant.id != tenant.id))
            ).scalar_one_or_none()
            if dup:
                raise HTTPException(status_code=409, detail="Subdomain slug is already taken")
        updates["slug"] = clean_slug
    if "currency" in updates:
        updates["currency"] = updates["currency"].strip().upper()
    if "custom_domain" in updates:
        updates["custom_domain"] = updates["custom_domain"].strip().lower() or None
    if "grace_ends_at" in updates and isinstance(updates["grace_ends_at"], datetime):
        dt_val = updates["grace_ends_at"]
        updates["grace_ends_at"] = dt_val.astimezone(timezone.utc).replace(tzinfo=None) if dt_val.tzinfo else dt_val

    if any(k in updates for k in ("latitude", "longitude", "map_zoom", "google_maps_url")):
        lat_dec, lon_dec, zoom_out, clean_url = validate_and_resolve_gps(
            latitude=updates.pop("latitude", None),
            longitude=updates.pop("longitude", None),
            map_zoom=updates.pop("map_zoom", None),
            google_maps_url=updates.pop("google_maps_url", None),
        )
        if lat_dec is not None and lon_dec is not None:
            tenant.latitude = lat_dec
            tenant.longitude = lon_dec
        if zoom_out is not None:
            tenant.map_zoom = zoom_out
        if clean_url is not None:
            tenant.google_maps_url = clean_url

    wa_quota = updates.pop("whatsapp_monthly_quota", None) or updates.get("monthly_whatsapp_quota")
    if wa_quota is not None:
        tenant.monthly_whatsapp_quota = int(wa_quota)
        tenant.settings = {**(tenant.settings or {}), "whatsapp_monthly_quota": int(wa_quota)}

    old_sub_status = tenant.subscription_status.value
    old_tier = tenant.subscription_tier.value
    old_active = tenant.is_active

    if "subscription_tier" in updates and updates["subscription_tier"] is not None:
        new_tier = updates.pop("subscription_tier")
        if new_tier != tenant.subscription_tier and "max_halls" not in updates and wa_quota is None:
            apply_tier_defaults(tenant, new_tier)
        else:
            tenant.subscription_tier = new_tier

    for field, val in updates.items():
        if hasattr(tenant, field):
            setattr(tenant, field, val)

    new_snap = get_entitlement_snapshot(tenant)
    if new_snap != prev_snap or body.reason:
        log_platform_audit(
            db,
            actor_id=auth.user.id,
            actor_email=auth.user.email,
            target_tenant_id=tenant.id,
            action="ADMIN_TENANT_UPDATED",
            reason=reason_text.strip() if reason_text and reason_text.strip() else "Super Admin tenant configuration update",
            previous_state=prev_snap,
            new_state=new_snap,
            request=request,
        )

    if (
        tenant.subscription_status.value != old_sub_status
        or tenant.subscription_tier.value != old_tier
        or tenant.is_active != old_active
    ):
        await CommsService.send_platform_subscription_update(
            db,
            tenant,
            f"Subscription tier={tenant.subscription_tier.value}, status={tenant.subscription_status.value}, active={tenant.is_active}",
            status_label=tenant.subscription_status.value,
        )
    await db.commit()
    return {
        "status": "UPDATED",
        "tenant_id": str(tenant.id),
        "is_active": tenant.is_active,
        "entitlements": new_snap,
        "location": serialize_location(tenant),
    }


@router.post("/admin/tenants/{tenant_id}/reset-owner-password")
async def reset_tenant_owner_password(
    tenant_id: uuid.UUID,
    body: ResetOwnerPasswordBody,
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    tenant = (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")
    owner = (
        await db.execute(
            select(User)
            .join(StaffProfile, StaffProfile.user_id == User.id)
            .where(User.tenant_id == tenant_id, StaffProfile.role == StaffRole.OWNER)
            .limit(1)
        )
    ).scalar_one_or_none()
    if not owner:
        raise HTTPException(status_code=404, detail="Tenant owner not found")
    owner.password_hash = hash_password(body.new_password)
    from app.core.security import revoke_user_tokens_async

    await revoke_user_tokens_async(owner.id)
    await db.commit()
    return {"status": "OWNER_PASSWORD_RESET", "tenant_id": str(tenant.id), "owner_id": str(owner.id)}


class CreatePlatformPaymentMethodBody(BaseModel):
    code: str = Field(..., min_length=2, max_length=60)
    provider_type: str = Field(default="BANK_ACCOUNT", max_length=30)
    label_ar: str = Field(..., min_length=2, max_length=120)
    label_en: str = Field(..., min_length=2, max_length=120)
    account_holder_name: Optional[str] = Field(default=None, max_length=120)
    account_number: Optional[str] = Field(default=None, max_length=34)
    iban: Optional[str] = Field(default=None, max_length=34)
    merchant_code: Optional[str] = Field(default=None, max_length=80)
    currency: Optional[str] = Field(default="USD", max_length=10)
    instructions_ar: Optional[str] = Field(default=None, max_length=2000)
    instructions_en: Optional[str] = Field(default=None, max_length=2000)
    is_active: bool = True
    sort_order: int = 0

    @field_validator("account_number", "iban")
    @classmethod
    def _check_account_iban(cls, v: Optional[str]) -> Optional[str]:
        return validate_account_or_iban(v)


class UpdatePlatformPaymentMethodBody(BaseModel):
    provider_type: Optional[str] = Field(default=None, max_length=30)
    label_ar: Optional[str] = Field(default=None, min_length=2, max_length=120)
    label_en: Optional[str] = Field(default=None, min_length=2, max_length=120)
    account_holder_name: Optional[str] = Field(default=None, max_length=120)
    account_number: Optional[str] = Field(default=None, max_length=34)
    iban: Optional[str] = Field(default=None, max_length=34)
    merchant_code: Optional[str] = Field(default=None, max_length=80)
    currency: Optional[str] = Field(default=None, max_length=10)
    instructions_ar: Optional[str] = Field(default=None, max_length=2000)
    instructions_en: Optional[str] = Field(default=None, max_length=2000)
    is_active: Optional[bool] = None
    sort_order: Optional[int] = None

    @field_validator("account_number", "iban")
    @classmethod
    def _check_account_iban(cls, v: Optional[str]) -> Optional[str]:
        return validate_account_or_iban(v)


class CreatePlatformInvoiceBody(BaseModel):
    tenant_id: uuid.UUID
    subscription_tier: Optional[SubscriptionTier] = None
    billing_cycle: str = Field(default="MONTHLY", max_length=20)
    amount: Decimal = Field(..., gt=0)
    currency: str = Field(default="USD", max_length=10)
    payment_method_code: Optional[str] = Field(default=None, max_length=60)
    notes: Optional[str] = None


class UpdatePlatformInvoiceBody(BaseModel):
    status: Optional[str] = Field(default=None, max_length=30)
    payment_method_code: Optional[str] = Field(default=None, max_length=60)
    transfer_reference: Optional[str] = Field(default=None, max_length=120)
    notes: Optional[str] = None


class TenantSubmitPlatformPaymentBody(BaseModel):
    payment_method_code: str = Field(..., min_length=2, max_length=60)
    transfer_reference: str = Field(..., min_length=2, max_length=120)
    notes: Optional[str] = None


def _serialize_platform_invoice(inv: PlatformInvoice, tenant: Optional[Tenant] = None) -> dict:
    return {
        "id": str(inv.id),
        "tenant_id": str(inv.tenant_id),
        "tenant_name": tenant.name if tenant else None,
        "tenant_slug": tenant.slug if tenant else None,
        "invoice_number": inv.invoice_number,
        "subscription_tier": inv.subscription_tier,
        "billing_cycle": inv.billing_cycle,
        "amount": float(inv.amount),
        "currency": inv.currency,
        "status": inv.status,
        "payment_method_code": inv.payment_method_code,
        "transfer_reference": inv.transfer_reference,
        "notes": inv.notes,
        "issued_at": inv.issued_at.isoformat(),
        "due_date": inv.due_date.isoformat() if inv.due_date else None,
        "paid_at": inv.paid_at.isoformat() if inv.paid_at else None,
    }


@router.get("/admin/payment-methods")
async def list_platform_payment_methods_admin(
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    rows = await PaymentMethodsService.ensure_platform_payment_methods(db)
    await db.commit()
    return [PaymentMethodsService.serialize_platform_method(m) for m in rows]


@router.post("/admin/payment-methods")
async def create_platform_payment_method(
    body: CreatePlatformPaymentMethodBody,
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    await PaymentMethodsService.ensure_platform_payment_methods(db)
    code = PaymentMethodsService.normalize_method_code(body.code)
    dup = (
        await db.execute(select(PlatformPaymentMethod.id).where(PlatformPaymentMethod.code == code))
    ).scalar_one_or_none()
    if dup:
        raise HTTPException(status_code=409, detail=f"Platform payment method code {code} already exists")
    row = PlatformPaymentMethod(
        code=code,
        provider_type=(body.provider_type or "BANK_ACCOUNT").strip().upper(),
        label_ar=body.label_ar.strip(),
        label_en=body.label_en.strip(),
        account_holder_name=(body.account_holder_name or "").strip() or "EventLedger Platform Services",
        account_number=(body.account_number or "").strip() or None,
        iban=(body.iban or "").strip() or None,
        merchant_code=(body.merchant_code or "").strip() or None,
        currency=(body.currency or "USD").strip().upper(),
        instructions_ar=(body.instructions_ar or "").strip() or None,
        instructions_en=(body.instructions_en or "").strip() or None,
        is_active=body.is_active,
        sort_order=body.sort_order,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return PaymentMethodsService.serialize_platform_method(row)


@router.patch("/admin/payment-methods/{method_id}")
async def update_platform_payment_method(
    method_id: uuid.UUID,
    body: UpdatePlatformPaymentMethodBody,
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    row = (
        await db.execute(select(PlatformPaymentMethod).where(PlatformPaymentMethod.id == method_id))
    ).scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="Platform payment method not found")
    updates = body.model_dump(exclude_unset=True)
    for field, val in updates.items():
        if field == "provider_type" and isinstance(val, str):
            val = val.strip().upper()
        elif field == "currency" and isinstance(val, str):
            val = val.strip().upper() or "USD"
        elif isinstance(val, str):
            val = val.strip() or None
        setattr(row, field, val)
    await db.commit()
    await db.refresh(row)
    return PaymentMethodsService.serialize_platform_method(row)


@router.delete("/admin/payment-methods/{method_id}")
async def delete_platform_payment_method(
    method_id: uuid.UUID,
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    row = (
        await db.execute(select(PlatformPaymentMethod).where(PlatformPaymentMethod.id == method_id))
    ).scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="Platform payment method not found")
    await db.delete(row)
    await db.commit()
    return {"status": "DELETED"}


@router.get("/admin/billing/invoices")
async def list_platform_invoices_admin(
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    invs = (await db.execute(select(PlatformInvoice).order_by(PlatformInvoice.issued_at.desc()))).scalars().all()
    tenants_map = {t.id: t for t in (await db.execute(select(Tenant))).scalars().all()}
    return [_serialize_platform_invoice(inv, tenants_map.get(inv.tenant_id)) for inv in invs]


@router.post("/admin/billing/invoices")
async def create_platform_invoice_admin(
    body: CreatePlatformInvoiceBody,
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    tenant = (await db.execute(select(Tenant).where(Tenant.id == body.tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")
    now = utcnow()
    inv_no = f"SUB-{now.year}-{secrets.randbelow(9000) + 1000}"
    inv = PlatformInvoice(
        tenant_id=tenant.id,
        invoice_number=inv_no,
        subscription_tier=(body.subscription_tier.value if body.subscription_tier else tenant.subscription_tier.value),
        billing_cycle=(body.billing_cycle or "MONTHLY").strip().upper(),
        amount=body.amount,
        currency=(body.currency or "USD").strip().upper(),
        status="ISSUED",
        payment_method_code=(body.payment_method_code or "").strip().upper() or None,
        notes=(body.notes or "").strip() or None,
        issued_at=now,
        due_date=now + timedelta(days=14),
    )
    db.add(inv)
    await db.flush()
    await CommsService.send_platform_subscription_update(
        db,
        tenant,
        f"تم إصدار فاتورة اشتراك المنصة {inv.invoice_number} بمبلغ {float(inv.amount):,.2f} {inv.currency} / Platform invoice {inv.invoice_number} issued ({float(inv.amount):,.2f} {inv.currency}).",
        status_label=inv.status,
    )
    await db.commit()
    await db.refresh(inv)
    return _serialize_platform_invoice(inv, tenant)


@router.patch("/admin/billing/invoices/{invoice_id}")
async def update_platform_invoice_admin(
    invoice_id: uuid.UUID,
    body: UpdatePlatformInvoiceBody,
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    inv = (await db.execute(select(PlatformInvoice).where(PlatformInvoice.id == invoice_id))).scalar_one_or_none()
    if not inv:
        raise HTTPException(status_code=404, detail="Platform invoice not found")
    updates = body.model_dump(exclude_unset=True)
    if "status" in updates and updates["status"]:
        st = updates["status"].strip().upper()
        if st not in {"ISSUED", "UNDER_REVIEW", "PAID", "VOIDED"}:
            raise HTTPException(status_code=400, detail="Unsupported platform invoice status")
        inv.status = st
        if st == "PAID":
            inv.paid_at = inv.paid_at or utcnow()
            tenant = (await db.execute(select(Tenant).where(Tenant.id == inv.tenant_id))).scalar_one_or_none()
            if tenant:
                tenant.subscription_status = SubscriptionStatus.ACTIVE
                if inv.subscription_tier and inv.subscription_tier != tenant.subscription_tier.value:
                    try:
                        apply_tier_defaults(tenant, SubscriptionTier(inv.subscription_tier))
                    except ValueError:
                        pass
    if "payment_method_code" in updates:
        inv.payment_method_code = (updates["payment_method_code"] or "").strip().upper() or None
    if "transfer_reference" in updates:
        inv.transfer_reference = (updates["transfer_reference"] or "").strip() or None
    if "notes" in updates:
        inv.notes = (updates["notes"] or "").strip() or None
    tenant = (await db.execute(select(Tenant).where(Tenant.id == inv.tenant_id))).scalar_one_or_none()
    if tenant and "status" in updates and updates["status"]:
        await CommsService.send_platform_subscription_update(
            db,
            tenant,
            f"تم تحديث حالة فاتورة المنصة {inv.invoice_number} إلى {inv.status} / Platform invoice {inv.invoice_number} updated to {inv.status}.",
            status_label=inv.status,
        )
    await db.commit()
    await db.refresh(inv)
    return _serialize_platform_invoice(inv, tenant)


@router.get("/tenant/platform-billing")
async def get_tenant_platform_billing(
    auth: AuthContext = Depends(require_roles({UserType.INTERNAL_STAFF})),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")
    methods = await PaymentMethodsService.ensure_platform_payment_methods(db)
    invs = (
        await db.execute(
            select(PlatformInvoice)
            .where(PlatformInvoice.tenant_id == tenant.id)
            .order_by(PlatformInvoice.issued_at.desc())
        )
    ).scalars().all()
    await db.commit()
    return {
        "tenant_slug": tenant.slug,
        "subscription_tier": tenant.subscription_tier.value,
        "subscription_status": tenant.subscription_status.value,
        "platform_payment_methods": [
            PaymentMethodsService.serialize_platform_method(m) for m in methods if m.is_active
        ],
        "invoices": [_serialize_platform_invoice(inv, tenant) for inv in invs],
    }


@router.post("/tenant/platform-billing/invoices/{invoice_id}/submit-payment")
async def submit_tenant_platform_payment(
    invoice_id: uuid.UUID,
    body: TenantSubmitPlatformPaymentBody,
    auth: AuthContext = Depends(
        require_roles({UserType.INTERNAL_STAFF}, {StaffRole.OWNER, StaffRole.ADMIN, StaffRole.FINANCE})
    ),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    inv = (
        await db.execute(
            select(PlatformInvoice).where(
                PlatformInvoice.id == invoice_id,
                PlatformInvoice.tenant_id == auth.tenant_id,
            )
        )
    ).scalar_one_or_none()
    if not inv:
        raise HTTPException(status_code=404, detail="Platform invoice not found")
    if inv.status == "PAID":
        return {"status": "PAID", "invoice_number": inv.invoice_number, "idempotent": True}
    inv.payment_method_code = body.payment_method_code.strip().upper()[:60]
    inv.transfer_reference = body.transfer_reference.strip()[:120]
    if body.notes:
        inv.notes = body.notes.strip()
    inv.status = "UNDER_REVIEW"
    tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
    await CommsService.dispatch_and_log(
        db,
        channel="IN_APP",
        title=f"إثبات سداد اشتراك منصة · {inv.invoice_number}",
        content=f"أرسلت منشأة {tenant.name if tenant else auth.tenant_id} مرجع السداد ({inv.payment_method_code}: {inv.transfer_reference}) للفاتورة {inv.invoice_number}.",
        category="PLATFORM_BILLING",
        template_key="PLATFORM_PAYMENT_SUBMITTED",
        tenant=tenant,
        tenant_id=auth.tenant_id,
        scope="PLATFORM",
    )
    await db.commit()
    await db.refresh(inv)
    return _serialize_platform_invoice(inv, tenant)


@router.post("/admin/tenants/{tenant_id}/halls")
async def admin_create_tenant_hall(
    tenant_id: uuid.UUID,
    body: CreateHallBody,
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    tenant = (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")

    if body.lifecycle != RecordLifecycle.ARCHIVED:
        await enforce_hall_quota(db, tenant)

    lat_dec, lon_dec, zoom_out, clean_url = validate_and_resolve_gps(
        latitude=getattr(body, "latitude", None),
        longitude=getattr(body, "longitude", None),
        map_zoom=getattr(body, "map_zoom", None),
        google_maps_url=getattr(body, "google_maps_url", None),
    )

    hall = Hall(
        tenant_id=tenant.id,
        name=body.name.strip(),
        name_ar=body.name_ar.strip(),
        capacity_banquet=body.capacity_banquet,
        capacity_theater=body.capacity_theater,
        base_price=body.base_price,
        morning_price=body.morning_price,
        evening_price=body.evening_price,
        full_day_price=body.full_day_price,
        combined_hall_rate_percent=body.combined_hall_rate_percent,
        cleaning_buffer_minutes=body.cleaning_buffer_minutes,
        combinable_with_hall_id=None,
        latitude=lat_dec,
        longitude=lon_dec,
        map_zoom=zoom_out,
        google_maps_url=clean_url,
        plus_code=getattr(body, "plus_code", None),
        city_ar=getattr(body, "city_ar", None),
        city_en=getattr(body, "city_en", None),
        address_ar=getattr(body, "address_ar", None),
        address_en=getattr(body, "address_en", None),
        lifecycle=body.lifecycle,
    )
    db.add(hall)
    await db.flush()
    db.add(
        AuditLog(
            tenant_id=tenant.id,
            actor_id=auth.user.id,
            action="ADMIN_HALL_CREATED",
            new_value={"hall_id": str(hall.id), "name": hall.name},
        )
    )
    await db.commit()
    await db.refresh(hall)
    return {
        "id": str(hall.id),
        "tenant_id": str(tenant.id),
        "name": hall.name,
        "name_ar": hall.name_ar,
        "capacity_banquet": hall.capacity_banquet,
        "capacity_theater": hall.capacity_theater,
        "base_price": float(hall.base_price),
        "morning_price": float(hall.morning_price) if hall.morning_price is not None else None,
        "evening_price": float(hall.evening_price) if hall.evening_price is not None else None,
        "full_day_price": float(hall.full_day_price) if hall.full_day_price is not None else None,
        "combined_hall_rate_percent": float(hall.combined_hall_rate_percent or 85),
        "cleaning_buffer_minutes": hall.cleaning_buffer_minutes,
        "location": serialize_location(hall, fallback_tenant=tenant),
        "lifecycle": hall.lifecycle.value,
    }


class PutTenantEntitlementsBody(BaseModel):
    subscription_tier: Optional[SubscriptionTier] = None
    subscription_status: Optional[SubscriptionStatus] = None
    reset_to_tier_defaults: bool = False
    billing_currency: Optional[Literal["USD", "SAR", "YER"]] = None
    custom_monthly_price: Optional[Decimal] = Field(default=None, ge=0, allow_inf_nan=False)
    clear_custom_monthly_price: bool = False
    grace_ends_at: Optional[datetime] = None
    clear_grace_ends_at: bool = False
    quota_overrides: Optional[dict[str, Optional[int]]] = None
    feature_overrides: Optional[dict[str, Optional[bool]]] = None
    reason: str = Field(..., min_length=5, max_length=1000)


_ALLOWED_QUOTA_KEYS = {"max_halls", "max_staff_users", "max_monthly_bookings", "monthly_whatsapp_quota"}


@router.get("/admin/entitlements/catalog")
async def get_admin_entitlements_catalog(
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
):
    return {
        "fx_rates": {k: float(v) for k, v in FX_RATES.items()},
        "tiers": {
            tier.value: {
                "name_ar": spec["name_ar"],
                "name_en": spec["name_en"],
                "price_monthly_usd": float(spec["price_monthly_usd"]),
                "prices": compute_currency_prices(spec["price_monthly_usd"]),
                "max_halls": spec["max_halls"],
                "max_staff_users": spec["max_staff_users"],
                "max_monthly_bookings": spec["max_monthly_bookings"],
                "monthly_whatsapp_quota": spec["monthly_whatsapp_quota"],
                "features": dict(spec["features"]),
            }
            for tier, spec in TIER_CATALOG.items()
        },
        "feature_descriptions": FEATURE_DESCRIPTIONS,
    }


@router.get("/erp/subscription/entitlements")
async def get_erp_subscription_entitlements(
    auth: AuthContext = Depends(require_roles({UserType.INTERNAL_STAFF})),
    db: AsyncSession = Depends(get_db),
):
    if not auth.tenant_id:
        raise HTTPException(status_code=400, detail="Tenant context required")
    tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")
    return {
        **get_entitlement_snapshot(tenant),
        "feature_descriptions": FEATURE_DESCRIPTIONS,
        "fx_rates": {k: float(v) for k, v in FX_RATES.items()},
    }


@router.get("/admin/tenants/{tenant_id}/entitlements")
async def get_admin_tenant_entitlements(
    tenant_id: uuid.UUID,
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    tenant = (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")
    logs = (
        await db.execute(
            select(PlatformAuditLog)
            .where(PlatformAuditLog.target_tenant_id == tenant.id)
            .order_by(PlatformAuditLog.created_at.desc())
            .limit(25)
        )
    ).scalars().all()
    return {
        **get_entitlement_snapshot(tenant),
        "recent_audit_logs": [
            {
                "id": str(lg.id),
                "actor_email": lg.actor_email,
                "action": lg.action,
                "reason": lg.reason,
                "previous_state": lg.previous_state,
                "new_state": lg.new_state,
                "ip_address": lg.ip_address,
                "created_at": lg.created_at.isoformat(),
            }
            for lg in logs
        ],
    }


@router.put("/admin/tenants/{tenant_id}/entitlements")
async def put_admin_tenant_entitlements(
    tenant_id: uuid.UUID,
    body: PutTenantEntitlementsBody,
    request: Request,
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    tenant = (
        await db.execute(select(Tenant).where(Tenant.id == tenant_id).with_for_update())
    ).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")

    prev_snap = get_entitlement_snapshot(tenant)

    if body.subscription_tier is not None:
        if body.reset_to_tier_defaults or body.subscription_tier != tenant.subscription_tier:
            apply_tier_defaults(tenant, body.subscription_tier)
    elif body.reset_to_tier_defaults:
        apply_tier_defaults(tenant, tenant.subscription_tier)

    if body.subscription_status is not None:
        tenant.subscription_status = body.subscription_status
    if body.billing_currency is not None:
        tenant.billing_currency = body.billing_currency
    if body.clear_custom_monthly_price:
        tenant.custom_monthly_price = None
    elif body.custom_monthly_price is not None:
        tenant.custom_monthly_price = body.custom_monthly_price
    if body.clear_grace_ends_at:
        tenant.grace_ends_at = None
    elif body.grace_ends_at is not None:
        g_dt = body.grace_ends_at
        tenant.grace_ends_at = g_dt.astimezone(timezone.utc).replace(tzinfo=None) if g_dt.tzinfo else g_dt

    if body.quota_overrides is not None:
        merged_q = dict(tenant.quota_overrides or {})
        for k, v in body.quota_overrides.items():
            if k not in _ALLOWED_QUOTA_KEYS:
                raise HTTPException(status_code=422, detail=f"Unsupported quota key: {k}")
            if v is None:
                merged_q.pop(k, None)
            else:
                min_v = 0 if k == "monthly_whatsapp_quota" else 1
                if int(v) < min_v:
                    raise HTTPException(status_code=422, detail=f"{k} override must be >= {min_v}")
                merged_q[k] = int(v)
        tenant.quota_overrides = merged_q

    if body.feature_overrides is not None:
        merged_f = dict(tenant.feature_overrides or {})
        for k, v in body.feature_overrides.items():
            if k not in FEATURE_DESCRIPTIONS:
                raise HTTPException(status_code=422, detail=f"Unsupported feature key: {k}")
            if v is None:
                merged_f.pop(k, None)
            else:
                merged_f[k] = bool(v)
        tenant.feature_overrides = merged_f

    new_snap = get_entitlement_snapshot(tenant)
    audit_entry = log_platform_audit(
        db,
        actor_id=auth.user.id,
        actor_email=auth.user.email,
        target_tenant_id=tenant.id,
        action="TENANT_ENTITLEMENTS_UPDATED",
        reason=body.reason,
        previous_state=prev_snap,
        new_state=new_snap,
        request=request,
    )
    await db.flush()
    await db.commit()
    return {
        "status": "UPDATED",
        "audit_log_id": str(audit_entry.id),
        "entitlements": new_snap,
    }


@router.get("/admin/audit-logs")
async def list_platform_audit_logs(
    tenant_id: Optional[uuid.UUID] = Query(default=None),
    action: Optional[str] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(PlatformAuditLog)
    if tenant_id is not None:
        stmt = stmt.where(PlatformAuditLog.target_tenant_id == tenant_id)
    if action and action.strip():
        stmt = stmt.where(PlatformAuditLog.action == action.strip().upper())
    rows = (await db.execute(stmt.order_by(PlatformAuditLog.created_at.desc()).limit(limit))).scalars().all()
    tids = {r.target_tenant_id for r in rows if r.target_tenant_id}
    tenants_map = (
        {t.id: t for t in (await db.execute(select(Tenant).where(Tenant.id.in_(tids)))).scalars().all()}
        if tids
        else {}
    )
    return {
        "items": [
            {
                "id": str(r.id),
                "actor_id": str(r.actor_id) if r.actor_id else None,
                "actor_email": r.actor_email,
                "target_tenant_id": str(r.target_tenant_id) if r.target_tenant_id else None,
                "target_tenant_slug": tenants_map[r.target_tenant_id].slug if r.target_tenant_id in tenants_map else None,
                "action": r.action,
                "reason": r.reason,
                "previous_state": r.previous_state,
                "new_state": r.new_state,
                "ip_address": r.ip_address,
                "created_at": r.created_at.isoformat(),
            }
            for r in rows
        ]
    }


@router.get("/admin/audit-logs/export.csv")
async def export_platform_audit_logs_csv(
    tenant_id: Optional[uuid.UUID] = Query(default=None),
    auth: AuthContext = Depends(require_roles({UserType.SUPER_ADMIN})),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(PlatformAuditLog)
    if tenant_id is not None:
        stmt = stmt.where(PlatformAuditLog.target_tenant_id == tenant_id)
    rows = (await db.execute(stmt.order_by(PlatformAuditLog.created_at.desc()).limit(1000))).scalars().all()

    def _csv_safe(val: str) -> str:
        s = str(val or "")
        if s.lstrip()[:1] in ("=", "+", "-", "@", "\t", "\r"):
            return "'" + s
        return s

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["id", "created_at", "actor_email", "target_tenant_id", "action", "reason", "ip_address"])
    for r in rows:
        writer.writerow([
            _csv_safe(str(r.id)),
            _csv_safe(r.created_at.isoformat()),
            _csv_safe(r.actor_email or ""),
            _csv_safe(str(r.target_tenant_id) if r.target_tenant_id else ""),
            _csv_safe(r.action),
            _csv_safe(r.reason),
            _csv_safe(r.ip_address or ""),
        ])
    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="platform-audit-logs.csv"'},
    )

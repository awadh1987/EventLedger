import re
import secrets
from datetime import timedelta
from decimal import Decimal
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db
from app.core.security import create_access_token, hash_password
from app.core.validators import (
    SLUG_REGEX,
    validate_email_strict,
    validate_slug_strict,
    validate_strict_phone,
)
from app.models.accounting import AccountingConfig, AccountType, ChartOfAccount, default_normal_balance
from app.models.base import utcnow
from app.models.tenant import PlatformInvoice, RecordLifecycle, SubscriptionStatus, SubscriptionTier, SystemLookup, Tenant, TenantBranding
from app.models.users import StaffProfile, StaffRole, User, UserType
from app.models.venue import CateringMenuItem, Hall, InventoryItem, PricingRule
from app.services.accounting_service import DoubleEntryService
from app.services.availability_service import AvailabilityService
from app.services.comms_service import CommsService
from app.services.entitlement_service import (
    FX_RATES,
    TIER_CATALOG,
    apply_tier_defaults,
    compute_currency_prices,
    convert_usd_amount,
    get_entitlement_snapshot,
)
from app.services.payment_methods_service import PaymentMethodsService
from app.routers.tenant_settings import resolve_branding_tokens

router = APIRouter(prefix="/api/v1/public", tags=["Public & SaaS Onboarding"])

DEFAULT_LOOKUPS = [
    ("EVENT_TYPE", "WEDDING", "حفل زفاف", "Wedding", 1),
    ("EVENT_TYPE", "CONFERENCE", "مؤتمر", "Conference", 2),
    ("EVENT_TYPE", "GALA", "حفل عشاء رسمي", "Gala Dinner", 3),
    ("EVENT_TYPE", "ENGAGEMENT", "حفل خطوبة", "Engagement", 4),
    ("INVENTORY_CATEGORY", "FURNITURE", "أثاث وكراسي", "Furniture", 1),
    ("INVENTORY_CATEGORY", "AV_LIGHTING", "صوتيات وإضاءة", "AV & Lighting", 2),
    ("INVENTORY_CATEGORY", "DECOR", "ديكور وزينة", "Decor", 3),
    ("EXPENSE_CATEGORY", "CATERING", "تكلفة الضيافة", "Catering COGS", 1),
    ("EXPENSE_CATEGORY", "STAFFING", "أجور تشغيلية", "Event Staffing", 2),
    ("EXPENSE_CATEGORY", "DECOR", "تجهيزات وزهور", "Decor & Florals", 3),
    ("PAYMENT_METHOD", "KURAIMI", "بنك الكريمي", "Kuraimi Bank", 1),
    ("PAYMENT_METHOD", "JAIB", "محفظة جيب", "Jaib Wallet", 2),
    ("PAYMENT_METHOD", "JAWALI", "محفظة جوالي", "Jawali Wallet", 3),
    ("PAYMENT_METHOD", "ONECASH", "ون كاش", "OneCash", 4),
    ("PAYMENT_METHOD", "CASH", "نقداً", "Cash", 5),
    ("REFUND_METHOD", "KURAIMI", "حساب الكريمي", "Kuraimi Account", 1),
    ("REFUND_METHOD", "JAIB", "محفظة جيب", "Jaib Wallet", 2),
    ("REFUND_METHOD", "JAWALI", "محفظة جوالي", "Jawali Wallet", 3),
    ("REFUND_METHOD", "ONECASH", "ون كاش", "OneCash", 4),
    ("REFUND_METHOD", "IBAN", "حوالة بنكية IBAN", "Bank Transfer (IBAN)", 5),
    ("GATE_PASS_TYPE", "VIP_PASS", "تصريح كبار الشخصيات", "VIP Pass", 1),
    ("GATE_PASS_TYPE", "GUEST_PASS", "دعوة ضيف", "Guest Pass", 2),
    ("GATE_PASS_TYPE", "VENDOR_PASS", "تصريح مورد", "Vendor Pass", 3),
    ("DEPARTMENT", "KITCHEN", "المطبخ والضيافة", "Kitchen", 1),
    ("DEPARTMENT", "OPS", "التشغيل والقاعات", "Operations", 2),
    ("DEPARTMENT", "FINANCE", "المالية", "Finance", 3),
    ("DEPARTMENT", "SECURITY", "الأمن والبوابات", "Security", 4),
    ("DEPARTMENT", "SALES", "المبيعات", "Sales", 5),
]


async def ensure_tenant_catalog_defaults(db: AsyncSession, tenant_id, currency: str = "YER") -> dict:
    cur = (currency or "YER").strip().upper()
    factor = FX_RATES.get(cur, Decimal("1.00"))

    def _amt(usd_val: str) -> Decimal:
        return (Decimal(usd_val) * factor).quantize(Decimal("0.01"))

    added = {"lookups": 0, "catering": 0, "inventory": 0, "pricing_rules": 0}

    existing_lookups = {
        (r.category, r.code)
        for r in (
            await db.execute(select(SystemLookup).where(SystemLookup.tenant_id == tenant_id))
        ).scalars().all()
    }
    for cat, code, ar, en, order in DEFAULT_LOOKUPS:
        if (cat, code) not in existing_lookups:
            db.add(
                SystemLookup(
                    tenant_id=tenant_id,
                    category=cat,
                    code=code,
                    label_ar=ar,
                    label_en=en,
                    sort_order=order,
                )
            )
            added["lookups"] += 1

    has_catering = (
        await db.execute(select(CateringMenuItem.id).where(CateringMenuItem.tenant_id == tenant_id).limit(1))
    ).scalar_one_or_none()
    if not has_catering:
        catering_defaults = [
            ("البوفيه الملكي اليمني الفاخر", "Royal Yemeni Banquet Buffet", "9.00", "5.00"),
            ("بوفيه المؤتمرات والضيافة التنفيذية", "Executive Coffee & Pastry Buffet", "5.00", "2.60"),
            ("وليمة المندي والمأكولات البحرية الكبرى", "Imperial Mandi & Seafood Feast", "13.00", "7.20"),
        ]
        for ar, en, ppg, cpg in catering_defaults:
            db.add(
                CateringMenuItem(
                    tenant_id=tenant_id,
                    name_ar=ar,
                    name_en=en,
                    price_per_guest=_amt(ppg),
                    cost_per_guest=_amt(cpg),
                    lifecycle=RecordLifecycle.ACTIVE,
                )
            )
            added["catering"] += 1

    has_inventory = (
        await db.execute(select(InventoryItem.id).where(InventoryItem.tenant_id == tenant_id).limit(1))
    ).scalar_one_or_none()
    if not has_inventory:
        inv_defaults = [
            ("كوشة ملكية وتنسيق زهور | Royal Stage & Floral Arch", "DECOR", 4, "240.00"),
            ("شاشة عرض LED 4K | LED 4K Video Wall", "AV_LIGHTING", 6, "190.00"),
            ("نظام صوتيات احترافي وميكروفونات | Concert Audio & Wireless Mics", "AV_LIGHTING", 8, "120.00"),
            ("استقبال السجادة الحمراء وخدمة صف السيارات | Red Carpet & Valet", "DECOR", 10, "90.00"),
            ("طاولة ضيافة إضافية (10 مقاعد) | Extra Banquet Table (10 Seats)", "FURNITURE", 60, "16.00"),
        ]
        for name, cat, stock, price in inv_defaults:
            db.add(
                InventoryItem(
                    tenant_id=tenant_id,
                    name=name,
                    category=cat,
                    total_stock=stock,
                    unit_addon_price=_amt(price),
                    lifecycle=RecordLifecycle.ACTIVE,
                )
            )
            added["inventory"] += 1

    has_rules = (
        await db.execute(select(PricingRule.id).where(PricingRule.tenant_id == tenant_id).limit(1))
    ).scalar_one_or_none()
    if not has_rules:
        db.add(
            PricingRule(
                tenant_id=tenant_id,
                hall_id=None,
                name="تعرفة ذروة نهاية الأسبوع (الخميس والجمعة) / Weekend Peak Rate",
                days_of_week=[4, 5],
                multiplier=Decimal("1.15"),
                is_active=True,
            )
        )
        added["pricing_rules"] += 1

    return added


async def seed_tenant_defaults(db: AsyncSession, tenant_id) -> None:
    default_accounts = [
        ("1010", "الصندوق الرئيسي", "Main Cash Drawer", AccountType.ASSET, True, False),
        ("1020", "البنك والمحافظ الإلكترونية", "Bank & E-Wallets", AccountType.ASSET, True, False),
        ("1100", "ذمم العملاء", "Accounts Receivable", AccountType.ASSET, True, True),
        ("2100", "تأمينات الأضرار المستردة", "Refundable Security Deposits", AccountType.LIABILITY, True, True),
        ("2200", "ضريبة القيمة المضافة المستحقة", "Tax Payable", AccountType.LIABILITY, True, True),
        ("3000", "رأس المال", "Owner's Capital", AccountType.EQUITY, True, False),
        ("3100", "الأرباح المحتجزة", "Retained Earnings", AccountType.EQUITY, True, False),
        ("4000", "إيرادات تأجير القاعات", "Hall Rental Revenue", AccountType.REVENUE, True, False),
        ("4100", "إيرادات الضيافة والبوفيه", "Catering Revenue", AccountType.REVENUE, True, False),
        ("4200", "إيرادات تعويض الأضرار", "Damage Recovery Revenue", AccountType.REVENUE, True, False),
        ("5000", "تكلفة المواد الغذائية والضيافة", "Catering COGS", AccountType.EXPENSE, True, False),
        ("5100", "مصروفات تشغيل الفعاليات", "Event Operating Expenses", AccountType.EXPENSE, True, False),
    ]
    acc_ids = {}
    for code, ar, en, atype, is_sys, is_ctrl in default_accounts:
        acc = ChartOfAccount(
            tenant_id=tenant_id,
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
            tenant_id=tenant_id,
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

    await DoubleEntryService.ensure_fiscal_year_with_periods(db, tenant_id, utcnow().year)
    tenant = (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    currency = tenant.currency if tenant else "YER"
    await ensure_tenant_catalog_defaults(db, tenant_id, currency)
    if tenant:
        await PaymentMethodsService.ensure_tenant_payment_methods(db, tenant)
        await CommsService.ensure_tenant_comm_settings(db, tenant)


REGISTRATION_MODES = {"trial_30d", "paid_permanent"}
PLAN_TIER_TO_ENUM = {
    "starter": SubscriptionTier.BASIC,
    "basic": SubscriptionTier.BASIC,
    "pro": SubscriptionTier.PRO,
    "enterprise": SubscriptionTier.ENTERPRISE,
}
ENUM_TO_PLAN_TIER = {
    SubscriptionTier.BASIC: "starter",
    SubscriptionTier.PRO: "pro",
    SubscriptionTier.ENTERPRISE: "enterprise",
}
ALLOWED_BILLING_CYCLES = {"monthly", "yearly", "annual"}


class TenantRegisterRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    venue_name: str = Field(..., min_length=2, max_length=120)
    slug: str = Field(..., min_length=3, max_length=40)
    owner_name: str = Field(..., min_length=2, max_length=120)
    owner_phone: str = Field(..., min_length=7, max_length=32)
    owner_email: Optional[str] = Field(default=None, max_length=160)
    owner_password: str = Field(default="VenueOwner@2026", min_length=8, max_length=128)
    currency: str = Field(default="YER", max_length=10)
    subscription_tier: SubscriptionTier = Field(default=SubscriptionTier.PRO)
    preferred_lang: str = Field(default="ar", max_length=10)
    selected_platform_payment_method: Optional[str] = Field(default=None, max_length=60)
    payment_transfer_reference: Optional[str] = Field(default=None, max_length=120)
    billing_currency: Optional[str] = Field(default=None, max_length=10)
    registration_mode: Optional[str] = Field(default=None, max_length=32)
    plan_tier: Optional[str] = Field(default=None, max_length=32)
    billing_cycle: Optional[str] = Field(default=None, max_length=32)
    default_currency: Optional[str] = Field(default=None, max_length=10)
    payment_method: Optional[str] = Field(default=None, max_length=60)
    payment_reference: Optional[str] = Field(
        default=None,
        validation_alias=AliasChoices("payment_reference", "transfer_reference"),
        max_length=120,
    )
    payment_amount: Optional[float] = Field(
        default=None,
        validation_alias=AliasChoices("payment_amount", "amount"),
        ge=0,
    )

    @field_validator("venue_name", "owner_name")
    @classmethod
    def _clean_names(cls, v: str) -> str:
        s = v.strip()
        if len(s) < 2 or len(s) > 120:
            raise ValueError("الاسم يجب أن يكون بين 2 و 120 حرفاً | Name must be 2–120 characters")
        return s

    @field_validator("slug")
    @classmethod
    def _check_slug(cls, v: str) -> str:
        return validate_slug_strict(v)

    @field_validator("owner_phone")
    @classmethod
    def _check_owner_phone(cls, v: str) -> str:
        return validate_strict_phone(v)

    @field_validator("owner_email")
    @classmethod
    def _check_owner_email(cls, v: Optional[str]) -> Optional[str]:
        return validate_email_strict(v)


@router.get("/platform/payment-methods")
async def list_public_platform_payment_methods(db: AsyncSession = Depends(get_db)):
    methods = await PaymentMethodsService.ensure_platform_payment_methods(db)
    await db.commit()
    return {
        "methods": [PaymentMethodsService.serialize_platform_method(m) for m in methods if m.is_active],
        "billing_note_ar": "يرجى اختيار وسيلة السداد المناسبة لمنصة إيفنت ليدجر وإدخال رقم الحوالة لتسريع التفعيل.",
        "billing_note_en": "Select an EventLedger platform payment account and provide your transfer reference to activate your subscription.",
    }


@router.get("/plans")
async def list_plans(currency: str = Query(default="USD")):
    cur = (currency or "USD").strip().upper()
    if cur not in FX_RATES:
        cur = "USD"
    plans = []
    for tier_enum in (SubscriptionTier.BASIC, SubscriptionTier.PRO, SubscriptionTier.ENTERPRISE):
        spec = TIER_CATALOG[tier_enum]
        usd = spec["price_monthly_usd"]
        plans.append(
            {
                "tier": tier_enum.value,
                "name_ar": spec["name_ar"],
                "name_en": spec["name_en"],
                "price_monthly_usd": float(usd),
                "billing_currency": cur,
                "price_monthly": float(convert_usd_amount(usd, cur)),
                "prices": compute_currency_prices(usd),
                "max_halls": spec["max_halls"],
                "max_staff": spec["max_staff_users"],
                "max_staff_users": spec["max_staff_users"],
                "max_monthly_bookings": spec["max_monthly_bookings"],
                "monthly_whatsapp_quota": spec["monthly_whatsapp_quota"],
                "features": dict(spec["features"]),
                "features_ar": list(spec["highlights_ar"]),
                "features_en": list(spec["highlights_en"]),
            }
        )
    return plans


@router.get("/tenants/check-slug")
async def check_slug(slug: str = Query(..., min_length=2, max_length=40), db: AsyncSession = Depends(get_db)):
    clean_slug = slug.lower().strip()
    reserved = {"www", "admin", "api", "app", "mail", "static"}
    if len(clean_slug) < 3 or not SLUG_REGEX.fullmatch(clean_slug) or clean_slug in reserved:
        return {"slug": clean_slug, "available": False}
    exists = (await db.execute(select(Tenant.id).where(Tenant.slug == clean_slug))).scalar_one_or_none()
    return {"slug": clean_slug, "available": exists is None}


@router.post("/tenants/register")
async def register_tenant(payload: TenantRegisterRequest, db: AsyncSession = Depends(get_db)):
    clean_slug = re.sub(r"[^a-z0-9-]", "", payload.slug.lower().strip())
    if len(clean_slug) < 3 or clean_slug in {"www", "admin", "api", "app", "mail", "static"}:
        raise HTTPException(status_code=400, detail="Invalid or reserved subdomain slug")

    if (await db.execute(select(Tenant).where(Tenant.slug == clean_slug))).scalar_one_or_none():
        raise HTTPException(status_code=409, detail="Subdomain slug is already taken")

    raw_mode = (payload.registration_mode or "").strip().lower()
    if raw_mode and raw_mode not in REGISTRATION_MODES:
        raise HTTPException(
            status_code=422,
            detail="Invalid registration_mode; expected 'trial_30d' or 'paid_permanent'",
        )
    registration_mode = raw_mode or "trial_30d"

    if payload.plan_tier is not None and payload.plan_tier.strip():
        tier_key = payload.plan_tier.strip().lower()
        if tier_key not in PLAN_TIER_TO_ENUM:
            raise HTTPException(
                status_code=422,
                detail="Invalid plan_tier; expected 'starter', 'basic', 'pro', or 'enterprise'",
            )
        resolved_tier = PLAN_TIER_TO_ENUM[tier_key]
    else:
        resolved_tier = payload.subscription_tier

    raw_cycle = (payload.billing_cycle or "").strip().lower()
    if raw_cycle and raw_cycle not in ALLOWED_BILLING_CYCLES:
        raise HTTPException(
            status_code=422,
            detail="Invalid billing_cycle; expected 'monthly', 'yearly', or 'annual'",
        )
    resolved_cycle = "yearly" if raw_cycle in {"yearly", "annual"} else "monthly"

    bill_curr = (payload.default_currency or payload.billing_currency or payload.currency or "USD").strip().upper()
    if bill_curr not in FX_RATES:
        bill_curr = "USD"
    tenant_currency = (payload.default_currency or payload.currency or "YER").strip().upper()

    tier_usd = TIER_CATALOG[resolved_tier]["price_monthly_usd"]
    cycle_usd = tier_usd * Decimal("10") if resolved_cycle == "yearly" else tier_usd
    bill_amount = convert_usd_amount(cycle_usd, bill_curr)
    if payload.payment_amount is not None and payload.payment_amount > 0:
        bill_amount = Decimal(str(payload.payment_amount)).quantize(Decimal("0.01"))

    now = utcnow()
    ref_clean = (payload.payment_reference or payload.payment_transfer_reference or "").strip()[:120] or None
    pm_raw = (payload.payment_method or payload.selected_platform_payment_method or "").strip()
    pm_clean = pm_raw.upper()[:60] or None

    is_trial = registration_mode == "trial_30d"
    trial_started_at = now if is_trial else None
    trial_ends_at = (now + timedelta(days=30)) if is_trial else None
    trial_used_at = now if is_trial else None

    tenant = Tenant(
        name=payload.venue_name,
        slug=clean_slug,
        currency=tenant_currency,
        billing_currency=bill_curr,
        subscription_tier=resolved_tier,
        selected_plan=resolved_tier.value,
        subscription_status=SubscriptionStatus.TRIAL if is_trial else SubscriptionStatus.ACTIVE,
        trial_started_at=trial_started_at,
        trial_ends_at=trial_ends_at,
        trial_used_at=trial_used_at,
        suspended_at=None,
        suspension_reason=None,
        public_agenda_enabled=True,
        public_agenda_requires_approval=True,
        settings={
            "cateringLockHours": 72,
            "floorPlanLockHours": 24,
            "holdExpiryHours": 12,
            "hold_policy": {
                "holds_enabled": True,
                "hold_window_hours": 12,
                "max_active_holds_per_client": 3,
                "max_active_holds_per_phone": 3,
                "max_holds_per_ip_per_day": 15,
                "require_phone_otp": False,
                "require_transfer_reference": False,
                "min_deposit_percent": 50.0,
                "auto_release_enabled": True,
            },
            "public_agenda": {
                "public_agenda_enabled": True,
                "public_agenda_requires_approval": True,
            },
            "defaultSecurityDeposit": 100000,
        },
    )
    apply_tier_defaults(tenant, resolved_tier, sync_settings=True)
    db.add(tenant)
    await db.flush()
    db.add(TenantBranding(tenant_id=tenant.id))

    await seed_tenant_defaults(db, tenant.id)

    owner = User(
        tenant_id=tenant.id,
        user_type=UserType.INTERNAL_STAFF,
        email=payload.owner_email.lower().strip() if payload.owner_email else None,
        phone=payload.owner_phone.strip(),
        password_hash=hash_password(payload.owner_password),
        full_name=payload.owner_name,
        preferred_lang=payload.preferred_lang,
    )
    db.add(owner)
    await db.flush()
    db.add(
        StaffProfile(
            user_id=owner.id,
            role=StaffRole.OWNER,
            department="MANAGEMENT",
            max_discount_percent=Decimal("100.00"),
        )
    )

    inv_cycle = "YEARLY" if resolved_cycle == "yearly" else "MONTHLY"
    if is_trial:
        legacy_payment_supplied = (
            payload.registration_mode is None
            and (payload.payment_transfer_reference is not None or payload.selected_platform_payment_method is not None)
        )
        resolved_billing_status = "trial"
        if legacy_payment_supplied:
            plat_inv = PlatformInvoice(
                tenant_id=tenant.id,
                invoice_number=f"SUB-{now.year}-{secrets.randbelow(9000) + 1000}",
                subscription_tier=resolved_tier.value,
                billing_cycle=inv_cycle,
                amount=bill_amount,
                currency=bill_curr,
                status="UNDER_REVIEW" if ref_clean else "ISSUED",
                payment_method_code=pm_clean,
                transfer_reference=ref_clean,
                issued_at=now,
                due_date=now + timedelta(days=7),
            )
        else:
            plat_inv = PlatformInvoice(
                tenant_id=tenant.id,
                invoice_number=f"SUB-{now.year}-{secrets.randbelow(9000) + 1000}",
                subscription_tier=resolved_tier.value,
                billing_cycle="MONTHLY",
                amount=Decimal("0.00"),
                currency=bill_curr,
                status="TRIAL_FREE",
                payment_method_code=None,
                transfer_reference=None,
                notes="30-day free trial registration",
                issued_at=now,
                due_date=trial_ends_at,
            )
    else:
        resolved_billing_status = "paid_pending_verification" if ref_clean else "active"
        pm_final = pm_clean or "KURAIMI"
        plat_inv = PlatformInvoice(
            tenant_id=tenant.id,
            invoice_number=f"SUB-{now.year}-{secrets.randbelow(9000) + 1000}",
            subscription_tier=resolved_tier.value,
            billing_cycle=inv_cycle,
            amount=bill_amount,
            currency=bill_curr,
            status="UNDER_REVIEW" if ref_clean else "PAID",
            payment_method_code=pm_final,
            transfer_reference=ref_clean,
            notes=f"Direct permanent registration ({resolved_tier.value}/{resolved_cycle})",
            issued_at=now,
            due_date=now + timedelta(days=365 if resolved_cycle == "yearly" else 30),
            paid_at=None if ref_clean else now,
        )
    db.add(plat_inv)
    await db.flush()
    await CommsService.send_tenant_onboarded_notifications(db, tenant, owner, plat_inv)
    await db.commit()

    token = create_access_token(owner.id, tenant.id, UserType.INTERNAL_STAFF, StaffRole.OWNER)
    root_domain = settings.ROOT_DOMAIN.split(":")[0]
    return {
        "tenant_id": str(tenant.id),
        "slug": tenant.slug,
        "workspace_url": f"https://{tenant.slug}.{root_domain}",
        "owner_id": str(owner.id),
        "access_token": token,
        "registration_mode": registration_mode,
        "plan_tier": ENUM_TO_PLAN_TIER[resolved_tier],
        "subscription_tier": resolved_tier.value,
        "billing_cycle": resolved_cycle,
        "billing_status": resolved_billing_status,
        "trial_ends_at": tenant.trial_ends_at.isoformat() if tenant.trial_ends_at else None,
        "default_currency": bill_curr,
        "payment_method": (plat_inv.payment_method_code or "none").lower(),
        "payment_reference": plat_inv.transfer_reference,
        "platform_invoice": {
            "id": str(plat_inv.id),
            "invoice_number": plat_inv.invoice_number,
            "subscription_tier": plat_inv.subscription_tier,
            "billing_cycle": plat_inv.billing_cycle,
            "amount": float(plat_inv.amount),
            "currency": plat_inv.currency,
            "status": plat_inv.status,
            "payment_method_code": plat_inv.payment_method_code,
            "transfer_reference": plat_inv.transfer_reference,
        },
        "user": {
            "id": str(owner.id),
            "tenant_id": str(tenant.id),
            "full_name": owner.full_name,
            "email": owner.email,
            "phone": owner.phone,
            "user_type": owner.user_type.value,
            "staff_role": StaffRole.OWNER.value,
            "preferred_lang": owner.preferred_lang,
            "is_2fa_enabled": owner.is_2fa_enabled,
        },
    }


@router.get("/tenant")
async def get_public_tenant(request: Request, db: AsyncSession = Depends(get_db)):
    tenant = getattr(request.state, "tenant", None)
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")

    branding = (
        await db.execute(select(TenantBranding).where(TenantBranding.tenant_id == tenant.id))
    ).scalar_one_or_none()
    tokens = resolve_branding_tokens(tenant.settings)
    profile_media = dict((tenant.settings or {}).get("profile_media") or {})
    return {
        "id": str(tenant.id),
        "name": tenant.name,
        "slug": tenant.slug,
        "currency": tenant.currency,
        "tax_rate": float(tenant.tax_rate),
        "subscription_tier": tenant.subscription_tier.value,
        "branding": {
            "primary_color": branding.primary_color if branding else "#D4AF37",
            "accent_color": branding.accent_color if branding else "#0F172A",
            "spotlight_color": branding.spotlight_color if branding else "rgba(212, 175, 55, 0.18)",
            "default_theme": branding.default_theme if branding else "SYSTEM",
            "enable_spotlight": branding.enable_spotlight if branding else True,
            "owner_avatar_url": profile_media.get("owner_avatar_url"),
            "logo_light_url": branding.logo_light_url if branding else None,
            "logo_dark_url": branding.logo_dark_url if branding else None,
            "favicon_url": branding.favicon_url if branding else None,
            "theme_preset": tokens["theme_preset"],
            "tokens": tokens,
        },
    }


@router.get("/halls")
async def list_public_halls(request: Request, db: AsyncSession = Depends(get_db)):
    tenant = getattr(request.state, "tenant", None)
    if not tenant:
        raise HTTPException(status_code=400, detail="Tenant context required")
    halls = (
        await db.execute(
            select(Hall).where(Hall.tenant_id == tenant.id, Hall.lifecycle == RecordLifecycle.ACTIVE)
        )
    ).scalars().all()
    return [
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
        }
        for h in halls
    ]

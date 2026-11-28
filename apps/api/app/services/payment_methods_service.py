import re
import uuid
from typing import Optional

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.base import RecordLifecycle
from app.models.tenant import (
    PlatformPaymentMethod,
    SystemLookup,
    Tenant,
    TenantPaymentMethod,
)

LEGACY_CODE_ALIAS = {
    "KURAIMI": "KURAIMI_BANK",
    "JAIB": "JAIB_WALLET",
    "JAWALI": "JAWALI_WALLET",
    "ONECASH": "ONECASH_WALLET",
}


class PaymentMethodsService:
    @staticmethod
    def normalize_method_code(raw: str) -> str:
        clean = re.sub(r"[^A-Z0-9_]+", "_", (raw or "").strip().upper()).strip("_")
        if len(clean) < 2:
            raise HTTPException(status_code=400, detail="Payment method code must have at least 2 characters")
        return clean[:60]

    @staticmethod
    def _default_tenant_method_defs(tenant: Tenant) -> list[dict]:
        holder = tenant.name
        return [
            {
                "code": "KURAIMI_BANK",
                "provider_type": "BANK_ACCOUNT",
                "label_ar": "بنك الكريمي للتمويل الأصغر",
                "label_en": "Kuraimi Bank",
                "account_holder_name": holder,
                "account_number": "301234567",
                "iban": None,
                "merchant_code": None,
                "currency": tenant.currency,
                "instructions_ar": "يرجى التحويل إلى رقم حساب المنشأة وإرسال إشعار الإيداع مع رقم الحجز.",
                "instructions_en": "Transfer to the venue account number and upload the deposit slip with your booking code.",
                "supports_booking_payment": True,
                "supports_refund": True,
                "is_active": True,
                "sort_order": 1,
            },
            {
                "code": "JAIB_WALLET",
                "provider_type": "DIGITAL_WALLET",
                "label_ar": "محفظة جيب",
                "label_en": "Jaib Wallet",
                "account_holder_name": holder,
                "account_number": "770000001",
                "iban": None,
                "merchant_code": "M-JAIB-01",
                "currency": tenant.currency,
                "instructions_ar": "حوّل عبر محفظة جيب أو نقطة التاجر وأرفق لقطة شاشة لإيصال التحويل.",
                "instructions_en": "Pay via Jaib Wallet transfer or merchant code and attach the transaction screenshot.",
                "supports_booking_payment": True,
                "supports_refund": True,
                "is_active": True,
                "sort_order": 2,
            },
            {
                "code": "JAWALI_WALLET",
                "provider_type": "DIGITAL_WALLET",
                "label_ar": "محفظة جوالي",
                "label_en": "Jawali Wallet",
                "account_holder_name": holder,
                "account_number": "770000002",
                "iban": None,
                "merchant_code": None,
                "currency": tenant.currency,
                "instructions_ar": "قم بالتحويل إلى رقم محفظة جوالي المعتمد وأدخل رقم الحوالة.",
                "instructions_en": "Send payment to the verified Jawali wallet number and enter the transfer reference.",
                "supports_booking_payment": True,
                "supports_refund": True,
                "is_active": True,
                "sort_order": 3,
            },
            {
                "code": "ONECASH_WALLET",
                "provider_type": "DIGITAL_WALLET",
                "label_ar": "محفظة ون كاش",
                "label_en": "OneCash Wallet",
                "account_holder_name": holder,
                "account_number": "770000003",
                "iban": None,
                "merchant_code": None,
                "currency": tenant.currency,
                "instructions_ar": "ادفع عبر تطبيق ون كاش وأرفق رقم العملية.",
                "instructions_en": "Pay through the OneCash mobile app and attach the transaction reference.",
                "supports_booking_payment": True,
                "supports_refund": True,
                "is_active": True,
                "sort_order": 4,
            },
            {
                "code": "CASH",
                "provider_type": "CASH",
                "label_ar": "دفع نقدي في صندوق المنشأة",
                "label_en": "Cash at Venue Finance Desk",
                "account_holder_name": holder,
                "account_number": "FINANCE-DESK",
                "iban": None,
                "merchant_code": None,
                "currency": tenant.currency,
                "instructions_ar": "يسلّم المبلغ نقداً لدى صندوق المحاسبة بالمنشأة مع استلام سند قبض رسمي.",
                "instructions_en": "Pay cash directly at the venue finance office and obtain an official receipt.",
                "supports_booking_payment": True,
                "supports_refund": True,
                "is_active": True,
                "sort_order": 5,
            },
        ]

    @staticmethod
    def serialize_tenant_method(m: TenantPaymentMethod, fallback_holder: str = "") -> dict:
        display_account = m.account_number or m.iban or m.merchant_code or ""
        holder = m.account_holder_name or fallback_holder
        return {
            "id": str(m.id),
            "tenant_id": str(m.tenant_id),
            "code": m.code,
            "method": m.code,
            "provider_type": m.provider_type,
            "label_ar": m.label_ar,
            "label_en": m.label_en,
            "labelAr": m.label_ar,
            "labelEn": m.label_en,
            "account_holder_name": holder,
            "account_name": holder,
            "account_number": display_account,
            "account": display_account,
            "iban": m.iban,
            "merchant_code": m.merchant_code,
            "currency": m.currency,
            "instructions_ar": m.instructions_ar,
            "instructions_en": m.instructions_en,
            "supports_booking_payment": bool(m.supports_booking_payment),
            "supports_refund": bool(m.supports_refund),
            "is_active": bool(m.is_active),
            "sort_order": int(m.sort_order or 0),
        }

    @staticmethod
    async def sync_tenant_lookups_and_cache(
        db: AsyncSession, tenant: Tenant, methods: Optional[list[TenantPaymentMethod]] = None
    ) -> list[TenantPaymentMethod]:
        if methods is None:
            methods = (
                await db.execute(
                    select(TenantPaymentMethod)
                    .where(TenantPaymentMethod.tenant_id == tenant.id)
                    .order_by(TenantPaymentMethod.sort_order.asc(), TenantPaymentMethod.created_at.asc())
                )
            ).scalars().all()

        serialized_booking = [
            PaymentMethodsService.serialize_tenant_method(m, tenant.name)
            for m in methods
            if m.is_active and m.supports_booking_payment
        ]
        serialized_all_active = [
            PaymentMethodsService.serialize_tenant_method(m, tenant.name) for m in methods if m.is_active
        ]
        tenant.payment_accounts = serialized_booking
        tenant.settings = {**(tenant.settings or {}), "paymentAccounts": serialized_all_active}

        existing_lookups = {
            (row.category, row.code): row
            for row in (
                await db.execute(
                    select(SystemLookup).where(
                        SystemLookup.tenant_id == tenant.id,
                        SystemLookup.category.in_(["PAYMENT_METHOD", "REFUND_METHOD"]),
                    )
                )
            ).scalars().all()
        }

        for m in methods:
            for category, enabled in (
                ("PAYMENT_METHOD", m.is_active and m.supports_booking_payment),
                ("REFUND_METHOD", m.is_active and m.supports_refund),
            ):
                target_lifecycle = RecordLifecycle.ACTIVE if enabled else RecordLifecycle.ARCHIVED
                lk = existing_lookups.get((category, m.code))
                if lk:
                    lk.label_ar = m.label_ar
                    lk.label_en = m.label_en
                    lk.sort_order = m.sort_order
                    lk.lifecycle = target_lifecycle
                else:
                    row = SystemLookup(
                        tenant_id=tenant.id,
                        category=category,
                        code=m.code,
                        label_ar=m.label_ar,
                        label_en=m.label_en,
                        sort_order=m.sort_order,
                        lifecycle=target_lifecycle,
                    )
                    db.add(row)
                    existing_lookups[(category, m.code)] = row

        return methods

    @staticmethod
    async def ensure_tenant_payment_methods(db: AsyncSession, tenant: Tenant) -> list[TenantPaymentMethod]:
        rows = (
            await db.execute(
                select(TenantPaymentMethod)
                .where(TenantPaymentMethod.tenant_id == tenant.id)
                .order_by(TenantPaymentMethod.sort_order.asc(), TenantPaymentMethod.created_at.asc())
            )
        ).scalars().all()
        if rows:
            return rows

        seed_items: list[dict] = []
        raw_legacy = tenant.payment_accounts or (tenant.settings or {}).get("paymentAccounts") or []
        seen_codes: set[str] = set()
        if isinstance(raw_legacy, list) and len(raw_legacy) > 0:
            for idx, item in enumerate(raw_legacy, start=1):
                if not isinstance(item, dict):
                    continue
                raw_code = str(item.get("code") or item.get("method") or "").strip().upper()
                if not raw_code:
                    continue
                code = LEGACY_CODE_ALIAS.get(raw_code, raw_code)[:60]
                if code in seen_codes:
                    continue
                seen_codes.add(code)
                is_wallet = "WALLET" in code or code in {"JAIB", "JAWALI", "ONECASH"}
                ptype = "CASH" if code == "CASH" else ("DIGITAL_WALLET" if is_wallet else "BANK_ACCOUNT")
                seed_items.append(
                    {
                        "code": code,
                        "provider_type": str(item.get("provider_type") or ptype),
                        "label_ar": str(item.get("label_ar") or item.get("labelAr") or code),
                        "label_en": str(item.get("label_en") or item.get("labelEn") or code),
                        "account_holder_name": str(
                            item.get("account_holder_name") or item.get("account_name") or tenant.name
                        ),
                        "account_number": str(item.get("account_number") or item.get("account") or ""),
                        "iban": item.get("iban"),
                        "merchant_code": item.get("merchant_code"),
                        "currency": item.get("currency") or tenant.currency,
                        "instructions_ar": item.get("instructions_ar"),
                        "instructions_en": item.get("instructions_en"),
                        "supports_booking_payment": bool(item.get("supports_booking_payment", True)),
                        "supports_refund": bool(item.get("supports_refund", True)),
                        "is_active": bool(item.get("is_active", True)),
                        "sort_order": int(item.get("sort_order") or idx),
                    }
                )
        if not seed_items:
            seed_items = PaymentMethodsService._default_tenant_method_defs(tenant)

        created: list[TenantPaymentMethod] = []
        for d in seed_items:
            obj = TenantPaymentMethod(tenant_id=tenant.id, **d)
            db.add(obj)
            created.append(obj)
        await db.flush()
        await PaymentMethodsService.sync_tenant_lookups_and_cache(db, tenant, created)
        return created

    @staticmethod
    def serialize_platform_method(m: PlatformPaymentMethod) -> dict:
        display_account = m.account_number or m.iban or m.merchant_code or ""
        return {
            "id": str(m.id),
            "code": m.code,
            "provider_type": m.provider_type,
            "label_ar": m.label_ar,
            "label_en": m.label_en,
            "labelAr": m.label_ar,
            "labelEn": m.label_en,
            "account_holder_name": m.account_holder_name or "EventLedger Platform",
            "account_number": display_account,
            "account": display_account,
            "iban": m.iban,
            "merchant_code": m.merchant_code,
            "currency": m.currency,
            "instructions_ar": m.instructions_ar,
            "instructions_en": m.instructions_en,
            "is_active": bool(m.is_active),
            "sort_order": int(m.sort_order or 0),
        }

    @staticmethod
    async def ensure_platform_payment_methods(db: AsyncSession) -> list[PlatformPaymentMethod]:
        rows = (
            await db.execute(
                select(PlatformPaymentMethod).order_by(
                    PlatformPaymentMethod.sort_order.asc(), PlatformPaymentMethod.created_at.asc()
                )
            )
        ).scalars().all()
        if rows:
            return rows

        defaults = [
            PlatformPaymentMethod(
                code="EL_KURAIMI_BANK",
                provider_type="BANK_ACCOUNT",
                label_ar="بنك الكريمي — حساب اشتراكات إيفنت ليدجر",
                label_en="Kuraimi Bank — EventLedger SaaS Account",
                account_holder_name="EventLedger Platform Services",
                account_number="309988776",
                iban="YE00KRM000309988776",
                currency="YER",
                instructions_ar="حوّل قيمة الباقة السنوية أو الشهرية وأرفق رقم الحوالة ليتم تفعيل اشتراك منشأتك فوراً.",
                instructions_en="Transfer the subscription fee and enter the transfer reference for instant SaaS verification.",
                is_active=True,
                sort_order=1,
            ),
            PlatformPaymentMethod(
                code="EL_JAIB_WALLET",
                provider_type="DIGITAL_WALLET",
                label_ar="محفظة جيب — التاجر الرسمي للمنصة",
                label_en="Jaib Wallet — EventLedger Merchant",
                account_holder_name="EventLedger Platform Services",
                account_number="777100200",
                merchant_code="EL-JAIB-900",
                currency="YER",
                instructions_ar="ادفع عبر نقطة التاجر EL-JAIB-900 في محفظة جيب أو حوّل مباشرة لرقم المحفظة.",
                instructions_en="Pay via Jaib merchant code EL-JAIB-900 or transfer to the wallet number.",
                is_active=True,
                sort_order=2,
            ),
            PlatformPaymentMethod(
                code="EL_JAWALI_WALLET",
                provider_type="DIGITAL_WALLET",
                label_ar="محفظة جوالي — تحصيل إيفنت ليدجر",
                label_en="Jawali Wallet — EventLedger Billing",
                account_holder_name="EventLedger Platform Services",
                account_number="777100300",
                merchant_code="EL-JAWALI-901",
                currency="YER",
                instructions_ar="استخدم خدمة سداد جوالي مع ذكر معرف المنشأة (Slug) في وصف العملية.",
                instructions_en="Send via Jawali and include your venue slug in the transfer description.",
                is_active=True,
                sort_order=3,
            ),
            PlatformPaymentMethod(
                code="EL_INTL_IBAN",
                provider_type="BANK_ACCOUNT",
                label_ar="حوالة بنكية دولية (USD / SAR IBAN)",
                label_en="International Wire / IBAN (USD / SAR)",
                account_holder_name="EventLedger Enterprise Technologies",
                account_number="440011223344",
                iban="SA4480000440011223344556",
                currency="USD",
                instructions_ar="للمنشآت بالريال السعودي أو الدولار؛ أدرج رقم فاتورة المنصة في مرجع الحوالة.",
                instructions_en="For SAR/USD subscribers; include your EventLedger platform invoice number in the wire reference.",
                is_active=True,
                sort_order=4,
            ),
        ]
        db.add_all(defaults)
        await db.flush()
        return defaults

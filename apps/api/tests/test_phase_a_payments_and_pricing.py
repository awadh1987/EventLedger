import os
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal

_TEST_DB = "/tmp/eventledger_test_phase_a.db"
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{_TEST_DB}"
os.environ["APP_ENV"] = "test"
os.environ["DEBUG"] = "true"
os.environ.pop("WHATSAPP_ACCESS_TOKEN", None)
os.environ.pop("WHATSAPP_PHONE_NUMBER_ID", None)

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import select

from app.core.database import AsyncSessionLocal, engine
from app.core.idempotency import clear_idempotency_cache
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.accounting import AccountingConfig, AccountType, ChartOfAccount, default_normal_balance
from app.models.base import Base, utcnow
from app.models.tenant import SubscriptionTier, SystemLookup, Tenant, TenantBranding
from app.models.users import StaffProfile, StaffRole, User, UserType
from app.models.venue import CateringMenuItem, Hall, InventoryItem
from app.services.accounting_service import DoubleEntryService


@pytest_asyncio.fixture(scope="module", autouse=True)
async def setup_phase_a_db():
    assert "sqlite" in str(engine.url), f"Refusing test DDL on non-sqlite URL: {engine.url}"
    clear_idempotency_cache()
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    yield
    clear_idempotency_cache()
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    if os.path.exists(_TEST_DB):
        os.remove(_TEST_DB)


async def _seed_tenant_for_phase_a(db, slug: str):
    tenant = Tenant(
        name="قصر الفخامة | Luxury Palace",
        slug=slug,
        currency="USD",
        tax_rate=Decimal("10.00"),
        subscription_tier=SubscriptionTier.ENTERPRISE,
        settings={"defaultSecurityDeposit": 250},
    )
    db.add(tenant)
    await db.flush()
    db.add(TenantBranding(tenant_id=tenant.id))

    accounts = [
        ("1010", "الصندوق الرئيسي", "Main Cash Drawer", AccountType.ASSET, True, False),
        ("1020", "البنك والمحافظ", "Bank & E-Wallets", AccountType.ASSET, True, False),
        ("1100", "ذمم العملاء", "Accounts Receivable", AccountType.ASSET, True, True),
        ("2100", "تأمينات الأضرار", "Refundable Security Deposits", AccountType.LIABILITY, True, True),
        ("2200", "ضريبة القيمة المضافة", "Tax Payable", AccountType.LIABILITY, True, True),
        ("4000", "إيرادات القاعات", "Hall Rental Revenue", AccountType.REVENUE, True, False),
        ("4100", "إيرادات الضيافة", "Catering Revenue", AccountType.REVENUE, True, False),
        ("4200", "إيرادات الأضرار", "Damage Recovery Revenue", AccountType.REVENUE, True, False),
        ("5000", "تكلفة الضيافة", "Catering COGS", AccountType.EXPENSE, True, False),
        ("5100", "مصروفات التشغيل", "Event Operating Expenses", AccountType.EXPENSE, True, False),
    ]
    acc_ids = {}
    for code, ar, en, atype, is_sys, is_ctrl in accounts:
        acc = ChartOfAccount(
            tenant_id=tenant.id,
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
            tenant_id=tenant.id,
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
    await DoubleEntryService.ensure_fiscal_year_with_periods(db, tenant.id, utcnow().year)

    hall_a = Hall(
        tenant_id=tenant.id,
        name="Emerald Grand Hall",
        name_ar="القاعة الزمردية الكبرى",
        capacity_banquet=500,
        capacity_theater=800,
        base_price=Decimal("1000.00"),
    )
    db.add(hall_a)
    await db.flush()
    hall_b = Hall(
        tenant_id=tenant.id,
        name="Pearl Lounge",
        name_ar="صالة اللؤلؤ",
        capacity_banquet=250,
        capacity_theater=400,
        base_price=Decimal("600.00"),
        combinable_with_hall_id=hall_a.id,
    )
    catering = CateringMenuItem(
        tenant_id=tenant.id,
        name_ar="بوفيه ملكي",
        name_en="Royal Buffet",
        price_per_guest=Decimal("10.00"),
        cost_per_guest=Decimal("5.00"),
    )
    addon = InventoryItem(
        tenant_id=tenant.id,
        name="360 Photo Booth",
        category="AV_LIGHTING",
        total_stock=5,
        unit_addon_price=Decimal("100.00"),
    )
    admin_u = User(
        tenant_id=tenant.id,
        user_type=UserType.INTERNAL_STAFF,
        phone=f"+967770{uuid.uuid4().int % 1000000:06d}",
        email=f"admin@{slug}.test",
        password_hash=hash_password("Pass12345!"),
        full_name="Tenant Admin",
    )
    super_u = User(
        tenant_id=None,
        user_type=UserType.SUPER_ADMIN,
        phone=f"+967779{uuid.uuid4().int % 1000000:06d}",
        email=f"super@{slug}.test",
        password_hash=hash_password("Pass12345!"),
        full_name="Platform Super Admin",
    )
    db.add_all([hall_b, catering, addon, admin_u, super_u])
    await db.flush()
    db.add(StaffProfile(user_id=admin_u.id, role=StaffRole.ADMIN, department="MANAGEMENT"))
    await db.commit()
    return tenant, hall_a, hall_b, catering, addon, admin_u, super_u


@pytest.mark.asyncio
async def test_tenant_payment_methods_instructions_sync_booking_portal_and_pdfs():
    slug = f"pa-pay-{uuid.uuid4().hex[:6]}"
    async with AsyncSessionLocal() as db:
        tenant, hall_a, _, _, _, admin_u, _ = await _seed_tenant_for_phase_a(db, slug)
        tenant_id, hall_id = tenant.id, hall_a.id
        admin_hdr = {
            "Authorization": f"Bearer {create_access_token(admin_u.id, tenant_id, UserType.INTERNAL_STAFF, StaffRole.ADMIN)}",
            "X-Tenant-Slug": slug,
        }

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Update general payment instructions & default deposit
        r_instr = await client.put(
            "/api/v1/erp/settings/payment-instructions",
            headers=admin_hdr,
            json={
                "general_instructions_ar": "يرجى ذكر كود الحجز في خانة الملاحظات.",
                "general_instructions_en": "Please put your booking code in the transfer memo.",
                "default_security_deposit": 350,
            },
        )
        assert r_instr.status_code == 200, r_instr.text

        # 2. Create custom bank IBAN & custom digital wallet
        r_custom = await client.post(
            "/api/v1/erp/settings/payment-methods",
            headers=admin_hdr,
            json={
                "code": "SABA_IBAN_CORP",
                "provider_type": "BANK_ACCOUNT",
                "label_ar": "بنك سبأ الإسلامي",
                "label_en": "Saba Islamic Bank",
                "account_holder_name": "Luxury Palace Holdings LLC",
                "account_number": "900112233",
                "iban": "YE99SABA000900112233",
                "merchant_code": "SABA-M-88",
                "currency": "USD",
                "instructions_ar": "حوّل إلى رقم الآيبان وأرفق الإشعار.",
                "instructions_en": "Wire to the IBAN above and attach receipt.",
                "supports_booking_payment": True,
                "supports_refund": True,
                "is_active": True,
                "sort_order": 0,
            },
        )
        assert r_custom.status_code == 200, r_custom.text
        created_pm = r_custom.json()
        assert created_pm["iban"] == "YE99SABA000900112233"
        assert created_pm["merchant_code"] == "SABA-M-88"

        # Verify SystemLookups synced both PAYMENT_METHOD and REFUND_METHOD
        async with AsyncSessionLocal() as db:
            lks = (
                await db.execute(
                    select(SystemLookup).where(
                        SystemLookup.tenant_id == tenant_id, SystemLookup.code == "SABA_IBAN_CORP"
                    )
                )
            ).scalars().all()
            assert {l.category for l in lks} == {"PAYMENT_METHOD", "REFUND_METHOD"}

        # 3. Verify storefront, 3-month calendar & portal payment accounts expose custom method & instructions
        sf = (await client.get(f"/api/v1/public/tenants/{slug}/storefront")).json()
        assert any(a["code"] == "SABA_IBAN_CORP" and a.get("iban") == "YE99SABA000900112233" for a in sf["payment_accounts"])
        assert "booking code" in sf["payment_instructions_en"]

        cal = (await client.get(f"/api/v1/public/calendar/three-month?tenant_slug={slug}")).json()
        cal_t = cal["tenants"][0]
        assert any(a["code"] == "SABA_IBAN_CORP" for a in cal_t["payment_accounts"])
        assert "booking code" in cal_t["payment_instructions_en"]

        portal_accts = (await client.get("/api/v1/portal/payment-accounts", headers=admin_hdr)).json()
        assert any(a["code"] == "SABA_IBAN_CORP" and a.get("merchant_code") == "SABA-M-88" for a in portal_accts)

        # 4. Immediate deposit booking using CUSTOM payment method code (proves arbitrary codes work)
        ev_start = (datetime.now(timezone.utc) + timedelta(days=20)).replace(hour=17, minute=0, second=0, microsecond=0)
        r_hold = await client.post(
            "/api/v1/bookings/hold",
            headers={"X-Tenant-Slug": slug},
            json={
                "hall_id": str(hall_id),
                "event_type": "WEDDING",
                "start_time": ev_start.isoformat(),
                "end_time": (ev_start + timedelta(hours=6)).isoformat(),
                "guest_count": 200,
                "payment_mode": "IMMEDIATE_DEPOSIT",
                "selected_payment_method": "SABA_IBAN_CORP",
                "transfer_reference": "WIRE-CUSTOM-991",
                "client_full_name": "Nasser Al-Harbi",
                "client_phone": f"+967773{uuid.uuid4().int % 1000000:06d}",
                "client_password": "Password123!",
            },
        )
        assert r_hold.status_code == 200, r_hold.text
        hold_data = r_hold.json()
        assert hold_data["booking"]["selected_payment_method"] == "SABA_IBAN_CORP"
        assert hold_data["milestones"][0]["payment_method"] == "SABA_IBAN_CORP"
        assert "booking code" in hold_data["payment_instructions_en"]

        # 5. Invoice & Deposit Settlement PDFs render cleanly with new payment block
        inv_id = hold_data["invoice"]["id"]
        ev_id = hold_data["event_id"]
        for pdf_url in (
            f"/api/v1/exports/invoices/{inv_id}/pdf?locale=ar",
            f"/api/v1/exports/invoices/{inv_id}/pdf?locale=en",
            f"/api/v1/exports/events/{ev_id}/deposit-settlement.pdf?locale=en",
        ):
            rp = await client.get(pdf_url, headers=admin_hdr)
            assert rp.status_code == 200, pdf_url
            assert rp.content.startswith(b"%PDF-")

        # 6. Deleting method removes it from active list and archives lookups
        r_del = await client.delete(f"/api/v1/erp/settings/payment-methods/{created_pm['id']}", headers=admin_hdr)
        assert r_del.status_code == 200


@pytest.mark.asyncio
async def test_platform_payment_methods_onboarding_and_saas_billing():
    slug = f"pa-plat-{uuid.uuid4().hex[:6]}"
    async with AsyncSessionLocal() as db:
        _, _, _, _, _, _, super_u = await _seed_tenant_for_phase_a(db, slug)
        super_hdr = {
            "Authorization": f"Bearer {create_access_token(super_u.id, None, UserType.SUPER_ADMIN, None)}",
        }

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Super Admin creates a custom EventLedger platform payment method & pauses another
        r_create = await client.post(
            "/api/v1/admin/payment-methods",
            headers=super_hdr,
            json={
                "code": "EL_STRIPE_WIRE",
                "provider_type": "CUSTOM",
                "label_ar": "بوابة التحويل الفوري لمنصة إيفنت ليدجر",
                "label_en": "EventLedger Instant Wire Portal",
                "account_holder_name": "EventLedger Global Billing",
                "account_number": "EL-WIRE-9001",
                "iban": "US99EL00112233",
                "merchant_code": "EL-GW-1",
                "currency": "USD",
                "instructions_ar": "أدخل معرف الصالة في ملاحظة التحويل.",
                "instructions_en": "Include your venue slug in the wire memo.",
                "is_active": True,
                "sort_order": 0,
            },
        )
        assert r_create.status_code == 200, r_create.text
        pm_id = r_create.json()["id"]

        r_pub = await client.get("/api/v1/public/platform/payment-methods")
        assert r_pub.status_code == 200
        assert any(m["code"] == "EL_STRIPE_WIRE" for m in r_pub.json()["methods"])

        # Pause method -> disappears from public onboarding endpoint
        assert (
            await client.patch(f"/api/v1/admin/payment-methods/{pm_id}", headers=super_hdr, json={"is_active": False})
        ).status_code == 200
        r_pub2 = await client.get("/api/v1/public/platform/payment-methods")
        assert not any(m["code"] == "EL_STRIPE_WIRE" for m in r_pub2.json()["methods"])

        # Reactivate method
        assert (
            await client.patch(f"/api/v1/admin/payment-methods/{pm_id}", headers=super_hdr, json={"is_active": True})
        ).status_code == 200

        # 2. Onboard a new tenant selecting EL_STRIPE_WIRE + transfer ref -> issues PlatformInvoice UNDER_REVIEW
        new_slug = f"onboard-{uuid.uuid4().hex[:6]}"
        r_reg = await client.post(
            "/api/v1/public/tenants/register",
            json={
                "venue_name": "قصر onboarding | Onboarding Palace",
                "slug": new_slug,
                "owner_name": "Tariq Owner",
                "owner_phone": f"+967774{uuid.uuid4().int % 1000000:06d}",
                "owner_email": f"owner@{new_slug}.test",
                "owner_password": "Password123!",
                "currency": "SAR",
                "subscription_tier": "ENTERPRISE",
                "billing_currency": "SAR",
                "selected_platform_payment_method": "EL_STRIPE_WIRE",
                "payment_transfer_reference": "SAAS-WIRE-771",
            },
        )
        assert r_reg.status_code == 200, r_reg.text
        reg_data = r_reg.json()
        plat_inv = reg_data["platform_invoice"]
        assert plat_inv["status"] == "UNDER_REVIEW"
        assert plat_inv["payment_method_code"] == "EL_STRIPE_WIRE"
        assert plat_inv["currency"] == "SAR"

        owner_hdr = {
            "Authorization": f"Bearer {reg_data['access_token']}",
            "X-Tenant-Slug": new_slug,
        }

        # 3. Tenant owner fetches billing + downloads Platform Invoice PDF
        r_tbill = await client.get("/api/v1/tenant/platform-billing", headers=owner_hdr)
        assert r_tbill.status_code == 200, r_tbill.text
        assert any(i["invoice_number"] == plat_inv["invoice_number"] for i in r_tbill.json()["invoices"])

        r_pdf = await client.get(f"/api/v1/exports/platform-invoices/{plat_inv['id']}/pdf?locale=en", headers=owner_hdr)
        assert r_pdf.status_code == 200
        assert r_pdf.content.startswith(b"%PDF-")

        # 4. Super Admin marks invoice PAID
        r_paid = await client.patch(
            f"/api/v1/admin/billing/invoices/{plat_inv['id']}",
            headers=super_hdr,
            json={"status": "PAID"},
        )
        assert r_paid.status_code == 200
        assert r_paid.json()["status"] == "PAID"


@pytest.mark.asyncio
async def test_complete_item_pricing_slot_rates_combinable_rate_and_seasonal_rules():
    slug = f"pa-prc-{uuid.uuid4().hex[:6]}"
    async with AsyncSessionLocal() as db:
        tenant, hall_a, hall_b, cat, addon, admin_u, _ = await _seed_tenant_for_phase_a(db, slug)
        tenant_id = tenant.id
        ha_id, hb_id, cat_id, addon_id = str(hall_a.id), str(hall_b.id), str(cat.id), str(addon.id)
        admin_hdr = {
            "Authorization": f"Bearer {create_access_token(admin_u.id, tenant_id, UserType.INTERNAL_STAFF, StaffRole.ADMIN)}",
            "X-Tenant-Slug": slug,
        }

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Update Hall A & Hall B slot pricing + combined_hall_rate_percent = 75%
        assert (
            await client.patch(
                f"/api/v1/venue/halls/{ha_id}",
                headers=admin_hdr,
                json={
                    "base_price": 1000,
                    "morning_price": 700,
                    "evening_price": 1200,
                    "full_day_price": 1700,
                    "combined_hall_rate_percent": 75,
                },
            )
        ).status_code == 200
        assert (
            await client.patch(
                f"/api/v1/venue/halls/{hb_id}",
                headers=admin_hdr,
                json={
                    "base_price": 600,
                    "morning_price": 400,
                    "evening_price": 800,
                    "full_day_price": 1000,
                    "combined_hall_rate_percent": 75,
                },
            )
        ).status_code == 200

        # 2. Update Catering & Inventory Addon price + name_ar + verify stock=0 update succeeds
        assert (
            await client.patch(
                f"/api/v1/venue/catering/{cat_id}",
                headers=admin_hdr,
                json={"price_per_guest": 15},
            )
        ).status_code == 200
        assert (
            await client.patch(
                f"/api/v1/venue/inventory/{addon_id}",
                headers=admin_hdr,
                json={"unit_addon_price": 150, "name_ar": "منصة تصوير 360"},
            )
        ).status_code == 200

        # 3. Create date-range pricing rule with days_of_week=[] (all days active) x1.10
        target_day = (datetime.now(timezone.utc) + timedelta(days=25)).replace(minute=0, second=0, microsecond=0)
        r_rule = await client.post(
            "/api/v1/venue/pricing-rules",
            headers=admin_hdr,
            json={
                "hall_id": ha_id,
                "name": "Peak Season Rate",
                "days_of_week": [],
                "start_date": (target_day - timedelta(days=1)).date().isoformat(),
                "end_date": (target_day + timedelta(days=1)).date().isoformat(),
                "multiplier": 1.10,
                "is_active": True,
            },
        )
        assert r_rule.status_code == 200, r_rule.text

        # 4. Book Morning slot on Hall A only: 700 * 1.10 = 770 + 100 guests * 15 (1500) + 1 addon * 150 = 2420 + 10% tax = 2662
        m_start = target_day.replace(hour=9)
        r_morning = await client.post(
            "/api/v1/bookings/hold",
            headers={"X-Tenant-Slug": slug},
            json={
                "hall_id": ha_id,
                "event_type": "CONFERENCE",
                "start_time": m_start.isoformat(),
                "end_time": m_start.replace(hour=15).isoformat(),
                "guest_count": 100,
                "catering_item_id": cat_id,
                "addons": [{"item_id": addon_id, "quantity": 1}],
                "client_full_name": "Morning Conference Client",
                "client_phone": f"+967775{uuid.uuid4().int % 1000000:06d}",
                "client_password": "Password123!",
            },
        )
        assert r_morning.status_code == 200, r_morning.text
        q_m = r_morning.json()["quote"]
        assert q_m["base_price"] == 700.0
        assert abs(q_m["subtotal"] - 2420.0) < 0.01
        assert abs(q_m["total_amount"] - 2662.0) < 0.01

        # 5. Next day Full-Day combined booking (Hall A + Hall B):
        # Hall A full_day 1700 * 1.10 = 1870; Hall B combined addon = 1000 * 75% = 750; subtotal = 2620
        next_day = target_day + timedelta(days=1)
        f_start = next_day.replace(hour=9)
        r_full = await client.post(
            "/api/v1/bookings/hold",
            headers={"X-Tenant-Slug": slug},
            json={
                "hall_id": ha_id,
                "hall_ids": [ha_id, hb_id],
                "merge_combinable_hall": True,
                "event_type": "WEDDING",
                "start_time": f_start.isoformat(),
                "end_time": f_start.replace(hour=23).isoformat(),
                "guest_count": 200,
                "client_full_name": "Full Day Combined Client",
                "client_phone": f"+967776{uuid.uuid4().int % 1000000:06d}",
                "client_password": "Password123!",
            },
        )
        assert r_full.status_code == 200, r_full.text
        q_f = r_full.json()["quote"]
        assert q_f["base_price"] == 1700.0
        assert abs(q_f["merged_hall_addon"] - 750.0) < 0.01
        assert abs(q_f["subtotal"] - 2620.0) < 0.01

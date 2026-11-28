import os
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal

_TEST_DB = "/tmp/eventledger_test_phase_i.db"
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{_TEST_DB}"
os.environ["APP_ENV"] = "test"
os.environ["DEBUG"] = "true"

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio

from app.core.config import settings
from app.core.database import AsyncSessionLocal, engine
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.accounting import AccountingConfig, AccountType, ChartOfAccount, default_normal_balance
from app.models.base import Base, utcnow
from app.models.tenant import SubscriptionTier, Tenant, TenantBranding
from app.models.users import StaffProfile, StaffRole, User, UserType
from app.models.venue import Hall
from app.services.accounting_service import DoubleEntryService

settings.DEBUG = True


@pytest_asyncio.fixture(scope="module", autouse=True)
async def setup_phase_i_db():
    assert "sqlite" in str(engine.url), f"Refusing test DDL on non-sqlite URL: {engine.url}"
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    yield
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await engine.dispose()
    if os.path.exists(_TEST_DB):
        os.remove(_TEST_DB)


async def _seed_phase_i_tenant():
    slug = f"pi-{uuid.uuid4().hex[:6]}"
    async with AsyncSessionLocal() as db:
        tenant = Tenant(
            name="قصر الاختبار للتحقق | Validation Palace",
            slug=slug,
            currency="YER",
            tax_rate=Decimal("10.00"),
            subscription_tier=SubscriptionTier.PRO,
            settings={"defaultSecurityDeposit": 100000},
        )
        db.add(tenant)
        await db.flush()
        db.add(TenantBranding(tenant_id=tenant.id))

        accounts = [
            ("1010", "الصندوق", "Cash", AccountType.ASSET, True, False),
            ("1020", "البنك", "Bank", AccountType.ASSET, True, False),
            ("1100", "الذمم", "AR", AccountType.ASSET, True, True),
            ("2100", "التأمين", "Deposit", AccountType.LIABILITY, True, True),
            ("2200", "الضريبة", "Tax", AccountType.LIABILITY, True, True),
            ("4000", "إيرادات القاعات", "Hall Revenue", AccountType.REVENUE, True, False),
            ("4100", "إيرادات الضيافة", "Catering Revenue", AccountType.REVENUE, True, False),
            ("4200", "تعويض الأضرار", "Damage Revenue", AccountType.REVENUE, True, False),
            ("5000", "تكلفة الضيافة", "Catering COGS", AccountType.EXPENSE, True, False),
            ("5100", "مصروفات", "Expenses", AccountType.EXPENSE, True, False),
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

        hall = Hall(
            tenant_id=tenant.id,
            name="Grand Hall",
            name_ar="القاعة الكبرى",
            capacity_banquet=500,
            capacity_theater=800,
            base_price=Decimal("2000.00"),
            cleaning_buffer_minutes=120,
        )
        db.add(hall)

        sa = User(
            tenant_id=None,
            user_type=UserType.SUPER_ADMIN,
            phone=f"+967735{uuid.uuid4().int % 1000000:06d}",
            email=f"sa-{slug}@events-ye.services",
            password_hash=hash_password("SuperPass123!"),
            full_name="Super Admin",
        )
        owner = User(
            tenant_id=tenant.id,
            user_type=UserType.INTERNAL_STAFF,
            phone=f"+967770{uuid.uuid4().int % 1000000:06d}",
            email=f"owner-{slug}@test.local",
            password_hash=hash_password("OwnerPass123!"),
            full_name="Tenant Owner",
        )
        sales_mgr = User(
            tenant_id=tenant.id,
            user_type=UserType.INTERNAL_STAFF,
            phone=f"+967771{uuid.uuid4().int % 1000000:06d}",
            email=f"sales-{slug}@test.local",
            password_hash=hash_password("SalesPass123!"),
            full_name="Sales Manager",
        )
        db.add_all([sa, owner, sales_mgr])
        await db.flush()
        db.add(
            StaffProfile(
                user_id=owner.id,
                role=StaffRole.OWNER,
                department="MANAGEMENT",
                max_discount_percent=Decimal("100.00"),
            )
        )
        db.add(
            StaffProfile(
                user_id=sales_mgr.id,
                role=StaffRole.SALES_MANAGER,
                department="SALES",
                max_discount_percent=Decimal("10.00"),
            )
        )
        await db.commit()
        return tenant, hall, sa, owner, sales_mgr


@pytest.mark.asyncio
async def test_strict_phone_validation_and_editability():
    tenant, hall, sa, owner, _ = await _seed_phase_i_tenant()
    sa_hdr = {"Authorization": f"Bearer {create_access_token(sa.id, None, UserType.SUPER_ADMIN, None)}"}
    owner_hdr = {
        "Authorization": f"Bearer {create_access_token(owner.id, tenant.id, UserType.INTERNAL_STAFF, StaffRole.OWNER)}",
        "X-Tenant-Slug": tenant.slug,
    }
    pub_hdr = {"X-Tenant-Slug": tenant.slug}
    future_start = (datetime.now(timezone.utc) + timedelta(days=15)).replace(hour=9, minute=0, second=0, microsecond=0)
    future_end = future_start.replace(hour=15)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Seed a valid booking first so we have an event_id & client_id for delegate/client update checks
        hold_ok = await client.post(
            "/api/v1/bookings/hold",
            headers=pub_hdr,
            json={
                "hall_id": str(hall.id),
                "event_type": "WEDDING",
                "start_time": future_start.isoformat(),
                "end_time": future_end.isoformat(),
                "guest_count": 200,
                "client_full_name": "Valid Arabic Digits Client",
                "client_phone": "٠٧٧١٢٣٤٥٦٧",
                "client_password": "ClientPass123!",
            },
        )
        assert hold_ok.status_code == 200, hold_ok.text
        ev_id = hold_ok.json()["event_id"]
        assert hold_ok.json()["user"]["phone"] == "+967771234567"

        # 2. Invalid phones rejected with 422 across all endpoints
        for bad_phone in ("73673573e", "+96777abc1234", "12345"):
            r_staff = await client.post(
                "/api/v1/tenant/users",
                headers=owner_hdr,
                json={"full_name": "Bad Phone Staff", "phone": bad_phone, "password": "Password123!", "staff_role": "STAFF"},
            )
            assert r_staff.status_code == 422

            r_edit_staff = await client.patch(
                f"/api/v1/tenant/users/{owner.id}",
                headers=owner_hdr,
                json={"phone": bad_phone},
            )
            assert r_edit_staff.status_code == 422

            r_admin_edit = await client.patch(
                f"/api/v1/admin/users/{owner.id}",
                headers=sa_hdr,
                json={"phone": bad_phone},
            )
            assert r_admin_edit.status_code == 422

            r_client_create = await client.post(
                "/api/v1/tenant/clients",
                headers=owner_hdr,
                json={"full_name": "Bad Client", "phone": bad_phone},
            )
            assert r_client_create.status_code == 422

            r_onboard = await client.post(
                "/api/v1/public/tenants/register",
                json={
                    "venue_name": "Test Venue",
                    "slug": f"v-{uuid.uuid4().hex[:6]}",
                    "owner_name": "Test Owner",
                    "owner_phone": bad_phone,
                    "owner_password": "Password123!",
                },
            )
            assert r_onboard.status_code == 422

            r_hold_bad = await client.post(
                "/api/v1/bookings/hold",
                headers=pub_hdr,
                json={
                    "hall_id": str(hall.id),
                    "event_type": "WEDDING",
                    "start_time": (future_start + timedelta(days=2)).isoformat(),
                    "end_time": (future_end + timedelta(days=2)).isoformat(),
                    "guest_count": 100,
                    "client_full_name": "Bad Phone Booking",
                    "client_phone": bad_phone,
                },
            )
            assert r_hold_bad.status_code == 422

            r_del_bad = await client.post(
                f"/api/v1/portal/events/{ev_id}/delegates",
                headers=owner_hdr,
                json={"full_name": "Bad Delegate", "phone": bad_phone, "delegate_role": "CO_HOST", "permissions": {}},
            )
            assert r_del_bad.status_code == 422

            r_comm_bad = await client.put(
                "/api/v1/erp/settings/communications",
                headers=owner_hdr,
                json={"whatsapp_sender_number": bad_phone},
            )
            assert r_comm_bad.status_code == 422

        # 3. Valid ERP & Super-Admin Phone Editability + Normalization (local 0736735733 -> +967736735733)
        r_erp_upd = await client.patch(
            f"/api/v1/tenant/users/{owner.id}",
            headers=owner_hdr,
            json={"phone": "0736735733"},
        )
        assert r_erp_upd.status_code == 200, r_erp_upd.text
        assert r_erp_upd.json()["phone"] == "+967736735733"

        r_adm_upd = await client.patch(
            f"/api/v1/admin/users/{owner.id}",
            headers=sa_hdr,
            json={"phone": "٠٧٧٩٩٨٨٧٧٦", "max_discount_percent": 30},
        )
        assert r_adm_upd.status_code == 200, r_adm_upd.text
        assert r_adm_upd.json()["phone"] == "+967779988776"
        assert r_adm_upd.json()["max_discount_percent"] == 30.0


@pytest.mark.asyncio
async def test_text_slug_iban_and_discount_math_guards():
    tenant, hall, _, owner, sales_mgr = await _seed_phase_i_tenant()
    owner_hdr = {
        "Authorization": f"Bearer {create_access_token(owner.id, tenant.id, UserType.INTERNAL_STAFF, StaffRole.OWNER)}",
        "X-Tenant-Slug": tenant.slug,
    }
    sales_hdr = {
        "Authorization": f"Bearer {create_access_token(sales_mgr.id, tenant.id, UserType.INTERNAL_STAFF, StaffRole.SALES_MANAGER)}",
        "X-Tenant-Slug": tenant.slug,
    }
    pub_hdr = {"X-Tenant-Slug": tenant.slug}
    start_dt = (datetime.now(timezone.utc) + timedelta(days=20)).replace(hour=17, minute=0, second=0, microsecond=0)
    end_dt = start_dt.replace(hour=23)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Name > 120 chars, invalid slug, IBAN < 6 / > 34, negative price, notes > 2000 -> 422
        assert (
            await client.post(
                "/api/v1/tenant/clients",
                headers=owner_hdr,
                json={"full_name": "A" * 121, "phone": "+967771112233"},
            )
        ).status_code == 422

        assert (
            await client.post(
                "/api/v1/tenant/clients",
                headers=owner_hdr,
                json={"full_name": "Long Notes", "phone": "+967771112234", "notes": "N" * 2001},
            )
        ).status_code == 422

        assert (
            await client.post(
                "/api/v1/public/tenants/register",
                json={
                    "venue_name": "Bad Slug Palace",
                    "slug": "-bad_slug-",
                    "owner_name": "Owner",
                    "owner_phone": "+967771112235",
                    "owner_password": "Password123!",
                },
            )
        ).status_code == 422

        assert (
            await client.post(
                "/api/v1/erp/settings/payment-methods",
                headers=owner_hdr,
                json={
                    "code": "BAD_IBAN",
                    "label_ar": "بنك تجريبي",
                    "label_en": "Test Bank",
                    "iban": "123",
                },
            )
        ).status_code == 422

        assert (
            await client.post(
                "/api/v1/venue/catering",
                headers=owner_hdr,
                json={"name_ar": "بوفيه", "name_en": "Buffet", "price_per_guest": -50},
            )
        ).status_code == 422

        # 2. Seed booking to test discount cap (10% allowed, 25% -> 403, 120% -> 422)
        hold_res = await client.post(
            "/api/v1/bookings/hold",
            headers=pub_hdr,
            json={
                "hall_id": str(hall.id),
                "event_type": "WEDDING",
                "start_time": start_dt.isoformat(),
                "end_time": end_dt.isoformat(),
                "guest_count": 150,
                "client_full_name": "Discount Test Client",
                "client_phone": "+967772223344",
            },
        )
        assert hold_res.status_code == 200, hold_res.text
        inv_id = hold_res.json()["invoice"]["id"]

        assert (
            await client.patch(
                f"/api/v1/erp/finance/invoices/{inv_id}/discount",
                headers=sales_hdr,
                json={"discount_percent": 120},
            )
        ).status_code == 422

        assert (
            await client.patch(
                f"/api/v1/erp/finance/invoices/{inv_id}/discount",
                headers=sales_hdr,
                json={"discount_percent": 25},
            )
        ).status_code == 403

        r_ok = await client.patch(
            f"/api/v1/erp/finance/invoices/{inv_id}/discount",
            headers=sales_hdr,
            json={"discount_percent": 10, "remarks": "Sales manager approved 10%"},
        )
        assert r_ok.status_code == 200, r_ok.text
        assert r_ok.json()["discount_amount"] == 200.0
        assert r_ok.json()["total_amount"] == 1980.0


@pytest.mark.asyncio
async def test_double_booking_and_cleaning_buffer_across_hold_confirm_and_reschedule():
    tenant, hall, _, owner, _ = await _seed_phase_i_tenant()
    owner_hdr = {
        "Authorization": f"Bearer {create_access_token(owner.id, tenant.id, UserType.INTERNAL_STAFF, StaffRole.OWNER)}",
        "X-Tenant-Slug": tenant.slug,
    }
    pub_hdr = {"X-Tenant-Slug": tenant.slug}
    target_day = (datetime.now(timezone.utc) + timedelta(days=30)).date()
    m_start = datetime.combine(target_day, datetime.min.time()).replace(hour=9, minute=0)
    m_end = datetime.combine(target_day, datetime.min.time()).replace(hour=15, minute=0)
    buf_bad_start = datetime.combine(target_day, datetime.min.time()).replace(hour=16, minute=0)
    buf_bad_end = datetime.combine(target_day, datetime.min.time()).replace(hour=22, minute=0)
    e_start = datetime.combine(target_day, datetime.min.time()).replace(hour=17, minute=0)
    e_end = datetime.combine(target_day, datetime.min.time()).replace(hour=23, minute=0)
    next_day = target_day + timedelta(days=1)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Book Morning 09:00-15:00 -> 200
        r_morn = await client.post(
            "/api/v1/bookings/hold",
            headers=pub_hdr,
            json={
                "hall_id": str(hall.id),
                "event_type": "CONFERENCE",
                "start_time": m_start.isoformat(),
                "end_time": m_end.isoformat(),
                "guest_count": 100,
                "client_full_name": "Morning Client",
                "client_phone": "+967773331111",
            },
        )
        assert r_morn.status_code == 200, r_morn.text
        morn_ev_id = r_morn.json()["event_id"]

        # 2. Buffer conflict at 16:00-22:00 (only 60m gap < 120m cleaning_buffer_minutes) -> 409
        r_buf_bad = await client.post(
            "/api/v1/bookings/hold",
            headers=pub_hdr,
            json={
                "hall_id": str(hall.id),
                "event_type": "WEDDING",
                "start_time": buf_bad_start.isoformat(),
                "end_time": buf_bad_end.isoformat(),
                "guest_count": 200,
                "client_full_name": "Buffer Violator",
                "client_phone": "+967773332222",
            },
        )
        assert r_buf_bad.status_code == 409, r_buf_bad.text

        # 3. Book Evening 17:00-23:00 (exact 120m cleaning buffer after 15:00) -> 200
        r_eve = await client.post(
            "/api/v1/bookings/hold",
            headers=pub_hdr,
            json={
                "hall_id": str(hall.id),
                "event_type": "WEDDING",
                "start_time": e_start.isoformat(),
                "end_time": e_end.isoformat(),
                "guest_count": 250,
                "client_full_name": "Evening Client",
                "client_phone": "+967773333333",
            },
        )
        assert r_eve.status_code == 200, r_eve.text
        eve_ev_id = r_eve.json()["event_id"]

        # 4. Cancel Morning event -> re-book Morning slot -> attempt to confirm cancelled event -> 409 Conflict!
        assert (
            await client.post(
                f"/api/v1/bookings/events/{morn_ev_id}/status",
                headers=owner_hdr,
                json={"status": "CANCELLED"},
            )
        ).status_code == 200

        r_morn2 = await client.post(
            "/api/v1/bookings/hold",
            headers=pub_hdr,
            json={
                "hall_id": str(hall.id),
                "event_type": "CONFERENCE",
                "start_time": m_start.isoformat(),
                "end_time": m_end.isoformat(),
                "guest_count": 120,
                "client_full_name": "New Morning Client",
                "client_phone": "+967773334444",
            },
        )
        assert r_morn2.status_code == 200, r_morn2.text

        r_reconfirm = await client.post(
            f"/api/v1/bookings/events/{morn_ev_id}/status",
            headers=owner_hdr,
            json={"status": "CONFIRMED"},
        )
        assert r_reconfirm.status_code == 409, r_reconfirm.text

        # 5. Reschedule Evening event into occupied Morning slot -> 409 Conflict; reschedule to next day -> 200 OK
        r_resched_bad = await client.patch(
            f"/api/v1/bookings/events/{eve_ev_id}",
            headers=owner_hdr,
            json={
                "start_time": datetime.combine(target_day, datetime.min.time()).replace(hour=10, minute=0).isoformat(),
                "end_time": datetime.combine(target_day, datetime.min.time()).replace(hour=16, minute=0).isoformat(),
            },
        )
        assert r_resched_bad.status_code == 409, r_resched_bad.text

        r_resched_ok = await client.patch(
            f"/api/v1/bookings/events/{eve_ev_id}",
            headers=owner_hdr,
            json={
                "start_time": datetime.combine(next_day, datetime.min.time()).replace(hour=17, minute=0).isoformat(),
                "end_time": datetime.combine(next_day, datetime.min.time()).replace(hour=23, minute=0).isoformat(),
            },
        )
        assert r_resched_ok.status_code == 200, r_resched_ok.text

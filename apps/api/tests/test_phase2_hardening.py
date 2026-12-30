"""Comprehensive Phase 2 Backend Hardening Verification Suite."""
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import os
import tempfile
import uuid

_TEST_DB = os.path.join(tempfile.gettempdir(), f"eventledger_test_phase2_hardening_{uuid.uuid4().hex[:8]}.db")
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{_TEST_DB}"
os.environ["APP_ENV"] = "test"
os.environ["DEBUG"] = "true"

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import select

from app.core.config import settings
from app.core.database import AsyncSessionLocal, engine
from app.core.security import clear_endpoint_rate_limits, create_access_token, hash_password
from app.routers.auth import clear_otp_cooldowns
from app.main import app
from app.models.accounting import Invoice, InvoiceStatus
from app.models.base import Base
from app.models.events import Event, EventStatus
from app.models.events_extensions import NotificationLog
from app.models.governance import PlatformAuditLog
from app.models.tenant import SubscriptionStatus, SubscriptionTier, Tenant
from app.models.users import ClientProfile, StaffProfile, StaffRole, User, UserType
from app.models.venue import Hall
from app.routers.public_onboarding import seed_tenant_defaults
from app.services.comms_service import CommsService
from app.workers.celery_tasks import sweep_overdue_holds_async

settings.DEBUG = True


@pytest_asyncio.fixture(scope="module", autouse=True)
async def setup_phase2_db():
    assert "sqlite" in str(engine.url)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    yield
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await engine.dispose()
    if os.path.exists(_TEST_DB):
        os.remove(_TEST_DB)


async def _seed_workspace(
    slug: str,
    *,
    tier: SubscriptionTier = SubscriptionTier.PRO,
    max_halls: int = 3,
    max_staff_users: int = 20,
    custom_domain: str | None = None,
    custom_domain_verified: bool = False,
):
    async with AsyncSessionLocal() as db:
        tenant = Tenant(
            name=f"قاعة {slug} | Hall {slug}",
            slug=slug,
            subscription_tier=tier,
            subscription_status=SubscriptionStatus.ACTIVE,
            currency="USD",
            tax_rate=Decimal("10.00"),
            max_halls=max_halls,
            max_staff_users=max_staff_users,
            custom_domain=custom_domain,
            custom_domain_verified=custom_domain_verified,
            settings={"defaultSecurityDeposit": 100.0},
        )
        db.add(tenant)
        await db.flush()
        await seed_tenant_defaults(db, tenant.id)

        hall = Hall(
            tenant_id=tenant.id,
            name=f"Grand {slug}",
            name_ar=f"قاعة {slug} الكبرى",
            capacity_banquet=300,
            capacity_theater=500,
            base_price=Decimal("1000.00"),
        )
        db.add(hall)

        owner = User(
            tenant_id=tenant.id,
            user_type=UserType.INTERNAL_STAFF,
            phone=f"+967771{uuid.uuid4().int % 1000000:06d}",
            email=f"owner-{slug}@p2.test",
            password_hash=hash_password("OwnerPass123!"),
            full_name=f"Owner {slug}",
            phone_verified=True,
        )
        client = User(
            tenant_id=tenant.id,
            user_type=UserType.CLIENT_PRIMARY,
            phone=f"+967772{uuid.uuid4().int % 1000000:06d}",
            email=f"client-{slug}@p2.test",
            password_hash=hash_password("ClientPass123!"),
            full_name=f"Client {slug}",
            phone_verified=True,
            last_login_at=datetime.utcnow(),
        )
        sa = User(
            tenant_id=None,
            user_type=UserType.SUPER_ADMIN,
            phone=f"+967770{uuid.uuid4().int % 1000000:06d}",
            email=f"sa-{slug}-{uuid.uuid4().hex[:4]}@events-ye.services",
            password_hash=hash_password("SuperPass123!"),
            full_name="Platform Super Admin",
            phone_verified=True,
        )
        db.add_all([owner, client, sa])
        await db.flush()
        db.add(StaffProfile(user_id=owner.id, role=StaffRole.OWNER, department="ADMIN"))
        db.add(ClientProfile(user_id=client.id))
        await db.commit()
        return tenant, hall, owner, client, sa


@pytest.mark.asyncio
async def test_platform_audit_log_is_append_only_and_immutable():
    slug = f"p2-audit-{uuid.uuid4().hex[:6]}"
    tenant, _, _, _, sa = await _seed_workspace(slug)

    async with AsyncSessionLocal() as db:
        entry = PlatformAuditLog(
            actor_id=sa.id,
            actor_email=sa.email,
            target_tenant_id=tenant.id,
            action="IMMUTABILITY_TEST",
            reason="Verifying append-only enforcement",
            previous_state={"max_halls": 3},
            new_state={"max_halls": 5},
        )
        db.add(entry)
        await db.commit()
        entry_id = entry.id

    with pytest.raises(ValueError, match="append-only"):
        async with AsyncSessionLocal() as db:
            loaded = (await db.execute(select(PlatformAuditLog).where(PlatformAuditLog.id == entry_id))).scalar_one()
            loaded.reason = "Tampered reason"
            await db.commit()

    with pytest.raises(ValueError, match="append-only"):
        async with AsyncSessionLocal() as db:
            loaded = (await db.execute(select(PlatformAuditLog).where(PlatformAuditLog.id == entry_id))).scalar_one()
            await db.delete(loaded)
            await db.commit()


@pytest.mark.asyncio
async def test_hold_control_panel_killswitch_limits_otp_query_exclusion_and_release_extend():
    clear_endpoint_rate_limits()
    clear_otp_cooldowns()
    slug = f"p2-hold-{uuid.uuid4().hex[:6]}"
    tenant, hall, owner, _, _ = await _seed_workspace(slug)
    owner_hdr = {
        "Authorization": f"Bearer {create_access_token(owner.id, tenant.id, UserType.INTERNAL_STAFF, StaffRole.OWNER)}",
        "X-Tenant-Slug": slug,
    }
    pub_hdr = {"X-Tenant-Slug": slug, "X-Real-IP": "198.51.100.42"}

    start1 = (datetime.now(timezone.utc) + timedelta(days=15)).replace(hour=17, minute=0, second=0, microsecond=0)
    end1 = start1 + timedelta(hours=5)
    start2 = start1 + timedelta(days=2)
    end2 = start2 + timedelta(hours=5)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        # 1. Default policy is 12h, enabled
        r_pol = await ac.get("/api/v1/erp/settings/hold-policy", headers=owner_hdr)
        assert r_pol.status_code == 200
        assert r_pol.json()["holds_enabled"] is True
        assert r_pol.json()["hold_window_hours"] == 12

        # 2. Kill switch disables unpaid provisional holds (403) while IMMEDIATE_DEPOSIT succeeds
        r_off = await ac.put(
            "/api/v1/erp/settings/hold-policy",
            headers=owner_hdr,
            json={"holds_enabled": False},
        )
        assert r_off.status_code == 200
        assert r_off.json()["hold_policy"]["holds_enabled"] is False

        r_blocked = await ac.post(
            "/api/v1/bookings/hold",
            headers=pub_hdr,
            json={
                "hall_id": str(hall.id),
                "start_time": start1.isoformat(),
                "end_time": end1.isoformat(),
                "client_full_name": "Blocked Client",
                "client_phone": "+967773001122",
            },
        )
        assert r_blocked.status_code == 403
        assert r_blocked.json()["detail"]["code"] == "TEMPORARY_HOLDS_DISABLED"

        # 3. Re-enable with strict 8h window, 1 active hold limit, 40% min deposit, OTP required
        r_cfg = await ac.put(
            "/api/v1/erp/settings/hold-policy",
            headers=owner_hdr,
            json={
                "holds_enabled": True,
                "hold_window_hours": 8,
                "max_active_holds_per_client": 1,
                "max_active_holds_per_phone": 1,
                "max_holds_per_ip_per_day": 5,
                "require_phone_otp": True,
                "min_deposit_percent": 40.0,
            },
        )
        assert r_cfg.status_code == 200

        phone_test = "+967773001122"
        r_no_otp = await ac.post(
            "/api/v1/bookings/hold",
            headers=pub_hdr,
            json={
                "hall_id": str(hall.id),
                "start_time": start1.isoformat(),
                "end_time": end1.isoformat(),
                "client_full_name": "OTP Hold Client",
                "client_phone": phone_test,
            },
        )
        assert r_no_otp.status_code == 403
        assert r_no_otp.json()["detail"]["code"] == "HOLD_OTP_REQUIRED"

        r_otp_req = await ac.post(
            "/api/v1/public/bookings/hold-otp",
            headers=pub_hdr,
            json={"phone": phone_test, "locale": "ar"},
        )
        assert r_otp_req.status_code == 200, r_otp_req.text
        hold_otp = r_otp_req.json()["dev_otp"]

        r_ok = await ac.post(
            "/api/v1/bookings/hold",
            headers=pub_hdr,
            json={
                "hall_id": str(hall.id),
                "start_time": start1.isoformat(),
                "end_time": end1.isoformat(),
                "client_full_name": "OTP Hold Client",
                "client_phone": phone_test,
                "hold_otp_code": hold_otp,
            },
        )
        assert r_ok.status_code == 200, r_ok.text
        d_ok = r_ok.json()
        assert d_ok["expires_in_hours"] == 8
        assert d_ok["hold_expires_at"]
        ev_id = uuid.UUID(d_ok["event_id"])
        assert d_ok["milestones"][0]["amount_due"] == pytest.approx(d_ok["invoice"]["total_amount"] * 0.4, abs=0.02)

        # 4. Second active hold with same phone blocked at 429
        r_otp_req2 = await ac.post(
            "/api/v1/public/bookings/hold-otp",
            headers=pub_hdr,
            json={"phone": phone_test, "locale": "ar"},
        )
        hold_otp2 = r_otp_req2.json()["dev_otp"]
        r_cap = await ac.post(
            "/api/v1/bookings/hold",
            headers=pub_hdr,
            json={
                "hall_id": str(hall.id),
                "start_time": start2.isoformat(),
                "end_time": end2.isoformat(),
                "client_full_name": "OTP Hold Client",
                "client_phone": phone_test,
                "hold_otp_code": hold_otp2,
            },
        )
        assert r_cap.status_code == 429

        # 5. Extend hold then verify query-time exclusion when hold_expires_at is past (before sweep runs)
        r_ext = await ac.post(
            f"/api/v1/erp/bookings/{ev_id}/extend-hold",
            headers=owner_hdr,
            json={"extra_hours": 4, "reason": "Waiting bank cutoff"},
        )
        assert r_ext.status_code == 200

        async with AsyncSessionLocal() as db:
            ev_db = (await db.execute(select(Event).where(Event.id == ev_id))).scalar_one()
            assert ev_db.client_ip == "198.51.100.42"
            ev_db.hold_expires_at = datetime.utcnow() - timedelta(minutes=5)
            await db.commit()

        # Availability & 3-month calendar exclude expired unpaid hold at query time even prior to sweep
        r_avail = await ac.get(
            "/api/v1/public/halls/availability",
            headers={"X-Tenant-Slug": slug},
            params={
                "hall_id": str(hall.id),
                "start_time": start1.isoformat(),
                "end_time": end1.isoformat(),
            },
        )
        assert r_avail.status_code == 200
        assert r_avail.json()["availability"]["available"] is True

        r_cal = await ac.get(
            "/api/v1/public/calendar/three-month",
            params={"tenant_slug": slug, "start_date": start1.date().isoformat(), "months": 1},
        )
        assert r_cal.status_code == 200
        day_entry = next(d for d in r_cal.json()["days"][str(hall.id)] if d["date"] == start1.date().isoformat())
        assert day_entry["status"] == "AVAILABLE"

        # Restore hold expiry into future and test manual ERP release-hold
        async with AsyncSessionLocal() as db:
            ev_db = (await db.execute(select(Event).where(Event.id == ev_id))).scalar_one()
            ev_db.hold_expires_at = datetime.utcnow() + timedelta(hours=3)
            await db.commit()

        r_rel = await ac.post(f"/api/v1/erp/bookings/{ev_id}/release-hold", headers=owner_hdr)
        assert r_rel.status_code == 200
        assert r_rel.json()["event_status"] == "CANCELLED"

        async with AsyncSessionLocal() as db:
            inv_after = (await db.execute(select(Invoice).where(Invoice.event_id == ev_id))).scalar_one()
            assert inv_after.status == InvoiceStatus.VOIDED

        # 6. Sweep handles hold_expires_at <= now reliably
        r_cfg_no_otp = await ac.put(
            "/api/v1/erp/settings/hold-policy",
            headers=owner_hdr,
            json={"require_phone_otp": False, "max_active_holds_per_client": 3, "max_active_holds_per_phone": 3},
        )
        assert r_cfg_no_otp.status_code == 200
        r_sweep_hold = await ac.post(
            "/api/v1/bookings/hold",
            headers=pub_hdr,
            json={
                "hall_id": str(hall.id),
                "start_time": start2.isoformat(),
                "end_time": end2.isoformat(),
                "client_full_name": "Sweep Hold Client",
                "client_phone": "+967773009988",
            },
        )
        assert r_sweep_hold.status_code == 200
        ev2_id = uuid.UUID(r_sweep_hold.json()["event_id"])
        async with AsyncSessionLocal() as db:
            ev2 = (await db.execute(select(Event).where(Event.id == ev2_id))).scalar_one()
            ev2.hold_expires_at = datetime.utcnow() - timedelta(minutes=1)
            await db.commit()
        res_sw = await sweep_overdue_holds_async()
        assert res_sw["expired"] >= 1


@pytest.mark.asyncio
async def test_notification_isolation_otp_redaction_and_retry_block():
    clear_otp_cooldowns()
    alrawdah, _, _, client_alr, _ = await _seed_workspace(f"alrawdah-{uuid.uuid4().hex[:5]}")
    qasr, _, owner_qasr, _, _ = await _seed_workspace(f"qasralomara-{uuid.uuid4().hex[:5]}")
    qasr_hdr = {
        "Authorization": f"Bearer {create_access_token(owner_qasr.id, qasr.id, UserType.INTERNAL_STAFF, StaffRole.OWNER)}",
        "X-Tenant-Slug": qasr.slug,
    }
    alr_owner_id = (
        await AsyncSessionLocal().__aenter__()
    )
    await alr_owner_id.close()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        # Client in alrawdah requests password reset OTP
        r_otp = await ac.post(
            "/api/v1/auth/otp-request",
            headers={"X-Tenant-Slug": alrawdah.slug},
            json={"identifier": client_alr.phone, "purpose": "PASSWORD_RESET"},
        )
        assert r_otp.status_code == 200
        otp_code = r_otp.json()["dev_otp"]

        # Qasr Al-Omara notifications must NEVER see alrawdah OTP or any WHATSAPP logs
        r_q_notifs = await ac.get("/api/v1/notifications", headers=qasr_hdr)
        assert r_q_notifs.status_code == 200
        for item in r_q_notifs.json()["items"]:
            assert item["channel"] == "IN_APP"
            assert otp_code not in item["content"]
            assert item["tenant_id"] == str(qasr.id)

        # Alrawdah NotificationLog stores masked OTP, null whatsapp_url, and blocks retry (400)
        async with AsyncSessionLocal() as db:
            wa_otp_log = (
                await db.execute(
                    select(NotificationLog).where(
                        NotificationLog.tenant_id == alrawdah.id,
                        NotificationLog.template_key == "AUTH_PASSWORD_RESET",
                    )
                )
            ).scalars().first()
            assert wa_otp_log is not None
            assert otp_code not in wa_otp_log.content
            assert "••••••" in wa_otp_log.content
            serialized = CommsService.serialize_log(wa_otp_log, alrawdah.slug)
            assert otp_code not in serialized["content"]
            assert serialized["whatsapp_url"] is None
            wa_log_id = wa_otp_log.id

            alr_owner = (
                await db.execute(
                    select(User).where(User.tenant_id == alrawdah.id, User.user_type == UserType.INTERNAL_STAFF)
                )
            ).scalars().first()
            alr_owner_hdr = {
                "Authorization": f"Bearer {create_access_token(alr_owner.id, alrawdah.id, UserType.INTERNAL_STAFF, StaffRole.OWNER)}",
                "X-Tenant-Slug": alrawdah.slug,
            }

        # General bell notifications for alrawdah staff must also exclude OTP/WhatsApp logs
        r_alr_notifs = await ac.get("/api/v1/notifications", headers=alr_owner_hdr)
        assert r_alr_notifs.status_code == 200
        assert all(it["channel"] == "IN_APP" and otp_code not in it["content"] for it in r_alr_notifs.json()["items"])

        # Retrying an AUTH_SECURITY log must be rejected with 400
        r_retry = await ac.post(f"/api/v1/erp/comms/logs/{wa_log_id}/retry", headers=alr_owner_hdr)
        assert r_retry.status_code == 400


@pytest.mark.asyncio
async def test_realm_isolation_custom_domain_verification_and_client_protection():
    slug = f"p2-realm-{uuid.uuid4().hex[:6]}"
    unverified_dom = f"unver-{uuid.uuid4().hex[:6]}.example.com"
    verified_dom = f"ver-{uuid.uuid4().hex[:6]}.example.com"
    tenant, hall, owner, client, _ = await _seed_workspace(
        slug,
        custom_domain=unverified_dom,
        custom_domain_verified=False,
    )
    owner_hdr = {
        "Authorization": f"Bearer {create_access_token(owner.id, tenant.id, UserType.INTERNAL_STAFF, StaffRole.OWNER)}",
        "X-Tenant-Slug": slug,
    }
    client_hdr = {
        "Authorization": f"Bearer {create_access_token(client.id, tenant.id, UserType.CLIENT_PRIMARY)}",
        "X-Tenant-Slug": slug,
    }

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        # 1. Unverified custom domain and "tenant" magic slug must NOT resolve a workspace
        assert (await ac.get("/api/v1/public/tenant", headers={"X-Tenant-Slug": "tenant"})).status_code == 404
        assert (
            await ac.get("/api/v1/public/tenant", headers={"X-Tenant-Custom-Domain": unverified_dom})
        ).status_code == 404

        async with AsyncSessionLocal() as db:
            t_db = (await db.execute(select(Tenant).where(Tenant.id == tenant.id))).scalar_one()
            t_db.custom_domain = verified_dom
            t_db.custom_domain_verified = True
            await db.commit()
        assert (
            await ac.get("/api/v1/public/tenant", headers={"X-Tenant-Custom-Domain": verified_dom})
        ).status_code == 200

        # Create booking for client
        start_dt = (datetime.now(timezone.utc) + timedelta(days=25)).replace(hour=17, minute=0, second=0, microsecond=0)
        r_hold = await ac.post(
            "/api/v1/bookings/hold",
            headers=client_hdr,
            json={
                "hall_id": str(hall.id),
                "start_time": start_dt.isoformat(),
                "end_time": (start_dt + timedelta(hours=4)).isoformat(),
                "client_full_name": client.full_name,
                "client_phone": client.phone,
            },
        )
        assert r_hold.status_code == 200, r_hold.text
        ev_id = uuid.UUID(r_hold.json()["event_id"])

        # 2. STAFF token blocked (403) across client portal & client-exclusive actions + X-Portal-Realm guard
        for method, path, payload in (
            ("GET", "/api/v1/portal/me", None),
            ("GET", "/api/v1/portal/events", None),
            ("PATCH", "/api/v1/portal/profile", {"full_name": "Impersonated"}),
            (
                "POST",
                f"/api/v1/portal/events/{ev_id}/delegates",
                {"full_name": "Fake Del", "phone": "+967774112233", "delegate_role": "CO_HOST", "permissions": {}},
            ),
            ("POST", f"/api/v1/portal/events/{ev_id}/contract/sign", {"signature_name": "Forged Staff Sign"}),
            ("PATCH", f"/api/v1/security/events/{ev_id}/client-remarks", {"client_remarks": "Staff forged"}),
            ("POST", f"/api/v1/portal/events/{ev_id}/inspection/respond", {"decision": "ACCEPT"}),
        ):
            r_staff_block = await ac.request(method, path, headers=owner_hdr, json=payload)
            assert r_staff_block.status_code == 403, f"Expected 403 on {method} {path}, got {r_staff_block.status_code}"

        # X-Portal-Realm: CLIENT rejects STAFF token immediately
        r_realm_hdr = await ac.get("/api/v1/tenant/overview", headers={**owner_hdr, "X-Portal-Realm": "CLIENT"})
        assert r_realm_hdr.status_code == 403

        # 3. Staff cannot reset client password directly (403), must dispatch OTP instead (200 without OTP leak)
        r_pw_block = await ac.post(
            f"/api/v1/tenant/clients/{client.id}/reset-password",
            headers=owner_hdr,
            json={"new_password": "StolenPassword1!"},
        )
        assert r_pw_block.status_code == 403

        r_pw_otp = await ac.post(
            f"/api/v1/tenant/clients/{client.id}/send-password-reset-otp",
            headers=owner_hdr,
        )
        assert r_pw_otp.status_code == 200
        assert "dev_otp" not in r_pw_otp.json()

        # Staff cannot tamper verified client's phone, email, or refund_bank_details (403)
        for bad_patch in (
            {"phone": "+967779000111"},
            {"email": "hijacked@evil.test"},
            {"refund_bank_details": {"bank": "Evil Bank", "iban": "YE9900001111"}},
        ):
            r_tamper = await ac.patch(
                f"/api/v1/tenant/clients/{client.id}",
                headers=owner_hdr,
                json=bad_patch,
            )
            assert r_tamper.status_code == 403

        # Non-sensitive CRM fields remain editable
        r_crm_ok = await ac.patch(
            f"/api/v1/tenant/clients/{client.id}",
            headers=owner_hdr,
            json={"vip_tier": "ROYAL", "notes": "Preferred floral setup"},
        )
        assert r_crm_ok.status_code == 200


@pytest.mark.asyncio
async def test_gps_maps_media_filter_and_http_206_range_streaming(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "MEDIA_DIR", str(tmp_path))
    slug = f"p2-gps-{uuid.uuid4().hex[:6]}"
    tenant, hall, owner, _, _ = await _seed_workspace(slug)
    owner_hdr = {
        "Authorization": f"Bearer {create_access_token(owner.id, tenant.id, UserType.INTERNAL_STAFF, StaffRole.OWNER)}",
        "X-Tenant-Slug": slug,
    }

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        # 1. Save Google Maps URL -> auto-extract coords -> inherited by Hall -> Hall override
        r_sf = await ac.put(
            "/api/v1/erp/settings/storefront",
            headers=owner_hdr,
            json={
                "google_maps_url": "https://www.google.com/maps/place/Sanaa/@15.3694,44.1910,16z",
                "map_zoom": 16,
                "city_ar": "صنعاء",
                "city_en": "Sana'a",
                "address_ar": "شارع الستين الجنوبي",
                "address_en": "South 60th St",
            },
        )
        assert r_sf.status_code == 200, r_sf.text
        assert r_sf.json()["location"]["latitude"] == pytest.approx(15.3694, abs=1e-4)
        assert r_sf.json()["location"]["longitude"] == pytest.approx(44.1910, abs=1e-4)
        assert "output=embed" in r_sf.json()["location"]["embed_url"]

        r_pub = await ac.get(f"/api/v1/public/tenants/{slug}/storefront")
        assert r_pub.status_code == 200
        pub_data = r_pub.json()
        assert pub_data["location"]["has_coordinates"] is True
        hall_loc = pub_data["halls"][0]["location"]
        assert hall_loc["inherited_from_tenant"] is True
        assert hall_loc["latitude"] == pytest.approx(15.3694, abs=1e-4)

        r_h_gps = await ac.patch(
            f"/api/v1/erp/halls/{hall.id}",
            headers=owner_hdr,
            json={"latitude": 15.3712, "longitude": 44.2055, "map_zoom": 18},
        )
        assert r_h_gps.status_code == 200
        assert r_h_gps.json()["location"]["inherited_from_tenant"] is False

        # 2. Broken bare Screenshot filename filtered out; .mp4 classified as video
        r_med_upd = await ac.put(
            f"/api/v1/venue/halls/{hall.id}/media",
            headers=owner_hdr,
            json={
                "cover_image_url": "Screenshot 2026-11-12 140000.png",
                "items": [
                    {"url": "Screenshot 2026-11-12 140001.png", "media_type": "image"},
                    {"url": f"/media/{slug}/halls/tour.mp4", "media_type": "image"},
                    {"url": f"/media/{slug}/halls/valid-cover.jpg", "media_type": "image"},
                ],
            },
        )
        assert r_med_upd.status_code == 200
        pub_media = (await ac.get(f"/api/v1/public/tenants/{slug}/storefront")).json()["media_gallery"]
        urls = [m["url"] for m in pub_media]
        assert not any("Screenshot" in u for u in urls)
        mp4_entry = next(m for m in pub_media if m["url"].endswith("tour.mp4"))
        assert mp4_entry["media_type"] == "video"

        # 3. Upload real MP4 magic bytes and verify HTTP 206 Partial Content byte-range streaming & traversal guard
        payload_bytes = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom" + b"".join(bytes([i % 256]) * 100 for i in range(10))[:976]  # 1,000 bytes
        r_up = await ac.post(
            "/api/v1/erp/uploads/media",
            headers=owner_hdr,
            data={"folder": "halls"},
            files={"file": ("tour.mp4", payload_bytes, "video/mp4")},
        )
        assert r_up.status_code == 200, r_up.text
        media_url = r_up.json()["url"]
        assert r_up.json()["media_type"] == "video"

        r_range = await ac.get(media_url, headers={"Range": "bytes=100-199"})
        assert r_range.status_code == 206
        assert r_range.headers["content-range"] == "bytes 100-199/1000"
        assert r_range.headers["accept-ranges"] == "bytes"
        assert r_range.content == payload_bytes[100:200]

        r_trav = await ac.get("/media/../../secrets.txt")
        assert r_trav.status_code == 404


@pytest.mark.asyncio
async def test_saas_tiers_quotas_governance_and_super_admin_overrides():
    slug_basic = f"p2-basic-{uuid.uuid4().hex[:6]}"
    t_basic, hall_b, owner_b, _, sa = await _seed_workspace(
        slug_basic,
        tier=SubscriptionTier.BASIC,
        max_halls=1,
        max_staff_users=1,  # owner already fills 1/1 seat
    )
    owner_hdr = {
        "Authorization": f"Bearer {create_access_token(owner_b.id, t_basic.id, UserType.INTERNAL_STAFF, StaffRole.OWNER)}",
        "X-Tenant-Slug": slug_basic,
    }
    sa_hdr = {"Authorization": f"Bearer {create_access_token(sa.id, None, UserType.SUPER_ADMIN)}"}

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        # 1. Public multi-currency plan catalog (Basic $79, Pro $199, Enterprise $499 across USD/SAR/YER)
        r_plans = await ac.get("/api/v1/public/plans?currency=YER")
        assert r_plans.status_code == 200
        plans = {p["tier"]: p for p in r_plans.json()}
        assert plans["BASIC"]["prices"]["USD"] == 79.0
        assert plans["PRO"]["prices"]["SAR"] == pytest.approx(199.0 * 3.75, abs=0.01)
        assert plans["ENTERPRISE"]["prices"]["YER"] == pytest.approx(499.0 * 530.0, abs=0.01)

        # 2. BASIC feature & quota enforcement
        assert (
            await ac.post("/api/v1/erp/halls", headers=owner_hdr, json={"name": "Second", "name_ar": "ثانية"})
        ).status_code == 409
        assert (
            await ac.post(
                "/api/v1/tenant/users",
                headers=owner_hdr,
                json={
                    "full_name": "Extra Staff",
                    "phone": "+967774556677",
                    "staff_role": "SALES",
                    "password": "Password123!",
                },
            )
        ).status_code == 403
        assert (await ac.get("/api/v1/sync/manifest", headers=owner_hdr)).status_code in (402, 403)

        # Create an event so we can verify AI contract gating cleanly
        start_dt = (datetime.now(timezone.utc) + timedelta(days=30)).replace(hour=17, minute=0, second=0, microsecond=0)
        r_ev = await ac.post(
            "/api/v1/bookings/hold",
            headers={"X-Tenant-Slug": slug_basic},
            json={
                "hall_id": str(hall_b.id),
                "start_time": start_dt.isoformat(),
                "end_time": (start_dt + timedelta(hours=4)).isoformat(),
                "client_full_name": "Tier Gate Client",
                "client_phone": "+967775123456",
            },
        )
        assert r_ev.status_code == 200
        ev_id = r_ev.json()["event_id"]
        assert (await ac.post(f"/api/v1/events/{ev_id}/contract/generate-ai", headers=owner_hdr)).status_code == 403

        # 3. Super Admin override requires mandatory reason (>=5 chars)
        r_no_reason = await ac.put(
            f"/api/v1/admin/tenants/{t_basic.id}/entitlements",
            headers=sa_hdr,
            json={"feature_overrides": {"ai_contracts": True}},
        )
        assert r_no_reason.status_code == 422

        r_override = await ac.put(
            f"/api/v1/admin/tenants/{t_basic.id}/entitlements",
            headers=sa_hdr,
            json={
                "feature_overrides": {"ai_contracts": True},
                "quota_overrides": {"max_halls": 3, "monthly_whatsapp_quota": 2},
                "reason": "VIP Ramadan pilot grant for flagship Sanaa client",
            },
        )
        assert r_override.status_code == 200, r_override.text
        assert r_override.json()["entitlements"]["features"]["ai_contracts"] is True
        assert r_override.json()["entitlements"]["quotas"]["max_halls"] == 3

        # Overridden feature & hall quota now succeed!
        assert (await ac.post(f"/api/v1/events/{ev_id}/contract/generate-ai", headers=owner_hdr)).status_code == 200
        assert (
            await ac.post(
                "/api/v1/erp/halls",
                headers=owner_hdr,
                json={"name": "VIP Lounge", "name_ar": "صالة كبار الشخصيات", "base_price": 600},
            )
        ).status_code == 200

        # 4. Platform Audit Logs & CSV Export
        r_logs = await ac.get(f"/api/v1/admin/audit-logs?tenant_id={t_basic.id}", headers=sa_hdr)
        assert r_logs.status_code == 200
        assert any(
            it["action"] == "TENANT_ENTITLEMENTS_UPDATED" and "VIP Ramadan pilot" in it["reason"]
            for it in r_logs.json()["items"]
        )
        r_csv = await ac.get(f"/api/v1/admin/audit-logs/export.csv?tenant_id={t_basic.id}", headers=sa_hdr)
        assert r_csv.status_code == 200
        assert "TENANT_ENTITLEMENTS_UPDATED" in r_csv.text

        # 5. Governance SUBSCRIPTION_UPGRADE approval applies tier defaults
        r_gov = await ac.post(
            "/api/v1/governance/change-requests",
            headers=owner_hdr,
            json={"target_entity_type": "TENANT", "proposed_values": {"subscription_tier": "ENTERPRISE"}},
        )
        assert r_gov.status_code == 200
        r_gov_ok = await ac.post(
            f"/api/v1/governance/change-requests/{r_gov.json()['id']}/resolve",
            headers=sa_hdr,
            json={"decision": "APPROVED", "remarks": "Payment confirmed for Enterprise upgrade"},
        )
        assert r_gov_ok.status_code == 200
        r_ent_now = await ac.get("/api/v1/erp/subscription/entitlements", headers=owner_hdr)
        assert r_ent_now.status_code == 200
        assert r_ent_now.json()["subscription_tier"] == "ENTERPRISE"
        assert r_ent_now.json()["features"]["offline_gate_sync"] is True
        assert (await ac.get("/api/v1/sync/manifest", headers=owner_hdr)).status_code == 200

        # 6. WhatsApp quota cap & month rollover reset + Suspended lock
        async with AsyncSessionLocal() as db:
            t_ref = (await db.execute(select(Tenant).where(Tenant.id == t_basic.id))).scalar_one()
            # Clear previous override so tier quota check applies cleanly, then set tight quota=1 via override
            t_ref.quota_overrides = {"monthly_whatsapp_quota": 1}
            t_ref.whatsapp_used_this_month = 1
            t_ref.whatsapp_quota_reset_at = datetime.utcnow().replace(day=1, hour=0, minute=0, second=0, microsecond=0)
            st_fail, _, _, err_fail = await CommsService._dispatch_whatsapp(db, "+967771001122", "Blocked", tenant=t_ref)
            assert st_fail == "QUOTA_EXCEEDED"
            assert "quota" in (err_fail or "").lower()

            # Simulate previous month -> rolls over cleanly
            t_ref.whatsapp_quota_reset_at = datetime(2020, 1, 1)
            st_ok, _, _, _ = await CommsService._dispatch_whatsapp(db, "+967771001122", "Allowed", tenant=t_ref)
            assert st_ok == "SIMULATED_FALLBACK"
            assert t_ref.whatsapp_used_this_month == 1

            t_ref.subscription_status = SubscriptionStatus.SUSPENDED
            t_ref.grace_ends_at = None
            await db.commit()

        assert (await ac.get("/api/v1/sync/manifest", headers=owner_hdr)).status_code in (402, 403)


@pytest.mark.asyncio
async def test_cross_realm_profile_avatar_upload_and_self_reset(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "MEDIA_DIR", str(tmp_path))
    slug = f"p2-prof-{uuid.uuid4().hex[:6]}"
    tenant, _, owner, client, sa = await _seed_workspace(slug)

    sa_hdr = {
        "Authorization": f"Bearer {create_access_token(sa.id, None, UserType.SUPER_ADMIN)}",
        "X-Portal-Realm": "PLATFORM",
    }
    owner_hdr = {
        "Authorization": f"Bearer {create_access_token(owner.id, tenant.id, UserType.INTERNAL_STAFF, StaffRole.OWNER)}",
        "X-Tenant-Slug": slug,
        "X-Portal-Realm": "STAFF",
    }
    client_hdr = {
        "Authorization": f"Bearer {create_access_token(client.id, tenant.id, UserType.CLIENT_PRIMARY)}",
        "X-Tenant-Slug": slug,
        "X-Portal-Realm": "CLIENT",
    }

    png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        # 1. Valid avatar upload across PLATFORM, STAFF, and CLIENT realms + persistence
        for hdr, expected_prefix in (
            (sa_hdr, "/media/platform/avatars/"),
            (owner_hdr, f"/media/{slug}/avatars/"),
            (client_hdr, f"/media/{slug}/avatars/"),
        ):
            r_up = await ac.post(
                "/api/v1/auth/me/avatar",
                headers=hdr,
                data={"persist": "true"},
                files={"file": ("avatar.png", png_bytes, "image/png")},
            )
            assert r_up.status_code == 200, r_up.text
            url = r_up.json()["url"]
            assert url.startswith(expected_prefix)
            assert r_up.json()["persisted"] is True

            r_me = await ac.get("/api/v1/auth/me", headers=hdr)
            assert r_me.status_code == 200
            assert r_me.json()["avatar_url"] == url

            r_serve = await ac.get(url)
            assert r_serve.status_code == 200
            assert r_serve.content == png_bytes

        # Client portal /me reflects persisted avatar_url
        r_pme = await ac.get("/api/v1/portal/me", headers=client_hdr)
        assert r_pme.status_code == 200
        assert r_pme.json()["user"]["avatar_url"].startswith(f"/media/{slug}/avatars/")

        # 2. Disallowed MIME & >5MB rejections + unsafe screenshot/svg rejection
        r_svg = await ac.post(
            "/api/v1/auth/me/avatar",
            headers=owner_hdr,
            files={"file": ("bad.svg", b"<svg></svg>", "image/svg+xml")},
        )
        assert r_svg.status_code == 400

        r_big = await ac.post(
            "/api/v1/auth/me/avatar",
            headers=owner_hdr,
            files={"file": ("big.png", b"\x89PNG\r\n\x1a\n" + b"a" * (5 * 1024 * 1024 + 10), "image/png")},
        )
        assert r_big.status_code == 413

        r_bad_url = await ac.patch(
            "/api/v1/auth/me",
            headers=owner_hdr,
            json={"avatar_url": "Screenshot 2026-11-30 120000.png"},
        )
        assert r_bad_url.status_code == 400

        # 3. Realm isolation strictly enforced across /auth/me & /auth/me/avatar
        assert (
            await ac.get("/api/v1/auth/me", headers={**owner_hdr, "X-Portal-Realm": "CLIENT"})
        ).status_code == 403
        assert (
            await ac.patch(
                "/api/v1/auth/me",
                headers={**client_hdr, "X-Portal-Realm": "STAFF"},
                json={"full_name": "Realm Escalation"},
            )
        ).status_code == 403

        # 4. Profile update + remove avatar
        r_upd = await ac.patch(
            "/api/v1/auth/me",
            headers=owner_hdr,
            json={"full_name": "Updated Owner Name", "preferred_lang": "en", "avatar_url": ""},
        )
        assert r_upd.status_code == 200
        assert r_upd.json()["user"]["full_name"] == "Updated Owner Name"
        assert r_upd.json()["user"]["preferred_lang"] == "en"
        assert r_upd.json()["user"]["avatar_url"] is None


@pytest.mark.asyncio
async def test_public_agenda_opt_in_admin_moderation_and_privacy_isolation():
    slug = f"p2-ag-{uuid.uuid4().hex[:6]}"
    tenant, hall, owner, client, _ = await _seed_workspace(slug)
    clear_endpoint_rate_limits()

    owner_tok = create_access_token(owner.id, tenant.id, UserType.INTERNAL_STAFF, StaffRole.OWNER)
    client_tok = create_access_token(client.id, tenant.id, UserType.CLIENT_PRIMARY, None)
    owner_hdr = {"Authorization": f"Bearer {owner_tok}", "X-Tenant-Slug": slug, "X-Portal-Realm": "STAFF"}
    client_hdr = {"Authorization": f"Bearer {client_tok}", "X-Tenant-Slug": slug, "X-Portal-Realm": "CLIENT"}

    base_day = (datetime.now(timezone.utc) + timedelta(days=20)).date()
    start_a = f"{base_day.isoformat()}T17:00:00"
    end_a = f"{base_day.isoformat()}T23:00:00"
    start_b = f"{(base_day + timedelta(days=2)).isoformat()}T17:00:00"
    end_b = f"{(base_day + timedelta(days=2)).isoformat()}T23:00:00"

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        # 1. Default safe opt-out: private booking must not publish even when confirmed
        r_priv = await ac.post(
            "/api/v1/bookings/hold",
            headers={"X-Tenant-Slug": slug},
            json={
                "hall_id": str(hall.id),
                "event_title": "Private Family Reception",
                "event_type": "WEDDING",
                "start_time": start_a,
                "end_time": end_a,
                "guest_count": 320,
                "client_full_name": client.full_name,
                "client_phone": client.phone,
                "client_email": client.email,
                "payment_mode": "HOLD_48H",
            },
        )
        assert r_priv.status_code == 200, r_priv.text
        priv_id = r_priv.json()["event_id"]
        assert r_priv.json()["booking"]["show_on_public_agenda"] is False
        assert r_priv.json()["booking"]["public_agenda_status"] == "NONE"

        r_confirm_a = await ac.post(
            f"/api/v1/bookings/events/{priv_id}/status",
            headers=owner_hdr,
            json={"status": "CONFIRMED"},
        )
        assert r_confirm_a.status_code == 200

        # Admin cannot approve an opted-out event
        r_bad_approve = await ac.post(
            f"/api/v1/erp/bookings/{priv_id}/public-agenda",
            headers=owner_hdr,
            json={"action": "APPROVE"},
        )
        assert r_bad_approve.status_code == 409

        # 2. Client opted-in booking with phone/email accidentally inside title
        r_pub = await ac.post(
            "/api/v1/bookings/hold",
            headers={"X-Tenant-Slug": slug},
            json={
                "hall_id": str(hall.id),
                "event_title": f"Annual Tech Gala {client.phone} {client.email}",
                "event_type": "CONFERENCE",
                "start_time": start_b,
                "end_time": end_b,
                "guest_count": 410,
                "client_full_name": client.full_name,
                "client_phone": client.phone,
                "client_email": client.email,
                "payment_mode": "HOLD_48H",
                "show_on_public_agenda": True,
                "public_agenda_display_mode": "EVENT_AND_HALL",
            },
        )
        assert r_pub.status_code == 200, r_pub.text
        pub_id = r_pub.json()["event_id"]
        pub_code = r_pub.json()["event_code"]
        assert r_pub.json()["booking"]["show_on_public_agenda"] is True
        assert r_pub.json()["booking"]["public_agenda_status"] == "PENDING"

        # Temporarily disable approval requirement while still HOLD_48H -> must NOT appear publicly
        r_pol_auto = await ac.put(
            "/api/v1/erp/settings/public-agenda",
            headers=owner_hdr,
            json={"public_agenda_enabled": True, "public_agenda_requires_approval": False},
        )
        assert r_pol_auto.status_code == 200
        r_ag_hold = await ac.get(f"/api/v1/public/tenants/{slug}/agenda")
        assert r_ag_hold.status_code == 200
        assert all(it["id"] != pub_id for it in r_ag_hold.json()["items"])

        # Re-enable approval requirement, confirm booking -> stays hidden until admin APPROVE
        r_pol_strict = await ac.put(
            "/api/v1/erp/settings/public-agenda",
            headers=owner_hdr,
            json={"public_agenda_enabled": True, "public_agenda_requires_approval": True},
        )
        assert r_pol_strict.status_code == 200
        assert (
            await ac.post(
                f"/api/v1/bookings/events/{pub_id}/status",
                headers=owner_hdr,
                json={"status": "CONFIRMED"},
            )
        ).status_code == 200

        r_ag_pending = await ac.get(f"/api/v1/public/tenants/{slug}/agenda")
        assert r_ag_pending.status_code == 200
        assert r_ag_pending.json()["items"] == []

        # 3. Admin approves -> appears on tenant & global EventLedger Agenda with zero PII/financials
        r_ok_approve = await ac.post(
            f"/api/v1/erp/bookings/{pub_id}/public-agenda",
            headers=owner_hdr,
            json={"action": "APPROVE"},
        )
        assert r_ok_approve.status_code == 200
        assert r_ok_approve.json()["public_agenda_effective_state"] == "VISIBLE"

        for endpoint in (f"/api/v1/public/tenants/{slug}/agenda", "/api/v1/public/agenda"):
            r_ag = await ac.get(endpoint)
            assert r_ag.status_code == 200, r_ag.text
            items = [it for it in r_ag.json()["items"] if it["id"] == pub_id]
            assert len(items) == 1
            item = items[0]
            assert item["public_title"] == "Annual Tech Gala"
            raw_item = str(item)
            assert client.phone not in raw_item
            assert (client.email or "") not in raw_item
            assert client.full_name not in raw_item
            assert pub_code not in raw_item
            assert "guest_count" not in item
            assert "total_amount" not in item
            assert "client_phone" not in item

        # 4. CATEGORY_ONLY drops public_title from API payload itself once approved
        r_cat_only = await ac.patch(
            f"/api/v1/portal/events/{pub_id}/public-agenda",
            headers=client_hdr,
            json={"show_on_public_agenda": True, "public_agenda_display_mode": "CATEGORY_ONLY"},
        )
        assert r_cat_only.status_code == 200, r_cat_only.text
        r_ag_cat = await ac.get(f"/api/v1/public/tenants/{slug}/agenda")
        cat_item = next(it for it in r_ag_cat.json()["items"] if it["id"] == pub_id)
        assert cat_item["display_mode"] == "CATEGORY_ONLY"
        assert cat_item["public_title"] is None

        # 5. Admin HIDE overrides visibility and prevents client self-unhide; RESET restores PENDING
        assert (
            await ac.post(
                f"/api/v1/erp/bookings/{pub_id}/public-agenda",
                headers=owner_hdr,
                json={"action": "HIDE"},
            )
        ).status_code == 200
        r_self_unhide = await ac.patch(
            f"/api/v1/portal/events/{pub_id}/public-agenda",
            headers=client_hdr,
            json={"show_on_public_agenda": True, "public_agenda_display_mode": "EVENT_AND_HALL"},
        )
        assert r_self_unhide.status_code == 200
        assert r_self_unhide.json()["public_agenda_status"] == "HIDDEN"
        assert r_self_unhide.json()["public_agenda_effective_state"] == "HIDDEN_BY_ADMIN"
        assert (await ac.get(f"/api/v1/public/tenants/{slug}/agenda")).json()["items"] == []

        r_reset = await ac.post(
            f"/api/v1/erp/bookings/{pub_id}/public-agenda",
            headers=owner_hdr,
            json={"action": "RESET"},
        )
        assert r_reset.status_code == 200
        assert r_reset.json()["public_agenda_status"] == "PENDING"

        # 6. Disabling Public Agenda on tenant hides all items cleanly
        assert (
            await ac.put(
                "/api/v1/erp/settings/public-agenda",
                headers=owner_hdr,
                json={"public_agenda_enabled": False},
            )
        ).status_code == 200
        r_disabled = await ac.get(f"/api/v1/public/tenants/{slug}/agenda")
        assert r_disabled.status_code == 200
        assert r_disabled.json()["public_agenda_enabled"] is False
        assert r_disabled.json()["items"] == []

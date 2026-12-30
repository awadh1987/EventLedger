import asyncio
from datetime import timedelta
import uuid
from celery import Celery
from celery.schedules import crontab
from sqlalchemy import select
from app.core.config import settings
from app.core.database import AsyncSessionLocal, engine
from app.models.accounting import Invoice, InvoiceStatus, JournalEntry, PaymentMilestone
from app.models.base import utcnow
from app.models.events import Event, EventStatus, HOLD_EVENT_STATUSES, is_hold_status
from app.models.tenant import Tenant
from app.models.users import User
from app.services.accounting_service import DoubleEntryService
from app.services.backup_service import BackupService
from app.services.comms_service import CommsService
from app.services.hold_policy_service import HoldPolicyService

celery_app = Celery("eventledger_worker", broker=settings.REDIS_URL, backend=settings.REDIS_URL)
celery_app.conf.beat_schedule = {
    "sweep-overdue-48h-holds": {
        "task": "eventledger.sweep_overdue_48h_holds",
        "schedule": crontab(minute="*/5"),
    },
    "send-lifecycle-reminders": {
        "task": "eventledger.send_lifecycle_reminders",
        "schedule": crontab(minute=5),
    },
    "purge-expired-backups": {
        "task": "eventledger.purge_expired_backups",
        "schedule": crontab(minute=15, hour="*"),
    },
    "run-daily-backups": {
        "task": "eventledger.run_daily_backups",
        "schedule": crontab(minute=0, hour=2),
    },
    "run-weekly-backups": {
        "task": "eventledger.run_weekly_backups",
        "schedule": crontab(minute=30, hour=2, day_of_week="sun"),
    },
}


async def _expire_hold_async(event_id_str: str, hold_hours: int | None = None) -> str:
    event_id = uuid.UUID(event_id_str)
    async with AsyncSessionLocal() as db:
        ev = (
            await db.execute(select(Event).where(Event.id == event_id).with_for_update())
        ).scalar_one_or_none()
        if not ev or not is_hold_status(ev.status):
            return "SKIPPED"
        tenant = (await db.execute(select(Tenant).where(Tenant.id == ev.tenant_id))).scalar_one_or_none()
        # AUD-BIZ-005: Always re-check hold expiry (respecting extended hold_expires_at) under row lock.
        if tenant and not HoldPolicyService.is_hold_expired_unpaid(ev, tenant, now=utcnow()):
            return "NOT_EXPIRED"
        if hold_hours is None:
            effective_hours = int(HoldPolicyService.get_policy(tenant)["hold_window_hours"])
        else:
            effective_hours = max(1, int(hold_hours))

        inv = (
            await db.execute(
                select(Invoice)
                .where(Invoice.event_id == ev.id, Invoice.tenant_id == ev.tenant_id)
                .with_for_update()
            )
        ).scalar_one_or_none()
        if inv:
            milestones = (
                await db.execute(
                    select(PaymentMilestone)
                    .where(
                        PaymentMilestone.invoice_id == inv.id,
                        PaymentMilestone.tenant_id == ev.tenant_id,
                    )
                    .with_for_update()
                )
            ).scalars().all()
            if any(m.status in {"PAID", "UNDER_REVIEW", "VERIFIED"} or float(m.paid_amount) > 0 for m in milestones):
                return "PAID_OR_UNDER_REVIEW"

            accrual_je = (
                await db.execute(
                    select(JournalEntry).where(
                        JournalEntry.tenant_id == ev.tenant_id,
                        JournalEntry.idempotency_key == f"INV_ACCRUAL:{inv.id}",
                        JournalEntry.status == "POSTED",
                    )
                )
            ).scalar_one_or_none()
            if accrual_je:
                await DoubleEntryService.reverse_entry(
                    db=db,
                    tenant_id=ev.tenant_id,
                    user_id=ev.primary_client_id,
                    entry_id=accrual_je.id,
                    reason=f"{effective_hours}h unpaid hold expired",
                    commit=False,
                )
            inv.status = InvoiceStatus.VOIDED

        ev.status = EventStatus.CANCELLED
        client = (await db.execute(select(User).where(User.id == ev.primary_client_id))).scalar_one_or_none()
        if client:
            lang = "en" if (client.preferred_lang or "ar").lower().startswith("en") else "ar"
            await CommsService.notify_and_whatsapp(
                db,
                ev.tenant_id,
                title=f"انتهاء مهلة الحجز المؤقت · {ev.event_code}" if lang == "ar" else f"Provisional Hold Expired · {ev.event_code}",
                content=(
                    f"تم إلغاء الحجز المؤقت {ev.event_code} لانتهاء مهلة الـ {effective_hours} ساعة دون سداد دفعة التأكيد."
                    if lang == "ar"
                    else f"Provisional hold {ev.event_code} was cancelled automatically after {effective_hours} hours without deposit settlement."
                ),
                category="HOLD_EXPIRED",
                template_key="HOLD_EXPIRED_48H",
                event_id=ev.id,
                recipient_user_id=client.id,
                recipient_phone=client.phone,
                recipient_email=client.email,
                send_whatsapp=True,
                send_email=bool(client.email),
                locale=lang,
            )
        if tenant:
            await CommsService.notify_tenant_staff(
                db,
                tenant,
                title=f"انتهاء مهلة حجز مؤقت · {ev.event_code}",
                content=f"تم إلغاء الحجز المؤقت {ev.event_code} تلقائياً لانتهاء مهلة الـ {effective_hours} ساعة.",
                category="HOLD_EXPIRED",
                template_key="HOLD_EXPIRED_48H",
                event_id=ev.id,
                send_whatsapp_alert=True,
                send_email_alert=False,
            )
        await db.commit()
        return "EXPIRED_AND_CANCELLED"


async def sweep_overdue_holds_async() -> dict:
    now = utcnow()
    checked = 0
    expired = 0
    skipped_paid = 0
    async with AsyncSessionLocal() as db:
        tenants = (await db.execute(select(Tenant).where(Tenant.is_active == True))).scalars().all()  # noqa: E712
        overdue_items: list[tuple[str, int]] = []
        for t in tenants:
            policy = HoldPolicyService.get_policy(t)
            if not policy.get("auto_release_enabled", True):
                continue
            eff_h = int(policy["hold_window_hours"])
            rows = (
                await db.execute(
                    select(Event).where(
                        Event.tenant_id == t.id,
                        Event.status.in_(HOLD_EVENT_STATUSES),
                    )
                )
            ).scalars().all()
            for ev in rows:
                if HoldPolicyService.is_hold_expired_unpaid(ev, t, now=now):
                    overdue_items.append((str(ev.id), eff_h))
    for eid_str, eff_h in overdue_items:
        checked += 1
        outcome = await _expire_hold_async(eid_str, hold_hours=eff_h)
        if outcome == "EXPIRED_AND_CANCELLED":
            expired += 1
        elif outcome == "PAID_OR_UNDER_REVIEW":
            skipped_paid += 1
    return {"checked": checked, "expired": expired, "skipped_paid_or_review": skipped_paid}


sweep_overdue_48h_holds_async = sweep_overdue_holds_async


async def _process_all_lifecycle_reminders_async() -> dict:
    hold_sweep = await sweep_overdue_holds_async()
    summary = {"tenants": 0, "reminded_holds": 0, "reminded_events": 0, "hold_sweep": hold_sweep}
    async with AsyncSessionLocal() as db:
        tenants = (await db.execute(select(Tenant).where(Tenant.is_active == True))).scalars().all()  # noqa: E712
        for t in tenants:
            res = await CommsService.process_tenant_lifecycle_reminders(db, t)
            summary["tenants"] += 1
            summary["reminded_holds"] += res["reminded_holds"]
            summary["reminded_events"] += res["reminded_events"]
        await db.commit()
    return summary


def _run_worker_coro(coro):
    """Execute an async Celery task and dispose pooled asyncpg connections before loop close."""
    async def _runner():
        try:
            return await coro
        finally:
            await engine.dispose()

    return asyncio.run(_runner())


@celery_app.task(
    name="eventledger.expire_unpaid_48h_hold",
    autoretry_for=(Exception,),
    retry_backoff=True,
    max_retries=3,
    soft_time_limit=120,
    time_limit=180,
)
def expire_unpaid_48h_hold(event_id: str) -> str:
    return _run_worker_coro(_expire_hold_async(event_id))


@celery_app.task(
    name="eventledger.sweep_overdue_48h_holds",
    autoretry_for=(Exception,),
    retry_backoff=True,
    max_retries=2,
    soft_time_limit=240,
    time_limit=300,
)
def sweep_overdue_48h_holds() -> dict:
    return _run_worker_coro(sweep_overdue_48h_holds_async())


@celery_app.task(name="eventledger.send_lifecycle_reminders")
def send_lifecycle_reminders() -> dict:
    return _run_worker_coro(_process_all_lifecycle_reminders_async())


async def purge_expired_backups_async() -> dict:
    async with AsyncSessionLocal() as db:
        res = await BackupService.purge_expired_backups(db, actor=None)
        await db.commit()
        return res


async def run_daily_backups_async() -> dict:
    return await BackupService.run_scheduled_backups_and_cleanup(force_trigger=None)


async def run_weekly_backups_async() -> dict:
    return await BackupService.run_scheduled_backups_and_cleanup(force_trigger="WEEKLY")


@celery_app.task(name="eventledger.purge_expired_backups")
def purge_expired_backups_task() -> dict:
    return _run_worker_coro(purge_expired_backups_async())


@celery_app.task(name="eventledger.run_daily_backups")
def run_daily_backups_task() -> dict:
    return _run_worker_coro(run_daily_backups_async())


@celery_app.task(name="eventledger.run_weekly_backups")
def run_weekly_backups_task() -> dict:
    return _run_worker_coro(run_weekly_backups_async())

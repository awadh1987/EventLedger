"""Wave 3 staged additive migration: FK indexes, journal CHECK constraints, duplicate index drop, workspace tables.

STAGED ONLY — Do NOT apply automatically during Stage B remediation; apply in controlled cutover window.

Revision ID: e91c4a82b710
Revises: d49e2b15f832
Create Date: 2026-12-30
"""

from alembic import op
import sqlalchemy as sa

revision = "e91c4a82b710"
down_revision = "d49e2b15f832"
branch_labels = None
depends_on = None

# Core missing FK leading indexes identified in 04-DATABASE-AUDIT.md (AUD-DB-002)
_FK_INDEXES = [
    ("ix_events_hall_id", "events", "hall_id"),
    ("ix_events_primary_client_id", "events", "primary_client_id"),
    ("ix_journal_lines_account_id", "journal_lines", "account_id"),
    ("ix_event_inventory_allocations_item_id", "event_inventory_allocations", "item_id"),
    ("ix_event_guests_gate_pass_id", "event_guests", "gate_pass_id"),
    ("ix_event_expenses_account_id", "event_expenses", "account_id"),
    ("ix_event_expenses_journal_entry_id", "event_expenses", "journal_entry_id"),
    ("ix_approval_requests_requested_by_id", "approval_requests", "requested_by_id"),
    ("ix_approval_requests_approved_by_id", "approval_requests", "approved_by_id"),
    ("ix_audit_logs_actor_id", "audit_logs", "actor_id"),
    ("ix_notification_logs_event_id", "notification_logs", "event_id"),
    ("ix_damage_inspections_inspected_by_id", "damage_inspections", "inspected_by_id"),
]


def upgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"

    # 1. Add missing FK leading indexes (idempotent)
    if is_pg:
        for idx_name, tbl, col in _FK_INDEXES:
            op.execute(sa.text(f'CREATE INDEX IF NOT EXISTS "{idx_name}" ON "{tbl}" ("{col}")'))

        # 2. Enforce non-negative debit/credit CHECK constraints on journal_lines (AUD-DB-002)
        op.execute(
            sa.text(
                """
                DO $$
                BEGIN
                    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_journal_line_debit_nonneg') THEN
                        ALTER TABLE journal_lines
                            ADD CONSTRAINT ck_journal_line_debit_nonneg CHECK (debit >= 0);
                    END IF;
                    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_journal_line_credit_nonneg') THEN
                        ALTER TABLE journal_lines
                            ADD CONSTRAINT ck_journal_line_credit_nonneg CHECK (credit >= 0);
                    END IF;
                END $$;
                """
            )
        )

        # 3. Drop redundant non-unique index on tenant_communication_settings(tenant_id) (AUD-DB-003)
        op.execute(sa.text("DROP INDEX IF EXISTS ix_tenant_communication_settings_tenant_id"))

        # 4. Formalize runtime-created workspace webhook & custom domain tables in Alembic (AUD-DB-002)
        op.execute(
            sa.text(
                """
                CREATE TABLE IF NOT EXISTS workspace_webhooks (
                    id TEXT PRIMARY KEY,
                    workspace_slug TEXT NOT NULL,
                    name TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    target_url TEXT NOT NULL,
                    events_json TEXT NOT NULL DEFAULT '[]',
                    signing_secret TEXT NOT NULL,
                    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
                    last_status_code INT,
                    last_latency_ms INT,
                    last_error TEXT NOT NULL DEFAULT '',
                    last_triggered_at TIMESTAMPTZ,
                    created_by TEXT NOT NULL DEFAULT '',
                    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
                )
                """
            )
        )
        op.execute(
            sa.text(
                """
                CREATE TABLE IF NOT EXISTS workspace_webhook_deliveries (
                    id TEXT PRIMARY KEY,
                    delivery_id TEXT NOT NULL,
                    webhook_id TEXT NOT NULL,
                    workspace_slug TEXT NOT NULL,
                    event_type TEXT NOT NULL,
                    payload_json TEXT NOT NULL DEFAULT '{}',
                    response_status INT,
                    latency_ms INT,
                    error_message TEXT NOT NULL DEFAULT '',
                    attempt_count INT NOT NULL DEFAULT 1,
                    status TEXT NOT NULL DEFAULT 'pending',
                    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
                )
                """
            )
        )
        op.execute(
            sa.text(
                """
                CREATE TABLE IF NOT EXISTS workspace_custom_domains (
                    id TEXT PRIMARY KEY,
                    workspace_slug TEXT NOT NULL,
                    domain TEXT NOT NULL UNIQUE,
                    verification_token TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'PENDING_DNS',
                    ssl_status TEXT NOT NULL DEFAULT 'PENDING',
                    is_primary BOOLEAN NOT NULL DEFAULT TRUE,
                    last_checked_at TIMESTAMPTZ,
                    verified_at TIMESTAMPTZ,
                    last_error TEXT NOT NULL DEFAULT '',
                    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
                )
                """
            )
        )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute(sa.text("DROP TABLE IF EXISTS workspace_custom_domains"))
        op.execute(sa.text("DROP TABLE IF EXISTS workspace_webhook_deliveries"))
        op.execute(sa.text("DROP TABLE IF EXISTS workspace_webhooks"))
        op.execute(sa.text("ALTER TABLE journal_lines DROP CONSTRAINT IF EXISTS ck_journal_line_debit_nonneg"))
        op.execute(sa.text("ALTER TABLE journal_lines DROP CONSTRAINT IF EXISTS ck_journal_line_credit_nonneg"))
        for idx_name, _, _ in _FK_INDEXES:
            op.execute(sa.text(f'DROP INDEX IF EXISTS "{idx_name}"'))

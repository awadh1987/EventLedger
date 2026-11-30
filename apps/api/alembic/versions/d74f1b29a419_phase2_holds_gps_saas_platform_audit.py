"""Phase 2 hardening: event holds, tenant/hall GPS, SaaS quotas/overrides, and platform_audit_logs.

Revision ID: d74f1b29a419
Revises: c63e9a84f318
Create Date: 2026-11-30 19:50:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "d74f1b29a419"
down_revision: Union[str, Sequence[str], None] = "c63e9a84f318"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _table_exists(bind, table_name: str) -> bool:
    insp = sa.inspect(bind)
    return table_name in insp.get_table_names()


def _column_exists(bind, table_name: str, column_name: str) -> bool:
    insp = sa.inspect(bind)
    if table_name not in insp.get_table_names():
        return False
    return any(col["name"] == column_name for col in insp.get_columns(table_name))


def _index_exists(bind, table_name: str, index_name: str) -> bool:
    insp = sa.inspect(bind)
    if table_name not in insp.get_table_names():
        return False
    return any(idx.get("name") == index_name for idx in insp.get_indexes(table_name))


def upgrade() -> None:
    bind = op.get_bind()

    # 1. events: hold_expires_at & client_ip
    if not _column_exists(bind, "events", "hold_expires_at"):
        op.add_column("events", sa.Column("hold_expires_at", sa.DateTime(), nullable=True))
    if not _column_exists(bind, "events", "client_ip"):
        op.add_column("events", sa.Column("client_ip", sa.String(length=64), nullable=True))
    if not _index_exists(bind, "events", "ix_events_hold_expires_at"):
        op.create_index("ix_events_hold_expires_at", "events", ["hold_expires_at"], unique=False)
    if not _index_exists(bind, "events", "ix_events_client_ip"):
        op.create_index("ix_events_client_ip", "events", ["client_ip"], unique=False)

    # 2. tenants: SaaS quota/override columns + GPS/location columns
    tenant_columns = [
        ("max_staff_users", sa.Integer(), False, sa.text("5")),
        ("max_monthly_bookings", sa.Integer(), False, sa.text("50")),
        ("whatsapp_quota_reset_at", sa.DateTime(), True, None),
        ("grace_ends_at", sa.DateTime(), True, None),
        ("billing_currency", sa.String(length=3), False, sa.text("'USD'")),
        ("custom_monthly_price", sa.Numeric(14, 2), True, None),
        ("feature_overrides", sa.JSON(), False, sa.text("'{}'")),
        ("quota_overrides", sa.JSON(), False, sa.text("'{}'")),
        ("latitude", sa.Numeric(10, 7), True, None),
        ("longitude", sa.Numeric(10, 7), True, None),
        ("map_zoom", sa.Integer(), False, sa.text("15")),
        ("google_maps_url", sa.String(length=1024), True, None),
        ("plus_code", sa.String(length=32), True, None),
        ("city_ar", sa.String(length=120), True, None),
        ("city_en", sa.String(length=120), True, None),
        ("address_ar", sa.String(length=500), True, None),
        ("address_en", sa.String(length=500), True, None),
    ]
    for name, col_type, nullable, server_default in tenant_columns:
        if not _column_exists(bind, "tenants", name):
            op.add_column(
                "tenants",
                sa.Column(name, col_type, nullable=nullable, server_default=server_default),
            )

    # 3. halls: optional GPS/location override columns
    hall_columns = [
        ("latitude", sa.Numeric(10, 7), True),
        ("longitude", sa.Numeric(10, 7), True),
        ("map_zoom", sa.Integer(), True),
        ("google_maps_url", sa.String(length=1024), True),
        ("plus_code", sa.String(length=32), True),
        ("city_ar", sa.String(length=120), True),
        ("city_en", sa.String(length=120), True),
        ("address_ar", sa.String(length=500), True),
        ("address_en", sa.String(length=500), True),
    ]
    for name, col_type, nullable in hall_columns:
        if not _column_exists(bind, "halls", name):
            op.add_column("halls", sa.Column(name, col_type, nullable=nullable))

    # 4. platform_audit_logs: append-only Super Admin audit ledger
    if not _table_exists(bind, "platform_audit_logs"):
        op.create_table(
            "platform_audit_logs",
            sa.Column("id", sa.Uuid(), nullable=False),
            sa.Column("actor_id", sa.Uuid(), nullable=True),
            sa.Column("actor_email", sa.String(length=255), nullable=True),
            sa.Column("target_tenant_id", sa.Uuid(), nullable=True),
            sa.Column("action", sa.String(length=80), nullable=False),
            sa.Column("reason", sa.Text(), nullable=False),
            sa.Column("previous_state", sa.JSON(), nullable=True),
            sa.Column("new_state", sa.JSON(), nullable=True),
            sa.Column("ip_address", sa.String(length=64), nullable=True),
            sa.Column("user_agent", sa.String(length=512), nullable=True),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["actor_id"], ["users.id"], ondelete="SET NULL"),
            sa.ForeignKeyConstraint(["target_tenant_id"], ["tenants.id"], ondelete="SET NULL"),
            sa.PrimaryKeyConstraint("id"),
        )
    for idx_name, cols in [
        ("ix_platform_audit_logs_actor_id", ["actor_id"]),
        ("ix_platform_audit_logs_target_tenant_id", ["target_tenant_id"]),
        ("ix_platform_audit_logs_action", ["action"]),
        ("ix_platform_audit_logs_created_at", ["created_at"]),
    ]:
        if not _index_exists(bind, "platform_audit_logs", idx_name):
            op.create_index(idx_name, "platform_audit_logs", cols, unique=False)


def downgrade() -> None:
    bind = op.get_bind()

    if _table_exists(bind, "platform_audit_logs"):
        for idx_name in [
            "ix_platform_audit_logs_created_at",
            "ix_platform_audit_logs_action",
            "ix_platform_audit_logs_target_tenant_id",
            "ix_platform_audit_logs_actor_id",
        ]:
            if _index_exists(bind, "platform_audit_logs", idx_name):
                op.drop_index(idx_name, table_name="platform_audit_logs")
        op.drop_table("platform_audit_logs")

    hall_drop = [
        c
        for c in (
            "address_en",
            "address_ar",
            "city_en",
            "city_ar",
            "plus_code",
            "google_maps_url",
            "map_zoom",
            "longitude",
            "latitude",
        )
        if _column_exists(bind, "halls", c)
    ]
    if hall_drop:
        with op.batch_alter_table("halls") as batch_op:
            for col in hall_drop:
                batch_op.drop_column(col)

    tenant_drop = [
        c
        for c in (
            "address_en",
            "address_ar",
            "city_en",
            "city_ar",
            "plus_code",
            "google_maps_url",
            "map_zoom",
            "longitude",
            "latitude",
            "quota_overrides",
            "feature_overrides",
            "custom_monthly_price",
            "billing_currency",
            "grace_ends_at",
            "whatsapp_quota_reset_at",
            "max_monthly_bookings",
            "max_staff_users",
        )
        if _column_exists(bind, "tenants", c)
    ]
    if tenant_drop:
        with op.batch_alter_table("tenants") as batch_op:
            for col in tenant_drop:
                batch_op.drop_column(col)

    for idx_name in ("ix_events_client_ip", "ix_events_hold_expires_at"):
        if _index_exists(bind, "events", idx_name):
            op.drop_index(idx_name, table_name="events")

    event_drop = [c for c in ("client_ip", "hold_expires_at") if _column_exists(bind, "events", c)]
    if event_drop:
        with op.batch_alter_table("events") as batch_op:
            for col in event_drop:
                batch_op.drop_column(col)

"""Add optional Public Agenda client opt-in & tenant admin moderation columns.

Revision ID: f91c4d82a631
Revises: e85a2c31b520
Create Date: 2026-11-30 23:35:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "f91c4d82a631"
down_revision: Union[str, Sequence[str], None] = "e85a2c31b520"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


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

    tenant_cols = [
        ("public_agenda_enabled", sa.Boolean(), False, sa.true()),
        ("public_agenda_requires_approval", sa.Boolean(), False, sa.true()),
    ]
    for col_name, col_type, nullable, default in tenant_cols:
        if not _column_exists(bind, "tenants", col_name):
            op.add_column(
                "tenants",
                sa.Column(col_name, col_type, nullable=nullable, server_default=default),
            )

    event_cols = [
        ("show_on_public_agenda", sa.Boolean(), False, sa.false()),
        ("public_agenda_display_mode", sa.String(length=32), False, "EVENT_AND_HALL"),
        ("public_agenda_status", sa.String(length=32), False, "NONE"),
        ("public_agenda_moderated_by_id", sa.Uuid(), True, None),
        ("public_agenda_moderated_at", sa.DateTime(), True, None),
    ]
    for col_name, col_type, nullable, default in event_cols:
        if not _column_exists(bind, "events", col_name):
            op.add_column(
                "events",
                sa.Column(col_name, col_type, nullable=nullable, server_default=default),
            )

    if not _index_exists(bind, "events", "ix_events_show_on_public_agenda"):
        op.create_index("ix_events_show_on_public_agenda", "events", ["show_on_public_agenda"], unique=False)
    if not _index_exists(bind, "events", "ix_events_public_agenda_status"):
        op.create_index("ix_events_public_agenda_status", "events", ["public_agenda_status"], unique=False)


def downgrade() -> None:
    bind = op.get_bind()

    for idx_name in ("ix_events_public_agenda_status", "ix_events_show_on_public_agenda"):
        if _index_exists(bind, "events", idx_name):
            op.drop_index(idx_name, table_name="events")

    with op.batch_alter_table("events") as batch_op:
        for col_name in (
            "public_agenda_moderated_at",
            "public_agenda_moderated_by_id",
            "public_agenda_status",
            "public_agenda_display_mode",
            "show_on_public_agenda",
        ):
            if _column_exists(bind, "events", col_name):
                batch_op.drop_column(col_name)

    with op.batch_alter_table("tenants") as batch_op:
        for col_name in ("public_agenda_requires_approval", "public_agenda_enabled"):
            if _column_exists(bind, "tenants", col_name):
                batch_op.drop_column(col_name)

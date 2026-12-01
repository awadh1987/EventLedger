"""Normalize legacy HOLD_48H event statuses to active HOLD_12H.

Revision ID: c38d1a04e721
Revises: b25c9f03d416
Create Date: 2026-12-01 03:28:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "c38d1a04e721"
down_revision: Union[str, Sequence[str], None] = "b25c9f03d416"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        with op.get_context().autocommit_block():
            op.execute("ALTER TYPE eventstatus ADD VALUE IF NOT EXISTS 'HOLD_12H'")
        op.execute("UPDATE events SET status = 'HOLD_12H' WHERE status = 'HOLD_48H'")
        op.execute(
            "UPDATE events SET hold_expires_at = created_at + INTERVAL '12 hours' "
            "WHERE status = 'HOLD_12H' AND hold_expires_at IS NULL"
        )
    else:
        with op.batch_alter_table("events") as batch_op:
            batch_op.alter_column(
                "status",
                existing_type=sa.Enum(
                    "INQUIRY",
                    "HOLD_48H",
                    "CONTRACT_PENDING",
                    "CONFIRMED",
                    "COMPLETED",
                    "CLOSED",
                    "CANCELLED",
                    name="eventstatus",
                ),
                type_=sa.Enum(
                    "INQUIRY",
                    "HOLD_12H",
                    "HOLD_48H",
                    "CONTRACT_PENDING",
                    "CONFIRMED",
                    "COMPLETED",
                    "CLOSED",
                    "CANCELLED",
                    name="eventstatus",
                ),
                existing_nullable=False,
            )
        op.execute("UPDATE events SET status = 'HOLD_12H' WHERE status = 'HOLD_48H'")
        op.execute(
            "UPDATE events SET hold_expires_at = datetime(created_at, '+12 hours') "
            "WHERE status = 'HOLD_12H' AND hold_expires_at IS NULL"
        )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute("UPDATE events SET status = 'HOLD_48H' WHERE status = 'HOLD_12H'")
    else:
        op.execute("UPDATE events SET status = 'HOLD_48H' WHERE status = 'HOLD_12H'")
        with op.batch_alter_table("events") as batch_op:
            batch_op.alter_column(
                "status",
                existing_type=sa.Enum(
                    "INQUIRY",
                    "HOLD_12H",
                    "HOLD_48H",
                    "CONTRACT_PENDING",
                    "CONFIRMED",
                    "COMPLETED",
                    "CLOSED",
                    "CANCELLED",
                    name="eventstatus",
                ),
                type_=sa.Enum(
                    "INQUIRY",
                    "HOLD_48H",
                    "CONTRACT_PENDING",
                    "CONFIRMED",
                    "COMPLETED",
                    "CLOSED",
                    "CANCELLED",
                    name="eventstatus",
                ),
                existing_nullable=False,
            )

"""Add User.avatar_url column for cross-realm user profile photos.

Revision ID: e85a2c31b520
Revises: d74f1b29a419
Create Date: 2026-11-30 23:05:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "e85a2c31b520"
down_revision: Union[str, Sequence[str], None] = "d74f1b29a419"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _column_exists(bind, table_name: str, column_name: str) -> bool:
    insp = sa.inspect(bind)
    if table_name not in insp.get_table_names():
        return False
    return any(col["name"] == column_name for col in insp.get_columns(table_name))


def upgrade() -> None:
    bind = op.get_bind()
    if not _column_exists(bind, "users", "avatar_url"):
        op.add_column("users", sa.Column("avatar_url", sa.String(length=512), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    if _column_exists(bind, "users", "avatar_url"):
        with op.batch_alter_table("users") as batch_op:
            batch_op.drop_column("avatar_url")

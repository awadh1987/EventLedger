"""Add backup_records table for automated daily/weekly/manual backups and 7-day purge.

Revision ID: a14b8e92c305
Revises: f91c4d82a631
Create Date: 2026-12-01 01:05:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "a14b8e92c305"
down_revision: Union[str, Sequence[str], None] = "f91c4d82a631"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _table_exists(bind, table_name: str) -> bool:
    insp = sa.inspect(bind)
    return table_name in insp.get_table_names()


def _index_exists(bind, table_name: str, index_name: str) -> bool:
    insp = sa.inspect(bind)
    if table_name not in insp.get_table_names():
        return False
    return any(idx.get("name") == index_name for idx in insp.get_indexes(table_name))


def upgrade() -> None:
    bind = op.get_bind()

    if not _table_exists(bind, "backup_records"):
        op.create_table(
            "backup_records",
            sa.Column("id", sa.Uuid(), nullable=False),
            sa.Column("scope", sa.String(length=32), nullable=False),
            sa.Column("tenant_id", sa.Uuid(), nullable=True),
            sa.Column("trigger_type", sa.String(length=32), nullable=False),
            sa.Column("status", sa.String(length=32), nullable=False, server_default="COMPLETED"),
            sa.Column("file_path", sa.String(length=1024), nullable=False),
            sa.Column("file_size_bytes", sa.BigInteger(), nullable=False, server_default="0"),
            sa.Column("sha256_checksum", sa.String(length=64), nullable=False),
            sa.Column("created_by_id", sa.Uuid(), nullable=True),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("expires_at", sa.DateTime(), nullable=False),
            sa.Column("downloaded_at", sa.DateTime(), nullable=True),
            sa.Column("notes", sa.Text(), nullable=True),
            sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"], ondelete="CASCADE"),
            sa.ForeignKeyConstraint(["created_by_id"], ["users.id"], ondelete="SET NULL"),
            sa.PrimaryKeyConstraint("id"),
        )

    indexes = [
        ("ix_backup_records_scope", ["scope"]),
        ("ix_backup_records_tenant_id", ["tenant_id"]),
        ("ix_backup_records_trigger_type", ["trigger_type"]),
        ("ix_backup_records_status", ["status"]),
        ("ix_backup_records_created_by_id", ["created_by_id"]),
        ("ix_backup_records_created_at", ["created_at"]),
        ("ix_backup_records_expires_at", ["expires_at"]),
    ]
    for idx_name, cols in indexes:
        if not _index_exists(bind, "backup_records", idx_name):
            op.create_index(idx_name, "backup_records", cols, unique=False)


def downgrade() -> None:
    bind = op.get_bind()
    for idx_name in (
        "ix_backup_records_expires_at",
        "ix_backup_records_created_at",
        "ix_backup_records_created_by_id",
        "ix_backup_records_status",
        "ix_backup_records_trigger_type",
        "ix_backup_records_tenant_id",
        "ix_backup_records_scope",
    ):
        if _index_exists(bind, "backup_records", idx_name):
            op.drop_index(idx_name, table_name="backup_records")

    if _table_exists(bind, "backup_records"):
        op.drop_table("backup_records")

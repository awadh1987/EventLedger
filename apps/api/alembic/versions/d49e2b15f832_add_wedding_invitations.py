"""Add wedding invitation registry, guestbook tables, and EventGuest invitation columns.

Revision ID: d49e2b15f832
Revises: c38d1a04e721
Create Date: 2026-12-30 11:36:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "d49e2b15f832"
down_revision: Union[str, Sequence[str], None] = "c38d1a04e721"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _table_exists(bind, table_name: str) -> bool:
    insp = sa.inspect(bind)
    return table_name in insp.get_table_names()


def _column_exists(bind, table_name: str, column_name: str) -> bool:
    insp = sa.inspect(bind)
    if table_name not in insp.get_table_names():
        return False
    return any(col.get("name") == column_name for col in insp.get_columns(table_name))


def _index_exists(bind, table_name: str, index_name: str) -> bool:
    insp = sa.inspect(bind)
    if table_name not in insp.get_table_names():
        return False
    return any(idx.get("name") == index_name for idx in insp.get_indexes(table_name))


def upgrade() -> None:
    bind = op.get_bind()

    # 1. Extend event_guests with nullable backward-compatible invitation columns
    if _table_exists(bind, "event_guests"):
        if not _column_exists(bind, "event_guests", "email"):
            op.add_column("event_guests", sa.Column("email", sa.String(length=160), nullable=True))
        if not _column_exists(bind, "event_guests", "pass_code"):
            op.add_column("event_guests", sa.Column("pass_code", sa.String(length=60), nullable=True))
        if not _column_exists(bind, "event_guests", "invitation_meta_json"):
            op.add_column("event_guests", sa.Column("invitation_meta_json", sa.JSON(), nullable=True))

        if not _index_exists(bind, "event_guests", "ix_event_guests_email"):
            op.create_index("ix_event_guests_email", "event_guests", ["email"], unique=False)
        if not _index_exists(bind, "event_guests", "ix_event_guests_pass_code"):
            op.create_index("ix_event_guests_pass_code", "event_guests", ["pass_code"], unique=False)

    # 2. Gift registry items scoped to (tenant_id, event_id, item_key)
    if not _table_exists(bind, "invitation_registry_items"):
        op.create_table(
            "invitation_registry_items",
            sa.Column("id", sa.Uuid(), nullable=False),
            sa.Column("tenant_id", sa.Uuid(), nullable=False),
            sa.Column("event_id", sa.Uuid(), nullable=False),
            sa.Column("item_key", sa.String(length=80), nullable=False),
            sa.Column("title", sa.String(length=255), nullable=False),
            sa.Column("title_ar", sa.String(length=255), nullable=False, server_default=""),
            sa.Column("maker", sa.String(length=255), nullable=False, server_default=""),
            sa.Column("maker_ar", sa.String(length=255), nullable=False, server_default=""),
            sa.Column("category", sa.String(length=60), nullable=False, server_default="Tableware"),
            sa.Column("price", sa.Numeric(precision=12, scale=2), nullable=False, server_default="0.00"),
            sa.Column("note", sa.Text(), nullable=False, server_default=""),
            sa.Column("note_ar", sa.Text(), nullable=False, server_default=""),
            sa.Column("image_url", sa.Text(), nullable=True),
            sa.Column("svg_motif", sa.String(length=40), nullable=False, server_default="plate"),
            sa.Column("reserved_by", sa.String(length=160), nullable=True),
            sa.Column("reserved_at", sa.String(length=32), nullable=True),
            sa.Column("reserved_note", sa.String(length=400), nullable=True),
            sa.Column("lifecycle", sa.String(length=20), nullable=False, server_default="ACTIVE"),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"], ondelete="CASCADE"),
            sa.ForeignKeyConstraint(["event_id"], ["events.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("tenant_id", "event_id", "item_key", name="uq_inv_registry_tenant_event_key"),
        )

    for idx_name, cols in (
        ("ix_invitation_registry_items_tenant_id", ["tenant_id"]),
        ("ix_invitation_registry_items_event_id", ["event_id"]),
        ("ix_invitation_registry_items_item_key", ["item_key"]),
    ):
        if not _index_exists(bind, "invitation_registry_items", idx_name):
            op.create_index(idx_name, "invitation_registry_items", cols, unique=False)

    # 3. Guestbook entries scoped to (tenant_id, event_id, entry_key)
    if not _table_exists(bind, "invitation_guestbook_entries"):
        op.create_table(
            "invitation_guestbook_entries",
            sa.Column("id", sa.Uuid(), nullable=False),
            sa.Column("tenant_id", sa.Uuid(), nullable=False),
            sa.Column("event_id", sa.Uuid(), nullable=False),
            sa.Column("entry_key", sa.String(length=80), nullable=False),
            sa.Column("name", sa.String(length=160), nullable=False),
            sa.Column("relation", sa.String(length=120), nullable=False, server_default="Wedding Guest"),
            sa.Column("message", sa.Text(), nullable=False),
            sa.Column("seal", sa.String(length=24), nullable=False, server_default="olive"),
            sa.Column("created_date", sa.String(length=20), nullable=False),
            sa.Column("is_seed", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("lifecycle", sa.String(length=20), nullable=False, server_default="ACTIVE"),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"], ondelete="CASCADE"),
            sa.ForeignKeyConstraint(["event_id"], ["events.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("tenant_id", "event_id", "entry_key", name="uq_inv_guestbook_tenant_event_key"),
        )

    for idx_name, cols in (
        ("ix_invitation_guestbook_entries_tenant_id", ["tenant_id"]),
        ("ix_invitation_guestbook_entries_event_id", ["event_id"]),
        ("ix_invitation_guestbook_entries_entry_key", ["entry_key"]),
    ):
        if not _index_exists(bind, "invitation_guestbook_entries", idx_name):
            op.create_index(idx_name, "invitation_guestbook_entries", cols, unique=False)


def downgrade() -> None:
    bind = op.get_bind()

    for idx_name in (
        "ix_invitation_guestbook_entries_entry_key",
        "ix_invitation_guestbook_entries_event_id",
        "ix_invitation_guestbook_entries_tenant_id",
    ):
        if _index_exists(bind, "invitation_guestbook_entries", idx_name):
            op.drop_index(idx_name, table_name="invitation_guestbook_entries")
    if _table_exists(bind, "invitation_guestbook_entries"):
        op.drop_table("invitation_guestbook_entries")

    for idx_name in (
        "ix_invitation_registry_items_item_key",
        "ix_invitation_registry_items_event_id",
        "ix_invitation_registry_items_tenant_id",
    ):
        if _index_exists(bind, "invitation_registry_items", idx_name):
            op.drop_index(idx_name, table_name="invitation_registry_items")
    if _table_exists(bind, "invitation_registry_items"):
        op.drop_table("invitation_registry_items")

    if _table_exists(bind, "event_guests"):
        if _index_exists(bind, "event_guests", "ix_event_guests_pass_code"):
            op.drop_index("ix_event_guests_pass_code", table_name="event_guests")
        if _index_exists(bind, "event_guests", "ix_event_guests_email"):
            op.drop_index("ix_event_guests_email", table_name="event_guests")
        if _column_exists(bind, "event_guests", "invitation_meta_json"):
            op.drop_column("event_guests", "invitation_meta_json")
        if _column_exists(bind, "event_guests", "pass_code"):
            op.drop_column("event_guests", "pass_code")
        if _column_exists(bind, "event_guests", "email"):
            op.drop_column("event_guests", "email")

"""Phase 7: Add multi-identity AI, coworker & voice executor agent tables.

Revision ID: b25c9f03d416
Revises: a14b8e92c305
Create Date: 2026-12-01 01:40:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "b25c9f03d416"
down_revision: Union[str, Sequence[str], None] = "a14b8e92c305"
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

    if not _table_exists(bind, "agent_conversations"):
        op.create_table(
            "agent_conversations",
            sa.Column("id", sa.Uuid(), nullable=False),
            sa.Column("tenant_id", sa.Uuid(), nullable=True),
            sa.Column("portal_realm", sa.String(length=24), nullable=False),
            sa.Column("user_id", sa.Uuid(), nullable=False),
            sa.Column("identity_mode", sa.String(length=40), nullable=False),
            sa.Column("title", sa.String(length=255), nullable=False),
            sa.Column("is_pinned", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("is_archived", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("archived_at", sa.DateTime(), nullable=True),
            sa.Column("last_message_at", sa.DateTime(), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"], ondelete="CASCADE"),
            sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id"),
        )

    for idx_name, cols in (
        ("ix_agent_conversations_tenant_id", ["tenant_id"]),
        ("ix_agent_conversations_portal_realm", ["portal_realm"]),
        ("ix_agent_conversations_user_id", ["user_id"]),
        ("ix_agent_conversations_is_archived", ["is_archived"]),
        ("ix_agent_conversations_is_deleted", ["is_deleted"]),
        ("ix_agent_conversations_last_message_at", ["last_message_at"]),
        ("ix_agent_conversations_created_at", ["created_at"]),
    ):
        if not _index_exists(bind, "agent_conversations", idx_name):
            op.create_index(idx_name, "agent_conversations", cols, unique=False)

    if not _table_exists(bind, "agent_messages"):
        op.create_table(
            "agent_messages",
            sa.Column("id", sa.Uuid(), nullable=False),
            sa.Column("conversation_id", sa.Uuid(), nullable=False),
            sa.Column("role", sa.String(length=24), nullable=False),
            sa.Column("content", sa.Text(), nullable=False),
            sa.Column("spoken_content", sa.Text(), nullable=True),
            sa.Column("input_mode", sa.String(length=24), nullable=False, server_default="text"),
            sa.Column("tool_calls_json", sa.JSON(), nullable=True),
            sa.Column("action_status", sa.String(length=32), nullable=False, server_default="none"),
            sa.Column("spoken_chars_count", sa.Integer(), nullable=True),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["conversation_id"], ["agent_conversations.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id"),
        )

    for idx_name, cols in (
        ("ix_agent_messages_conversation_id", ["conversation_id"]),
        ("ix_agent_messages_created_at", ["created_at"]),
    ):
        if not _index_exists(bind, "agent_messages", idx_name):
            op.create_index(idx_name, "agent_messages", cols, unique=False)

    if not _table_exists(bind, "agent_attachments"):
        op.create_table(
            "agent_attachments",
            sa.Column("id", sa.Uuid(), nullable=False),
            sa.Column("conversation_id", sa.Uuid(), nullable=True),
            sa.Column("tenant_id", sa.Uuid(), nullable=True),
            sa.Column("portal_realm", sa.String(length=24), nullable=False),
            sa.Column("user_id", sa.Uuid(), nullable=False),
            sa.Column("file_name", sa.String(length=255), nullable=False),
            sa.Column("mime_type", sa.String(length=120), nullable=False),
            sa.Column("file_size", sa.BigInteger(), nullable=False, server_default="0"),
            sa.Column("storage_path", sa.String(length=1024), nullable=False),
            sa.Column("sha256_checksum", sa.String(length=64), nullable=False),
            sa.Column("extracted_text", sa.Text(), nullable=True),
            sa.Column("structured_json", sa.JSON(), nullable=True),
            sa.Column("adoption_status", sa.String(length=32), nullable=False, server_default="extracted"),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["conversation_id"], ["agent_conversations.id"], ondelete="SET NULL"),
            sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"], ondelete="CASCADE"),
            sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id"),
        )

    for idx_name, cols in (
        ("ix_agent_attachments_conversation_id", ["conversation_id"]),
        ("ix_agent_attachments_tenant_id", ["tenant_id"]),
        ("ix_agent_attachments_portal_realm", ["portal_realm"]),
        ("ix_agent_attachments_user_id", ["user_id"]),
        ("ix_agent_attachments_created_at", ["created_at"]),
    ):
        if not _index_exists(bind, "agent_attachments", idx_name):
            op.create_index(idx_name, "agent_attachments", cols, unique=False)

    if not _table_exists(bind, "agent_memory_items"):
        op.create_table(
            "agent_memory_items",
            sa.Column("id", sa.Uuid(), nullable=False),
            sa.Column("tenant_id", sa.Uuid(), nullable=True),
            sa.Column("portal_realm", sa.String(length=24), nullable=False),
            sa.Column("user_id", sa.Uuid(), nullable=False),
            sa.Column("memory_key", sa.String(length=120), nullable=False),
            sa.Column("memory_value", sa.Text(), nullable=False),
            sa.Column("category", sa.String(length=32), nullable=False, server_default="preference"),
            sa.Column("confidence", sa.Numeric(precision=4, scale=2), nullable=False, server_default="1.00"),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"], ondelete="CASCADE"),
            sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id"),
        )

    for idx_name, cols in (
        ("ix_agent_memory_items_tenant_id", ["tenant_id"]),
        ("ix_agent_memory_items_portal_realm", ["portal_realm"]),
        ("ix_agent_memory_items_user_id", ["user_id"]),
        ("ix_agent_memory_items_memory_key", ["memory_key"]),
    ):
        if not _index_exists(bind, "agent_memory_items", idx_name):
            op.create_index(idx_name, "agent_memory_items", cols, unique=False)

    if not _table_exists(bind, "agent_user_preferences"):
        op.create_table(
            "agent_user_preferences",
            sa.Column("id", sa.Uuid(), nullable=False),
            sa.Column("user_id", sa.Uuid(), nullable=False),
            sa.Column("tenant_id", sa.Uuid(), nullable=True),
            sa.Column("portal_realm", sa.String(length=24), nullable=False),
            sa.Column("ui_icon_hidden", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("hide_mode", sa.String(length=32), nullable=False, server_default="VISIBLE"),
            sa.Column("voice_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("voice_gender", sa.String(length=20), nullable=False, server_default="FEMALE"),
            sa.Column("voice_tone", sa.String(length=32), nullable=False, server_default="HOSPITABLE"),
            sa.Column("preferred_dialect", sa.String(length=32), nullable=False, server_default="AUTO"),
            sa.Column("speaking_rate", sa.Numeric(precision=3, scale=2), nullable=False, server_default="1.00"),
            sa.Column("speaker_match_opt_in", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("face_unlock_opt_in", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"], ondelete="CASCADE"),
            sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id"),
        )

    for idx_name, cols in (
        ("ix_agent_user_preferences_user_id", ["user_id"]),
        ("ix_agent_user_preferences_tenant_id", ["tenant_id"]),
        ("ix_agent_user_preferences_portal_realm", ["portal_realm"]),
    ):
        if not _index_exists(bind, "agent_user_preferences", idx_name):
            op.create_index(idx_name, "agent_user_preferences", cols, unique=False)

    if not _table_exists(bind, "agent_action_audits"):
        op.create_table(
            "agent_action_audits",
            sa.Column("id", sa.Uuid(), nullable=False),
            sa.Column("tenant_id", sa.Uuid(), nullable=True),
            sa.Column("portal_realm", sa.String(length=24), nullable=False),
            sa.Column("user_id", sa.Uuid(), nullable=False),
            sa.Column("conversation_id", sa.Uuid(), nullable=True),
            sa.Column("message_id", sa.Uuid(), nullable=True),
            sa.Column("tool_name", sa.String(length=80), nullable=False),
            sa.Column("arguments_json", sa.JSON(), nullable=False),
            sa.Column("preview_summary", sa.JSON(), nullable=True),
            sa.Column("confirmed_by_user", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("execution_status", sa.String(length=32), nullable=False, server_default="PENDING_CONFIRM"),
            sa.Column("result_summary", sa.JSON(), nullable=True),
            sa.Column("expires_at", sa.DateTime(), nullable=True),
            sa.Column("executed_at", sa.DateTime(), nullable=True),
            sa.Column("ip_address", sa.String(length=64), nullable=True),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["conversation_id"], ["agent_conversations.id"], ondelete="SET NULL"),
            sa.ForeignKeyConstraint(["message_id"], ["agent_messages.id"], ondelete="SET NULL"),
            sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"], ondelete="SET NULL"),
            sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id"),
        )

    for idx_name, cols in (
        ("ix_agent_action_audits_tenant_id", ["tenant_id"]),
        ("ix_agent_action_audits_portal_realm", ["portal_realm"]),
        ("ix_agent_action_audits_user_id", ["user_id"]),
        ("ix_agent_action_audits_conversation_id", ["conversation_id"]),
        ("ix_agent_action_audits_tool_name", ["tool_name"]),
        ("ix_agent_action_audits_execution_status", ["execution_status"]),
        ("ix_agent_action_audits_created_at", ["created_at"]),
    ):
        if not _index_exists(bind, "agent_action_audits", idx_name):
            op.create_index(idx_name, "agent_action_audits", cols, unique=False)


def downgrade() -> None:
    bind = op.get_bind()
    for table_name in (
        "agent_action_audits",
        "agent_user_preferences",
        "agent_memory_items",
        "agent_attachments",
        "agent_messages",
        "agent_conversations",
    ):
        if _table_exists(bind, table_name):
            op.drop_table(table_name)

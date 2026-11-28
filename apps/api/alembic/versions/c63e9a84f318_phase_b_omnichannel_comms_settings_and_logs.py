"""Phase B: omnichannel communication settings and delivery logs."""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "c63e9a84f318"
down_revision: Union[str, Sequence[str], None] = "b52d8f73e207"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _column_exists(bind, table_name: str, col_name: str) -> bool:
    insp = sa.inspect(bind)
    if not insp.has_table(table_name):
        return False
    return any(c["name"] == col_name for c in insp.get_columns(table_name))


def _index_exists(bind, table_name: str, index_name: str) -> bool:
    insp = sa.inspect(bind)
    if not insp.has_table(table_name):
        return False
    return any(idx["name"] == index_name for idx in insp.get_indexes(table_name))


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)

    if insp.has_table("notification_logs"):
        with op.batch_alter_table("notification_logs") as batch_op:
            batch_op.alter_column("tenant_id", existing_type=sa.Uuid(), nullable=True)

        if not _column_exists(bind, "notification_logs", "scope"):
            op.add_column(
                "notification_logs",
                sa.Column("scope", sa.String(length=20), nullable=False, server_default=sa.text("'TENANT'")),
            )
        if not _column_exists(bind, "notification_logs", "template_key"):
            op.add_column("notification_logs", sa.Column("template_key", sa.String(length=80), nullable=True))
        if not _column_exists(bind, "notification_logs", "sender_address"):
            op.add_column("notification_logs", sa.Column("sender_address", sa.String(length=120), nullable=True))
        if not _column_exists(bind, "notification_logs", "subject"):
            op.add_column("notification_logs", sa.Column("subject", sa.String(length=255), nullable=True))
        if not _column_exists(bind, "notification_logs", "error_detail"):
            op.add_column("notification_logs", sa.Column("error_detail", sa.Text(), nullable=True))
        if not _column_exists(bind, "notification_logs", "retry_count"):
            op.add_column(
                "notification_logs",
                sa.Column("retry_count", sa.Integer(), nullable=False, server_default=sa.text("0")),
            )
        if not _column_exists(bind, "notification_logs", "last_attempt_at"):
            op.add_column("notification_logs", sa.Column("last_attempt_at", sa.DateTime(), nullable=True))
        if not _column_exists(bind, "notification_logs", "metadata_json"):
            op.add_column("notification_logs", sa.Column("metadata_json", sa.JSON(), nullable=True))

        if not _index_exists(bind, "notification_logs", "ix_notification_logs_scope"):
            op.create_index("ix_notification_logs_scope", "notification_logs", ["scope"])
        if not _index_exists(bind, "notification_logs", "ix_notification_logs_template_key"):
            op.create_index("ix_notification_logs_template_key", "notification_logs", ["template_key"])

    if not insp.has_table("tenant_communication_settings"):
        op.create_table(
            "tenant_communication_settings",
            sa.Column("id", sa.Uuid(), primary_key=True),
            sa.Column("tenant_id", sa.Uuid(), sa.ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False),
            sa.Column("whatsapp_enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("sms_enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("email_enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("in_app_enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("use_platform_fallback", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("whatsapp_provider", sa.String(length=40), nullable=False, server_default=sa.text("'META_CLOUD_API'")),
            sa.Column("whatsapp_sender_number", sa.String(length=40), nullable=True),
            sa.Column("whatsapp_phone_number_id", sa.String(length=120), nullable=True),
            sa.Column("whatsapp_business_account_id", sa.String(length=120), nullable=True),
            sa.Column("whatsapp_api_url", sa.String(length=255), nullable=True),
            sa.Column("whatsapp_access_token", sa.Text(), nullable=True),
            sa.Column("sms_provider", sa.String(length=40), nullable=False, server_default=sa.text("'GENERIC_HTTP'")),
            sa.Column("sms_sender_id", sa.String(length=40), nullable=True),
            sa.Column("sms_api_url", sa.String(length=255), nullable=True),
            sa.Column("sms_api_key", sa.Text(), nullable=True),
            sa.Column("email_provider", sa.String(length=40), nullable=False, server_default=sa.text("'SMTP'")),
            sa.Column("email_from_address", sa.String(length=255), nullable=True),
            sa.Column("email_from_name_ar", sa.String(length=255), nullable=True),
            sa.Column("email_from_name_en", sa.String(length=255), nullable=True),
            sa.Column("email_reply_to", sa.String(length=255), nullable=True),
            sa.Column("smtp_host", sa.String(length=255), nullable=True),
            sa.Column("smtp_port", sa.Integer(), nullable=False, server_default=sa.text("587")),
            sa.Column("smtp_username", sa.String(length=255), nullable=True),
            sa.Column("smtp_password", sa.Text(), nullable=True),
            sa.Column("smtp_use_tls", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("email_api_url", sa.String(length=255), nullable=True),
            sa.Column("email_api_key", sa.Text(), nullable=True),
            sa.Column("alert_whatsapp_numbers", sa.JSON(), nullable=False),
            sa.Column("alert_emails", sa.JSON(), nullable=False),
            sa.Column("signature_ar", sa.Text(), nullable=True),
            sa.Column("signature_en", sa.Text(), nullable=True),
            sa.Column("templates_json", sa.JSON(), nullable=False),
            sa.Column("triggers_json", sa.JSON(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False, server_default=sa.text("CURRENT_TIMESTAMP")),
            sa.UniqueConstraint("tenant_id", name="uq_tenant_communication_settings_tenant"),
        )
        op.create_index("ix_tenant_communication_settings_tenant_id", "tenant_communication_settings", ["tenant_id"])

    if not insp.has_table("platform_communication_settings"):
        op.create_table(
            "platform_communication_settings",
            sa.Column("id", sa.Uuid(), primary_key=True),
            sa.Column("singleton_key", sa.String(length=30), nullable=False, server_default=sa.text("'DEFAULT'")),
            sa.Column("whatsapp_enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("sms_enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("email_enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("in_app_enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("whatsapp_provider", sa.String(length=40), nullable=False, server_default=sa.text("'META_CLOUD_API'")),
            sa.Column("whatsapp_sender_number", sa.String(length=40), nullable=True),
            sa.Column("whatsapp_phone_number_id", sa.String(length=120), nullable=True),
            sa.Column("whatsapp_business_account_id", sa.String(length=120), nullable=True),
            sa.Column("whatsapp_api_url", sa.String(length=255), nullable=True),
            sa.Column("whatsapp_access_token", sa.Text(), nullable=True),
            sa.Column("sms_provider", sa.String(length=40), nullable=False, server_default=sa.text("'GENERIC_HTTP'")),
            sa.Column("sms_sender_id", sa.String(length=40), nullable=True),
            sa.Column("sms_api_url", sa.String(length=255), nullable=True),
            sa.Column("sms_api_key", sa.Text(), nullable=True),
            sa.Column("email_provider", sa.String(length=40), nullable=False, server_default=sa.text("'SMTP'")),
            sa.Column("email_from_address", sa.String(length=255), nullable=True),
            sa.Column("email_from_name_ar", sa.String(length=255), nullable=True),
            sa.Column("email_from_name_en", sa.String(length=255), nullable=True),
            sa.Column("email_reply_to", sa.String(length=255), nullable=True),
            sa.Column("smtp_host", sa.String(length=255), nullable=True),
            sa.Column("smtp_port", sa.Integer(), nullable=False, server_default=sa.text("587")),
            sa.Column("smtp_username", sa.String(length=255), nullable=True),
            sa.Column("smtp_password", sa.Text(), nullable=True),
            sa.Column("smtp_use_tls", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("email_api_url", sa.String(length=255), nullable=True),
            sa.Column("email_api_key", sa.Text(), nullable=True),
            sa.Column("alert_whatsapp_numbers", sa.JSON(), nullable=False),
            sa.Column("alert_emails", sa.JSON(), nullable=False),
            sa.Column("signature_ar", sa.Text(), nullable=True),
            sa.Column("signature_en", sa.Text(), nullable=True),
            sa.Column("templates_json", sa.JSON(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False, server_default=sa.text("CURRENT_TIMESTAMP")),
            sa.UniqueConstraint("singleton_key", name="uq_platform_communication_settings_key"),
        )


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)

    if insp.has_table("platform_communication_settings"):
        op.drop_table("platform_communication_settings")
    if insp.has_table("tenant_communication_settings"):
        op.drop_table("tenant_communication_settings")

    if insp.has_table("notification_logs"):
        if _index_exists(bind, "notification_logs", "ix_notification_logs_template_key"):
            op.drop_index("ix_notification_logs_template_key", table_name="notification_logs")
        if _index_exists(bind, "notification_logs", "ix_notification_logs_scope"):
            op.drop_index("ix_notification_logs_scope", table_name="notification_logs")
        for col in (
            "metadata_json",
            "last_attempt_at",
            "retry_count",
            "error_detail",
            "subject",
            "sender_address",
            "template_key",
            "scope",
        ):
            if _column_exists(bind, "notification_logs", col):
                op.drop_column("notification_logs", col)
        op.execute("DELETE FROM notification_logs WHERE tenant_id IS NULL")
        with op.batch_alter_table("notification_logs") as batch_op:
            batch_op.alter_column("tenant_id", existing_type=sa.Uuid(), nullable=False)

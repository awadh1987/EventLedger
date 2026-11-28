"""Phase A: tenant & platform payment methods, platform billing invoices, and hall/inventory pricing fields."""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "b52d8f73e207"
down_revision: Union[str, Sequence[str], None] = "a41c9e62d106"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _column_exists(bind, table_name: str, col_name: str) -> bool:
    insp = sa.inspect(bind)
    if not insp.has_table(table_name):
        return False
    return any(c["name"] == col_name for c in insp.get_columns(table_name))


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)

    # 1. Hall slot prices & combined hall rate percent
    for col_name in ("morning_price", "evening_price", "full_day_price"):
        if not _column_exists(bind, "halls", col_name):
            op.add_column("halls", sa.Column(col_name, sa.Numeric(12, 2), nullable=True))
    if not _column_exists(bind, "halls", "combined_hall_rate_percent"):
        op.add_column(
            "halls",
            sa.Column("combined_hall_rate_percent", sa.Numeric(5, 2), nullable=False, server_default=sa.text("85.00")),
        )

    # 2. InventoryItem Arabic display name
    if not _column_exists(bind, "inventory_items", "name_ar"):
        op.add_column("inventory_items", sa.Column("name_ar", sa.String(length=255), nullable=True))

    # 3. Tenant payment methods & bank/wallet accounts
    if not insp.has_table("tenant_payment_methods"):
        op.create_table(
            "tenant_payment_methods",
            sa.Column("id", sa.Uuid(), primary_key=True),
            sa.Column("tenant_id", sa.Uuid(), sa.ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False),
            sa.Column("code", sa.String(length=60), nullable=False),
            sa.Column("provider_type", sa.String(length=30), nullable=False, server_default=sa.text("'BANK_ACCOUNT'")),
            sa.Column("label_ar", sa.String(length=255), nullable=False),
            sa.Column("label_en", sa.String(length=255), nullable=False),
            sa.Column("account_holder_name", sa.String(length=255), nullable=True),
            sa.Column("account_number", sa.String(length=120), nullable=True),
            sa.Column("iban", sa.String(length=90), nullable=True),
            sa.Column("merchant_code", sa.String(length=80), nullable=True),
            sa.Column("currency", sa.String(length=10), nullable=True),
            sa.Column("instructions_ar", sa.Text(), nullable=True),
            sa.Column("instructions_en", sa.Text(), nullable=True),
            sa.Column("supports_booking_payment", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("supports_refund", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("sort_order", sa.Integer(), nullable=False, server_default=sa.text("0")),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.UniqueConstraint("tenant_id", "code", name="uq_tenant_payment_method_code"),
        )
        op.create_index("ix_tenant_payment_methods_tenant_id", "tenant_payment_methods", ["tenant_id"])

    # 4. EventLedger Platform payment methods
    if not insp.has_table("platform_payment_methods"):
        op.create_table(
            "platform_payment_methods",
            sa.Column("id", sa.Uuid(), primary_key=True),
            sa.Column("code", sa.String(length=60), nullable=False),
            sa.Column("provider_type", sa.String(length=30), nullable=False, server_default=sa.text("'BANK_ACCOUNT'")),
            sa.Column("label_ar", sa.String(length=255), nullable=False),
            sa.Column("label_en", sa.String(length=255), nullable=False),
            sa.Column("account_holder_name", sa.String(length=255), nullable=True),
            sa.Column("account_number", sa.String(length=120), nullable=True),
            sa.Column("iban", sa.String(length=90), nullable=True),
            sa.Column("merchant_code", sa.String(length=80), nullable=True),
            sa.Column("currency", sa.String(length=10), nullable=True),
            sa.Column("instructions_ar", sa.Text(), nullable=True),
            sa.Column("instructions_en", sa.Text(), nullable=True),
            sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("sort_order", sa.Integer(), nullable=False, server_default=sa.text("0")),
            sa.Column("created_at", sa.DateTime(), nullable=False),
        )
        op.create_index("ix_platform_payment_methods_code", "platform_payment_methods", ["code"], unique=True)

    # 5. EventLedger Platform SaaS billing invoices
    if not insp.has_table("platform_invoices"):
        op.create_table(
            "platform_invoices",
            sa.Column("id", sa.Uuid(), primary_key=True),
            sa.Column("tenant_id", sa.Uuid(), sa.ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False),
            sa.Column("invoice_number", sa.String(length=60), nullable=False),
            sa.Column("subscription_tier", sa.String(length=30), nullable=False),
            sa.Column("billing_cycle", sa.String(length=20), nullable=False, server_default=sa.text("'MONTHLY'")),
            sa.Column("amount", sa.Numeric(12, 2), nullable=False),
            sa.Column("currency", sa.String(length=10), nullable=False, server_default=sa.text("'USD'")),
            sa.Column("status", sa.String(length=30), nullable=False, server_default=sa.text("'ISSUED'")),
            sa.Column("payment_method_code", sa.String(length=60), nullable=True),
            sa.Column("transfer_reference", sa.String(length=120), nullable=True),
            sa.Column("notes", sa.Text(), nullable=True),
            sa.Column("issued_at", sa.DateTime(), nullable=False),
            sa.Column("due_date", sa.DateTime(), nullable=True),
            sa.Column("paid_at", sa.DateTime(), nullable=True),
        )
        op.create_index("ix_platform_invoices_tenant_id", "platform_invoices", ["tenant_id"])
        op.create_index("ix_platform_invoices_invoice_number", "platform_invoices", ["invoice_number"], unique=True)


def downgrade() -> None:
    op.drop_index("ix_platform_invoices_invoice_number", table_name="platform_invoices")
    op.drop_index("ix_platform_invoices_tenant_id", table_name="platform_invoices")
    op.drop_table("platform_invoices")
    op.drop_index("ix_platform_payment_methods_code", table_name="platform_payment_methods")
    op.drop_table("platform_payment_methods")
    op.drop_index("ix_tenant_payment_methods_tenant_id", table_name="tenant_payment_methods")
    op.drop_table("tenant_payment_methods")
    op.drop_column("inventory_items", "name_ar")
    op.drop_column("halls", "combined_hall_rate_percent")
    op.drop_column("halls", "full_day_price")
    op.drop_column("halls", "evening_price")
    op.drop_column("halls", "morning_price")

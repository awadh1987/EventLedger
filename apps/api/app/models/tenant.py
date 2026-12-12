import enum
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Optional

import sqlalchemy as sa
from sqlalchemy import JSON, Boolean, DateTime, Enum, ForeignKey, Integer, Numeric, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, RecordLifecycle, TenantOwnedMixin, UUIDPkMixin, utcnow

__all__ = [
    "Base",
    "RecordLifecycle",
    "SubscriptionTier",
    "SubscriptionStatus",
    "Tenant",
    "TenantBranding",
    "SystemLookup",
    "TenantPaymentMethod",
    "PlatformPaymentMethod",
    "PlatformInvoice",
    "TenantCommunicationSettings",
    "PlatformCommunicationSettings",
]


class SubscriptionTier(str, enum.Enum):
    BASIC = "BASIC"
    PRO = "PRO"
    ENTERPRISE = "ENTERPRISE"


class SubscriptionStatus(str, enum.Enum):
    TRIAL = "TRIAL"
    ACTIVE = "ACTIVE"
    PAST_DUE = "PAST_DUE"
    SUSPENDED = "SUSPENDED"


class Tenant(UUIDPkMixin, Base):
    __tablename__ = "tenants"

    name: Mapped[str] = mapped_column(String(255))
    slug: Mapped[str] = mapped_column(String(100), unique=True, index=True)
    custom_domain: Mapped[Optional[str]] = mapped_column(String(255), unique=True, nullable=True)
    custom_domain_verified: Mapped[bool] = mapped_column(Boolean, default=False)
    subscription_tier: Mapped[SubscriptionTier] = mapped_column(Enum(SubscriptionTier), default=SubscriptionTier.PRO)
    subscription_status: Mapped[SubscriptionStatus] = mapped_column(
        Enum(SubscriptionStatus), default=SubscriptionStatus.ACTIVE
    )
    trial_started_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    trial_ends_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    trial_used_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    selected_plan: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    suspended_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    suspension_reason: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    max_halls: Mapped[int] = mapped_column(Integer, default=1)
    max_staff_users: Mapped[int] = mapped_column(Integer, default=5)
    max_monthly_bookings: Mapped[int] = mapped_column(Integer, default=50)
    monthly_whatsapp_quota: Mapped[int] = mapped_column(Integer, default=2000)
    whatsapp_used_this_month: Mapped[int] = mapped_column(Integer, default=0)
    whatsapp_quota_reset_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    grace_ends_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    billing_currency: Mapped[str] = mapped_column(String(3), default="USD")
    custom_monthly_price: Mapped[Optional[Decimal]] = mapped_column(Numeric(14, 2), nullable=True)
    feature_overrides: Mapped[dict] = mapped_column(JSON, default=dict)
    quota_overrides: Mapped[dict] = mapped_column(JSON, default=dict)
    latitude: Mapped[Optional[Decimal]] = mapped_column(Numeric(10, 7), nullable=True)
    longitude: Mapped[Optional[Decimal]] = mapped_column(Numeric(10, 7), nullable=True)
    map_zoom: Mapped[int] = mapped_column(Integer, default=15)
    google_maps_url: Mapped[Optional[str]] = mapped_column(String(1024), nullable=True)
    plus_code: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    city_ar: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    city_en: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    address_ar: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    address_en: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    currency: Mapped[str] = mapped_column(String(10), default="YER")
    tax_rate: Mapped[Decimal] = mapped_column(Numeric(5, 2), default=Decimal("0.00"))
    settings: Mapped[dict] = mapped_column(JSON, default=dict)
    public_agenda_enabled: Mapped[bool] = mapped_column(Boolean, default=True, server_default=sa.true())
    public_agenda_requires_approval: Mapped[bool] = mapped_column(Boolean, default=True, server_default=sa.true())
    whatsapp_config: Mapped[Optional[dict]] = mapped_column(JSON, nullable=True)
    payment_accounts: Mapped[Optional[list]] = mapped_column(JSON, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    branding: Mapped[Optional["TenantBranding"]] = relationship(back_populates="tenant", uselist=False)


class TenantBranding(UUIDPkMixin, Base):
    __tablename__ = "tenant_brandings"

    tenant_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("tenants.id", ondelete="CASCADE"), unique=True)
    logo_light_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    logo_dark_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    favicon_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    primary_color: Mapped[str] = mapped_column(String(20), default="#D4AF37")
    accent_color: Mapped[str] = mapped_column(String(20), default="#0F172A")
    default_theme: Mapped[str] = mapped_column(String(20), default="SYSTEM")
    enable_spotlight: Mapped[bool] = mapped_column(Boolean, default=True)
    spotlight_color: Mapped[str] = mapped_column(String(50), default="rgba(212, 175, 55, 0.18)")
    hero_tagline_ar: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    hero_tagline_en: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    invoice_footer_ar: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    invoice_footer_en: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    tenant: Mapped["Tenant"] = relationship(back_populates="branding")


class SystemLookup(UUIDPkMixin, TenantOwnedMixin, Base):
    __tablename__ = "system_lookups"
    __table_args__ = (UniqueConstraint("tenant_id", "category", "code", name="uq_tenant_category_code"),)

    category: Mapped[str] = mapped_column(String(60), index=True)
    code: Mapped[str] = mapped_column(String(60))
    label_ar: Mapped[str] = mapped_column(String(255))
    label_en: Mapped[str] = mapped_column(String(255))
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    lifecycle: Mapped[RecordLifecycle] = mapped_column(Enum(RecordLifecycle), default=RecordLifecycle.ACTIVE)


class TenantPaymentMethod(UUIDPkMixin, TenantOwnedMixin, Base):
    __tablename__ = "tenant_payment_methods"
    __table_args__ = (UniqueConstraint("tenant_id", "code", name="uq_tenant_payment_method_code"),)

    code: Mapped[str] = mapped_column(String(60))
    provider_type: Mapped[str] = mapped_column(String(30), default="BANK_ACCOUNT")
    label_ar: Mapped[str] = mapped_column(String(255))
    label_en: Mapped[str] = mapped_column(String(255))
    account_holder_name: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    account_number: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    iban: Mapped[Optional[str]] = mapped_column(String(90), nullable=True)
    merchant_code: Mapped[Optional[str]] = mapped_column(String(80), nullable=True)
    currency: Mapped[Optional[str]] = mapped_column(String(10), nullable=True)
    instructions_ar: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    instructions_en: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    supports_booking_payment: Mapped[bool] = mapped_column(Boolean, default=True)
    supports_refund: Mapped[bool] = mapped_column(Boolean, default=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class PlatformPaymentMethod(UUIDPkMixin, Base):
    __tablename__ = "platform_payment_methods"

    code: Mapped[str] = mapped_column(String(60), unique=True, index=True)
    provider_type: Mapped[str] = mapped_column(String(30), default="BANK_ACCOUNT")
    label_ar: Mapped[str] = mapped_column(String(255))
    label_en: Mapped[str] = mapped_column(String(255))
    account_holder_name: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    account_number: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    iban: Mapped[Optional[str]] = mapped_column(String(90), nullable=True)
    merchant_code: Mapped[Optional[str]] = mapped_column(String(80), nullable=True)
    currency: Mapped[Optional[str]] = mapped_column(String(10), nullable=True)
    instructions_ar: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    instructions_en: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class PlatformInvoice(UUIDPkMixin, Base):
    __tablename__ = "platform_invoices"

    tenant_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("tenants.id", ondelete="CASCADE"), index=True)
    invoice_number: Mapped[str] = mapped_column(String(60), unique=True, index=True)
    subscription_tier: Mapped[str] = mapped_column(String(30))
    billing_cycle: Mapped[str] = mapped_column(String(20), default="MONTHLY")
    amount: Mapped[Decimal] = mapped_column(Numeric(12, 2))
    currency: Mapped[str] = mapped_column(String(10), default="USD")
    status: Mapped[str] = mapped_column(String(30), default="ISSUED")
    payment_method_code: Mapped[Optional[str]] = mapped_column(String(60), nullable=True)
    transfer_reference: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    issued_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    due_date: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    paid_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)


class TenantCommunicationSettings(UUIDPkMixin, Base):
    __tablename__ = "tenant_communication_settings"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("tenants.id", ondelete="CASCADE"), unique=True, index=True
    )
    whatsapp_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    sms_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    email_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    in_app_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    use_platform_fallback: Mapped[bool] = mapped_column(Boolean, default=True)

    whatsapp_provider: Mapped[str] = mapped_column(String(40), default="META_CLOUD_API")
    whatsapp_sender_number: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    whatsapp_phone_number_id: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    whatsapp_business_account_id: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    whatsapp_api_url: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    whatsapp_access_token: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    sms_provider: Mapped[str] = mapped_column(String(40), default="GENERIC_HTTP")
    sms_sender_id: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    sms_api_url: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    sms_api_key: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    email_provider: Mapped[str] = mapped_column(String(40), default="SMTP")
    email_from_address: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    email_from_name_ar: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    email_from_name_en: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    email_reply_to: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    smtp_host: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    smtp_port: Mapped[int] = mapped_column(Integer, default=587)
    smtp_username: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    smtp_password: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    smtp_use_tls: Mapped[bool] = mapped_column(Boolean, default=True)
    email_api_url: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    email_api_key: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    alert_whatsapp_numbers: Mapped[list] = mapped_column(JSON, default=list)
    alert_emails: Mapped[list] = mapped_column(JSON, default=list)
    signature_ar: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    signature_en: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    templates_json: Mapped[dict] = mapped_column(JSON, default=dict)
    triggers_json: Mapped[dict] = mapped_column(JSON, default=dict)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class PlatformCommunicationSettings(UUIDPkMixin, Base):
    __tablename__ = "platform_communication_settings"

    singleton_key: Mapped[str] = mapped_column(String(30), unique=True, default="DEFAULT")
    whatsapp_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    sms_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    email_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    in_app_enabled: Mapped[bool] = mapped_column(Boolean, default=True)

    whatsapp_provider: Mapped[str] = mapped_column(String(40), default="META_CLOUD_API")
    whatsapp_sender_number: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    whatsapp_phone_number_id: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    whatsapp_business_account_id: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    whatsapp_api_url: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    whatsapp_access_token: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    sms_provider: Mapped[str] = mapped_column(String(40), default="GENERIC_HTTP")
    sms_sender_id: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    sms_api_url: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    sms_api_key: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    email_provider: Mapped[str] = mapped_column(String(40), default="SMTP")
    email_from_address: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    email_from_name_ar: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    email_from_name_en: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    email_reply_to: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    smtp_host: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    smtp_port: Mapped[int] = mapped_column(Integer, default=587)
    smtp_username: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    smtp_password: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    smtp_use_tls: Mapped[bool] = mapped_column(Boolean, default=True)
    email_api_url: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    email_api_key: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    alert_whatsapp_numbers: Mapped[list] = mapped_column(JSON, default=list)
    alert_emails: Mapped[list] = mapped_column(JSON, default=list)
    signature_ar: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    signature_en: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    templates_json: Mapped[dict] = mapped_column(JSON, default=dict)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

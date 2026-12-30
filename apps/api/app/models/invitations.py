"""Multi-tenant models for wedding invitation gift registry items and guestbook entries."""

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Optional

from sqlalchemy import Boolean, DateTime, ForeignKey, Numeric, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TenantOwnedMixin, UUIDPkMixin, utcnow


class InvitationRegistryItem(UUIDPkMixin, TenantOwnedMixin, Base):
    __tablename__ = "invitation_registry_items"
    __table_args__ = (
        UniqueConstraint("tenant_id", "event_id", "item_key", name="uq_inv_registry_tenant_event_key"),
    )

    event_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("events.id", ondelete="CASCADE"), index=True
    )
    item_key: Mapped[str] = mapped_column(String(80), index=True)
    title: Mapped[str] = mapped_column(String(255))
    title_ar: Mapped[str] = mapped_column(String(255), default="")
    maker: Mapped[str] = mapped_column(String(255), default="")
    maker_ar: Mapped[str] = mapped_column(String(255), default="")
    category: Mapped[str] = mapped_column(String(60), default="Tableware")
    price: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=Decimal("0.00"))
    note: Mapped[str] = mapped_column(Text, default="")
    note_ar: Mapped[str] = mapped_column(Text, default="")
    image_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    svg_motif: Mapped[str] = mapped_column(String(40), default="plate")
    reserved_by: Mapped[Optional[str]] = mapped_column(String(160), nullable=True)
    reserved_at: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    reserved_note: Mapped[Optional[str]] = mapped_column(String(400), nullable=True)
    lifecycle: Mapped[str] = mapped_column(String(20), default="ACTIVE", server_default="ACTIVE")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class InvitationGuestbookEntry(UUIDPkMixin, TenantOwnedMixin, Base):
    __tablename__ = "invitation_guestbook_entries"
    __table_args__ = (
        UniqueConstraint("tenant_id", "event_id", "entry_key", name="uq_inv_guestbook_tenant_event_key"),
    )

    event_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("events.id", ondelete="CASCADE"), index=True
    )
    entry_key: Mapped[str] = mapped_column(String(80), index=True)
    name: Mapped[str] = mapped_column(String(160))
    relation: Mapped[str] = mapped_column(String(120), default="Wedding Guest")
    message: Mapped[str] = mapped_column(Text)
    seal: Mapped[str] = mapped_column(String(24), default="olive")
    created_date: Mapped[str] = mapped_column(String(20))
    is_seed: Mapped[bool] = mapped_column(Boolean, default=False)
    lifecycle: Mapped[str] = mapped_column(String(20), default="ACTIVE", server_default="ACTIVE")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

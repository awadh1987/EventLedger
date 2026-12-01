"""Database models for Phase 7 Multi-Identity AI, Coworker & Voice Executor Agent."""
import enum
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Optional

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    JSON,
    Numeric,
    String,
    Text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UUIDPkMixin, utcnow


class AgentPortalRealm(str, enum.Enum):
    PLATFORM = "PLATFORM"
    STAFF = "STAFF"
    CLIENT = "CLIENT"


class AgentIdentityMode(str, enum.Enum):
    PLATFORM_STRATEGIST = "PLATFORM_STRATEGIST"
    TENANT_COWORKER = "TENANT_COWORKER"
    CLIENT_CONCIERGE = "CLIENT_CONCIERGE"


class AgentMessageRole(str, enum.Enum):
    USER = "user"
    ASSISTANT = "assistant"
    TOOL = "tool"
    SYSTEM = "system"


class AgentInputMode(str, enum.Enum):
    TEXT = "text"
    VOICE = "voice"
    OCR = "ocr"
    FILE = "file"


class AgentActionStatus(str, enum.Enum):
    NONE = "none"
    PENDING_CONFIRM = "pending_confirm"
    EXECUTED = "executed"
    CANCELLED = "cancelled"


class AgentAttachmentAdoptionStatus(str, enum.Enum):
    EXTRACTED = "extracted"
    ADOPTED = "adopted"
    DISCARDED = "discarded"


class AgentMemoryCategory(str, enum.Enum):
    PREFERENCE = "preference"
    RELATIONSHIP = "relationship"
    GLOSSARY = "glossary"
    FOLLOWUP = "followup"


class AgentConversation(UUIDPkMixin, Base):
    """Scoped agent conversation thread partitioned by tenant, realm, and user."""

    __tablename__ = "agent_conversations"

    tenant_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        ForeignKey("tenants.id", ondelete="CASCADE"), nullable=True, index=True
    )
    portal_realm: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    identity_mode: Mapped[str] = mapped_column(String(40), nullable=False)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    is_pinned: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_archived: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False, index=True)
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False, index=True)
    archived_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    last_message_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False, index=True)


class AgentMessage(UUIDPkMixin, Base):
    """Individual redacted conversation turn with voice/action metadata."""

    __tablename__ = "agent_messages"

    conversation_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("agent_conversations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    role: Mapped[str] = mapped_column(String(24), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    spoken_content: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    input_mode: Mapped[str] = mapped_column(String(24), default=AgentInputMode.TEXT.value, nullable=False)
    tool_calls_json: Mapped[Optional[list]] = mapped_column(JSON, nullable=True)
    action_status: Mapped[str] = mapped_column(String(32), default=AgentActionStatus.NONE.value, nullable=False)
    spoken_chars_count: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False, index=True)


class AgentAttachment(UUIDPkMixin, Base):
    """Sanitized document, spreadsheet, or image upload attached to an agent session."""

    __tablename__ = "agent_attachments"

    conversation_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        ForeignKey("agent_conversations.id", ondelete="SET NULL"), nullable=True, index=True
    )
    tenant_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        ForeignKey("tenants.id", ondelete="CASCADE"), nullable=True, index=True
    )
    portal_realm: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    file_name: Mapped[str] = mapped_column(String(255), nullable=False)
    mime_type: Mapped[str] = mapped_column(String(120), nullable=False)
    file_size: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    storage_path: Mapped[str] = mapped_column(String(1024), nullable=False)
    sha256_checksum: Mapped[str] = mapped_column(String(64), nullable=False)
    extracted_text: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    structured_json: Mapped[Optional[dict]] = mapped_column(JSON, nullable=True)
    adoption_status: Mapped[str] = mapped_column(
        String(32), default=AgentAttachmentAdoptionStatus.EXTRACTED.value, nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False, index=True)


class AgentMemoryItem(UUIDPkMixin, Base):
    """Scoped adaptive relationship memory strictly bound to (tenant_id, portal_realm, user_id)."""

    __tablename__ = "agent_memory_items"

    tenant_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        ForeignKey("tenants.id", ondelete="CASCADE"), nullable=True, index=True
    )
    portal_realm: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    memory_key: Mapped[str] = mapped_column(String(120), nullable=False, index=True)
    memory_value: Mapped[str] = mapped_column(Text, nullable=False)
    category: Mapped[str] = mapped_column(String(32), default=AgentMemoryCategory.PREFERENCE.value, nullable=False)
    confidence: Mapped[Decimal] = mapped_column(Numeric(4, 2), default=Decimal("1.00"), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False)


class AgentUserPreference(UUIDPkMixin, Base):
    """Per-user, per-realm UI launcher visibility, voice dialect/gender/tone, and opt-in biometric hints."""

    __tablename__ = "agent_user_preferences"

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    tenant_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        ForeignKey("tenants.id", ondelete="CASCADE"), nullable=True, index=True
    )
    portal_realm: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    ui_icon_hidden: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    hide_mode: Mapped[str] = mapped_column(String(32), default="VISIBLE", nullable=False)
    voice_enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    voice_gender: Mapped[str] = mapped_column(String(20), default="FEMALE", nullable=False)
    voice_tone: Mapped[str] = mapped_column(String(32), default="HOSPITABLE", nullable=False)
    preferred_dialect: Mapped[str] = mapped_column(String(32), default="AUTO", nullable=False)
    speaking_rate: Mapped[Decimal] = mapped_column(Numeric(3, 2), default=Decimal("1.00"), nullable=False)
    speaker_match_opt_in: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    face_unlock_opt_in: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False)


class AgentActionAudit(UUIDPkMixin, Base):
    """Execution & confirmation log for all read-only and confirmation-gated agent actions."""

    __tablename__ = "agent_action_audits"

    tenant_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        ForeignKey("tenants.id", ondelete="SET NULL"), nullable=True, index=True
    )
    portal_realm: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    conversation_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        ForeignKey("agent_conversations.id", ondelete="SET NULL"), nullable=True, index=True
    )
    message_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        ForeignKey("agent_messages.id", ondelete="SET NULL"), nullable=True
    )
    tool_name: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    arguments_json: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    preview_summary: Mapped[Optional[dict]] = mapped_column(JSON, nullable=True)
    confirmed_by_user: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    execution_status: Mapped[str] = mapped_column(
        String(32), default="PENDING_CONFIRM", nullable=False, index=True
    )
    result_summary: Mapped[Optional[dict]] = mapped_column(JSON, nullable=True)
    expires_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    executed_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    ip_address: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False, index=True)

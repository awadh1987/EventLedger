"""Multi-Identity AI, Coworker & Confirmation-Gated Executor Router (/api/v1/agent)."""
from pathlib import Path
from typing import Any, Literal, Optional
import uuid

from fastapi import APIRouter, Body, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import AuthContext, check_endpoint_rate_limit, get_current_auth
from app.models.agent import AgentActionAudit
from app.models.base import utcnow
from app.services.agent_ingestion_service import (
    _ALLOWED_IMAGE_EXTENSIONS,
    _ALLOWED_IMAGE_MIMES,
    _DISALLOWED_EXTENSIONS,
    _extract_image_text_best_effort,
    _read_upload_with_limit,
    _validate_image_magic,
    AgentIngestionService,
)
from app.services.agent_security_service import redact_agent_payload
from app.services.agent_service import (
    AgentService,
    _identity_for_auth,
    _is_tool_authorized,
    _serialize_conversation,
    _serialize_pref,
)
from app.services.agent_voice_service import (
    AgentVoiceService,
    build_voice_clause_packets,
    synthesize_cloud_speech_wav,
)
from app.services.entitlement_service import extract_client_ip

router = APIRouter(prefix="/api/v1/agent", tags=["Phase 7 Multi-Identity AI Agent"])


class SessionResolveBody(BaseModel):
    locale: Literal["ar", "en"] = "ar"


class AgentChatBody(BaseModel):
    message: str = Field(..., min_length=1, max_length=12000)
    conversation_id: Optional[uuid.UUID] = None
    locale: Literal["ar", "en"] = "ar"
    input_mode: Literal["text", "voice", "ocr", "file"] = "text"
    requested_tool: Optional[str] = Field(default=None, max_length=80)
    tool_arguments: Optional[dict[str, Any]] = None


class CreateConversationBody(BaseModel):
    title: Optional[str] = Field(default=None, max_length=255)
    locale: Literal["ar", "en"] = "ar"


class PatchConversationBody(BaseModel):
    title: Optional[str] = Field(default=None, max_length=255)
    is_pinned: Optional[bool] = None
    is_archived: Optional[bool] = None
    is_deleted: Optional[bool] = None


class UpdatePreferencesBody(BaseModel):
    ui_icon_hidden: Optional[bool] = None
    hide_mode: Optional[Literal["VISIBLE", "HIDDEN_SESSION", "HIDDEN_ALWAYS"]] = None
    voice_enabled: Optional[bool] = None
    voice_gender: Optional[Literal["FEMALE", "MALE"]] = None
    voice_tone: Optional[Literal["FORMAL", "HOSPITABLE", "EXECUTIVE"]] = None
    preferred_dialect: Optional[
        Literal["AUTO", "SANAANI", "TAIZZI", "ADENI", "HADHRAMI", "TIHAMI", "MSA", "EN"]
    ] = None
    speaking_rate: Optional[float] = Field(default=None, ge=0.6, le=1.6)
    speaker_match_opt_in: Optional[bool] = None
    face_unlock_opt_in: Optional[bool] = None


class UpsertMemoryBody(BaseModel):
    memory_key: str = Field(..., min_length=1, max_length=120)
    memory_value: str = Field(..., min_length=1, max_length=500)
    category: Literal["preference", "relationship", "glossary", "followup"] = "preference"
    confidence: float = Field(default=1.0, ge=0.0, le=1.0)


class VoiceStreamBody(BaseModel):
    transcript: Optional[str] = Field(default=None, max_length=8000)
    audio_base64: Optional[str] = Field(default=None, max_length=14_000_000)
    conversation_id: Optional[uuid.UUID] = None
    locale: Literal["ar", "en"] = "ar"
    requested_tool: Optional[str] = Field(default=None, max_length=80)
    tool_arguments: Optional[dict[str, Any]] = None
    synthesize_audio: bool = True


class VoiceBargeInBody(BaseModel):
    conversation_id: uuid.UUID
    message_id: uuid.UUID
    spoken_chars_count: int = Field(..., ge=0, le=200000)
    interrupted_at_clause_index: Optional[int] = Field(default=None, ge=0)


class VoiceTtsBody(BaseModel):
    text: str = Field(..., min_length=1, max_length=1000)
    voice_gender: Optional[Literal["FEMALE", "MALE"]] = None
    voice_tone: Optional[Literal["FORMAL", "HOSPITABLE", "EXECUTIVE"]] = None
    locale: Literal["ar", "en"] = "ar"


class AdoptAttachmentBody(BaseModel):
    adoption_type: Literal["IMPORT_GUESTS", "IMPORT_INVENTORY", "RECORD_RECEIPT_DRAFT", "UPDATE_BEO_DRAFT"]
    event_id: Optional[uuid.UUID] = None
    note: Optional[str] = Field(default=None, max_length=1000)


class GateVerifyBody(BaseModel):
    qr_payload: str = Field(..., min_length=1, max_length=2000)
    event_id: Optional[uuid.UUID] = None
    event_code: Optional[str] = Field(default=None, max_length=50)
    hall_id: Optional[uuid.UUID] = None
    locale: Literal["ar", "en"] = "ar"
    stage_checkin_proposal: bool = True
    synthesize_audio: bool = True
    conversation_id: Optional[uuid.UUID] = None


@router.post("/session/resolve")
async def resolve_agent_session(
    body: Optional[SessionResolveBody] = Body(default=None),
    locale: Optional[Literal["ar", "en"]] = Query(default=None),
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    eff_locale = locale or (body.locale if body else "ar")
    return await AgentService.resolve_session_profile(db, auth, locale=eff_locale)


@router.post("/chat/stream")
async def chat_stream(
    request: Request,
    body: AgentChatBody,
    stream: bool = Query(default=True),
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    check_endpoint_rate_limit(request, "agent.chat", max_requests=30, window_seconds=60)
    turn = await AgentService.process_chat_turn(
        db,
        auth,
        message=body.message,
        conversation_id=body.conversation_id,
        locale=body.locale,
        input_mode=body.input_mode,
        requested_tool=body.requested_tool,
        tool_arguments=body.tool_arguments,
        ip_address=extract_client_ip(request),
    )
    if not stream:
        return turn
    return StreamingResponse(
        AgentService.iter_sse_events(turn),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-store",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/actions/{action_id}/confirm")
async def confirm_agent_action(
    action_id: uuid.UUID,
    request: Request,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    return await AgentService.confirm_action(
        db,
        auth,
        action_id,
        ip_address=extract_client_ip(request),
    )


@router.post("/actions/{action_id}/cancel")
async def cancel_agent_action(
    action_id: uuid.UUID,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    return await AgentService.cancel_action(db, auth, action_id)


@router.get("/conversations")
async def list_agent_conversations(
    archived: Optional[bool] = Query(default=False),
    q: Optional[str] = Query(default=None, max_length=200),
    limit: int = Query(default=50, ge=1, le=200),
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    items = await AgentService.list_conversations(
        db,
        auth,
        archived=archived,
        q=q,
        limit=limit,
    )
    return {"items": items, "total": len(items)}


@router.post("/conversations")
async def create_agent_conversation(
    body: Optional[CreateConversationBody] = Body(default=None),
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    payload = body or CreateConversationBody()
    conv = await AgentService.create_conversation(
        db,
        auth,
        title=payload.title,
        locale=payload.locale,
    )
    return {"conversation": _serialize_conversation(conv)}


@router.get("/conversations/{conversation_id}")
async def get_agent_conversation(
    conversation_id: uuid.UUID,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    return await AgentService.get_conversation_detail(db, auth, conversation_id)


@router.patch("/conversations/{conversation_id}")
async def patch_agent_conversation(
    conversation_id: uuid.UUID,
    body: PatchConversationBody,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    conv = await AgentService.patch_conversation(
        db,
        auth,
        conversation_id,
        body.model_dump(exclude_unset=True),
    )
    return {"conversation": conv}


@router.get("/conversations/{conversation_id}/export/pdf")
async def export_agent_conversation_pdf(
    conversation_id: uuid.UUID,
    locale: Literal["ar", "en"] = Query(default="ar"),
    include_actions: bool = Query(default=True),
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    pdf_bytes = await AgentService.export_conversation_pdf(
        db,
        auth,
        conversation_id,
        locale=locale,
        include_actions=include_actions,
    )
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="agent-transcript-{conversation_id}-{locale}.pdf"',
        },
    )


@router.get("/preferences")
async def get_agent_preferences(
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    pref = await AgentService.get_or_create_preferences(db, auth)
    return _serialize_pref(pref)


@router.put("/preferences")
async def update_agent_preferences(
    body: UpdatePreferencesBody,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    pref = await AgentService.update_preferences(
        db,
        auth,
        body.model_dump(exclude_unset=True),
    )
    return _serialize_pref(pref)


@router.get("/memory")
async def list_agent_memory(
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    items = await AgentService.list_memory(db, auth)
    return {"items": items, "total": len(items)}


@router.put("/memory")
async def upsert_agent_memory(
    body: UpsertMemoryBody,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    item = await AgentService.upsert_memory(
        db,
        auth,
        memory_key=body.memory_key,
        memory_value=body.memory_value,
        category=body.category,
        confidence=body.confidence,
    )
    return {"item": item}


@router.delete("/memory/{memory_id}")
async def delete_agent_memory_item(
    memory_id: uuid.UUID,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    return await AgentService.delete_memory_item(db, auth, memory_id)


@router.delete("/memory")
async def clear_agent_memory(
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    return await AgentService.clear_memory(db, auth)


@router.post("/voice/stream")
async def voice_stream(
    request: Request,
    body: VoiceStreamBody,
    stream: bool = Query(default=True),
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    check_endpoint_rate_limit(request, "agent.voice.stream", max_requests=20, window_seconds=60)
    turn = await AgentVoiceService.process_voice_turn(
        db,
        auth,
        transcript=body.transcript,
        audio_base64=body.audio_base64,
        conversation_id=body.conversation_id,
        locale=body.locale,
        requested_tool=body.requested_tool,
        tool_arguments=body.tool_arguments,
        synthesize_audio=body.synthesize_audio,
        ip_address=extract_client_ip(request),
    )
    if not stream:
        return turn
    return StreamingResponse(
        AgentVoiceService.iter_voice_sse_events(turn),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-store",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/voice/barge-in")
async def voice_barge_in(
    body: VoiceBargeInBody,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    return await AgentVoiceService.record_barge_in(
        db,
        auth,
        conversation_id=body.conversation_id,
        message_id=body.message_id,
        spoken_chars_count=body.spoken_chars_count,
        interrupted_at_clause_index=body.interrupted_at_clause_index,
    )


@router.post("/voice/tts")
async def synthesize_voice_tts(
    request: Request,
    body: VoiceTtsBody,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    check_endpoint_rate_limit(request, "agent.voice.tts", max_requests=20, window_seconds=60)
    pref = await AgentService.get_or_create_preferences(db, auth)
    eff_gender = body.voice_gender or pref.voice_gender or "FEMALE"
    eff_tone = body.voice_tone or pref.voice_tone or "EXECUTIVE"
    return await synthesize_cloud_speech_wav(
        body.text,
        voice_gender=eff_gender,
        voice_tone=eff_tone,
        locale=body.locale,
    )


@router.post("/vision/ocr")
async def vision_ocr_extract(
    request: Request,
    file: UploadFile = File(...),
    conversation_id: Optional[uuid.UUID] = Form(default=None),
    extracted_text_hint: Optional[str] = Form(default=None),
    propose_adoption: bool = Form(default=False),
    event_id: Optional[uuid.UUID] = Form(default=None),
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    return await AgentIngestionService.process_vision_ocr(
        db,
        auth,
        file=file,
        conversation_id=conversation_id,
        extracted_text_hint=extracted_text_hint,
        propose_adoption=propose_adoption,
        event_id=event_id,
        ip_address=extract_client_ip(request),
    )


@router.post("/attachments/upload")
async def upload_agent_attachment(
    file: UploadFile = File(...),
    conversation_id: Optional[uuid.UUID] = Form(default=None),
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    return await AgentIngestionService.process_attachment_upload(
        db,
        auth,
        file=file,
        conversation_id=conversation_id,
    )


@router.get("/attachments/{attachment_id}/download")
async def download_agent_attachment(
    attachment_id: uuid.UUID,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    path, filename, mime_type, sha256 = await AgentIngestionService.get_attachment_for_download(
        db, auth, attachment_id
    )
    return FileResponse(
        path=str(path),
        filename=filename,
        media_type=mime_type,
        headers={"X-Attachment-SHA256": sha256},
    )


@router.post("/attachments/{attachment_id}/adopt")
async def adopt_agent_attachment(
    attachment_id: uuid.UUID,
    request: Request,
    body: AdoptAttachmentBody,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    return await AgentIngestionService.propose_attachment_adoption(
        db,
        auth,
        attachment_id=attachment_id,
        adoption_type=body.adoption_type,
        event_id=body.event_id,
        note=body.note,
        ip_address=extract_client_ip(request),
    )


async def _build_gate_verify_response(
    db: AsyncSession,
    auth: AuthContext,
    *,
    qr_payload: str,
    locale: str,
    event_id: Optional[uuid.UUID],
    event_code: Optional[str],
    hall_id: Optional[uuid.UUID],
    stage_checkin_proposal: bool,
    synthesize_audio: bool,
    conversation_id: Optional[uuid.UUID],
    ip_address: Optional[str],
) -> dict[str, Any]:
    res = await AgentService.verify_gate_clearance(
        db,
        auth,
        qr_payload=qr_payload,
        locale=locale,
        event_id=event_id,
        event_code=event_code,
        hall_id=hall_id,
    )
    realm, _ = _identity_for_auth(auth)
    pref = await AgentService.get_or_create_preferences(db, auth)
    effective_dialect = "EN" if locale == "en" else (pref.preferred_dialect or "AUTO")
    voice_clauses = build_voice_clause_packets(
        res["spoken_announcement"],
        effective_dialect=effective_dialect,
        voice_gender=pref.voice_gender,
        voice_tone=pref.voice_tone,
        speaking_rate=float(pref.speaking_rate),
        voice_enabled=bool(pref.voice_enabled),
        synthesize_audio=synthesize_audio,
    )

    db.add(
        AgentActionAudit(
            tenant_id=auth.tenant_id,
            portal_realm=realm,
            user_id=auth.user.id,
            conversation_id=conversation_id,
            tool_name="verify_gate_pass_clearance",
            arguments_json=redact_agent_payload(
                {
                    "qr_masked": res["qr_masked"],
                    "event_id": str(event_id) if event_id else None,
                    "event_code": event_code,
                    "hall_id": str(hall_id) if hall_id else None,
                }
            ),
            confirmed_by_user=True,
            execution_status="EXECUTED_READONLY",
            result_summary=redact_agent_payload(
                {
                    "verdict": res["verdict"],
                    "reason_code": res["reason_code"],
                    "pass_details": res["pass_details"],
                }
            ),
            executed_at=utcnow(),
            ip_address=ip_address,
        )
    )
    await db.commit()

    pending_action = None
    if res["verdict"] == "APPROVED" and stage_checkin_proposal and res.get("pass_details"):
        pending_action = await AgentService.stage_gate_checkin_proposal(
            db,
            auth,
            pass_id=uuid.UUID(str(res["pass_details"]["pass_id"])),
            conversation_id=conversation_id,
            ip_address=ip_address,
        )

    return {
        **res,
        "voice_clauses": voice_clauses,
        "pending_action": pending_action,
    }


@router.post("/gate/verify")
async def verify_agent_gate_pass(
    request: Request,
    body: GateVerifyBody,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    return await _build_gate_verify_response(
        db,
        auth,
        qr_payload=body.qr_payload,
        locale=body.locale,
        event_id=body.event_id,
        event_code=body.event_code,
        hall_id=body.hall_id,
        stage_checkin_proposal=body.stage_checkin_proposal,
        synthesize_audio=body.synthesize_audio,
        conversation_id=body.conversation_id,
        ip_address=extract_client_ip(request),
    )


@router.post("/gate/verify-image")
async def verify_agent_gate_pass_image(
    request: Request,
    file: UploadFile = File(...),
    qr_hint: Optional[str] = Form(default=None),
    event_id: Optional[uuid.UUID] = Form(default=None),
    event_code: Optional[str] = Form(default=None),
    hall_id: Optional[uuid.UUID] = Form(default=None),
    locale: Literal["ar", "en"] = Form(default="ar"),
    stage_checkin_proposal: bool = Form(default=True),
    synthesize_audio: bool = Form(default=True),
    conversation_id: Optional[uuid.UUID] = Form(default=None),
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    realm, _ = _identity_for_auth(auth)
    if realm != "STAFF" or not auth.tenant_id or not _is_tool_authorized(auth, "verify_gate_pass_clearance"):
        raise HTTPException(status_code=403, detail="Insufficient security gate permissions")

    orig_name = Path(file.filename or "gate_capture.png").name[:255]
    ext = Path(orig_name).suffix.lower() or ".png"
    if ext in _DISALLOWED_EXTENSIONS or ext not in _ALLOWED_IMAGE_EXTENSIONS:
        raise HTTPException(status_code=400, detail="Unsupported image format. Allowed: PNG, JPG, JPEG, WebP.")
    declared_ct = (file.content_type or "").lower().split(";", 1)[0].strip()
    if declared_ct and declared_ct not in _ALLOWED_IMAGE_MIMES and declared_ct != "application/octet-stream":
        raise HTTPException(status_code=400, detail="Unsupported image Content-Type")

    raw = await _read_upload_with_limit(file)
    _validate_image_magic(raw, ext)
    img_text, width, height, img_fmt = _extract_image_text_best_effort(raw)
    merged_payload = "\n".join(p for p in [(qr_hint or "").strip(), img_text] if p).strip()

    res = await _build_gate_verify_response(
        db,
        auth,
        qr_payload=merged_payload,
        locale=locale,
        event_id=event_id,
        event_code=event_code,
        hall_id=hall_id,
        stage_checkin_proposal=stage_checkin_proposal,
        synthesize_audio=synthesize_audio,
        conversation_id=conversation_id,
        ip_address=extract_client_ip(request),
    )
    return {
        **res,
        "image_metadata": {"width": width, "height": height, "format": img_fmt},
    }

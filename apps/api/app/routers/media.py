import mimetypes
import os
import re
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db
from app.core.security import AuthContext, get_current_auth, require_roles
from app.core.tenant_middleware import resolve_active_tenant_by_slug
from app.models.base import RecordLifecycle
from app.models.tenant import Tenant, TenantBranding
from app.models.users import StaffRole, User, UserType
from app.models.venue import Hall
from app.services.location_service import serialize_location

router = APIRouter(tags=["media"])
public_media_router = APIRouter(tags=["media-public"])

MEDIA_ROOT = Path("/opt/eventledger/media")


def get_media_root() -> Path:
    raw_cfg = (getattr(settings, "MEDIA_DIR", None) or "").strip() or str(MEDIA_ROOT)
    cfg_path = Path(raw_cfg)
    if raw_cfg != "/opt/eventledger/media":
        return cfg_path
    if cfg_path.exists() or cfg_path.parent.exists():
        return cfg_path
    return Path(__file__).resolve().parents[3] / "media"


def _guess_media_type(path: Path) -> str:
    ext = path.suffix.lower()
    if ext == ".mp4":
        return "video/mp4"
    if ext == ".webm":
        return "video/webm"
    if ext in (".mov", ".m4v"):
        return "video/quicktime"
    if ext == ".webp":
        return "image/webp"
    if ext == ".svg":
        return "image/svg+xml"
    guessed, _ = mimetypes.guess_type(str(path))
    return guessed or "application/octet-stream"


def _iter_file_range(path: Path, start: int, end: int, chunk_size: int = 65536):
    remaining = end - start + 1
    with path.open("rb") as fh:
        fh.seek(start)
        while remaining > 0:
            data = fh.read(min(chunk_size, remaining))
            if not data:
                break
            remaining -= len(data)
            yield data
ALLOWED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif"}
_SAFE_INLINE_MEDIA_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".mp4", ".webm", ".mov", ".m4v"}


def _detect_media_format(head: bytes) -> tuple[str, str, str] | None:
    """Return (media_type, mime_type, ext) from file magic bytes, or None if unsupported."""
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return ("image", "image/png", ".png")
    if head.startswith(b"\xff\xd8\xff"):
        return ("image", "image/jpeg", ".jpg")
    if len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return ("image", "image/webp", ".webp")
    if head[:6] in (b"GIF87a", b"GIF89a"):
        return ("image", "image/gif", ".gif")
    if len(head) >= 12 and head[4:8] == b"ftyp":
        return ("video", "video/mp4", ".mp4")
    if head.startswith(b"\x1a\x45\xdf\xa3"):
        return ("video", "video/webm", ".webm")
    return None
ALLOWED_AVATAR_TYPES = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
}
ALLOWED_AVATAR_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".gif"}
MAX_AVATAR_BYTES = 5 * 1024 * 1024
ALLOWED_VIDEO_TYPES = {"video/mp4", "video/webm", "video/quicktime"}
ALLOWED_TYPES = ALLOWED_IMAGE_TYPES | ALLOWED_VIDEO_TYPES

STAFF_MEDIA_ROLES = {
    StaffRole.OWNER,
    StaffRole.ADMIN,
    StaffRole.SALES_MANAGER,
    StaffRole.SALES_REP,
    StaffRole.SALES,
    StaffRole.FINANCE,
    StaffRole.OPS_MANAGER,
}
ADMIN_MEDIA_ROLES = {StaffRole.OWNER, StaffRole.ADMIN, StaffRole.SALES_MANAGER, StaffRole.OPS_MANAGER}


def _safe_filename(original: str) -> str:
    ext = Path(original or "file.bin").suffix.lower()
    if not re.match(r"^\.[a-z0-9]{1,8}$", ext):
        ext = ".bin"
    return f"{uuid.uuid4().hex}{ext}"


async def _resolve_tenant(
    request: Request,
    db: AsyncSession,
    auth: AuthContext | None = None,
) -> Tenant:
    if auth is not None and auth.tenant_id:
        tenant = (
            await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))
        ).scalar_one_or_none()
        if tenant:
            return tenant

    slug = (request.headers.get("x-tenant-slug") or "").strip().lower()
    if not slug:
        host = (
            request.headers.get("x-forwarded-host")
            or request.headers.get("host")
            or ""
        ).split(":")[0].lower()
        if host.endswith(".events-ye.services"):
            slug = host.replace(".events-ye.services", "")

    tenant = await resolve_active_tenant_by_slug(db, slug)
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")
    return tenant


class ProfileMediaUpdate(BaseModel):
    avatar_url: str | None = None
    logo_light_url: str | None = None
    logo_dark_url: str | None = None
    favicon_url: str | None = None


class HallMediaItem(BaseModel):
    url: str
    media_type: str = Field(default="image", pattern="^(image|video|youtube)$")
    caption_ar: str | None = None
    caption_en: str | None = None


class HallMediaUpdate(BaseModel):
    cover_image_url: str | None = None
    items: list[HallMediaItem] = Field(default_factory=list)


async def _save_upload_file_with_limit(
    file: UploadFile,
    dest_path: Path,
    *,
    max_bytes: int,
    oversize_detail: str,
    empty_detail: str | None = None,
    chunk_size: int = 512 * 1024,
) -> int:
    """Stream an upload to disk, closing the handle before unlinking rejected files."""
    size_bytes = 0
    oversized = False
    with dest_path.open("wb") as out:
        while chunk := await file.read(chunk_size):
            size_bytes += len(chunk)
            if size_bytes > max_bytes:
                oversized = True
                break
            out.write(chunk)

    if oversized:
        dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=413, detail=oversize_detail)
    if empty_detail and size_bytes == 0:
        dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=empty_detail)
    return size_bytes


@router.post("/auth/me/avatar")
async def upload_my_avatar(
    file: UploadFile = File(...),
    persist: bool = Form(default=True),
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_auth),
):
    content_type = (file.content_type or "").lower().split(";", 1)[0].strip()
    if content_type not in ALLOWED_AVATAR_TYPES:
        raise HTTPException(
            status_code=400,
            detail="Unsupported avatar image type. Allowed: JPEG, PNG, WebP, GIF.",
        )

    raw_ext = Path(file.filename or "").suffix.lower()
    if raw_ext and raw_ext not in ALLOWED_AVATAR_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail="Unsupported avatar file extension. Allowed: .jpg, .jpeg, .png, .webp, .gif.",
        )

    if auth.user.user_type == UserType.SUPER_ADMIN and not auth.tenant_id:
        scope_slug = "platform"
    else:
        if not auth.tenant_id:
            raise HTTPException(status_code=403, detail="Tenant context required for user avatar")
        tenant = (
            await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))
        ).scalar_one_or_none()
        if not tenant:
            raise HTTPException(status_code=404, detail="Tenant not found")
        scope_slug = tenant.slug

    ext = raw_ext or ALLOWED_AVATAR_TYPES[content_type]
    head = await file.read(64)
    detected = _detect_media_format(head)
    if not detected or detected[0] != "image":
        raise HTTPException(
            status_code=400,
            detail="Invalid avatar file signature. Allowed: JPEG, PNG, WebP, GIF.",
        )
    await file.seek(0)
    _, detected_mime, detected_ext = detected
    filename = f"{uuid.uuid4().hex}{detected_ext}"
    target_dir = get_media_root() / scope_slug / "avatars"
    target_dir.mkdir(parents=True, exist_ok=True)
    dest_path = target_dir / filename

    size_bytes = await _save_upload_file_with_limit(
        file,
        dest_path,
        max_bytes=MAX_AVATAR_BYTES,
        oversize_detail="Avatar image exceeds 5MB limit",
        empty_detail="Uploaded avatar image is empty",
        chunk_size=512 * 1024,
    )

    public_url = f"/media/{scope_slug}/avatars/{filename}"
    if persist:
        auth.user.avatar_url = public_url
        await db.commit()

    return {
        "url": public_url,
        "media_type": "image",
        "content_type": detected_mime,
        "size_bytes": size_bytes,
        "persisted": bool(persist),
    }


@router.post("/erp/uploads/media")
async def upload_media_file(
    request: Request,
    file: UploadFile = File(...),
    folder: str = Form(default="general"),
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(
        require_roles({UserType.INTERNAL_STAFF}, STAFF_MEDIA_ROLES, required_perm=("branding", "edit"))
    ),
):
    content_type = (file.content_type or "").lower().split(";", 1)[0].strip()
    if content_type not in ALLOWED_TYPES:
        raise HTTPException(status_code=400, detail=f"Unsupported file type: {content_type}")

    head = await file.read(64)
    detected = _detect_media_format(head)
    if not detected:
        raise HTTPException(
            status_code=400,
            detail="Unsupported or invalid media file signature. Allowed: JPEG, PNG, WebP, GIF, MP4, WebM.",
        )
    await file.seek(0)
    media_type, detected_mime, detected_ext = detected

    tenant = await _resolve_tenant(request, db, auth)
    safe_folder = re.sub(r"[^a-z0-9_-]", "", folder.lower()) or "general"
    target_dir = get_media_root() / tenant.slug / safe_folder
    target_dir.mkdir(parents=True, exist_ok=True)

    filename = f"{uuid.uuid4().hex}{detected_ext}"
    dest_path = target_dir / filename

    size_bytes = await _save_upload_file_with_limit(
        file,
        dest_path,
        max_bytes=100 * 1024 * 1024,
        oversize_detail="File exceeds 100MB limit",
        chunk_size=1024 * 1024,
    )

    public_url = f"/media/{tenant.slug}/{safe_folder}/{filename}"
    return {
        "url": public_url,
        "media_type": media_type,
        "content_type": detected_mime,
        "size_bytes": size_bytes,
    }


@router.put("/erp/settings/profile-media")
async def update_profile_and_brand_media(
    payload: ProfileMediaUpdate,
    request: Request,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(
        require_roles({UserType.INTERNAL_STAFF}, ADMIN_MEDIA_ROLES, required_perm=("branding", "edit"))
    ),
):
    tenant = await _resolve_tenant(request, db, auth)
    branding = (
        await db.execute(select(TenantBranding).where(TenantBranding.tenant_id == tenant.id))
    ).scalar_one_or_none()
    if not branding:
        branding = TenantBranding(id=uuid.uuid4(), tenant_id=tenant.id)
        db.add(branding)

    fields_set = payload.model_fields_set

    def _norm(v: str | None) -> str | None:
        if v is None:
            return None
        s = v.strip()
        if not s:
            return None
        low = s.lower()
        base = low.split("?", 1)[0].split("#", 1)[0]
        if (
            any(ch in s for ch in ("\r", "\n", "\x00", '"', "'", "<", ">"))
            or low.startswith(("javascript:", "data:", "vbscript:"))
            or base.endswith(".svg")
            or not (s.startswith("/media/") or s.startswith("/uploads/") or low.startswith("https://"))
        ):
            raise HTTPException(status_code=400, detail="Invalid or unsafe media URL")
        return s

    if "logo_light_url" in fields_set:
        branding.logo_light_url = _norm(payload.logo_light_url)
    if "logo_dark_url" in fields_set:
        branding.logo_dark_url = _norm(payload.logo_dark_url)
    if "favicon_url" in fields_set:
        branding.favicon_url = _norm(payload.favicon_url)

    settings = dict(tenant.settings or {})
    profile_media = dict(settings.get("profile_media") or {})
    if "avatar_url" in fields_set:
        av = _norm(payload.avatar_url)
        profile_media["owner_avatar_url"] = av
        if hasattr(auth.user, "avatar_url"):
            auth.user.avatar_url = av
    if "logo_light_url" in fields_set:
        profile_media["logo_light_url"] = branding.logo_light_url
    if "logo_dark_url" in fields_set:
        profile_media["logo_dark_url"] = branding.logo_dark_url
    settings["profile_media"] = profile_media
    tenant.settings = settings

    await db.commit()
    return {"status": "ok", "profile_media": profile_media}


@router.put("/venue/halls/{hall_id}/media")
async def update_hall_media(
    hall_id: uuid.UUID,
    payload: HallMediaUpdate,
    request: Request,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(
        require_roles({UserType.INTERNAL_STAFF}, STAFF_MEDIA_ROLES, required_perm=("branding", "edit"))
    ),
):
    tenant = await _resolve_tenant(request, db, auth)
    hall = (
        await db.execute(select(Hall).where(Hall.id == hall_id, Hall.tenant_id == tenant.id))
    ).scalar_one_or_none()
    if not hall:
        raise HTTPException(status_code=404, detail="Hall not found")

    settings = dict(tenant.settings or {})
    hall_media_map: dict[str, Any] = dict(settings.get("hall_media") or {})
    existing_hm = dict(hall_media_map.get(str(hall.id)) or {})
    existing_hm.update(
        {
            "hall_id": str(hall.id),
            "hall_name": hall.name,
            "hall_name_ar": hall.name_ar,
            "cover_image_url": payload.cover_image_url,
            "items": [item.model_dump() for item in payload.items],
        }
    )
    hall_media_map[str(hall.id)] = existing_hm
    settings["hall_media"] = hall_media_map
    tenant.settings = settings
    await db.commit()
    return {"status": "ok", "hall_media": hall_media_map[str(hall.id)]}


@router.get("/public/venue/media")
async def get_public_venue_media(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    tenant = await _resolve_tenant(request, db)
    branding = (
        await db.execute(select(TenantBranding).where(TenantBranding.tenant_id == tenant.id))
    ).scalar_one_or_none()
    halls = (
        await db.execute(
            select(Hall).where(Hall.tenant_id == tenant.id, Hall.lifecycle == RecordLifecycle.ACTIVE)
        )
    ).scalars().all()
    settings = dict(tenant.settings or {})
    hall_media_map = settings.get("hall_media") or {}
    profile_media = settings.get("profile_media") or {}

    return {
        "tenant_slug": tenant.slug,
        "venue_name": tenant.name,
        "location": serialize_location(tenant),
        "profile_media": {
            "owner_avatar_url": profile_media.get("owner_avatar_url"),
            "logo_light_url": (branding.logo_light_url if branding else None) or profile_media.get("logo_light_url"),
            "logo_dark_url": (branding.logo_dark_url if branding else None) or profile_media.get("logo_dark_url"),
            "favicon_url": branding.favicon_url if branding else None,
        },
        "halls": [
            {
                "id": str(h.id),
                "name": h.name,
                "name_ar": h.name_ar,
                "capacity_banquet": h.capacity_banquet,
                "capacity_theater": h.capacity_theater,
                "base_price": float(h.base_price) if h.base_price is not None else 0,
                "location": serialize_location(h, fallback_tenant=tenant),
                "media": hall_media_map.get(str(h.id), {"cover_image_url": None, "items": []}),
            }
            for h in halls
        ],
    }


@public_media_router.api_route("/media/{file_path:path}", methods=["GET", "HEAD"])
async def serve_public_media(file_path: str, request: Request):
    root = get_media_root().resolve()
    target = (root / file_path).resolve()
    if not target.is_relative_to(root) or not target.is_file():
        raise HTTPException(status_code=404, detail="Media asset not found")

    file_size = target.stat().st_size
    is_safe_inline = target.suffix.lower() in _SAFE_INLINE_MEDIA_EXTS
    content_type = _guess_media_type(target) if is_safe_inline else "application/octet-stream"
    base_headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=86400",
        "Cross-Origin-Resource-Policy": "cross-origin",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
    }
    if not is_safe_inline:
        base_headers["Content-Disposition"] = f'attachment; filename="{target.name}"'

    range_header = (request.headers.get("range") or "").strip()
    if range_header and range_header.startswith("bytes="):
        spec = range_header[len("bytes="):].split(",", 1)[0].strip()
        if "-" not in spec:
            return Response(status_code=416, headers={"Content-Range": f"bytes */{file_size}"})
        start_s, end_s = spec.split("-", 1)
        try:
            if start_s == "":
                suffix_len = int(end_s)
                if suffix_len <= 0:
                    return Response(status_code=416, headers={"Content-Range": f"bytes */{file_size}"})
                start = max(0, file_size - suffix_len)
                end = file_size - 1
            else:
                start = int(start_s)
                end = int(end_s) if end_s else file_size - 1
        except ValueError:
            return Response(status_code=416, headers={"Content-Range": f"bytes */{file_size}"})

        if start < 0 or start >= file_size or end < start:
            return Response(status_code=416, headers={"Content-Range": f"bytes */{file_size}"})
        end = min(end, file_size - 1)
        length = end - start + 1
        headers = {
            **base_headers,
            "Content-Range": f"bytes {start}-{end}/{file_size}",
            "Content-Length": str(length),
        }
        if request.method == "HEAD":
            return Response(status_code=206, media_type=content_type, headers=headers)
        return StreamingResponse(
            _iter_file_range(target, start, end),
            status_code=206,
            media_type=content_type,
            headers=headers,
        )

    headers = {**base_headers, "Content-Length": str(file_size)}
    if request.method == "HEAD":
        return Response(status_code=200, media_type=content_type, headers=headers)
    return StreamingResponse(
        _iter_file_range(target, 0, max(0, file_size - 1)) if file_size > 0 else iter([b""]),
        status_code=200,
        media_type=content_type,
        headers=headers,
    )

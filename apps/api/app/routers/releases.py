import hashlib
import json
import logging
from pathlib import Path
import re
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.tenant_middleware import resolve_active_tenant_by_slug
from app.models.tenant import Tenant

router = APIRouter(prefix="/api/v1/public/releases", tags=["Public Native Releases"])

_LOGGER = logging.getLogger(__name__)
_RELEASES_DIR = Path(__file__).resolve().parents[4] / "apps" / "web" / "public" / "releases"
_SAFE_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,48}$")

_DEFAULT_FILES = {
    "windows": {
        "filename": "EventLedger-Setup-3.0.0-x64.exe",
        "media_type": "application/vnd.microsoft.portable-executable",
    },
    "android": {
        "filename": "EventLedger-Mobile-3.0.0.apk",
        "media_type": "application/vnd.android.package-archive",
    },
    "android_aab": {
        "filename": "EventLedger-Mobile-3.0.0.aab",
        "media_type": "application/octet-stream",
    },
}


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _load_manifest() -> dict:
    manifest_file = _RELEASES_DIR / "releases.json"
    if manifest_file.exists():
        try:
            data = json.loads(manifest_file.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("artifacts"), dict):
                return data
        except Exception as exc:
            _LOGGER.warning("Failed to parse releases manifest: %s", type(exc).__name__)
    artifacts: dict = {}
    for plat, info in _DEFAULT_FILES.items():
        fp = _RELEASES_DIR / info["filename"]
        if fp.exists():
            artifacts[plat] = {
                "platform": plat,
                "filename": info["filename"],
                "version": "3.0.0",
                "size_bytes": fp.stat().st_size,
                "sha256": _sha256_file(fp),
                "url": f"/releases/{info['filename']}",
                "download_url": f"/api/v1/public/releases/download/{plat}",
            }
    return {"product": "EventLedger", "version": "3.0.0", "artifacts": artifacts}


async def _resolve_optional_tenant(
    request: Request,
    tenant_slug: Optional[str],
    db: AsyncSession,
) -> Optional[Tenant]:
    if tenant_slug and tenant_slug.strip():
        return await resolve_active_tenant_by_slug(db, tenant_slug.strip().lower())
    return getattr(getattr(request, "state", None), "tenant", None)


def _append_ver(url: str, sha: str) -> str:
    if not sha:
        return url
    sep = "&" if "?" in url else "?"
    return f"{url}{sep}v={sha[:12]}"


@router.get("")
async def get_public_releases(
    request: Request,
    tenant_slug: Optional[str] = Query(default=None),
    db: AsyncSession = Depends(get_db),
):
    manifest = _load_manifest()
    tenant = await _resolve_optional_tenant(request, tenant_slug, db)

    artifacts = dict(manifest.get("artifacts") or {})
    out_artifacts: dict = {}
    for plat, item in artifacts.items():
        entry = dict(item)
        sha = str(entry.get("sha256") or "")
        dl_url = entry.get("download_url") or f"/api/v1/public/releases/download/{plat}"
        if tenant is not None:
            sep = "&" if "?" in dl_url else "?"
            dl_url = f"{dl_url}{sep}tenant_slug={tenant.slug}"
        entry["tenant_download_url"] = _append_ver(dl_url, sha)
        out_artifacts[plat] = entry

    tenant_binding = None
    if tenant is not None:
        win_sha = str((artifacts.get("windows") or {}).get("sha256") or "")
        and_sha = str((artifacts.get("android") or {}).get("sha256") or "")
        tenant_binding = {
            "tenant_id": str(tenant.id),
            "tenant_slug": tenant.slug,
            "tenant_name": tenant.name,
            "storefront_url": f"/ar/t/{tenant.slug}/venue",
            "erp_url": f"/ar/t/{tenant.slug}/erp/dashboard",
            "portal_url": f"/ar/t/{tenant.slug}/portal/dashboard",
            "windows_download_url": _append_ver(
                f"/api/v1/public/releases/download/windows?tenant_slug={tenant.slug}", win_sha
            ),
            "android_download_url": _append_ver(
                f"/api/v1/public/releases/download/android?tenant_slug={tenant.slug}", and_sha
            ),
        }

    return {
        "product": manifest.get("product", "EventLedger"),
        "version": manifest.get("version", "3.0.0"),
        "built_at": manifest.get("built_at"),
        "artifacts": out_artifacts,
        "tenant_binding": tenant_binding,
    }


@router.get("/download/{platform}")
async def download_release_artifact(
    platform: str,
    tenant_slug: Optional[str] = Query(default=None),
):
    key = (platform or "").strip().lower()
    if key not in _DEFAULT_FILES:
        raise HTTPException(status_code=404, detail="Unsupported release platform")

    manifest = _load_manifest()
    art = (manifest.get("artifacts") or {}).get(key) or {}
    filename = Path(str(art.get("filename") or _DEFAULT_FILES[key]["filename"])).name
    releases_root = _RELEASES_DIR.resolve()
    file_path = (releases_root / filename).resolve()
    if not file_path.is_relative_to(releases_root) or not file_path.is_file():
        raise HTTPException(status_code=404, detail="Release package not available yet")

    sha = art.get("sha256") or _sha256_file(file_path)
    version = str(art.get("version") or manifest.get("version") or "3.0.0")

    download_name = filename
    clean_slug = (tenant_slug or "").strip().lower()
    if clean_slug and _SAFE_SLUG_RE.match(clean_slug):
        if key == "windows":
            download_name = f"EventLedger-{clean_slug}-Setup-{version}-x64.exe"
        elif key == "android_aab":
            download_name = f"EventLedger-{clean_slug}-Mobile-{version}.aab"
        else:
            download_name = f"EventLedger-{clean_slug}-Mobile-{version}.apk"

    return FileResponse(
        path=str(file_path),
        media_type=_DEFAULT_FILES[key]["media_type"],
        filename=download_name,
        headers={
            "X-Release-Version": version,
            "X-Artifact-SHA256": sha,
            "Cache-Control": "no-cache, must-revalidate",
        },
    )

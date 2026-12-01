"""Phase 7B Sanitized Vision OCR & Multi-Format File Ingestion + Confirmation Adoption."""
from __future__ import annotations

import csv
from datetime import timedelta
from decimal import Decimal, InvalidOperation
import hashlib
import hmac
import io
import json
from pathlib import Path
import re
import shutil
import subprocess
from typing import Any, Literal, Optional
import uuid
import xml.etree.ElementTree as ET
import zipfile
import zlib

from fastapi import HTTPException, UploadFile
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import AuthContext, derive_portal_realm, verify_event_access
from app.models.agent import (
    AgentActionAudit,
    AgentActionStatus,
    AgentAttachment,
    AgentAttachmentAdoptionStatus,
    AgentInputMode,
    AgentMessage,
    AgentMessageRole,
)
from app.models.base import utcnow
from app.models.events import Event
from app.models.users import StaffRole, UserType
from app.services.agent_security_service import (
    redact_agent_payload,
    redact_agent_text,
    sanitize_untrusted_input,
)
from app.services.agent_service import AgentService, _identity_for_auth, _serialize_action_audit

Image.MAX_IMAGE_PIXELS = 25_000_000

_ALLOWED_IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}
_ALLOWED_IMAGE_MIMES = {"image/png", "image/jpeg", "image/webp"}
_ALLOWED_DOC_EXTENSIONS = {
    ".pdf",
    ".xlsx",
    ".csv",
    ".docx",
    ".txt",
    ".json",
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
}
_DISALLOWED_EXTENSIONS = {
    ".exe",
    ".dll",
    ".bat",
    ".cmd",
    ".sh",
    ".ps1",
    ".js",
    ".html",
    ".htm",
    ".svg",
    ".xlsm",
    ".docm",
    ".jar",
    ".msi",
    ".apk",
}

_MAX_ZIP_ENTRIES = 250
_MAX_ZIP_UNCOMPRESSED_BYTES = 25 * 1024 * 1024
_MAX_ZIP_COMPRESSION_RATIO = 100
_MAX_PDF_DECOMPRESSED_BYTES = 10 * 1024 * 1024

_XXE_RE = re.compile(r"<!\s*(?:DOCTYPE|ENTITY)\b", re.IGNORECASE)
_ARABIC_DIGITS_TRANS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")

_PROVIDER_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("KURAIMI", re.compile(r"(?:الكريمي|بنك\s+الكريمي|kuraimi)", re.IGNORECASE)),
    ("JAIB", re.compile(r"(?:محفظة\s+جيب|\bjaib\b|جيب\s+للدفع)", re.IGNORECASE)),
    ("JAWALI", re.compile(r"(?:جوالي|\bjawali\b)", re.IGNORECASE)),
    ("ONECASH", re.compile(r"(?:ون\s*كاش|ونكاش|one\s*cash)", re.IGNORECASE)),
    ("BANK_TRANSFER", re.compile(r"(?:حوالة\s+بنكية|تحويل\s+بنكي|\biban\b|bank\s+transfer)", re.IGNORECASE)),
)

_REF_RE = re.compile(
    r"(?:ref(?:erence)?(?:\s*(?:no|number|#))?|المرجع|رقم\s*(?:العملية|المرجع|السند|الحوالة)|txn\s*id)\s*[:#-]?\s*([A-Z0-9-]{4,36})",
    re.IGNORECASE,
)
_AMOUNT_CURR_RE = re.compile(
    r"(?:(?:amount|total|paid|المبلغ|الإجمالي|المدفوع)\s*[:=]?\s*)?(\d[\d,]*(?:\.\d{1,2})?)\s*(YER|SAR|USD|ريال\s+يمني|ريال\s+سعودي|دولار)",
    re.IGNORECASE,
)
_AMOUNT_LABEL_RE = re.compile(
    r"(?:amount|total|paid|المبلغ|الإجمالي|المدفوع)\s*[:=]\s*(\d[\d,]*(?:\.\d{1,2})?)",
    re.IGNORECASE,
)
_DATE_RE = re.compile(r"\b(20\d{2}[-/]\d{1,2}[-/]\d{1,2})\b")
_EVENT_CODE_RE = re.compile(r"\b(EV-[A-Z0-9-]+)\b", re.IGNORECASE)
_PHONE_RE = re.compile(r"(?:\+?\d[\d\s-]{6,14}\d)")


def get_agent_storage_root() -> Path:
    cfg = (getattr(settings, "AGENT_STORAGE_DIR", None) or "").strip()
    if cfg:
        root = Path(cfg)
    elif Path("/opt/eventledger").exists():
        root = Path("/opt/eventledger/storage/agent_attachments")
    else:
        root = Path(__file__).resolve().parents[2] / "storage" / "agent_attachments"
    resolved = root.resolve()
    resolved.mkdir(parents=True, exist_ok=True)
    return resolved


def _resolve_contained_storage_path(file_path: str) -> Path:
    root = get_agent_storage_root()
    candidate = Path(file_path).resolve()
    if not candidate.is_relative_to(root):
        raise HTTPException(status_code=400, detail="Attachment storage path outside managed storage root")
    return candidate


def _max_attachment_bytes() -> int:
    mb = max(1, int(getattr(settings, "AGENT_MAX_ATTACHMENT_MB", 15) or 15))
    return mb * 1024 * 1024


async def _read_upload_with_limit(upload: UploadFile) -> bytes:
    limit = _max_attachment_bytes()
    chunks: list[bytes] = []
    total = 0
    while chunk := await upload.read(512 * 1024):
        total += len(chunk)
        if total > limit:
            raise HTTPException(
                status_code=413,
                detail=f"Attachment exceeds {limit // (1024 * 1024)} MB limit",
            )
        chunks.append(chunk)
    raw = b"".join(chunks)
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded attachment is empty")
    return raw


def _validate_image_magic(raw: bytes, ext: str) -> str:
    if raw[:8] == b"\x89PNG\r\n\x1a\n":
        detected_ext, mime = ".png", "image/png"
    elif raw[:3] == b"\xff\xd8\xff":
        detected_ext, mime = ".jpeg", "image/jpeg"
    elif len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        detected_ext, mime = ".webp", "image/webp"
    else:
        raise HTTPException(status_code=400, detail="Invalid or spoofed image binary signature")

    if ext in (".jpg", ".jpeg"):
        norm_ext = ".jpeg"
    else:
        norm_ext = ext
    if norm_ext and norm_ext != detected_ext:
        raise HTTPException(status_code=400, detail="Image file extension does not match binary signature")
    return mime


def _extract_image_text_best_effort(raw: bytes) -> tuple[str, int, int, str]:
    try:
        with Image.open(io.BytesIO(raw)) as img:
            img.verify()
        with Image.open(io.BytesIO(raw)) as img:
            width, height = img.size
            img_format = img.format or "IMAGE"
            info_parts: list[str] = []
            for k, v in (img.info or {}).items():
                if isinstance(v, (str, bytes)) and str(k).lower() in (
                    "text",
                    "ocr_text",
                    "description",
                    "comment",
                    "title",
                    "receipt",
                    "parameters",
                ):
                    txt = v.decode("utf-8", errors="ignore") if isinstance(v, bytes) else v
                    if txt.strip():
                        info_parts.append(txt.strip())
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid or corrupted image file: {exc}") from exc

    tess_text = ""
    tesseract_bin = shutil.which("tesseract")
    if tesseract_bin:
        try:
            proc = subprocess.run(
                [tesseract_bin, "stdin", "stdout", "--psm", "6"],
                input=raw,
                capture_output=True,
                timeout=10,
                check=False,
            )
            if proc.returncode == 0 and proc.stdout:
                tess_text = proc.stdout.decode("utf-8", errors="ignore").strip()
        except Exception:
            pass

    combined = "\n".join(p for p in [*info_parts, tess_text] if p).strip()
    return combined, width, height, img_format


def _safe_zip_open_xml(zf: zipfile.ZipFile, member_name: str) -> Optional[ET.Element]:
    if member_name not in zf.namelist():
        return None
    raw_xml = zf.read(member_name)
    text_xml = raw_xml.decode("utf-8", errors="replace")
    if _XXE_RE.search(text_xml):
        raise HTTPException(status_code=400, detail="Rejected XML document containing forbidden DOCTYPE or ENTITY declaration")
    try:
        return ET.fromstring(raw_xml)
    except ET.ParseError as exc:
        raise HTTPException(status_code=400, detail=f"Malformed OOXML XML inside {member_name}: {exc}") from exc


def _validate_zip_archive(raw: bytes) -> zipfile.ZipFile:
    if not raw.startswith(b"PK\x03\x04"):
        raise HTTPException(status_code=400, detail="Invalid ZIP/OOXML container signature")
    try:
        zf = zipfile.ZipFile(io.BytesIO(raw))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Corrupted ZIP/OOXML document: {exc}") from exc

    infos = zf.infolist()
    if len(infos) > _MAX_ZIP_ENTRIES:
        zf.close()
        raise HTTPException(status_code=400, detail="Archive contains too many internal entries")

    total_uncompressed = 0
    for info in infos:
        name = info.filename
        if name.startswith("/") or name.startswith("\\") or ".." in Path(name).parts:
            zf.close()
            raise HTTPException(status_code=400, detail="Archive contains unsafe path traversal entry")
        total_uncompressed += int(info.file_size or 0)
        if total_uncompressed > _MAX_ZIP_UNCOMPRESSED_BYTES:
            zf.close()
            raise HTTPException(status_code=400, detail="Archive decompressed size exceeds 25 MB safety limit")
        comp = max(1, int(info.compress_size or 1))
        if (info.file_size or 0) / comp > _MAX_ZIP_COMPRESSION_RATIO:
            zf.close()
            raise HTTPException(status_code=400, detail="Archive rejected by zip-bomb compression ratio guard")
    return zf


def _parse_xlsx_bytes(raw: bytes) -> tuple[str, list[dict[str, Any]]]:
    zf = _validate_zip_archive(raw)
    try:
        shared_strings: list[str] = []
        sst_root = _safe_zip_open_xml(zf, "xl/sharedStrings.xml")
        if sst_root is not None:
            for si in sst_root.iter():
                if si.tag.endswith("}si") or si.tag == "si":
                    parts = [t.text or "" for t in si.iter() if t.tag.endswith("}t") or t.tag == "t"]
                    shared_strings.append("".join(parts))

        sheet_names = sorted(
            n for n in zf.namelist() if re.match(r"^xl/worksheets/sheet\d+\.xml$", n, re.IGNORECASE)
        )
        if not sheet_names:
            raise HTTPException(status_code=400, detail="XLSX workbook contains no worksheets")
        ws_root = _safe_zip_open_xml(zf, sheet_names[0])
        if ws_root is None:
            return "", []

        matrix: list[list[str]] = []
        for row_el in ws_root.iter():
            if not (row_el.tag.endswith("}row") or row_el.tag == "row"):
                continue
            row_cells: dict[int, str] = {}
            max_col = -1
            for c_el in row_el:
                if not (c_el.tag.endswith("}c") or c_el.tag == "c"):
                    continue
                ref = c_el.attrib.get("r", "")
                col_letters = "".join(ch for ch in ref if ch.isalpha()).upper()
                col_idx = 0
                for ch in col_letters:
                    col_idx = col_idx * 26 + (ord(ch) - ord("A") + 1)
                col_idx = max(0, col_idx - 1) if col_letters else (max_col + 1)
                max_col = max(max_col, col_idx)

                c_type = c_el.attrib.get("t", "")
                val_str = ""
                if c_type == "inlineStr":
                    val_str = "".join(t.text or "" for t in c_el.iter() if t.tag.endswith("}t") or t.tag == "t")
                else:
                    v_el = next((ch for ch in c_el if ch.tag.endswith("}v") or ch.tag == "v"), None)
                    if v_el is not None and v_el.text is not None:
                        if c_type == "s":
                            idx = int(v_el.text)
                            val_str = shared_strings[idx] if 0 <= idx < len(shared_strings) else ""
                        else:
                            val_str = v_el.text
                row_cells[col_idx] = val_str.strip()
            if max_col >= 0:
                matrix.append([row_cells.get(i, "") for i in range(max_col + 1)])

        rows_out: list[dict[str, Any]] = []
        lines_out: list[str] = []
        if matrix:
            headers = [h or f"col_{i+1}" for i, h in enumerate(matrix[0])]
            lines_out.append(" | ".join(headers))
            for r in matrix[1:]:
                if not any(cell.strip() for cell in r):
                    continue
                row_dict = {headers[i]: (r[i] if i < len(r) else "") for i in range(len(headers))}
                rows_out.append(row_dict)
                lines_out.append(" | ".join(str(v) for v in row_dict.values()))
        return "\n".join(lines_out), rows_out
    finally:
        zf.close()


def _parse_docx_bytes(raw: bytes) -> tuple[str, list[dict[str, Any]]]:
    zf = _validate_zip_archive(raw)
    try:
        doc_root = _safe_zip_open_xml(zf, "word/document.xml")
        if doc_root is None:
            raise HTTPException(status_code=400, detail="DOCX file missing word/document.xml")

        paragraphs: list[str] = []
        for p in doc_root.iter():
            if p.tag.endswith("}p") or p.tag == "p":
                txt = "".join(t.text or "" for t in p.iter() if t.tag.endswith("}t") or t.tag == "t").strip()
                if txt:
                    paragraphs.append(txt)

        rows_out: list[dict[str, Any]] = []
        for tbl in doc_root.iter():
            if not (tbl.tag.endswith("}tbl") or tbl.tag == "tbl"):
                continue
            tbl_rows: list[list[str]] = []
            for tr in tbl:
                if tr.tag.endswith("}tr") or tr.tag == "tr":
                    cells: list[str] = []
                    for tc in tr:
                        if tc.tag.endswith("}tc") or tc.tag == "tc":
                            c_txt = " ".join(
                                (t.text or "").strip() for t in tc.iter() if t.tag.endswith("}t") or t.tag == "t"
                            ).strip()
                            cells.append(c_txt)
                    if cells:
                        tbl_rows.append(cells)
            if len(tbl_rows) >= 2:
                headers = [h or f"col_{i+1}" for i, h in enumerate(tbl_rows[0])]
                for r in tbl_rows[1:]:
                    rows_out.append({headers[i]: (r[i] if i < len(r) else "") for i in range(len(headers))})
        return "\n".join(paragraphs), rows_out
    finally:
        zf.close()


def _parse_pdf_bytes(raw: bytes) -> str:
    if not raw.startswith(b"%PDF-"):
        raise HTTPException(status_code=400, detail="Invalid PDF file header")

    extracted_parts: list[str] = []
    # Check decompressed FlateDecode streams safely bounded
    for m in re.finditer(rb"stream\r?\n(.*?)\r?\n?endstream", raw, flags=re.DOTALL):
        stream_data = m.group(1)
        decoded_stream = stream_data
        try:
            decomp = zlib.decompressobj()
            decoded_stream = decomp.decompress(stream_data, _MAX_PDF_DECOMPRESSED_BYTES + 1)
            if len(decoded_stream) > _MAX_PDF_DECOMPRESSED_BYTES:
                raise HTTPException(status_code=400, detail="PDF stream exceeds safe decompression limit")
        except HTTPException:
            raise
        except Exception:
            decoded_stream = stream_data

        text_frag = decoded_stream.decode("latin-1", errors="ignore")
        for tj in re.finditer(r"\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*(?:Tj|'|\"|TJ)", text_frag):
            cleaned = (
                tj.group(1)
                .replace("\\(", "(")
                .replace("\\)", ")")
                .replace("\\\\", "\\")
                .strip()
            )
            if cleaned:
                extracted_parts.append(cleaned)

    # Also capture readable UTF-8 text outside compressed streams as fallback
    if not extracted_parts:
        ascii_runs = re.findall(rb"[\x20-\x7E]{5,}", raw)
        filtered = [
            r.decode("ascii", errors="ignore")
            for r in ascii_runs
            if not r.startswith((b"%PDF-", b"endobj", b"endstream", b"xref", b"trailer", b"startxref"))
        ]
        extracted_parts.extend(filtered[:60])
    return "\n".join(extracted_parts).strip()


def _parse_csv_bytes(raw: bytes) -> tuple[str, list[dict[str, Any]]]:
    for enc in ("utf-8-sig", "cp1256", "latin-1"):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    else:
        text = raw.decode("utf-8", errors="replace")

    reader = csv.DictReader(io.StringIO(text))
    rows = [dict(r) for r in reader if any(str(v or "").strip() for v in r.values())]
    return text.strip(), rows[:500]


def _parse_json_bytes(raw: bytes) -> tuple[str, list[dict[str, Any]]]:
    try:
        parsed = json.loads(raw.decode("utf-8-sig"))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid JSON attachment: {exc}") from exc
    if isinstance(parsed, list):
        rows = [r for r in parsed if isinstance(r, dict)][:500]
    elif isinstance(parsed, dict):
        rows = parsed.get("rows") if isinstance(parsed.get("rows"), list) else [parsed]
    else:
        rows = [{"value": parsed}]
    return json.dumps(parsed, ensure_ascii=False, indent=2), rows


def _normalize_currency_token(tok: str) -> str:
    up = (tok or "").upper().strip()
    if "SAR" in up or "سعودي" in tok:
        return "SAR"
    if "USD" in up or "$" in tok or "دولار" in tok:
        return "USD"
    return "YER"


def extract_structured_domain_data(
    sanitized_text: str,
    table_rows: Optional[list[dict[str, Any]]] = None,
) -> dict[str, Any]:
    """Extract receipt/transfer details, guest lists, inventory rows, or BEO notes safely."""
    norm = (sanitized_text or "").translate(_ARABIC_DIGITS_TRANS)
    rows = list(table_rows or [])

    provider: Optional[str] = None
    for code, pat in _PROVIDER_PATTERNS:
        if pat.search(norm):
            provider = code
            break

    ref_m = _REF_RE.search(norm)
    reference_number = ref_m.group(1).strip() if ref_m else None

    amount: Optional[float] = None
    currency: Optional[str] = None
    amt_m = _AMOUNT_CURR_RE.search(norm)
    if amt_m:
        try:
            amount = float(Decimal(amt_m.group(1).replace(",", "")))
            currency = _normalize_currency_token(amt_m.group(2))
        except (InvalidOperation, ValueError):
            pass
    elif (lbl_m := _AMOUNT_LABEL_RE.search(norm)) is not None:
        try:
            amount = float(Decimal(lbl_m.group(1).replace(",", "")))
        except (InvalidOperation, ValueError):
            pass

    if not currency:
        if re.search(r"\bSAR\b|ريال\s+سعودي", norm, re.IGNORECASE):
            currency = "SAR"
        elif re.search(r"\bUSD\b|دولار", norm, re.IGNORECASE):
            currency = "USD"
        elif re.search(r"\bYER\b|ريال\s+يمني|الكريمي|جيب|جوالي|ون\s*كاش", norm, re.IGNORECASE):
            currency = "YER"

    date_m = _DATE_RE.search(norm)
    tx_date = date_m.group(1) if date_m else None
    ev_m = _EVENT_CODE_RE.search(norm)
    event_code = ev_m.group(1).upper() if ev_m else None

    # Parse structured rows into Guests or Inventory or BEO notes
    guest_candidates: list[dict[str, Any]] = []
    inventory_candidates: list[dict[str, Any]] = []
    beo_notes: list[str] = []

    for r in rows:
        low_map = {str(k).strip().lower(): str(v or "").strip() for k, v in r.items()}
        g_name = (
            low_map.get("holder_name")
            or low_map.get("full_name")
            or low_map.get("guest_name")
            or low_map.get("name_guest")
            or low_map.get("الاسم")
        )
        if g_name and (
            "holder_name" in low_map
            or "full_name" in low_map
            or "guest_name" in low_map
            or "pass_type" in low_map
            or "vip_tier" in low_map
            or "phone" in low_map
            or "الجوال" in low_map
        ):
            guest_candidates.append(
                {
                    "full_name": g_name[:255],
                    "phone": (low_map.get("phone") or low_map.get("holder_phone") or low_map.get("الجوال") or "")[:40] or None,
                    "pass_type": (low_map.get("pass_type") or low_map.get("vip_tier") or "VIP_PASS").upper()[:40],
                }
            )
            continue

        inv_name = low_map.get("name") or low_map.get("item_name") or low_map.get("الصنف")
        if inv_name and (
            "total_stock" in low_map
            or "stock" in low_map
            or "unit_addon_price" in low_map
            or "category" in low_map
        ):
            try:
                stock_val = max(0, int(float(low_map.get("total_stock") or low_map.get("stock") or "0")))
            except ValueError:
                stock_val = 0
            try:
                price_val = float(Decimal(low_map.get("unit_addon_price") or "0"))
            except (InvalidOperation, ValueError):
                price_val = 0.0
            inventory_candidates.append(
                {
                    "name": inv_name[:255],
                    "name_ar": (low_map.get("name_ar") or "")[:255] or None,
                    "category": (low_map.get("category") or "GENERAL").upper()[:80],
                    "total_stock": stock_val,
                    "unit_addon_price": price_val,
                }
            )

    # Line-based guest fallback for OCR / TXT guest lists (e.g. "Guest: Ahmed Ali +967771234567")
    if not guest_candidates:
        for line in norm.splitlines():
            clean_ln = line.strip()
            if re.match(r"^(?:guest|vip|ضيف)\s*[:\-]", clean_ln, re.IGNORECASE):
                stripped = re.sub(r"^(?:guest|vip|ضيف)\s*[:\-]\s*", "", clean_ln, flags=re.IGNORECASE)
                ph_m = _PHONE_RE.search(stripped)
                phone = ph_m.group(0).strip() if ph_m else None
                name_only = _PHONE_RE.sub("", stripped).strip(" -|,")
                if name_only:
                    guest_candidates.append(
                        {"full_name": name_only[:255], "phone": phone, "pass_type": "VIP_PASS"}
                    )

    # Line-based BEO / Catering extraction
    for line in norm.splitlines():
        if re.search(r"(?:BEO|عشاء|بوفيه|ضيافة|زفة|مقيل|كوشة|catering|setup|stage|sound)", line, re.IGNORECASE):
            beo_notes.append(line.strip()[:300])

    document_type = "GENERAL_DOCUMENT"
    confidence = 0.45
    suggested_adoption: Optional[str] = None
    if provider or reference_number or amount is not None:
        document_type = "PAYMENT_RECEIPT"
        score = 0.40 + (0.25 if provider else 0.0) + (0.20 if reference_number else 0.0) + (0.15 if amount is not None else 0.0)
        confidence = round(min(0.99, score), 2)
        suggested_adoption = "RECORD_RECEIPT_DRAFT"
    elif guest_candidates:
        document_type = "GUEST_LIST"
        confidence = 0.88
        suggested_adoption = "IMPORT_GUESTS"
    elif inventory_candidates:
        document_type = "INVENTORY_SHEET"
        confidence = 0.88
        suggested_adoption = "IMPORT_INVENTORY"
    elif beo_notes:
        document_type = "BEO_NOTES"
        confidence = 0.78
        suggested_adoption = "UPDATE_BEO_DRAFT"

    return redact_agent_payload(
        {
            "document_type": document_type,
            "confidence": confidence,
            "suggested_adoption": suggested_adoption,
            "receipt_fields": {
                "provider": provider,
                "reference_number": reference_number,
                "amount": amount,
                "currency": currency,
                "transaction_date": tx_date,
                "event_code": event_code,
            }
            if (provider or reference_number or amount is not None)
            else None,
            "guests_count": len(guest_candidates),
            "guests": guest_candidates[:200],
            "inventory_count": len(inventory_candidates),
            "inventory_items": inventory_candidates[:200],
            "beo_notes": beo_notes[:40],
            "rows_count": len(rows),
            "table_rows_preview": rows[:25],
        }
    )


class AgentIngestionService:
    """Tenant-isolated attachment storage, sanitized OCR, multi-format parsing, and confirmation adoption."""

    @staticmethod
    def serialize_attachment(att: AgentAttachment) -> dict[str, Any]:
        return {
            "id": str(att.id),
            "conversation_id": str(att.conversation_id) if att.conversation_id else None,
            "tenant_id": str(att.tenant_id) if att.tenant_id else None,
            "portal_realm": att.portal_realm,
            "user_id": str(att.user_id),
            "file_name": att.file_name,
            "mime_type": att.mime_type,
            "file_size": int(att.file_size or 0),
            "sha256_checksum": att.sha256_checksum,
            "extracted_text": redact_agent_text(att.extracted_text or ""),
            "structured_json": redact_agent_payload(att.structured_json or {}),
            "adoption_status": att.adoption_status,
            "created_at": att.created_at.isoformat(),
        }

    @staticmethod
    def _save_bytes_isolated(
        *,
        realm: str,
        tenant_id: Optional[uuid.UUID],
        raw_bytes: bytes,
        safe_ext: str,
    ) -> tuple[Path, str]:
        root = get_agent_storage_root()
        scope_folder = str(tenant_id) if tenant_id else "platform"
        day_folder = utcnow().strftime("%Y%m%d")
        dest_dir = (root / realm.lower() / scope_folder / day_folder).resolve()
        if not dest_dir.is_relative_to(root):
            raise HTTPException(status_code=400, detail="Invalid attachment storage path")
        dest_dir.mkdir(parents=True, exist_ok=True)
        dest_path = (dest_dir / f"{uuid.uuid4().hex}{safe_ext}").resolve()
        with dest_path.open("wb") as fh:
            fh.write(raw_bytes)
        sha = hashlib.sha256(raw_bytes).hexdigest()
        return dest_path, sha

    @staticmethod
    async def get_owned_attachment(
        db: AsyncSession,
        auth: AuthContext,
        attachment_id: uuid.UUID,
    ) -> AgentAttachment:
        realm = derive_portal_realm(auth.user.user_type)
        stmt = select(AgentAttachment).where(
            AgentAttachment.id == attachment_id,
            AgentAttachment.portal_realm == realm,
        )
        if realm == "PLATFORM":
            stmt = stmt.where(AgentAttachment.tenant_id.is_(None))
        else:
            stmt = stmt.where(AgentAttachment.tenant_id == auth.tenant_id)
        att = (await db.execute(stmt)).scalar_one_or_none()
        if not att:
            raise HTTPException(status_code=404, detail="Agent attachment not found")

        is_admin_same_tenant = (
            realm == "STAFF"
            and auth.staff_role in (StaffRole.OWNER, StaffRole.ADMIN)
        )
        if att.user_id != auth.user.id and not is_admin_same_tenant:
            raise HTTPException(status_code=404, detail="Agent attachment not found")
        return att

    @staticmethod
    async def get_attachment_for_download(
        db: AsyncSession,
        auth: AuthContext,
        attachment_id: uuid.UUID,
    ) -> tuple[Path, str, str, str]:
        att = await AgentIngestionService.get_owned_attachment(db, auth, attachment_id)
        file_path = _resolve_contained_storage_path(att.storage_path)
        if not file_path.exists():
            raise HTTPException(status_code=404, detail="Attachment file missing on storage")
        actual_sha = hashlib.sha256(file_path.read_bytes()).hexdigest()
        if not hmac.compare_digest(actual_sha.lower(), (att.sha256_checksum or "").lower()):
            raise HTTPException(status_code=500, detail="Attachment integrity verification failed")
        return file_path, att.file_name, att.mime_type, actual_sha

    @staticmethod
    async def process_vision_ocr(
        db: AsyncSession,
        auth: AuthContext,
        *,
        file: UploadFile,
        conversation_id: Optional[uuid.UUID] = None,
        extracted_text_hint: Optional[str] = None,
        propose_adoption: bool = False,
        event_id: Optional[uuid.UUID] = None,
        ip_address: Optional[str] = None,
    ) -> dict[str, Any]:
        orig_name = Path(file.filename or "capture.png").name[:255]
        ext = Path(orig_name).suffix.lower() or ".png"
        if ext in _DISALLOWED_EXTENSIONS or ext not in _ALLOWED_IMAGE_EXTENSIONS:
            raise HTTPException(
                status_code=400,
                detail="Unsupported image format for OCR. Allowed: PNG, JPG, JPEG, WebP.",
            )
        declared_ct = (file.content_type or "").lower().split(";", 1)[0].strip()
        if declared_ct and declared_ct not in _ALLOWED_IMAGE_MIMES and declared_ct != "application/octet-stream":
            raise HTTPException(status_code=400, detail="Unsupported image Content-Type")

        raw = await _read_upload_with_limit(file)
        mime_type = _validate_image_magic(raw, ext)
        img_text, width, height, img_fmt = _extract_image_text_best_effort(raw)
        merged_raw_text = "\n".join(p for p in [img_text, (extracted_text_hint or "").strip()] if p).strip()

        san = sanitize_untrusted_input(merged_raw_text, max_chars=12000)
        clean_text = redact_agent_text(san["sanitized_text"])
        structured = extract_structured_domain_data(clean_text)
        structured["image_metadata"] = {"width": width, "height": height, "format": img_fmt}
        structured["security_scan"] = {
            "injection_detected": san["injection_detected"],
            "flags": san["flags"],
        }

        realm, _ = _identity_for_auth(auth)
        conv_obj = (
            await AgentService._get_owned_conversation(db, auth, conversation_id)
            if conversation_id is not None
            else None
        )
        dest_path, sha = AgentIngestionService._save_bytes_isolated(
            realm=realm,
            tenant_id=None if realm == "PLATFORM" else auth.tenant_id,
            raw_bytes=raw,
            safe_ext=".png" if mime_type == "image/png" else (".webp" if mime_type == "image/webp" else ".jpg"),
        )

        att = AgentAttachment(
            conversation_id=conv_obj.id if conv_obj else None,
            tenant_id=None if realm == "PLATFORM" else auth.tenant_id,
            portal_realm=realm,
            user_id=auth.user.id,
            file_name=orig_name,
            mime_type=mime_type,
            file_size=len(raw),
            storage_path=str(dest_path),
            sha256_checksum=sha,
            extracted_text=clean_text,
            structured_json=structured,
            adoption_status=AgentAttachmentAdoptionStatus.EXTRACTED.value,
        )
        db.add(att)
        await db.flush()

        if conv_obj is not None:
            db.add(
                AgentMessage(
                    conversation_id=conv_obj.id,
                    role=AgentMessageRole.USER.value,
                    content=redact_agent_text(f"[OCR Image: {orig_name}]\n{clean_text}")[:4000],
                    input_mode=AgentInputMode.OCR.value,
                    action_status=AgentActionStatus.NONE.value,
                )
            )
            conv_obj.last_message_at = utcnow()

        await db.commit()
        await db.refresh(att)

        pending_proposal: Optional[dict[str, Any]] = None
        if propose_adoption and structured.get("suggested_adoption"):
            adopt_res = await AgentIngestionService.propose_attachment_adoption(
                db,
                auth,
                attachment_id=att.id,
                adoption_type=str(structured["suggested_adoption"]),
                event_id=event_id,
                ip_address=ip_address,
            )
            pending_proposal = adopt_res["pending_action"]

        return {
            "attachment": AgentIngestionService.serialize_attachment(att),
            "confidence": structured.get("confidence", 0.45),
            "security_scan": structured["security_scan"],
            "pending_action": pending_proposal,
        }

    @staticmethod
    async def process_attachment_upload(
        db: AsyncSession,
        auth: AuthContext,
        *,
        file: UploadFile,
        conversation_id: Optional[uuid.UUID] = None,
    ) -> dict[str, Any]:
        orig_name = Path(file.filename or "upload.txt").name[:255]
        ext = Path(orig_name).suffix.lower()
        if not ext or ext in _DISALLOWED_EXTENSIONS or ext not in _ALLOWED_DOC_EXTENSIONS:
            raise HTTPException(
                status_code=400,
                detail="Unsupported or unsafe attachment type. Allowed: PDF, XLSX, CSV, DOCX, TXT, JSON, PNG, JPG, WebP.",
            )

        raw = await _read_upload_with_limit(file)
        mime_type = (file.content_type or "application/octet-stream").lower().split(";", 1)[0].strip()

        table_rows: list[dict[str, Any]] = []
        raw_text = ""
        if ext in _ALLOWED_IMAGE_EXTENSIONS:
            mime_type = _validate_image_magic(raw, ext)
            raw_text, w, h, fmt = _extract_image_text_best_effort(raw)
            table_rows = [{"width": w, "height": h, "format": fmt}] if not raw_text else []
        elif ext == ".xlsx":
            mime_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            raw_text, table_rows = _parse_xlsx_bytes(raw)
        elif ext == ".docx":
            mime_type = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            raw_text, table_rows = _parse_docx_bytes(raw)
        elif ext == ".pdf":
            mime_type = "application/pdf"
            raw_text = _parse_pdf_bytes(raw)
        elif ext == ".csv":
            mime_type = "text/csv"
            raw_text, table_rows = _parse_csv_bytes(raw)
        elif ext == ".json":
            mime_type = "application/json"
            raw_text, table_rows = _parse_json_bytes(raw)
        else:
            mime_type = "text/plain"
            raw_text = raw.decode("utf-8-sig", errors="replace").strip()

        san = sanitize_untrusted_input(raw_text, max_chars=24000)
        clean_text = redact_agent_text(san["sanitized_text"])

        sanitized_rows: list[dict[str, Any]] = []
        row_injection_flags: list[str] = list(san["flags"])
        for row in table_rows[:300]:
            cleaned_row: dict[str, Any] = {}
            for k, v in row.items():
                k_clean = sanitize_untrusted_input(str(k), max_chars=120)["sanitized_text"]
                v_scan = sanitize_untrusted_input(str(v), max_chars=1000)
                if v_scan["injection_detected"]:
                    row_injection_flags.extend(v_scan["flags"])
                cleaned_row[k_clean] = v_scan["sanitized_text"]
            sanitized_rows.append(cleaned_row)

        structured = extract_structured_domain_data(clean_text, sanitized_rows)
        structured["security_scan"] = {
            "injection_detected": len(row_injection_flags) > 0,
            "flags": sorted(set(row_injection_flags)),
        }

        realm, _ = _identity_for_auth(auth)
        conv_obj = (
            await AgentService._get_owned_conversation(db, auth, conversation_id)
            if conversation_id is not None
            else None
        )
        dest_path, sha = AgentIngestionService._save_bytes_isolated(
            realm=realm,
            tenant_id=None if realm == "PLATFORM" else auth.tenant_id,
            raw_bytes=raw,
            safe_ext=ext,
        )

        att = AgentAttachment(
            conversation_id=conv_obj.id if conv_obj else None,
            tenant_id=None if realm == "PLATFORM" else auth.tenant_id,
            portal_realm=realm,
            user_id=auth.user.id,
            file_name=orig_name,
            mime_type=mime_type,
            file_size=len(raw),
            storage_path=str(dest_path),
            sha256_checksum=sha,
            extracted_text=clean_text,
            structured_json=structured,
            adoption_status=AgentAttachmentAdoptionStatus.EXTRACTED.value,
        )
        db.add(att)
        await db.flush()

        if conv_obj is not None:
            db.add(
                AgentMessage(
                    conversation_id=conv_obj.id,
                    role=AgentMessageRole.USER.value,
                    content=redact_agent_text(f"[File Attachment: {orig_name} | type={structured.get('document_type')}]"),
                    input_mode=AgentInputMode.FILE.value,
                    action_status=AgentActionStatus.NONE.value,
                )
            )
            conv_obj.last_message_at = utcnow()

        await db.commit()
        await db.refresh(att)
        return {
            "attachment": AgentIngestionService.serialize_attachment(att),
            "security_scan": structured["security_scan"],
        }

    @staticmethod
    def check_adoption_authorized(auth: AuthContext, adoption_type: str) -> None:
        realm = derive_portal_realm(auth.user.user_type)
        if realm == "PLATFORM":
            raise HTTPException(
                status_code=403,
                detail="Tenant workspace adoption actions require a scoped tenant session",
            )
        if adoption_type == "IMPORT_INVENTORY":
            can_edit = (
                realm == "STAFF"
                and (
                    auth.staff_role in (StaffRole.OWNER, StaffRole.ADMIN, StaffRole.OPS_MANAGER)
                    or "edit" in (auth.permissions.get("catalog") or [])
                )
            )
            if not can_edit:
                raise HTTPException(status_code=403, detail="Insufficient catalog permissions for inventory import")
        elif adoption_type == "UPDATE_BEO_DRAFT":
            can_edit = (
                realm == "STAFF"
                and (
                    auth.staff_role in (StaffRole.OWNER, StaffRole.ADMIN, StaffRole.OPS_MANAGER, StaffRole.HEAD_CHEF)
                    or "edit" in (auth.permissions.get("operations") or [])
                )
            )
            if not can_edit:
                raise HTTPException(status_code=403, detail="Insufficient operations permissions for BEO adoption")
        elif adoption_type == "IMPORT_GUESTS":
            if realm == "STAFF":
                allowed = (
                    auth.staff_role in (StaffRole.OWNER, StaffRole.ADMIN, StaffRole.SALES_MANAGER, StaffRole.OPS_MANAGER, StaffRole.SECURITY)
                    or "edit" in (auth.permissions.get("bookings") or [])
                    or "edit" in (auth.permissions.get("operations") or [])
                )
                if not allowed:
                    raise HTTPException(status_code=403, detail="Insufficient permissions for guest adoption")
        elif adoption_type == "RECORD_RECEIPT_DRAFT":
            if realm == "STAFF":
                allowed = (
                    auth.staff_role in (StaffRole.OWNER, StaffRole.ADMIN, StaffRole.FINANCE, StaffRole.SALES_MANAGER)
                    or "edit" in (auth.permissions.get("invoicing") or [])
                    or "edit" in (auth.permissions.get("finance") or [])
                )
                if not allowed:
                    raise HTTPException(status_code=403, detail="Insufficient finance permissions for receipt draft")
        else:
            raise HTTPException(status_code=400, detail=f"Unsupported adoption_type: {adoption_type}")

    @staticmethod
    async def propose_attachment_adoption(
        db: AsyncSession,
        auth: AuthContext,
        *,
        attachment_id: uuid.UUID,
        adoption_type: str,
        event_id: Optional[uuid.UUID] = None,
        note: Optional[str] = None,
        ip_address: Optional[str] = None,
    ) -> dict[str, Any]:
        clean_type = str(adoption_type or "").strip().upper()
        AgentIngestionService.check_adoption_authorized(auth, clean_type)
        att = await AgentIngestionService.get_owned_attachment(db, auth, attachment_id)
        structured = redact_agent_payload(att.structured_json or {})
        realm, _ = _identity_for_auth(auth)
        assert auth.tenant_id is not None

        target_event: Optional[Event] = None
        if clean_type in ("IMPORT_GUESTS", "RECORD_RECEIPT_DRAFT", "UPDATE_BEO_DRAFT"):
            if event_id is not None:
                if realm == "CLIENT":
                    target_event = await verify_event_access(db, auth, event_id)
                else:
                    target_event = (
                        await db.execute(
                            select(Event).where(Event.id == event_id, Event.tenant_id == auth.tenant_id)
                        )
                    ).scalar_one_or_none()
            else:
                ev_code = (structured.get("receipt_fields") or {}).get("event_code")
                if ev_code:
                    target_event = (
                        await db.execute(
                            select(Event).where(Event.tenant_id == auth.tenant_id, Event.event_code == ev_code)
                        )
                    ).scalar_one_or_none()
                    if target_event and realm == "CLIENT":
                        target_event = await verify_event_access(db, auth, target_event.id)
                elif realm == "CLIENT":
                    target_event = (
                        await db.execute(
                            select(Event)
                            .where(Event.tenant_id == auth.tenant_id, Event.primary_client_id == auth.user.id)
                            .order_by(Event.start_time.asc())
                            .limit(1)
                        )
                    ).scalar_one_or_none()
            if not target_event:
                raise HTTPException(
                    status_code=400,
                    detail="Target event_id is required to stage this attachment adoption",
                )

        staged_payload: dict[str, Any] = {
            "attachment_id": str(att.id),
            "adoption_type": clean_type,
            "file_name": att.file_name,
            "event_id": str(target_event.id) if target_event else None,
            "event_code": target_event.event_code if target_event else None,
        }
        if clean_type == "IMPORT_GUESTS":
            guests = list(structured.get("guests") or [])
            if not guests:
                raise HTTPException(status_code=400, detail="No valid guest rows found in attachment")
            staged_payload["guests"] = guests
        elif clean_type == "IMPORT_INVENTORY":
            inv_items = list(structured.get("inventory_items") or [])
            if not inv_items:
                raise HTTPException(status_code=400, detail="No valid inventory rows found in attachment")
            staged_payload["inventory_items"] = inv_items
        elif clean_type == "RECORD_RECEIPT_DRAFT":
            rf = structured.get("receipt_fields") or {}
            staged_payload["receipt_fields"] = rf
            staged_payload["note"] = redact_agent_text((note or "").strip())[:500] or None
        elif clean_type == "UPDATE_BEO_DRAFT":
            beo_lines = list(structured.get("beo_notes") or [])
            fallback_note = "\n".join(beo_lines) if beo_lines else (att.extracted_text or "")[:1000]
            staged_payload["beo_note"] = redact_agent_text((note or fallback_note).strip())[:1500]

        ttl_mins = max(5, int(getattr(settings, "AGENT_ACTION_TTL_MINUTES", 30) or 30))
        act = AgentActionAudit(
            tenant_id=auth.tenant_id,
            portal_realm=realm,
            user_id=auth.user.id,
            conversation_id=att.conversation_id,
            tool_name="adopt_attachment_data",
            arguments_json=redact_agent_payload(staged_payload),
            preview_summary=redact_agent_payload(
                {
                    "adoption_type": clean_type,
                    "file_name": att.file_name,
                    "event_code": target_event.event_code if target_event else None,
                    "items_count": (
                        len(staged_payload.get("guests") or [])
                        or len(staged_payload.get("inventory_items") or [])
                        or 1
                    ),
                }
            ),
            confirmed_by_user=False,
            execution_status="PENDING_CONFIRM",
            expires_at=utcnow() + timedelta(minutes=ttl_mins),
            ip_address=ip_address,
        )
        db.add(act)
        att.adoption_status = "pending_confirm"
        await db.commit()
        await db.refresh(act)
        return {
            "status": "PENDING_CONFIRM",
            "attachment": AgentIngestionService.serialize_attachment(att),
            "pending_action": _serialize_action_audit(act),
        }

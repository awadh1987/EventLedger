import base64
import csv
import hashlib
import html
import io
import mimetypes
import re
import uuid
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from typing import Optional

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.accounting import AccountType, ChartOfAccount, Invoice, JournalEntry, PaymentMilestone
from app.models.base import utcnow
from app.models.events import DraftStatus, DraftType, Event, EventDraft, GatePass, normalize_event_status_value
from app.models.events_extensions import DamageInspection, EventContract
from app.models.tenant import PlatformInvoice, Tenant, TenantBranding
from app.models.users import ClientProfile, User
from app.models.venue import EventInventoryAllocation, Hall, InventoryItem
from app.services.payment_methods_service import PaymentMethodsService

MEDIA_ROOT = Path("/opt/eventledger/media")
_PUBLIC_ASSETS_ROOT = Path(__file__).resolve().parents[4] / "apps" / "web" / "public"
_SAFE_INLINE_IMAGE_RE = re.compile(r"^data:image/(png|jpeg|jpg|webp|svg\+xml);base64,[A-Za-z0-9+/=\r\n]+$", re.IGNORECASE)


class ImportExportService:
    @staticmethod
    def _localized_tenant_name(raw_name: str, locale: str) -> str:
        parts = [p.strip() for p in (raw_name or "").split("|") if p.strip()]
        if len(parts) > 1:
            if locale == "ar":
                ar_part = next((p for p in parts if re.search(r"[\u0600-\u06FF]", p)), None)
                if ar_part:
                    return ar_part
            else:
                en_part = next((p for p in parts if re.search(r"[A-Za-z]", p) and not re.search(r"[\u0600-\u06FF]", p)), None)
                if en_part:
                    return en_part
        return (raw_name or "").strip()

    @staticmethod
    def encode_csv_utf8_bom(rows: list[dict], fieldnames: list[str]) -> bytes:
        buf = io.StringIO()
        buf.write("\ufeff")
        writer = csv.DictWriter(buf, fieldnames=fieldnames)
        writer.writeheader()
        for r in rows:
            writer.writerow({k: r.get(k, "") for k in fieldnames})
        return buf.getvalue().encode("utf-8")

    @staticmethod
    def parse_csv_utf8_sig(file_bytes: bytes) -> list[dict]:
        text = file_bytes.decode("utf-8-sig")
        reader = csv.DictReader(io.StringIO(text))
        return [dict(row) for row in reader]

    @staticmethod
    async def import_chart_of_accounts_csv(db: AsyncSession, tenant_id: uuid.UUID, file_bytes: bytes) -> dict:
        rows = ImportExportService.parse_csv_utf8_sig(file_bytes)
        imported, skipped, errors = 0, 0, []
        for idx, row in enumerate(rows, start=2):
            try:
                code = (row.get("code") or "").strip()
                if not code:
                    skipped += 1
                    continue
                acc_type = AccountType((row.get("account_type") or "ASSET").strip().upper())
                existing = (
                    await db.execute(
                        select(ChartOfAccount).where(
                            ChartOfAccount.tenant_id == tenant_id, ChartOfAccount.code == code
                        )
                    )
                ).scalar_one_or_none()
                if existing:
                    skipped += 1
                    continue
                db.add(
                    ChartOfAccount(
                        tenant_id=tenant_id,
                        code=code,
                        name_ar=(row.get("name_ar") or code).strip(),
                        name_en=(row.get("name_en") or code).strip(),
                        account_type=acc_type,
                    )
                )
                imported += 1
            except Exception as exc:
                errors.append({"row": idx, "error": str(exc)})
        await db.commit()
        return {"entity_type": "accounts", "imported_rows": imported, "skipped_rows": skipped, "errors": errors}

    @staticmethod
    async def import_inventory_csv(db: AsyncSession, tenant_id: uuid.UUID, file_bytes: bytes) -> dict:
        rows = ImportExportService.parse_csv_utf8_sig(file_bytes)
        imported, skipped, errors = 0, 0, []
        for idx, row in enumerate(rows, start=2):
            try:
                name = (row.get("name") or "").strip()
                if not name:
                    skipped += 1
                    continue
                db.add(
                    InventoryItem(
                        tenant_id=tenant_id,
                        name=name,
                        category=(row.get("category") or "GENERAL").strip().upper(),
                        total_stock=int(row.get("total_stock") or 0),
                        unit_addon_price=Decimal(str(row.get("unit_addon_price") or "0.00")),
                    )
                )
                imported += 1
            except Exception as exc:
                errors.append({"row": idx, "error": str(exc)})
        await db.commit()
        return {"entity_type": "inventory", "imported_rows": imported, "skipped_rows": skipped, "errors": errors}

    @staticmethod
    async def import_guests_csv(
        db: AsyncSession, tenant_id: uuid.UUID, event_id: uuid.UUID, file_bytes: bytes
    ) -> dict:
        event = (
            await db.execute(select(Event).where(Event.id == event_id, Event.tenant_id == tenant_id))
        ).scalar_one_or_none()
        if not event:
            raise HTTPException(status_code=404, detail="Event not found for guest import")

        rows = ImportExportService.parse_csv_utf8_sig(file_bytes)
        imported, skipped, errors = 0, 0, []
        for idx, row in enumerate(rows, start=2):
            try:
                holder_name = (row.get("holder_name") or "").strip()
                if not holder_name:
                    skipped += 1
                    continue
                qr_token = f"QR-{event.event_code}-{uuid.uuid4().hex[:8].upper()}"
                db.add(
                    GatePass(
                        tenant_id=tenant_id,
                        event_id=event.id,
                        pass_type=(row.get("pass_type") or "VIP_PASS").strip().upper(),
                        holder_name=holder_name,
                        holder_id_number=(row.get("holder_id_number") or "").strip() or None,
                        qr_token=qr_token,
                        valid_from=event.start_time,
                        valid_until=event.end_time,
                    )
                )
                imported += 1
            except Exception as exc:
                errors.append({"row": idx, "error": str(exc)})
        await db.commit()
        return {"entity_type": "guests", "imported_rows": imported, "skipped_rows": skipped, "errors": errors}

    @staticmethod
    def _sniff_image_mime(raw: bytes, fallback_mime: Optional[str] = None) -> Optional[str]:
        if raw.startswith(b"\x89PNG\r\n\x1a\n"):
            return "image/png"
        if raw.startswith(b"\xff\xd8\xff"):
            return "image/jpeg"
        if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
            return "image/webp"
        if raw.startswith((b"GIF87a", b"GIF89a")):
            return "image/gif"
        head = raw[:1024].lstrip().decode("utf-8", errors="ignore").lower()
        if head.startswith("<svg") or ("<svg" in head and "xmlns" in head):
            if "<script" in head or "<foreignobject" in head or "javascript:" in head:
                return None
            return "image/svg+xml"
        if fallback_mime and fallback_mime.startswith("image/"):
            return fallback_mime
        return None

    @staticmethod
    def _encode_image_data_uri(raw: bytes, fallback_mime: Optional[str] = None) -> Optional[str]:
        if not raw or len(raw) > 2 * 1024 * 1024:
            return None
        mime = ImportExportService._sniff_image_mime(raw, fallback_mime)
        if not mime:
            return None
        if mime == "image/webp":
            try:
                from PIL import Image  # type: ignore

                with Image.open(io.BytesIO(raw)) as img:
                    buf = io.BytesIO()
                    img.convert("RGBA").save(buf, format="PNG")
                    raw = buf.getvalue()
                    mime = "image/png"
            except Exception:
                pass
        return f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}"

    @staticmethod
    def _resolve_logo_data_uri(branding: Optional[TenantBranding]) -> Optional[str]:
        if not branding:
            return None
        candidates: list[str] = []
        for attr in ("logo_light_url", "logo_dark_url", "favicon_url"):
            val = (getattr(branding, attr, None) or "").strip()
            if val and val not in candidates:
                candidates.append(val)
        if not candidates:
            return None

        roots: list[tuple[str, Path]] = [
            ("/media/", MEDIA_ROOT),
            ("/uploads/", Path(settings.UPLOAD_DIR)),
            ("/", _PUBLIC_ASSETS_ROOT),
        ]

        for raw_url in candidates:
            if _SAFE_INLINE_IMAGE_RE.match(raw_url) and len(raw_url) <= 1024 * 1024:
                header, _, payload = raw_url.partition(",")
                try:
                    decoded = base64.b64decode(payload, validate=False)
                    fallback = header[5:].split(";", 1)[0].strip().lower()
                    encoded = ImportExportService._encode_image_data_uri(decoded, fallback)
                    if encoded:
                        return encoded
                except Exception:
                    continue
                continue

            normalized = raw_url
            if raw_url.lower().startswith(("http://", "https://")):
                from urllib.parse import urlparse

                normalized = urlparse(raw_url).path or ""

            for prefix, root_dir in roots:
                if not normalized.startswith(prefix):
                    continue
                try:
                    rel = normalized[len(prefix) :].lstrip("/").split("?", 1)[0]
                    if not rel or ".." in Path(rel).parts:
                        continue
                    root_resolved = root_dir.resolve()
                    candidate = (root_resolved / rel).resolve()
                    if root_resolved not in candidate.parents or not candidate.is_file():
                        continue
                    guessed_mime, _ = mimetypes.guess_type(str(candidate))
                    raw = candidate.read_bytes()
                    encoded = ImportExportService._encode_image_data_uri(raw, guessed_mime)
                    if encoded:
                        return encoded
                except Exception:
                    continue
        return None

    @staticmethod
    def _format_rtl_balanced_codes(raw: str) -> str:
        """RTL/Bidi Fix #1: Wrap parenthesized LTR codes including both parens in <bdi dir='ltr'>."""
        text = str(raw or "")
        out: list[str] = []
        last = 0
        for m in re.finditer(r"\(([A-Za-z0-9×x+\-._/:,\s]{1,48})\)", text):
            if m.start() > last:
                out.append(html.escape(text[last : m.start()]))
            if re.search(r"[A-Za-z0-9]", m.group(1)):
                out.append(f"<bdi dir='ltr'>{html.escape(m.group(0))}</bdi>")
            else:
                out.append(html.escape(m.group(0)))
            last = m.end()
        if last < len(text):
            out.append(html.escape(text[last:]))
        return "".join(out)

    @staticmethod
    def _render_bilingual_pill(ar_label: str, en_label: str) -> str:
        """RTL/Bidi Fix #2: Non-splitting bilingual pill badge."""
        return f"<bdi dir='rtl'>{html.escape(ar_label)}</bdi> &nbsp;•&nbsp; <bdi dir='ltr'>{html.escape(en_label)}</bdi>"

    @staticmethod
    def _format_rtl_label_value(label_ar: str, value: str) -> str:
        """RTL/Bidi Fix #3: Proper RTL label-before-value order."""
        return f"<span dir='rtl'>{html.escape(label_ar)}: <bdi dir='ltr'>{html.escape(str(value or '-'))}</bdi></span>"

    @staticmethod
    def _humanize_enum_pill(raw: Optional[str], locale: str = "ar") -> str:
        key = str(raw or "").strip().upper()
        table = {
            "VALID": ("ساري للدخول", "Valid"),
            "USED": ("مستخدم مسبقاً", "Used"),
            "EXPIRED": ("منتهي الصلاحية", "Expired"),
            "NOT_YET_VALID": ("لم يبدأ بعد", "Not Yet Valid"),
            "APPROVED": ("معتمد", "Approved"),
            "REVOKED": ("ملغي", "Revoked"),
            "PENDING": ("قيد الانتظار", "Pending"),
            "CONFIRMED": ("مؤكد", "Confirmed"),
            "POSTED": ("معتمد ومرحل", "Posted"),
            "DRAFT": ("مسودة", "Draft"),
            "PAID": ("مدفوع", "Paid"),
            "UNPAID": ("غير مدفوع", "Unpaid"),
            "PARTIAL": ("مدفوع جزئياً", "Partial"),
            "ACTIVE": ("نشط", "Active"),
            "CLEAR": ("خالص", "Clear"),
            "VIP_PASS": ("بطاقة كبار الشخصيات", "VIP Pass"),
            "ATTENDEE_PASS": ("بطاقة حضور", "Attendee Pass"),
            "GUEST_PASS": ("بطاقة ضيف", "Guest Pass"),
            "STAFF_PASS": ("تصريح طاقم", "Staff Pass"),
            "VENDOR_PASS": ("تصريح مورد", "Vendor Pass"),
            "MEDIA_PASS": ("تصريح إعلامي", "Media Pass"),
            "VIP": ("كبار الشخصيات", "VIP"),
            "GENERAL": ("عام", "General"),
            "SINGLE_ENTRY": ("دخول لمرة واحدة", "Single Entry"),
        }
        entry = table.get(key)
        if not entry:
            return f"<bdi dir='ltr'>{html.escape(str(raw or '-'))}</bdi>"
        if locale == "ar":
            return ImportExportService._render_bilingual_pill(entry[0], entry[1])
        return f"<bdi dir='ltr'>{html.escape(entry[1])}</bdi>"

    @staticmethod
    def _safe_hex_color(value: Optional[str], default: str) -> str:
        clean = (value or "").strip()
        if re.match(r"^#[0-9A-Fa-f]{3,8}$", clean):
            return clean
        return default

    @staticmethod
    def _extract_tenant_contact_info(tenant: Optional[Tenant], is_rtl: bool) -> tuple[str, str]:
        if not tenant:
            return "", ""
        t_settings = tenant.settings if isinstance(tenant.settings, dict) else {}
        sf = t_settings.get("storefront_branding") if isinstance(t_settings.get("storefront_branding"), dict) else {}
        city = (tenant.city_ar if is_rtl else tenant.city_en) or tenant.city_en or tenant.city_ar or ""
        addr = (
            (tenant.address_ar if is_rtl else tenant.address_en)
            or (sf.get("addressAr") if is_rtl else sf.get("addressEn"))
            or tenant.address_en
            or tenant.address_ar
            or ""
        )
        phone = str(
            t_settings.get("contact_phone")
            or t_settings.get("contactPhone")
            or sf.get("contactPhone")
            or t_settings.get("whatsapp_number")
            or t_settings.get("whatsappNumber")
            or sf.get("whatsappNumber")
            or ""
        ).strip()
        loc_parts = [p.strip() for p in (city, addr) if p and p.strip()]
        return " · ".join(loc_parts), phone

    @staticmethod
    def _platform_crest_svg() -> str:
        return (
            "<svg xmlns='http://www.w3.org/2000/svg' width='38' height='38' viewBox='0 0 40 40'>"
            "<rect x='1' y='1' width='38' height='38' rx='10' fill='#0F172A' stroke='#D4AF37' stroke-width='2'/>"
            "<path d='M12 11h16v4H16v3.5h10v3.8H16V26h12v4H12V11z' fill='#D4AF37'/>"
            "</svg>"
        )

    @staticmethod
    def _qr_svg_markup(token: str) -> str:
        """Render a crisp deterministic 21x21 QR-like finder-pattern SVG matrix without external libs."""
        size = 21
        digest = hashlib.sha256((token or "EVENTLEDGER").encode("utf-8")).digest()
        grid = [[False] * size for _ in range(size)]

        def _draw_finder(ox: int, oy: int) -> None:
            for y in range(7):
                for x in range(7):
                    border = x in (0, 6) or y in (0, 6)
                    core = 2 <= x <= 4 and 2 <= y <= 4
                    grid[oy + y][ox + x] = border or core

        _draw_finder(0, 0)
        _draw_finder(size - 7, 0)
        _draw_finder(0, size - 7)
        for y in range(size):
            for x in range(size):
                in_tl = x < 8 and y < 8
                in_tr = x >= size - 8 and y < 8
                in_bl = x < 8 and y >= size - 8
                if in_tl or in_tr or in_bl:
                    continue
                idx = y * size + x
                byte = digest[idx % len(digest)]
                bit = (byte >> ((idx + x + y) % 8)) & 1
                grid[y][x] = bool(bit)

        rects = [
            f"<rect x='{x + 2}' y='{y + 2}' width='1' height='1' fill='#0F172A'/>"
            for y in range(size)
            for x in range(size)
            if grid[y][x]
        ]
        vb = size + 4
        return (
            f"<svg xmlns='http://www.w3.org/2000/svg' width='168' height='168' viewBox='0 0 {vb} {vb}'>"
            f"<rect x='0' y='0' width='{vb}' height='{vb}' rx='2' fill='#FFFFFF'/>"
            + "".join(rects)
            + "</svg>"
        )

    @staticmethod
    def build_brand_letterhead(
        *,
        scope: str,
        locale: str = "ar",
        doc_title: str,
        ascii_doc_title: str,
        reference_id: str,
        status_badge: Optional[str] = None,
        tenant: Optional[Tenant] = None,
        branding: Optional[TenantBranding] = None,
        extra_footer: str = "",
        exported_at: Optional[datetime] = None,
    ) -> tuple[str, str, list[str]]:
        is_rtl = locale == "ar"
        ts_dt = exported_at or datetime.now(timezone.utc)
        ts_str = ts_dt.strftime("%Y-%m-%d %H:%M UTC")
        ref_clean = (reference_id or "-").strip()

        if scope.upper() == "PLATFORM" or tenant is None:
            primary = "#D4AF37"
            scope_label = "PLATFORM SOVEREIGN · الإدارة السيادية للمنصة" if is_rtl else "PLATFORM SOVEREIGN · EventLedger Cloud"
            attr_label = "منصة إيفنت ليدجر السيادية · وثيقة رسمية" if is_rtl else "EventLedger Sovereign Platform · Official Document"
            badge_html = f"<div class='badge'>{html.escape(status_badge)}</div>" if status_badge else ""
            header_html = (
                "<div class='banner'>"
                "<div class='brand'>"
                f"{ImportExportService._platform_crest_svg()}"
                "<div>"
                f"<div class='title'>EventLedger | إيفنت ليدجر</div>"
                f"<div class='subtitle'>{html.escape(doc_title)} · <span dir='ltr'>#{html.escape(ref_clean)}</span> · <span dir='ltr'>{html.escape(ts_str)}</span></div>"
                f"<div class='lh-attribution'>{html.escape(scope_label)}</div>"
                "</div></div>"
                f"<div class='lh-meta'>{badge_html}<div class='lh-ts' dir='ltr'>{html.escape(ts_str)}</div></div>"
                "</div>"
            )
            extra_html = f"<div>{html.escape(extra_footer)}</div>" if extra_footer else ""
            footer_html = (
                f"<div class='footer'>{extra_html}"
                f"<div><strong>{html.escape(attr_label)}</strong> · <span dir='ltr'>{html.escape(ref_clean)} · {html.escape(ts_str)}</span></div>"
                "</div>"
            )
            fallback_lines = [
                "LETTERHEAD: EventLedger | PLATFORM SOVEREIGN",
                f"Document: {ascii_doc_title} | Ref: {ref_clean} | Exported: {ts_str}",
            ]
            return header_html, footer_html, fallback_lines

        primary = ImportExportService._safe_hex_color(branding.primary_color if branding else None, "#D4AF37")
        tenant_label = ImportExportService._localized_tenant_name(tenant.name, locale)
        tenant_en = ImportExportService._localized_tenant_name(tenant.name, "en") or tenant.slug
        loc_line, phone_line = ImportExportService._extract_tenant_contact_info(tenant, is_rtl)
        logo_uri = ImportExportService._resolve_logo_data_uri(branding)
        if logo_uri:
            brand_mark_html = f"<img class='logo' src='{logo_uri}' alt='{html.escape(tenant_label)}' />"
        else:
            initial = html.escape((tenant_label or tenant.slug or "V").strip()[:1].upper())
            brand_mark_html = f"<div class='lh-monogram' style='background:{primary};color:#0F172A;'>{initial}</div>"

        attr_text = (
            "مدعوم من إيفنت ليدجر · Powered by EventLedger"
            if is_rtl
            else "Powered by EventLedger · مدعوم من إيفنت ليدجر"
        )
        contact_pieces = []
        if loc_line:
            contact_pieces.append(html.escape(loc_line))
        if phone_line:
            contact_pieces.append(f"<bdi dir='ltr'>{html.escape(phone_line)}</bdi>")
        contact_html = (
            f"<div class='lh-contact'>{' · '.join(contact_pieces)}</div>" if contact_pieces else ""
        )
        badge_html = (
            f"<div class='badge'>{ImportExportService._humanize_enum_pill(status_badge, locale)}</div>"
            if status_badge
            else ""
        )
        issue_meta = (
            ImportExportService._format_rtl_label_value("تاريخ الإصدار", ts_str)
            if is_rtl
            else f"Issued: <bdi dir='ltr'>{html.escape(ts_str)}</bdi>"
        )
        header_html = (
            "<div class='banner'>"
            "<div class='lh-cell lh-brand-cell'>"
            "<div class='brand'>"
            f"<div class='brand-logo-cell'>{brand_mark_html}</div>"
            "<div class='brand-text-cell'>"
            f"<div class='title'>{ImportExportService._format_rtl_balanced_codes(tenant_label)}</div>"
            f"<div class='subtitle'>{ImportExportService._format_rtl_balanced_codes(doc_title)} · <bdi dir='ltr'>#{html.escape(ref_clean)}</bdi> · {issue_meta}</div>"
            f"{contact_html}"
            f"<div class='lh-attribution'>{ImportExportService._render_bilingual_pill('مدعوم من إيفنت ليدجر', 'Powered by EventLedger')}</div>"
            "</div></div></div>"
            f"<div class='lh-cell lh-meta'>{badge_html}<div class='lh-ts'><bdi dir='ltr'>/{html.escape(tenant.slug)}</bdi></div></div>"
            "</div>"
        )
        extra_html = f"<div>{ImportExportService._format_rtl_balanced_codes(extra_footer)}</div>" if extra_footer else ""
        footer_html = (
            f"<div class='footer'>{extra_html}"
            f"<div>{ImportExportService._format_rtl_balanced_codes(tenant_label)} · <strong>{ImportExportService._render_bilingual_pill('مدعوم من إيفنت ليدجر', 'Powered by EventLedger')}</strong> · <bdi dir='ltr'>{html.escape(ref_clean)} · {html.escape(ts_str)}</bdi></div>"
            "</div>"
        )
        fallback_lines = [
            f"LETTERHEAD: {tenant.slug} ({tenant_en}) | Powered by EventLedger",
            f"Document: {ascii_doc_title} | Ref: {ref_clean} | Issued: {ts_str}",
        ]
        if phone_line:
            fallback_lines.append(f"Contact: {phone_line}")
        return header_html, footer_html, fallback_lines

    @staticmethod
    def _base_styles(direction: str, primary: str, accent: str) -> str:
        safe_primary = ImportExportService._safe_hex_color(primary, "#D4AF37")
        safe_accent = ImportExportService._safe_hex_color(accent, "#0F172A")
        return (
            f"@page {{ size: A4; margin: 14mm; }} "
            f"bdi {{ unicode-bidi: isolate; }} "
            f"body {{ font-family: 'DejaVu Sans', sans-serif; color: #0f172a; font-size: 12px; line-height: 1.55; direction: {direction}; }} "
            f".banner {{ display: table; width: 100%; border-collapse: separate; border-bottom: 3px solid {safe_primary}; padding-bottom: 12px; margin-bottom: 14px; page-break-inside: avoid; }} "
            f".lh-cell {{ display: table-cell; vertical-align: middle; }} "
            f".lh-brand-cell {{ width: 70%; padding-inline-end: 16pt; }} "
            f".lh-meta {{ width: 30%; text-align: end; padding-inline-start: 16pt; }} "
            f".brand {{ display: table; border-collapse: separate; }} "
            f".brand-logo-cell {{ display: table-cell; vertical-align: middle; padding-inline-end: 14pt; }} "
            f".brand-text-cell {{ display: table-cell; vertical-align: middle; }} "
            f".logo {{ display: block; max-height: 54px; max-width: 110px; width: auto; height: auto; object-fit: contain; background: transparent; border: none; }} "
            f".lh-monogram {{ width: 42px; height: 42px; border-radius: 9px; display: flex; align-items: center; justify-content: center; font-weight: bold; font-size: 16px; }} "
            f".lh-contact {{ color: #475569; font-size: 10px; margin-top: 2px; }} "
            f".lh-attribution {{ color: #926c06; font-size: 10px; font-weight: bold; margin-top: 3px; }} "
            f".lh-ts {{ color: #64748b; font-size: 10px; margin-top: 4px; }} "
            f".title {{ color: {safe_primary}; font-size: 17px; font-weight: bold; margin: 0; }} "
            f".subtitle {{ color: #475569; font-size: 10.5px; margin-top: 2px; }} "
            f".badge {{ display: inline-block; background: {safe_accent}; color: #fff; padding: 4px 11px; border-radius: 999px; font-size: 10px; font-weight: bold; white-space: nowrap; }} "
            f".grid {{ display: table; width: 100%; border-collapse: separate; border-spacing: 8px; margin-bottom: 12px; page-break-inside: avoid; }} "
            f".box {{ display: table-cell; width: 50%; border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px; background: #f8fafc; vertical-align: top; }} "
            f".box h4 {{ margin: 0 0 6px 0; font-size: 11px; color: {safe_primary}; text-transform: uppercase; }} "
            f".qr-wrap {{ text-align: center; border: 2px solid {safe_primary}; border-radius: 12px; padding: 12px; background: #ffffff; margin: 10px 0; page-break-inside: avoid; }} "
            f".badge-page {{ page-break-inside: avoid; break-inside: avoid; }} "
            f"table.data {{ width: 100%; border-collapse: collapse; margin-top: 12px; }} "
            f"table.data th, table.data td {{ border: 1px solid #cbd5e1; padding: 8px 10px; text-align: start; font-size: 11px; }} "
            f"table.data th {{ background-color: #f1f5f9; font-weight: bold; color: #1e293b; }} "
            f".totrow {{ background-color: #fefce8; font-weight: bold; }} "
            f".clauses {{ white-space: pre-wrap; border: 1px solid #cbd5e1; border-radius: 8px; padding: 12px; background: #ffffff; font-size: 11px; line-height: 1.7; }} "
            f".siggrid {{ display: table; width: 100%; margin-top: 18px; border-collapse: separate; border-spacing: 12px; }} "
            f".sigbox {{ display: table-cell; width: 50%; border: 1px dashed #94a3b8; border-radius: 8px; padding: 10px; background: #f8fafc; }} "
            f".footer {{ margin-top: 20px; border-top: 1px solid #e2e8f0; padding-top: 8px; font-size: 10px; color: #64748b; text-align: center; }}"
        )

    @staticmethod
    def _html_to_pdf_bytes(html_content: str, fallback_lines: Optional[list[str]] = None) -> bytes:
        try:
            from weasyprint import HTML

            return HTML(string=html_content).write_pdf()
        except Exception:
            plain = re.sub(r"<style[^>]*>.*?</style>", " ", html_content, flags=re.DOTALL | re.IGNORECASE)
            plain = re.sub(r"<svg[^>]*>.*?</svg>", " ", plain, flags=re.DOTALL | re.IGNORECASE)
            plain = re.sub(r"<[^>]+>", "\n", plain)
            plain = html.unescape(plain)

            merged: list[str] = []
            seen: set[str] = set()
            for fl in fallback_lines or []:
                cleaned_fl = re.sub(r"[^\x20-\x7E]", "", (fl or "").strip()).strip()
                if cleaned_fl and cleaned_fl not in seen:
                    seen.add(cleaned_fl)
                    merged.append(cleaned_fl)

            for raw_ln in plain.splitlines():
                stripped = raw_ln.strip()
                if not stripped:
                    continue
                # Preserve readable ASCII identifiers/numbers/dates cleanly without emitting '????' noise for Arabic prose.
                ascii_ln = re.sub(r"[^\x20-\x7E]+", " ", stripped)
                ascii_ln = re.sub(r"\s{2,}", " ", ascii_ln).strip(" -|·:")
                if not ascii_ln or not re.search(r"[A-Za-z0-9]", ascii_ln):
                    continue
                if ascii_ln not in seen:
                    seen.add(ascii_ln)
                    merged.append(ascii_ln)
                if len(merged) >= 48:
                    break

            lines = merged[:48] or ["EventLedger PDF Document"]
            text_ops = ["BT", "/F1 9.5 Tf", "40 785 Td", "13 TL"]
            for idx, ln in enumerate(lines):
                safe = ln[:98].replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
                if idx == 0:
                    text_ops.append(f"({safe}) Tj")
                else:
                    text_ops.append(f"T* ({safe}) Tj")
            text_ops.append("ET")
            stream_data = "\n".join(text_ops).encode("latin-1", errors="replace")

            objs = [
                b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
                b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
                b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
                b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
                (
                    f"5 0 obj\n<< /Length {len(stream_data)} >>\nstream\n".encode("ascii")
                    + stream_data
                    + b"\nendstream\nendobj\n"
                ),
            ]
            pdf = bytearray(b"%PDF-1.4\n")
            offsets = [0]
            for obj in objs:
                offsets.append(len(pdf))
                pdf.extend(obj)
            xref_pos = len(pdf)
            pdf.extend(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode("ascii"))
            for off in offsets[1:]:
                pdf.extend(f"{off:010d} 00000 n \n".encode("ascii"))
            pdf.extend(
                (
                    f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\n"
                    f"startxref\n{xref_pos}\n%%EOF\n"
                ).encode("ascii")
            )
            return bytes(pdf)

    @staticmethod
    def _extract_invoice_line_items(invoice: Invoice, is_rtl: bool) -> list[dict]:
        raw = invoice.line_items_json
        items: list[dict] = []
        if isinstance(raw, list):
            items = raw
        elif isinstance(raw, dict):
            if isinstance(raw.get("items"), list):
                items = raw["items"]
            else:
                for k in ("hall", "additional_halls", "catering", "addons", "custom_addons", "custom"):
                    val = raw.get(k)
                    if isinstance(val, list):
                        items.extend(val)
                    elif isinstance(val, dict):
                        items.append(val)
        parsed = []
        for it in items:
            if not isinstance(it, dict):
                continue
            label = (
                (it.get("label_ar") if is_rtl else it.get("label_en"))
                or it.get("name")
                or it.get("title")
                or it.get("description")
                or it.get("category")
                or ("بند خدمة" if is_rtl else "Service Line")
            )
            qty = it.get("quantity") or it.get("qty") or 1
            unit_p = Decimal(str(it.get("unit_price") or it.get("price") or 0))
            line_tot = Decimal(str(it.get("total") or it.get("amount") or (unit_p * Decimal(str(qty)))))
            parsed.append({"label": str(label), "qty": qty, "unit_price": unit_p, "total": line_tot})
        if not parsed:
            parsed.append(
                {
                    "label": "باقة الفعالية والقاعة الشاملة" if is_rtl else "Venue & Event Package Services",
                    "qty": 1,
                    "unit_price": Decimal(str(invoice.subtotal)),
                    "total": Decimal(str(invoice.subtotal)),
                }
            )
        return parsed

    @staticmethod
    async def _resolve_hall_label(
        db: AsyncSession,
        tenant_id: uuid.UUID,
        event: Optional[Event],
        line_items_json: Optional[object],
        primary_hall: Optional[Hall],
        is_rtl: bool,
    ) -> str:
        from app.services.availability_service import AvailabilityService

        if not event:
            return (primary_hall.name_ar if is_rtl else primary_hall.name) if primary_hall else "-"
        ev_hall_ids = AvailabilityService.extract_booked_hall_ids(event, line_items_json)
        booked_map = (
            {
                h.id: h
                for h in (
                    await db.execute(select(Hall).where(Hall.id.in_(ev_hall_ids), Hall.tenant_id == tenant_id))
                ).scalars().all()
            }
            if ev_hall_ids
            else {}
        )
        return (
            " + ".join(
                (booked_map[hid].name_ar if is_rtl else booked_map[hid].name)
                for hid in ev_hall_ids
                if hid in booked_map
            )
            or ((primary_hall.name_ar if is_rtl else primary_hall.name) if primary_hall else "-")
        )

    @staticmethod
    async def render_invoice_pdf(
        db: AsyncSession, tenant_id: uuid.UUID, invoice_id: uuid.UUID, locale: str = "ar"
    ) -> bytes:
        invoice = (
            await db.execute(select(Invoice).where(Invoice.id == invoice_id, Invoice.tenant_id == tenant_id))
        ).scalar_one_or_none()
        if not invoice:
            raise HTTPException(status_code=404, detail="Invoice not found")

        tenant = (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one()
        tenant_label = ImportExportService._localized_tenant_name(tenant.name, locale)
        branding = (
            await db.execute(select(TenantBranding).where(TenantBranding.tenant_id == tenant_id))
        ).scalar_one_or_none()
        event = (
            await db.execute(select(Event).where(Event.id == invoice.event_id, Event.tenant_id == tenant_id))
        ).scalar_one_or_none()
        hall = (
            (await db.execute(select(Hall).where(Hall.id == event.hall_id, Hall.tenant_id == tenant_id))).scalar_one_or_none()
            if event
            else None
        )
        client = (
            (
                await db.execute(
                    select(User).where(User.id == event.primary_client_id, User.tenant_id == tenant_id)
                )
            ).scalar_one_or_none()
            if event
            else None
        )
        client_prof = (
            (await db.execute(select(ClientProfile).where(ClientProfile.user_id == client.id))).scalar_one_or_none()
            if client
            else None
        )
        milestones = (
            await db.execute(
                select(PaymentMilestone)
                .where(PaymentMilestone.invoice_id == invoice.id, PaymentMilestone.tenant_id == tenant_id)
                .order_by(PaymentMilestone.due_date.asc())
            )
        ).scalars().all()

        primary = branding.primary_color if branding else "#D4AF37"
        accent = branding.accent_color if branding else "#0F172A"
        is_rtl = locale == "ar"
        direction = "rtl" if is_rtl else "ltr"
        title = "فاتورة ضريبية وكشف حجز" if is_rtl else "Tax Invoice & Event Statement"
        footer = (branding.invoice_footer_ar if is_rtl else branding.invoice_footer_en) if branding else ""
        header_html, footer_html, fallback_lines = ImportExportService.build_brand_letterhead(
            scope="TENANT",
            locale=locale,
            doc_title=f"{title} · {tenant.currency}",
            ascii_doc_title=f"Tax Invoice & Event Statement ({tenant.currency})",
            reference_id=f"{invoice.invoice_number} | {event.event_code if event else '-'}",
            status_badge=invoice.status.value,
            tenant=tenant,
            branding=branding,
            extra_footer=footer or "",
        )

        line_items = ImportExportService._extract_invoice_line_items(invoice, is_rtl)
        item_rows = "".join(
            f"<tr><td>{html.escape(it['label'])}</td><td>{it['qty']}</td>"
            f"<td>{it['unit_price']:,.2f} {tenant.currency}</td>"
            f"<td>{it['total']:,.2f} {tenant.currency}</td></tr>"
            for it in line_items
        )
        ms_rows = "".join(
            f"<tr><td>{html.escape(m.title)}{' (' + ('أمانة' if is_rtl else 'Deposit') + ')' if m.is_security_deposit else ''}</td>"
            f"<td>{m.due_date.strftime('%Y-%m-%d')}</td>"
            f"<td>{m.amount_due:,.2f} {tenant.currency}</td>"
            f"<td>{m.paid_amount:,.2f} {tenant.currency}</td>"
            f"<td>{html.escape(m.status)}</td></tr>"
            for m in milestones
        )

        hall_label = await ImportExportService._resolve_hall_label(
            db, tenant_id, event, invoice.line_items_json, hall, is_rtl
        )
        ev_label = f"{event.event_code}" + (f" — {event.title}" if event and event.title else "") if event else "-"
        ev_sched = (
            f"{event.start_time.strftime('%Y-%m-%d %H:%M')} → {event.end_time.strftime('%Y-%m-%d %H:%M')}"
            if event
            else "-"
        )
        disc_pct = Decimal(str(getattr(invoice, "discount_percent", 0) or 0))
        disc_label = (
            f"{'الخصم' if is_rtl else 'Discount'}" + (f" ({disc_pct:.2f}%)" if disc_pct > 0 else "")
        )
        t_methods = [
            m
            for m in (await PaymentMethodsService.ensure_tenant_payment_methods(db, tenant))
            if m.is_active and m.supports_booking_payment
        ]
        pay_rows = "".join(
            f"<tr>"
            f"<td><strong>{html.escape(m.label_ar if is_rtl else m.label_en)}</strong><br/><span>{html.escape(m.account_holder_name or tenant_label)}</span></td>"
            f"<td dir='ltr'>{html.escape(m.account_number or '-')}"
            f"{('<br/>IBAN: ' + html.escape(m.iban)) if m.iban else ''}"
            f"{('<br/>Merchant: ' + html.escape(m.merchant_code)) if m.merchant_code else ''}</td>"
            f"<td>{html.escape((m.instructions_ar if is_rtl else m.instructions_en) or '-')}</td>"
            f"</tr>"
            for m in t_methods
        )
        t_settings = tenant.settings or {}
        gen_instr = (
            t_settings.get("payment_general_instructions_ar")
            if is_rtl
            else t_settings.get("payment_general_instructions_en")
        ) or ""
        payment_block = (
            f"<div class='box' style='display:block;width:100%;margin-top:12px;'>"
            f"<h4>{'حسابات السداد البنكية والمحافظ وتعليمات التحويل' if is_rtl else 'Authorized Bank & Wallet Accounts & Payment Instructions'}</h4>"
            f"{('<p style=\"margin:4px 0 8px 0;\">' + html.escape(gen_instr) + '</p>') if gen_instr else ''}"
            f"<table class='data'><thead><tr>"
            f"<th>{'الحساب / المحفظة' if is_rtl else 'Account / Wallet'}</th>"
            f"<th>{'رقم الحساب / IBAN / التاجر' if is_rtl else 'Account / IBAN / Merchant'}</th>"
            f"<th>{'التعليمات' if is_rtl else 'Instructions'}</th>"
            f"</tr></thead><tbody>{pay_rows}</tbody></table></div>"
            if pay_rows or gen_instr
            else ""
        )

        html_content = (
            f'<!DOCTYPE html><html lang="{locale}" dir="{direction}"><head><meta charset="utf-8" />'
            f"<style>{ImportExportService._base_styles(direction, primary, accent)}</style></head><body>"
            f"{header_html}"
            f"<div class='grid'>"
            f"<div class='box'><h4>{'بيانات العميل' if is_rtl else 'Client Details'}</h4>"
            f"<div><strong>{html.escape(client.full_name if client else '-')}</strong></div>"
            f"<div dir='ltr'>{html.escape(client.phone if client else '-')}</div>"
            f"{'<div>' + html.escape(client_prof.company_name) + '</div>' if client_prof and client_prof.company_name else ''}"
            f"{'<div dir=\"ltr\">Tax ID: ' + html.escape(client_prof.tax_id) + '</div>' if client_prof and client_prof.tax_id else ''}</div>"
            f"<div class='box'><h4>{'تفاصيل الفعالية والقاعة' if is_rtl else 'Event & Venue Details'}</h4>"
            f"<div><strong>{html.escape(ev_label)}</strong></div>"
            f"<div>{html.escape(hall_label)} · <span dir='ltr'>{event.guest_count if event else 0}</span> {'ضيف' if is_rtl else 'guests'}</div>"
            f"<div dir='ltr'>{html.escape(ev_sched)}</div></div>"
            f"</div>"
            f"<table class='data'><thead><tr><th>{'البند / الخدمة' if is_rtl else 'Item / Service'}</th>"
            f"<th>{'الكمية' if is_rtl else 'Qty'}</th><th>{'سعر الوحدة' if is_rtl else 'Unit Price'}</th>"
            f"<th>{'الإجمالي' if is_rtl else 'Line Total'}</th></tr></thead><tbody>{item_rows}</tbody></table>"
            f"<table class='data'><tbody>"
            f"<tr><td>{'المجموع الفرعي' if is_rtl else 'Subtotal'}</td><td dir='ltr'>{invoice.subtotal:,.2f} {tenant.currency}</td></tr>"
            f"<tr><td>{disc_label}</td><td dir='ltr'>-{invoice.discount_amount:,.2f} {tenant.currency}</td></tr>"
            f"<tr><td>{'الضريبة' if is_rtl else 'Tax / VAT'}</td><td dir='ltr'>{invoice.tax_amount:,.2f} {tenant.currency}</td></tr>"
            f"<tr class='totrow'><td>{'الإجمالي الصافي المستحق' if is_rtl else 'Net Invoice Total'}</td><td dir='ltr'>{invoice.total_amount:,.2f} {tenant.currency}</td></tr>"
            f"<tr><td>{'تأمين الأضرار المسترد (التزامات 2100)' if is_rtl else 'Refundable Security Deposit (Liability 2100)'}</td>"
            f"<td dir='ltr'>{invoice.security_deposit_amount:,.2f} {tenant.currency} ({invoice.deposit_status.value})</td></tr>"
            f"</tbody></table>"
            f"<table class='data'><thead><tr><th>{'الدفعة' if is_rtl else 'Milestone'}</th><th>{'الاستحقاق' if is_rtl else 'Due Date'}</th>"
            f"<th>{'المستحق' if is_rtl else 'Due'}</th><th>{'المدفوع' if is_rtl else 'Paid'}</th>"
            f"<th>{'الحالة' if is_rtl else 'Status'}</th></tr></thead><tbody>{ms_rows}</tbody></table>"
            f"{payment_block}"
            f"{footer_html}</body></html>"
        )
        return ImportExportService._html_to_pdf_bytes(html_content, fallback_lines=fallback_lines)

    @staticmethod
    async def render_contract_pdf(
        db: AsyncSession, tenant_id: uuid.UUID, event_id: uuid.UUID, locale: str = "ar"
    ) -> bytes:
        event = (
            await db.execute(select(Event).where(Event.id == event_id, Event.tenant_id == tenant_id))
        ).scalar_one_or_none()
        if not event:
            raise HTTPException(status_code=404, detail="Event not found")
        contract = (
            await db.execute(
                select(EventContract).where(EventContract.event_id == event_id, EventContract.tenant_id == tenant_id)
            )
        ).scalar_one_or_none()
        if not contract:
            raise HTTPException(status_code=404, detail="Contract not found")

        tenant = (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one()
        tenant_label = ImportExportService._localized_tenant_name(tenant.name, locale)
        branding = (
            await db.execute(select(TenantBranding).where(TenantBranding.tenant_id == tenant_id))
        ).scalar_one_or_none()
        hall = (
            await db.execute(select(Hall).where(Hall.id == event.hall_id, Hall.tenant_id == tenant_id))
        ).scalar_one_or_none()
        client = (
            await db.execute(select(User).where(User.id == event.primary_client_id, User.tenant_id == tenant_id))
        ).scalar_one_or_none()
        inv = (
            await db.execute(select(Invoice).where(Invoice.event_id == event_id, Invoice.tenant_id == tenant_id))
        ).scalar_one_or_none()

        primary = branding.primary_color if branding else "#D4AF37"
        accent = branding.accent_color if branding else "#0F172A"
        is_rtl = locale == "ar"
        direction = "rtl" if is_rtl else "ltr"
        title = "عقد إقامة وتنظيم فعالية" if is_rtl else "Event Venue & Services Agreement"
        footer = (branding.invoice_footer_ar if is_rtl else branding.invoice_footer_en) if branding else ""

        clauses_raw = contract.terms_ar if is_rtl else contract.terms_en
        hall_label = await ImportExportService._resolve_hall_label(
            db, tenant_id, event, inv.line_items_json if inv else None, hall, is_rtl
        )
        c_status = getattr(contract, "status", "DRAFT") or "DRAFT"
        header_html, footer_html, fallback_lines = ImportExportService.build_brand_letterhead(
            scope="TENANT",
            locale=locale,
            doc_title=title,
            ascii_doc_title="Event Venue & Services Agreement",
            reference_id=f"{contract.contract_number} | {event.event_code}",
            status_badge=c_status,
            tenant=tenant,
            branding=branding,
            extra_footer=footer or "",
        )
        client_sig = (
            f"{html.escape(contract.client_signature_name or '-')} (<span dir='ltr'>{contract.client_signed_at.strftime('%Y-%m-%d %H:%M')}</span>)"
            if contract.client_signed_at
            else ("بانتظار توقيع العميل" if is_rtl else "Pending Client Signature")
        )
        staff_sig = (
            f"{'معتمد وموقّع' if is_rtl else 'Countersigned'} (<span dir='ltr'>{contract.staff_countersigned_at.strftime('%Y-%m-%d %H:%M')}</span>)"
            if contract.staff_countersigned_at
            else ("بانتظار اعتماد الإدارة" if is_rtl else "Pending Venue Countersignature")
        )

        fin_summary = (
            f"{inv.total_amount:,.2f} {tenant.currency} · {'التأمين المسترد' if is_rtl else 'Security Deposit'}: "
            f"{inv.security_deposit_amount:,.2f} {tenant.currency}"
            if inv
            else "-"
        )

        html_content = (
            f'<!DOCTYPE html><html lang="{locale}" dir="{direction}"><head><meta charset="utf-8" />'
            f"<style>{ImportExportService._base_styles(direction, primary, accent)}</style></head><body>"
            f"{header_html}"
            f"<div class='grid'>"
            f"<div class='box'><h4>{'الطرف الأول (المنشأة)' if is_rtl else 'First Party (Venue)'}</h4>"
            f"<div><strong>{html.escape(tenant_label)}</strong></div>"
            f"<div>{'القاعة:' if is_rtl else 'Hall:'} {html.escape(hall_label)}</div>"
            f"<div>{'الموعد:' if is_rtl else 'Schedule:'} <span dir='ltr'>{event.start_time.strftime('%Y-%m-%d %H:%M')}</span></div></div>"
            f"<div class='box'><h4>{'الطرف الثاني (العميل)' if is_rtl else 'Second Party (Client)'}</h4>"
            f"<div><strong>{html.escape(client.full_name if client else '-')}</strong></div>"
            f"<div dir='ltr'>{html.escape(client.phone if client else '-')}</div>"
            f"<div>{'القيمة المالية:' if is_rtl else 'Contract Financials:'} <span dir='ltr'>{html.escape(fin_summary)}</span></div></div>"
            f"</div>"
            f"<div class='clauses'>{html.escape(clauses_raw or '')}</div>"
            f"<div class='siggrid'>"
            f"<div class='sigbox'><strong>{'توقيع العميل الإلكتروني' if is_rtl else 'Client E-Signature'}</strong><div>{client_sig}</div></div>"
            f"<div class='sigbox'><strong>{'اعتماد إدارة المنشأة' if is_rtl else 'Venue Management Approval'}</strong><div>{staff_sig}</div></div>"
            f"</div>"
            f"{footer_html}</body></html>"
        )
        return ImportExportService._html_to_pdf_bytes(html_content, fallback_lines=fallback_lines)

    @staticmethod
    async def render_deposit_settlement_pdf(
        db: AsyncSession, tenant_id: uuid.UUID, event_id: uuid.UUID, locale: str = "ar"
    ) -> bytes:
        event = (
            await db.execute(select(Event).where(Event.id == event_id, Event.tenant_id == tenant_id))
        ).scalar_one_or_none()
        if not event:
            raise HTTPException(status_code=404, detail="Event not found")
        inv = (
            await db.execute(select(Invoice).where(Invoice.event_id == event_id, Invoice.tenant_id == tenant_id))
        ).scalar_one_or_none()
        if not inv:
            raise HTTPException(status_code=404, detail="Invoice not found for event")

        tenant = (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one()
        tenant_label = ImportExportService._localized_tenant_name(tenant.name, locale)
        branding = (
            await db.execute(select(TenantBranding).where(TenantBranding.tenant_id == tenant_id))
        ).scalar_one_or_none()
        client = (
            await db.execute(select(User).where(User.id == event.primary_client_id, User.tenant_id == tenant_id))
        ).scalar_one_or_none()
        insp = (
            await db.execute(
                select(DamageInspection).where(
                    DamageInspection.event_id == event_id, DamageInspection.tenant_id == tenant_id
                )
            )
        ).scalar_one_or_none()
        je_num = None
        if getattr(inv, "refund_journal_entry_id", None):
            je = (
                await db.execute(
                    select(JournalEntry).where(
                        JournalEntry.id == inv.refund_journal_entry_id,
                        JournalEntry.tenant_id == tenant_id,
                    )
                )
            ).scalar_one_or_none()
            je_num = je.entry_number if je else None

        client_prof = (
            (await db.execute(select(ClientProfile).where(ClientProfile.user_id == client.id))).scalar_one_or_none()
            if client
            else None
        )
        refund_bank = (client_prof.refund_bank_details or {}) if client_prof else {}
        client_refund_line = (
            f"{html.escape(str(refund_bank.get('method') or '-'))} · {html.escape(str(refund_bank.get('account_number') or '-'))}"
            if refund_bank
            else "-"
        )
        is_rtl = locale == "ar"
        t_methods = await PaymentMethodsService.ensure_tenant_payment_methods(db, tenant)
        matched_method = next(
            (m for m in t_methods if m.code == (getattr(inv, "refund_payment_method", None) or "").upper()),
            None,
        )
        refund_instr = (
            (matched_method.instructions_ar if is_rtl else matched_method.instructions_en)
            if matched_method
            else ((tenant.settings or {}).get("payment_general_instructions_ar" if is_rtl else "payment_general_instructions_en") or "")
        )

        primary = branding.primary_color if branding else "#D4AF37"
        accent = branding.accent_color if branding else "#0F172A"
        direction = "rtl" if is_rtl else "ltr"
        title = "سند تسوية ورد مبلغ التأمين المسترد" if is_rtl else "Security Deposit Settlement & Refund Voucher"
        footer = (branding.invoice_footer_ar if is_rtl else branding.invoice_footer_en) if branding else ""

        held_amt = Decimal(str(inv.security_deposit_amount))
        deduct_amt = Decimal(str(insp.deduction_amount)) if insp else Decimal("0.00")
        net_refund = max(Decimal("0.00"), held_amt - deduct_amt).quantize(Decimal("0.01"))
        voucher_no = getattr(inv, "refund_voucher_number", None) or f"SETTLE-{inv.invoice_number}"
        header_html, footer_html, fallback_lines = ImportExportService.build_brand_letterhead(
            scope="TENANT",
            locale=locale,
            doc_title=title,
            ascii_doc_title="Security Deposit Settlement & Refund Voucher",
            reference_id=f"{voucher_no} | {inv.invoice_number} | {event.event_code}",
            status_badge=inv.deposit_status.value,
            tenant=tenant,
            branding=branding,
            extra_footer=event.closing_remarks or footer or "",
        )

        ded_items = (insp.deduction_items_json or []) if insp else []
        ded_rows = "".join(
            f"<tr><td>{html.escape(str(it.get('description') or it.get('label') or '-'))}</td>"
            f"<td dir='ltr'>{Decimal(str(it.get('amount') or 0)):,.2f} {tenant.currency}</td></tr>"
            for it in ded_items
            if isinstance(it, dict)
        ) or f"<tr><td colspan='2'>{'لا توجد أضرار أو خصومات مسجلة' if is_rtl else 'No damage deductions recorded'}</td></tr>"

        html_content = (
            f'<!DOCTYPE html><html lang="{locale}" dir="{direction}"><head><meta charset="utf-8" />'
            f"<style>{ImportExportService._base_styles(direction, primary, accent)}</style></head><body>"
            f"{header_html}"
            f"<div class='grid'>"
            f"<div class='box'><h4>{'بيانات العميل وحساب الاسترداد' if is_rtl else 'Client & Refund Account'}</h4>"
            f"<div><strong>{html.escape(client.full_name if client else '-')}</strong></div>"
            f"<div dir='ltr'>{html.escape(client.phone if client else '-')}</div>"
            f"<div>{'حساب الاسترداد المسجل:' if is_rtl else 'Saved Refund Account:'} <span dir='ltr'>{client_refund_line}</span></div></div>"
            f"<div class='box'><h4>{'تفاصيل التسوية المحاسبية' if is_rtl else 'Settlement Reference'}</h4>"
            f"<div>{'طريقة الصرف:' if is_rtl else 'Payout Method:'} {html.escape(getattr(inv, 'refund_payment_method', None) or '-')}</div>"
            f"<div>{'المرجع:' if is_rtl else 'Reference:'} <span dir='ltr'>{html.escape(getattr(inv, 'refund_reference', None) or '-')}</span></div>"
            f"<div>{'قيد اليومية (2100):' if is_rtl else 'GL Entry (2100):'} <span dir='ltr'>{html.escape(je_num or '-')}</span></div>"
            f"{'<div>' + html.escape(refund_instr) + '</div>' if refund_instr else ''}</div>"
            f"</div>"
            f"<table class='data'><thead><tr><th>{'بيان خصم الفحص بعد الفعالية' if is_rtl else 'Post-Event Inspection Item'}</th>"
            f"<th>{'المبلغ المخصوم' if is_rtl else 'Deducted'}</th></tr></thead><tbody>{ded_rows}</tbody></table>"
            f"<table class='data'><tbody>"
            f"<tr><td>{'تأمين الأضرار المحصل (التزامات 2100)' if is_rtl else 'Collected Security Deposit (GL 2100)'}</td><td dir='ltr'>{held_amt:,.2f} {tenant.currency}</td></tr>"
            f"<tr><td>{'إجمالي الاستقطاعات / الأضرار (إيراد 4200)' if is_rtl else 'Total Damage Deductions (GL 4200)'}</td><td dir='ltr'>-{deduct_amt:,.2f} {tenant.currency}</td></tr>"
            f"<tr class='totrow'><td>{'صافي المبلغ المسترد للعميل' if is_rtl else 'Net Refundable / Paid Out to Client'}</td><td dir='ltr'>{net_refund:,.2f} {tenant.currency}</td></tr>"
            f"</tbody></table>"
            f"{footer_html}</body></html>"
        )
        return ImportExportService._html_to_pdf_bytes(html_content, fallback_lines=fallback_lines)

    @staticmethod
    async def render_platform_invoice_pdf(
        db: AsyncSession, platform_invoice_id: uuid.UUID, locale: str = "ar"
    ) -> bytes:
        inv = (
            await db.execute(select(PlatformInvoice).where(PlatformInvoice.id == platform_invoice_id))
        ).scalar_one_or_none()
        if not inv:
            raise HTTPException(status_code=404, detail="Platform invoice not found")
        tenant = (await db.execute(select(Tenant).where(Tenant.id == inv.tenant_id))).scalar_one_or_none()
        methods = [
            m
            for m in (await PaymentMethodsService.ensure_platform_payment_methods(db))
            if m.is_active
        ]
        is_rtl = locale == "ar"
        direction = "rtl" if is_rtl else "ltr"
        title = "فاتورة اشتراك منصة إيفنت ليدجر" if is_rtl else "EventLedger SaaS Subscription Invoice"
        t_name = ImportExportService._localized_tenant_name(tenant.name, locale) if tenant else "-"
        header_html, footer_html, fallback_lines = ImportExportService.build_brand_letterhead(
            scope="PLATFORM",
            locale=locale,
            doc_title=title,
            ascii_doc_title="EventLedger SaaS Subscription Invoice",
            reference_id=inv.invoice_number,
            status_badge=inv.status,
            extra_footer=f"EventLedger SaaS Billing · #{inv.invoice_number}",
        )

        pay_rows = "".join(
            f"<tr>"
            f"<td><strong>{html.escape(m.label_ar if is_rtl else m.label_en)}</strong><br/><span>{html.escape(m.account_holder_name or 'EventLedger Platform Services')}</span></td>"
            f"<td dir='ltr'>{html.escape(m.account_number or '-')}"
            f"{('<br/>IBAN: ' + html.escape(m.iban)) if m.iban else ''}"
            f"{('<br/>Merchant: ' + html.escape(m.merchant_code)) if m.merchant_code else ''}</td>"
            f"<td>{html.escape((m.instructions_ar if is_rtl else m.instructions_en) or '-')}</td>"
            f"</tr>"
            for m in methods
        )

        html_content = (
            f'<!DOCTYPE html><html lang="{locale}" dir="{direction}"><head><meta charset="utf-8" />'
            f"<style>{ImportExportService._base_styles(direction, '#D4AF37', '#0F172A')}</style></head><body>"
            f"{header_html}"
            f"<div class='grid'>"
            f"<div class='box'><h4>{'بيانات المنشأة المشتركة' if is_rtl else 'Subscriber Venue'}</h4>"
            f"<div><strong>{html.escape(t_name)}</strong></div>"
            f"<div dir='ltr'>/{html.escape(tenant.slug if tenant else '-')}</div></div>"
            f"<div class='box'><h4>{'تفاصيل الباقة والدفع' if is_rtl else 'Subscription & Payment'}</h4>"
            f"<div>{'الباقة:' if is_rtl else 'Tier:'} <span dir='ltr'>{html.escape(inv.subscription_tier)} ({html.escape(inv.billing_cycle)})</span></div>"
            f"<div>{'المبلغ:' if is_rtl else 'Amount:'} <strong dir='ltr'>{inv.amount:,.2f} {html.escape(inv.currency)}</strong></div>"
            f"<div>{'المرجع:' if is_rtl else 'Ref:'} <span dir='ltr'>{html.escape(inv.transfer_reference or '-')}</span></div></div>"
            f"</div>"
            f"<div class='box' style='display:block;width:100%;margin-top:12px;'>"
            f"<h4>{'حسابات السداد الرسمية لمنصة إيفنت ليدجر' if is_rtl else 'Official EventLedger Platform Payment Accounts'}</h4>"
            f"<table class='data'><thead><tr>"
            f"<th>{'الحساب / المحفظة' if is_rtl else 'Method'}</th>"
            f"<th>{'بيانات التحويل' if is_rtl else 'Account / IBAN / Merchant'}</th>"
            f"<th>{'التعليمات' if is_rtl else 'Instructions'}</th>"
            f"</tr></thead><tbody>{pay_rows}</tbody></table></div>"
            f"{footer_html}</body></html>"
        )
        return ImportExportService._html_to_pdf_bytes(html_content, fallback_lines=fallback_lines)

    @staticmethod
    async def render_beo_pdf(
        db: AsyncSession, tenant_id: uuid.UUID, event_id: uuid.UUID, locale: str = "ar"
    ) -> bytes:
        event = (
            await db.execute(select(Event).where(Event.id == event_id, Event.tenant_id == tenant_id))
        ).scalar_one_or_none()
        if not event:
            raise HTTPException(status_code=404, detail="Event not found")

        tenant = (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one()
        tenant_label = ImportExportService._localized_tenant_name(tenant.name, locale)
        hall = (await db.execute(select(Hall).where(Hall.id == event.hall_id, Hall.tenant_id == tenant_id))).scalar_one_or_none()
        branding = (
            await db.execute(select(TenantBranding).where(TenantBranding.tenant_id == tenant_id))
        ).scalar_one_or_none()

        allocs = (
            await db.execute(
                select(EventInventoryAllocation, InventoryItem)
                .join(InventoryItem, EventInventoryAllocation.item_id == InventoryItem.id)
                .where(
                    EventInventoryAllocation.event_id == event.id,
                    EventInventoryAllocation.tenant_id == tenant_id,
                )
            )
        ).all()

        drafts = (
            await db.execute(
                select(EventDraft)
                .where(
                    EventDraft.event_id == event.id,
                    EventDraft.tenant_id == tenant_id,
                    EventDraft.status == DraftStatus.APPROVED_SYNCED,
                )
                .order_by(EventDraft.version_number.desc())
            )
        ).scalars().all()
        floor_plan = next((d.payload for d in drafts if d.draft_type == DraftType.FLOOR_PLAN), None)

        primary = branding.primary_color if branding else "#D4AF37"
        accent = branding.accent_color if branding else "#0F172A"
        is_rtl = locale == "ar"
        direction = "rtl" if is_rtl else "ltr"
        title = "أمر تشغيل الفعالية (BEO)" if is_rtl else "Banquet Event Order (BEO)"
        beo_inv = (
            await db.execute(select(Invoice).where(Invoice.event_id == event.id, Invoice.tenant_id == tenant_id))
        ).scalar_one_or_none()
        hall_label = await ImportExportService._resolve_hall_label(
            db, tenant_id, event, beo_inv.line_items_json if beo_inv else None, hall, is_rtl
        )
        header_html, footer_html, fallback_lines = ImportExportService.build_brand_letterhead(
            scope="TENANT",
            locale=locale,
            doc_title=f"{title} · {hall_label}",
            ascii_doc_title="Banquet Event Order (BEO)",
            reference_id=event.event_code,
            status_badge=normalize_event_status_value(event.status),
            tenant=tenant,
            branding=branding,
        )

        inv_rows = "".join(
            f"<tr><td>{html.escape(item.name)}</td><td dir='ltr'>{alloc.quantity_reserved}</td></tr>" for alloc, item in allocs
        ) or f"<tr><td colspan='2'>{'لا توجد تجهيزات مخصصة' if is_rtl else 'No reserved inventory items'}</td></tr>"

        elements_count = len((floor_plan or {}).get("elements", []))
        html_content = (
            f'<!DOCTYPE html><html lang="{locale}" dir="{direction}"><head><meta charset="utf-8" />'
            f"<style>{ImportExportService._base_styles(direction, primary, accent)}</style></head><body>"
            f"{header_html}"
            f"<p><strong>{'الوقت' if is_rtl else 'Schedule'}:</strong> <span dir='ltr'>{event.start_time.strftime('%Y-%m-%d %H:%M')} → {event.end_time.strftime('%Y-%m-%d %H:%M')}</span> · "
            f"<strong>{'الضيوف' if is_rtl else 'Guests'}:</strong> <span dir='ltr'>{event.guest_count}</span></p>"
            f"<p><strong>{'عناصر المخطط المعتمد' if is_rtl else 'Approved Floor Plan Elements'}:</strong> <span dir='ltr'>{elements_count}</span></p>"
            f"<table class='data'><thead><tr><th>{'التجهيز' if is_rtl else 'Equipment / Item'}</th>"
            f"<th>{'الكمية' if is_rtl else 'Qty'}</th></tr></thead><tbody>{inv_rows}</tbody></table>"
            f"{footer_html}</body></html>"
        )
        return ImportExportService._html_to_pdf_bytes(html_content, fallback_lines=fallback_lines)

    @staticmethod
    async def render_gate_pass_pdf(
        db: AsyncSession, tenant_id: uuid.UUID, pass_id: uuid.UUID, locale: str = "ar"
    ) -> bytes:
        gp = (
            await db.execute(select(GatePass).where(GatePass.id == pass_id, GatePass.tenant_id == tenant_id))
        ).scalar_one_or_none()
        if not gp:
            raise HTTPException(status_code=404, detail="Gate pass not found")

        tenant = (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one()
        branding = (
            await db.execute(select(TenantBranding).where(TenantBranding.tenant_id == tenant_id))
        ).scalar_one_or_none()
        event = (
            await db.execute(select(Event).where(Event.id == gp.event_id, Event.tenant_id == tenant_id))
        ).scalar_one_or_none()
        hall = (
            (await db.execute(select(Hall).where(Hall.id == event.hall_id, Hall.tenant_id == tenant_id))).scalar_one_or_none()
            if event and event.hall_id
            else None
        )

        primary = branding.primary_color if branding else "#D4AF37"
        accent = branding.accent_color if branding else "#0F172A"
        is_rtl = locale == "ar"
        direction = "rtl" if is_rtl else "ltr"

        now = utcnow()
        if gp.is_checked_in:
            validity_state = "USED"
            validity_label = "مستخدم مسبقاً (تم تسجيل الدخول)" if is_rtl else "USED (Already Checked In)"
        elif (gp.clearance_status or "APPROVED").upper() != "APPROVED":
            validity_state = (gp.clearance_status or "REVOKED").upper()
            validity_label = (
                f"غير معتمد ({validity_state})" if is_rtl else f"Not Approved ({validity_state})"
            )
        elif now > gp.valid_until:
            validity_state = "EXPIRED"
            validity_label = "منتهي الصلاحية (EXPIRED)" if is_rtl else "EXPIRED"
        elif now < gp.valid_from:
            validity_state = "NOT_YET_VALID"
            validity_label = "غير نشط بعد (NOT YET VALID)" if is_rtl else "NOT YET VALID"
        else:
            validity_state = "VALID"
            validity_label = "ساري للدخول (VALID)" if is_rtl else "VALID FOR ENTRY"

        valid_from_str = gp.valid_from.strftime("%Y-%m-%d %H:%M UTC")
        valid_until_str = gp.valid_until.strftime("%Y-%m-%d %H:%M UTC")
        event_date_str = event.start_time.strftime("%Y-%m-%d") if event else "-"
        event_window_str = (
            f"{event.start_time.strftime('%H:%M')} - {event.end_time.strftime('%H:%M')}"
            if event
            else "-"
        )
        hall_label = ((hall.name_ar if is_rtl else hall.name) if hall else "-")
        allowance_html = ImportExportService._humanize_enum_pill("SINGLE_ENTRY", locale)
        pass_tier_html = ImportExportService._humanize_enum_pill(gp.pass_type, locale)
        category_html = ImportExportService._humanize_enum_pill(gp.clearance_category, locale)
        validity_pill_html = ImportExportService._humanize_enum_pill(validity_state, locale)
        doc_title = "بطاقة وتصريح دخول البوابة QR" if is_rtl else "Gate Pass & VIP QR Entry Ticket"
        header_html, footer_html, base_fallback = ImportExportService.build_brand_letterhead(
            scope="TENANT",
            locale=locale,
            doc_title=doc_title,
            ascii_doc_title="Gate Pass & QR Entry Ticket",
            reference_id=f"{gp.qr_token} | {event.event_code if event else '-'}",
            status_badge=validity_state,
            tenant=tenant,
            branding=branding,
        )
        qr_svg = ImportExportService._qr_svg_markup(gp.qr_token)
        fallback_lines = [
            *base_fallback,
            f"QR_TOKEN: {gp.qr_token} | PassType: {gp.pass_type} | Category: {gp.clearance_category}",
            f"ValidityWindow: valid_from={valid_from_str} -> valid_until={valid_until_str}",
            f"Event: {event.event_code if event else '-'} | EventDate: {event_date_str} {event_window_str} | Allowance: SINGLE_ENTRY | Status: {validity_state}",
        ]

        html_content = (
            f'<!DOCTYPE html><html lang="{locale}" dir="{direction}"><head><meta charset="utf-8" />'
            f"<style>{ImportExportService._base_styles(direction, primary, accent)}</style></head><body>"
            f"<div class='badge-page'>"
            f"{header_html}"
            f"<div class='qr-wrap'>"
            f"{qr_svg}"
            f"<div dir='ltr' style='margin-top:8px;font-family:monospace;font-size:13px;font-weight:bold;color:#0F172A;'><bdi dir='ltr'>{html.escape(gp.qr_token)}</bdi></div>"
            f"</div>"
            f"<div class='grid'>"
            f"<div class='box'><h4>{'بيانات حامل التصريح' if is_rtl else 'Pass Holder Details'}</h4>"
            f"<div><strong>{ImportExportService._format_rtl_balanced_codes(gp.holder_name)}</strong></div>"
            f"<div>{'الفئة:' if is_rtl else 'Pass Tier:'} {pass_tier_html} · {category_html}</div>"
            f"<div>{'الجهة:' if is_rtl else 'Organization:'} {ImportExportService._format_rtl_balanced_codes(gp.organization or '-')}</div>"
            f"<div>{'حصة الدخول:' if is_rtl else 'Entry Allowance:'} {allowance_html}</div></div>"
            f"<div class='box'><h4>{'نطاق صلاحية التصريح والفعالية' if is_rtl else 'Pass Validity Window & Event'}</h4>"
            f"<div><bdi dir='ltr'><strong>{html.escape(event.event_code if event else '-')}</strong></bdi>{(' — ' + ImportExportService._format_rtl_balanced_codes(event.title)) if (event and event.title) else ''}</div>"
            f"<div>{'القاعة:' if is_rtl else 'Hall:'} {ImportExportService._format_rtl_balanced_codes(hall_label)}</div>"
            f"<div>{ImportExportService._format_rtl_label_value('تاريخ الفعالية', f'{event_date_str} · {event_window_str}') if is_rtl else f'Event Date & Time: <bdi dir=\"ltr\">{html.escape(event_date_str)} · {html.escape(event_window_str)}</bdi>'}</div>"
            f"<div>{ImportExportService._format_rtl_label_value('صالح من', valid_from_str) if is_rtl else f'Valid From: <bdi dir=\"ltr\">{html.escape(valid_from_str)}</bdi>'}</div>"
            f"<div>{ImportExportService._format_rtl_label_value('صالح حتى', valid_until_str) if is_rtl else f'Valid Until: <bdi dir=\"ltr\">{html.escape(valid_until_str)}</bdi>'}</div>"
            f"<div>{'الحالة الحالية:' if is_rtl else 'Current Status:'} <strong>{validity_pill_html}</strong></div></div>"
            f"</div>"
            f"{footer_html}</div></body></html>"
        )
        return ImportExportService._html_to_pdf_bytes(html_content, fallback_lines=fallback_lines)

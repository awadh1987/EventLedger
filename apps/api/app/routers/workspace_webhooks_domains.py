"""EventLedger (events-ye.services) — Workspace-Scoped Webhooks (HMAC-SHA256 + SSRF),
Custom Domain Link/Unlink & Governance Audit Trail (/api/v1/workspace/*).

Strictly isolated per venue workspace: Platform Super Admin receives 403 Forbidden.
"""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import socket
import subprocess
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import AuthContext, require_roles
from app.models.tenant import Tenant
from app.models.users import StaffRole, UserType

router = APIRouter(prefix="/api/v1/workspace", tags=["Workspace Webhooks & Custom Domains"])

PRIMARY_PLATFORM_DOMAIN = os.environ.get("EVENTLEDGER_ROOT_DOMAIN", "events-ye.services").strip().lower()
SERVER_IP_HINT = os.environ.get("EVENTLEDGER_SERVER_PUBLIC_IP", "155.138.221.119").strip()
ALLOW_SUPER_ADMIN_BREAK_GLASS = os.environ.get("EVENTLEDGER_ALLOW_SUPER_ADMIN_BREAK_GLASS", "false").strip().lower() == "true"

ALLOWED_EVENTS = {
    "booking.created",
    "booking.confirmed",
    "booking.cancelled",
    "payment.received",
    "invoice.posted",
    "guest.checked_in",
    "domain.linked",
    "domain.verified",
    "domain.unlinked",
    "webhook.test",
}

HOSTNAME_RE = re.compile(r"^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")
WORKSPACE_ADMIN_ROLES = {StaffRole.OWNER, StaffRole.ADMIN}


async def _ensure_tables(db: AsyncSession) -> None:
    await db.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS workspace_webhooks (
                id TEXT PRIMARY KEY,
                workspace_slug TEXT NOT NULL,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                target_url TEXT NOT NULL,
                events_json TEXT NOT NULL DEFAULT '[]',
                signing_secret TEXT NOT NULL,
                is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
                last_status_code INT,
                last_latency_ms INT,
                last_error TEXT NOT NULL DEFAULT '',
                last_triggered_at TIMESTAMPTZ,
                created_by TEXT NOT NULL DEFAULT '',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
    )
    await db.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS workspace_webhook_deliveries (
                id TEXT PRIMARY KEY,
                delivery_id TEXT NOT NULL,
                webhook_id TEXT NOT NULL,
                workspace_slug TEXT NOT NULL,
                event_type TEXT NOT NULL,
                payload_json TEXT NOT NULL DEFAULT '{}',
                response_status INT,
                latency_ms INT,
                error_message TEXT NOT NULL DEFAULT '',
                attempt_count INT NOT NULL DEFAULT 1,
                status TEXT NOT NULL DEFAULT 'pending',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
    )
    await db.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS workspace_custom_domains (
                id TEXT PRIMARY KEY,
                workspace_slug TEXT NOT NULL,
                domain TEXT NOT NULL UNIQUE,
                verification_token TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'PENDING_DNS',
                ssl_status TEXT NOT NULL DEFAULT 'PENDING',
                is_primary BOOLEAN NOT NULL DEFAULT TRUE,
                last_checked_at TIMESTAMPTZ,
                verified_at TIMESTAMPTZ,
                last_error TEXT NOT NULL DEFAULT '',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
    )
    await db.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS workspace_governance_audit_logs (
                id TEXT PRIMARY KEY,
                workspace_slug TEXT NOT NULL,
                actor_email TEXT NOT NULL DEFAULT '',
                actor_role TEXT NOT NULL DEFAULT '',
                action TEXT NOT NULL,
                resource_type TEXT NOT NULL,
                resource_id TEXT NOT NULL DEFAULT '',
                details_json TEXT NOT NULL DEFAULT '{}',
                ip_address TEXT NOT NULL DEFAULT '',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
    )
    await db.commit()


async def _record_audit(
    db: AsyncSession,
    slug: str,
    actor_email: str,
    actor_role: str,
    action: str,
    resource_type: str,
    resource_id: str,
    details: dict[str, Any],
    request: Request,
) -> None:
    fwd = (request.headers.get("x-forwarded-for") or "").split(",")[0].strip()
    ip_addr = fwd or (request.client.host if request.client else "")
    await db.execute(
        text(
            """
            INSERT INTO workspace_governance_audit_logs (
                id, workspace_slug, actor_email, actor_role, action,
                resource_type, resource_id, details_json, ip_address
            ) VALUES (:id, :slug, :email, :role, :action, :rtype, :rid, :details, :ip)
            """
        ),
        {
            "id": f"aud_{uuid.uuid4().hex[:14]}",
            "slug": slug,
            "email": actor_email[:160],
            "role": actor_role[:60],
            "action": action[:80],
            "rtype": resource_type[:60],
            "rid": resource_id[:120],
            "details": json.dumps(details or {}),
            "ip": ip_addr[:64],
        },
    )
    await db.commit()


async def _resolve_isolated_workspace(db: AsyncSession, auth: AuthContext, request: Request) -> tuple[str, str, str]:
    if auth.user_type == UserType.SUPER_ADMIN or not auth.tenant_id:
        bg_reason = (request.headers.get("X-Break-Glass-Reason") or "").strip()
        if not (ALLOW_SUPER_ADMIN_BREAK_GLASS and bg_reason):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Platform Super Admin cannot access isolated workspace webhooks, secrets, or custom domain bindings.",
            )
    tenant = (await db.execute(select(Tenant).where(Tenant.id == auth.tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Active isolated workspace required.")
    slug = str(tenant.slug).strip().lower()
    actor_email = str(getattr(auth, "email", "") or getattr(auth, "user_id", "") or "workspace_admin")
    actor_role = str(getattr(auth, "staff_role", None) or auth.user_type)
    return slug, actor_email, actor_role


def _mask_secret(secret: str) -> str:
    s = (secret or "").strip()
    return f"whsec_••••••••{s[-4:]}" if len(s) > 8 else "whsec_••••••••"


def _is_forbidden_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    return (
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
    )


def _validate_webhook_url(raw_url: str) -> str:
    cleaned = (raw_url or "").strip()
    if not cleaned or len(cleaned) > 512:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Valid webhook URL is required.")
    parsed = urlparse(cleaned)
    if (parsed.scheme or "").lower() not in ("https", "http"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Webhook URL must use https:// (or public http://).")
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host or host in ("localhost", "localhost.localdomain", "metadata.google.internal", "0.0.0.0", "::1") or host.endswith(
        (".localhost", ".local", ".internal", ".home.arpa")
    ):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "SSRF guardrail: localhost and private hosts are rejected.")
    try:
        if _is_forbidden_ip(ipaddress.ip_address(host)):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "SSRF guardrail: private or loopback IPs are rejected.")
    except ValueError:
        try:
            infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), proto=socket.IPPROTO_TCP)
        except socket.gaierror:
            infos = []
        for info in infos:
            addr = str(info[4][0]).split("%", 1)[0]
            try:
                if _is_forbidden_ip(ipaddress.ip_address(addr)):
                    raise HTTPException(status.HTTP_400_BAD_REQUEST, "SSRF guardrail: hostname resolves to a private IP.")
            except ValueError:
                continue
    return cleaned


def _dispatch_signed_webhook(target_url: str, secret: str, event_type: str, payload: dict[str, Any], delivery_id: str) -> tuple[int | None, int, str, bool]:
    _validate_webhook_url(target_url)
    ts = str(int(time.time()))
    body_str = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    sig = hmac.new(secret.encode("utf-8"), f"{ts}.{body_str}".encode("utf-8"), hashlib.sha256).hexdigest()
    req = urllib.request.Request(
        target_url,
        data=body_str.encode("utf-8"),
        headers={
            "Content-Type": "application/json; charset=utf-8",
            "User-Agent": "EventLedger-Webhook-Dispatcher/1.0",
            "X-Platform-Signature": f"t={ts},v1={sig}",
            "X-Platform-Timestamp": ts,
            "X-Platform-Delivery-Id": delivery_id,
            "X-Platform-Event": event_type,
        },
        method="POST",
    )
    t0 = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            code = int(getattr(resp, "status", 200) or 200)
            return code, int((time.monotonic() - t0) * 1000), "", 200 <= code < 300
    except urllib.error.HTTPError as exc:
        return int(exc.code), int((time.monotonic() - t0) * 1000), f"HTTP {exc.code}: {exc.reason}", False
    except Exception as exc:
        return None, int((time.monotonic() - t0) * 1000), str(exc)[:260], False


def _serialize_webhook(row: dict[str, Any], plain_secret: str | None = None) -> dict[str, Any]:
    try:
        events = json.loads(str(row.get("events_json") or "[]"))
    except Exception:
        events = []
    out = {
        "id": row["id"],
        "workspaceSlug": row["workspace_slug"],
        "name": row["name"],
        "description": row.get("description") or "",
        "url": row["target_url"],
        "events": events if isinstance(events, list) else [],
        "maskedSecret": _mask_secret(str(row.get("signing_secret") or "")),
        "isEnabled": bool(row.get("is_enabled", True)),
        "lastStatusCode": row.get("last_status_code"),
        "lastLatencyMs": row.get("last_latency_ms"),
        "lastError": row.get("last_error") or "",
        "lastTriggeredAt": row["last_triggered_at"].isoformat() if row.get("last_triggered_at") else None,
        "createdAt": row["created_at"].isoformat() if row.get("created_at") else None,
        "updatedAt": row["updated_at"].isoformat() if row.get("updated_at") else None,
    }
    if plain_secret:
        out["plainSecret"] = plain_secret
    return out


def _serialize_delivery(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "deliveryId": row["delivery_id"],
        "webhookId": row["webhook_id"],
        "eventType": row["event_type"],
        "responseStatus": row.get("response_status"),
        "latencyMs": row.get("latency_ms"),
        "errorMessage": row.get("error_message") or "",
        "attemptCount": int(row.get("attempt_count") or 1),
        "status": row.get("status") or "failed",
        "createdAt": row["created_at"].isoformat() if row.get("created_at") else None,
    }


def _validate_custom_domain(raw: str) -> str:
    cleaned = re.sub(r"^https?://", "", (raw or "").strip().lower()).split("/", 1)[0].split(":", 1)[0].rstrip(".")
    if not cleaned:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Custom domain hostname is required.")
    if cleaned == PRIMARY_PLATFORM_DOMAIN or cleaned.endswith(f".{PRIMARY_PLATFORM_DOMAIN}"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Primary platform domains ({PRIMARY_PLATFORM_DOMAIN}) are protected.")
    if cleaned in ("localhost", "localhost.localdomain") or cleaned.endswith((".localhost", ".local", ".internal")):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Local hostnames cannot be linked.")
    try:
        ipaddress.ip_address(cleaned)
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Enter a domain hostname, not an IP address.")
    except ValueError:
        pass
    if not HOSTNAME_RE.match(cleaned):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid hostname format (example: hall.yourdomain.com).")
    return cleaned


def _serialize_domain(row: dict[str, Any]) -> dict[str, Any]:
    dom = str(row["domain"])
    tok = str(row["verification_token"])
    return {
        "id": row["id"],
        "workspaceSlug": row["workspace_slug"],
        "domain": dom,
        "verificationToken": tok,
        "status": row.get("status") or "PENDING_DNS",
        "sslStatus": row.get("ssl_status") or "PENDING",
        "lastError": row.get("last_error") or "",
        "dnsRecords": [
            {"type": "CNAME", "host": dom, "value": PRIMARY_PLATFORM_DOMAIN, "ttl": "300 / Auto"},
            {"type": "A", "host": dom, "value": SERVER_IP_HINT, "ttl": "300 / Auto"},
            {"type": "TXT", "host": f"_eventledger-verify.{dom}", "value": tok, "ttl": "300 / Auto"},
        ],
        "nginxNote": "Domain state & DNS checks are persisted safely. Server-level Nginx vhost + Certbot SSL require a manual root Nginx/Certbot reload.",
    }


@router.get("/webhooks")
async def list_webhooks(
    request: Request,
    auth: AuthContext = Depends(require_roles(WORKSPACE_ADMIN_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    slug, _, _ = await _resolve_isolated_workspace(db, auth, request)
    await _ensure_tables(db)
    whs = (await db.execute(text("SELECT * FROM workspace_webhooks WHERE workspace_slug = :s ORDER BY updated_at DESC"), {"s": slug})).mappings().all()
    dels = (await db.execute(text("SELECT * FROM workspace_webhook_deliveries WHERE workspace_slug = :s ORDER BY created_at DESC LIMIT 25"), {"s": slug})).mappings().all()
    return {"ok": True, "workspaceSlug": slug, "webhooks": [_serialize_webhook(dict(r)) for r in whs], "deliveries": [_serialize_delivery(dict(r)) for r in dels]}


@router.post("/webhooks", status_code=201)
async def create_webhook(
    request: Request,
    auth: AuthContext = Depends(require_roles(WORKSPACE_ADMIN_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    slug, actor_email, actor_role = await _resolve_isolated_workspace(db, auth, request)
    await _ensure_tables(db)
    body = await request.json()
    target_url = _validate_webhook_url(str(body.get("url") or body.get("targetUrl") or ""))
    raw_events = body.get("events") if isinstance(body.get("events"), list) else []
    events = [str(e).strip() for e in raw_events if str(e).strip() in ALLOWED_EVENTS] or ["booking.created", "payment.received"]
    name = str(body.get("name") or "").strip()[:120] or (urlparse(target_url).hostname or "Venue Webhook")
    desc = str(body.get("description") or "").strip()[:320]
    enabled = bool(body.get("isEnabled", True))
    wid = f"wh_{uuid.uuid4().hex[:14]}"
    secret = f"whsec_{secrets.token_hex(24)}"
    await db.execute(
        text(
            """
            INSERT INTO workspace_webhooks (
                id, workspace_slug, name, description, target_url, events_json,
                signing_secret, is_enabled, created_by
            ) VALUES (:id, :s, :name, :desc, :url, :ev, :sec, :en, :by)
            """
        ),
        {"id": wid, "s": slug, "name": name, "desc": desc, "url": target_url, "ev": json.dumps(events), "sec": secret, "en": enabled, "by": actor_email},
    )
    await db.commit()
    await _record_audit(db, slug, actor_email, actor_role, "webhook.created", "webhook", wid, {"name": name, "url": target_url}, request)
    row = (await db.execute(text("SELECT * FROM workspace_webhooks WHERE id = :id"), {"id": wid})).mappings().first()
    return {"ok": True, "webhook": _serialize_webhook(dict(row), plain_secret=secret)}


@router.patch("/webhooks/{webhook_id}")
async def update_webhook(
    webhook_id: str,
    request: Request,
    auth: AuthContext = Depends(require_roles(WORKSPACE_ADMIN_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    slug, actor_email, actor_role = await _resolve_isolated_workspace(db, auth, request)
    await _ensure_tables(db)
    ex = (await db.execute(text("SELECT * FROM workspace_webhooks WHERE id = :id AND workspace_slug = :s"), {"id": webhook_id, "s": slug})).mappings().first()
    if not ex:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Webhook not found.")
    body = await request.json()
    target_url = _validate_webhook_url(str(body.get("url") or body.get("targetUrl") or "")) if ("url" in body or "targetUrl" in body) else ex["target_url"]
    name = str(body.get("name") or ex["name"]).strip()[:120]
    desc = str(body.get("description") if "description" in body else ex["description"]).strip()[:320]
    enabled = bool(body["isEnabled"]) if "isEnabled" in body else bool(ex["is_enabled"])
    events_json = json.dumps([str(e).strip() for e in body["events"] if str(e).strip() in ALLOWED_EVENTS] or ["booking.created"]) if isinstance(body.get("events"), list) else ex["events_json"]
    await db.execute(
        text("UPDATE workspace_webhooks SET name=:name, description=:desc, target_url=:url, events_json=:ev, is_enabled=:en, updated_at=NOW() WHERE id=:id AND workspace_slug=:s"),
        {"name": name, "desc": desc, "url": target_url, "ev": events_json, "en": enabled, "id": webhook_id, "s": slug},
    )
    await db.commit()
    await _record_audit(db, slug, actor_email, actor_role, "webhook.updated", "webhook", webhook_id, {"name": name, "isEnabled": enabled}, request)
    row = (await db.execute(text("SELECT * FROM workspace_webhooks WHERE id = :id"), {"id": webhook_id})).mappings().first()
    return {"ok": True, "webhook": _serialize_webhook(dict(row))}


@router.post("/webhooks/{webhook_id}/rotate")
async def rotate_webhook_secret(
    webhook_id: str,
    request: Request,
    auth: AuthContext = Depends(require_roles(WORKSPACE_ADMIN_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    slug, actor_email, actor_role = await _resolve_isolated_workspace(db, auth, request)
    await _ensure_tables(db)
    ex = (await db.execute(text("SELECT id FROM workspace_webhooks WHERE id = :id AND workspace_slug = :s"), {"id": webhook_id, "s": slug})).mappings().first()
    if not ex:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Webhook not found.")
    new_sec = f"whsec_{secrets.token_hex(24)}"
    await db.execute(text("UPDATE workspace_webhooks SET signing_secret=:sec, updated_at=NOW() WHERE id=:id AND workspace_slug=:s"), {"sec": new_sec, "id": webhook_id, "s": slug})
    await db.commit()
    await _record_audit(db, slug, actor_email, actor_role, "webhook.secret_rotated", "webhook", webhook_id, {"masked": _mask_secret(new_sec)}, request)
    row = (await db.execute(text("SELECT * FROM workspace_webhooks WHERE id = :id"), {"id": webhook_id})).mappings().first()
    return {"ok": True, "webhook": _serialize_webhook(dict(row), plain_secret=new_sec)}


@router.delete("/webhooks/{webhook_id}")
async def delete_webhook(
    webhook_id: str,
    request: Request,
    auth: AuthContext = Depends(require_roles(WORKSPACE_ADMIN_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    slug, actor_email, actor_role = await _resolve_isolated_workspace(db, auth, request)
    await _ensure_tables(db)
    ex = (await db.execute(text("SELECT id, name FROM workspace_webhooks WHERE id = :id AND workspace_slug = :s"), {"id": webhook_id, "s": slug})).mappings().first()
    if not ex:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Webhook not found.")
    await db.execute(text("DELETE FROM workspace_webhooks WHERE id = :id AND workspace_slug = :s"), {"id": webhook_id, "s": slug})
    await db.commit()
    await _record_audit(db, slug, actor_email, actor_role, "webhook.deleted", "webhook", webhook_id, {"name": ex["name"]}, request)
    return {"ok": True, "deletedId": webhook_id}


@router.post("/webhooks/{webhook_id}/test")
async def test_webhook(
    webhook_id: str,
    request: Request,
    auth: AuthContext = Depends(require_roles(WORKSPACE_ADMIN_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    slug, actor_email, actor_role = await _resolve_isolated_workspace(db, auth, request)
    await _ensure_tables(db)
    wh = (await db.execute(text("SELECT * FROM workspace_webhooks WHERE id = :id AND workspace_slug = :s"), {"id": webhook_id, "s": slug})).mappings().first()
    if not wh:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Webhook not found.")
    delivery_id = f"dlv_{uuid.uuid4().hex[:16]}"
    row_id = f"wdr_{uuid.uuid4().hex[:14]}"
    payload = {"id": delivery_id, "event": "webhook.test", "workspace": slug, "timestamp": datetime.now(timezone.utc).isoformat(), "test": True, "data": {"webhookId": webhook_id, "webhookName": wh["name"]}}
    code, latency, err_msg, ok_flag = _dispatch_signed_webhook(wh["target_url"], wh["signing_secret"], "webhook.test", payload, delivery_id)
    st = "delivered" if ok_flag else "failed"
    await db.execute(
        text(
            """
            INSERT INTO workspace_webhook_deliveries (
                id, delivery_id, webhook_id, workspace_slug, event_type, payload_json,
                response_status, latency_ms, error_message, attempt_count, status
            ) VALUES (:id, :did, :wid, :s, 'webhook.test', :p, :code, :lat, :err, 1, :st)
            """
        ),
        {"id": row_id, "did": delivery_id, "wid": webhook_id, "s": slug, "p": json.dumps(payload), "code": code, "lat": latency, "err": err_msg, "st": st},
    )
    await db.execute(
        text("UPDATE workspace_webhooks SET last_status_code=:code, last_latency_ms=:lat, last_error=:err, last_triggered_at=NOW(), updated_at=NOW() WHERE id=:wid AND workspace_slug=:s"),
        {"code": code, "lat": latency, "err": err_msg, "wid": webhook_id, "s": slug},
    )
    await db.commit()
    await _record_audit(db, slug, actor_email, actor_role, "webhook.tested", "webhook", webhook_id, {"deliveryId": delivery_id, "status": st}, request)
    row = (await db.execute(text("SELECT * FROM workspace_webhook_deliveries WHERE id = :id"), {"id": row_id})).mappings().first()
    return {"ok": True, "delivered": ok_flag, "delivery": _serialize_delivery(dict(row))}


@router.post("/webhooks/{webhook_id}/deliveries/{delivery_id}/retry")
async def retry_delivery(
    webhook_id: str,
    delivery_id: str,
    request: Request,
    auth: AuthContext = Depends(require_roles(WORKSPACE_ADMIN_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    slug, actor_email, actor_role = await _resolve_isolated_workspace(db, auth, request)
    await _ensure_tables(db)
    wh = (await db.execute(text("SELECT * FROM workspace_webhooks WHERE id = :id AND workspace_slug = :s"), {"id": webhook_id, "s": slug})).mappings().first()
    if not wh:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Webhook not found.")
    prev = (await db.execute(text("SELECT * FROM workspace_webhook_deliveries WHERE (delivery_id=:did OR id=:did) AND webhook_id=:wid AND workspace_slug=:s ORDER BY created_at DESC LIMIT 1"), {"did": delivery_id, "wid": webhook_id, "s": slug})).mappings().first()
    if not prev:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Delivery not found.")
    payload = json.loads(str(prev.get("payload_json") or "{}"))
    orig_did = str(prev["delivery_id"])
    next_attempt = int(prev.get("attempt_count") or 1) + 1
    code, latency, err_msg, ok_flag = _dispatch_signed_webhook(wh["target_url"], wh["signing_secret"], str(prev["event_type"]), payload, orig_did)
    st = "delivered" if ok_flag else "failed"
    row_id = f"wdr_{uuid.uuid4().hex[:14]}"
    await db.execute(
        text(
            """
            INSERT INTO workspace_webhook_deliveries (
                id, delivery_id, webhook_id, workspace_slug, event_type, payload_json,
                response_status, latency_ms, error_message, attempt_count, status
            ) VALUES (:id, :did, :wid, :s, :ev, :p, :code, :lat, :err, :att, :st)
            """
        ),
        {"id": row_id, "did": orig_did, "wid": webhook_id, "s": slug, "ev": prev["event_type"], "p": json.dumps(payload), "code": code, "lat": latency, "err": err_msg, "att": next_attempt, "st": st},
    )
    await db.commit()
    await _record_audit(db, slug, actor_email, actor_role, "webhook.retried", "webhook", webhook_id, {"deliveryId": orig_did, "attempt": next_attempt}, request)
    row = (await db.execute(text("SELECT * FROM workspace_webhook_deliveries WHERE id = :id"), {"id": row_id})).mappings().first()
    return {"ok": True, "delivered": ok_flag, "delivery": _serialize_delivery(dict(row))}


@router.get("/domains")
async def list_domains(
    request: Request,
    auth: AuthContext = Depends(require_roles(WORKSPACE_ADMIN_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    slug, _, _ = await _resolve_isolated_workspace(db, auth, request)
    await _ensure_tables(db)
    rows = (await db.execute(text("SELECT * FROM workspace_custom_domains WHERE workspace_slug = :s ORDER BY created_at DESC"), {"s": slug})).mappings().all()
    return {"ok": True, "workspaceSlug": slug, "primaryPlatformDomain": PRIMARY_PLATFORM_DOMAIN, "subdomain": f"{slug}.{PRIMARY_PLATFORM_DOMAIN}", "domains": [_serialize_domain(dict(r)) for r in rows]}


@router.post("/domains", status_code=201)
async def link_domain(
    request: Request,
    auth: AuthContext = Depends(require_roles(WORKSPACE_ADMIN_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    slug, actor_email, actor_role = await _resolve_isolated_workspace(db, auth, request)
    await _ensure_tables(db)
    body = await request.json()
    dom = _validate_custom_domain(str(body.get("domain") or body.get("customDomain") or ""))
    ex = (await db.execute(text("SELECT id FROM workspace_custom_domains WHERE LOWER(domain) = :d"), {"d": dom})).mappings().first()
    if ex:
        raise HTTPException(status.HTTP_409_CONFLICT, f"Domain {dom} is already linked.")
    did = f"dom_{uuid.uuid4().hex[:14]}"
    tok = f"eventledger-verify={secrets.token_hex(12)}"
    await db.execute(
        text("INSERT INTO workspace_custom_domains (id, workspace_slug, domain, verification_token, status, ssl_status) VALUES (:id, :s, :d, :t, 'PENDING_DNS', 'PENDING')"),
        {"id": did, "s": slug, "d": dom, "t": tok},
    )
    await db.commit()
    await _record_audit(db, slug, actor_email, actor_role, "domain.linked", "custom_domain", dom, {"domain": dom}, request)
    row = (await db.execute(text("SELECT * FROM workspace_custom_domains WHERE id = :id"), {"id": did})).mappings().first()
    return {"ok": True, "domain": _serialize_domain(dict(row))}


@router.post("/domains/{domain_id}/verify")
async def verify_domain(
    domain_id: str,
    request: Request,
    auth: AuthContext = Depends(require_roles(WORKSPACE_ADMIN_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    slug, actor_email, actor_role = await _resolve_isolated_workspace(db, auth, request)
    await _ensure_tables(db)
    row = (await db.execute(text("SELECT * FROM workspace_custom_domains WHERE id = :id AND workspace_slug = :s"), {"id": domain_id, "s": slug})).mappings().first()
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Custom domain not found.")
    dom = str(row["domain"])
    tok = str(row["verification_token"])
    resolved_ips: list[str] = []
    txt_ok = False
    try:
        infos = socket.getaddrinfo(dom, 443, proto=socket.IPPROTO_TCP)
        resolved_ips = sorted({str(i[4][0]) for i in infos})
    except Exception:
        resolved_ips = []
    try:
        proc = subprocess.run(["dig", "+short", "TXT", f"_eventledger-verify.{dom}"], capture_output=True, text=True, timeout=4, check=False)
        txt_ok = tok in (proc.stdout or "")
    except Exception:
        txt_ok = False
    verified = bool(resolved_ips or txt_ok)
    next_st = "VERIFIED" if verified else "PENDING_DNS"
    next_ssl = "SSL_PENDING" if verified else "PENDING"
    note = (
        f"DNS verified for {dom} ({', '.join(resolved_ips[:2]) or 'TXT matched'}). SSL pending manual Nginx/Certbot reload."
        if verified
        else f"Pending DNS propagation for {dom}. Point CNAME to {PRIMARY_PLATFORM_DOMAIN} or add TXT record."
    )
    await db.execute(
        text("UPDATE workspace_custom_domains SET status=:st, ssl_status=:ssl, last_checked_at=NOW(), verified_at=CASE WHEN :v THEN NOW() ELSE verified_at END, last_error=:err, updated_at=NOW() WHERE id=:id AND workspace_slug=:s"),
        {"st": next_st, "ssl": next_ssl, "v": verified, "err": "" if verified else note, "id": domain_id, "s": slug},
    )
    await db.commit()
    await _record_audit(db, slug, actor_email, actor_role, "domain.verified", "custom_domain", dom, {"status": next_st}, request)
    updated = (await db.execute(text("SELECT * FROM workspace_custom_domains WHERE id = :id"), {"id": domain_id})).mappings().first()
    return {"ok": True, "verified": verified, "note": note, "domain": _serialize_domain(dict(updated))}


@router.delete("/domains/{domain_id}")
async def unlink_domain(
    domain_id: str,
    request: Request,
    auth: AuthContext = Depends(require_roles(WORKSPACE_ADMIN_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    slug, actor_email, actor_role = await _resolve_isolated_workspace(db, auth, request)
    await _ensure_tables(db)
    row = (await db.execute(text("SELECT id, domain FROM workspace_custom_domains WHERE id = :id AND workspace_slug = :s"), {"id": domain_id, "s": slug})).mappings().first()
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Custom domain not found.")
    dom = str(row["domain"]).lower()
    if dom == PRIMARY_PLATFORM_DOMAIN or dom.endswith(f".{PRIMARY_PLATFORM_DOMAIN}"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Cannot unlink primary platform domain ({dom}).")
    await db.execute(text("DELETE FROM workspace_custom_domains WHERE id = :id AND workspace_slug = :s"), {"id": domain_id, "s": slug})
    await db.commit()
    await _record_audit(db, slug, actor_email, actor_role, "domain.unlinked", "custom_domain", dom, {"domain": dom}, request)
    return {"ok": True, "unlinkedId": domain_id, "unlinkedDomain": dom}


@router.get("/audit-logs")
async def list_audit_logs(
    request: Request,
    limit: int = 40,
    auth: AuthContext = Depends(require_roles(WORKSPACE_ADMIN_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    slug, _, _ = await _resolve_isolated_workspace(db, auth, request)
    await _ensure_tables(db)
    lim = max(1, min(int(limit or 40), 100))
    rows = (await db.execute(text("SELECT * FROM workspace_governance_audit_logs WHERE workspace_slug = :s ORDER BY created_at DESC LIMIT :lim"), {"s": slug, "lim": lim})).mappings().all()
    return {
        "ok": True,
        "workspaceSlug": slug,
        "logs": [
            {
                "id": r["id"],
                "actorEmail": r["actor_email"],
                "actorRole": r["actor_role"],
                "action": r["action"],
                "resourceType": r["resource_type"],
                "resourceId": r["resource_id"],
                "createdAt": r["created_at"].isoformat() if r.get("created_at") else None,
            }
            for r in rows
        ],
    }

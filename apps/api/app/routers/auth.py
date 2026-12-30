from datetime import datetime, timedelta, timezone
import re
from typing import Literal, Optional
import uuid as _uuid

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db
from app.core.validators import validate_email_strict, validate_strict_phone
from app.core.security import (
    AuthContext,
    bearer_scheme,
    check_auth_rate_limit,
    check_endpoint_rate_limit,
    clear_auth_failures,
    create_access_token,
    derive_portal_realm,
    extract_client_ip,
    get_current_auth,
    hash_password,
    issue_otp_code_async,
    record_auth_failure,
    resolve_effective_permissions,
    revoke_access_token_async,
    revoke_user_tokens_async,
    verify_otp_code_async,
    verify_password,
)
from app.core.tenant_middleware import resolve_active_tenant_by_slug
from app.models.base import utcnow
from app.models.events import AuditLog
from app.models.tenant import Tenant
from app.models.users import ClientCategory, ClientProfile, StaffProfile, User, UserType
from app.services.comms_service import CommsService, normalize_e164_phone

auth_router = APIRouter(prefix="/api/v1/auth", tags=["Authentication & 2FA OTP"])

_OTP_RESEND_COOLDOWNS: dict[str, datetime] = {}
_OTP_IDEMPOTENCY_CACHE: dict[str, tuple[datetime, dict]] = {}
OTP_RESEND_COOLDOWN_SECONDS = 15


def clear_otp_cooldowns() -> None:
    _OTP_RESEND_COOLDOWNS.clear()
    _OTP_IDEMPOTENCY_CACHE.clear()


class LoginBody(BaseModel):
    identifier: str
    password: str
    tenant_slug: Optional[str] = None


class OtpRequestBody(BaseModel):
    identifier: str
    password: Optional[str] = None
    tenant_slug: Optional[str] = None
    purpose: Optional[str] = "PASSWORD_RESET"


class Toggle2faBody(BaseModel):
    enabled: bool
    current_password: Optional[str] = None


class ChangePasswordBody(BaseModel):
    current_password: str
    new_password: str = Field(..., min_length=8)


_SCREENSHOT_NAME_RE = re.compile(r"^(?:/)?Screenshot(?:\s+|%20|_)\d{4}-\d{2}", re.I)


def sanitize_avatar_url(raw: Optional[str]) -> Optional[str]:
    if raw is None:
        return None
    val = raw.strip()
    if not val:
        return ""
    lower = val.lower()
    base = lower.split("?", 1)[0].split("#", 1)[0]
    if (
        _SCREENSHOT_NAME_RE.match(val)
        or lower.startswith("javascript:")
        or lower.startswith("data:")
        or base.endswith(".svg")
    ):
        raise HTTPException(status_code=400, detail="Invalid or unsafe avatar URL")
    if not (val.startswith("/media/") or val.startswith("/uploads/") or val.startswith("https://")):
        raise HTTPException(status_code=400, detail="Avatar URL must start with /media/, /uploads/, or https://")
    return val


class UpdateMyProfileBody(BaseModel):
    full_name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    preferred_lang: Optional[Literal["ar", "en"]] = None
    avatar_url: Optional[str] = Field(default=None, max_length=512)
    is_2fa_enabled: Optional[bool] = None

    @field_validator("full_name")
    @classmethod
    def _clean_me_full_name(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        s = v.strip()
        if len(s) < 2 or len(s) > 120:
            raise ValueError("الاسم الكامل يجب أن يكون بين 2 و 120 حرفاً | Full name must be 2–120 characters")
        return s


class ClientRegisterBody(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=120)
    phone: str = Field(..., min_length=7, max_length=32)
    email: Optional[str] = Field(default=None, max_length=160)
    password: str = Field(..., min_length=8, max_length=128)
    client_category: ClientCategory = ClientCategory.INDIVIDUAL_B2C
    company_name: Optional[str] = Field(default=None, max_length=120)
    tax_id: Optional[str] = Field(default=None, max_length=60)
    national_id_or_cr: Optional[str] = Field(default=None, max_length=60)
    tenant_slug: Optional[str] = Field(default=None, max_length=40)

    @field_validator("full_name")
    @classmethod
    def _clean_full_name(cls, v: str) -> str:
        s = v.strip()
        if len(s) < 2 or len(s) > 120:
            raise ValueError("الاسم الكامل يجب أن يكون بين 2 و 120 حرفاً | Full name must be 2–120 characters")
        return s

    @field_validator("phone")
    @classmethod
    def _check_phone(cls, v: str) -> str:
        return validate_strict_phone(v)

    @field_validator("email")
    @classmethod
    def _check_email(cls, v: Optional[str]) -> Optional[str]:
        return validate_email_strict(v)


class ResetPasswordBody(BaseModel):
    identifier: str
    otp_code: str
    new_password: str = Field(..., min_length=8)
    tenant_slug: Optional[str] = None


class OtpLoginBody(BaseModel):
    identifier: str
    otp_code: str
    tenant_slug: Optional[str] = None


def _serialize_user(
    user: User,
    staff_role=None,
    tenant_slug: Optional[str] = None,
    custom_role_title: Optional[str] = None,
    permissions: Optional[dict] = None,
) -> dict:
    return {
        "id": str(user.id),
        "tenant_id": str(user.tenant_id) if user.tenant_id else None,
        "tenant_slug": tenant_slug,
        "full_name": user.full_name,
        "avatar_url": getattr(user, "avatar_url", None),
        "email": user.email,
        "phone": user.phone,
        "user_type": user.user_type.value,
        "realm": derive_portal_realm(user.user_type),
        "staff_role": staff_role.value if staff_role else None,
        "custom_role_title": custom_role_title,
        "permissions": permissions,
        "preferred_lang": user.preferred_lang,
        "is_2fa_enabled": user.is_2fa_enabled,
        "phone_verified": bool(user.phone_verified),
        "last_login_at": user.last_login_at.isoformat() if user.last_login_at else None,
    }


async def _get_user_tenant_slug(db: AsyncSession, user: User, request: Request) -> Optional[str]:
    req_tenant = getattr(request.state, "tenant", None)
    if req_tenant and user.tenant_id == req_tenant.id:
        return req_tenant.slug
    if user.tenant_id:
        return (await db.execute(select(Tenant.slug).where(Tenant.id == user.tenant_id))).scalar_one_or_none()
    return None


async def _resolve_target_tenant(db: AsyncSession, request: Request, body_slug: Optional[str]) -> Optional[Tenant]:
    if body_slug and body_slug.strip():
        return await resolve_active_tenant_by_slug(db, body_slug)
    return getattr(request.state, "tenant", None)


def _build_ident_filter(identifier: str):
    clean = identifier.strip()
    phone_candidates = {clean}
    norm_e164, norm_digits = normalize_e164_phone(clean)
    if norm_e164 and norm_digits:
        phone_candidates.add(norm_e164)
        phone_candidates.add(norm_digits)
        if norm_digits.startswith("967") and len(norm_digits) == 12:
            phone_candidates.add(f"0{norm_digits[3:]}")
            phone_candidates.add(norm_digits[3:])
            phone_candidates.add(f"00{norm_digits}")
    return or_(User.phone.in_(list(phone_candidates)), func.lower(User.email) == clean.lower())


async def _find_root_tenant_users(db: AsyncSession, identifier: str) -> list[tuple[User, Tenant]]:
    ident_filter = _build_ident_filter(identifier)
    rows = (
        await db.execute(
            select(User, Tenant)
            .join(Tenant, User.tenant_id == Tenant.id)
            .where(
                ident_filter,
                User.is_active == True,  # noqa: E712
                Tenant.is_active == True,  # noqa: E712
            )
            .order_by(User.last_login_at.desc().nullslast(), User.created_at.desc())
        )
    ).all()
    return list(rows)


async def _list_user_workspaces(db: AsyncSession, identifier: str) -> list[dict]:
    clean = identifier.strip()
    rows = (
        await db.execute(
            select(User, Tenant)
            .join(Tenant, User.tenant_id == Tenant.id)
            .where(
                or_(User.phone == clean, func.lower(User.email) == clean.lower()),
                User.is_active == True,  # noqa: E712
                Tenant.is_active == True,  # noqa: E712
            )
            .order_by(User.last_login_at.desc().nullslast(), User.created_at.desc())
        )
    ).all()
    return [
        {
            "tenant_id": str(t.id),
            "tenant_slug": t.slug,
            "tenant_name": t.name,
            "user_type": u.user_type.value,
        }
        for u, t in rows
    ]


async def _find_user(
    db: AsyncSession,
    identifier: str,
    tenant: Optional[Tenant],
    password: Optional[str] = None,
    allow_cross_tenant_client_provision: bool = False,
) -> Optional[User]:
    ident_filter = _build_ident_filter(identifier)

    if tenant:
        local_user = (
            await db.execute(
                select(User).where(
                    User.tenant_id == tenant.id,
                    ident_filter,
                    User.is_active == True,  # noqa: E712
                )
            )
        ).scalars().first()
        if local_user:
            return local_user

        sa_user = (
            await db.execute(
                select(User).where(
                    User.tenant_id.is_(None),
                    User.user_type == UserType.SUPER_ADMIN,
                    ident_filter,
                    User.is_active == True,  # noqa: E712
                )
            )
        ).scalars().first()
        return sa_user

    # Platform root lookup (no tenant resolved): check SUPER_ADMIN first
    sa_user = (
        await db.execute(
            select(User).where(
                User.tenant_id.is_(None),
                User.user_type == UserType.SUPER_ADMIN,
                ident_filter,
                User.is_active == True,  # noqa: E712
            )
        )
    ).scalars().first()
    if sa_user:
        return sa_user

    pairs = await _find_root_tenant_users(db, identifier)
    if not pairs:
        return None
    if len(pairs) > 1:
        raise HTTPException(
            status_code=409,
            detail="Multiple workspaces match this identifier; please specify tenant_slug",
        )
    return pairs[0][0]


async def _staff_meta(db: AsyncSession, user: User) -> tuple[Optional[object], Optional[str], Optional[dict]]:
    if user.user_type == UserType.INTERNAL_STAFF:
        sp = (await db.execute(select(StaffProfile).where(StaffProfile.user_id == user.id))).scalar_one_or_none()
        if sp:
            return sp.role, sp.custom_role_title, resolve_effective_permissions(sp.role, sp.permissions_json)
    return None, None, None


def _auth_rate_key(request: Request, identifier: str) -> str:
    host = extract_client_ip(request)
    return f"{host}:{identifier.strip().lower()}"


async def _verify_user_otp(
    user: Optional[User],
    raw_identifier: str,
    otp_code: str,
    *,
    otp_scope: str,
    tenant_scope: Optional[str] = None,
) -> bool:
    candidates: list[str] = []
    if user is not None:
        candidates.append(str(user.id))
        if user.phone:
            candidates.append(user.phone)
        if user.email:
            candidates.append(user.email)
    candidates.append(raw_identifier)
    norm_e164, norm_digits = normalize_e164_phone(raw_identifier)
    if norm_e164:
        candidates.append(norm_e164)
    if norm_digits:
        candidates.append(norm_digits)

    scopes: list[str] = [otp_scope]
    if tenant_scope and tenant_scope not in scopes:
        scopes.append(tenant_scope)
    if (user is None or user.user_type == UserType.SUPER_ADMIN) and "global" not in scopes:
        scopes.append("global")

    seen: set[tuple[str, str]] = set()
    for sc in scopes:
        for ident in candidates:
            key = (sc, ident.strip().lower())
            if not ident.strip() or key in seen:
                continue
            seen.add(key)
            if await verify_otp_code_async(ident, otp_code, tenant_scope=sc):
                return True
    return False


@auth_router.post("/login")
async def password_login(body: LoginBody, request: Request, db: AsyncSession = Depends(get_db)):
    rate_key = _auth_rate_key(request, body.identifier)
    check_auth_rate_limit(rate_key)
    tenant = await _resolve_target_tenant(db, request, body.tenant_slug)
    if body.tenant_slug and body.tenant_slug.strip() and not tenant:
        record_auth_failure(rate_key)
        raise HTTPException(status_code=401, detail="Invalid credentials")

    user: Optional[User] = None
    matched_tenant: Optional[Tenant] = tenant
    if tenant is not None:
        user = await _find_user(db, body.identifier, tenant, password=body.password)
    else:
        ident_filter = _build_ident_filter(body.identifier)
        sa_user = (
            await db.execute(
                select(User).where(
                    User.tenant_id.is_(None),
                    User.user_type == UserType.SUPER_ADMIN,
                    ident_filter,
                    User.is_active == True,  # noqa: E712
                )
            )
        ).scalars().first()
        if sa_user:
            user = sa_user
            matched_tenant = None
        else:
            pairs = await _find_root_tenant_users(db, body.identifier)
            verified_pairs = [(u, t) for u, t in pairs if verify_password(body.password, u.password_hash)]
            if not verified_pairs:
                record_auth_failure(rate_key)
                raise HTTPException(status_code=401, detail="Invalid credentials")
            if len(verified_pairs) > 1:
                clear_auth_failures(rate_key)
                return {
                    "status": "WORKSPACE_SELECTION_REQUIRED",
                    "access_token": None,
                    "token_type": "bearer",
                    "user": None,
                    "workspaces": [
                        {
                            "tenant_id": str(t.id),
                            "tenant_slug": t.slug,
                            "tenant_name": t.name,
                            "user_type": u.user_type.value,
                        }
                        for u, t in verified_pairs
                    ],
                }
            user, matched_tenant = verified_pairs[0]

    if not user or not verify_password(body.password, user.password_hash):
        record_auth_failure(rate_key)
        raise HTTPException(status_code=401, detail="Invalid credentials")
    clear_auth_failures(rate_key)

    is_super = user.user_type == UserType.SUPER_ADMIN
    eff_tenant = (
        None
        if is_super
        else (
            matched_tenant
            if (matched_tenant and matched_tenant.id == user.tenant_id)
            else (
                (await db.execute(select(Tenant).where(Tenant.id == user.tenant_id))).scalar_one_or_none()
                if user.tenant_id
                else None
            )
        )
    )
    otp_scope = "global" if is_super else (str(eff_tenant.id) if eff_tenant else str(user.tenant_id or "global"))
    if user.is_2fa_enabled:
        otp_code, challenge_id = await issue_otp_code_async(str(user.id), tenant_scope=otp_scope)
        otp_dispatch = await CommsService.send_auth_otp_message(
            db,
            user,
            otp_code,
            purpose="AUTH_2FA_OTP",
            tenant=eff_tenant,
            locale=user.preferred_lang or ("en" if is_super else "ar"),
        )
        await db.commit()
        resp = {
            "status": "OTP_REQUIRED",
            "challenge_id": challenge_id,
            "expires_in_seconds": 300,
            "otp_channel": otp_dispatch["delivery_channel"],
            "delivery_status": otp_dispatch["delivery_status"],
            "masked_phone": otp_dispatch["masked_phone"],
            "masked_destination": otp_dispatch["masked_destination"],
            "scope": otp_dispatch["scope"],
            "resend_cooldown_seconds": OTP_RESEND_COOLDOWN_SECONDS,
        }
        if settings.allow_debug_otp:
            resp["dev_otp"] = otp_code
        return resp

    user.last_login_at = utcnow()
    staff_role, custom_role_title, perms = await _staff_meta(db, user)
    await db.commit()

    effective_tid = None if is_super else (eff_tenant.id if eff_tenant else user.tenant_id)
    t_slug = None if is_super else (eff_tenant.slug if eff_tenant else await _get_user_tenant_slug(db, user, request))
    token = create_access_token(user.id, effective_tid, user.user_type, staff_role)
    workspaces = await _list_user_workspaces(db, user.email or user.phone or body.identifier)
    return {
        "status": "OK",
        "access_token": token,
        "token_type": "bearer",
        "user": _serialize_user(user, staff_role, t_slug, custom_role_title, perms),
        "workspaces": workspaces,
    }


@auth_router.post("/otp-request")
async def request_otp(body: OtpRequestBody, request: Request, db: AsyncSession = Depends(get_db)):
    check_endpoint_rate_limit(request, "auth.otp_request", max_requests=25, window_seconds=60)
    idem_key = (request.headers.get("X-Idempotency-Key") or "").strip()
    now = datetime.now(timezone.utc)
    for k in [key for key, (exp_at, _) in _OTP_IDEMPOTENCY_CACHE.items() if exp_at <= now]:
        _OTP_IDEMPOTENCY_CACHE.pop(k, None)
    purpose_key = "AUTH_2FA_OTP" if (body.purpose or "").strip().upper() in ("2FA", "AUTH_2FA_OTP") else "AUTH_PASSWORD_RESET"
    scoped_idem_key = (
        f"{extract_client_ip(request)}:{(body.tenant_slug or '').strip().lower()}:{(body.identifier or '').strip().lower()}:{purpose_key}:{idem_key}"
        if idem_key
        else ""
    )
    if scoped_idem_key and scoped_idem_key in _OTP_IDEMPOTENCY_CACHE:
        _, cached = _OTP_IDEMPOTENCY_CACHE[scoped_idem_key]
        return dict(cached)
    tenant = await _resolve_target_tenant(db, request, body.tenant_slug)
    user = await _find_user(db, body.identifier, tenant, password=body.password)
    if not user:
        raise HTTPException(status_code=404, detail="Account not found")
    if purpose_key == "AUTH_2FA_OTP":
        if not body.password or not verify_password(body.password, user.password_hash):
            raise HTTPException(status_code=401, detail="Invalid credentials")
    elif body.password and not verify_password(body.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Invalid credentials")

    is_super = user.user_type == UserType.SUPER_ADMIN
    eff_tenant = (
        None
        if is_super
        else (
            tenant
            if (tenant and tenant.id == user.tenant_id)
            else (
                (await db.execute(select(Tenant).where(Tenant.id == user.tenant_id))).scalar_one_or_none()
                if user.tenant_id
                else None
            )
        )
    )
    otp_scope = "global" if is_super else (str(eff_tenant.id) if eff_tenant else str(user.tenant_id or "global"))
    cd_key = f"{otp_scope}:{user.id}:{purpose_key}"
    cd_until = _OTP_RESEND_COOLDOWNS.get(cd_key)
    if cd_until and now < cd_until:
        wait_sec = max(1, int((cd_until - now).total_seconds()))
        raise HTTPException(
            status_code=429,
            detail=f"Please wait {wait_sec}s before requesting another OTP code.",
        )

    otp_code, challenge_id = await issue_otp_code_async(str(user.id), tenant_scope=otp_scope)
    otp_dispatch = await CommsService.send_auth_otp_message(
        db,
        user,
        otp_code,
        purpose=purpose_key,
        tenant=eff_tenant,
        locale=user.preferred_lang or ("en" if is_super else "ar"),
    )
    await db.commit()
    _OTP_RESEND_COOLDOWNS[cd_key] = now + timedelta(seconds=OTP_RESEND_COOLDOWN_SECONDS)
    resp = {
        "status": "OTP_SENT",
        "challenge_id": challenge_id,
        "expires_in_seconds": 300,
        "otp_channel": otp_dispatch["delivery_channel"],
        "delivery_status": otp_dispatch["delivery_status"],
        "masked_phone": otp_dispatch["masked_phone"],
        "masked_destination": otp_dispatch["masked_destination"],
        "scope": otp_dispatch["scope"],
        "resend_cooldown_seconds": OTP_RESEND_COOLDOWN_SECONDS,
    }
    if settings.allow_debug_otp:
        resp["dev_otp"] = otp_code
    if scoped_idem_key:
        cached_resp = dict(resp)
        cached_resp.pop("dev_otp", None)
        _OTP_IDEMPOTENCY_CACHE[scoped_idem_key] = (now + timedelta(seconds=300), cached_resp)
    return resp


@auth_router.post("/otp-login")
async def otp_login(body: OtpLoginBody, request: Request, db: AsyncSession = Depends(get_db)):
    rate_key = _auth_rate_key(request, f"otp:{body.identifier}")
    check_auth_rate_limit(rate_key)
    tenant = await _resolve_target_tenant(db, request, body.tenant_slug)
    user = await _find_user(db, body.identifier, tenant)
    if not user:
        record_auth_failure(rate_key)
        raise HTTPException(status_code=401, detail="Invalid or expired OTP code")

    is_super = user.user_type == UserType.SUPER_ADMIN
    eff_tenant = (
        None
        if is_super
        else (
            tenant
            if (tenant and tenant.id == user.tenant_id)
            else (
                (await db.execute(select(Tenant).where(Tenant.id == user.tenant_id))).scalar_one_or_none()
                if user.tenant_id
                else None
            )
        )
    )
    otp_scope = "global" if is_super else (str(eff_tenant.id) if eff_tenant else str(user.tenant_id or "global"))
    if not await _verify_user_otp(
        user,
        body.identifier,
        body.otp_code,
        otp_scope=otp_scope,
        tenant_scope=str(user.tenant_id) if (not is_super and user.tenant_id) else None,
    ):
        record_auth_failure(rate_key)
        raise HTTPException(status_code=401, detail="Invalid or expired OTP code")
    clear_auth_failures(rate_key)

    user.phone_verified = True
    user.last_login_at = utcnow()
    staff_role, custom_role_title, perms = await _staff_meta(db, user)
    await db.commit()

    effective_tid = None if is_super else (eff_tenant.id if eff_tenant else user.tenant_id)
    t_slug = None if is_super else (eff_tenant.slug if eff_tenant else await _get_user_tenant_slug(db, user, request))
    token = create_access_token(user.id, effective_tid, user.user_type, staff_role)
    workspaces = await _list_user_workspaces(db, user.email or user.phone or body.identifier)
    return {
        "status": "OK",
        "access_token": token,
        "token_type": "bearer",
        "user": _serialize_user(user, staff_role, t_slug, custom_role_title, perms),
        "workspaces": workspaces,
    }


@auth_router.post("/register-client")
async def register_client(body: ClientRegisterBody, request: Request, db: AsyncSession = Depends(get_db)):
    check_endpoint_rate_limit(request, "auth.register_client", max_requests=15, window_seconds=300)
    tenant = await _resolve_target_tenant(db, request, body.tenant_slug)
    if not tenant:
        raise HTTPException(status_code=400, detail="Tenant context required")

    phone = normalize_e164_phone(body.phone)[0] or body.phone.strip()
    email = body.email.strip().lower() if body.email else None
    if (
        await db.execute(select(User.id).where(User.tenant_id == tenant.id, User.phone == phone))
    ).scalar_one_or_none():
        raise HTTPException(status_code=409, detail="Phone number is already registered in this workspace")
    if email and (
        await db.execute(select(User.id).where(User.tenant_id == tenant.id, User.email == email))
    ).scalar_one_or_none():
        raise HTTPException(status_code=409, detail="Email is already registered in this workspace")

    user = User(
        tenant_id=tenant.id,
        user_type=UserType.CLIENT_PRIMARY,
        email=email,
        phone=phone,
        password_hash=hash_password(body.password),
        full_name=body.full_name.strip(),
        preferred_lang="ar",
        last_login_at=utcnow(),
    )
    db.add(user)
    await db.flush()
    db.add(
        ClientProfile(
            user_id=user.id,
            client_category=body.client_category,
            company_name=body.company_name.strip() if body.company_name else None,
            tax_id=body.tax_id.strip() if body.tax_id else None,
            national_id_or_cr=body.national_id_or_cr.strip() if body.national_id_or_cr else None,
        )
    )
    await db.flush()
    await CommsService.send_client_welcome(db, tenant, user, locale=user.preferred_lang or "ar")
    await db.commit()
    token = create_access_token(user.id, tenant.id, user.user_type, None)
    return {
        "status": "OK",
        "access_token": token,
        "token_type": "bearer",
        "user": _serialize_user(user, None, tenant.slug),
    }


@auth_router.post("/reset-password")
async def reset_password(body: ResetPasswordBody, request: Request, db: AsyncSession = Depends(get_db)):
    rate_key = _auth_rate_key(request, f"reset:{body.identifier}")
    check_auth_rate_limit(rate_key)
    tenant = await _resolve_target_tenant(db, request, body.tenant_slug)
    user = await _find_user(db, body.identifier, tenant)
    is_super = bool(user and user.user_type == UserType.SUPER_ADMIN)
    otp_scope = (
        "global"
        if (is_super or user is None)
        else (str(user.tenant_id) if user.tenant_id else (str(tenant.id) if tenant else "global"))
    )
    if not await _verify_user_otp(
        user,
        body.identifier,
        body.otp_code,
        otp_scope=otp_scope,
        tenant_scope=str(user.tenant_id) if (user and not is_super and user.tenant_id) else None,
    ):
        record_auth_failure(rate_key)
        raise HTTPException(status_code=401, detail="Invalid or expired OTP code")
    clear_auth_failures(rate_key)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    user.password_hash = hash_password(body.new_password)
    user.phone_verified = True
    await revoke_user_tokens_async(user.id)
    eff_tenant_id = None if is_super else user.tenant_id
    await CommsService.notify_and_whatsapp(
        db,
        eff_tenant_id,
        title="تم تغيير كلمة المرور بنجاح" if (user.preferred_lang or "ar") == "ar" else "Password Updated",
        content=(
            "تم تحديث كلمة المرور لحسابك بنجاح عبر رمز التحقق OTP."
            if (user.preferred_lang or "ar") == "ar"
            else "Your account password has been reset successfully via OTP verification."
        ),
        category="AUTH_SECURITY",
        template_key="AUTH_PASSWORD_RESET_CONFIRMED",
        recipient_user_id=user.id,
        recipient_phone=user.phone,
        recipient_email=user.email,
        send_whatsapp=bool(user.phone),
        send_email=bool(user.email),
        scope="TENANT" if eff_tenant_id else "PLATFORM",
        locale=user.preferred_lang or "ar",
    )
    await db.commit()
    return {"status": "PASSWORD_RESET"}


@auth_router.post("/2fa")
async def toggle_two_factor_auth(
    body: Toggle2faBody,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    if body.enabled:
        norm_phone, _ = normalize_e164_phone(auth.user.phone)
        if not norm_phone:
            raise HTTPException(
                status_code=400,
                detail="A valid WhatsApp phone number is required before enabling 2FA",
            )
        auth.user.phone = norm_phone
    elif auth.user.is_2fa_enabled:
        if not body.current_password or not verify_password(body.current_password, auth.user.password_hash):
            raise HTTPException(
                status_code=401,
                detail="Current password is required to disable 2FA",
            )
    auth.user.is_2fa_enabled = bool(body.enabled)
    await db.commit()
    return {"status": "UPDATED", "is_2fa_enabled": bool(auth.user.is_2fa_enabled), "phone": auth.user.phone}


@auth_router.post("/change-password")
async def change_password(
    body: ChangePasswordBody,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    user = auth.user
    if not verify_password(body.current_password, user.password_hash):
        raise HTTPException(status_code=401, detail="Current password is incorrect")
    if body.new_password == body.current_password:
        raise HTTPException(status_code=400, detail="New password must differ from current password")
    user.password_hash = hash_password(body.new_password)
    await revoke_user_tokens_async(user.id)
    await db.commit()
    return {"status": "PASSWORD_CHANGED"}


@auth_router.post("/logout")
async def logout_session(
    response: Response,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    db: AsyncSession = Depends(get_db),
):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    revoked = False
    if credentials and credentials.credentials:
        claims = await revoke_access_token_async(credentials.credentials)
        if claims:
            revoked = True
            sub = claims.get("sub")
            tid = claims.get("tenant_id")
            if sub and tid:
                try:
                    db.add(
                        AuditLog(
                            tenant_id=_uuid.UUID(str(tid)),
                            actor_id=_uuid.UUID(str(sub)),
                            action="USER_LOGGED_OUT",
                            new_value={"user_id": str(sub), "revoked_jti": claims.get("jti")},
                        )
                    )
                    await db.commit()
                except Exception:
                    await db.rollback()
    return {"status": "LOGGED_OUT", "revoked": revoked}


@auth_router.get("/me")
async def get_me(
    request: Request,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    t_slug = await _get_user_tenant_slug(db, auth.user, request)
    return _serialize_user(
        auth.user,
        auth.staff_role,
        t_slug,
        auth.custom_role_title,
        auth.permissions,
    )


@auth_router.patch("/me")
async def update_me(
    body: UpdateMyProfileBody,
    request: Request,
    auth: AuthContext = Depends(get_current_auth),
    db: AsyncSession = Depends(get_db),
):
    user = auth.user
    changed_fields: dict[str, object] = {}
    if body.full_name is not None:
        user.full_name = body.full_name
        changed_fields["full_name"] = body.full_name
    if body.preferred_lang is not None:
        user.preferred_lang = body.preferred_lang
        changed_fields["preferred_lang"] = body.preferred_lang
    if body.avatar_url is not None:
        cleaned_avatar = sanitize_avatar_url(body.avatar_url)
        user.avatar_url = cleaned_avatar or None
        changed_fields["avatar_url"] = user.avatar_url
    if body.is_2fa_enabled is not None:
        if body.is_2fa_enabled:
            norm_phone, _ = normalize_e164_phone(user.phone)
            if not norm_phone:
                raise HTTPException(
                    status_code=400,
                    detail="A valid WhatsApp phone number is required before enabling 2FA",
                )
            user.phone = norm_phone
        elif user.is_2fa_enabled:
            raise HTTPException(
                status_code=400,
                detail="Disabling 2FA requires password re-authentication via POST /auth/2fa",
            )
        user.is_2fa_enabled = bool(body.is_2fa_enabled)
        changed_fields["is_2fa_enabled"] = user.is_2fa_enabled

    if auth.tenant_id and changed_fields:
        db.add(
            AuditLog(
                tenant_id=auth.tenant_id,
                actor_id=user.id,
                action="USER_PROFILE_UPDATED",
                new_value=changed_fields,
            )
        )
    await db.commit()
    t_slug = await _get_user_tenant_slug(db, user, request)
    return {
        "status": "UPDATED",
        "user": _serialize_user(
            user,
            auth.staff_role,
            t_slug,
            auth.custom_role_title,
            auth.permissions,
        ),
    }

import hashlib
import hmac
import json
import os
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Optional

import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import PyJWTError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db
from app.models.events import Event
from app.models.users import EventDelegate, StaffProfile, StaffRole, User, UserType

import logging

bearer_scheme = HTTPBearer(auto_error=False)
_LOGGER = logging.getLogger(__name__)
_OTP_STORE: dict[str, tuple[str, datetime, str, int]] = {}
_MAX_OTP_ATTEMPTS = 5
_REVOKED_JTIS: dict[str, datetime] = {}
_USER_REVOKED_BEFORE: dict[str, float] = {}
_AUTH_FAILURES: dict[str, list[datetime]] = {}
_ENDPOINT_BUCKETS: dict[str, list[datetime]] = {}
_MAX_MEM_BUCKETS = 5000
_TRUSTED_PROXY_PEERS = frozenset({"127.0.0.1", "::1", "testclient"})
_SYNC_REDIS_CLIENT = None


def _get_sync_redis():
    global _SYNC_REDIS_CLIENT
    if settings.APP_ENV.strip().lower() == "test":
        return None
    if _SYNC_REDIS_CLIENT is not None:
        return _SYNC_REDIS_CLIENT
    try:
        import redis as sync_redis

        _SYNC_REDIS_CLIENT = sync_redis.from_url(
            settings.REDIS_URL,
            socket_connect_timeout=0.3,
            socket_timeout=0.3,
            decode_responses=True,
        )
        return _SYNC_REDIS_CLIENT
    except Exception:
        return None


def _prune_mem_buckets(bucket_map: dict[str, list[datetime]], cutoff: datetime) -> None:
    if len(bucket_map) <= _MAX_MEM_BUCKETS:
        return
    for k in list(bucket_map.keys()):
        hits = [ts for ts in bucket_map[k] if ts > cutoff]
        if hits:
            bucket_map[k] = hits
        else:
            bucket_map.pop(k, None)
    if len(bucket_map) > _MAX_MEM_BUCKETS:
        for k in list(bucket_map.keys())[: len(bucket_map) - _MAX_MEM_BUCKETS]:
            bucket_map.pop(k, None)

RBAC_MODULES = [
    "dashboard",
    "bookings",
    "catalog",
    "invoicing",
    "finance",
    "operations",
    "security",
    "clients",
    "users_rbac",
    "branding",
    "governance",
]
RBAC_ACTIONS = ["view", "create", "edit", "delete", "approve", "export"]


def _full_matrix() -> dict[str, list[str]]:
    return {m: list(RBAC_ACTIONS) for m in RBAC_MODULES}


def default_permissions_for_role(role: Optional[StaffRole]) -> dict[str, list[str]]:
    if role in (StaffRole.OWNER, StaffRole.ADMIN):
        return _full_matrix()
    if role == StaffRole.FINANCE:
        return {
            "dashboard": ["view", "export"],
            "bookings": ["view"],
            "catalog": ["view"],
            "invoicing": ["view", "create", "edit", "approve", "export"],
            "finance": ["view", "create", "edit", "approve", "export"],
            "operations": ["view"],
            "security": ["view"],
            "clients": ["view", "create", "edit"],
            "users_rbac": [],
            "branding": [],
            "governance": ["view"],
        }
    if role == StaffRole.OPS_MANAGER:
        return {
            "dashboard": ["view"],
            "bookings": ["view", "create", "edit", "approve"],
            "catalog": ["view", "create", "edit", "delete"],
            "invoicing": ["view"],
            "finance": ["view"],
            "operations": ["view", "create", "edit", "approve", "export"],
            "security": ["view", "create", "edit", "approve", "export"],
            "clients": ["view", "edit"],
            "users_rbac": ["view"],
            "branding": ["view", "edit"],
            "governance": ["view"],
        }
    if role in (StaffRole.SALES, StaffRole.SALES_MANAGER, StaffRole.SALES_REP):
        actions = ["view", "create", "edit", "approve"] if role == StaffRole.SALES_MANAGER else ["view", "create", "edit"]
        return {
            "dashboard": ["view"],
            "bookings": actions,
            "catalog": ["view"],
            "invoicing": ["view", "export"],
            "finance": [],
            "operations": ["view"],
            "security": ["view"],
            "clients": ["view", "create", "edit"],
            "users_rbac": [],
            "branding": ["view"],
            "governance": ["view"],
        }
    if role == StaffRole.SECURITY:
        return {
            "dashboard": ["view"],
            "bookings": ["view"],
            "catalog": [],
            "invoicing": [],
            "finance": [],
            "operations": ["view"],
            "security": ["view", "create", "edit", "approve", "export"],
            "clients": [],
            "users_rbac": [],
            "branding": [],
            "governance": [],
        }
    if role == StaffRole.HEAD_CHEF:
        return {
            "dashboard": ["view"],
            "bookings": ["view"],
            "catalog": ["view", "edit"],
            "invoicing": [],
            "finance": [],
            "operations": ["view", "create", "edit", "export"],
            "security": [],
            "clients": [],
            "users_rbac": [],
            "branding": [],
            "governance": [],
        }
    return {
        "dashboard": ["view"],
        "bookings": ["view"],
        "catalog": ["view"],
        "invoicing": [],
        "finance": [],
        "operations": ["view"],
        "security": ["view"],
        "clients": ["view"],
        "users_rbac": [],
        "branding": [],
        "governance": [],
    }


def resolve_effective_permissions(role: Optional[StaffRole], custom_json: Optional[dict]) -> dict[str, list[str]]:
    if role == StaffRole.OWNER:
        return _full_matrix()
    if isinstance(custom_json, dict) and custom_json:
        raw_map = custom_json.get("modules") if isinstance(custom_json.get("modules"), dict) else custom_json
        if isinstance(raw_map, dict) and raw_map:
            normalized: dict[str, list[str]] = {}
            for m in RBAC_MODULES:
                acts = raw_map.get(m)
                if isinstance(acts, list):
                    normalized[m] = [str(a) for a in acts if a in RBAC_ACTIONS]
                else:
                    normalized[m] = []
            return normalized
    return default_permissions_for_role(role)


_PBKDF2_ITERATIONS = 600_000
_PBKDF2_LEGACY_ITERATIONS = 120_000


def hash_password(raw_password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", raw_password.encode("utf-8"), salt.encode("utf-8"), _PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${_PBKDF2_ITERATIONS}${salt}${dk.hex()}"


def verify_password(raw_password: str, stored_hash: Optional[str]) -> bool:
    if not stored_hash or not stored_hash.startswith("pbkdf2_sha256$"):
        # AUD-SEC-025: Reject legacy single-pass SHA-256 hashes with default salt.
        return False
    parts = stored_hash.split("$")
    if len(parts) == 4:
        _, iters_str, salt, expected_hex = parts
        try:
            iters = int(iters_str)
            if iters < 100_000 or iters > 2_000_000:
                return False
        except ValueError:
            return False
    elif len(parts) == 3:
        # Backward compatibility for existing 120k PBKDF2 hashes
        _, salt, expected_hex = parts
        iters = _PBKDF2_LEGACY_ITERATIONS
    else:
        return False
    dk = hashlib.pbkdf2_hmac("sha256", raw_password.encode("utf-8"), salt.encode("utf-8"), iters)
    return secrets.compare_digest(dk.hex(), expected_hex)


def issue_otp_code(identifier: str, tenant_scope: str = "global") -> tuple[str, str]:
    code = f"{secrets.randbelow(900000) + 100000}"
    challenge_id = str(uuid.uuid4())
    key = f"{tenant_scope}:{identifier.strip().lower()}"
    _OTP_STORE[key] = (
        code,
        datetime.now(timezone.utc) + timedelta(minutes=5),
        challenge_id,
        0,
    )
    return code, challenge_id


def verify_otp_code(identifier: str, code: str, tenant_scope: str = "global") -> bool:
    key = f"{tenant_scope}:{identifier.strip().lower()}"
    entry = _OTP_STORE.get(key)
    if not entry and tenant_scope != "global":
        legacy_key = f"global:{identifier.strip().lower()}"
        entry = _OTP_STORE.get(legacy_key)
        if entry:
            key = legacy_key
    if not entry:
        return False
    expected_code, expires_at, challenge_id, attempts = entry
    if datetime.now(timezone.utc) > expires_at:
        _OTP_STORE.pop(key, None)
        return False
    if secrets.compare_digest(expected_code, code.strip()):
        _OTP_STORE.pop(key, None)
        return True
    attempts += 1
    if attempts >= _MAX_OTP_ATTEMPTS:
        _OTP_STORE.pop(key, None)
    else:
        _OTP_STORE[key] = (expected_code, expires_at, challenge_id, attempts)
    return False


async def issue_otp_code_async(identifier: str, tenant_scope: str = "global") -> tuple[str, str]:
    code = f"{secrets.randbelow(900000) + 100000}"
    challenge_id = str(uuid.uuid4())
    clean_id = identifier.strip().lower()
    if settings.APP_ENV != "test":
        try:
            import redis.asyncio as aioredis

            r = aioredis.from_url(settings.REDIS_URL, socket_connect_timeout=0.5, socket_timeout=0.5, decode_responses=True)
            redis_key = f"el:otp:{tenant_scope}:{clean_id}"
            await r.setex(redis_key, 300, json.dumps({"code": code, "challenge_id": challenge_id, "attempts": 0}))
            await r.aclose()
            return code, challenge_id
        except Exception:
            if settings.APP_ENV.strip().lower() == "production":
                _LOGGER.warning("Redis unavailable while issuing OTP; falling back to process memory")
    _OTP_STORE[f"{tenant_scope}:{clean_id}"] = (
        code,
        datetime.now(timezone.utc) + timedelta(minutes=5),
        challenge_id,
        0,
    )
    return code, challenge_id


async def verify_otp_code_async(identifier: str, code: str, tenant_scope: str = "global") -> bool:
    clean_id = identifier.strip().lower()
    clean_code = code.strip()
    if settings.APP_ENV != "test":
        try:
            import redis.asyncio as aioredis

            r = aioredis.from_url(settings.REDIS_URL, socket_connect_timeout=0.5, socket_timeout=0.5, decode_responses=True)
            redis_key = f"el:otp:{tenant_scope}:{clean_id}"
            raw = await r.get(redis_key)
            if not raw and tenant_scope != "global":
                redis_key = f"el:otp:global:{clean_id}"
                raw = await r.get(redis_key)
            if raw:
                data = json.loads(raw)
                expected = str(data.get("code", ""))
                attempts = int(data.get("attempts") or 0)
                ok = bool(expected) and secrets.compare_digest(expected, clean_code)
                if ok:
                    await r.delete(redis_key)
                else:
                    attempts += 1
                    if attempts >= _MAX_OTP_ATTEMPTS:
                        await r.delete(redis_key)
                    else:
                        ttl = await r.ttl(redis_key)
                        data["attempts"] = attempts
                        await r.setex(redis_key, max(1, ttl if ttl and ttl > 0 else 60), json.dumps(data))
                await r.aclose()
                return ok
            await r.aclose()
        except Exception:
            if settings.APP_ENV.strip().lower() == "production":
                _LOGGER.warning("Redis unavailable while verifying OTP; failing closed")
                return False
    return verify_otp_code(clean_id, clean_code, tenant_scope=tenant_scope)


def derive_portal_realm(user_type: UserType) -> str:
    if user_type == UserType.SUPER_ADMIN:
        return "PLATFORM"
    if user_type == UserType.INTERNAL_STAFF:
        return "STAFF"
    return "CLIENT"


def extract_client_ip(request: Request) -> str:
    peer_host = str(request.client.host)[:64] if (request.client and request.client.host) else ""
    if peer_host in _TRUSTED_PROXY_PEERS:
        real_ip = (request.headers.get("x-real-ip") or "").strip()
        if real_ip:
            return real_ip[:64]
        fwd = (request.headers.get("x-forwarded-for") or "").strip()
        if fwd:
            parts = [p.strip() for p in fwd.split(",") if p.strip()]
            if parts:
                return parts[-1][:64]
    return peer_host or "local"


def create_access_token(
    user_id: uuid.UUID,
    tenant_id: Optional[uuid.UUID],
    user_type: UserType,
    staff_role: Optional[StaffRole] = None,
) -> str:
    now = datetime.now(timezone.utc)
    expire = now + timedelta(minutes=settings.JWT_EXPIRE_MINUTES)
    payload = {
        "jti": uuid.uuid4().hex,
        "iat": int(now.timestamp()),
        "iat_ts": now.timestamp(),
        "sub": str(user_id),
        "tenant_id": str(tenant_id) if tenant_id else None,
        "user_type": user_type.value,
        "realm": derive_portal_realm(user_type),
        "staff_role": staff_role.value if staff_role else None,
        "exp": expire,
    }
    return jwt.encode(payload, settings.JWT_SECRET, algorithm=settings.JWT_ALGORITHM)


async def revoke_user_tokens_async(user_id: uuid.UUID | str) -> None:
    """Invalidate all JWTs issued before now for the given user (password reset/change)."""
    uid = str(user_id)
    now_ts = datetime.now(timezone.utc).timestamp()
    _USER_REVOKED_BEFORE[uid] = now_ts
    if settings.APP_ENV != "test":
        try:
            import redis.asyncio as aioredis

            r = aioredis.from_url(settings.REDIS_URL, socket_connect_timeout=0.3, socket_timeout=0.3, decode_responses=True)
            await r.setex(f"el:user_revoked_before:{uid}", max(3600, settings.JWT_EXPIRE_MINUTES * 60), str(now_ts))
            await r.aclose()
        except Exception:
            _LOGGER.warning("Redis unavailable while persisting user token revocation for %s", uid)


async def is_user_token_revoked_async(user_id: uuid.UUID | str, iat: Any) -> bool:
    uid = str(user_id)
    revoked_before = _USER_REVOKED_BEFORE.get(uid)
    if settings.APP_ENV != "test":
        try:
            import redis.asyncio as aioredis

            r = aioredis.from_url(settings.REDIS_URL, socket_connect_timeout=0.3, socket_timeout=0.3, decode_responses=True)
            raw = await r.get(f"el:user_revoked_before:{uid}")
            await r.aclose()
            if raw is not None:
                remote_ts = float(raw)
                revoked_before = max(revoked_before or 0.0, remote_ts)
        except Exception:
            if settings.APP_ENV.strip().lower() == "production":
                _LOGGER.error("Redis unavailable during user revocation check; failing closed")
                return True
    if revoked_before is None:
        return False
    if iat is None:
        return True
    try:
        return float(iat) < revoked_before
    except (TypeError, ValueError):
        return True


async def revoke_access_token_async(raw_token: str) -> Optional[dict]:
    try:
        claims = jwt.decode(raw_token, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM])
    except PyJWTError:
        return None
    jti = claims.get("jti")
    now = datetime.now(timezone.utc)
    for k in [key for key, exp_dt in _REVOKED_JTIS.items() if exp_dt <= now]:
        _REVOKED_JTIS.pop(k, None)
    if jti:
        jti_str = str(jti)
        exp_ts = claims.get("exp")
        if isinstance(exp_ts, (int, float)):
            exp_dt = datetime.fromtimestamp(exp_ts, tz=timezone.utc)
        else:
            exp_dt = now + timedelta(minutes=settings.JWT_EXPIRE_MINUTES)
        _REVOKED_JTIS[jti_str] = exp_dt
        ttl = max(60, int((exp_dt - now).total_seconds()))
        if settings.APP_ENV != "test":
            try:
                import redis.asyncio as aioredis

                r = aioredis.from_url(settings.REDIS_URL, socket_connect_timeout=0.3, socket_timeout=0.3, decode_responses=True)
                await r.setex(f"el:revoked:{jti_str}", ttl, "1")
                await r.aclose()
            except Exception:
                _LOGGER.warning("Redis unavailable while revoking JTI")
    return claims


async def is_jti_revoked_async(jti: Optional[str]) -> bool:
    if not jti:
        return False
    now = datetime.now(timezone.utc)
    exp_dt = _REVOKED_JTIS.get(jti)
    if exp_dt is not None:
        if exp_dt > now:
            return True
        _REVOKED_JTIS.pop(jti, None)
    if settings.APP_ENV != "test":
        try:
            import redis.asyncio as aioredis

            r = aioredis.from_url(settings.REDIS_URL, socket_connect_timeout=0.3, socket_timeout=0.3, decode_responses=True)
            hit = await r.get(f"el:revoked:{jti}")
            await r.aclose()
            if hit:
                return True
        except Exception:
            if settings.APP_ENV.strip().lower() == "production":
                _LOGGER.error("Redis unavailable during JTI revocation check; failing closed")
                return True
    return False


def check_auth_rate_limit(key: str, max_attempts: int = 15, window_seconds: int = 60) -> None:
    rc = _get_sync_redis()
    if rc is not None:
        try:
            cnt = int(rc.get(f"el:authfail:{key}") or 0)
            if cnt >= max_attempts:
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Too many failed authentication attempts. Please wait a minute and try again.",
                )
            return
        except HTTPException:
            raise
        except Exception:
            if settings.APP_ENV.strip().lower() == "production":
                _LOGGER.warning("Redis unavailable for auth rate limit; using bounded local fallback")
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(seconds=window_seconds)
    _prune_mem_buckets(_AUTH_FAILURES, cutoff)
    attempts = [ts for ts in _AUTH_FAILURES.get(key, []) if ts > cutoff]
    if attempts:
        _AUTH_FAILURES[key] = attempts
    else:
        _AUTH_FAILURES.pop(key, None)
    if len(attempts) >= max_attempts:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many failed authentication attempts. Please wait a minute and try again.",
        )


def record_auth_failure(key: str, window_seconds: int = 60) -> None:
    rc = _get_sync_redis()
    if rc is not None:
        try:
            rkey = f"el:authfail:{key}"
            cnt = rc.incr(rkey)
            if cnt == 1:
                rc.expire(rkey, max(1, window_seconds))
            return
        except Exception:
            pass
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(seconds=window_seconds)
    _prune_mem_buckets(_AUTH_FAILURES, cutoff)
    attempts = [ts for ts in _AUTH_FAILURES.get(key, []) if ts > cutoff]
    attempts.append(now)
    _AUTH_FAILURES[key] = attempts


def clear_auth_failures(key: str) -> None:
    rc = _get_sync_redis()
    if rc is not None:
        try:
            rc.delete(f"el:authfail:{key}")
        except Exception:
            pass
    _AUTH_FAILURES.pop(key, None)


def check_endpoint_rate_limit(
    request: Request,
    scope: str,
    *,
    max_requests: int = 30,
    window_seconds: int = 60,
) -> None:
    host = extract_client_ip(request)
    req_tenant = getattr(getattr(request, "state", None), "tenant", None)
    tenant_slug = (
        (getattr(req_tenant, "slug", None) or request.headers.get("x-tenant-slug") or "").strip().lower()
    )
    bucket_key = f"{scope}:{tenant_slug}:{host}" if tenant_slug else f"{scope}:{host}"
    rc = _get_sync_redis()
    if rc is not None:
        try:
            rkey = f"el:rl:{bucket_key}"
            cnt = rc.incr(rkey)
            if cnt == 1:
                rc.expire(rkey, max(1, window_seconds))
            if cnt > max_requests:
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Rate limit exceeded. Please slow down and try again shortly.",
                )
            return
        except HTTPException:
            raise
        except Exception:
            if settings.APP_ENV.strip().lower() == "production":
                _LOGGER.warning("Redis unavailable for endpoint rate limit; using bounded local fallback")
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(seconds=window_seconds)
    _prune_mem_buckets(_ENDPOINT_BUCKETS, cutoff)
    hits = [ts for ts in _ENDPOINT_BUCKETS.get(bucket_key, []) if ts > cutoff]
    if len(hits) >= max_requests:
        _ENDPOINT_BUCKETS[bucket_key] = hits
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Rate limit exceeded. Please slow down and try again shortly.",
        )
    hits.append(now)
    _ENDPOINT_BUCKETS[bucket_key] = hits


def clear_endpoint_rate_limits() -> None:
    _ENDPOINT_BUCKETS.clear()
    _USER_REVOKED_BEFORE.clear()


class AuthContext:
    def __init__(
        self,
        user: User,
        tenant_id: Optional[uuid.UUID],
        staff_role: Optional[StaffRole] = None,
        permissions: Optional[dict[str, list[str]]] = None,
        custom_role_title: Optional[str] = None,
        realm: Optional[str] = None,
    ):
        self.user = user
        self.tenant_id = tenant_id
        self.staff_role = staff_role
        self.permissions = permissions or {}
        self.custom_role_title = custom_role_title
        self.realm = realm or derive_portal_realm(user.user_type)


async def get_current_auth(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    db: AsyncSession = Depends(get_db),
) -> AuthContext:
    if not credentials or not credentials.credentials:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing Bearer token")
    try:
        claims = jwt.decode(credentials.credentials, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM])
    except PyJWTError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired token")

    token_jti = claims.get("jti")
    if token_jti and await is_jti_revoked_async(str(token_jti)):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session has been signed out")

    user_id_str = claims.get("sub")
    if not user_id_str:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Malformed token subject")

    try:
        user_uuid = uuid.UUID(user_id_str)
    except ValueError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Malformed token subject")

    user = (
        await db.execute(select(User).where(User.id == user_uuid, User.is_active == True))  # noqa: E712
    ).scalar_one_or_none()
    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User not found or inactive")

    if await is_user_token_revoked_async(user.id, claims.get("iat_ts", claims.get("iat"))):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session expired due to password reset or security change",
        )

    expected_realm = derive_portal_realm(user.user_type)
    claim_realm = claims.get("realm")
    if claim_realm and str(claim_realm).upper() != expected_realm:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Token realm mismatch")

    req_realm = (request.headers.get("x-portal-realm") or "").strip().upper()
    if req_realm and req_realm != expected_realm:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Portal realm mismatch — please re-authenticate in the target portal",
        )

    resolved_tenant = getattr(request.state, "tenant", None)
    if user.user_type != UserType.SUPER_ADMIN:
        if resolved_tenant and user.tenant_id != resolved_tenant.id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Cross-tenant access denied")
        if not resolved_tenant:
            claim_tid = claims.get("tenant_id")
            if not claim_tid or str(user.tenant_id) != str(claim_tid):
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Tenant context required")
        effective_tenant = resolved_tenant
        if effective_tenant is None and user.tenant_id:
            from app.models.tenant import SubscriptionStatus, Tenant

            effective_tenant = (
                await db.execute(select(Tenant).where(Tenant.id == user.tenant_id))
            ).scalar_one_or_none()
        if effective_tenant is not None:
            from app.core.tenant_middleware import EXEMPT_PATHS, TRIAL_EXPIRED_CODE
            from app.models.tenant import SubscriptionStatus

            if effective_tenant.subscription_status == SubscriptionStatus.TRIAL and effective_tenant.trial_ends_at:
                now_utc = datetime.now(timezone.utc).replace(tzinfo=None)
                if now_utc >= effective_tenant.trial_ends_at:
                    effective_tenant.subscription_status = SubscriptionStatus.SUSPENDED
                    effective_tenant.suspended_at = effective_tenant.suspended_at or now_utc
                    effective_tenant.suspension_reason = effective_tenant.suspension_reason or TRIAL_EXPIRED_CODE
                    await db.commit()
            path = request.url.path or ""
            if (
                (not effective_tenant.is_active or effective_tenant.subscription_status == SubscriptionStatus.SUSPENDED)
                and not any(path.startswith(prefix) for prefix in EXEMPT_PATHS)
            ):
                raise HTTPException(
                    status_code=status.HTTP_402_PAYMENT_REQUIRED,
                    detail={
                        "code": effective_tenant.suspension_reason or TRIAL_EXPIRED_CODE,
                        "message": "Account subscription is suspended or pending payment verification.",
                    },
                )

    staff_role: Optional[StaffRole] = None
    permissions: dict[str, list[str]] = {}
    custom_role_title: Optional[str] = None
    if user.user_type == UserType.INTERNAL_STAFF:
        sp = (await db.execute(select(StaffProfile).where(StaffProfile.user_id == user.id))).scalar_one_or_none()
        if sp:
            staff_role = sp.role
            custom_role_title = sp.custom_role_title
            permissions = resolve_effective_permissions(sp.role, sp.permissions_json)
    elif user.user_type == UserType.SUPER_ADMIN:
        permissions = _full_matrix()

    effective_tenant_id = resolved_tenant.id if resolved_tenant else user.tenant_id
    if (
        user.user_type == UserType.SUPER_ADMIN
        and resolved_tenant is not None
        and request.method in {"POST", "PUT", "PATCH", "DELETE"}
    ):
        try:
            from app.services.entitlement_service import log_platform_audit

            log_platform_audit(
                db,
                actor_id=user.id,
                actor_email=user.email,
                target_tenant_id=resolved_tenant.id,
                action="SUPER_ADMIN_TENANT_IMPERSONATION",
                reason=f"{request.method} {request.url.path}",
                request=request,
            )
        except Exception:
            _LOGGER.warning("Failed to record SUPER_ADMIN impersonation audit for tenant %s", resolved_tenant.id)
    return AuthContext(
        user=user,
        tenant_id=effective_tenant_id,
        staff_role=staff_role,
        permissions=permissions,
        custom_role_title=custom_role_title,
        realm=expected_realm,
    )


def ensure_client_realm(auth: AuthContext) -> None:
    if auth.user.user_type not in (UserType.CLIENT_PRIMARY, UserType.CLIENT_DELEGATE):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Client portal authentication required. Staff or platform sessions cannot act as clients.",
        )


async def get_optional_auth(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    db: AsyncSession = Depends(get_db),
) -> Optional[AuthContext]:
    if not credentials or not credentials.credentials:
        return None
    try:
        return await get_current_auth(request, credentials, db)
    except HTTPException:
        return None


def require_roles(
    allowed_user_types: set[UserType],
    allowed_staff_roles: Optional[set[StaffRole]] = None,
    required_perm: Optional[tuple[str, str]] = None,
) -> Callable:
    async def _guard(auth: AuthContext = Depends(get_current_auth)) -> AuthContext:
        if auth.user.user_type == UserType.SUPER_ADMIN:
            return auth
        if auth.user.user_type not in allowed_user_types:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Insufficient role permissions")
        if auth.user.user_type == UserType.INTERNAL_STAFF and allowed_staff_roles is not None:
            effective_allowed = set(allowed_staff_roles)
            if StaffRole.OWNER in effective_allowed:
                effective_allowed.add(StaffRole.ADMIN)
            if StaffRole.SALES_REP in effective_allowed or StaffRole.SALES_MANAGER in effective_allowed:
                effective_allowed.add(StaffRole.SALES)
            has_role = auth.staff_role in effective_allowed
            has_perm = bool(
                required_perm and required_perm[1] in (auth.permissions.get(required_perm[0]) or [])
            )
            if not has_role and not has_perm:
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Insufficient staff role")
        return auth

    return _guard


def create_receipt_upload_token(tenant_id: uuid.UUID, milestone_id: uuid.UUID, jti: str) -> str:
    expire = datetime.now(timezone.utc) + timedelta(hours=24)
    payload = {
        "sub": "receipt_upload",
        "tenant_id": str(tenant_id),
        "milestone_id": str(milestone_id),
        "jti": jti,
        "exp": expire,
    }
    return jwt.encode(payload, settings.JWT_SECRET, algorithm=settings.JWT_ALGORITHM)


def verify_receipt_upload_token(token: str, tenant_id: uuid.UUID, milestone_id: uuid.UUID) -> str:
    try:
        claims = jwt.decode(token, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM])
    except PyJWTError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired receipt upload token")
    if (
        claims.get("sub") != "receipt_upload"
        or claims.get("tenant_id") != str(tenant_id)
        or claims.get("milestone_id") != str(milestone_id)
        or not claims.get("jti")
    ):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Upload token scope mismatch")
    return str(claims["jti"])


def verify_whatsapp_signature(raw_body: bytes, signature_header: Optional[str]) -> bool:
    secret = (settings.WHATSAPP_APP_SECRET or "").strip()
    if not secret:
        return False
    if not signature_header or not signature_header.startswith("sha256="):
        return False
    expected = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    provided = signature_header.split("=", 1)[1].strip()
    return secrets.compare_digest(expected, provided)


async def get_accessible_event_ids(db: AsyncSession, auth: AuthContext) -> set[uuid.UUID]:
    primary_ids = (
        await db.execute(
            select(Event.id).where(Event.tenant_id == auth.tenant_id, Event.primary_client_id == auth.user.id)
        )
    ).scalars().all()
    delegate_ids = (
        await db.execute(
            select(EventDelegate.event_id).where(
                EventDelegate.tenant_id == auth.tenant_id,
                EventDelegate.user_id == auth.user.id,
            )
        )
    ).scalars().all()
    return set(primary_ids) | set(delegate_ids)


async def verify_event_access(
    db: AsyncSession,
    auth: AuthContext,
    event_id: uuid.UUID,
    required_delegate_perm: Optional[str] = None,
    primary_client_or_staff_only: bool = False,
    *,
    primary_client_only: bool = False,
    client_realm_only: bool = False,
) -> Event:
    event = (
        await db.execute(select(Event).where(Event.id == event_id, Event.tenant_id == auth.tenant_id))
    ).scalar_one_or_none()
    if not event:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Event not found")

    if primary_client_only:
        if (
            auth.user.user_type not in (UserType.CLIENT_PRIMARY, UserType.CLIENT_DELEGATE)
            or event.primary_client_id != auth.user.id
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only the authenticated primary client may perform this action",
            )
        return event

    if client_realm_only and auth.user.user_type not in (UserType.CLIENT_PRIMARY, UserType.CLIENT_DELEGATE):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Client portal authentication required for this action",
        )

    if auth.user.user_type in (UserType.SUPER_ADMIN, UserType.INTERNAL_STAFF):
        return event

    if event.primary_client_id == auth.user.id:
        return event

    if primary_client_or_staff_only:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the primary client or staff may perform this action")

    delegate = (
        await db.execute(
            select(EventDelegate).where(
                EventDelegate.event_id == event_id,
                EventDelegate.tenant_id == auth.tenant_id,
                EventDelegate.user_id == auth.user.id,
            )
        )
    ).scalar_one_or_none()
    if not delegate:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You do not have access to this event")

    if required_delegate_perm and not (delegate.permissions or {}).get(required_delegate_perm, False):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Delegate lacks required permission: {required_delegate_perm}",
        )
    return event

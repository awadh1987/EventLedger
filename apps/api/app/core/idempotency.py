"""Request idempotency helper for FastAPI mutation endpoints.

Supports client-supplied ``X-Idempotency-Key`` headers with an in-process
async lock and bounded TTL cache so rapid double-clicks or retries replay the
exact committed response without creating duplicate records or raising false
conflict errors.
"""

from __future__ import annotations

import asyncio
import copy
import json
import logging
import time
from typing import Any, Optional

from fastapi import HTTPException, Request

from app.core.config import settings

_LOGGER = logging.getLogger(__name__)
_MAX_CACHE_ENTRIES = 2000
_DEFAULT_TTL_SECONDS = 900.0

_GUARD_LOCK = asyncio.Lock()
_IN_FLIGHT: set[str] = set()
_COMPLETED: dict[str, tuple[float, Any]] = {}


def _redis_enabled() -> bool:
    return settings.APP_ENV.strip().lower() != "test"


async def _open_redis():
    import redis.asyncio as aioredis

    return aioredis.from_url(settings.REDIS_URL, socket_connect_timeout=0.3, socket_timeout=0.3, decode_responses=True)


def extract_idempotency_key(request: Optional[Request], explicit_key: Optional[str] = None) -> Optional[str]:
    """Return a normalized idempotency key from an explicit value or header."""
    raw = explicit_key if explicit_key is not None else (request.headers.get("x-idempotency-key") if request else None)
    if not raw:
        return None
    clean = raw.strip()
    if not clean or len(clean) > 128:
        return None
    return clean


def _prune_expired(now: float) -> None:
    expired = [k for k, (exp, _) in _COMPLETED.items() if exp <= now]
    for k in expired:
        _COMPLETED.pop(k, None)
    if len(_COMPLETED) > _MAX_CACHE_ENTRIES:
        oldest = sorted(_COMPLETED.items(), key=lambda kv: kv[1][0])[: len(_COMPLETED) - _MAX_CACHE_ENTRIES]
        for k, _ in oldest:
            _COMPLETED.pop(k, None)


def clear_idempotency_cache() -> None:
    """Clear in-memory idempotency cache (useful between isolated tests)."""
    _IN_FLIGHT.clear()
    _COMPLETED.clear()


class IdempotencyGuard:
    """Async context manager guarding a scoped mutation against duplicate execution."""

    def __init__(self, scope: str, key: Optional[str], ttl_seconds: float = _DEFAULT_TTL_SECONDS) -> None:
        self.scope = scope
        self.key = key.strip() if key and key.strip() else None
        self.ttl_seconds = ttl_seconds
        self.composite_key = f"{scope}:{self.key}" if self.key else None
        self.replayed = False
        self.cached_response: Any = None
        self._acquired = False
        self._redis_locked = False

    async def __aenter__(self) -> "IdempotencyGuard":
        if not self.composite_key:
            return self
        if _redis_enabled():
            try:
                r = await _open_redis()
                raw = await r.get(f"el:idem:{self.composite_key}")
                if raw is not None:
                    await r.aclose()
                    self.replayed = True
                    self.cached_response = json.loads(raw)
                    return self
                locked = await r.set(f"el:idem_lock:{self.composite_key}", "1", nx=True, ex=60)
                await r.aclose()
                if not locked:
                    raise HTTPException(
                        status_code=409,
                        detail="A duplicate request is already in progress. Please wait.",
                    )
                self._redis_locked = True
                self._acquired = True
                return self
            except HTTPException:
                raise
            except Exception as exc:
                _LOGGER.debug("Redis idempotency fallback: %s", type(exc).__name__)
        now = time.monotonic()
        async with _GUARD_LOCK:
            _prune_expired(now)
            hit = _COMPLETED.get(self.composite_key)
            if hit is not None:
                exp, payload = hit
                if exp > now:
                    self.replayed = True
                    self.cached_response = copy.deepcopy(payload)
                    return self
                _COMPLETED.pop(self.composite_key, None)
            if self.composite_key in _IN_FLIGHT:
                raise HTTPException(
                    status_code=409,
                    detail="A duplicate request is already in progress. Please wait.",
                )
            _IN_FLIGHT.add(self.composite_key)
            self._acquired = True
        return self

    async def save(self, payload: Any) -> Any:
        """Persist a committed response payload so retries return it verbatim."""
        if not self.composite_key or not self._acquired:
            return payload
        if self._redis_locked:
            try:
                r = await _open_redis()
                await r.setex(
                    f"el:idem:{self.composite_key}",
                    max(60, int(self.ttl_seconds)),
                    json.dumps(payload, default=str),
                )
                await r.aclose()
                return payload
            except Exception as exc:
                _LOGGER.debug("Redis idempotency fallback: %s", type(exc).__name__)
        exp = time.monotonic() + self.ttl_seconds
        async with _GUARD_LOCK:
            _COMPLETED[self.composite_key] = (exp, copy.deepcopy(payload))
        return payload

    async def __aexit__(self, exc_type, exc_val, exc_tb) -> None:
        if not (self.composite_key and self._acquired):
            return
        if self._redis_locked:
            try:
                r = await _open_redis()
                await r.delete(f"el:idem_lock:{self.composite_key}")
                await r.aclose()
            except Exception as exc:
                _LOGGER.debug("Redis idempotency fallback: %s", type(exc).__name__)
            self._redis_locked = False
            self._acquired = False
            return
        async with _GUARD_LOCK:
            _IN_FLIGHT.discard(self.composite_key)
        self._acquired = False

import os
import pytest


def pytest_configure(config):
    """AUD-TEST-001: Refuse running tests against a non-SQLite database unless explicitly opted in."""
    if os.getenv("ALLOW_LIVE_DB_TESTS") == "1":
        return
    db_url = (os.getenv("DATABASE_URL") or "").lower()
    if db_url and "sqlite" not in db_url:
        raise pytest.UsageError(
            f"Safety guard blocked pytest against non-SQLite DATABASE_URL ({db_url.split('://', 1)[0]}://...). "
            "Use an isolated sqlite+aiosqlite:/// URL or set ALLOW_LIVE_DB_TESTS=1 intentionally."
        )


@pytest.fixture(autouse=True)
def _reset_in_memory_rate_limits():
    from app.core.security import _AUTH_FAILURES, clear_endpoint_rate_limits

    clear_endpoint_rate_limits()
    _AUTH_FAILURES.clear()
    yield
    clear_endpoint_rate_limits()
    _AUTH_FAILURES.clear()


@pytest.fixture(autouse=True)
def _reset_gemini_routing_state():
    from app.services.agent_gemini_service import AgentGeminiService

    AgentGeminiService.reset_routing_state()
    yield
    AgentGeminiService.reset_routing_state()

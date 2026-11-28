import pytest


@pytest.fixture(autouse=True)
def _reset_in_memory_rate_limits():
    from app.core.security import _AUTH_FAILURES, clear_endpoint_rate_limits

    clear_endpoint_rate_limits()
    _AUTH_FAILURES.clear()
    yield
    clear_endpoint_rate_limits()
    _AUTH_FAILURES.clear()

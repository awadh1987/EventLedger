import pytest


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

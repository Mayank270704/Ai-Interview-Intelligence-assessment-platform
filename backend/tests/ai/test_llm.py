"""Live Gemini connectivity check.

Unlike the rest of the suite, this test calls the real Gemini API: it verifies
credentials and reachability, not application logic. It is therefore opt-in --
set RUN_LIVE_LLM_TESTS=1 with a working GEMINI_API_KEY to run it -- so that a
missing key, a quota limit, or an outage cannot be mistaken for a code failure
in the deterministic suite. Every other LLM-dependent test mocks the provider.

The opt-in must be in the process environment that starts pytest: the skip
condition reads the snapshot the network guard took before the application's
load_dotenv() ran, so RUN_LIVE_LLM_TESTS in backend/.env never enables it.
"""

import pytest

import network_guard
from app.ai.llm.client import LLMClient

pytestmark = [
    pytest.mark.skipif(
        not network_guard.opted_in("RUN_LIVE_LLM_TESTS"),
        reason=(
            "Live Gemini test; set RUN_LIVE_LLM_TESTS=1 in the process environment to run "
            "it against the real API (a value in backend/.env is ignored)."
        ),
    ),
    # The suite blocks external network access (tests/network_guard.py); this
    # deliberate live call is the one place allowed through, and only on opt-in.
    pytest.mark.allow_network(opt_in="RUN_LIVE_LLM_TESTS"),
]


def test_gemini_connection():
    client = LLMClient()
    response = client.generate("Reply with exactly: Gemini connection successful")

    assert response.strip() == "Gemini connection successful"

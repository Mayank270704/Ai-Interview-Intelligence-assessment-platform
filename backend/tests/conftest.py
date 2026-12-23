import os

import pytest

import network_guard

APP_NAME = os.getenv("APP_NAME", "AI Interview Intelligence API")


def pytest_configure(config):
    """Block external network access for the whole run, before collection starts.

    This runs before any test module imports the application, so the live-test
    opt-ins are captured from the real process environment here -- before
    app.core.config's load_dotenv() can add values from backend/.env. See
    tests/network_guard.py: only a test marked
    @pytest.mark.allow_network(opt_in="RUN_LIVE_LLM_TESTS"), in a run started with
    that variable set in the process environment, may reach an external service.
    """
    network_guard.install(config)


@pytest.fixture(autouse=True)
def reset_auth_rate_limits():
    """Keep the auth rate limiters from leaking state between tests.

    The limiters are module-level singletons keyed by client address, and every
    test client shares one address, so without this a test's attempts would
    count against an unrelated later test.
    """
    from app.api.v1.auth import ALL_LIMITERS

    for limiter in ALL_LIMITERS:
        limiter.reset()
    yield
    for limiter in ALL_LIMITERS:
        limiter.reset()


@pytest.fixture(autouse=True)
def reset_gemini_clients():
    """Drop the process-wide Gemini client cache between tests.

    The cache is keyed by API key and deliberately outlives a request, so a
    client built while `genai.Client` was patched would otherwise be handed to
    the next test instead of its own mock.
    """
    from app.ai.llm.gemini_provider import shared_client

    shared_client.cache_clear()
    yield
    shared_client.cache_clear()


@pytest.fixture(autouse=True)
def usage_counters(monkeypatch):
    """Give every test its own empty usage counter database, with roomy limits.

    Every Gemini call (even a mocked one) is counted before it is made, and a
    counter that cannot be read refuses the call. Pointing the counters at a fresh
    in-memory database keeps that rule intact without touching any real database,
    and keeps one test's counts from leaking into the next. Tests about the limits
    themselves lower them with monkeypatch.
    """
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool

    from app.core import config
    from app.db.models.usage import UsageCounter
    from app.services import usage

    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    UsageCounter.__table__.create(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)
    monkeypatch.setattr(config, "AI_FEATURES_ENABLED", True)
    monkeypatch.setattr(config, "USAGE_LIMITS_ENABLED", True)
    monkeypatch.setattr(config, "DAILY_GEMINI_CALLS", 100_000)
    monkeypatch.setattr(config, "GEMINI_CALLS_PER_MINUTE", 100_000)
    monkeypatch.setattr(config, "DAILY_INTERVIEWS_PER_USER", 1_000)
    monkeypatch.setattr(config, "DAILY_UPLOADS_PER_USER", 1_000)
    usage.use_session_factory(factory)
    yield factory
    usage.use_session_factory(None)
    engine.dispose()


@pytest.fixture(autouse=True)
def no_startup_model_check(monkeypatch):
    """The startup GEMINI_MODEL lookup is a network call; tests call check_model directly."""
    from app.core import config

    monkeypatch.setattr(config, "GEMINI_MODEL_CHECK", False)

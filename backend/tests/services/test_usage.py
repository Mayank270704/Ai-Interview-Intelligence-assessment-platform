"""Usage limits: atomic counting, refunds, day boundaries, the per-minute queue."""

import threading
from datetime import datetime, timezone

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.ai.llm import gemini_provider
from app.ai.llm.gemini_provider import call_with_retry
from app.core import config
from app.core.exceptions import AIBusy, AIFeaturesPaused, UsageLimitReached, UsageUnavailable
from app.db.models.usage import UsageCounter
from app.services import usage


def _utc(text: str) -> datetime:
    return datetime.fromisoformat(text).replace(tzinfo=timezone.utc)


class FakeClock:
    """A clock that only moves when the code under test sleeps."""

    def __init__(self, start: datetime):
        self.now = start.timestamp()
        self.slept: list[float] = []

    def time(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        self.now += seconds


@pytest.fixture
def clock(monkeypatch):
    fake = FakeClock(_utc("2026-12-23T12:00:00"))
    monkeypatch.setattr(usage, "_clock", fake.time)
    monkeypatch.setattr(usage, "_sleep", fake.sleep)
    return fake


# --- per-user daily limits -------------------------------------------------------


def test_interviews_are_counted_up_to_the_daily_limit_then_refused(monkeypatch, clock):
    monkeypatch.setattr(config, "DAILY_INTERVIEWS_PER_USER", 3)

    for _ in range(3):
        assert usage.reserve_interview("user-a") is not None

    with pytest.raises(UsageLimitReached) as refused:
        usage.reserve_interview("user-a")
    assert refused.value.code == "daily_interviews_limit"
    assert "3 interviews" in refused.value.message
    # Per-user limits reset at midnight UTC.
    assert refused.value.reset_at == _utc("2026-12-24T00:00:00")


def test_each_user_has_their_own_count(monkeypatch, clock):
    monkeypatch.setattr(config, "DAILY_UPLOADS_PER_USER", 1)

    usage.reserve_upload("user-a")
    usage.reserve_upload("user-b")
    with pytest.raises(UsageLimitReached):
        usage.reserve_upload("user-a")


def test_a_refund_returns_exactly_one_use(monkeypatch, clock):
    monkeypatch.setattr(config, "DAILY_UPLOADS_PER_USER", 1)

    reservation = usage.reserve_upload("user-a")
    reservation.refund()
    reservation.refund()  # a second refund of the same use changes nothing
    assert usage.status_for("user-a").uploads_used == 0

    usage.reserve_upload("user-a")
    with pytest.raises(UsageLimitReached):
        usage.reserve_upload("user-a")


def test_a_new_utc_day_starts_a_new_count(monkeypatch, clock):
    monkeypatch.setattr(config, "DAILY_INTERVIEWS_PER_USER", 1)
    usage.reserve_interview("user-a")

    clock.now = _utc("2026-12-24T00:00:01").timestamp()
    assert usage.reserve_interview("user-a") is not None


def test_limits_can_be_switched_off(monkeypatch, clock):
    monkeypatch.setattr(config, "USAGE_LIMITS_ENABLED", False)
    monkeypatch.setattr(config, "DAILY_INTERVIEWS_PER_USER", 0)
    assert usage.reserve_interview("user-a") is None


# --- concurrency and persistence -------------------------------------------------


def test_simultaneous_requests_never_exceed_the_limit(tmp_path, monkeypatch):
    """Twenty threads race for five uses; exactly five get one."""
    engine = create_engine(
        f"sqlite:///{tmp_path / 'usage.db'}", connect_args={"timeout": 30, "check_same_thread": False}
    )
    UsageCounter.__table__.create(engine)
    usage.use_session_factory(sessionmaker(bind=engine, expire_on_commit=False))
    monkeypatch.setattr(config, "DAILY_INTERVIEWS_PER_USER", 5)

    results: list[str] = []
    start = threading.Barrier(20)

    def attempt() -> None:
        start.wait()
        try:
            usage.reserve_interview("user-a")
            results.append("counted")
        except UsageLimitReached:
            results.append("refused")

    threads = [threading.Thread(target=attempt) for _ in range(20)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert results.count("counted") == 5
    assert results.count("refused") == 15

    # A restarted server (a new engine on the same database) sees the same count.
    restarted = create_engine(f"sqlite:///{tmp_path / 'usage.db'}")
    usage.use_session_factory(sessionmaker(bind=restarted, expire_on_commit=False))
    with pytest.raises(UsageLimitReached):
        usage.reserve_interview("user-a")
    engine.dispose()
    restarted.dispose()


# --- unreadable counter, paused AI -----------------------------------------------


@pytest.fixture
def broken_counter():
    """A database without the usage_counters table: every counter query fails."""
    engine = create_engine("sqlite://")
    usage.use_session_factory(sessionmaker(bind=engine))
    yield
    engine.dispose()


def test_an_unreadable_counter_refuses_the_gemini_call(broken_counter):
    calls = []
    with pytest.raises(UsageUnavailable):
        call_with_retry(lambda: calls.append("sent"), "unit test")
    assert calls == []


def test_an_unreadable_counter_refuses_new_work_and_user_limits(broken_counter):
    with pytest.raises(UsageUnavailable):
        usage.ensure_new_work_open()
    with pytest.raises(UsageUnavailable):
        usage.reserve_upload("user-a")


def test_paused_ai_refuses_every_gemini_call_even_with_limits_off(monkeypatch):
    monkeypatch.setattr(config, "AI_FEATURES_ENABLED", False)
    monkeypatch.setattr(config, "USAGE_LIMITS_ENABLED", False)
    calls = []
    with pytest.raises(AIFeaturesPaused):
        call_with_retry(lambda: calls.append("sent"), "unit test")
    with pytest.raises(AIFeaturesPaused):
        usage.ensure_new_work_open()
    assert calls == []


# --- site-wide Gemini cap ---------------------------------------------------------


def test_every_attempt_counts_retries_included(monkeypatch, clock):
    monkeypatch.setattr(gemini_provider.time, "sleep", lambda _seconds: None)

    class Transient(Exception):
        code = 503

    attempts = iter([Transient(), Transient(), "ok"])

    def operation():
        result = next(attempts)
        if isinstance(result, Exception):
            raise result
        return result

    monkeypatch.setattr(gemini_provider, "api_error_status", lambda exc: getattr(exc, "code", None))
    assert call_with_retry(operation, "unit test") == "ok"
    assert usage._read(usage.SCOPE_GEMINI_CALLS, usage.SITE_WIDE, usage.gemini_day()) == 3


def test_the_daily_gemini_cap_refuses_once_used_up(monkeypatch, clock):
    monkeypatch.setattr(config, "DAILY_GEMINI_CALLS", 2)
    usage.reserve_gemini_call("one")
    usage.reserve_gemini_call("two")
    with pytest.raises(UsageLimitReached) as refused:
        usage.reserve_gemini_call("three")
    assert refused.value.code == "daily_ai_capacity"


@pytest.mark.parametrize(
    ("now", "day", "reset"),
    [
        # Winter (PST, UTC-8): 07:30 UTC is still the previous evening in California.
        ("2026-12-24T07:30:00", "2026-12-23", "2026-12-24T08:00:00"),
        ("2026-12-24T08:00:00", "2026-12-24", "2026-12-25T08:00:00"),
        # Summer (PDT, UTC-7).
        ("2026-07-01T06:59:00", "2026-06-30", "2026-07-01T07:00:00"),
        # The night the clocks go back: the next midnight is still PST-based.
        ("2026-11-01T12:00:00", "2026-11-01", "2026-11-02T08:00:00"),
    ],
)
def test_the_gemini_day_follows_pacific_time(now, day, reset):
    assert usage.gemini_day(_utc(now)) == day
    assert usage.next_gemini_reset(_utc(now)) == _utc(reset)


def test_new_work_closes_at_80_percent_but_running_interviews_continue(monkeypatch, clock):
    monkeypatch.setattr(config, "DAILY_GEMINI_CALLS", 10)
    for _ in range(7):
        usage.reserve_gemini_call("call")
    usage.ensure_new_work_open()  # 7 of 10: still open

    usage.reserve_gemini_call("call")  # 8 of 10
    with pytest.raises(UsageLimitReached) as refused:
        usage.ensure_new_work_open()
    assert refused.value.code == "new_work_closed"
    assert refused.value.reset_at == usage.next_gemini_reset()
    assert usage.status_for("user-a").new_work_open is False

    # An interview already under way can still use the remaining 20%.
    usage.reserve_gemini_call("call")
    usage.reserve_gemini_call("call")
    with pytest.raises(UsageLimitReached):
        usage.reserve_gemini_call("call")


# --- per-minute allowance (last 60 seconds) --------------------------------------


def test_one_answers_three_calls_never_wait_when_nobody_else_is_active(monkeypatch, clock):
    monkeypatch.setattr(config, "GEMINI_CALLS_PER_MINUTE", 12)
    for step in ("analysis", "decision", "next question"):
        usage.reserve_gemini_call(step)
    assert clock.slept == []


def test_a_burst_up_to_the_limit_goes_straight_through(monkeypatch, clock):
    monkeypatch.setattr(config, "GEMINI_CALLS_PER_MINUTE", 12)
    for _ in range(12):
        usage.reserve_gemini_call("burst")
    assert clock.slept == []


def test_a_full_minute_waits_for_room_instead_of_failing(monkeypatch, clock):
    monkeypatch.setattr(config, "GEMINI_CALLS_PER_MINUTE", 3)
    monkeypatch.setattr(usage, "BUSY_WAIT_SECONDS", 120.0)
    start = clock.now
    for _ in range(3):
        usage.reserve_gemini_call("burst")

    usage.reserve_gemini_call("fourth")  # waits until the first three are over a minute old

    assert len(clock.slept) >= 1
    assert clock.now - start > 60


def test_no_60_seconds_ever_exceed_the_limit(monkeypatch, clock):
    monkeypatch.setattr(config, "GEMINI_CALLS_PER_MINUTE", 12)
    monkeypatch.setattr(usage, "BUSY_WAIT_SECONDS", 3600.0)
    sent_at: list[float] = []
    for index in range(60):
        usage.reserve_gemini_call("steady stream")
        sent_at.append(clock.now)
        clock.now += 0.7 if index % 3 else 2.3  # answers arriving in bursts of three

    busiest = max(sum(1 for t in sent_at if start <= t < start + 60) for start in sent_at)
    assert busiest <= 12


def test_simultaneous_requests_never_exceed_the_per_minute_limit(tmp_path, monkeypatch):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'minute.db'}", connect_args={"timeout": 30, "check_same_thread": False}
    )
    UsageCounter.__table__.create(engine)
    usage.use_session_factory(sessionmaker(bind=engine, expire_on_commit=False))
    monkeypatch.setattr(config, "GEMINI_CALLS_PER_MINUTE", 5)
    monkeypatch.setattr(usage, "BUSY_WAIT_SECONDS", 0.0)

    results: list[str] = []
    start = threading.Barrier(20)

    def attempt() -> None:
        start.wait()
        try:
            usage.reserve_gemini_call("race")
            results.append("sent")
        except AIBusy:
            results.append("busy")

    threads = [threading.Thread(target=attempt) for _ in range(20)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    engine.dispose()

    assert results.count("sent") == 5
    assert results.count("busy") == 15


def test_a_minute_that_stays_full_is_refused_as_busy(monkeypatch, clock):
    monkeypatch.setattr(config, "GEMINI_CALLS_PER_MINUTE", 2)
    monkeypatch.setattr(usage, "BUSY_WAIT_SECONDS", 5.0)
    usage.reserve_gemini_call("one")
    usage.reserve_gemini_call("two")

    with pytest.raises(AIBusy) as busy:
        usage.reserve_gemini_call("three")
    assert busy.value.code == "ai_busy"
    assert busy.value.message.startswith("Lots of people are interviewing right now")
    # Room opens when the first requests are more than a minute old.
    assert busy.value.reset_at == _utc("2026-12-23T12:01:01")
    # Nothing was counted against the day for the request that never went out.
    assert usage._read(usage.SCOPE_GEMINI_CALLS, usage.SITE_WIDE, usage.gemini_day()) == 2


def test_per_second_rows_older_than_a_minute_are_deleted(monkeypatch, clock, usage_counters):
    usage.reserve_gemini_call("early")
    clock.now += 3600
    usage.reserve_gemini_call("late")

    with usage_counters() as session:
        seconds = session.query(UsageCounter).filter_by(scope=usage.SCOPE_GEMINI_SECOND).count()
    assert seconds == 1


def test_daily_rows_older_than_7_days_are_deleted(monkeypatch, clock, usage_counters):
    usage.reserve_interview("user-a")  # 2026-12-23
    clock.now = _utc("2026-12-30T12:00:00").timestamp()
    usage.reserve_upload("user-a")  # 7 days later: the 23rd is kept
    clock.now = _utc("2026-12-31T12:00:00").timestamp()
    usage.reserve_upload("user-b")  # 8 days later: the 23rd is deleted

    with usage_counters() as session:
        days = sorted(
            {row.period for row in session.query(UsageCounter).filter(UsageCounter.scope.in_(usage.DAILY_SCOPES))}
        )
    assert days == ["2026-12-30", "2026-12-31"]

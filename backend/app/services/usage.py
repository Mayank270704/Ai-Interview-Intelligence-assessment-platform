"""Usage limits: per-user daily interviews and uploads, and site-wide Gemini caps.

Counts live in the usage_counters table, one row per (scope, subject, period).
Each increment is a single INSERT ... ON CONFLICT DO UPDATE ... WHERE count < limit
statement, so two simultaneous requests can never both take the last unit, and the
count survives restarts and is shared by every server process.

Counters are written in their own short transaction, committed at once: a count
must not disappear because the request that took it later rolled back, and must
not hold a row lock for the length of a Gemini call. A reservation that should
not stand (the failure was on our side) is handed back explicitly with refund().

When the counter cannot be read, the AI step is refused rather than run unmetered.

Days: the Gemini cap follows Google's quota day, which ends at midnight Pacific
time. Per-user limits end at midnight UTC.
"""

from __future__ import annotations

import logging
import math
import random
import time as time_module
from collections.abc import Callable
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, time, timedelta, timezone
from typing import Iterator
from zoneinfo import ZoneInfo

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core import config
from app.core.exceptions import AIBusy, AIFeaturesPaused, UsageLimitReached, UsageUnavailable

logger = logging.getLogger(__name__)

SCOPE_GEMINI_CALLS = "gemini_calls"
SCOPE_GEMINI_WINDOW = "gemini_window"
SCOPE_INTERVIEWS = "interviews"
SCOPE_UPLOADS = "uploads"
SITE_WIDE = "all"
GEMINI_QUOTA_ZONE = ZoneInfo("America/Los_Angeles")
# Share of DAILY_GEMINI_CALLS after which no new upload or interview starts, so
# that interviews already under way can still be answered and finished.
NEW_WORK_SHARE = 0.8
# How long one Gemini request may wait for room in the per-minute allowance
# before it is refused as busy: long enough to ride out a burst of several
# windows, short enough that the person waiting still gets an answer soon.
BUSY_WAIT_SECONDS = 20.0
# Old per-minute window rows are deleted once they are this many windows old.
_WINDOWS_KEPT = 60

AI_PAUSED_MESSAGE = (
    "AI features are paused on this site right now. You can still open your past "
    "results and the sample interview."
)
UNAVAILABLE_MESSAGE = (
    "We couldn't check today's usage, so this AI step didn't run. Please try again in a moment."
)
AI_CAPACITY_MESSAGE = "This site has used all of today's AI requests."
AI_BUSY_MESSAGE = "Lots of people are interviewing right now. Please try again in a few seconds."
NEW_WORK_CLOSED_MESSAGE = (
    "New uploads and interviews are paused for today so that interviews already in "
    "progress can finish."
)

_session_factory: Callable[[], Session] | None = None
# Indirections the tests replace, so waiting can be checked without real sleeps.
_sleep: Callable[[float], None] = time_module.sleep
_clock: Callable[[], float] = time_module.time


def use_session_factory(factory: Callable[[], Session] | None) -> None:
    """Point the counters at another database (tests); None restores the default."""
    global _session_factory
    _session_factory = factory


def _new_session() -> Session:
    if _session_factory is not None:
        return _session_factory()
    from app.db.database import get_session_factory

    return get_session_factory()()


@contextmanager
def _counter_transaction() -> Iterator[Session]:
    session = _new_session()
    try:
        yield session
        session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


def _now() -> datetime:
    return datetime.fromtimestamp(_clock(), tz=timezone.utc)


def user_day(now: datetime | None = None) -> str:
    """The per-user counting day: the UTC date."""
    return (now or _now()).astimezone(timezone.utc).date().isoformat()


def next_user_reset(now: datetime | None = None) -> datetime:
    """When the per-user counts end: the next UTC midnight."""
    current = (now or _now()).astimezone(timezone.utc)
    return datetime.combine(current.date() + timedelta(days=1), time.min, tzinfo=timezone.utc)


def gemini_day(now: datetime | None = None) -> str:
    """The Gemini counting day: the date in Pacific time, as Google's quota counts it."""
    return (now or _now()).astimezone(GEMINI_QUOTA_ZONE).date().isoformat()


def next_gemini_reset(now: datetime | None = None) -> datetime:
    """When the Gemini count ends: the next midnight Pacific time, in UTC."""
    local = (now or _now()).astimezone(GEMINI_QUOTA_ZONE)
    midnight = datetime.combine(local.date() + timedelta(days=1), time.min, tzinfo=GEMINI_QUOTA_ZONE)
    return midnight.astimezone(timezone.utc)


_RESERVE_SQL = text(
    "INSERT INTO usage_counters (scope, subject, period, count, updated_at) "
    "VALUES (:scope, :subject, :period, 1, CURRENT_TIMESTAMP) "
    "ON CONFLICT (scope, subject, period) DO UPDATE "
    "SET count = usage_counters.count + 1, updated_at = CURRENT_TIMESTAMP "
    "WHERE usage_counters.count < :limit "
    "RETURNING count"
)
_REFUND_SQL = text(
    "UPDATE usage_counters SET count = count - 1, updated_at = CURRENT_TIMESTAMP "
    "WHERE scope = :scope AND subject = :subject AND period = :period AND count > 0"
)
_READ_SQL = text(
    "SELECT count FROM usage_counters WHERE scope = :scope AND subject = :subject AND period = :period"
)
_PRUNE_WINDOWS_SQL = text("DELETE FROM usage_counters WHERE scope = :scope AND period < :before")


def _take(scope: str, subject: str, limit: int, period: str) -> int | None:
    """Count one use if the limit allows it: the new count, or None if refused."""
    if limit <= 0:
        return None
    with _counter_transaction() as session:
        row = session.execute(
            _RESERVE_SQL,
            {"scope": scope, "subject": subject, "period": period, "limit": limit},
        ).first()
    return int(row[0]) if row is not None else None


def _read(scope: str, subject: str, period: str) -> int:
    with _counter_transaction() as session:
        value = session.execute(
            _READ_SQL, {"scope": scope, "subject": subject, "period": period}
        ).scalar()
    return int(value or 0)


@dataclass
class Reservation:
    """One counted use, which can be handed back if the failure was ours."""

    scope: str
    subject: str
    period: str
    refunded: bool = False

    def refund(self) -> None:
        if self.refunded:
            return
        self.refunded = True
        try:
            with _counter_transaction() as session:
                session.execute(
                    _REFUND_SQL,
                    {"scope": self.scope, "subject": self.subject, "period": self.period},
                )
        except Exception:  # noqa: BLE001 - a lost refund costs the user one use, never more
            logger.warning("Could not return a %s count after a failed request.", self.scope)


def ensure_ai_enabled() -> None:
    if not config.AI_FEATURES_ENABLED:
        raise AIFeaturesPaused(AI_PAUSED_MESSAGE)


# --- Per-minute allowance -------------------------------------------------------
#
# The minute is split into short fixed windows, each allowed an equal share, so a
# burst at the edge of one minute cannot double up with the start of the next:
# with 12 a minute that is 2 per 10-second window, and no 60-second stretch can
# hold more than limit + one window's share (14 here, inside Google's 15).


def window_plan(per_minute: int) -> tuple[int, float]:
    """(requests per window, window length in seconds) for a per-minute limit."""
    per_window = max(1, per_minute // 6)
    return per_window, 60.0 * per_window / per_minute


def _window_period(index: int) -> str:
    # Zero-padded so that string order is numeric order, for pruning.
    return f"w{index:012d}"


def _take_minute_slot(description: str) -> None:
    per_window, window_seconds = window_plan(config.GEMINI_CALLS_PER_MINUTE)
    waited = 0.0
    while True:
        now = _clock()
        index = int(now // window_seconds)
        try:
            count = _take(SCOPE_GEMINI_WINDOW, SITE_WIDE, per_window, _window_period(index))
            if count == 1:
                # The first request of a window clears out old windows.
                with _counter_transaction() as session:
                    session.execute(
                        _PRUNE_WINDOWS_SQL,
                        {"scope": SCOPE_GEMINI_WINDOW, "before": _window_period(index - _WINDOWS_KEPT)},
                    )
        except Exception as exc:
            logger.error("Usage counter unavailable; refusing %s (%s).", description, type(exc).__name__)
            raise UsageUnavailable(UNAVAILABLE_MESSAGE) from exc
        if count is not None:
            if waited:
                logger.info("%s waited %.1fs for the per-minute Gemini allowance.", description, waited)
            return

        window_end = (index + 1) * window_seconds
        # A little jitter so that requests queued on the same window do not all
        # retry in the same instant.
        pause = max(window_end - now, 0.05) + random.uniform(0.0, 0.4)
        if waited + pause > BUSY_WAIT_SECONDS:
            logger.warning("Per-minute Gemini allowance full; refusing %s as busy.", description)
            raise AIBusy(
                AI_BUSY_MESSAGE,
                reset_at=datetime.fromtimestamp(window_end, tz=timezone.utc),
            )
        _sleep(pause)
        waited += pause


def reserve_gemini_call(description: str) -> None:
    """Count one Gemini request against the site-wide caps, waiting briefly if busy.

    Called before every attempt, retries included. Gemini calls are never refunded:
    once a request is sent it has been spent, whatever came back. The per-minute
    slot is taken before the daily count, so time spent waiting never uses up a
    daily request that is then not made.
    """
    ensure_ai_enabled()
    if not config.USAGE_LIMITS_ENABLED:
        return
    _take_minute_slot(description)
    try:
        counted = _take(SCOPE_GEMINI_CALLS, SITE_WIDE, config.DAILY_GEMINI_CALLS, gemini_day())
    except Exception as exc:
        logger.error("Usage counter unavailable; refusing %s (%s).", description, type(exc).__name__)
        raise UsageUnavailable(UNAVAILABLE_MESSAGE) from exc
    if counted is None:
        logger.warning("Daily Gemini cap of %s reached; refusing %s.", config.DAILY_GEMINI_CALLS, description)
        raise UsageLimitReached(AI_CAPACITY_MESSAGE, code="daily_ai_capacity", reset_at=next_gemini_reset())


def new_work_cutoff() -> int:
    """The site-wide Gemini count at which new uploads and interviews stop."""
    return math.ceil(config.DAILY_GEMINI_CALLS * NEW_WORK_SHARE)


def _gemini_calls_today() -> int:
    try:
        return _read(SCOPE_GEMINI_CALLS, SITE_WIDE, gemini_day())
    except Exception as exc:
        logger.error("Usage counter unavailable (%s).", type(exc).__name__)
        raise UsageUnavailable(UNAVAILABLE_MESSAGE) from exc


def ensure_new_work_open() -> None:
    """Refuse a new upload or interview once 80% of the day's Gemini calls are used."""
    ensure_ai_enabled()
    if not config.USAGE_LIMITS_ENABLED:
        return
    if _gemini_calls_today() >= new_work_cutoff():
        raise UsageLimitReached(NEW_WORK_CLOSED_MESSAGE, code="new_work_closed", reset_at=next_gemini_reset())


def _reserve_for_user(scope: str, user_id: str, limit: int, message: str) -> Reservation | None:
    if not config.USAGE_LIMITS_ENABLED:
        return None
    period = user_day()
    try:
        counted = _take(scope, user_id, limit, period)
    except Exception as exc:
        logger.error("Usage counter unavailable; refusing %s (%s).", scope, type(exc).__name__)
        raise UsageUnavailable(UNAVAILABLE_MESSAGE) from exc
    if counted is None:
        raise UsageLimitReached(message, code=f"daily_{scope}_limit", reset_at=next_user_reset())
    return Reservation(scope=scope, subject=user_id, period=period)


def _plural(count: int, noun: str) -> str:
    return f"{count} {noun}{'' if count == 1 else 's'}"


def reserve_interview(user_id: str) -> Reservation | None:
    limit = config.DAILY_INTERVIEWS_PER_USER
    return _reserve_for_user(
        SCOPE_INTERVIEWS, user_id, limit,
        f"You've started {_plural(limit, 'interview')} today, the daily limit.",
    )


def reserve_upload(user_id: str) -> Reservation | None:
    limit = config.DAILY_UPLOADS_PER_USER
    return _reserve_for_user(
        SCOPE_UPLOADS, user_id, limit,
        f"You've uploaded {_plural(limit, 'resume')} today, the daily limit.",
    )


@dataclass
class UsageStatus:
    ai_enabled: bool
    limits_enabled: bool
    new_work_open: bool
    interviews_used: int
    interviews_limit: int
    uploads_used: int
    uploads_limit: int
    max_answers_per_interview: int
    user_reset_at: datetime
    ai_reset_at: datetime


def status_for(user_id: str) -> UsageStatus:
    """What the user can still start today. Raises UsageUnavailable if unreadable."""
    interviews_used = uploads_used = 0
    new_work_open = config.AI_FEATURES_ENABLED
    if config.USAGE_LIMITS_ENABLED:
        try:
            interviews_used = _read(SCOPE_INTERVIEWS, user_id, user_day())
            uploads_used = _read(SCOPE_UPLOADS, user_id, user_day())
        except Exception as exc:
            raise UsageUnavailable(UNAVAILABLE_MESSAGE) from exc
        new_work_open = new_work_open and _gemini_calls_today() < new_work_cutoff()
    return UsageStatus(
        ai_enabled=config.AI_FEATURES_ENABLED,
        limits_enabled=config.USAGE_LIMITS_ENABLED,
        new_work_open=new_work_open,
        interviews_used=interviews_used,
        interviews_limit=config.DAILY_INTERVIEWS_PER_USER,
        uploads_used=uploads_used,
        uploads_limit=config.DAILY_UPLOADS_PER_USER,
        max_answers_per_interview=config.MAX_ANSWERS_PER_INTERVIEW,
        user_reset_at=next_user_reset(),
        ai_reset_at=next_gemini_reset(),
    )

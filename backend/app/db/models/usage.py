"""Daily usage counter model."""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, utc_now


class UsageCounter(Base):
    """How many times one thing was used in one period.

    `scope` names what is counted (gemini_calls, gemini_window, interviews,
    uploads), `subject` whose use it is (a user id, or "all" for site-wide
    counts) and `period` when: a day (YYYY-MM-DD) or, for the per-minute
    allowance, the start of a short window (YYYY-MM-DDTHH:MM:SS). The primary
    key is the unique key the atomic increment relies on.
    """

    __tablename__ = "usage_counters"

    scope: Mapped[str] = mapped_column(String(32), primary_key=True)
    subject: Mapped[str] = mapped_column(String(64), primary_key=True)
    period: Mapped[str] = mapped_column(String(20), primary_key=True)
    count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )

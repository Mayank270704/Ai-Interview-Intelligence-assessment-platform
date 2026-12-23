"""Years of work experience estimated from a resume, and what that implies for difficulty.

Used for three things only: suggesting a starting difficulty on the setup form,
keeping junior candidates at medium or below unless they chose hard themselves,
and telling the question generator roughly how senior the candidate is. The
estimate never affects scoring.
"""

from __future__ import annotations

import re
from datetime import date

from app.schemas.question import QuestionDifficulty
from app.schemas.resume import CandidateProfile

JUNIOR_MAX_YEARS = 2.0
MID_MAX_YEARS = 5.0
# A parsed span longer than this is treated as a parsing mistake and ignored.
_MAX_SPAN_MONTHS = 50 * 12

_MONTHS = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
}
_ONGOING = {"present", "current", "now", "ongoing", "today", "till date", "to date"}
_YEAR = re.compile(r"\b(19[5-9]\d|20\d\d)\b")
_NUMERIC_MONTH = re.compile(r"\b(\d{1,2})\s*[/.-]\s*(19[5-9]\d|20\d\d)\b|\b(19[5-9]\d|20\d\d)\s*[/.-]\s*(\d{1,2})\b")
_WORD_MONTH = re.compile(r"\b([a-z]{3,9})\.?\s*,?\s*(19[5-9]\d|20\d\d)\b")
# "5 years of experience", "3+ yrs": a summary's own count, used when no jobs are listed.
_SUMMARY_YEARS = re.compile(r"\b(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years?|yrs?)\b(?:\s+of)?(?:\s+\w+){0,3}?\s+experience", re.IGNORECASE)


def _month_index(year: int, month: int) -> int:
    return year * 12 + (month - 1)


def _parse_month(value: str | None, today: date) -> int | None:
    """A date like 'Jan 2020', '2020-01', '01/2020', '2020' or 'Present' as a month index."""
    if not value:
        return None
    text = value.strip().lower()
    if not text:
        return None
    if text in _ONGOING or any(word in text for word in _ONGOING):
        return _month_index(today.year, today.month)

    match = _WORD_MONTH.search(text)
    if match:
        month = _MONTHS.get(match.group(1)[:3])
        if month:
            return _month_index(int(match.group(2)), month)

    match = _NUMERIC_MONTH.search(text)
    if match:
        if match.group(1):
            month, year = int(match.group(1)), int(match.group(2))
        else:
            year, month = int(match.group(3)), int(match.group(4))
        if 1 <= month <= 12:
            return _month_index(year, month)

    match = _YEAR.search(text)
    if match:
        # A bare year says nothing about the month; mid-year keeps "2019 - 2020"
        # at one year rather than two.
        return _month_index(int(match.group(1)), 6)
    return None


def estimate_experience_years(profile: CandidateProfile | None, today: date | None = None) -> float | None:
    """Years of work listed on the resume, overlapping jobs counted once.

    When no work is listed, the years the professional summary states ("5 years of
    experience"), or else 0 (a student or fresher). None when there is no resume, or
    its work entries have no usable dates or durations, so callers can tell "no
    experience" from "could not tell".
    """
    if profile is None:
        return None
    if not profile.experience:
        stated = _SUMMARY_YEARS.search(profile.professional_summary or "")
        return float(stated.group(1)) if stated else 0.0
    today = today or date.today()
    now = _month_index(today.year, today.month)

    spans: list[tuple[int, int]] = []
    undated_months = 0
    found_any = False
    for entry in profile.experience:
        start = _parse_month(entry.start_date, today)
        end = _parse_month(entry.end_date, today) if entry.end_date else None
        if start is not None and end is None and not entry.end_date:
            # A start date with no end date is usually the current job.
            end = now
        if start is not None and end is not None and end >= start:
            end = min(end, now)
            length = end - start + 1
            if 0 < length <= _MAX_SPAN_MONTHS:
                spans.append((start, end))
                found_any = True
                continue
        if entry.duration_months is not None and 0 <= entry.duration_months <= _MAX_SPAN_MONTHS:
            undated_months += entry.duration_months
            found_any = True

    if not found_any:
        return None

    covered = 0
    spans.sort()
    current_start, current_end = None, None
    for start, end in spans:
        if current_end is None or start > current_end + 1:
            if current_end is not None:
                covered += current_end - current_start + 1
            current_start, current_end = start, end
        else:
            current_end = max(current_end, end)
    if current_end is not None:
        covered += current_end - current_start + 1

    return round((covered + undated_months) / 12, 1)


def suggest_difficulty(years: float | None) -> QuestionDifficulty | None:
    """0-2 years easy, over 2 and up to 5 medium, over 5 hard; None when unknown."""
    if years is None:
        return None
    if years <= JUNIOR_MAX_YEARS:
        return "easy"
    if years <= MID_MAX_YEARS:
        return "medium"
    return "hard"


def difficulty_ceiling(years: float | None, chosen: QuestionDifficulty) -> QuestionDifficulty:
    """The hardest level the interview may climb to on its own.

    Candidates with 0-2 years stay at medium or below, unless they chose hard
    themselves at the start.
    """
    if years is not None and years <= JUNIOR_MAX_YEARS and chosen != "hard":
        return "medium"
    return "hard"


def experience_level_note(years: float | None) -> str | None:
    """One line for the question prompt describing how senior the candidate is."""
    if years is None:
        return None
    if years <= JUNIOR_MAX_YEARS:
        level = "early-career (0-2 years)"
    elif years <= MID_MAX_YEARS:
        level = "mid-level (2-5 years)"
    else:
        level = "senior (over 5 years)"
    if years == 0:
        return f"Experience level: {level}; no work experience is listed on the resume (a student or fresher)."
    unit = "year" if years == 1 else "years"
    return f"Experience level: {level}; about {years:g} {unit} of work listed on the resume."

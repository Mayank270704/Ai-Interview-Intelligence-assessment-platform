"""Years of experience from a resume, the suggested difficulty and the junior ceiling."""

from datetime import date

import pytest

from app.ai.question_engine.experience import (
    difficulty_ceiling,
    estimate_experience_years,
    experience_level_note,
    suggest_difficulty,
)
from app.ai.question_engine.generator import QuestionGenerator
from app.schemas.resume import CandidateIdentity, CandidateProfile, Experience

TODAY = date(2026, 12, 15)


def _profile(*jobs: Experience) -> CandidateProfile:
    return CandidateProfile(identity=CandidateIdentity(full_name="Sam Sample"), experience=list(jobs))


def _job(start=None, end=None, months=None) -> Experience:
    return Experience(company="Acme", position="Engineer", start_date=start, end_date=end, duration_months=months)


def test_no_resume_or_undated_jobs_is_unknown_not_zero():
    assert estimate_experience_years(None, TODAY) is None
    assert estimate_experience_years(_profile(_job()), TODAY) is None


def test_a_resume_with_no_work_listed_is_zero_years():
    # A student or fresher: early-career, so the junior ceiling and scope apply.
    assert estimate_experience_years(_profile(), TODAY) == 0.0
    assert suggest_difficulty(0.0) == "easy"
    assert difficulty_ceiling(0.0, "medium") == "medium"
    assert "student or fresher" in experience_level_note(0.0)


def test_with_no_work_listed_the_summary_can_state_the_years():
    profile = _profile().model_copy(update={"professional_summary": "Machine Learning Engineer with 5 years of experience"})
    assert estimate_experience_years(profile, TODAY) == 5.0
    profile = profile.model_copy(update={"professional_summary": "Final-year student; 3 projects in Python."})
    assert estimate_experience_years(profile, TODAY) == 0.0


@pytest.mark.parametrize(
    ("start", "end", "years"),
    [
        ("Jan 2020", "Dec 2020", 1.0),
        ("2020-01", "2021-12", 2.0),
        ("01/2019", "12/2021", 3.0),
        ("September 2018", "Aug 2020", 2.0),
        ("2019", "2020", 1.1),  # bare years count from mid-year to mid-year
        ("Jan 2024", "Present", 3.0),
        ("Jan 2024", "Current", 3.0),
    ],
)
def test_common_date_formats(start, end, years):
    assert estimate_experience_years(_profile(_job(start, end)), TODAY) == years


def test_a_start_date_with_no_end_date_is_the_current_job():
    assert estimate_experience_years(_profile(_job("Dec 2025")), TODAY) == 1.1


def test_overlapping_jobs_are_counted_once():
    profile = _profile(_job("Jan 2020", "Dec 2021"), _job("Jan 2021", "Dec 2022"))
    assert estimate_experience_years(profile, TODAY) == 3.0


def test_gaps_between_jobs_are_not_counted():
    profile = _profile(_job("Jan 2018", "Dec 2018"), _job("Jan 2021", "Dec 2021"))
    assert estimate_experience_years(profile, TODAY) == 2.0


def test_durations_are_used_when_dates_are_missing():
    profile = _profile(_job(months=18), _job("Jan 2025", "Dec 2025"))
    assert estimate_experience_years(profile, TODAY) == 2.5


def test_unreadable_or_backwards_dates_fall_back_to_the_duration_or_are_ignored():
    assert estimate_experience_years(_profile(_job("sometime", "later", months=6)), TODAY) == 0.5
    assert estimate_experience_years(_profile(_job("Jan 2022", "Jan 2020")), TODAY) is None


def test_future_end_dates_stop_at_today():
    assert estimate_experience_years(_profile(_job("Jan 2026", "Dec 2030")), TODAY) == 1.0


@pytest.mark.parametrize(
    ("years", "suggested"),
    [(None, None), (0.0, "easy"), (1.5, "easy"), (2.0, "easy"), (2.1, "medium"), (5.0, "medium"), (5.1, "hard")],
)
def test_suggested_difficulty(years, suggested):
    assert suggest_difficulty(years) == suggested


@pytest.mark.parametrize(
    ("years", "chosen", "ceiling"),
    [
        (1.0, "easy", "medium"),
        (2.0, "medium", "medium"),
        (1.0, "hard", "hard"),  # the candidate chose hard themselves
        (2.1, "easy", "hard"),
        (None, "easy", "hard"),  # unknown experience: no ceiling
    ],
)
def test_difficulty_ceiling(years, chosen, ceiling):
    assert difficulty_ceiling(years, chosen) == ceiling


def test_the_question_prompt_states_the_experience_level():
    profile = _profile(_job("Jan 2025", "Dec 2025"))
    context = QuestionGenerator._build_candidate_context(profile)
    assert context.startswith("Experience level: early-career (0-2 years); about 1 year of work")
    assert "Pitch the question at this level." in context
    assert QuestionGenerator._build_candidate_context(_profile()).startswith(
        "Experience level: early-career (0-2 years); no work experience is listed"
    )
    assert "Experience level" not in QuestionGenerator._build_candidate_context(_profile(_job()))
    assert experience_level_note(6.0).startswith("Experience level: senior")

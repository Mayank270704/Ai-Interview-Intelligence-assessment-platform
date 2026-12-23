"""API tests for the usage limits: refusals, refunds and the usage status route."""

from collections.abc import Iterator
from datetime import datetime
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.ai.answer_intelligence.answer_analyzer import AnswerAnalyzer
from app.ai.interviewer_brain.reasoning_engine import InterviewReasoningEngine
from app.ai.llm.client import LLMClient
from app.ai.llm.gemini_provider import ContentBlockedError, LLMUnavailableError
from app.ai.question_engine.generator import QuestionGenerator
from app.ai.resume_intelligence.pdf_processor import PDFExtractionError
from app.ai.resume_intelligence.processor import ResumeProcessor
from app.core import config
from app.core.security import get_current_user
from app.db import storage as resume_storage
from app.db.base import Base
from app.db.database import get_session
from app.db.models import Interview, InterviewTurn, Resume
from app.db.supabase_auth import AuthenticatedUser
from app.main import app
from app.schemas.answer import AnswerAnalysis
from app.schemas.interview_decision import InterviewDecision
from app.schemas.question import GeneratedQuestion
from app.schemas.resume import CandidateIdentity, CandidateProfile, Skill
from app.services import usage

TEST_USER = AuthenticatedUser(id="test-user-1", email="tester@example.com", access_token="test-token")
PDF = b"%PDF-1.4\nbody"


@pytest.fixture
def api_session() -> Iterator[Session]:
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine, expire_on_commit=False)()
    try:
        yield session
    finally:
        session.close()
        engine.dispose()


@pytest.fixture
def client(api_session: Session) -> Iterator[TestClient]:
    def override_get_session() -> Iterator[Session]:
        try:
            yield api_session
            api_session.commit()
        except Exception:
            api_session.rollback()
            raise

    app.dependency_overrides[get_session] = override_get_session
    app.dependency_overrides[get_current_user] = lambda: TEST_USER
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()


def _profile() -> CandidateProfile:
    return CandidateProfile(
        identity=CandidateIdentity(full_name="Jane Doe", email="jane@example.com"),
        professional_summary="Machine Learning Engineer",
        skills=[Skill(name="Machine Learning")],
        claims=[],
    )


def _question(text: str = "How did you build it?") -> GeneratedQuestion:
    return GeneratedQuestion(
        question=text,
        target_concept="Machine Learning",
        difficulty="medium",
        intent="EXPLORE_RELATED_CONCEPT",
        evaluation_focus=["Machine Learning"],
    )


def _analysis() -> AnswerAnalysis:
    return AnswerAnalysis(
        technical_correctness="correct",
        demonstrated_concepts=["Machine Learning"],
        missing_concepts=[],
        incorrect_concepts=[],
        reasoning_quality="adequate",
        answer_relevance="high",
        technical_depth="moderate",
        completeness="partial",
        unsupported_claims=[],
        resume_claim_relationships=[],
        recommended_actions=["probe_deeper"],
        evidence=["Described the model."],
    )


def _decision() -> InterviewDecision:
    return InterviewDecision(
        action="DEEPEN",
        target_concept="Machine Learning",
        reasoning="More detail needed.",
        reasoning_evidence=["Brief answer."],
        difficulty_direction="maintain",
        confidence="medium",
    )


def _metered(value):
    """A mocked AI step that is still counted like a real Gemini call."""

    def run(*_args, **_kwargs):
        usage.reserve_gemini_call("mocked step")
        return value() if callable(value) else value

    return run


@pytest.fixture
def mocked_ai(monkeypatch):
    monkeypatch.setattr(LLMClient, "__init__", lambda self: None)
    generate_question = MagicMock(side_effect=_metered(_question))
    monkeypatch.setattr(QuestionGenerator, "generate_question", generate_question)
    monkeypatch.setattr(AnswerAnalyzer, "analyze_answer", MagicMock(side_effect=_metered(_analysis)))
    monkeypatch.setattr(
        InterviewReasoningEngine, "decide_next_action", MagicMock(side_effect=_metered(_decision))
    )
    return generate_question


def _start(client: TestClient):
    return client.post(
        "/api/v1/interviews",
        json={
            "candidate_profile": _profile().model_dump(mode="json"),
            "objective": "Machine Learning",
            "difficulty": "medium",
        },
    )


def _answer(client: TestClient, interview_id: str, turn_id: str):
    return client.post(
        f"/api/v1/interviews/{interview_id}/answers",
        json={"turn_id": turn_id, "answer": "I trained a classifier and checked it on held-out data."},
    )


def _upload(client: TestClient):
    return client.post(
        "/api/v1/resumes/upload", files={"file": ("resume.pdf", PDF, "application/pdf")}
    )


def _used(scope: str) -> int:
    return usage._read(scope, TEST_USER.id, usage.user_day())


# --- interviews -------------------------------------------------------------------


def test_the_daily_interview_limit_returns_a_friendly_429(client, mocked_ai, monkeypatch):
    monkeypatch.setattr(config, "DAILY_INTERVIEWS_PER_USER", 1)
    assert _start(client).status_code == 200

    refused = _start(client)
    assert refused.status_code == 429
    body = refused.json()
    assert body["code"] == "daily_interviews_limit"
    assert body["detail"] == "You've started 1 interview today, the daily limit."
    # A UTC instant: the frontend shows it in the visitor's own time zone.
    assert body["reset_at"].endswith("Z")
    assert datetime.fromisoformat(body["reset_at"].replace("Z", "+00:00")) == usage.next_user_reset()
    assert int(refused.headers["Retry-After"]) >= 1


def test_an_interview_that_fails_on_our_side_is_handed_back(client, mocked_ai, api_session):
    mocked_ai.side_effect = ValueError("model returned nothing")

    response = _start(client)

    assert response.status_code == 502
    assert _used(usage.SCOPE_INTERVIEWS) == 0
    assert api_session.query(Interview).count() == 0


def test_an_invalid_start_request_is_not_counted(client, mocked_ai):
    response = client.post(
        "/api/v1/interviews", json={"resume_id": "missing", "objective": "ML", "difficulty": "medium"}
    )
    assert response.status_code == 404
    assert _used(usage.SCOPE_INTERVIEWS) == 0


def test_new_interviews_stop_at_80_percent_but_answers_continue(client, mocked_ai, monkeypatch):
    monkeypatch.setattr(config, "DAILY_GEMINI_CALLS", 10)
    started = _start(client).json()  # 1 Gemini call
    for _ in range(7):
        usage.reserve_gemini_call("other users")  # 8 of 10 used

    refused = _start(client)
    assert refused.status_code == 429
    assert refused.json()["code"] == "new_work_closed"
    assert _used(usage.SCOPE_INTERVIEWS) == 1  # the refused start was not counted

    # An answer needs 3 calls; only 2 remain, so it is refused at the cap instead.
    blocked = _answer(client, started["interview_id"], started["turn_id"])
    assert blocked.status_code == 429
    assert blocked.json()["code"] == "daily_ai_capacity"


def test_an_answer_in_progress_is_accepted_after_new_work_closes(client, mocked_ai, monkeypatch, api_session):
    monkeypatch.setattr(config, "DAILY_GEMINI_CALLS", 20)
    started = _start(client).json()
    for _ in range(15):
        usage.reserve_gemini_call("other users")  # 16 of 20: new work is closed

    assert _start(client).status_code == 429
    accepted = _answer(client, started["interview_id"], started["turn_id"])
    assert accepted.status_code == 200


def test_a_refused_answer_leaves_the_turn_waiting_for_a_retry(client, mocked_ai, monkeypatch, api_session):
    started = _start(client).json()
    monkeypatch.setattr(config, "DAILY_GEMINI_CALLS", 1)  # already used by the opening question

    response = _answer(client, started["interview_id"], started["turn_id"])

    assert response.status_code == 429
    turn = api_session.get(InterviewTurn, started["turn_id"])
    assert turn.answer is None


def test_the_last_allowed_answer_finishes_the_interview_without_another_question(
    client, mocked_ai, monkeypatch, api_session
):
    monkeypatch.setattr(config, "MAX_ANSWERS_PER_INTERVIEW", 2)
    started = _start(client).json()
    assert started["max_answers"] == 2
    first = _answer(client, started["interview_id"], started["turn_id"])
    assert first.status_code == 200
    assert first.json()["interview_completed"] is False
    assert first.json()["next_question"] is not None
    questions_before = mocked_ai.call_count

    last = _answer(client, started["interview_id"], first.json()["next_turn_id"])

    assert last.status_code == 200
    body = last.json()
    assert body["interview_completed"] is True
    assert body["status"] == "completed"
    assert body["next_turn_id"] is None
    assert body["next_question"] is None
    assert body["answered_turn"]["turn_number"] == 2
    assert body["interviewer_decision"]["action"] == "CONCLUDE_TOPIC"
    assert mocked_ai.call_count == questions_before  # no third question was generated
    turns = api_session.query(InterviewTurn).filter_by(interview_id=started["interview_id"]).all()
    assert len(turns) == 2 and all(turn.answer for turn in turns)
    # The assessment was created as part of finishing.
    assert client.get(f"/api/v1/interviews/{started['interview_id']}/assessment").status_code == 200
    state = client.get(f"/api/v1/interviews/{started['interview_id']}").json()
    assert state["status"] == "completed" and state["current_question"] is None
    assert state["max_answers"] == 2


def test_the_last_answer_uses_only_the_analysis_call(client, mocked_ai, monkeypatch):
    monkeypatch.setattr(config, "MAX_ANSWERS_PER_INTERVIEW", 1)
    started = _start(client).json()
    before = usage._read(usage.SCOPE_GEMINI_CALLS, usage.SITE_WIDE, usage.gemini_day())

    assert _answer(client, started["interview_id"], started["turn_id"]).json()["interview_completed"]

    # Analysis only: no decision and no next question (the summary falls back to
    # its template in this test because the model client is mocked out).
    assert usage._read(usage.SCOPE_GEMINI_CALLS, usage.SITE_WIDE, usage.gemini_day()) - before == 1


def test_a_finished_interview_refuses_further_answers(client, mocked_ai, monkeypatch):
    monkeypatch.setattr(config, "MAX_ANSWERS_PER_INTERVIEW", 1)
    started = _start(client).json()
    assert _answer(client, started["interview_id"], started["turn_id"]).status_code == 200

    again = _answer(client, started["interview_id"], started["turn_id"])
    assert again.status_code == 409
    assert "already been completed" in again.json()["detail"]


def test_an_interview_already_past_the_limit_is_refused(client, mocked_ai, monkeypatch):
    """Interviews started under a higher limit can't keep going past a lowered one."""
    started = _start(client).json()
    first = _answer(client, started["interview_id"], started["turn_id"]).json()
    second = _answer(client, started["interview_id"], first["next_turn_id"]).json()
    monkeypatch.setattr(config, "MAX_ANSWERS_PER_INTERVIEW", 2)

    refused = _answer(client, started["interview_id"], second["next_turn_id"])
    assert refused.status_code == 409
    assert "limit of 2 answers" in refused.json()["detail"]


def test_paused_ai_refuses_starts_but_reading_still_works(client, mocked_ai, monkeypatch):
    monkeypatch.setattr(config, "AI_FEATURES_ENABLED", False)

    refused = _start(client)
    assert refused.status_code == 503
    assert refused.json()["code"] == "ai_paused"
    assert "paused" in refused.json()["detail"]
    assert "reset_at" not in refused.json()
    assert client.get("/api/v1/interviews").status_code == 200


def test_a_busy_minute_is_reported_as_busy_not_as_a_failure(client, mocked_ai, monkeypatch):
    monkeypatch.setattr(config, "GEMINI_CALLS_PER_MINUTE", 1)
    monkeypatch.setattr(usage, "BUSY_WAIT_SECONDS", 0.0)
    usage.reserve_gemini_call("another user")

    response = _start(client)

    assert response.status_code == 429
    assert response.json()["code"] == "ai_busy"
    assert response.json()["detail"].startswith("Lots of people are interviewing right now")
    assert _used(usage.SCOPE_INTERVIEWS) == 0  # handed back: the failure was ours


def test_an_unreadable_counter_refuses_the_start(client, mocked_ai):
    broken = create_engine("sqlite://")
    usage.use_session_factory(sessionmaker(bind=broken))

    response = _start(client)

    assert response.status_code == 503
    assert response.json()["code"] == "usage_unavailable"
    mocked_ai.assert_not_called()


# --- uploads ----------------------------------------------------------------------


@pytest.fixture
def stored(monkeypatch):
    upload = MagicMock()
    monkeypatch.setattr(resume_storage, "upload_resume_pdf", upload)
    monkeypatch.setattr(resume_storage, "delete_resume_pdf", MagicMock())
    return upload


def test_the_daily_upload_limit_returns_429(client, stored, monkeypatch):
    monkeypatch.setattr(config, "DAILY_UPLOADS_PER_USER", 1)
    monkeypatch.setattr(ResumeProcessor, "process_resume", MagicMock(return_value=_profile()))

    assert _upload(client).status_code == 200
    refused = _upload(client)
    assert refused.status_code == 429
    assert refused.json()["code"] == "daily_uploads_limit"


def test_a_file_that_is_not_a_pdf_is_never_counted(client, stored):
    response = client.post(
        "/api/v1/resumes/upload", files={"file": ("resume.pdf", b"not a pdf", "application/pdf")}
    )
    assert response.status_code == 415
    assert _used(usage.SCOPE_UPLOADS) == 0


def test_an_unreadable_pdf_keeps_its_count(client, stored, monkeypatch):
    monkeypatch.setattr(
        ResumeProcessor, "process_resume", MagicMock(side_effect=PDFExtractionError("No text found"))
    )
    assert _upload(client).status_code == 422
    assert _used(usage.SCOPE_UPLOADS) == 1


def test_a_pdf_over_15_pages_gets_413_with_its_reason_and_keeps_its_count(client, stored, monkeypatch):
    from pdf_support import text_pdf

    monkeypatch.setattr(LLMClient, "__init__", lambda self: None)
    analyze = MagicMock()
    monkeypatch.setattr(LLMClient, "generate_structured", analyze, raising=False)
    pdf = text_pdf([[f"Page {n}"] for n in range(1, 17)])

    response = client.post("/api/v1/resumes/upload", files={"file": ("long.pdf", pdf, "application/pdf")})

    assert response.status_code == 413
    assert response.json() == {
        "detail": "Resume PDFs can be at most 15 pages; this one has 16.",
        "code": "resume_too_long",
    }
    analyze.assert_not_called()
    stored.assert_not_called()
    assert _used(usage.SCOPE_UPLOADS) == 1


def test_a_file_gemini_refused_to_read_keeps_its_count(client, stored, monkeypatch):
    blocked = ValueError("Failed to analyze resume")
    blocked.__cause__ = ContentBlockedError("refused (finish reason: SAFETY)")
    monkeypatch.setattr(ResumeProcessor, "process_resume", MagicMock(side_effect=blocked))

    response = _upload(client)

    assert response.status_code == 422
    assert _used(usage.SCOPE_UPLOADS) == 1


def test_a_gemini_outage_hands_the_upload_back(client, stored, monkeypatch):
    outage = ValueError("Failed to analyze resume")
    outage.__cause__ = LLMUnavailableError("503 from Gemini")
    monkeypatch.setattr(ResumeProcessor, "process_resume", MagicMock(side_effect=outage))

    assert _upload(client).status_code == 502
    assert _used(usage.SCOPE_UPLOADS) == 0


def test_a_storage_failure_hands_the_upload_back(client, stored, monkeypatch, api_session):
    monkeypatch.setattr(ResumeProcessor, "process_resume", MagicMock(return_value=_profile()))
    stored.side_effect = resume_storage.StorageUploadError("bucket unreachable")

    assert _upload(client).status_code == 502
    assert _used(usage.SCOPE_UPLOADS) == 0
    assert api_session.query(Resume).count() == 0


def test_paused_ai_refuses_uploads(client, stored, monkeypatch):
    monkeypatch.setattr(config, "AI_FEATURES_ENABLED", False)
    assert _upload(client).status_code == 503


# --- status -----------------------------------------------------------------------


def test_usage_status_reports_what_is_left(client, mocked_ai, monkeypatch):
    monkeypatch.setattr(config, "DAILY_INTERVIEWS_PER_USER", 3)
    monkeypatch.setattr(config, "DAILY_UPLOADS_PER_USER", 5)
    _start(client)

    body = client.get("/api/v1/usage").json()

    assert body["ai_enabled"] is True
    assert body["new_work_open"] is True
    assert body["interviews_used"] == 1
    assert body["interviews_limit"] == 3
    assert body["uploads_used"] == 0
    assert body["uploads_limit"] == 5
    assert body["max_answers_per_interview"] == config.MAX_ANSWERS_PER_INTERVIEW
    assert body["user_reset_at"].endswith("Z")
    assert body["ai_reset_at"].endswith("Z")


def test_usage_status_requires_sign_in(api_session):
    with TestClient(app) as anonymous:
        assert anonymous.get("/api/v1/usage").status_code == 401


# --- profiles and candidates a client sends itself --------------------------------


def _candidate(client: TestClient):
    return client.post("/api/v1/candidates", json={"full_name": "Jane Doe", "email": "jane@example.com"})


def _save_profile(client: TestClient, candidate_id: str):
    return client.post(
        "/api/v1/resumes", json={"candidate_id": candidate_id, "profile": _profile().model_dump(mode="json")}
    )


def test_the_daily_candidate_limit_returns_429(client, monkeypatch):
    monkeypatch.setattr(config, "DAILY_CANDIDATES_PER_USER", 1)
    assert _candidate(client).status_code == 200

    refused = _candidate(client)
    assert refused.status_code == 429
    assert refused.json()["code"] == "daily_candidates_limit"
    assert refused.json()["detail"] == "You've created 1 candidate today, the daily limit."
    assert refused.json()["reset_at"].endswith("Z")


def test_a_candidate_that_fails_to_save_is_handed_back(client, monkeypatch):
    from app.db.repositories import candidate_repository

    monkeypatch.setattr(candidate_repository, "create_candidate", MagicMock(side_effect=RuntimeError("db")))
    with pytest.raises(RuntimeError):
        _candidate(client)
    assert _used(usage.SCOPE_CANDIDATES) == 0


def test_the_daily_profile_limit_covers_post_resumes(client, monkeypatch):
    monkeypatch.setattr(config, "DAILY_PROFILES_PER_USER", 1)
    candidate_id = _candidate(client).json()["id"]
    assert _save_profile(client, candidate_id).status_code == 200

    refused = _save_profile(client, candidate_id)
    assert refused.status_code == 429
    assert refused.json()["code"] == "daily_profiles_limit"
    assert refused.json()["detail"] == "You've saved 1 resume profile today, the daily limit."


def test_a_profile_for_an_unknown_candidate_is_not_counted(client):
    assert _save_profile(client, "does-not-exist").status_code == 404
    assert _used(usage.SCOPE_PROFILES) == 0


def test_a_profile_that_fails_to_save_is_handed_back(client, monkeypatch):
    from app.db.repositories import resume_repository

    candidate_id = _candidate(client).json()["id"]
    monkeypatch.setattr(resume_repository, "create_resume", MagicMock(side_effect=RuntimeError("db")))
    with pytest.raises(RuntimeError):
        _save_profile(client, candidate_id)
    assert _used(usage.SCOPE_PROFILES) == 0


def test_an_interview_with_an_inline_profile_counts_as_a_saved_profile(client, mocked_ai, monkeypatch):
    monkeypatch.setattr(config, "DAILY_PROFILES_PER_USER", 1)
    assert _start(client).status_code == 200
    assert _used(usage.SCOPE_PROFILES) == 1

    refused = _start(client)
    assert refused.status_code == 429
    assert refused.json()["code"] == "daily_profiles_limit"
    assert _used(usage.SCOPE_INTERVIEWS) == 1  # the refused start used no interview


def test_an_inline_profile_interview_that_fails_hands_the_profile_back(client, mocked_ai, api_session):
    mocked_ai.side_effect = ValueError("model returned nothing")
    assert _start(client).status_code == 502
    assert _used(usage.SCOPE_PROFILES) == 0
    assert api_session.query(Resume).count() == 0


def test_an_interview_over_the_interview_limit_hands_the_profile_back(client, mocked_ai, monkeypatch):
    monkeypatch.setattr(config, "DAILY_INTERVIEWS_PER_USER", 0)
    assert _start(client).status_code == 429
    assert _used(usage.SCOPE_PROFILES) == 0


def test_an_interview_from_a_stored_resume_is_not_a_new_profile(client, mocked_ai, monkeypatch):
    candidate_id = _candidate(client).json()["id"]
    resume_id = _save_profile(client, candidate_id).json()["resume_id"]
    assert _used(usage.SCOPE_PROFILES) == 1
    started = client.post(
        "/api/v1/interviews", json={"resume_id": resume_id, "objective": "Machine Learning", "difficulty": "medium"}
    )
    assert started.status_code == 200
    assert _used(usage.SCOPE_PROFILES) == 1

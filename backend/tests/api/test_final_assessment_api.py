"""API tests for the final interview assessment."""

from collections.abc import Iterator
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.ai.answer_intelligence.answer_analyzer import AnswerAnalyzer
from app.ai.interviewer_brain.reasoning_engine import InterviewReasoningEngine
from app.ai.llm.client import LLMClient
from app.ai.question_engine.generator import QuestionGenerator
from app.core.security import get_current_user
from app.db.base import Base
from app.db.database import get_session
from app.db.models import InterviewAssessment
from app.db.repositories import assessment_repository, candidate_repository, interview_repository
from app.db.supabase_auth import AuthenticatedUser
from app.main import app
from app.services.interview import assessment_service
from app.schemas.answer import AnswerAnalysis, ResumeClaimRelationship
from app.schemas.assessment import FinalAssessment
from app.schemas.interview_decision import InterviewDecision
from app.schemas.question import GeneratedQuestion
from app.schemas.resume import CandidateIdentity, CandidateProfile, Claim, Skill

CLAIM_TEXT = "Improved model accuracy by 18%"
TEST_USER = AuthenticatedUser(id="test-user-1", email="tester@example.com", access_token="test-token")


@pytest.fixture
def api_session() -> Iterator[Session]:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)
    session = factory()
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
        claims=[
            Claim(
                claim_text=CLAIM_TEXT,
                category="quantitative",
                context="Sentiment analysis project",
                resume_evidence=f"{CLAIM_TEXT}.",
            )
        ],
    )


def _question(text: str, target_concept: str, intent: str = "EXPLORE_RELATED_CONCEPT") -> GeneratedQuestion:
    return GeneratedQuestion(
        question=text,
        target_concept=target_concept,
        difficulty="medium",
        intent=intent,
        evaluation_focus=[target_concept],
    )


def _analysis(claim_text: str | None = CLAIM_TEXT) -> AnswerAnalysis:
    return AnswerAnalysis(
        technical_correctness="correct",
        demonstrated_concepts=["fine_tuning"],
        missing_concepts=["tokenization"],
        incorrect_concepts=[],
        reasoning_quality="strong",
        answer_relevance="high",
        technical_depth="deep",
        completeness="complete",
        unsupported_claims=[],
        resume_claim_relationships=(
            [ResumeClaimRelationship(claim_text=claim_text, relationship="supports", evidence="Lift reported.")]
            if claim_text
            else []
        ),
        recommended_actions=["probe_deeper"],
        evidence=["Candidate described fine-tuning.", "Gave a concrete metric.", "Named the dataset."],
    )


def _decision() -> InterviewDecision:
    return InterviewDecision(
        action="DEEPEN",
        target_concept="tokenization",
        reasoning="Tokenization needs more evidence.",
        reasoning_evidence=["No tokenizer named."],
        difficulty_direction="maintain",
        confidence="medium",
    )


@pytest.fixture
def mocked_ai(monkeypatch):
    monkeypatch.setattr(LLMClient, "__init__", lambda self: None)
    opening = _question("How did you build the sentiment model?", "Machine Learning")
    follow_up = _question("Which tokenizer did you use?", "tokenization", "DEEPEN")
    generate_question = MagicMock(side_effect=[opening, follow_up])
    analyze_answer = MagicMock(return_value=_analysis())
    decide_next_action = MagicMock(return_value=_decision())

    monkeypatch.setattr(QuestionGenerator, "generate_question", generate_question)
    monkeypatch.setattr(AnswerAnalyzer, "analyze_answer", analyze_answer)
    monkeypatch.setattr(InterviewReasoningEngine, "decide_next_action", decide_next_action)

    return {"generate_question": generate_question, "analyze_answer": analyze_answer}


def _completed_interview(client: TestClient) -> dict:
    """Drive a real interview through the API to a completed state with one answered turn."""
    candidate = client.post("/api/v1/candidates", json={"full_name": "Jane Doe"}).json()
    resume = client.post(
        "/api/v1/resumes",
        json={"candidate_id": candidate["id"], "profile": _profile().model_dump(mode="json")},
    ).json()
    started = client.post(
        "/api/v1/interviews",
        json={"resume_id": resume["resume_id"], "objective": "Machine Learning", "difficulty": "medium"},
    ).json()
    client.post(
        f"/api/v1/interviews/{started['interview_id']}/answers",
        json={"turn_id": started["turn_id"], "answer": "I fine-tuned BERT on support tickets."},
    )
    client.post(f"/api/v1/interviews/{started['interview_id']}/complete")
    return started


def test_generate_assessment_for_completed_interview_succeeds(
    client: TestClient, mocked_ai
):
    started = _completed_interview(client)

    response = client.post(f"/api/v1/interviews/{started['interview_id']}/assessment")

    assert response.status_code == 200
    body = response.json()
    assert body["interview_id"] == started["interview_id"]
    assert body["turns_assessed"] == 1
    assert body["strengths"]
    assert body["weaknesses"]
    assert body["summary"]
    for field in (
        "overall_score",
        "technical_knowledge",
        "knowledge_depth",
        "problem_solving",
        "communication",
    ):
        assert 0 <= body[field] <= 100
    assert body["resume_claim_accuracy"] is None or 0 <= body["resume_claim_accuracy"] <= 100


def test_assessment_is_rejected_for_a_created_interview(client: TestClient, api_session: Session):
    candidate = candidate_repository.create_candidate(
        api_session, full_name="Jane Doe", owner_user_id=TEST_USER.id
    )
    interview = interview_repository.create_interview(
        api_session, candidate_id=candidate.id, objective="Machine Learning", difficulty="medium"
    )
    api_session.commit()

    response = client.post(f"/api/v1/interviews/{interview.id}/assessment")

    assert response.status_code == 409


def test_assessment_is_rejected_for_an_in_progress_interview(client: TestClient, mocked_ai):
    candidate = client.post("/api/v1/candidates", json={"full_name": "Jane Doe"}).json()
    resume = client.post(
        "/api/v1/resumes",
        json={"candidate_id": candidate["id"], "profile": _profile().model_dump(mode="json")},
    ).json()
    started = client.post(
        "/api/v1/interviews",
        json={"resume_id": resume["resume_id"], "objective": "Machine Learning"},
    ).json()

    response = client.post(f"/api/v1/interviews/{started['interview_id']}/assessment")

    assert response.status_code == 409


def test_assessment_for_unknown_interview_returns_404(client: TestClient):
    response = client.post("/api/v1/interviews/missing/assessment")

    assert response.status_code == 404


def test_get_assessment_returns_404_when_automatic_generation_failed(
    client: TestClient, mocked_ai, monkeypatch
):
    monkeypatch.setattr(
        assessment_service, "generate_assessment", MagicMock(side_effect=RuntimeError("boom"))
    )
    started = _completed_interview(client)

    response = client.get(f"/api/v1/interviews/{started['interview_id']}/assessment")

    assert response.status_code == 404


# --- Automatic assessment on completion ---------------------------------------------


def test_completing_an_interview_creates_its_assessment(
    client: TestClient, api_session: Session, mocked_ai
):
    started = _completed_interview(client)

    response = client.get(f"/api/v1/interviews/{started['interview_id']}/assessment")

    assert response.status_code == 200
    assert response.json()["turns_assessed"] == 1
    assert api_session.query(InterviewAssessment).count() == 1


def test_completion_is_saved_and_no_transaction_is_open_during_the_model_call(
    client: TestClient, api_session: Session, mocked_ai, monkeypatch
):
    real_generate = assessment_service.generate_assessment
    seen: dict = {}

    def observing_generate(interview_id, objective, inputs):
        seen["in_transaction"] = api_session.in_transaction()
        seen["status"] = interview_repository.get_interview(api_session, interview_id).status
        api_session.rollback()
        return real_generate(interview_id, objective, inputs)

    monkeypatch.setattr(assessment_service, "generate_assessment", observing_generate)
    _completed_interview(client)

    assert seen == {"in_transaction": False, "status": "completed"}
    assert api_session.query(InterviewAssessment).count() == 1


def test_a_failed_automatic_assessment_still_completes_and_can_be_retried(
    client: TestClient, api_session: Session, mocked_ai, monkeypatch
):
    real_generate = assessment_service.generate_assessment
    monkeypatch.setattr(
        assessment_service, "generate_assessment", MagicMock(side_effect=RuntimeError("Gemini down"))
    )
    started = _completed_interview(client)
    interview_id = started["interview_id"]

    assert client.get(f"/api/v1/interviews/{interview_id}").json()["status"] == "completed"
    assert api_session.query(InterviewAssessment).count() == 0

    monkeypatch.setattr(assessment_service, "generate_assessment", real_generate)
    retried = client.post(f"/api/v1/interviews/{interview_id}/assessment")
    again = client.post(f"/api/v1/interviews/{interview_id}/assessment")

    assert retried.status_code == 200
    assert again.json()["overall_score"] == retried.json()["overall_score"]
    assert api_session.query(InterviewAssessment).count() == 1


def test_completing_without_answers_completes_without_an_assessment(
    client: TestClient, api_session: Session, mocked_ai
):
    candidate = client.post("/api/v1/candidates", json={"full_name": "Jane Doe"}).json()
    resume = client.post(
        "/api/v1/resumes",
        json={"candidate_id": candidate["id"], "profile": _profile().model_dump(mode="json")},
    ).json()
    started = client.post(
        "/api/v1/interviews",
        json={"resume_id": resume["resume_id"], "objective": "Machine Learning"},
    ).json()

    response = client.post(f"/api/v1/interviews/{started['interview_id']}/complete")

    assert response.status_code == 200
    assert response.json()["status"] == "completed"
    assert api_session.query(InterviewAssessment).count() == 0


def test_a_concurrent_save_returns_the_stored_assessment_instead_of_a_duplicate(
    client: TestClient, api_session: Session, mocked_ai, monkeypatch
):
    started = _completed_interview(client)
    interview_id = started["interview_id"]
    stored = client.get(f"/api/v1/interviews/{interview_id}/assessment").json()

    # The other request's row exists, but this request checked before it was committed.
    real_get = assessment_repository.get_assessment
    calls = {"count": 0}

    def get_missing_once(session, wanted_id):
        calls["count"] += 1
        return None if calls["count"] == 1 else real_get(session, wanted_id)

    monkeypatch.setattr(assessment_repository, "get_assessment", get_missing_once)
    duplicate = FinalAssessment.model_validate({**stored, "overall_score": 1, "created_at": None})

    row = assessment_service.save_assessment_once(api_session, interview_id, duplicate)

    assert row.overall_score == stored["overall_score"]
    assert api_session.query(InterviewAssessment).count() == 1


def test_the_analyser_is_given_the_concepts_tracked_so_far(client: TestClient, mocked_ai):
    mocked_ai["generate_question"].side_effect = [
        _question("How did you build the sentiment model?", "Machine Learning"),
        _question("Which tokenizer did you use?", "tokenization", "DEEPEN"),
        _question("Why that tokenizer?", "tokenization", "DEEPEN"),
    ]
    candidate = client.post("/api/v1/candidates", json={"full_name": "Jane Doe"}).json()
    resume = client.post(
        "/api/v1/resumes",
        json={"candidate_id": candidate["id"], "profile": _profile().model_dump(mode="json")},
    ).json()
    started = client.post(
        "/api/v1/interviews",
        json={"resume_id": resume["resume_id"], "objective": "Machine Learning"},
    ).json()
    first = client.post(
        f"/api/v1/interviews/{started['interview_id']}/answers",
        json={"turn_id": started["turn_id"], "answer": "I fine-tuned BERT."},
    ).json()
    client.post(
        f"/api/v1/interviews/{started['interview_id']}/answers",
        json={"turn_id": first["next_turn_id"], "answer": "WordPiece."},
    )

    first_call, second_call = mocked_ai["analyze_answer"].call_args_list
    assert first_call.kwargs["known_concepts"] == []
    assert second_call.kwargs["known_concepts"] == ["fine_tuning", "tokenization"]


def test_stale_running_notes_are_rebuilt_from_the_latest_state_on_load(
    client: TestClient, api_session: Session, mocked_ai
):
    started = _completed_interview(client)
    turn = interview_repository.get_turns(api_session, started["interview_id"])[0]
    turn.knowledge_state = {
        **turn.knowledge_state,
        "summary": "Needs follow-up: fine_tuning.",
    }
    api_session.commit()

    body = client.get(f"/api/v1/interviews/{started['interview_id']}").json()

    assert "Needs follow-up: fine_tuning" not in body["knowledge_state"]["summary"]
    assert "Needs follow-up: tokenization." in body["knowledge_state"]["summary"]


def test_get_assessment_for_unknown_interview_returns_404(client: TestClient):
    response = client.get("/api/v1/interviews/missing/assessment")

    assert response.status_code == 404


def test_assessment_persists_and_get_returns_the_same_data(
    client: TestClient, api_session: Session, mocked_ai
):
    started = _completed_interview(client)

    generated = client.post(f"/api/v1/interviews/{started['interview_id']}/assessment").json()
    fetched = client.get(f"/api/v1/interviews/{started['interview_id']}/assessment").json()

    assert {k: v for k, v in generated.items() if k != "created_at"} == {
        k: v for k, v in fetched.items() if k != "created_at"
    }
    assert api_session.query(InterviewAssessment).count() == 1


def test_repeated_generate_calls_do_not_create_duplicate_assessments(
    client: TestClient, api_session: Session, mocked_ai
):
    started = _completed_interview(client)

    first = client.post(f"/api/v1/interviews/{started['interview_id']}/assessment").json()
    second = client.post(f"/api/v1/interviews/{started['interview_id']}/assessment").json()

    assert {k: v for k, v in first.items() if k != "created_at"} == {
        k: v for k, v in second.items() if k != "created_at"
    }
    assert api_session.query(InterviewAssessment).count() == 1


def test_assessment_rejected_when_interview_has_no_answered_turns(
    client: TestClient, mocked_ai
):
    candidate = client.post("/api/v1/candidates", json={"full_name": "Jane Doe"}).json()
    resume = client.post(
        "/api/v1/resumes",
        json={"candidate_id": candidate["id"], "profile": _profile().model_dump(mode="json")},
    ).json()
    started = client.post(
        "/api/v1/interviews",
        json={"resume_id": resume["resume_id"], "objective": "Machine Learning"},
    ).json()
    client.post(f"/api/v1/interviews/{started['interview_id']}/complete")

    response = client.post(f"/api/v1/interviews/{started['interview_id']}/assessment")

    assert response.status_code == 422


def test_assessment_does_not_expose_internal_reasoning_fields(client: TestClient, mocked_ai):
    started = _completed_interview(client)

    body = client.post(f"/api/v1/interviews/{started['interview_id']}/assessment").json()

    assert "reasoning" not in body
    assert "reasoning_evidence" not in body
    assert "chain_of_thought" not in body

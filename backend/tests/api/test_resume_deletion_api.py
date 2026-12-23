"""API tests for listing and deleting a user's resumes (and everything built on them)."""

from collections.abc import Iterator
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.security import get_current_user
from app.db import storage as resume_storage
from app.db.base import Base
from app.db.database import get_session
from app.db.models import (
    Candidate,
    Interview,
    InterviewAssessment,
    InterviewTurn,
    Resume,
    ResumeClaim,
)
from app.db.repositories import candidate_repository, interview_repository, resume_repository
from app.db.supabase_auth import AuthenticatedUser
from app.main import app
from app.schemas.question import GeneratedQuestion
from app.schemas.resume import CandidateIdentity, CandidateProfile, Claim, Experience
from app.services import usage

OWNER = AuthenticatedUser(id="owner-1", email="owner@example.com", access_token="t1")
STRANGER = AuthenticatedUser(id="stranger-2", email="stranger@example.com", access_token="t2")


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
def signed_in(api_session: Session):
    """A client factory: client(user) signs the requests in as that user."""

    def override_get_session() -> Iterator[Session]:
        try:
            yield api_session
            api_session.commit()
        except Exception:
            api_session.rollback()
            raise

    app.dependency_overrides[get_session] = override_get_session
    clients: list[TestClient] = []

    def make(user: AuthenticatedUser) -> TestClient:
        app.dependency_overrides[get_current_user] = lambda: user
        client = TestClient(app)
        clients.append(client)
        return client

    yield make
    app.dependency_overrides.clear()


@pytest.fixture
def storage_delete(monkeypatch) -> MagicMock:
    remove = MagicMock()
    monkeypatch.setattr(resume_storage, "remove_resume_pdf", remove)
    return remove


def _profile(name: str = "Jane Doe") -> CandidateProfile:
    return CandidateProfile(
        identity=CandidateIdentity(full_name=name, email="jane@example.com"),
        experience=[Experience(company="Acme", position="Data Scientist")],
        claims=[
            Claim(claim_text="Cut latency by 40%", category="quantitative", resume_evidence="Cut latency by 40%.")
        ],
    )


def _resume(session: Session, owner: str, *, candidate_id: str | None = None, pdf: bool = True) -> Resume:
    if candidate_id is None:
        candidate_id = candidate_repository.create_candidate(
            session, full_name="Jane Doe", email="jane@example.com", owner_user_id=owner
        ).id
    resume = resume_repository.create_resume(
        session,
        candidate_id,
        _profile(),
        storage_path=f"{candidate_id}/resume.pdf" if pdf else None,
    )
    session.commit()
    return resume


def _interview(session: Session, resume: Resume, *, assessed: bool = True) -> Interview:
    interview = interview_repository.create_interview(
        session, candidate_id=resume.candidate_id, objective="ML", difficulty="medium", resume_id=resume.id
    )
    interview_repository.add_question_turn(
        session,
        interview.id,
        GeneratedQuestion(
            question="How?", target_concept="ML", difficulty="medium", intent="EXPLORE_RELATED_CONCEPT",
            evaluation_focus=["ML"],
        ),
    )
    if assessed:
        session.add(
            InterviewAssessment(
                interview_id=interview.id, overall_score=70, technical_knowledge=70, knowledge_depth=70,
                problem_solving=70, communication=70, resume_claim_accuracy=None, strengths=[],
                weaknesses=[], summary="Fine.", turns_assessed=1,
            )
        )
    session.commit()
    return interview


def _count(session: Session, model) -> int:
    session.expire_all()
    return session.query(model).count()


# --- listing ----------------------------------------------------------------------


def test_list_shows_only_the_users_own_resumes_newest_first(signed_in, api_session):
    older = _resume(api_session, OWNER.id)
    older.created_at = datetime.now(timezone.utc) - timedelta(days=1)
    api_session.commit()
    newer = _resume(api_session, OWNER.id)
    _interview(api_session, newer)
    _interview(api_session, newer)
    _resume(api_session, STRANGER.id)

    body = signed_in(OWNER).get("/api/v1/resumes").json()

    assert [item["resume_id"] for item in body["items"]] == [newer.id, older.id]
    first = body["items"][0]
    assert first["full_name"] == "Jane Doe"
    assert first["headline"] == "Data Scientist at Acme"
    assert first["interview_count"] == 2
    assert first["has_stored_pdf"] is True
    assert first["uploaded_at"].endswith("Z") or first["uploaded_at"].endswith("+00:00")
    assert body["items"][1]["interview_count"] == 0


def test_list_requires_sign_in(api_session):
    with TestClient(app) as anonymous:
        assert anonymous.get("/api/v1/resumes").status_code == 401


# --- deleting ---------------------------------------------------------------------


def test_delete_removes_the_pdf_resume_claims_interviews_and_candidate(signed_in, api_session, storage_delete):
    resume = _resume(api_session, OWNER.id)
    _interview(api_session, resume)
    _interview(api_session, resume, assessed=False)
    path = resume.storage_path

    response = signed_in(OWNER).delete(f"/api/v1/resumes/{resume.id}")

    assert response.status_code == 200
    assert response.json() == {
        "resume_id": resume.id,
        "pdf_deleted": True,
        "interviews_deleted": 2,
        "candidate_deleted": True,
    }
    storage_delete.assert_called_once_with(path)
    for model in (Resume, ResumeClaim, Interview, InterviewTurn, InterviewAssessment, Candidate):
        assert _count(api_session, model) == 0, model.__name__


def test_another_users_resume_looks_missing_and_is_untouched(signed_in, api_session, storage_delete):
    resume = _resume(api_session, OWNER.id)
    _interview(api_session, resume)

    stranger = signed_in(STRANGER)
    refused = stranger.delete(f"/api/v1/resumes/{resume.id}")
    missing = stranger.delete("/api/v1/resumes/does-not-exist")

    assert refused.status_code == missing.status_code == 404
    assert refused.json() == missing.json()
    storage_delete.assert_not_called()
    assert _count(api_session, Resume) == 1
    assert _count(api_session, Interview) == 1


def test_a_storage_failure_deletes_nothing(signed_in, api_session, storage_delete):
    resume = _resume(api_session, OWNER.id)
    _interview(api_session, resume)
    storage_delete.side_effect = resume_storage.StorageDeleteError("bucket unreachable")

    response = signed_in(OWNER).delete(f"/api/v1/resumes/{resume.id}")

    assert response.status_code == 503
    assert "nothing was deleted" in response.json()["detail"]
    assert _count(api_session, Resume) == 1
    assert _count(api_session, Interview) == 1
    assert _count(api_session, Candidate) == 1


def test_a_resume_without_a_stored_pdf_skips_storage(signed_in, api_session, storage_delete):
    resume = _resume(api_session, OWNER.id, pdf=False)

    response = signed_in(OWNER).delete(f"/api/v1/resumes/{resume.id}")

    assert response.status_code == 200
    assert response.json()["pdf_deleted"] is False
    storage_delete.assert_not_called()


def test_the_candidate_stays_while_another_resume_uses_it(signed_in, api_session, storage_delete):
    first = _resume(api_session, OWNER.id)
    second = _resume(api_session, OWNER.id, candidate_id=first.candidate_id)
    kept_interview = _interview(api_session, second)
    _interview(api_session, first)

    response = signed_in(OWNER).delete(f"/api/v1/resumes/{first.id}")

    assert response.json()["candidate_deleted"] is False
    assert response.json()["interviews_deleted"] == 1
    assert _count(api_session, Candidate) == 1
    remaining = api_session.query(Interview).all()
    assert [interview.id for interview in remaining] == [kept_interview.id]
    assert api_session.query(Resume).one().id == second.id


def test_deleting_does_not_hand_back_usage(signed_in, api_session, storage_delete):
    resume = _resume(api_session, OWNER.id)
    usage.reserve_upload(OWNER.id)
    usage.reserve_interview(OWNER.id)

    signed_in(OWNER).delete(f"/api/v1/resumes/{resume.id}")

    status = usage.status_for(OWNER.id)
    assert status.uploads_used == 1
    assert status.interviews_used == 1


def test_a_deleted_resume_cannot_start_an_interview(signed_in, api_session, storage_delete):
    resume = _resume(api_session, OWNER.id)
    client = signed_in(OWNER)
    client.delete(f"/api/v1/resumes/{resume.id}")

    response = client.post(
        "/api/v1/interviews", json={"resume_id": resume.id, "objective": "ML", "difficulty": "medium"}
    )
    assert response.status_code == 404


# --- storage ----------------------------------------------------------------------


@pytest.fixture
def configured_storage(monkeypatch):
    monkeypatch.setattr(resume_storage, "SUPABASE_URL", "https://project.supabase.co")
    monkeypatch.setattr(resume_storage, "SUPABASE_SERVICE_ROLE_KEY", "service-role-key")
    monkeypatch.setattr(resume_storage, "SUPABASE_RESUME_BUCKET", "resumes")


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(200, json=[{"name": "c/r.pdf"}]),
        httpx.Response(404),
        httpx.Response(400, json={"statusCode": "404", "error": "not_found", "message": "Object not found"}),
    ],
)
def test_remove_pdf_treats_an_already_missing_file_as_deleted(configured_storage, monkeypatch, response):
    delete = MagicMock(return_value=response)
    monkeypatch.setattr(httpx, "delete", delete)

    resume_storage.remove_resume_pdf("c/r.pdf")

    assert delete.call_args.args[0] == "https://project.supabase.co/storage/v1/object/resumes/c/r.pdf"


@pytest.mark.parametrize(
    "outcome",
    [
        MagicMock(return_value=httpx.Response(500)),
        MagicMock(return_value=httpx.Response(403, json={"statusCode": "403", "error": "Unauthorized"})),
        MagicMock(side_effect=httpx.ConnectTimeout("timed out")),
    ],
)
def test_remove_pdf_raises_when_deletion_is_not_confirmed(configured_storage, monkeypatch, outcome):
    monkeypatch.setattr(httpx, "delete", outcome)
    with pytest.raises(resume_storage.StorageDeleteError):
        resume_storage.remove_resume_pdf("c/r.pdf")


def test_remove_pdf_raises_when_storage_is_not_configured(monkeypatch):
    # The API tests run as a configured deployment (conftest.py); this one opts out,
    # as the upload refusal test does, instead of relying on the developer's .env.
    monkeypatch.setattr(resume_storage, "is_configured", lambda: False)
    delete = MagicMock()
    monkeypatch.setattr(httpx, "delete", delete)
    with pytest.raises(resume_storage.StorageDeleteError):
        resume_storage.remove_resume_pdf("c/r.pdf")
    delete.assert_not_called()


def test_list_includes_experience_and_a_suggested_difficulty(signed_in, api_session):
    undated = _resume(api_session, OWNER.id)
    dated = _resume(api_session, OWNER.id)
    profile = dict(dated.profile)
    profile["experience"] = [
        {"company": "Acme", "position": "Engineer", "start_date": "Jan 2015", "end_date": "Dec 2022"}
    ]
    dated.profile = profile
    broken = _resume(api_session, OWNER.id)
    broken.profile = {"identity": {"full_name": "Old"}, "experience": "not a list"}
    api_session.commit()

    items = {item["resume_id"]: item for item in signed_in(OWNER).get("/api/v1/resumes").json()["items"]}

    assert items[dated.id]["experience_years"] == 8.0
    assert items[dated.id]["suggested_difficulty"] == "hard"
    assert items[undated.id]["experience_years"] is None
    assert items[undated.id]["suggested_difficulty"] is None
    assert items[broken.id]["experience_years"] is None

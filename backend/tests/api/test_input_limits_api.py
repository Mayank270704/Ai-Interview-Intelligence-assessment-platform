"""API tests for the input limits: field lengths, profile sizes and request body size."""

from collections.abc import Iterator

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.v1.interviews import MAX_VIDEO_ANSWER_BYTES, MAX_VOICE_ANSWER_BYTES
from app.api.v1.resumes import MAX_RESUME_UPLOAD_BYTES
from app.core.input_limits import FORM_OVERHEAD_BYTES, MAX_JSON_REQUEST_BYTES
from app.core.request_size import RequestSizeLimitMiddleware, upload_limits
from app.core.security import get_current_user
from app.db.base import Base
from app.db.database import get_session
from app.db.supabase_auth import AuthenticatedUser
from app.main import app
from app.schemas.resume import CandidateIdentity, CandidateProfile, Project, Skill

TEST_USER = AuthenticatedUser(id="limits-user", email="tester@example.com", access_token="test-token")


@pytest.fixture
def client() -> Iterator[TestClient]:
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine, expire_on_commit=False)()

    def override_get_session() -> Iterator[Session]:
        yield session

    app.dependency_overrides[get_session] = override_get_session
    app.dependency_overrides[get_current_user] = lambda: TEST_USER
    try:
        with TestClient(app) as test_client:
            yield test_client
    finally:
        app.dependency_overrides.clear()
        session.close()
        engine.dispose()


def _profile(**changes) -> dict:
    profile = CandidateProfile(
        identity=CandidateIdentity(full_name="Jane Doe", email="jane@example.com"),
        professional_summary="Backend engineer",
        skills=[Skill(name="Python")],
        claims=[],
    ).model_dump(mode="json")
    profile.update(changes)
    return profile


def _refusal(response) -> str:
    assert response.status_code == 422, response.text
    body = response.json()
    assert body["code"] == "input_limit"
    return body["detail"]


# --- answers and objectives -------------------------------------------------------


def test_an_answer_over_8000_characters_is_refused_with_a_clear_message(client):
    response = client.post("/api/v1/interviews/any/answers", json={"turn_id": "t", "answer": "a" * 8_001})
    assert _refusal(response) == "An answer can be at most 8,000 characters; this one has 8,001."


def test_an_answer_of_exactly_8000_characters_passes_the_limit(client):
    response = client.post("/api/v1/interviews/any/answers", json={"turn_id": "t", "answer": "a" * 8_000})
    assert response.status_code == 404  # past validation: the interview doesn't exist


def test_an_objective_over_300_characters_is_refused(client):
    response = client.post(
        "/api/v1/interviews", json={"resume_id": "r", "objective": "a" * 301, "difficulty": "medium"}
    )
    assert _refusal(response) == "The interview objective can be at most 300 characters; this one has 301."


def test_an_objective_of_300_characters_passes_the_limit(client):
    response = client.post(
        "/api/v1/interviews", json={"resume_id": "missing", "objective": "a" * 300, "difficulty": "medium"}
    )
    assert response.status_code == 404


def test_other_invalid_requests_keep_the_usual_field_errors(client):
    response = client.post("/api/v1/interviews/any/answers", json={"turn_id": "t"})
    assert response.status_code == 422
    assert isinstance(response.json()["detail"], list)
    assert "code" not in response.json()


# --- candidates -------------------------------------------------------------------


def test_a_candidate_name_over_200_characters_is_refused(client):
    response = client.post("/api/v1/candidates", json={"full_name": "n" * 201})
    assert _refusal(response) == "The name can be at most 200 characters; this one has 201."


def test_a_candidate_email_over_254_characters_is_refused(client):
    response = client.post("/api/v1/candidates", json={"email": "e" * 250 + "@x.io"})
    assert _refusal(response) == "The email address can be at most 254 characters; this one has 255."


# --- profiles a client sends --------------------------------------------------------


def _start_with(profile: dict):
    return {"candidate_profile": profile, "objective": "Backend", "difficulty": "medium"}


def test_a_profile_text_field_over_its_limit_is_refused(client):
    response = client.post("/api/v1/interviews", json=_start_with(_profile(professional_summary="s" * 3_001)))
    assert _refusal(response) == (
        "The resume profile's professional_summary has 3,001 characters; the maximum is 3,000."
    )


def test_a_nested_profile_field_names_where_it_is(client):
    projects = [Project(name="P", description="d").model_dump(mode="json") for _ in range(3)]
    projects[2]["description"] = "d" * 2_001
    response = client.post("/api/v1/interviews", json=_start_with(_profile(projects=projects)))
    assert _refusal(response) == (
        "The resume profile's projects[2].description has 2,001 characters; the maximum is 2,000."
    )


def test_a_profile_list_over_its_limit_is_refused(client):
    skills = [{"name": f"Skill {i}"} for i in range(151)]
    response = client.post("/api/v1/interviews", json=_start_with(_profile(skills=skills)))
    assert _refusal(response) == "The resume profile's skills list has 151 entries; the maximum is 150."


def test_a_profile_over_100_kb_in_total_is_refused(client):
    # Every field and list is within its own limit; together they are too much.
    projects = [Project(name=f"P{i}", description="d" * 1_990).model_dump(mode="json") for i in range(40)]
    achievements = [{"title": f"A{i}", "description": "d" * 1_990} for i in range(20)]
    response = client.post(
        "/api/v1/interviews", json=_start_with(_profile(projects=projects, achievements=achievements))
    )
    detail = _refusal(response)
    assert detail.startswith("The resume profile is ")
    assert detail.endswith("KB; the maximum is 100 KB.")


def test_post_resumes_checks_the_profile_too(client):
    response = client.post(
        "/api/v1/resumes", json={"candidate_id": "c", "profile": _profile(professional_summary="s" * 3_001)}
    )
    assert "professional_summary" in _refusal(response)


# --- request body size --------------------------------------------------------------


def test_a_json_body_declared_over_256_kb_is_refused_before_it_is_read(client):
    response = client.post(
        "/api/v1/interviews",
        content=b"{" + b" " * MAX_JSON_REQUEST_BYTES + b"}",
        headers={"content-type": "application/json"},
    )
    assert response.status_code == 413
    assert response.json() == {"detail": "This request is too large: the limit is 256 KB.", "code": "input_limit"}


def test_a_streamed_body_without_content_length_is_cut_off_at_the_limit(client):
    def chunks():
        for _ in range(40):
            yield b" " * 10_000

    response = client.post("/api/v1/interviews", content=chunks(), headers={"content-type": "application/json"})
    assert response.status_code == 413
    assert response.json()["code"] == "input_limit"


def test_a_413_still_carries_the_cors_headers(client):
    response = client.post(
        "/api/v1/interviews",
        content=b" " * (MAX_JSON_REQUEST_BYTES + 1),
        headers={"content-type": "application/json", "origin": "http://localhost:3000"},
    )
    assert response.status_code == 413
    assert response.headers["access-control-allow-origin"] == "http://localhost:3000"


def test_upload_routes_accept_bodies_larger_than_the_json_limit(client):
    big = b"x" * (MAX_JSON_REQUEST_BYTES * 2)
    response = client.post("/api/v1/resumes/upload", files={"file": ("resume.txt", big, "text/plain")})
    assert response.status_code != 413  # refused for its type, not its size


def test_upload_limits_follow_each_routes_file_limit():
    limit_for = upload_limits(
        {
            "/resumes/upload": MAX_RESUME_UPLOAD_BYTES,
            "/voice-answers": MAX_VOICE_ANSWER_BYTES,
            "/video-answers": MAX_VIDEO_ANSWER_BYTES,
        }
    )
    assert limit_for("/api/v1/resumes/upload") == MAX_RESUME_UPLOAD_BYTES + FORM_OVERHEAD_BYTES
    assert limit_for("/api/v1/interviews/i1/voice-answers") == MAX_VOICE_ANSWER_BYTES + FORM_OVERHEAD_BYTES
    assert limit_for("/api/v1/interviews/i1/video-answers/") == MAX_VIDEO_ANSWER_BYTES + FORM_OVERHEAD_BYTES
    assert limit_for("/api/v1/interviews") == MAX_JSON_REQUEST_BYTES
    assert limit_for("/api/v1/resumes") == MAX_JSON_REQUEST_BYTES


def test_an_upload_over_its_file_limit_plus_form_room_is_refused():
    small = FastAPI()
    small.add_middleware(RequestSizeLimitMiddleware, limit_for=upload_limits({"/upload": 1_000}))

    @small.post("/upload")
    async def upload(request: Request):
        return {"size": len(await request.body())}

    with TestClient(small) as test_client:
        allowed = test_client.post("/upload", content=b"x" * (1_000 + FORM_OVERHEAD_BYTES))
        refused = test_client.post("/upload", content=b"x" * (1_001 + FORM_OVERHEAD_BYTES))
    assert allowed.status_code == 200
    assert refused.status_code == 413
    assert refused.json()["detail"] == "This request is too large: the limit is 1 MB."


def test_a_route_that_swallows_the_interrupted_read_still_answers_413():
    small = FastAPI()
    small.add_middleware(RequestSizeLimitMiddleware, limit_for=lambda _path: 100)

    @small.post("/echo")
    async def echo(request: Request):
        try:
            await request.body()
        except Exception:
            return {"ok": "the route's own answer"}
        return {"ok": True}

    def chunks():
        for _ in range(5):
            yield b"x" * 50

    with TestClient(small) as test_client:
        response = test_client.post("/echo", content=chunks())
    assert response.status_code == 413

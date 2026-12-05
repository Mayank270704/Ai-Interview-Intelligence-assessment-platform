"""API tests for GET /api/v1/interviews: the authenticated user's interview summaries.

Data is seeded straight through the ORM (no AI pipeline), with explicit
timestamps, so ordering and activity times are exact. Every content column
(questions, answers, analysis, evaluation, decisions, assessment narrative,
resume profile) carries a marker string that must never reach the response.
"""

import logging
from collections.abc import Iterator
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from sqlalchemy import create_engine, event, func, select, update
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.security import get_current_user
from app.db.base import Base
from app.db.database import get_session
from app.db.models import Candidate, Interview, InterviewAssessment, InterviewTurn, Resume
from app.db.repositories import assessment_repository, interview_repository
from app.db.repositories.interview_repository import _as_utc
from app.db.supabase_auth import AuthenticatedUser
from app.main import app
from app.services.interview import assessment_service

URL = "/api/v1/interviews"
MARKER = "PRIVATE-CONTENT-MARKER"
USER_A = AuthenticatedUser(id="user-a", email="a@example.com", access_token="token-a")
USER_B = AuthenticatedUser(id="user-b", email="b@example.com", access_token="token-b")
T0 = datetime(2026, 12, 1, 9, 0, tzinfo=timezone.utc)

ITEM_KEYS = {
    "id", "objective", "difficulty", "status", "created_at", "resume_id", "candidate_id",
    "answered_count", "last_activity_at", "assessment",
}
ASSESSMENT_KEYS = {
    "overall_score", "technical_knowledge", "knowledge_depth", "problem_solving",
    "communication", "resume_claim_accuracy", "turns_assessed", "created_at",
}
COUNT_KEYS = {"total", "created", "in_progress", "completed", "other"}
ROUTE_LOGGER = "app.api.v1.interviews"


# ---------------------------------------------------------------------------
# Fixtures (same pattern as test_ownership.py)
# ---------------------------------------------------------------------------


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


class ReadOnlyClient:
    """A TestClient wrapper that proves every request is read-only.

    The SQL sent to the database during each request (and only then; seeding is
    not recorded) is kept in `last_statements`. After every request: each
    statement must be a SELECT, and a successful response must have run at least
    one. Any INSERT, UPDATE, DELETE or other statement fails the test.
    """

    def __init__(self, test_client: TestClient, session: Session):
        self._client = test_client
        self._recording = False
        self.last_statements: list[str] = []

        def before_cursor_execute(conn, cursor, statement, parameters, context, executemany):
            if self._recording:
                self.last_statements.append(statement)

        event.listen(session.get_bind(), "before_cursor_execute", before_cursor_execute)

    def get(self, *args, **kwargs) -> Response:
        self.last_statements = []
        self._recording = True
        try:
            response = self._client.get(*args, **kwargs)
        finally:
            self._recording = False
        writes = [s for s in self.last_statements if not s.lstrip().upper().startswith("SELECT")]
        assert not writes, f"non-SELECT statements during GET: {writes}"
        if response.status_code == 200:
            assert self.last_statements, "a successful listing must have queried the database"
        return response


@pytest.fixture
def client(api_session: Session) -> Iterator[ReadOnlyClient]:
    def override_get_session() -> Iterator[Session]:
        try:
            yield api_session
            api_session.commit()
        except Exception:
            api_session.rollback()
            raise

    app.dependency_overrides[get_session] = override_get_session
    with TestClient(app) as test_client:
        yield ReadOnlyClient(test_client, api_session)
    app.dependency_overrides.clear()


def _as(user: AuthenticatedUser) -> None:
    """Switch the authenticated identity used by subsequent requests."""
    app.dependency_overrides[get_current_user] = lambda: user


# ---------------------------------------------------------------------------
# Seeding helpers
# ---------------------------------------------------------------------------


def _candidate(session: Session, owner: str | None) -> Candidate:
    candidate = Candidate(full_name=f"{MARKER} name", email="owner@example.com", owner_user_id=owner)
    session.add(candidate)
    session.flush()
    return candidate


def _resume(session: Session, candidate: Candidate) -> Resume:
    resume = Resume(candidate_id=candidate.id, profile={"identity": {"full_name": MARKER}})
    session.add(resume)
    session.flush()
    return resume


def _interview(
    session: Session,
    candidate: Candidate,
    created_at: datetime,
    *,
    status: str = "completed",
    objective: str = "Backend Engineer",
    difficulty: str = "medium",
    interview_id: str | None = None,
    resume: Resume | None = None,
) -> Interview:
    interview = Interview(
        candidate_id=candidate.id,
        resume_id=resume.id if resume else None,
        objective=objective,
        difficulty=difficulty,
        status=status,
        created_at=created_at,
    )
    if interview_id:
        interview.id = interview_id
    session.add(interview)
    session.flush()
    return interview


def _turn(
    session: Session, interview: Interview, number: int, created_at: datetime, *, answered: bool = True
) -> InterviewTurn:
    turn = InterviewTurn(
        interview_id=interview.id,
        turn_number=number,
        question={"question": f"{MARKER} question {number}", "target_concept": MARKER},
        answer=f"{MARKER} answer {number}" if answered else None,
        answer_analysis={"evidence": [MARKER]} if answered else None,
        evaluation={"evidence": [MARKER]} if answered else None,
        decision={"reasoning": MARKER} if answered else None,
        knowledge_state={"summary": MARKER} if answered else None,
        pending_claim_ids=[],
        created_at=created_at,
    )
    session.add(turn)
    session.flush()
    return turn


def _assessment(
    session: Session, interview: Interview, created_at: datetime, *, claim_accuracy: int | None = 75
) -> InterviewAssessment:
    assessment = InterviewAssessment(
        interview_id=interview.id,
        overall_score=72,
        technical_knowledge=77,
        knowledge_depth=53,
        problem_solving=75,
        communication=86,
        resume_claim_accuracy=claim_accuracy,
        strengths=[MARKER],
        weaknesses=[MARKER],
        summary=f"{MARKER} summary",
        turns_assessed=3,
        created_at=created_at,
    )
    session.add(assessment)
    session.flush()
    return assessment


def _utc(value: str) -> datetime:
    parsed = datetime.fromisoformat(value)
    assert parsed.tzinfo is not None and parsed.utcoffset() == timedelta(0), value
    return parsed


def _counts(body: dict) -> dict:
    """The response's counts, after checking that total is the sum of all four parts."""
    counts = body["counts"]
    assert counts["total"] == counts["created"] + counts["in_progress"] + counts["completed"] + counts["other"]
    return counts


# ---------------------------------------------------------------------------
# Authentication and ownership
# ---------------------------------------------------------------------------


def test_unauthenticated_request_is_rejected(client: ReadOnlyClient):
    app.dependency_overrides.pop(get_current_user, None)
    response = client.get(URL)
    assert response.status_code == 401


def test_identity_without_an_id_is_rejected_and_never_matches_empty_owners(
    client: ReadOnlyClient, api_session: Session
):
    blank_owner = _candidate(api_session, "")
    _interview(api_session, blank_owner, T0)
    api_session.commit()

    _as(AuthenticatedUser(id="", email=None, access_token="token-x"))
    response = client.get(URL)

    assert response.status_code == 401
    assert MARKER not in response.text


def test_lists_only_the_users_own_interviews_across_all_their_candidates(
    client: ReadOnlyClient, api_session: Session
):
    a_first = _candidate(api_session, USER_A.id)
    a_second = _candidate(api_session, USER_A.id)
    b_only = _candidate(api_session, USER_B.id)
    legacy = _candidate(api_session, None)
    a_ids = {
        _interview(api_session, a_first, T0).id,
        _interview(api_session, a_first, T0 + timedelta(hours=1), status="in_progress").id,
        _interview(api_session, a_second, T0 + timedelta(hours=2), status="created").id,
    }
    b_id = _interview(api_session, b_only, T0 + timedelta(hours=3)).id
    legacy_id = _interview(api_session, legacy, T0 + timedelta(hours=4)).id
    api_session.commit()

    _as(USER_A)
    body_a = client.get(URL).json()
    assert {item["id"] for item in body_a["items"]} == a_ids
    assert _counts(body_a) == {"total": 3, "created": 1, "in_progress": 1, "completed": 1, "other": 0}

    _as(USER_B)
    body_b = client.get(URL).json()
    assert [item["id"] for item in body_b["items"]] == [b_id]
    assert _counts(body_b) == {"total": 1, "created": 0, "in_progress": 0, "completed": 1, "other": 0}

    for body in (body_a, body_b):
        assert legacy_id not in {item["id"] for item in body["items"]}
    assert not a_ids & {item["id"] for item in body_b["items"]}


def test_owner_or_candidate_parameters_in_the_request_are_ignored(
    client: ReadOnlyClient, api_session: Session
):
    a_candidate = _candidate(api_session, USER_A.id)
    b_candidate = _candidate(api_session, USER_B.id)
    a_id = _interview(api_session, a_candidate, T0).id
    b_id = _interview(api_session, b_candidate, T0).id
    api_session.commit()

    _as(USER_B)
    response = client.get(
        URL,
        params={"owner_user_id": USER_A.id, "user_id": USER_A.id, "candidate_id": a_candidate.id},
    )

    assert response.status_code == 200
    ids = [item["id"] for item in response.json()["items"]]
    assert ids == [b_id]
    assert a_id not in ids


def test_empty_history_returns_an_empty_list_and_zero_counts(client: ReadOnlyClient):
    _as(USER_A)
    response = client.get(URL)

    assert response.status_code == 200
    assert response.json() == {
        "items": [],
        "limit": 10,
        "counts": {"total": 0, "created": 0, "in_progress": 0, "completed": 0, "other": 0},
    }


# ---------------------------------------------------------------------------
# Ordering and limit
# ---------------------------------------------------------------------------


def test_newest_first_with_id_descending_as_the_tie_break(client: ReadOnlyClient, api_session: Session):
    owner = _candidate(api_session, USER_A.id)
    _interview(api_session, owner, T0, interview_id="00000000-0000-0000-0000-000000000001")
    _interview(api_session, owner, T0 + timedelta(days=1), interview_id="00000000-0000-0000-0000-00000000000a")
    _interview(api_session, owner, T0 + timedelta(days=1), interview_id="00000000-0000-0000-0000-00000000000f")
    _interview(api_session, owner, T0 + timedelta(days=2), interview_id="00000000-0000-0000-0000-000000000005")
    api_session.commit()

    _as(USER_A)
    ids = [item["id"] for item in client.get(URL).json()["items"]]

    assert ids == [
        "00000000-0000-0000-0000-000000000005",
        "00000000-0000-0000-0000-00000000000f",
        "00000000-0000-0000-0000-00000000000a",
        "00000000-0000-0000-0000-000000000001",
    ]


def test_default_limit_is_ten_and_counts_cover_every_interview(client: ReadOnlyClient, api_session: Session):
    owner = _candidate(api_session, USER_A.id)
    created = [
        _interview(api_session, owner, T0 + timedelta(hours=n), status="in_progress" if n % 4 == 0 else "completed")
        for n in range(12)
    ]
    api_session.commit()
    newest_first = [interview.id for interview in reversed(created)]

    _as(USER_A)
    default = client.get(URL).json()
    assert default["limit"] == 10
    assert [item["id"] for item in default["items"]] == newest_first[:10]
    assert _counts(default) == {"total": 12, "created": 0, "in_progress": 3, "completed": 9, "other": 0}

    limited = client.get(URL, params={"limit": 3}).json()
    assert limited["limit"] == 3
    assert [item["id"] for item in limited["items"]] == newest_first[:3]
    assert _counts(limited) == default["counts"]


@pytest.mark.parametrize("limit", [1, 50])
def test_limit_accepts_the_bounds(client: ReadOnlyClient, api_session: Session, limit: int):
    owner = _candidate(api_session, USER_A.id)
    for n in range(3):
        _interview(api_session, owner, T0 + timedelta(hours=n))
    api_session.commit()

    _as(USER_A)
    response = client.get(URL, params={"limit": limit})

    assert response.status_code == 200
    assert response.json()["limit"] == limit
    assert len(response.json()["items"]) == min(limit, 3)


@pytest.mark.parametrize("limit", ["0", "51", "-1", "abc", "2.5"])
def test_limit_outside_one_to_fifty_is_rejected(client: ReadOnlyClient, limit: str):
    _as(USER_A)
    response = client.get(URL, params={"limit": limit})
    assert response.status_code == 422


# ---------------------------------------------------------------------------
# Turns, activity and assessments
# ---------------------------------------------------------------------------


def test_interviews_without_answers_or_assessment(client: ReadOnlyClient, api_session: Session):
    owner = _candidate(api_session, USER_A.id)
    no_turns = _interview(api_session, owner, T0, status="created")
    pending = _interview(api_session, owner, T0 + timedelta(hours=1), status="in_progress")
    _turn(api_session, pending, 1, T0 + timedelta(hours=1, seconds=4), answered=False)
    api_session.commit()

    _as(USER_A)
    items = {item["id"]: item for item in client.get(URL).json()["items"]}

    assert items[no_turns.id]["answered_count"] == 0
    assert items[no_turns.id]["assessment"] is None
    assert _utc(items[no_turns.id]["last_activity_at"]) == T0
    assert items[pending.id]["answered_count"] == 0
    assert items[pending.id]["assessment"] is None
    assert _utc(items[pending.id]["last_activity_at"]) == T0 + timedelta(hours=1, seconds=4)


def test_answered_count_excludes_the_pending_turn_and_activity_is_the_latest_turn(
    client: ReadOnlyClient, api_session: Session
):
    owner = _candidate(api_session, USER_A.id)
    interview = _interview(api_session, owner, T0, status="in_progress")
    for number in (1, 2, 3):
        _turn(api_session, interview, number, T0 + timedelta(minutes=number))
    _turn(api_session, interview, 4, T0 + timedelta(minutes=9), answered=False)
    api_session.commit()

    _as(USER_A)
    (item,) = client.get(URL).json()["items"]

    assert item["answered_count"] == 3
    assert _utc(item["last_activity_at"]) == T0 + timedelta(minutes=9)


def test_assessment_scores_are_returned_only_when_persisted(client: ReadOnlyClient, api_session: Session):
    owner = _candidate(api_session, USER_A.id)
    resume = _resume(api_session, owner)
    assessed = _interview(api_session, owner, T0, resume=resume, objective="Senior Backend Engineer", difficulty="hard")
    _turn(api_session, assessed, 1, T0 + timedelta(minutes=1))
    _assessment(api_session, assessed, T0 + timedelta(minutes=30), claim_accuracy=None)
    unassessed = _interview(api_session, owner, T0 + timedelta(hours=1))
    _turn(api_session, unassessed, 1, T0 + timedelta(hours=1, minutes=1))
    api_session.commit()

    _as(USER_A)
    items = {item["id"]: item for item in client.get(URL).json()["items"]}

    first = items[assessed.id]
    assert first["objective"] == "Senior Backend Engineer"
    assert first["difficulty"] == "hard"
    assert first["status"] == "completed"
    assert first["resume_id"] == resume.id
    assert first["candidate_id"] == owner.id
    assert first["answered_count"] == 1
    assert _utc(first["created_at"]) == T0
    # The assessment is the latest of the three timestamps here.
    assert _utc(first["last_activity_at"]) == T0 + timedelta(minutes=30)
    assessment = dict(first["assessment"])
    assert _utc(assessment.pop("created_at")) == T0 + timedelta(minutes=30)
    assert assessment == {
        "overall_score": 72,
        "technical_knowledge": 77,
        "knowledge_depth": 53,
        "problem_solving": 75,
        "communication": 86,
        "resume_claim_accuracy": None,
        "turns_assessed": 3,
    }
    assert items[unassessed.id]["assessment"] is None


def test_listing_never_generates_an_assessment_or_writes(
    client: ReadOnlyClient, api_session: Session, monkeypatch
):
    def forbidden(*args, **kwargs):
        raise AssertionError("GET /interviews must not generate or store an assessment")

    monkeypatch.setattr(assessment_service, "build_final_assessment", forbidden)
    monkeypatch.setattr(assessment_repository, "create_assessment", forbidden)

    owner = _candidate(api_session, USER_A.id)
    completed = _interview(api_session, owner, T0)
    _turn(api_session, completed, 1, T0 + timedelta(minutes=1))
    api_session.commit()

    def table_counts() -> tuple[int, ...]:
        return tuple(
            api_session.scalar(select(func.count()).select_from(model))
            for model in (Candidate, Interview, InterviewTurn, InterviewAssessment, Resume)
        )

    before = table_counts()
    _as(USER_A)
    response = client.get(URL)

    assert response.status_code == 200
    assert response.json()["items"][0]["assessment"] is None
    assert table_counts() == before
    assert completed.status == "completed"


# ---------------------------------------------------------------------------
# Payload shape and safety
# ---------------------------------------------------------------------------


def test_payload_has_exactly_the_contract_fields_and_no_private_content(
    client: ReadOnlyClient, api_session: Session
):
    owner = _candidate(api_session, USER_A.id)
    resume = _resume(api_session, owner)
    interview = _interview(api_session, owner, T0, resume=resume)
    _turn(api_session, interview, 1, T0 + timedelta(minutes=1))
    _turn(api_session, interview, 2, T0 + timedelta(minutes=2), answered=False)
    _assessment(api_session, interview, T0 + timedelta(minutes=5))
    api_session.commit()

    _as(USER_A)
    response = client.get(URL)
    body = response.json()

    assert set(body) == {"items", "limit", "counts"}
    assert set(body["counts"]) == COUNT_KEYS
    (item,) = body["items"]
    assert set(item) == ITEM_KEYS
    assert set(item["assessment"]) == ASSESSMENT_KEYS
    assert MARKER not in response.text
    assert "has_more" not in response.text


def test_timestamps_are_iso_8601_in_utc(client: ReadOnlyClient, api_session: Session):
    owner = _candidate(api_session, USER_A.id)
    interview = _interview(api_session, owner, T0)
    _turn(api_session, interview, 1, T0 + timedelta(minutes=1))
    _assessment(api_session, interview, T0 + timedelta(minutes=2))
    api_session.commit()

    _as(USER_A)
    (item,) = client.get(URL).json()["items"]

    for value in (item["created_at"], item["last_activity_at"], item["assessment"]["created_at"]):
        _utc(value)


# ---------------------------------------------------------------------------
# Query count (no N+1) and no large columns
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("interviews", [1, 12])
def test_query_count_is_constant_and_large_columns_are_never_read(
    client: ReadOnlyClient, api_session: Session, interviews: int
):
    owner = _candidate(api_session, USER_A.id)
    for n in range(interviews):
        interview = _interview(api_session, owner, T0 + timedelta(hours=n))
        _turn(api_session, interview, 1, T0 + timedelta(hours=n, minutes=1))
        _turn(api_session, interview, 2, T0 + timedelta(hours=n, minutes=2), answered=False)
        _assessment(api_session, interview, T0 + timedelta(hours=n, minutes=3))
    api_session.commit()

    _as(USER_A)
    response = client.get(URL, params={"limit": 50})

    assert response.status_code == 200
    assert len(response.json()["items"]) == interviews
    # Every statement (the client has already checked they are all SELECTs): the
    # page, the turn statistics for that page, and the status counts.
    statements = client.last_statements
    assert len(statements) == 3, statements
    sql = "\n".join(statements).lower()
    for column in (
        "interview_turns.question",
        "answer_analysis",
        "interview_turns.evaluation",
        "interview_turns.decision",
        "interview_turns.knowledge_state",
        "pending_claim_ids",
        "interview_assessments.summary",
        "interview_assessments.strengths",
        "interview_assessments.weaknesses",
        "resumes.profile",
        "candidates.full_name",
        "candidates.email",
    ):
        assert column not in sql, column


def test_empty_history_skips_the_turn_query(client: ReadOnlyClient):
    _as(USER_A)
    response = client.get(URL)

    assert response.status_code == 200
    assert len(client.last_statements) == 2, client.last_statements


# ---------------------------------------------------------------------------
# The read-only guard itself
# ---------------------------------------------------------------------------


def test_read_only_client_fails_on_any_write(client: ReadOnlyClient, api_session: Session, monkeypatch):
    """The guard used for every request above must actually catch a write."""
    original = interview_repository.count_interviews_by_status

    def counts_with_a_sneaky_write(session: Session, owner_user_id: str) -> dict[str, int]:
        session.execute(update(Interview).values(difficulty=Interview.difficulty))
        return original(session, owner_user_id)

    monkeypatch.setattr(interview_repository, "count_interviews_by_status", counts_with_a_sneaky_write)
    owner = _candidate(api_session, USER_A.id)
    _interview(api_session, owner, T0)
    api_session.commit()

    _as(USER_A)
    with pytest.raises(AssertionError, match="non-SELECT statements during GET") as failure:
        client.get(URL)
    assert "UPDATE interviews" in str(failure.value)


def test_rejected_requests_never_reach_the_database(client: ReadOnlyClient):
    app.dependency_overrides.pop(get_current_user, None)
    assert client.get(URL).status_code == 401
    assert client.last_statements == []

    _as(USER_A)
    assert client.get(URL, params={"limit": 0}).status_code == 422
    assert client.last_statements == []


# ---------------------------------------------------------------------------
# Unexpected statuses (never a 500, never dropped from the totals)
# ---------------------------------------------------------------------------


def test_unexpected_status_inside_the_page_is_preserved_and_counted_as_other(
    client: ReadOnlyClient, api_session: Session, caplog
):
    owner = _candidate(api_session, USER_A.id)
    archived = _interview(api_session, owner, T0 + timedelta(days=1), status="archived")
    known = _interview(api_session, owner, T0, status="completed")
    api_session.commit()

    _as(USER_A)
    with caplog.at_level(logging.WARNING, logger=ROUTE_LOGGER):
        response = client.get(URL)

    assert response.status_code == 200
    body = response.json()
    assert [(item["id"], item["status"]) for item in body["items"]] == [
        (archived.id, "archived"),
        (known.id, "completed"),
    ]
    assert _counts(body) == {"total": 2, "created": 0, "in_progress": 0, "completed": 1, "other": 1}
    warnings = [r for r in caplog.records if r.name == ROUTE_LOGGER and r.levelno == logging.WARNING]
    assert len(warnings) == 1
    assert "archived" in warnings[0].getMessage()


def test_unexpected_status_outside_the_page_still_counts(client: ReadOnlyClient, api_session: Session, caplog):
    owner = _candidate(api_session, USER_A.id)
    _interview(api_session, owner, T0 - timedelta(days=3), status="archived")
    _interview(api_session, owner, T0 - timedelta(days=2), status="legacy_state")
    newest = _interview(api_session, owner, T0, status="in_progress")
    _interview(api_session, owner, T0 - timedelta(days=1), status="created")
    api_session.commit()

    _as(USER_A)
    with caplog.at_level(logging.WARNING, logger=ROUTE_LOGGER):
        body = client.get(URL, params={"limit": 1}).json()

    assert [item["id"] for item in body["items"]] == [newest.id]
    assert _counts(body) == {"total": 4, "created": 1, "in_progress": 1, "completed": 0, "other": 2}
    (warning,) = [r for r in caplog.records if r.name == ROUTE_LOGGER and r.levelno == logging.WARNING]
    assert "archived" in warning.getMessage() and "legacy_state" in warning.getMessage()


def test_known_statuses_are_unchanged_and_log_nothing(client: ReadOnlyClient, api_session: Session, caplog):
    owner = _candidate(api_session, USER_A.id)
    for n, status in enumerate(["created", "in_progress", "completed"]):
        _interview(api_session, owner, T0 + timedelta(hours=n), status=status)
    api_session.commit()

    _as(USER_A)
    with caplog.at_level(logging.WARNING, logger=ROUTE_LOGGER):
        body = client.get(URL).json()

    assert [item["status"] for item in body["items"]] == ["completed", "in_progress", "created"]
    assert _counts(body) == {"total": 3, "created": 1, "in_progress": 1, "completed": 1, "other": 0}
    assert not [r for r in caplog.records if r.name == ROUTE_LOGGER and r.levelno >= logging.WARNING]


# ---------------------------------------------------------------------------
# UTC normalisation (Postgres returns zone-aware values, SQLite naive ones)
# ---------------------------------------------------------------------------


def test_as_utc_converts_an_aware_value_to_the_same_instant_in_utc():
    india = timezone(timedelta(hours=5, minutes=30))
    value = datetime(2026, 12, 5, 16, 26, 0, tzinfo=india)

    converted = _as_utc(value)

    assert converted == datetime(2026, 12, 5, 10, 56, 0, tzinfo=timezone.utc)
    assert converted.utcoffset() == timedelta(0)
    assert converted == value  # the same instant


def test_as_utc_treats_a_naive_sqlite_value_as_utc():
    converted = _as_utc(datetime(2026, 12, 5, 10, 56, 0))

    assert converted == datetime(2026, 12, 5, 10, 56, 0, tzinfo=timezone.utc)
    assert converted.tzinfo is not None and converted.utcoffset() == timedelta(0)


def test_as_utc_leaves_a_utc_value_unchanged():
    value = datetime(2026, 12, 5, 10, 56, 0, tzinfo=timezone.utc)
    assert _as_utc(value) == value and _as_utc(value).utcoffset() == timedelta(0)

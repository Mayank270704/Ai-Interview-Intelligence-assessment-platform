"""Interview repository."""

from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.constants import (
    INTERVIEW_STATUS_COMPLETED,
    INTERVIEW_STATUS_CREATED,
    INTERVIEW_STATUS_IN_PROGRESS,
)
from app.db.models import Candidate, Interview, InterviewAssessment, InterviewTurn
from app.schemas.answer import AnswerAnalysis
from app.schemas.evaluation import AnswerEvaluation
from app.schemas.interview import InterviewAssessmentSummary, InterviewSummary
from app.schemas.interview_decision import InterviewDecision
from app.schemas.knowledge_state import CandidateKnowledgeState
from app.schemas.question import GeneratedQuestion


def create_interview(
    session: Session,
    candidate_id: str,
    objective: str,
    difficulty: str,
    resume_id: str | None = None,
) -> Interview:
    """Create an interview row."""
    interview = Interview(
        candidate_id=candidate_id,
        resume_id=resume_id,
        objective=objective,
        difficulty=difficulty,
        status=INTERVIEW_STATUS_CREATED,
    )
    session.add(interview)
    session.flush()
    return interview


def get_interview(session: Session, interview_id: str) -> Interview | None:
    """Load an interview by id."""
    return session.get(Interview, interview_id)


def get_turn(session: Session, turn_id: str) -> InterviewTurn | None:
    """Load one interview turn by id."""
    return session.get(InterviewTurn, turn_id)


def update_interview_difficulty(
    session: Session,
    interview_id: str,
    difficulty: str,
) -> Interview:
    """Persist the interview's current adaptive difficulty."""
    interview = session.get(Interview, interview_id)
    if interview is None:
        raise ValueError(f"Interview {interview_id} was not found.")
    interview.difficulty = difficulty
    session.flush()
    return interview


def mark_in_progress(session: Session, interview_id: str) -> Interview:
    """Transition an interview to in_progress."""
    interview = session.get(Interview, interview_id)
    if interview is None:
        raise ValueError(f"Interview {interview_id} was not found.")
    interview.status = INTERVIEW_STATUS_IN_PROGRESS
    session.flush()
    return interview


def mark_completed(session: Session, interview_id: str) -> Interview:
    """Transition an interview to completed."""
    interview = session.get(Interview, interview_id)
    if interview is None:
        raise ValueError(f"Interview {interview_id} was not found.")
    interview.status = INTERVIEW_STATUS_COMPLETED
    session.flush()
    return interview


def _as_utc(value: datetime) -> datetime:
    """Timestamps are stored in UTC; SQLite returns them without a zone, Postgres with one."""
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def list_interview_summaries(session: Session, owner_user_id: str, limit: int) -> list[InterviewSummary]:
    """The owner's most recent interviews, newest first (ties broken by id), as summaries.

    Ownership is the candidate's owner_user_id, so interviews under every candidate
    the user owns are included and nothing else. Read-only, and always two
    queries at most: the page (with any stored assessment's scores), then turn
    statistics for that page. Only named columns are selected, so question,
    answer, analysis and other large JSON columns are never loaded.
    """
    if not owner_user_id:
        return []

    page = session.execute(
        select(
            Interview.id,
            Interview.objective,
            Interview.difficulty,
            Interview.status,
            Interview.created_at,
            Interview.resume_id,
            Interview.candidate_id,
            InterviewAssessment.id.label("assessment_id"),
            InterviewAssessment.overall_score,
            InterviewAssessment.technical_knowledge,
            InterviewAssessment.knowledge_depth,
            InterviewAssessment.problem_solving,
            InterviewAssessment.communication,
            InterviewAssessment.resume_claim_accuracy,
            InterviewAssessment.turns_assessed,
            InterviewAssessment.created_at.label("assessment_created_at"),
        )
        .join(Candidate, Candidate.id == Interview.candidate_id)
        .outerjoin(InterviewAssessment, InterviewAssessment.interview_id == Interview.id)
        .where(Candidate.owner_user_id == owner_user_id)
        .order_by(Interview.created_at.desc(), Interview.id.desc())
        .limit(limit)
    ).all()
    if not page:
        return []

    turn_stats = {
        row.interview_id: row
        for row in session.execute(
            select(
                InterviewTurn.interview_id,
                func.count(InterviewTurn.answer).label("answered_count"),
                func.max(InterviewTurn.created_at).label("last_turn_at"),
            )
            .where(InterviewTurn.interview_id.in_([row.id for row in page]))
            .group_by(InterviewTurn.interview_id)
        )
    }

    summaries: list[InterviewSummary] = []
    for row in page:
        stats = turn_stats.get(row.id)
        assessment = None
        if row.assessment_id is not None:
            assessment = InterviewAssessmentSummary(
                overall_score=row.overall_score,
                technical_knowledge=row.technical_knowledge,
                knowledge_depth=row.knowledge_depth,
                problem_solving=row.problem_solving,
                communication=row.communication,
                resume_claim_accuracy=row.resume_claim_accuracy,
                turns_assessed=row.turns_assessed,
                created_at=_as_utc(row.assessment_created_at),
            )
        activity = [_as_utc(row.created_at)]
        if stats is not None and stats.last_turn_at is not None:
            activity.append(_as_utc(stats.last_turn_at))
        if assessment is not None:
            activity.append(assessment.created_at)
        summaries.append(
            InterviewSummary(
                id=row.id,
                objective=row.objective,
                difficulty=row.difficulty,
                status=row.status,
                created_at=_as_utc(row.created_at),
                resume_id=row.resume_id,
                candidate_id=row.candidate_id,
                answered_count=stats.answered_count if stats is not None else 0,
                last_activity_at=max(activity),
                assessment=assessment,
            )
        )
    return summaries


def count_interviews_by_status(session: Session, owner_user_id: str) -> dict[str, int]:
    """How many interviews the owner has in each status, across all of them (one query)."""
    if not owner_user_id:
        return {}
    rows = session.execute(
        select(Interview.status, func.count(Interview.id))
        .join(Candidate, Candidate.id == Interview.candidate_id)
        .where(Candidate.owner_user_id == owner_user_id)
        .group_by(Interview.status)
    ).all()
    return {status: count for status, count in rows}


def get_turns(session: Session, interview_id: str) -> list[InterviewTurn]:
    """Load an interview's turns in the order they were asked."""
    statement = (
        select(InterviewTurn)
        .where(InterviewTurn.interview_id == interview_id)
        .order_by(InterviewTurn.turn_number)
    )
    return list(session.scalars(statement))


def add_question_turn(
    session: Session,
    interview_id: str,
    question: GeneratedQuestion,
) -> InterviewTurn:
    """Record a newly asked question as the next turn of the interview."""
    turn = InterviewTurn(
        interview_id=interview_id,
        turn_number=len(get_turns(session, interview_id)) + 1,
        question=question.model_dump(mode="json"),
    )
    session.add(turn)
    session.flush()
    return turn


def record_answer(
    session: Session,
    turn: InterviewTurn,
    answer: str,
    answer_analysis: AnswerAnalysis,
    evaluation: AnswerEvaluation,
    decision: InterviewDecision,
    knowledge_state: CandidateKnowledgeState,
    pending_claim_ids: list[str],
) -> InterviewTurn:
    """Store the answer to a turn together with everything derived from it."""
    turn.answer = answer
    turn.answer_analysis = answer_analysis.model_dump(mode="json")
    turn.evaluation = evaluation.model_dump(mode="json")
    turn.decision = decision.model_dump(mode="json")
    turn.knowledge_state = knowledge_state.model_dump(mode="json")
    turn.pending_claim_ids = list(pending_claim_ids)
    session.flush()
    return turn

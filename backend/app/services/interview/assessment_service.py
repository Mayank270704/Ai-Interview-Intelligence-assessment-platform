"""Final interview assessment orchestration: gathers turn evidence and scores it."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from sqlalchemy.exc import IntegrityError

from app.ai.assessment.generator import FinalAssessmentGenerator
from app.db.repositories import assessment_repository, interview_repository
from app.schemas.assessment import FinalAssessment
from app.schemas.evaluation import AnswerEvaluation
from app.schemas.knowledge_state import CandidateKnowledgeState

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

    from app.db.models import InterviewAssessment


@dataclass(frozen=True)
class AssessmentInputs:
    """The persisted evidence an assessment is built from, detached from the database."""

    evaluations: list[AnswerEvaluation]
    knowledge_state: CandidateKnowledgeState | None


def load_assessment_inputs(session: "Session", interview_id: str) -> AssessmentInputs:
    """Read each answered turn's stored AnswerEvaluation and the latest knowledge state.

    Reads directly from the persisted turn evidence rather than reconstructing the
    interview turn pipeline, since assessment is a read-only aggregation.
    """
    turns = interview_repository.get_turns(session, interview_id)
    answered = [turn for turn in turns if turn.answer is not None and turn.evaluation is not None]
    if not answered:
        raise ValueError("The interview has no answered turns with evaluation data to assess.")

    evaluations = [AnswerEvaluation.model_validate(turn.evaluation) for turn in answered]
    last_knowledge_state = answered[-1].knowledge_state
    knowledge_state = (
        CandidateKnowledgeState.model_validate(last_knowledge_state) if last_knowledge_state else None
    )
    return AssessmentInputs(evaluations=evaluations, knowledge_state=knowledge_state)


def generate_assessment(interview_id: str, objective: str, inputs: AssessmentInputs) -> FinalAssessment:
    """Score the evidence and phrase the narrative. Touches no database session."""
    return FinalAssessmentGenerator().generate(
        interview_id=interview_id,
        objective=objective,
        evaluations=inputs.evaluations,
        knowledge_state=inputs.knowledge_state,
    )


def build_final_assessment(session: "Session", interview_id: str, objective: str) -> FinalAssessment:
    """Aggregate a completed interview's answered turns into a final assessment (unsaved)."""
    return generate_assessment(interview_id, objective, load_assessment_inputs(session, interview_id))


def save_assessment_once(
    session: "Session",
    interview_id: str,
    assessment: FinalAssessment,
) -> "InterviewAssessment":
    """Store the assessment unless one already exists, and return the stored one.

    The database allows one assessment per interview. When another request stores one
    between the check and the insert, the insert is rolled back and that assessment is
    returned instead of an error. Call this with no other unsaved changes in the session:
    the rollback discards the whole current transaction.
    """
    existing = assessment_repository.get_assessment(session, interview_id)
    if existing is not None:
        return existing
    try:
        return assessment_repository.create_assessment(session, interview_id, assessment)
    except IntegrityError:
        session.rollback()
        existing = assessment_repository.get_assessment(session, interview_id)
        if existing is None:
            raise
        return existing


def assess_interview(session: "Session", interview_id: str, objective: str) -> "InterviewAssessment":
    """Return the interview's stored assessment, generating and storing it if needed.

    The evidence is read, then the read transaction is committed before the model call,
    so no database transaction stays open while the summary is written. The result is
    stored in a short transaction of its own. Raises ValueError when there is nothing to
    assess.
    """
    existing = assessment_repository.get_assessment(session, interview_id)
    if existing is not None:
        return existing

    inputs = load_assessment_inputs(session, interview_id)
    session.commit()

    assessment = generate_assessment(interview_id, objective, inputs)
    return save_assessment_once(session, interview_id, assessment)

"""Interview API schemas."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints

from app.core.input_limits import MAX_ANSWER_CHARS, MAX_OBJECTIVE_CHARS, check_profile, check_text
from app.schemas.answer import AnswerAnalysis
from app.schemas.evaluation import AnswerEvaluation
from app.schemas.interview_decision import InterviewDecision
from app.schemas.knowledge_state import CandidateKnowledgeState
from app.schemas.question import GeneratedQuestion, QuestionDifficulty
from app.schemas.resume import CandidateProfile

InterviewStatus = Literal["created", "in_progress", "completed"]

# Whitespace is not content. Stripping before the length check keeps a blank
# objective or answer out of the pipeline entirely, rather than letting it reach
# a service that would either raise or spend a model call analysing nothing.
NonBlankText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]

ObjectiveText = Annotated[
    NonBlankText, AfterValidator(lambda value: check_text(value, MAX_OBJECTIVE_CHARS, "The interview objective"))
]
AnswerText = Annotated[NonBlankText, AfterValidator(lambda value: check_text(value, MAX_ANSWER_CHARS, "An answer"))]
# A profile sent by the client (not one the AI model produced): size-checked.
ClientProfile = Annotated[CandidateProfile, AfterValidator(check_profile)]


class ResumeCreateRequest(BaseModel):
    """Request body for storing a processed resume."""

    candidate_id: str
    profile: ClientProfile


class ResumeCreateResponse(BaseModel):
    """Stored resume identifiers."""

    resume_id: str
    candidate_id: str
    claim_ids: list[str] = Field(default_factory=list)


class ResumeUploadResponse(BaseModel):
    """Stored resume identifiers and the profile extracted from an uploaded PDF."""

    resume_id: str
    candidate_id: str
    profile: CandidateProfile


class ResumeListItem(BaseModel):
    """One of the signed-in user's resumes, as listed on the dashboard."""

    resume_id: str
    candidate_id: str
    full_name: str | None = None
    # The most recent role named on the resume, e.g. "Data Scientist at Acme".
    headline: str | None = None
    uploaded_at: datetime
    interview_count: int
    has_stored_pdf: bool
    # Years of work listed on the resume, overlapping jobs counted once; None when
    # the resume gives no usable dates. Only used to suggest a starting difficulty.
    experience_years: float | None = None
    suggested_difficulty: QuestionDifficulty | None = None


class ResumeListResponse(BaseModel):
    items: list[ResumeListItem]


class ResumeDeletionResponse(BaseModel):
    """What a resume deletion removed."""

    resume_id: str
    pdf_deleted: bool
    interviews_deleted: int
    candidate_deleted: bool


class InterviewStartRequest(BaseModel):
    """Request body for starting a persisted interview."""

    objective: ObjectiveText
    difficulty: QuestionDifficulty = "medium"
    candidate_id: str | None = None
    resume_id: str | None = None
    candidate_profile: ClientProfile | None = None


class InterviewQuestionResponse(BaseModel):
    """Question response for a persisted interview."""

    interview_id: str
    candidate_id: str
    resume_id: str | None = None
    difficulty: QuestionDifficulty
    status: InterviewStatus
    turn_id: str
    question: GeneratedQuestion
    max_answers: int


class InterviewAnswerRequest(BaseModel):
    """Request body for submitting an interview answer."""

    turn_id: str
    answer: AnswerText


class AnsweredTurnResponse(BaseModel):
    """Persisted turn answered by the latest submission."""

    turn_id: str
    turn_number: int
    question: GeneratedQuestion
    answer: str


class InterviewAnswerResponse(BaseModel):
    """Complete result of one text interview answer submission."""

    interview_id: str
    answered_turn: AnsweredTurnResponse
    answer_analysis: AnswerAnalysis
    evaluation: AnswerEvaluation
    interviewer_decision: InterviewDecision
    # Both None when this was the last allowed answer: the interview is then
    # completed and its assessment has been attempted (see assessment_ready).
    next_turn_id: str | None = None
    next_question: GeneratedQuestion | None = None
    difficulty: QuestionDifficulty
    status: InterviewStatus
    knowledge_state: CandidateKnowledgeState
    max_answers: int
    interview_completed: bool = False


class InterviewTurnResponse(BaseModel):
    """One persisted interview turn and everything the pipeline derived from it."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    turn_number: int
    question: GeneratedQuestion
    answer: str | None = None
    answer_analysis: AnswerAnalysis | None = None
    evaluation: AnswerEvaluation | None = None
    decision: InterviewDecision | None = None
    knowledge_state: CandidateKnowledgeState | None = None
    pending_claim_ids: list[str] | None = None
    created_at: datetime


class InterviewStateResponse(BaseModel):
    """Stored interview state reconstructed from persistence."""

    interview_id: str
    candidate_id: str
    resume_id: str | None = None
    objective: str
    difficulty: QuestionDifficulty
    status: InterviewStatus
    current_question: GeneratedQuestion | None = None
    knowledge_state: CandidateKnowledgeState
    turns: list[InterviewTurnResponse]
    max_answers: int


class InterviewAssessmentSummary(BaseModel):
    """The scores of an interview's stored assessment, without its written narrative."""

    overall_score: int
    technical_knowledge: int
    knowledge_depth: int
    problem_solving: int
    communication: int
    resume_claim_accuracy: int | None = None
    turns_assessed: int
    created_at: datetime


class InterviewSummary(BaseModel):
    """One interview in its owner's list: identifiers, labels, counts and timestamps only.

    Never carries questions, answers, transcripts, analysis, evaluations or resume content.
    """

    id: str
    objective: str
    difficulty: QuestionDifficulty
    # One of the known statuses, or -- for a row with any other value -- that value
    # unchanged, so one unexpected row neither fails the whole list nor is hidden.
    status: InterviewStatus | str
    created_at: datetime
    resume_id: str | None = None
    candidate_id: str
    answered_count: int
    # The latest of the interview's, its newest turn's and its assessment's
    # created_at. The database records no answer-submission or completion time,
    # so this is when activity was last stored, not exactly when it happened.
    last_activity_at: datetime
    assessment: InterviewAssessmentSummary | None = None


class InterviewStatusCounts(BaseModel):
    """How many interviews the owner has in each status, regardless of the list limit.

    `other` counts interviews whose status is none of the known ones, so `total`
    always equals created + in_progress + completed + other.
    """

    total: int
    created: int
    in_progress: int
    completed: int
    other: int


class InterviewListResponse(BaseModel):
    """The owner's most recent interviews, newest first, with counts across all of them."""

    items: list[InterviewSummary]
    limit: int
    counts: InterviewStatusCounts

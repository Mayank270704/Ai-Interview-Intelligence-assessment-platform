"""Question schemas."""

from typing import Literal, Optional

from pydantic import BaseModel, Field

from app.schemas.interview_decision import InterviewerActionType

QuestionDifficulty = Literal["easy", "medium", "hard"]


class GeneratedQuestion(BaseModel):
    """Interview question generated from an InterviewDecision."""

    question: str = Field(
        ..., min_length=1, description="The interview question to ask the candidate"
    )
    target_concept: str = Field(
        ..., min_length=1, description="The concept or topic the question investigates"
    )
    difficulty: QuestionDifficulty = Field(
        ..., description="Difficulty level the question was generated for"
    )
    intent: InterviewerActionType = Field(
        ..., description="The interview action this question implements"
    )
    evaluation_focus: list[str] = Field(
        default_factory=list,
        description="Concepts or evidence the candidate's answer should be evaluated against",
    )
    resume_claim_id: Optional[str] = Field(
        None,
        description=(
            "Stable id of the resume claim this question asks about directly. Set by the "
            "interview from its decision, never by the model; only these claims count as tested."
        ),
    )
    named_claim_ids: list[str] = Field(
        default_factory=list,
        description=(
            "Stable ids of other resume claims the question's own text names directly. Set by "
            "the interview, never by the model; these count as asked too."
        ),
    )

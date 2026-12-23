"""Candidate API schemas."""

from typing import Annotated

from pydantic import AfterValidator, BaseModel, Field

from app.core.input_limits import MAX_EMAIL_CHARS, MAX_NAME_CHARS, check_text


class CandidateCreate(BaseModel):
    """Request body for creating a candidate."""

    full_name: Annotated[str | None, AfterValidator(lambda v: check_text(v, MAX_NAME_CHARS, "The name"))] = None
    email: Annotated[str | None, AfterValidator(lambda v: check_text(v, MAX_EMAIL_CHARS, "The email address"))] = None
    ml_training_consent: bool = Field(
        default=False,
        description=(
            "Opt in to this candidate's structured interview signals being used for "
            "offline model training. Defaults to false; consent is never assumed."
        ),
    )


class CandidateRead(BaseModel):
    """Persisted candidate response."""

    id: str
    full_name: str | None = None
    email: str | None = None
    ml_training_consent: bool = False

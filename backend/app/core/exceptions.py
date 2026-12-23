"""Application exception types."""


from datetime import datetime

from fastapi import HTTPException


class CodedHTTPException(HTTPException):
    """An HTTPException whose JSON body also carries a machine-readable "code",
    so the frontend can tell refusals with the same status apart."""

    def __init__(self, status_code: int, detail: str, *, code: str | None = None) -> None:
        super().__init__(status_code=status_code, detail=detail)
        self.code = code


class InterviewPipelineError(RuntimeError):
    """Raised when an interview intelligence component fails to produce usable output."""


class UsageRefusal(Exception):
    """A request was refused by a usage rule before (or instead of) calling Gemini.

    Deliberately not a RuntimeError or ValueError: the AI components translate
    those into "the model failed", and a refusal must reach the API layer as
    itself so the user is told why and when to come back.
    """

    status_code = 429
    code = "usage_limit"

    def __init__(self, message: str, *, code: str | None = None, reset_at: datetime | None = None):
        super().__init__(message)
        self.message = message
        if code:
            self.code = code
        self.reset_at = reset_at


class UsageLimitReached(UsageRefusal):
    """A daily limit is used up; it resets at `reset_at`."""


class AIBusy(UsageRefusal):
    """The per-minute Gemini allowance stayed full for the whole wait; retry shortly."""

    code = "ai_busy"


class AIFeaturesPaused(UsageRefusal):
    """AI_FEATURES_ENABLED is off on this server."""

    status_code = 503
    code = "ai_paused"


class UsageUnavailable(UsageRefusal):
    """The usage counter could not be read, so the limit could not be checked."""

    status_code = 503
    code = "usage_unavailable"

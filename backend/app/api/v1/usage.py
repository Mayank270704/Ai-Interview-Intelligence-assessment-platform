"""Usage status: what the signed-in user can still start today."""

from datetime import datetime

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.core.security import get_current_user
from app.db.supabase_auth import AuthenticatedUser
from app.services import usage

router = APIRouter(prefix="/usage", tags=["usage"])


class UsageStatusResponse(BaseModel):
    ai_enabled: bool
    limits_enabled: bool
    new_work_open: bool
    interviews_used: int
    interviews_limit: int
    uploads_used: int
    uploads_limit: int
    max_answers_per_interview: int
    # Per-user counts reset at user_reset_at; the site-wide AI allowance (which
    # decides new_work_open) at ai_reset_at. Both are UTC instants.
    user_reset_at: datetime
    ai_reset_at: datetime


@router.get("", response_model=UsageStatusResponse)
def get_usage(current_user: AuthenticatedUser = Depends(get_current_user)) -> UsageStatusResponse:
    status = usage.status_for(current_user.id)
    return UsageStatusResponse(**status.__dict__)

"""Authentication API routes."""

import logging

from fastapi import APIRouter, Depends, HTTPException, Request

from app.core.rate_limit import RateLimiter, client_identity
from app.core.security import get_current_user
from app.db import supabase_auth
from app.db.supabase_auth import AuthenticatedUser, SupabaseAuthError
from app.schemas.auth import (
    AuthSessionResponse,
    CurrentUserResponse,
    LoginRequest,
    SignUpRequest,
    SignUpResponse,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth", tags=["auth"])

# Credential endpoints are the brute-force surface, so they carry their own
# limits (see app.core.rate_limit for this limiter's scope).
#
# Login attempts are keyed on the visitor *and* the account, so two people never
# share a limit even when the visitor key turns out to be a shared proxy address,
# and a faked X-Forwarded-For buys nothing (the visitor key never comes from the
# visitor's part of the header). Two wider limits back it up: per account from any
# visitor (distributed guessing of one password), and per visitor across accounts
# (one visitor trying many accounts) -- the latter only when the visitor key is
# known to be theirs alone.
login_limiter = RateLimiter(max_requests=10, window_seconds=300)
login_account_limiter = RateLimiter(max_requests=30, window_seconds=900)
login_visitor_limiter = RateLimiter(max_requests=50, window_seconds=300)
signup_limiter = RateLimiter(max_requests=5, window_seconds=900)
ALL_LIMITERS = (login_limiter, login_account_limiter, login_visitor_limiter, signup_limiter)


def _account(email: str) -> str:
    return email.strip().lower()


def _map_auth_error(exc: SupabaseAuthError) -> HTTPException:
    # 429 is Supabase's own limit (notably its confirmation-email quota), which
    # is a separate ceiling from this API's per-client limiter. Relaying it as
    # 502 would tell the caller the service is broken when in fact they only
    # need to wait, and would hide a retryable condition behind a generic error.
    if exc.status_code == 429:
        return HTTPException(
            status_code=429,
            detail="Too many attempts. Please wait and try again.",
            headers={"Retry-After": "60"},
        )
    if exc.status_code in (400, 401, 403, 422, 503):
        return HTTPException(status_code=exc.status_code, detail=str(exc))
    logger.warning("Supabase Auth request failed with status %s: %s", exc.status_code, exc)
    return HTTPException(status_code=502, detail="Authentication service is currently unavailable")


@router.post("/signup", response_model=SignUpResponse)
def signup(request: SignUpRequest, http_request: Request) -> SignUpResponse:
    visitor, distinct = client_identity(http_request)
    # Behind an unconfigured proxy the visitor key is shared, so it is narrowed to
    # the address being signed up rather than limiting every visitor together.
    signup_limiter.check(visitor if distinct else f"{visitor}|{_account(request.email)}")

    try:
        result = supabase_auth.sign_up(request.email, request.password)
    except SupabaseAuthError as exc:
        raise _map_auth_error(exc) from exc

    return SignUpResponse(
        user_id=result.user_id,
        email=result.email,
        email_confirmation_required=result.session is None,
        session=(
            AuthSessionResponse(
                access_token=result.session.access_token,
                refresh_token=result.session.refresh_token,
                user_id=result.session.user_id,
                email=result.session.email,
            )
            if result.session
            else None
        ),
    )


@router.post("/login", response_model=AuthSessionResponse)
def login(request: LoginRequest, http_request: Request) -> AuthSessionResponse:
    visitor, distinct = client_identity(http_request)
    account = _account(request.email)
    login_limiter.check(f"{visitor}|{account}")
    login_account_limiter.check(account)
    if distinct:
        login_visitor_limiter.check(visitor)

    try:
        session = supabase_auth.sign_in(request.email, request.password)
    except SupabaseAuthError as exc:
        raise _map_auth_error(exc) from exc

    return AuthSessionResponse(
        access_token=session.access_token,
        refresh_token=session.refresh_token,
        user_id=session.user_id,
        email=session.email,
    )


@router.post("/logout", status_code=204)
def logout(current_user: AuthenticatedUser = Depends(get_current_user)) -> None:
    supabase_auth.sign_out(current_user.access_token)


@router.get("/me", response_model=CurrentUserResponse)
def get_me(current_user: AuthenticatedUser = Depends(get_current_user)) -> CurrentUserResponse:
    return CurrentUserResponse(id=current_user.id, email=current_user.email)

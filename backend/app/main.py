import logging
import math
import os
from contextlib import asynccontextmanager
from datetime import datetime, timezone

from fastapi import FastAPI, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import SQLAlchemyError

from app.ai.llm.model_check import start_model_check
from app.api.v1.auth import router as auth_router
from app.api.v1.candidates import router as candidates_router
from app.api.v1.health import router as health_router
from app.api.v1.interviews import MAX_VIDEO_ANSWER_BYTES, MAX_VOICE_ANSWER_BYTES
from app.api.v1.interviews import router as interviews_router
from app.api.v1.resumes import MAX_RESUME_UPLOAD_BYTES
from app.api.v1.resumes import router as resumes_router
from app.api.v1.usage import router as usage_router
from app.core import config
from app.core.config import APP_NAME, CORS_ALLOW_ORIGINS, missing_required_settings
from app.core.exceptions import CodedHTTPException, UsageRefusal
from app.core.input_limits import LimitExceeded
from app.core.request_size import RequestSizeLimitMiddleware, upload_limits

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(_: FastAPI):
    """Name the settings this deployment is missing, once, at startup.

    Each one breaks a specific user-facing step (sign-in, resume upload,
    question generation) with an error the caller cannot act on, and finding
    that out one failed request at a time is what makes it hard to diagnose.
    Names only -- no value of any setting is ever logged.
    """
    missing = missing_required_settings()
    if missing:
        logger.error(
            "Missing required configuration: %s. See backend/.env.example; the "
            "features that depend on these settings will fail until they are set.",
            ", ".join(missing),
        )
    if config.TRUSTED_PROXY_HOPS == 0 and os.getenv("FORWARDED_ALLOW_IPS", "").strip() == "*":
        logger.warning(
            "FORWARDED_ALLOW_IPS=* with TRUSTED_PROXY_HOPS=0: the login/signup limiter keys on the "
            "address uvicorn takes from the visitor-supplied end of X-Forwarded-For. Set "
            "TRUSTED_PROXY_HOPS to the number of proxies in front of this API (see README)."
        )
    elif config.TRUSTED_PROXY_HOPS == 0 and os.getenv("RENDER", "").strip().lower() == "true":
        logger.warning(
            "Running on Render with TRUSTED_PROXY_HOPS=0: every visitor arrives from Render's "
            "proxy address. Login limits stay per account, but set TRUSTED_PROXY_HOPS (see README)."
        )
    if config.GEMINI_MODEL_CHECK and config.LLM_PROVIDER == "gemini" and config.GEMINI_API_KEY:
        start_model_check(config.GEMINI_API_KEY, config.GEMINI_MODEL)
    yield


def create_app() -> FastAPI:
    """The API docs and its machine-readable description are served only when
    config.API_DOCS_ENABLED; in production all three routes return 404."""
    docs = config.API_DOCS_ENABLED
    return FastAPI(
        title=APP_NAME,
        version="0.1.0",
        lifespan=lifespan,
        docs_url="/docs" if docs else None,
        redoc_url="/redoc" if docs else None,
        openapi_url="/openapi.json" if docs else None,
    )


app = create_app()
# Added before CORS, so it runs inside it: a 413 still carries the CORS headers the
# browser needs to read the message.
app.add_middleware(
    RequestSizeLimitMiddleware,
    limit_for=upload_limits(
        {
            "/resumes/upload": MAX_RESUME_UPLOAD_BYTES,
            "/voice-answers": MAX_VOICE_ANSWER_BYTES,
            "/video-answers": MAX_VIDEO_ANSWER_BYTES,
        }
    ),
)
# Bearer tokens (not cookies) carry auth, so credentials stay disabled and the
# origin allowlist is explicit rather than a wildcard.
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ALLOW_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(health_router, prefix="/api/v1")
app.include_router(auth_router, prefix="/api/v1")
app.include_router(candidates_router, prefix="/api/v1")
app.include_router(resumes_router, prefix="/api/v1")
app.include_router(interviews_router, prefix="/api/v1")
app.include_router(usage_router, prefix="/api/v1")


@app.exception_handler(RequestValidationError)
async def handle_validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
    """A value over one of the input limits gets its own plain message; any other
    invalid request gets FastAPI's usual field-by-field 422."""
    for error in exc.errors():
        cause = (error.get("ctx") or {}).get("error")
        if isinstance(cause, LimitExceeded):
            return JSONResponse(status_code=422, content={"detail": str(cause), "code": "input_limit"})
    return await request_validation_exception_handler(request, exc)


@app.exception_handler(SQLAlchemyError)
def handle_database_error(request: Request, exc: SQLAlchemyError) -> JSONResponse:
    logger.error("Database error while handling %s %s", request.method, request.url.path)
    return JSONResponse(status_code=503, content={"detail": "Database is unavailable"})


def _utc_timestamp(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


@app.exception_handler(CodedHTTPException)
def handle_coded_http_exception(request: Request, exc: CodedHTTPException) -> JSONResponse:
    content: dict = {"detail": exc.detail}
    if exc.code:
        content["code"] = exc.code
    return JSONResponse(status_code=exc.status_code, content=content, headers=exc.headers)


@app.exception_handler(UsageRefusal)
def handle_usage_refusal(request: Request, exc: UsageRefusal) -> JSONResponse:
    """A usage rule refused the request: say which, and when it can be tried again.

    reset_at is a UTC instant; the frontend shows it in the visitor's own time zone.
    """
    content: dict = {"detail": exc.message, "code": exc.code}
    headers: dict[str, str] = {}
    if exc.reset_at is not None:
        content["reset_at"] = _utc_timestamp(exc.reset_at)
        wait = (exc.reset_at - datetime.now(timezone.utc)).total_seconds()
        headers["Retry-After"] = str(max(1, math.ceil(wait)))
    return JSONResponse(status_code=exc.status_code, content=content, headers=headers)

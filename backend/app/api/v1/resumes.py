"""Resume API routes."""

import logging
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import ValidationError
from sqlalchemy.orm import Session

from app.ai.ats.scorer import InvalidJobDescriptionError, score_resume
from app.ai.llm.gemini_provider import ContentBlockedError
from app.ai.question_engine.experience import estimate_experience_years, suggest_difficulty
from app.ai.resume_intelligence.pdf_processor import PDFExtractionError, PDFTooLarge
from app.ai.resume_intelligence.processor import ResumeProcessor
from app.core.exceptions import CodedHTTPException
from app.core.security import ensure_owner, get_current_user
from app.db import storage as resume_storage
from app.db.base import new_id
from app.db.database import get_session
from app.db.repositories import candidate_repository, resume_repository
from app.db.supabase_auth import AuthenticatedUser
from app.schemas.ats import ATSScoreRequest, ATSScoreResponse
from app.schemas.resume import CandidateProfile
from app.schemas.interview import (
    ResumeCreateRequest,
    ResumeCreateResponse,
    ResumeDeletionResponse,
    ResumeListItem,
    ResumeListResponse,
    ResumeUploadResponse,
)
from app.services import usage

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/resumes", tags=["resumes"])

MAX_RESUME_UPLOAD_BYTES = 10 * 1024 * 1024
PDF_MAGIC_BYTES = b"%PDF-"


RESUME_NOT_FOUND = "Resume not found"


def _as_utc(value: datetime) -> datetime:
    # SQLite returns naive timestamps; every stored timestamp is UTC.
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _headline(profile: dict) -> str | None:
    experience = profile.get("experience") or []
    if not experience or not isinstance(experience[0], dict):
        return None
    position = (experience[0].get("position") or "").strip()
    company = (experience[0].get("company") or "").strip()
    if position and company:
        return f"{position} at {company}"
    return position or company or None


@router.get("", response_model=ResumeListResponse)
def list_resumes(
    current_user: AuthenticatedUser = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> ResumeListResponse:
    """The signed-in user's resumes, newest first, with how many interviews used each."""
    if not current_user.id:
        raise HTTPException(status_code=401, detail="Invalid or expired credentials")
    items = []
    for summary in resume_repository.list_resumes_for_owner(session, current_user.id):
        profile = summary.resume.profile or {}
        identity = profile.get("identity") or {}
        years = _experience_years(profile)
        items.append(
            ResumeListItem(
                resume_id=summary.resume.id,
                candidate_id=summary.resume.candidate_id,
                full_name=identity.get("full_name"),
                headline=_headline(profile),
                uploaded_at=_as_utc(summary.resume.created_at),
                interview_count=summary.interview_count,
                has_stored_pdf=bool(summary.resume.storage_path),
                experience_years=years,
                suggested_difficulty=suggest_difficulty(years),
            )
        )
    return ResumeListResponse(items=items)


def _experience_years(profile: dict) -> float | None:
    """Years of work on a stored profile; None if an older profile no longer validates."""
    try:
        return estimate_experience_years(CandidateProfile.model_validate(profile))
    except ValidationError:
        return None


@router.delete("/{resume_id}", response_model=ResumeDeletionResponse)
def delete_resume(
    resume_id: str,
    current_user: AuthenticatedUser = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> ResumeDeletionResponse:
    """Delete a resume, its stored PDF, its claims and every interview that used it.

    Owner only: another user's resume answers 404, exactly like one that does not
    exist. The PDF is deleted first; if Storage cannot confirm that, nothing is
    deleted, so the request can simply be repeated. A PDF that is already gone
    counts as deleted. The candidate record (name and email) is deleted too when
    nothing else uses it. Usage counts are not handed back.
    """
    resume = resume_repository.get_resume(session, resume_id)
    owner = resume.candidate.owner_user_id if resume is not None else None
    if resume is None or not owner or not current_user.id or owner != current_user.id:
        raise HTTPException(status_code=404, detail=RESUME_NOT_FOUND)

    pdf_deleted = False
    if resume.storage_path:
        try:
            resume_storage.remove_resume_pdf(resume.storage_path)
        except resume_storage.StorageDeleteError as exc:
            logger.warning("Resume %s not deleted: its stored PDF could not be removed (%s)", resume_id, exc)
            raise HTTPException(
                status_code=503,
                detail="Your resume file couldn't be deleted right now, so nothing was deleted. Please try again in a moment.",
            ) from exc
        pdf_deleted = True

    deletion = resume_repository.delete_resume_with_interviews(session, resume)
    logger.info(
        "Deleted resume %s with %d interview(s)%s",
        resume_id,
        deletion.interviews_deleted,
        " and its candidate record" if deletion.candidate_deleted else "",
    )
    return ResumeDeletionResponse(
        resume_id=resume_id,
        pdf_deleted=pdf_deleted,
        interviews_deleted=deletion.interviews_deleted,
        candidate_deleted=deletion.candidate_deleted,
    )


@router.post("", response_model=ResumeCreateResponse)
def create_resume(
    request: ResumeCreateRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> ResumeCreateResponse:
    candidate = candidate_repository.get_candidate(session, request.candidate_id)
    if candidate is None:
        raise HTTPException(status_code=404, detail="Candidate not found")
    ensure_owner(candidate.owner_user_id, current_user)

    reservation = usage.reserve_profile(current_user.id)
    try:
        resume = resume_repository.create_resume(
            session,
            candidate_id=request.candidate_id,
            profile=request.profile,
        )
        profile = resume_repository.load_candidate_profile(session, resume.id)
    except BaseException:
        if reservation is not None:
            reservation.refund()
        raise
    return ResumeCreateResponse(
        resume_id=resume.id,
        candidate_id=resume.candidate_id,
        claim_ids=[claim.claim_id for claim in profile.claims if claim.claim_id]
        if profile
        else [],
    )


@router.post("/upload", response_model=ResumeUploadResponse)
def upload_resume(
    file: UploadFile = File(...),
    candidate_id: str | None = Form(None),
    current_user: AuthenticatedUser = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> ResumeUploadResponse:
    if candidate_id is not None:
        candidate = candidate_repository.get_candidate(session, candidate_id)
        if candidate is None:
            raise HTTPException(status_code=404, detail="Candidate not found")
        ensure_owner(candidate.owner_user_id, current_user)

    pdf_bytes = file.file.read(MAX_RESUME_UPLOAD_BYTES + 1)
    if not pdf_bytes:
        raise HTTPException(status_code=422, detail="Uploaded file is empty")
    if len(pdf_bytes) > MAX_RESUME_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Uploaded file is too large")
    if not pdf_bytes.startswith(PDF_MAGIC_BYTES):
        raise HTTPException(status_code=415, detail="Uploaded file must be a PDF")

    # Checked before the analysis, not after: the upload cannot succeed without
    # somewhere to put the file, and analysis is the expensive step of this
    # request. Failing here also keeps a missing-configuration error from being
    # reported as an upstream storage outage further down.
    if not resume_storage.is_configured():
        logger.error(
            "Resume upload rejected: Supabase Storage is not configured "
            "(SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY)."
        )
        raise HTTPException(
            status_code=503, detail="Resume storage is not configured on this server"
        )

    # Counted once the file is known to be a PDF we can store. A failure on our
    # side (storage, database, Gemini unreachable, a usage refusal) hands the
    # upload back; a failure the file itself caused keeps it counted.
    usage.ensure_new_work_open()
    reservation = usage.reserve_upload(current_user.id)
    try:
        return _analyze_and_store(session, current_user, candidate_id, pdf_bytes)
    except _FileRejected:
        raise
    except BaseException:
        if reservation is not None:
            reservation.refund()
        raise


# A PDF with more pages or text than a resume would have; a file over the byte
# limit gets 413 without this code.
RESUME_TOO_LONG_CODE = "resume_too_long"


class _FileRejected(CodedHTTPException):
    """The uploaded file itself could not be used, so its upload stays counted."""


def _caused_by(exc: BaseException, kind: type[BaseException]) -> bool:
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        if isinstance(current, kind):
            return True
        seen.add(id(current))
        current = current.__cause__ or current.__context__
    return False


def _analyze_and_store(
    session: Session,
    current_user: AuthenticatedUser,
    candidate_id: str | None,
    pdf_bytes: bytes,
) -> ResumeUploadResponse:
    try:
        profile = ResumeProcessor().process_resume(pdf_bytes)
    except PDFTooLarge as exc:
        # 413, like a file over the size limit, so the page shows the reason.
        raise _FileRejected(status_code=413, detail=str(exc), code=RESUME_TOO_LONG_CODE) from exc
    except PDFExtractionError as exc:
        raise _FileRejected(status_code=422, detail=str(exc)) from exc
    except ValueError as exc:
        # The provider's own message can carry upstream detail the caller has no
        # use for, so it goes to the server log and the caller gets the status.
        logger.warning("Resume analysis failed: %s", exc)
        if _caused_by(exc, ContentBlockedError):
            raise _FileRejected(
                status_code=422,
                detail="This file's content couldn't be analyzed. Please upload a standard resume.",
            ) from exc
        raise HTTPException(
            status_code=502, detail="Could not analyze the resume right now"
        ) from exc

    if candidate_id is None:
        candidate = candidate_repository.create_candidate(
            session,
            full_name=profile.identity.full_name,
            email=profile.identity.email,
            owner_user_id=current_user.id,
        )
        candidate_id = candidate.id

    resume_id = new_id()
    storage_path = resume_storage.resume_storage_path(candidate_id, resume_id)
    try:
        resume_storage.upload_resume_pdf(storage_path, pdf_bytes)
    except resume_storage.StorageNotConfiguredError as exc:
        # A deployment problem, not an upstream one: the bucket named by
        # SUPABASE_RESUME_BUCKET does not exist, so no retry can succeed. The
        # setting and bucket name are configuration, not secrets, so naming them
        # in the log is what makes this diagnosable.
        logger.error("Resume upload cannot proceed: %s", exc)
        raise HTTPException(
            status_code=503, detail="Resume storage is not configured on this server"
        ) from exc
    except resume_storage.StorageUploadError as exc:
        logger.warning("Resume storage upload failed: %s", exc)
        raise HTTPException(
            status_code=502, detail="Failed to store the uploaded resume file"
        ) from exc

    # The PDF is in the bucket from here on, but the row that references it is
    # still uncommitted. If persisting fails, the request transaction rolls back
    # and nothing would point at the object, so remove it rather than orphan it.
    try:
        resume = resume_repository.create_resume(
            session,
            candidate_id,
            profile,
            resume_id=resume_id,
            storage_path=storage_path,
        )
        stored_profile = resume_repository.load_candidate_profile(session, resume.id)
    except Exception:
        resume_storage.delete_resume_pdf(storage_path)
        raise

    return ResumeUploadResponse(
        resume_id=resume.id,
        candidate_id=resume.candidate_id,
        profile=stored_profile,
    )


@router.post("/{resume_id}/ats-score", response_model=ATSScoreResponse)
def get_ats_score(
    resume_id: str,
    request: ATSScoreRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> ATSScoreResponse:
    resume = resume_repository.get_resume(session, resume_id)
    if resume is None:
        raise HTTPException(status_code=404, detail="Resume not found")
    ensure_owner(resume.candidate.owner_user_id, current_user)

    profile = resume_repository.load_candidate_profile(session, resume_id)

    try:
        result = score_resume(profile, request.job_description)
    except InvalidJobDescriptionError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc

    return ATSScoreResponse(resume_id=resume_id, **result.__dict__)

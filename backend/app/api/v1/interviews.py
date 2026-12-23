"""Interview API routes."""

import base64
import logging

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from sqlalchemy.orm import Session

from app.ai.voice.client import VoiceClient, VoiceConfigurationError
from app.ai.voice.provider import (
    TranscriptionRateLimitedError,
    TranscriptionUnavailableError,
    UnsupportedAudioError,
)
from app.core import config
from app.core.constants import (
    INTERVIEW_STATUS_COMPLETED,
    INTERVIEW_STATUS_CREATED,
    INTERVIEW_STATUS_IN_PROGRESS,
)
from app.core.exceptions import InterviewPipelineError
from app.core.security import ensure_owner, get_current_user
from app.db.database import get_session
from app.db.models import Interview
from app.db.repositories import (
    assessment_repository,
    candidate_repository,
    interview_repository,
    resume_repository,
)
from app.db.supabase_auth import AuthenticatedUser
from app.schemas.assessment import FinalAssessment
from app.schemas.interview import (
    InterviewAnswerRequest,
    InterviewAnswerResponse,
    InterviewListResponse,
    InterviewQuestionResponse,
    InterviewStartRequest,
    InterviewStateResponse,
    InterviewStatusCounts,
    InterviewTurnResponse,
    AnsweredTurnResponse,
)
from app.schemas.question import GeneratedQuestion
from app.schemas.resume import CandidateProfile
from app.schemas.video import VideoAnswerResponse
from app.schemas.voice import QuestionAudioResponse, VoiceAnswerResponse
from app.services import usage
from app.services.interview import assessment_service
from app.services.interview.turn_service import InterviewTurnService

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/interviews", tags=["interviews"])

MAX_VOICE_ANSWER_BYTES = 15 * 1024 * 1024
ALLOWED_AUDIO_MIME_TYPES = {
    "audio/wav",
    "audio/wave",
    "audio/x-wav",
    "audio/mpeg",
    "audio/mp3",
    "audio/webm",
    "audio/ogg",
    "audio/mp4",
    "audio/x-m4a",
    "audio/aac",
}

INTERVIEW_LIST_DEFAULT_LIMIT = 10
INTERVIEW_LIST_MAX_LIMIT = 50
KNOWN_INTERVIEW_STATUSES = frozenset(
    {INTERVIEW_STATUS_CREATED, INTERVIEW_STATUS_IN_PROGRESS, INTERVIEW_STATUS_COMPLETED}
)

MAX_VIDEO_ANSWER_BYTES = 50 * 1024 * 1024
ALLOWED_VIDEO_MIME_TYPES = {
    "video/mp4",
    "video/webm",
    "video/quicktime",
    "video/x-msvideo",
    "video/x-matroska",
}


def _base_mime_type(content_type: str | None) -> str:
    """Normalize an upload's content type for allowlist checks.

    Browser MediaRecorder uploads carry codec parameters (e.g.
    'audio/webm;codecs=opus'), which name the same media type as the bare form.
    """
    return (content_type or "").split(";")[0].strip().lower()


def _voice_not_configured(interview_id: str, exc: VoiceConfigurationError) -> HTTPException:
    """Report a voice provider this deployment cannot build as 503.

    A configuration problem -- no GEMINI_API_KEY, an unknown VOICE_PROVIDER, an
    empty model name -- is not something a retry can fix. Its detail names
    settings, so it goes to the server log and the caller gets only the status,
    the same way an unconfigured storage bucket is reported.
    """
    logger.error("Voice is not configured; interview %s cannot use it: %s", interview_id, exc)
    return HTTPException(
        status_code=503, detail="Voice features are not configured on this server"
    )


def _require_transcript(transcript: str, interview_id: str) -> str:
    """Reject a blank transcript before it reaches the interview pipeline.

    The provider interface only promises a string, so an empty transcript is
    rejected here rather than being analyzed and scored as a real answer.
    """
    if not transcript.strip():
        logger.info("Transcription produced no speech for interview %s", interview_id)
        raise HTTPException(
            status_code=422, detail="No speech was detected in the recording"
        )
    return transcript


def _execute_answer_turn(
    session: Session,
    interview: Interview,
    request_turn_id: str,
    answer: str,
) -> tuple[InterviewTurnService, GeneratedQuestion | None]:
    """Validate turn state and run one answer submission through the shared pipeline.

    Used by both the text and voice answer routes so the two transports stay
    behaviorally identical -- only how the answer text is obtained differs.
    The question is None when this was the interview's last allowed answer; the
    interview is then completed here and its assessment attempted.
    """
    if interview.status == INTERVIEW_STATUS_COMPLETED:
        raise HTTPException(
            status_code=409, detail="Interview has already been completed and cannot accept new answers"
        )
    if interview.status != INTERVIEW_STATUS_IN_PROGRESS:
        raise HTTPException(status_code=409, detail="Interview is not in progress")

    service = InterviewTurnService.load(session, interview.id)
    current_turn_id = service.current_turn_id
    if current_turn_id is None:
        raise HTTPException(status_code=409, detail="Interview has no pending turn")
    if request_turn_id != current_turn_id:
        requested_turn = interview_repository.get_turn(session, request_turn_id)
        if requested_turn is None:
            raise HTTPException(status_code=404, detail="Interview turn not found")
        if requested_turn.interview_id != interview.id:
            raise HTTPException(
                status_code=400,
                detail="Interview turn does not belong to this interview",
            )
        if requested_turn.answer is not None:
            raise HTTPException(status_code=409, detail="Interview turn already answered")
        raise HTTPException(status_code=409, detail="Interview turn is not current")
    turn_number = service.current_turn_number or 0
    if turn_number > config.MAX_ANSWERS_PER_INTERVIEW:
        raise HTTPException(
            status_code=409,
            detail=(
                f"This interview has reached its limit of {config.MAX_ANSWERS_PER_INTERVIEW} "
                "answers. Finish it to see your report."
            ),
        )
    # The last allowed answer ends the interview: no further question is generated.
    final = turn_number == config.MAX_ANSWERS_PER_INTERVIEW

    try:
        question = service.submit_answer(answer, final=final)
    except InterviewPipelineError as exc:
        logger.warning("Interview turn failed for interview %s: %s", interview.id, exc)
        raise HTTPException(
            status_code=502, detail="Could not process this answer right now"
        ) from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    if (
        service.last_answered_turn is None
        or service.last_answer_analysis is None
        or service.last_evaluation is None
        or service.last_decision is None
        or (question is not None and service.current_turn_id is None)
    ):
        raise HTTPException(status_code=500, detail="Interview turn was not persisted")

    if question is None:
        interview_repository.mark_completed(session, interview.id)
        # As in /complete: the completion and the last answer are saved before the
        # assessment's model calls, so they stand even if the assessment fails.
        session.commit()
        _assess_completed_interview(session, interview.id, interview.objective)

    return service, question


@router.get("", response_model=InterviewListResponse)
def list_interviews(
    limit: int = Query(INTERVIEW_LIST_DEFAULT_LIMIT, ge=1, le=INTERVIEW_LIST_MAX_LIMIT),
    current_user: AuthenticatedUser = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> InterviewListResponse:
    """The authenticated user's most recent interviews, newest first, plus status counts.

    Read-only. The owner is always the authenticated user; no owner, user or
    candidate id is taken from the request. An assessment appears only if it is
    already stored -- none is ever generated here. Counts cover all of the user's
    interviews, independently of `limit`.
    """
    # Mirrors ensure_owner: an identity without an id must never match anything.
    if not current_user.id:
        raise HTTPException(status_code=401, detail="Invalid or expired credentials")

    items = interview_repository.list_interview_summaries(session, current_user.id, limit)
    by_status = interview_repository.count_interviews_by_status(session, current_user.id)

    # Any status other than the known three is counted, not dropped, so the
    # four parts always add up to the total.
    unexpected = {status: count for status, count in by_status.items() if status not in KNOWN_INTERVIEW_STATUSES}
    if unexpected:
        logger.warning(
            "Interview list found %d interview(s) with unexpected status values: %s",
            sum(unexpected.values()),
            ", ".join(sorted(str(status) for status in unexpected)),
        )
    return InterviewListResponse(
        items=items,
        limit=limit,
        counts=InterviewStatusCounts(
            total=sum(by_status.values()),
            created=by_status.get(INTERVIEW_STATUS_CREATED, 0),
            in_progress=by_status.get(INTERVIEW_STATUS_IN_PROGRESS, 0),
            completed=by_status.get(INTERVIEW_STATUS_COMPLETED, 0),
            other=sum(unexpected.values()),
        ),
    )


@router.post("", response_model=InterviewQuestionResponse)
def start_interview(
    request: InterviewStartRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> InterviewQuestionResponse:
    # An inline profile is saved as a new resume, so it counts toward the day's
    # profiles; if the interview then fails to start, nothing was saved and the
    # count is handed back.
    profile_reservation = (
        usage.reserve_profile(current_user.id)
        if request.candidate_profile is not None and not request.resume_id
        else None
    )
    try:
        return _start_interview(request, current_user, session)
    except BaseException:
        if profile_reservation is not None:
            profile_reservation.refund()
        raise


def _start_interview(
    request: InterviewStartRequest, current_user: AuthenticatedUser, session: Session
) -> InterviewQuestionResponse:
    candidate_id = request.candidate_id
    resume_id = request.resume_id
    profile = request.candidate_profile

    if resume_id:
        resume = resume_repository.get_resume(session, resume_id)
        if resume is None:
            raise HTTPException(status_code=404, detail="Resume not found")
        if candidate_id is not None and candidate_id != resume.candidate_id:
            raise HTTPException(
                status_code=400,
                detail="Resume does not belong to the supplied candidate",
            )
        ensure_owner(resume.candidate.owner_user_id, current_user)
        candidate_id = resume.candidate_id
        profile = resume_repository.load_candidate_profile(session, resume_id)
    elif profile:
        if candidate_id is None:
            candidate = candidate_repository.create_candidate(
                session,
                full_name=profile.identity.full_name,
                email=profile.identity.email,
                owner_user_id=current_user.id,
            )
            candidate_id = candidate.id
        else:
            existing_candidate = candidate_repository.get_candidate(session, candidate_id)
            if existing_candidate is None:
                raise HTTPException(status_code=404, detail="Candidate not found")
            ensure_owner(existing_candidate.owner_user_id, current_user)

        resume = resume_repository.create_resume(session, candidate_id, profile)
        resume_id = resume.id
        profile = resume_repository.load_candidate_profile(session, resume_id)
    else:
        raise HTTPException(
            status_code=400,
            detail="Provide either resume_id or candidate_profile to start an interview",
        )

    # Checked after the request is known to be valid, so a mistaken request never
    # uses up one of the day's interviews. Every failure from here on is ours (the
    # request itself was fine), so any of them hands the interview back.
    usage.ensure_new_work_open()
    reservation = usage.reserve_interview(current_user.id)
    try:
        return _open_interview(session, request, candidate_id, resume_id, profile)
    except BaseException:
        if reservation is not None:
            reservation.refund()
        raise


def _open_interview(
    session: Session,
    request: InterviewStartRequest,
    candidate_id: str,
    resume_id: str,
    profile: CandidateProfile | None,
) -> InterviewQuestionResponse:
    interview = interview_repository.create_interview(
        session,
        candidate_id=candidate_id,
        resume_id=resume_id,
        objective=request.objective,
        difficulty=request.difficulty,
    )
    service = InterviewTurnService(
        interview_id=interview.id,
        interview_objective=interview.objective,
        candidate_profile=profile,
        difficulty=interview.difficulty,
        session=session,
    )
    try:
        question = service.start_interview()
    except InterviewPipelineError as exc:
        # The pipeline error carries the provider's own message, which can name
        # upstream quota or model detail the caller cannot act on. It belongs in
        # the server log, not in the response body.
        logger.warning("Could not open interview %s: %s", interview.id, exc)
        raise HTTPException(
            status_code=502, detail="Could not generate the first question right now"
        ) from exc

    turn_id = service.current_turn_id
    if turn_id is None:
        raise HTTPException(status_code=500, detail="Interview turn was not persisted")

    interview_repository.mark_in_progress(session, interview.id)

    return InterviewQuestionResponse(
        interview_id=interview.id,
        candidate_id=candidate_id,
        resume_id=resume_id,
        difficulty=service.difficulty,
        status=INTERVIEW_STATUS_IN_PROGRESS,
        turn_id=turn_id,
        question=question,
        max_answers=config.MAX_ANSWERS_PER_INTERVIEW,
    )


@router.post("/{interview_id}/answers", response_model=InterviewAnswerResponse)
def submit_answer(
    interview_id: str,
    request: InterviewAnswerRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> InterviewAnswerResponse:
    interview = interview_repository.get_interview(session, interview_id)
    if interview is None:
        raise HTTPException(status_code=404, detail="Interview not found")
    ensure_owner(interview.candidate.owner_user_id, current_user)

    service, question = _execute_answer_turn(session, interview, request.turn_id, request.answer)

    return InterviewAnswerResponse(
        interview_id=interview.id,
        answered_turn=AnsweredTurnResponse(
            turn_id=service.last_answered_turn.id,
            turn_number=service.last_answered_turn.turn_number,
            question=service.last_answered_turn.question,
            answer=service.last_answered_turn.answer,
        ),
        answer_analysis=service.last_answer_analysis,
        evaluation=service.last_evaluation,
        interviewer_decision=service.last_decision,
        next_turn_id=service.current_turn_id,
        next_question=question,
        difficulty=service.difficulty,
        status=interview.status,
        knowledge_state=service.knowledge_state,
        max_answers=config.MAX_ANSWERS_PER_INTERVIEW,
        interview_completed=question is None,
    )


@router.get("/{interview_id}/question-audio", response_model=QuestionAudioResponse)
def get_question_audio(
    interview_id: str,
    current_user: AuthenticatedUser = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> QuestionAudioResponse:
    interview = interview_repository.get_interview(session, interview_id)
    if interview is None:
        raise HTTPException(status_code=404, detail="Interview not found")
    ensure_owner(interview.candidate.owner_user_id, current_user)

    service = InterviewTurnService.load(session, interview_id)
    if service.current_question is None or service.current_turn_id is None:
        raise HTTPException(status_code=409, detail="Interview has no pending question")

    # Question audio needs text-to-speech only; speech-to-text settings are never read.
    try:
        audio_bytes, mime_type = VoiceClient().synthesize(service.current_question.question)
    except VoiceConfigurationError as exc:
        raise _voice_not_configured(interview_id, exc) from exc
    except (ValueError, RuntimeError) as exc:
        logger.warning("Speech synthesis failed for interview %s: %s", interview_id, exc)
        raise HTTPException(
            status_code=502, detail="Failed to generate audio for this question"
        ) from exc

    return QuestionAudioResponse(
        turn_id=service.current_turn_id,
        audio_base64=base64.b64encode(audio_bytes).decode("ascii"),
        audio_mime_type=mime_type,
    )


@router.post("/{interview_id}/voice-answers", response_model=VoiceAnswerResponse)
def submit_voice_answer(
    interview_id: str,
    turn_id: str = Form(...),
    file: UploadFile = File(...),
    current_user: AuthenticatedUser = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> VoiceAnswerResponse:
    interview = interview_repository.get_interview(session, interview_id)
    if interview is None:
        raise HTTPException(status_code=404, detail="Interview not found")
    ensure_owner(interview.candidate.owner_user_id, current_user)

    audio_bytes = file.file.read(MAX_VOICE_ANSWER_BYTES + 1)
    if not audio_bytes:
        raise HTTPException(status_code=422, detail="Uploaded audio is empty")
    if len(audio_bytes) > MAX_VOICE_ANSWER_BYTES:
        raise HTTPException(status_code=413, detail="Uploaded audio is too large")
    mime_type = _base_mime_type(file.content_type)
    if mime_type not in ALLOWED_AUDIO_MIME_TYPES:
        raise HTTPException(status_code=415, detail="Uploaded file must be a supported audio format")

    # Transcription needs speech-to-text only. Text-to-speech is built later, and
    # only for the optional spoken next question, so its settings cannot block
    # the answer itself.
    voice_client = VoiceClient()
    try:
        transcribed_answer = voice_client.transcribe(audio_bytes, mime_type)
    except VoiceConfigurationError as exc:
        raise _voice_not_configured(interview_id, exc) from exc
    except TranscriptionUnavailableError as exc:
        # The configured speech model or key cannot be used: retrying will not
        # help, but the candidate can still answer this same turn in text.
        logger.error("Speech-to-text is unavailable for interview %s: %s", interview_id, exc)
        raise HTTPException(
            status_code=503,
            detail=(
                "Voice transcription is unavailable on this server right now. "
                "You can continue this interview by typing your answer."
            ),
        ) from exc
    except UnsupportedAudioError as exc:
        logger.warning("Transcription rejected the audio for interview %s: %s", interview_id, exc)
        raise HTTPException(
            status_code=422,
            detail="The recording could not be transcribed. Please record your answer again.",
        ) from exc
    except TranscriptionRateLimitedError as exc:
        logger.warning("Transcription is rate-limited for interview %s: %s", interview_id, exc)
        raise HTTPException(
            status_code=429,
            detail="Voice transcription is busy right now. Please wait a moment and try again.",
            headers={"Retry-After": "30"},
        ) from exc
    except (ValueError, RuntimeError) as exc:
        logger.warning("Transcription failed for interview %s: %s", interview_id, exc)
        raise HTTPException(
            status_code=502, detail="Failed to transcribe the recorded answer"
        ) from exc

    _require_transcript(transcribed_answer, interview_id)

    service, question = _execute_answer_turn(session, interview, turn_id, transcribed_answer)

    # The answer is evaluated and persisted by this point. Raising here would roll
    # the whole turn back and discard it, so a synthesis failure -- including
    # text-to-speech not being configured at all -- degrades to a text-only next
    # question instead. Both are logged; a missing configuration at error level,
    # since it will recur on every turn until the deployment is fixed.
    next_audio_base64: str | None = None
    next_audio_mime: str | None = None
    try:
        if question is not None:
            next_audio_bytes, next_audio_mime = voice_client.synthesize(question.question)
            next_audio_base64 = base64.b64encode(next_audio_bytes).decode("ascii")
    except VoiceConfigurationError as exc:
        logger.error(
            "Speech synthesis is not configured; interview %s continues text-only: %s",
            interview_id,
            exc,
        )
    except (ValueError, RuntimeError) as exc:
        logger.warning("Speech synthesis failed for interview %s: %s", interview_id, exc)

    return VoiceAnswerResponse(
        interview_id=interview.id,
        answered_turn=AnsweredTurnResponse(
            turn_id=service.last_answered_turn.id,
            turn_number=service.last_answered_turn.turn_number,
            question=service.last_answered_turn.question,
            answer=service.last_answered_turn.answer,
        ),
        answer_analysis=service.last_answer_analysis,
        evaluation=service.last_evaluation,
        interviewer_decision=service.last_decision,
        next_turn_id=service.current_turn_id,
        next_question=question,
        difficulty=service.difficulty,
        status=interview.status,
        knowledge_state=service.knowledge_state,
        max_answers=config.MAX_ANSWERS_PER_INTERVIEW,
        interview_completed=question is None,
        transcribed_answer=transcribed_answer,
        next_question_audio_base64=next_audio_base64,
        next_question_audio_mime_type=next_audio_mime,
    )


@router.post("/{interview_id}/video-answers", response_model=VideoAnswerResponse)
def submit_video_answer(
    interview_id: str,
    turn_id: str = Form(...),
    file: UploadFile = File(...),
    current_user: AuthenticatedUser = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> VideoAnswerResponse:
    """Transcribe a candidate's video answer and run it through the shared pipeline.

    This computes no behavioral/emotion signals -- see
    app.ai.video.provider.VideoAnalysisProvider for that (currently
    unimplemented) extension point.
    """
    interview = interview_repository.get_interview(session, interview_id)
    if interview is None:
        raise HTTPException(status_code=404, detail="Interview not found")
    ensure_owner(interview.candidate.owner_user_id, current_user)

    video_bytes = file.file.read(MAX_VIDEO_ANSWER_BYTES + 1)
    if not video_bytes:
        raise HTTPException(status_code=422, detail="Uploaded video is empty")
    if len(video_bytes) > MAX_VIDEO_ANSWER_BYTES:
        raise HTTPException(status_code=413, detail="Uploaded video is too large")
    mime_type = _base_mime_type(file.content_type)
    if mime_type not in ALLOWED_VIDEO_MIME_TYPES:
        raise HTTPException(status_code=415, detail="Uploaded file must be a supported video format")

    # A video answer only needs its speech transcribed; text-to-speech is never built.
    try:
        transcribed_answer = VoiceClient().transcribe(video_bytes, mime_type)
    except VoiceConfigurationError as exc:
        raise _voice_not_configured(interview_id, exc) from exc
    except (ValueError, RuntimeError) as exc:
        logger.warning("Transcription failed for interview %s: %s", interview_id, exc)
        raise HTTPException(
            status_code=502, detail="Failed to transcribe the recorded answer"
        ) from exc

    _require_transcript(transcribed_answer, interview_id)

    service, question = _execute_answer_turn(session, interview, turn_id, transcribed_answer)

    return VideoAnswerResponse(
        interview_id=interview.id,
        answered_turn=AnsweredTurnResponse(
            turn_id=service.last_answered_turn.id,
            turn_number=service.last_answered_turn.turn_number,
            question=service.last_answered_turn.question,
            answer=service.last_answered_turn.answer,
        ),
        answer_analysis=service.last_answer_analysis,
        evaluation=service.last_evaluation,
        interviewer_decision=service.last_decision,
        next_turn_id=service.current_turn_id,
        next_question=question,
        difficulty=service.difficulty,
        status=interview.status,
        knowledge_state=service.knowledge_state,
        max_answers=config.MAX_ANSWERS_PER_INTERVIEW,
        interview_completed=question is None,
        transcribed_answer=transcribed_answer,
    )


@router.post("/{interview_id}/complete", response_model=InterviewStateResponse)
def complete_interview(
    interview_id: str,
    current_user: AuthenticatedUser = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> InterviewStateResponse:
    interview = interview_repository.get_interview(session, interview_id)
    if interview is None:
        raise HTTPException(status_code=404, detail="Interview not found")
    ensure_owner(interview.candidate.owner_user_id, current_user)
    if interview.status == INTERVIEW_STATUS_COMPLETED:
        raise HTTPException(status_code=409, detail="Interview has already been completed")
    if interview.status != INTERVIEW_STATUS_IN_PROGRESS:
        raise HTTPException(status_code=409, detail="Interview cannot be completed from its current state")

    interview_repository.mark_completed(session, interview_id)
    # The completion is saved before any model call, so it stands even if the
    # assessment below fails or the request is interrupted.
    session.commit()

    service = InterviewTurnService.load(session, interview_id)
    turns = interview_repository.get_turns(session, interview_id)
    response = InterviewStateResponse(
        interview_id=interview.id,
        candidate_id=interview.candidate_id,
        resume_id=interview.resume_id,
        objective=interview.objective,
        difficulty=service.difficulty,
        status=interview.status,
        current_question=service.current_question,
        knowledge_state=service.knowledge_state,
        turns=[InterviewTurnResponse.model_validate(turn) for turn in turns],
        max_answers=config.MAX_ANSWERS_PER_INTERVIEW,
    )
    _assess_completed_interview(session, interview_id, interview.objective)
    return response


def _assess_completed_interview(session: Session, interview_id: str, objective: str) -> None:
    """Create the final assessment right after completion, without ever failing completion.

    When it fails the results page offers to try again (POST /assessment), which returns
    the stored assessment if one was created after all, so retrying never duplicates.
    """
    try:
        assessment_service.assess_interview(session, interview_id, objective)
    except ValueError as exc:
        session.rollback()
        logger.info("No assessment created for interview %s: %s", interview_id, exc)
    except Exception as exc:
        session.rollback()
        logger.warning(
            "Automatic assessment failed for interview %s (%s); it can be retried from the results page.",
            interview_id,
            type(exc).__name__,
        )


@router.post("/{interview_id}/assessment", response_model=FinalAssessment)
def create_final_assessment(
    interview_id: str,
    current_user: AuthenticatedUser = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> FinalAssessment:
    interview = interview_repository.get_interview(session, interview_id)
    if interview is None:
        raise HTTPException(status_code=404, detail="Interview not found")
    ensure_owner(interview.candidate.owner_user_id, current_user)

    existing = assessment_repository.get_assessment(session, interview_id)
    if existing is not None:
        return FinalAssessment.model_validate(existing)

    if interview.status != INTERVIEW_STATUS_COMPLETED:
        raise HTTPException(
            status_code=409, detail="Interview must be completed before it can be assessed"
        )

    try:
        row = assessment_service.assess_interview(session, interview_id, interview.objective)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    return FinalAssessment.model_validate(row)


@router.get("/{interview_id}/assessment", response_model=FinalAssessment)
def get_final_assessment(
    interview_id: str,
    current_user: AuthenticatedUser = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> FinalAssessment:
    interview = interview_repository.get_interview(session, interview_id)
    if interview is None:
        raise HTTPException(status_code=404, detail="Interview not found")
    ensure_owner(interview.candidate.owner_user_id, current_user)

    existing = assessment_repository.get_assessment(session, interview_id)
    if existing is None:
        raise HTTPException(
            status_code=404, detail="No assessment has been generated for this interview yet"
        )
    return FinalAssessment.model_validate(existing)


@router.get("/{interview_id}", response_model=InterviewStateResponse)
def get_interview(
    interview_id: str,
    current_user: AuthenticatedUser = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> InterviewStateResponse:
    interview = interview_repository.get_interview(session, interview_id)
    if interview is None:
        raise HTTPException(status_code=404, detail="Interview not found")
    ensure_owner(interview.candidate.owner_user_id, current_user)

    service = InterviewTurnService.load(session, interview_id)
    turns = interview_repository.get_turns(session, interview_id)
    return InterviewStateResponse(
        interview_id=interview.id,
        candidate_id=interview.candidate_id,
        resume_id=interview.resume_id,
        objective=interview.objective,
        difficulty=service.difficulty,
        status=interview.status,
        current_question=service.current_question,
        knowledge_state=service.knowledge_state,
        turns=[InterviewTurnResponse.model_validate(turn) for turn in turns],
        max_answers=config.MAX_ANSWERS_PER_INTERVIEW,
    )

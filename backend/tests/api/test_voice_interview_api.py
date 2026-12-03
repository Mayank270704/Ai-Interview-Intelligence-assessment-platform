"""API tests for the voice interview flow (speech-to-text answers, text-to-speech questions).

The Gemini-backed VoiceClient is mocked throughout -- there are no live STT/TTS
credentials configured for this project, matching the same mocking approach
already used for LLMClient in the text interview tests.
"""

import base64
import logging
from collections.abc import Iterator
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.ai.answer_intelligence.answer_analyzer import AnswerAnalyzer
from app.ai.interviewer_brain.reasoning_engine import InterviewReasoningEngine
from app.ai.llm.client import LLMClient
from app.ai.question_engine.generator import QuestionGenerator
from app.ai.voice import client as voice_client_module
from app.ai.voice.client import VoiceClient
from app.ai.voice.gemini_voice_provider import (
    GeminiSpeechToTextProvider,
    GeminiTextToSpeechProvider,
)
from app.ai.voice.provider import (
    TranscriptionRateLimitedError,
    TranscriptionUnavailableError,
    UnsupportedAudioError,
)
from app.core.security import get_current_user
from app.db.base import Base
from app.db.database import get_session
from app.db.supabase_auth import AuthenticatedUser
from app.main import app
from app.schemas.answer import AnswerAnalysis, ResumeClaimRelationship
from app.schemas.interview_decision import InterviewDecision
from app.schemas.question import GeneratedQuestion
from app.schemas.resume import CandidateIdentity, CandidateProfile, Claim, Skill

CLAIM_TEXT = "Improved model accuracy by 18%"
TEST_USER = AuthenticatedUser(id="test-user-1", email="tester@example.com", access_token="test-token")
OTHER_USER = AuthenticatedUser(id="test-user-2", email="other@example.com", access_token="other-token")
VALID_AUDIO = b"RIFF....WAVEfmt fake audio bytes"


@pytest.fixture
def api_session() -> Iterator[Session]:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)
    session = factory()
    try:
        yield session
    finally:
        session.close()
        engine.dispose()


@pytest.fixture
def client(api_session: Session) -> Iterator[TestClient]:
    def override_get_session() -> Iterator[Session]:
        try:
            yield api_session
            api_session.commit()
        except Exception:
            api_session.rollback()
            raise

    app.dependency_overrides[get_session] = override_get_session
    app.dependency_overrides[get_current_user] = lambda: TEST_USER
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()


def _profile() -> CandidateProfile:
    return CandidateProfile(
        identity=CandidateIdentity(full_name="Jane Doe", email="jane@example.com"),
        professional_summary="Machine Learning Engineer",
        skills=[Skill(name="Machine Learning")],
        claims=[
            Claim(
                claim_text=CLAIM_TEXT,
                category="quantitative",
                context="Sentiment analysis project",
                resume_evidence=f"{CLAIM_TEXT}.",
            )
        ],
    )


@pytest.fixture
def mocked_ai(monkeypatch):
    monkeypatch.setattr(LLMClient, "__init__", lambda self: None)
    opening = GeneratedQuestion(
        question="How did you build the sentiment model?",
        target_concept="Machine Learning",
        difficulty="medium",
        intent="EXPLORE_RELATED_CONCEPT",
        evaluation_focus=["Machine Learning"],
    )
    follow_up = GeneratedQuestion(
        question="Which tokenizer did you use?",
        target_concept="tokenization",
        difficulty="medium",
        intent="DEEPEN",
        evaluation_focus=["tokenization"],
    )
    monkeypatch.setattr(
        QuestionGenerator, "generate_question", MagicMock(side_effect=[opening, follow_up, follow_up])
    )
    monkeypatch.setattr(
        AnswerAnalyzer,
        "analyze_answer",
        MagicMock(
            return_value=AnswerAnalysis(
                technical_correctness="correct",
                demonstrated_concepts=["fine_tuning"],
                missing_concepts=[],
                incorrect_concepts=[],
                reasoning_quality="strong",
                answer_relevance="high",
                technical_depth="deep",
                completeness="complete",
                unsupported_claims=[],
                resume_claim_relationships=[
                    ResumeClaimRelationship(
                        claim_text=CLAIM_TEXT, relationship="supports", evidence="Lift reported."
                    )
                ],
                recommended_actions=["probe_deeper"],
                evidence=["Candidate described fine-tuning."],
            )
        ),
    )
    monkeypatch.setattr(
        InterviewReasoningEngine,
        "decide_next_action",
        MagicMock(
            return_value=InterviewDecision(
                action="DEEPEN",
                target_concept="tokenization",
                reasoning="Needs more evidence.",
                reasoning_evidence=["No tokenizer named."],
                difficulty_direction="maintain",
                confidence="medium",
            )
        ),
    )


@pytest.fixture
def mocked_voice(monkeypatch):
    monkeypatch.setattr(VoiceClient, "__init__", lambda self: None)
    transcribe = MagicMock(return_value="I fine-tuned BERT on the dataset.")
    synthesize = MagicMock(return_value=(b"fake-audio-bytes", "audio/pcm"))
    monkeypatch.setattr(VoiceClient, "transcribe", transcribe)
    monkeypatch.setattr(VoiceClient, "synthesize", synthesize)
    return {"transcribe": transcribe, "synthesize": synthesize}


def _start_interview(client: TestClient) -> dict:
    candidate_id = client.post(
        "/api/v1/candidates", json={"full_name": "Jane Doe", "email": "jane@example.com"}
    ).json()["id"]
    resume = client.post(
        "/api/v1/resumes",
        json={"candidate_id": candidate_id, "profile": _profile().model_dump(mode="json")},
    ).json()
    started = client.post(
        "/api/v1/interviews",
        json={"resume_id": resume["resume_id"], "objective": "Machine Learning", "difficulty": "medium"},
    ).json()
    return started


def _voice_answer(client: TestClient, interview_id: str, turn_id: str, **overrides):
    content = overrides.pop("content", VALID_AUDIO)
    content_type = overrides.pop("content_type", "audio/wav")
    return client.post(
        f"/api/v1/interviews/{interview_id}/voice-answers",
        data={"turn_id": turn_id},
        files={"file": ("answer.wav", content, content_type)},
    )


# ---------------------------------------------------------------------------
# GET /interviews/{id}/question-audio
# ---------------------------------------------------------------------------


def test_question_audio_returns_synthesized_audio_for_pending_question(
    client: TestClient, mocked_ai, mocked_voice
):
    started = _start_interview(client)

    response = client.get(f"/api/v1/interviews/{started['interview_id']}/question-audio")

    assert response.status_code == 200
    body = response.json()
    assert body["turn_id"] == started["turn_id"]
    assert body["audio_mime_type"] == "audio/pcm"
    import base64

    assert base64.b64decode(body["audio_base64"]) == b"fake-audio-bytes"
    mocked_voice["synthesize"].assert_called_once_with(
        "How did you build the sentiment model?"
    )


def test_question_audio_requires_authentication(client: TestClient):
    from app.core.security import get_current_user as _gcu

    app.dependency_overrides.pop(_gcu, None)
    response = client.get("/api/v1/interviews/any-id/question-audio")
    assert response.status_code == 401


def test_question_audio_for_unknown_interview_returns_404(client: TestClient):
    response = client.get("/api/v1/interviews/missing/question-audio")
    assert response.status_code == 404


def test_question_audio_for_other_users_interview_returns_404(
    client: TestClient, mocked_ai, mocked_voice
):
    started = _start_interview(client)

    app.dependency_overrides[get_current_user] = lambda: OTHER_USER
    response = client.get(f"/api/v1/interviews/{started['interview_id']}/question-audio")

    assert response.status_code == 404


def test_question_audio_synthesis_failure_returns_502(client: TestClient, mocked_ai, mocked_voice):
    started = _start_interview(client)
    mocked_voice["synthesize"].side_effect = RuntimeError("Gemini speech synthesis failed: quota exceeded")

    response = client.get(f"/api/v1/interviews/{started['interview_id']}/question-audio")

    assert response.status_code == 502


# ---------------------------------------------------------------------------
# POST /interviews/{id}/voice-answers
# ---------------------------------------------------------------------------


def test_voice_answer_transcribes_and_returns_pipeline_outputs(
    client: TestClient, mocked_ai, mocked_voice
):
    started = _start_interview(client)

    response = _voice_answer(client, started["interview_id"], started["turn_id"])

    assert response.status_code == 200
    body = response.json()
    assert body["transcribed_answer"] == "I fine-tuned BERT on the dataset."
    assert body["answered_turn"]["answer"] == "I fine-tuned BERT on the dataset."
    assert body["answer_analysis"]["demonstrated_concepts"] == ["fine_tuning"]
    assert body["next_question"]["question"] == "Which tokenizer did you use?"
    assert body["next_question_audio_mime_type"] == "audio/pcm"
    mocked_voice["transcribe"].assert_called_once_with(VALID_AUDIO, "audio/wav")


def test_voice_answer_requires_authentication(client: TestClient):
    app.dependency_overrides.pop(get_current_user, None)
    response = _voice_answer(client, "any-id", "any-turn")
    assert response.status_code == 401


def test_voice_answer_rejects_oversized_audio(client: TestClient, mocked_ai, mocked_voice, monkeypatch):
    monkeypatch.setattr("app.api.v1.interviews.MAX_VOICE_ANSWER_BYTES", 8)
    started = _start_interview(client)

    response = _voice_answer(client, started["interview_id"], started["turn_id"], content=VALID_AUDIO)

    assert response.status_code == 413


def test_voice_answer_rejects_unsupported_mime_type(client: TestClient, mocked_ai, mocked_voice):
    started = _start_interview(client)

    response = _voice_answer(
        client, started["interview_id"], started["turn_id"], content_type="text/plain"
    )

    assert response.status_code == 415


def test_voice_answer_rejects_empty_audio(client: TestClient, mocked_ai, mocked_voice):
    started = _start_interview(client)

    response = _voice_answer(client, started["interview_id"], started["turn_id"], content=b"")

    assert response.status_code == 422


def test_voice_answer_for_unknown_interview_returns_404(client: TestClient, mocked_voice):
    response = _voice_answer(client, "missing-interview", "missing-turn")
    assert response.status_code == 404


def test_voice_answer_for_other_users_interview_returns_404(
    client: TestClient, mocked_ai, mocked_voice
):
    started = _start_interview(client)

    app.dependency_overrides[get_current_user] = lambda: OTHER_USER
    response = _voice_answer(client, started["interview_id"], started["turn_id"])

    assert response.status_code == 404


def test_voice_answer_with_wrong_turn_id_returns_404(client: TestClient, mocked_ai, mocked_voice):
    started = _start_interview(client)

    response = _voice_answer(client, started["interview_id"], "missing-turn")

    assert response.status_code == 404


def test_voice_answer_transcription_failure_returns_502(client: TestClient, mocked_ai, mocked_voice):
    started = _start_interview(client)
    mocked_voice["transcribe"].side_effect = RuntimeError("Gemini transcription failed: quota exceeded")

    response = _voice_answer(client, started["interview_id"], started["turn_id"])

    assert response.status_code == 502


def test_voice_answer_survives_synthesis_failure_without_losing_the_answer(
    client: TestClient, mocked_ai, mocked_voice
):
    """A TTS failure must not roll back an answer that was already evaluated."""
    started = _start_interview(client)
    mocked_voice["synthesize"].side_effect = RuntimeError("Gemini speech synthesis failed: quota exceeded")

    response = _voice_answer(client, started["interview_id"], started["turn_id"])

    assert response.status_code == 200
    body = response.json()
    assert body["next_question_audio_base64"] is None
    assert body["next_question_audio_mime_type"] is None
    assert body["next_question"]["question"] == "Which tokenizer did you use?"
    assert body["answered_turn"]["answer"] == "I fine-tuned BERT on the dataset."

    state = client.get(f"/api/v1/interviews/{started['interview_id']}").json()
    answered = [turn for turn in state["turns"] if turn["answer"] is not None]
    assert [turn["answer"] for turn in answered] == ["I fine-tuned BERT on the dataset."]
    assert answered[0]["evaluation"] is not None
    assert state["current_question"]["question"] == "Which tokenizer did you use?"


def test_voice_answer_with_blank_transcript_returns_422_and_keeps_the_turn(
    client: TestClient, mocked_ai, mocked_voice
):
    started = _start_interview(client)
    mocked_voice["transcribe"].return_value = "   "

    response = _voice_answer(client, started["interview_id"], started["turn_id"])

    assert response.status_code == 422
    state = client.get(f"/api/v1/interviews/{started['interview_id']}").json()
    assert [turn["answer"] for turn in state["turns"]] == [None]


def test_voice_answer_on_completed_interview_returns_409(client: TestClient, mocked_ai, mocked_voice):
    started = _start_interview(client)
    client.post(f"/api/v1/interviews/{started['interview_id']}/complete")

    response = _voice_answer(client, started["interview_id"], started["turn_id"])

    assert response.status_code == 409


def test_voice_answer_accepts_browser_codec_parameters(client: TestClient, mocked_ai, mocked_voice):
    """Browser MediaRecorder uploads arrive as e.g. 'audio/webm;codecs=opus'."""
    started = _start_interview(client)

    response = _voice_answer(
        client, started["interview_id"], started["turn_id"], content_type="audio/webm;codecs=opus"
    )

    assert response.status_code == 200
    mocked_voice["transcribe"].assert_called_once_with(VALID_AUDIO, "audio/webm")


# ---------------------------------------------------------------------------
# Voice misconfiguration: the real VoiceClient (no mocked_voice), with one
# setting broken at a time. A route answers a controlled 503 -- naming no setting
# or provider detail, never an unhandled 500 -- only when a provider it needs is
# misconfigured. Speech-to-text and text-to-speech are built independently, so
# breaking one never blocks a route that only needs the other.
#
# Provider calls are patched at the provider class, so no test here can reach
# Gemini even when the route builds a real provider.
# ---------------------------------------------------------------------------

STT_MISCONFIGURATIONS = [
    pytest.param("GEMINI_API_KEY", None, id="missing-api-key"),
    pytest.param("VOICE_PROVIDER", "unknown-provider", id="unknown-provider"),
    pytest.param("GEMINI_STT_MODEL", "", id="empty-stt-model"),
]

TTS_MISCONFIGURATIONS = [
    pytest.param("GEMINI_API_KEY", None, id="missing-api-key"),
    pytest.param("VOICE_PROVIDER", "unknown-provider", id="unknown-provider"),
    pytest.param("GEMINI_TTS_MODEL", "", id="empty-tts-model"),
]


def _assert_controlled_configuration_error(response) -> None:
    assert response.status_code == 503
    assert response.json() == {"detail": "Voice features are not configured on this server"}
    for internal in ("GEMINI", "API_KEY", "VOICE_PROVIDER", "unknown-provider"):
        assert internal not in response.text


@pytest.fixture
def offline_providers(monkeypatch):
    """Real provider construction, with every provider call answered locally."""
    monkeypatch.setattr("app.ai.voice.client.GEMINI_API_KEY", "test-key")
    transcribe = MagicMock(return_value="I fine-tuned BERT on the dataset.")
    synthesize = MagicMock(return_value=(b"fake-audio-bytes", "audio/pcm"))
    monkeypatch.setattr(GeminiSpeechToTextProvider, "transcribe", transcribe)
    monkeypatch.setattr(GeminiTextToSpeechProvider, "synthesize", synthesize)
    return {"transcribe": transcribe, "synthesize": synthesize}


@pytest.mark.parametrize("setting, value", STT_MISCONFIGURATIONS)
def test_voice_answer_with_misconfigured_stt_returns_controlled_503(
    client: TestClient, mocked_ai, offline_providers, monkeypatch, setting, value
):
    started = _start_interview(client)
    monkeypatch.setattr(f"app.ai.voice.client.{setting}", value)

    response = _voice_answer(client, started["interview_id"], started["turn_id"])

    _assert_controlled_configuration_error(response)
    offline_providers["transcribe"].assert_not_called()
    # Nothing was transcribed or scored: the turn is still waiting for its answer.
    state = client.get(f"/api/v1/interviews/{started['interview_id']}").json()
    assert [turn["answer"] for turn in state["turns"]] == [None]


@pytest.mark.parametrize("setting, value", TTS_MISCONFIGURATIONS)
def test_question_audio_with_misconfigured_tts_returns_controlled_503(
    client: TestClient, mocked_ai, offline_providers, monkeypatch, setting, value
):
    started = _start_interview(client)
    monkeypatch.setattr(f"app.ai.voice.client.{setting}", value)

    response = client.get(f"/api/v1/interviews/{started['interview_id']}/question-audio")

    _assert_controlled_configuration_error(response)
    offline_providers["synthesize"].assert_not_called()


def test_question_audio_works_when_only_stt_is_misconfigured(
    client: TestClient, mocked_ai, offline_providers, monkeypatch
):
    """Question audio needs text-to-speech only; speech-to-text is never built."""
    started = _start_interview(client)
    monkeypatch.setattr("app.ai.voice.client.GEMINI_STT_MODEL", "")
    load_stt = MagicMock(wraps=voice_client_module._load_stt_provider)
    monkeypatch.setattr(voice_client_module, "_load_stt_provider", load_stt)

    response = client.get(f"/api/v1/interviews/{started['interview_id']}/question-audio")

    assert response.status_code == 200
    assert base64.b64decode(response.json()["audio_base64"]) == b"fake-audio-bytes"
    load_stt.assert_not_called()


def test_voice_answer_with_misconfigured_tts_is_processed_with_a_text_only_next_question(
    client: TestClient, mocked_ai, offline_providers, monkeypatch, caplog
):
    """Valid speech-to-text + broken text-to-speech: the answer still counts."""
    started = _start_interview(client)
    monkeypatch.setattr("app.ai.voice.client.GEMINI_TTS_MODEL", "")

    with caplog.at_level(logging.ERROR, logger="app.api.v1.interviews"):
        response = _voice_answer(client, started["interview_id"], started["turn_id"])

    assert response.status_code == 200
    body = response.json()
    assert body["transcribed_answer"] == "I fine-tuned BERT on the dataset."
    assert body["answered_turn"]["answer"] == "I fine-tuned BERT on the dataset."
    assert body["next_question"]["question"] == "Which tokenizer did you use?"
    assert body["next_question_audio_base64"] is None
    assert body["next_question_audio_mime_type"] is None
    offline_providers["synthesize"].assert_not_called()
    # The missing configuration is reported, not swallowed -- and by name only.
    assert "Speech synthesis is not configured" in caplog.text
    assert "GEMINI_TTS_MODEL is required" in caplog.text
    assert "test-key" not in caplog.text

    state = client.get(f"/api/v1/interviews/{started['interview_id']}").json()
    assert [turn["answer"] for turn in state["turns"]] == [
        "I fine-tuned BERT on the dataset.",
        None,
    ]


# ---------------------------------------------------------------------------
# Transcription failures: each tells the candidate what to do, names nothing
# internal, and leaves the turn unanswered so it can be retried or typed.
# ---------------------------------------------------------------------------

_INTERNALS = ("gemini", "GEMINI", "API key", "API_KEY", "transcribe-", "status", "Provider said")


@pytest.mark.parametrize(
    "error, status, detail",
    [
        pytest.param(
            TranscriptionUnavailableError(
                "Speech-to-text model 'gemini-2.5-flash' cannot be used with this API key "
                "(status 404); set GEMINI_STT_MODEL ... Provider said: no longer available"
            ),
            503,
            "Voice transcription is unavailable on this server right now. "
            "You can continue this interview by typing your answer.",
            id="model-unavailable",
        ),
        pytest.param(
            UnsupportedAudioError("Gemini rejected the audio (400): unsupported format"),
            422,
            "The recording could not be transcribed. Please record your answer again.",
            id="audio-rejected",
        ),
        pytest.param(
            TranscriptionRateLimitedError("Gemini transcription quota exhausted: 429"),
            429,
            "Voice transcription is busy right now. Please wait a moment and try again.",
            id="rate-limited",
        ),
    ],
)
def test_voice_answer_transcription_failures_are_actionable_and_keep_the_turn(
    client: TestClient, mocked_ai, mocked_voice, error, status, detail
):
    started = _start_interview(client)
    mocked_voice["transcribe"].side_effect = error

    response = _voice_answer(client, started["interview_id"], started["turn_id"])

    assert response.status_code == status
    assert response.json() == {"detail": detail}
    for internal in _INTERNALS:
        assert internal not in response.text
    if status == 429:
        assert response.headers["retry-after"] == "30"
    state = client.get(f"/api/v1/interviews/{started['interview_id']}").json()
    assert [turn["answer"] for turn in state["turns"]] == [None]


def test_text_answers_work_while_voice_is_entirely_unusable(
    client: TestClient, mocked_ai, monkeypatch
):
    """Text interviews never build, read, or depend on any voice provider."""
    started = _start_interview(client)
    monkeypatch.setattr("app.ai.voice.client.VOICE_PROVIDER", "unknown-provider")
    monkeypatch.setattr("app.ai.voice.client.GEMINI_STT_MODEL", "")
    load_stt = MagicMock(side_effect=AssertionError("text answers must not build speech-to-text"))
    load_tts = MagicMock(side_effect=AssertionError("text answers must not build text-to-speech"))
    monkeypatch.setattr(voice_client_module, "_load_stt_provider", load_stt)
    monkeypatch.setattr(voice_client_module, "_load_tts_provider", load_tts)

    response = client.post(
        f"/api/v1/interviews/{started['interview_id']}/answers",
        json={"turn_id": started["turn_id"], "answer": "I fine-tuned BERT on the dataset."},
    )

    assert response.status_code == 200
    assert response.json()["next_question"]["question"] == "Which tokenizer did you use?"
    load_stt.assert_not_called()
    load_tts.assert_not_called()

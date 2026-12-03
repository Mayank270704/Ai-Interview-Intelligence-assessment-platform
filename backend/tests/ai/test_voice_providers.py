"""Tests for Gemini voice (speech-to-text / text-to-speech) provider implementations.

The voice providers share the Gemini client cache with the LLM provider, so
the client is patched where it is actually constructed.
"""

import pytest
from unittest.mock import MagicMock, patch


from app.ai.llm.gemini_provider import LLMUnavailableError
from app.ai.voice.gemini_voice_provider import (
    GeminiSpeechToTextProvider,
    GeminiTextToSpeechProvider,
)

STT_MODEL = "gemini-3.6-flash"
TTS_MODEL = "gemini-2.5-flash-preview-tts"

VALID_PROFILE_JSON = (
    '{"identity":{"full_name":null,"email":null,"phone":null,"location":null,'
    '"resume_evidence":null},"professional_summary":null,"education":[],"skills":[],'
    '"technologies":[],"experience":[],"projects":[],"certifications":[],'
    '"achievements":[],"claims":[],"languages":[]}'
)


# ---------------------------------------------------------------------------
# GeminiSpeechToTextProvider
# ---------------------------------------------------------------------------


def test_stt_provider_initialization_success():
    with patch("app.ai.llm.gemini_provider.genai.Client") as mock_client:
        provider = GeminiSpeechToTextProvider(api_key="test-key", model=STT_MODEL)

        assert provider.model == STT_MODEL
        assert mock_client.call_args.kwargs["api_key"] == "test-key"


def test_stt_provider_initialization_missing_api_key():
    with pytest.raises(ValueError, match="GEMINI_API_KEY is required"):
        GeminiSpeechToTextProvider(api_key=None, model=STT_MODEL)


def test_stt_provider_initialization_missing_model():
    with pytest.raises(ValueError, match="GEMINI_STT_MODEL is required"):
        GeminiSpeechToTextProvider(api_key="test-key", model=None)


def test_stt_provider_transcribe_success():
    with patch("app.ai.llm.gemini_provider.genai.Client") as mock_client_class:
        mock_client = MagicMock()
        mock_client_class.return_value = mock_client
        mock_response = MagicMock()
        mock_response.text = "  I fine-tuned BERT on the dataset.  "
        mock_client.models.generate_content.return_value = mock_response

        provider = GeminiSpeechToTextProvider(api_key="test-key", model=STT_MODEL)
        result = provider.transcribe(b"fake-audio-bytes", "audio/wav")

        assert result == "I fine-tuned BERT on the dataset."
        mock_client.models.generate_content.assert_called_once()
        call_kwargs = mock_client.models.generate_content.call_args.kwargs
        assert call_kwargs["model"] == STT_MODEL


def test_stt_provider_sends_no_reasoning_budget():
    """A reasoning budget makes the model prefix its own preamble to the transcript.

    Observed against the live API: with a thinking level set, transcription came
    back as "thought
<the actual words>". Transcription has to return the spoken
    words and nothing else, so this call must carry no thinking configuration.
    """
    with patch("app.ai.llm.gemini_provider.genai.Client") as mock_client_class, patch(
        "app.ai.llm.gemini_provider.GEMINI_THINKING_LEVEL", "low"
    ):
        mock_client = MagicMock()
        mock_client_class.return_value = mock_client
        mock_response = MagicMock()
        mock_response.text = "I fine-tuned BERT on the dataset."
        mock_client.models.generate_content.return_value = mock_response

        provider = GeminiSpeechToTextProvider(api_key="test-key", model=STT_MODEL)
        provider.transcribe(b"fake-audio-bytes", "audio/wav")

        config = mock_client.models.generate_content.call_args.kwargs["config"]
        assert config.thinking_config is None
        assert config.automatic_function_calling.disable is True


def test_structured_generation_keeps_its_reasoning_budget():
    """The reasoning calls are the ones the thinking level is actually for."""
    from app.ai.llm.gemini_provider import GeminiProvider
    from app.schemas.resume import CandidateProfile

    with patch("app.ai.llm.gemini_provider.genai.Client") as mock_client_class, patch(
        "app.ai.llm.gemini_provider.GEMINI_THINKING_LEVEL", "low"
    ):
        mock_client = MagicMock()
        mock_client_class.return_value = mock_client
        mock_response = MagicMock()
        mock_response.text = VALID_PROFILE_JSON
        mock_client.models.generate_content.return_value = mock_response

        GeminiProvider(api_key="test-key", model=STT_MODEL).generate_structured(
            "Test prompt", CandidateProfile
        )

        config = mock_client.models.generate_content.call_args.kwargs["config"]
        # The SDK normalises the level into its own enum.
        assert str(config.thinking_config.thinking_level).lower().endswith("low")


def test_stt_provider_transcribe_handles_api_error():
    with patch("app.ai.llm.gemini_provider.genai.Client") as mock_client_class:
        mock_client = MagicMock()
        mock_client_class.return_value = mock_client
        mock_client.models.generate_content.side_effect = Exception("API error")

        provider = GeminiSpeechToTextProvider(api_key="test-key", model=STT_MODEL)

        with pytest.raises(LLMUnavailableError, match="Gemini transcription failed"):
            provider.transcribe(b"fake-audio-bytes", "audio/wav")


def test_stt_provider_transcribe_rejects_empty_transcript():
    with patch("app.ai.llm.gemini_provider.genai.Client") as mock_client_class:
        mock_client = MagicMock()
        mock_client_class.return_value = mock_client
        mock_response = MagicMock()
        mock_response.text = "   "
        mock_client.models.generate_content.return_value = mock_response

        provider = GeminiSpeechToTextProvider(api_key="test-key", model=STT_MODEL)

        with pytest.raises(LLMUnavailableError, match="returned no text"):
            provider.transcribe(b"fake-audio-bytes", "audio/wav")


# ---------------------------------------------------------------------------
# Dedicated transcription models (gemini-3.5-transcribe) via the Interactions API
# ---------------------------------------------------------------------------

TRANSCRIBE_MODEL = "gemini-3.5-transcribe"


def _interactions_error(status: int, message: str, reason: str | None = None):
    """A real Interactions API error object, as the SDK raises it.

    The request URL never resolves (example.invalid); no request is sent.
    """
    import httpx
    from google.genai._gaos.lib.compat_errors import APIError as InteractionsAPIError

    error = {"code": status, "message": message}
    if reason:
        error["details"] = [{"@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": reason}]
    request = httpx.Request("POST", "https://example.invalid/v1beta/interactions")
    response = httpx.Response(status, request=request, json={"error": error})
    return InteractionsAPIError.generate(
        status_code=status, body={"error": error}, message=f"{status} {message}", response=response
    )


@pytest.fixture
def transcribe_client():
    with patch("app.ai.llm.gemini_provider.genai.Client") as mock_client_class:
        mock_client = MagicMock()
        mock_client_class.return_value = mock_client
        yield mock_client


@pytest.mark.parametrize(
    "model, dedicated",
    [
        ("gemini-3.5-transcribe", True),
        (" Gemini-3.5-Transcribe ", True),
        ("gemini-3.6-flash", False),
        ("gemini-3.5-flash-lite", False),
        ("gemini-3.5-transcribe-live", False),  # the streaming Live API model is not a file model
    ],
)
def test_dedicated_transcription_model_detection(model, dedicated):
    from app.ai.voice.gemini_voice_provider import is_dedicated_transcription_model

    assert is_dedicated_transcription_model(model) is dedicated


def test_transcribe_model_uses_the_interactions_api_with_inline_audio(transcribe_client):
    import base64

    transcribe_client.interactions.create.return_value = MagicMock(output_text="  I improved accuracy by 18%.  ")

    result = GeminiSpeechToTextProvider(api_key="test-key", model=TRANSCRIBE_MODEL).transcribe(
        b"fake-audio-bytes", "audio/wav"
    )

    assert result == "I improved accuracy by 18%."
    transcribe_client.models.generate_content.assert_not_called()
    kwargs = transcribe_client.interactions.create.call_args.kwargs
    # Audio only: no prompt, and no generation/thinking config (unsupported by this model).
    assert set(kwargs) == {"model", "input"}
    assert kwargs["model"] == TRANSCRIBE_MODEL
    [audio] = kwargs["input"]
    assert audio["type"] == "audio"
    assert audio["mime_type"] == "audio/wav"
    assert base64.b64decode(audio["data"]) == b"fake-audio-bytes"
    transcribe_client.files.upload.assert_not_called()  # nothing is left in the Files API


@pytest.mark.parametrize(
    "sent, expected",
    [
        ("audio/wav", "audio/wav"),
        ("audio/x-wav", "audio/wav"),
        ("audio/wave", "audio/wav"),
        ("audio/mp4", "audio/m4a"),
        ("audio/x-m4a", "audio/m4a"),
        ("audio/webm", "audio/webm"),
        ("audio/ogg", "audio/ogg"),
        ("audio/mpeg", "audio/mpeg"),
    ],
)
def test_browser_mime_types_map_to_documented_names(transcribe_client, sent, expected):
    transcribe_client.interactions.create.return_value = MagicMock(output_text="hello")

    GeminiSpeechToTextProvider(api_key="test-key", model=TRANSCRIBE_MODEL).transcribe(b"x", sent)

    assert transcribe_client.interactions.create.call_args.kwargs["input"][0]["mime_type"] == expected


def test_transcribe_model_returning_no_text_is_an_error(transcribe_client):
    transcribe_client.interactions.create.return_value = MagicMock(output_text="   ")

    with pytest.raises(LLMUnavailableError, match="returned no text"):
        GeminiSpeechToTextProvider(api_key="test-key", model=TRANSCRIBE_MODEL).transcribe(b"x", "audio/wav")


def test_unavailable_transcribe_model_is_a_configuration_error(transcribe_client):
    from app.ai.voice.provider import TranscriptionUnavailableError

    transcribe_client.interactions.create.side_effect = _interactions_error(
        404, "This model is no longer available to new users."
    )

    with pytest.raises(TranscriptionUnavailableError) as raised:
        GeminiSpeechToTextProvider(api_key="test-key", model=TRANSCRIBE_MODEL).transcribe(b"x", "audio/wav")

    message = str(raised.value)
    assert TRANSCRIBE_MODEL in message and "GEMINI_STT_MODEL" in message
    assert transcribe_client.interactions.create.call_count == 1  # 404 is not retried


def test_unavailable_general_model_is_a_configuration_error(transcribe_client):
    """The observed failure: gemini-2.5-flash answers 404 on the generate_content path."""
    from google.genai import errors as genai_errors

    from app.ai.voice.provider import TranscriptionUnavailableError

    transcribe_client.models.generate_content.side_effect = genai_errors.ClientError(
        404,
        {"error": {"code": 404, "status": "NOT_FOUND",
                   "message": "This model models/gemini-2.5-flash is no longer available to new users."}},
    )

    with pytest.raises(TranscriptionUnavailableError, match="'gemini-2.5-flash'"):
        GeminiSpeechToTextProvider(api_key="test-key", model="gemini-2.5-flash").transcribe(b"x", "audio/wav")


def test_rejected_api_key_is_a_configuration_error_not_bad_audio(transcribe_client):
    from app.ai.voice.provider import TranscriptionUnavailableError

    transcribe_client.interactions.create.side_effect = _interactions_error(
        400, "API key not valid. Please pass a valid API key.", reason="API_KEY_INVALID"
    )

    with pytest.raises(TranscriptionUnavailableError):
        GeminiSpeechToTextProvider(api_key="test-key", model=TRANSCRIBE_MODEL).transcribe(b"x", "audio/wav")


def test_rejected_audio_is_reported_as_unsupported_audio(transcribe_client):
    from app.ai.voice.provider import UnsupportedAudioError

    transcribe_client.interactions.create.side_effect = _interactions_error(400, "Unsupported audio format.")

    with pytest.raises(UnsupportedAudioError):
        GeminiSpeechToTextProvider(api_key="test-key", model=TRANSCRIBE_MODEL).transcribe(b"x", "audio/wav")


def test_interactions_rate_limit_is_retried_then_reported(transcribe_client):
    from app.ai.llm.gemini_provider import MAX_ATTEMPTS
    from app.ai.voice.provider import TranscriptionRateLimitedError

    transcribe_client.interactions.create.side_effect = _interactions_error(429, "Resource exhausted.")

    with patch("app.ai.llm.gemini_provider.time.sleep") as sleep:
        with pytest.raises(TranscriptionRateLimitedError):
            GeminiSpeechToTextProvider(api_key="test-key", model=TRANSCRIBE_MODEL).transcribe(b"x", "audio/wav")

    assert transcribe_client.interactions.create.call_count == MAX_ATTEMPTS
    assert sleep.call_count == MAX_ATTEMPTS - 1


def test_transient_interactions_error_is_retried_until_success(transcribe_client):
    transcribe_client.interactions.create.side_effect = [
        _interactions_error(503, "The model is overloaded."),
        MagicMock(output_text="hello"),
    ]

    with patch("app.ai.llm.gemini_provider.time.sleep"):
        result = GeminiSpeechToTextProvider(api_key="test-key", model=TRANSCRIBE_MODEL).transcribe(
            b"x", "audio/wav"
        )

    assert result == "hello"
    assert transcribe_client.interactions.create.call_count == 2


def test_other_provider_failures_remain_generic_runtime_errors(transcribe_client):
    from app.ai.voice.provider import (
        TranscriptionRateLimitedError,
        TranscriptionUnavailableError,
        UnsupportedAudioError,
    )

    transcribe_client.interactions.create.side_effect = ConnectionError("network unreachable")

    with pytest.raises(LLMUnavailableError, match="Gemini transcription failed") as raised:
        GeminiSpeechToTextProvider(api_key="test-key", model=TRANSCRIBE_MODEL).transcribe(b"x", "audio/wav")

    assert not isinstance(
        raised.value, (TranscriptionUnavailableError, UnsupportedAudioError, TranscriptionRateLimitedError)
    )


def test_classified_errors_are_runtime_errors_for_existing_callers():
    """Callers that catch RuntimeError (e.g. the video route) keep their behaviour."""
    from app.ai.voice.provider import (
        TranscriptionRateLimitedError,
        TranscriptionUnavailableError,
        UnsupportedAudioError,
    )

    for error_type in (TranscriptionUnavailableError, UnsupportedAudioError, TranscriptionRateLimitedError):
        assert issubclass(error_type, RuntimeError)


# ---------------------------------------------------------------------------
# GeminiTextToSpeechProvider
# ---------------------------------------------------------------------------


def test_tts_provider_initialization_success():
    with patch("app.ai.llm.gemini_provider.genai.Client") as mock_client:
        provider = GeminiTextToSpeechProvider(
            api_key="test-key", model=TTS_MODEL
        )

        assert provider.model == TTS_MODEL
        assert mock_client.call_args.kwargs["api_key"] == "test-key"


def test_tts_provider_initialization_missing_api_key():
    with pytest.raises(ValueError, match="GEMINI_API_KEY is required"):
        GeminiTextToSpeechProvider(api_key=None, model=TTS_MODEL)


def test_tts_provider_initialization_missing_model():
    with pytest.raises(ValueError, match="GEMINI_TTS_MODEL is required"):
        GeminiTextToSpeechProvider(api_key="test-key", model=None)


def _mock_audio_response(data: bytes = b"raw-pcm-audio", mime_type: str = "audio/pcm"):
    part = MagicMock()
    part.inline_data.data = data
    part.inline_data.mime_type = mime_type
    response = MagicMock()
    response.candidates = [MagicMock(content=MagicMock(parts=[part]))]
    return response


def test_tts_provider_synthesize_success():
    with patch("app.ai.llm.gemini_provider.genai.Client") as mock_client_class:
        mock_client = MagicMock()
        mock_client_class.return_value = mock_client
        mock_client.models.generate_content.return_value = _mock_audio_response()

        provider = GeminiTextToSpeechProvider(
            api_key="test-key", model=TTS_MODEL
        )
        audio_bytes, mime_type = provider.synthesize("How did you build the sentiment model?")

        assert audio_bytes == b"raw-pcm-audio"
        assert mime_type == "audio/pcm"
        mock_client.models.generate_content.assert_called_once()


def test_tts_provider_synthesize_rejects_empty_text():
    with patch("app.ai.llm.gemini_provider.genai.Client"):
        provider = GeminiTextToSpeechProvider(
            api_key="test-key", model=TTS_MODEL
        )

        with pytest.raises(ValueError, match="Cannot synthesize empty text"):
            provider.synthesize("   ")


def test_tts_provider_synthesize_handles_api_error():
    with patch("app.ai.llm.gemini_provider.genai.Client") as mock_client_class:
        mock_client = MagicMock()
        mock_client_class.return_value = mock_client
        mock_client.models.generate_content.side_effect = Exception("API error")

        provider = GeminiTextToSpeechProvider(
            api_key="test-key", model=TTS_MODEL
        )

        with pytest.raises(LLMUnavailableError, match="Gemini speech synthesis failed"):
            provider.synthesize("Hello")


def test_tts_provider_synthesize_rejects_empty_audio_response():
    with patch("app.ai.llm.gemini_provider.genai.Client") as mock_client_class:
        mock_client = MagicMock()
        mock_client_class.return_value = mock_client
        mock_client.models.generate_content.return_value = _mock_audio_response(data=b"")

        provider = GeminiTextToSpeechProvider(
            api_key="test-key", model=TTS_MODEL
        )

        with pytest.raises(LLMUnavailableError, match="returned no audio"):
            provider.synthesize("Hello")

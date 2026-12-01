"""Tests for the voice provider abstraction and client configuration."""

import pytest
from unittest.mock import MagicMock, patch

from app.ai.voice.client import (
    VoiceClient,
    VoiceConfigurationError,
    _load_stt_provider,
    _load_tts_provider,
)
from app.ai.voice.provider import SpeechToTextProvider, TextToSpeechProvider


def test_load_stt_provider_gemini_success():
    with patch("app.ai.voice.client.VOICE_PROVIDER", "gemini"), patch(
        "app.ai.voice.client.GEMINI_API_KEY", "test-key"
    ), patch("app.ai.voice.client.GEMINI_STT_MODEL", "gemini-2.0-flash"), patch(
        "app.ai.voice.client.GeminiSpeechToTextProvider"
    ) as mock_provider:
        mock_instance = MagicMock()
        mock_provider.return_value = mock_instance

        provider = _load_stt_provider()

        assert provider == mock_instance
        mock_provider.assert_called_once_with(api_key="test-key", model="gemini-2.0-flash")


def test_stt_uses_stt_model_while_llm_keeps_the_main_model():
    """Transcription and every other LLM call read separate settings."""
    from app.ai.llm.client import _load_provider

    with patch("app.ai.voice.client.VOICE_PROVIDER", "gemini"), patch(
        "app.ai.voice.client.GEMINI_API_KEY", "test-key"
    ), patch("app.ai.voice.client.GEMINI_STT_MODEL", "stt-model"), patch(
        "app.ai.voice.client.GeminiSpeechToTextProvider"
    ) as stt_provider, patch("app.ai.llm.client.LLM_PROVIDER", "gemini"), patch(
        "app.ai.llm.client.GEMINI_API_KEY", "test-key"
    ), patch("app.ai.llm.client.validate_llm_config"), patch(
        "app.ai.llm.client.GEMINI_MODEL", "main-llm-model"
    ), patch("app.ai.llm.client.GeminiProvider") as llm_provider:
        _load_stt_provider()
        _load_provider()

    stt_provider.assert_called_once_with(api_key="test-key", model="stt-model")
    llm_provider.assert_called_once_with(api_key="test-key", model="main-llm-model")


def test_load_stt_provider_rejects_an_empty_model_with_the_stt_setting_name():
    """Defence behind config's fallback: an empty model never reaches Gemini."""
    with patch("app.ai.voice.client.VOICE_PROVIDER", "gemini"), patch(
        "app.ai.voice.client.GEMINI_API_KEY", "test-key"
    ), patch("app.ai.voice.client.GEMINI_STT_MODEL", ""):
        with pytest.raises(ValueError, match="GEMINI_STT_MODEL is required"):
            _load_stt_provider()


def test_load_stt_provider_missing_api_key():
    with patch("app.ai.voice.client.VOICE_PROVIDER", "gemini"), patch(
        "app.ai.voice.client.GEMINI_API_KEY", None
    ):
        with pytest.raises(ValueError, match="GEMINI_API_KEY is not configured"):
            _load_stt_provider()


def test_load_stt_provider_unknown():
    with patch("app.ai.voice.client.VOICE_PROVIDER", "unknown"):
        with pytest.raises(ValueError, match="Unknown VOICE_PROVIDER"):
            _load_stt_provider()


def test_load_tts_provider_gemini_success():
    with patch("app.ai.voice.client.VOICE_PROVIDER", "gemini"), patch(
        "app.ai.voice.client.GEMINI_API_KEY", "test-key"
    ), patch("app.ai.voice.client.GEMINI_TTS_MODEL", "gemini-2.5-flash-preview-tts"), patch(
        "app.ai.voice.client.GeminiTextToSpeechProvider"
    ) as mock_provider:
        mock_instance = MagicMock()
        mock_provider.return_value = mock_instance

        provider = _load_tts_provider()

        assert provider == mock_instance
        mock_provider.assert_called_once_with(
            api_key="test-key", model="gemini-2.5-flash-preview-tts"
        )


def test_load_tts_provider_missing_api_key():
    with patch("app.ai.voice.client.VOICE_PROVIDER", "gemini"), patch(
        "app.ai.voice.client.GEMINI_API_KEY", None
    ):
        with pytest.raises(ValueError, match="GEMINI_API_KEY is not configured"):
            _load_tts_provider()


def test_load_tts_provider_unknown():
    with patch("app.ai.voice.client.VOICE_PROVIDER", "unknown"):
        with pytest.raises(ValueError, match="Unknown VOICE_PROVIDER"):
            _load_tts_provider()


def test_voice_client_initialization():
    with patch("app.ai.voice.client._load_stt_provider") as mock_stt, patch(
        "app.ai.voice.client._load_tts_provider"
    ) as mock_tts:
        mock_stt_instance = MagicMock(spec=SpeechToTextProvider)
        mock_tts_instance = MagicMock(spec=TextToSpeechProvider)
        mock_stt.return_value = mock_stt_instance
        mock_tts.return_value = mock_tts_instance

        client = VoiceClient()

        assert client.stt_provider == mock_stt_instance
        assert client.tts_provider == mock_tts_instance


def test_voice_client_transcribe_delegates_to_provider():
    with patch("app.ai.voice.client._load_stt_provider") as mock_stt, patch(
        "app.ai.voice.client._load_tts_provider"
    ):
        mock_stt_instance = MagicMock(spec=SpeechToTextProvider)
        mock_stt_instance.transcribe.return_value = "Transcribed text"
        mock_stt.return_value = mock_stt_instance

        client = VoiceClient()
        result = client.transcribe(b"audio-bytes", "audio/wav")

        assert result == "Transcribed text"
        mock_stt_instance.transcribe.assert_called_once_with(b"audio-bytes", "audio/wav")


def test_voice_client_synthesize_delegates_to_provider():
    with patch("app.ai.voice.client._load_stt_provider"), patch(
        "app.ai.voice.client._load_tts_provider"
    ) as mock_tts:
        mock_tts_instance = MagicMock(spec=TextToSpeechProvider)
        mock_tts_instance.synthesize.return_value = (b"audio-bytes", "audio/pcm")
        mock_tts.return_value = mock_tts_instance

        client = VoiceClient()
        result = client.synthesize("Hello")

        assert result == (b"audio-bytes", "audio/pcm")
        mock_tts_instance.synthesize.assert_called_once_with("Hello")


def test_voice_client_propagates_provider_errors():
    with patch("app.ai.voice.client._load_stt_provider") as mock_stt, patch(
        "app.ai.voice.client._load_tts_provider"
    ):
        mock_stt_instance = MagicMock(spec=SpeechToTextProvider)
        mock_stt_instance.transcribe.side_effect = RuntimeError("API failure")
        mock_stt.return_value = mock_stt_instance

        client = VoiceClient()

        with pytest.raises(RuntimeError, match="API failure"):
            client.transcribe(b"audio-bytes", "audio/wav")


# ---------------------------------------------------------------------------
# Independent, on-first-use provider construction
# ---------------------------------------------------------------------------


def test_voice_client_construction_builds_no_provider():
    with patch("app.ai.voice.client._load_stt_provider") as load_stt, patch(
        "app.ai.voice.client._load_tts_provider"
    ) as load_tts:
        VoiceClient()

    load_stt.assert_not_called()
    load_tts.assert_not_called()


def test_transcribe_builds_only_the_stt_provider():
    with patch("app.ai.voice.client._load_stt_provider") as load_stt, patch(
        "app.ai.voice.client._load_tts_provider"
    ) as load_tts:
        load_stt.return_value.transcribe.return_value = "hello"

        assert VoiceClient().transcribe(b"audio", "audio/wav") == "hello"

    load_stt.assert_called_once_with()
    load_tts.assert_not_called()


def test_synthesize_builds_only_the_tts_provider():
    with patch("app.ai.voice.client._load_stt_provider") as load_stt, patch(
        "app.ai.voice.client._load_tts_provider"
    ) as load_tts:
        load_tts.return_value.synthesize.return_value = (b"audio", "audio/pcm")

        assert VoiceClient().synthesize("Hello") == (b"audio", "audio/pcm")

    load_tts.assert_called_once_with()
    load_stt.assert_not_called()


def test_each_provider_is_built_once_and_reused():
    with patch("app.ai.voice.client._load_stt_provider") as load_stt, patch(
        "app.ai.voice.client._load_tts_provider"
    ) as load_tts:
        client = VoiceClient()
        client.transcribe(b"a", "audio/wav")
        client.transcribe(b"b", "audio/wav")
        client.synthesize("one")
        client.synthesize("two")

    load_stt.assert_called_once_with()
    load_tts.assert_called_once_with()


def test_a_provider_that_fails_to_build_is_not_cached():
    working = MagicMock(spec=SpeechToTextProvider)
    working.transcribe.return_value = "hello"
    with patch(
        "app.ai.voice.client._load_stt_provider",
        side_effect=[VoiceConfigurationError("GEMINI_API_KEY is not configured"), working],
    ):
        client = VoiceClient()
        with pytest.raises(VoiceConfigurationError):
            client.transcribe(b"a", "audio/wav")

        assert client.transcribe(b"a", "audio/wav") == "hello"


def test_broken_tts_configuration_does_not_affect_transcription():
    with patch("app.ai.voice.client.VOICE_PROVIDER", "gemini"), patch(
        "app.ai.voice.client.GEMINI_API_KEY", "test-key"
    ), patch("app.ai.voice.client.GEMINI_TTS_MODEL", ""), patch(
        "app.ai.voice.client.GeminiSpeechToTextProvider"
    ) as stt_provider:
        stt_provider.return_value.transcribe.return_value = "hello"
        client = VoiceClient()

        assert client.transcribe(b"audio", "audio/wav") == "hello"
        with pytest.raises(VoiceConfigurationError, match="GEMINI_TTS_MODEL is required"):
            client.synthesize("Hello")


def test_broken_stt_configuration_does_not_affect_synthesis():
    with patch("app.ai.voice.client.VOICE_PROVIDER", "gemini"), patch(
        "app.ai.voice.client.GEMINI_API_KEY", "test-key"
    ), patch("app.ai.voice.client.GEMINI_STT_MODEL", ""), patch(
        "app.ai.voice.client.GeminiTextToSpeechProvider"
    ) as tts_provider:
        tts_provider.return_value.synthesize.return_value = (b"audio", "audio/pcm")
        client = VoiceClient()

        assert client.synthesize("Hello") == (b"audio", "audio/pcm")
        with pytest.raises(VoiceConfigurationError, match="GEMINI_STT_MODEL is required"):
            client.transcribe(b"audio", "audio/wav")


@pytest.mark.parametrize("loader", [_load_stt_provider, _load_tts_provider])
@pytest.mark.parametrize(
    "provider, api_key, stt_model, tts_model",
    [
        pytest.param("gemini", None, "stt", "tts", id="missing-api-key"),
        pytest.param("unknown", "test-key", "stt", "tts", id="unknown-provider"),
        pytest.param("gemini", "test-key", "", "", id="empty-model"),
    ],
)
def test_configuration_failures_raise_voice_configuration_error(
    loader, provider, api_key, stt_model, tts_model
):
    """Every configuration failure has one type, still a ValueError for older callers."""
    with patch("app.ai.voice.client.VOICE_PROVIDER", provider), patch(
        "app.ai.voice.client.GEMINI_API_KEY", api_key
    ), patch("app.ai.voice.client.GEMINI_STT_MODEL", stt_model), patch(
        "app.ai.voice.client.GEMINI_TTS_MODEL", tts_model
    ):
        with pytest.raises(VoiceConfigurationError) as raised:
            loader()

    assert isinstance(raised.value, ValueError)


def test_provider_runtime_failures_are_not_configuration_errors():
    """An upstream failure must stay distinguishable from missing configuration."""
    with patch("app.ai.voice.client._load_stt_provider") as load_stt:
        load_stt.return_value.transcribe.side_effect = RuntimeError("quota exceeded")

        with pytest.raises(RuntimeError) as raised:
            VoiceClient().transcribe(b"audio", "audio/wav")

    assert not isinstance(raised.value, VoiceConfigurationError)

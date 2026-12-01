"""Voice client - provider-independent interface for speech-to-text and text-to-speech."""

from app.ai.voice.gemini_voice_provider import (
    GeminiSpeechToTextProvider,
    GeminiTextToSpeechProvider,
)
from app.ai.voice.provider import SpeechToTextProvider, TextToSpeechProvider
from app.core.config import (
    GEMINI_API_KEY,
    GEMINI_STT_MODEL,
    GEMINI_TTS_MODEL,
    VOICE_PROVIDER,
)


class VoiceConfigurationError(ValueError):
    """A voice provider cannot be built because this deployment's settings are incomplete.

    Raised for configuration only -- a missing API key, an unknown VOICE_PROVIDER, an
    empty model name -- never for a provider call that failed upstream. Callers can
    therefore report it as "not configured" rather than as a transient outage. It is a
    ValueError so existing handling of provider-loading errors keeps working.
    """


def _load_stt_provider() -> SpeechToTextProvider:
    """Load the configured speech-to-text provider."""
    if VOICE_PROVIDER == "gemini":
        if not GEMINI_API_KEY:
            raise VoiceConfigurationError("GEMINI_API_KEY is not configured")
        try:
            return GeminiSpeechToTextProvider(api_key=GEMINI_API_KEY, model=GEMINI_STT_MODEL)
        except ValueError as exc:
            raise VoiceConfigurationError(str(exc)) from exc
    raise VoiceConfigurationError(f"Unknown VOICE_PROVIDER: {VOICE_PROVIDER}. Supported: 'gemini'")


def _load_tts_provider() -> TextToSpeechProvider:
    """Load the configured text-to-speech provider."""
    if VOICE_PROVIDER == "gemini":
        if not GEMINI_API_KEY:
            raise VoiceConfigurationError("GEMINI_API_KEY is not configured")
        try:
            return GeminiTextToSpeechProvider(api_key=GEMINI_API_KEY, model=GEMINI_TTS_MODEL)
        except ValueError as exc:
            raise VoiceConfigurationError(str(exc)) from exc
    raise VoiceConfigurationError(f"Unknown VOICE_PROVIDER: {VOICE_PROVIDER}. Supported: 'gemini'")


class VoiceClient:
    """Provider-independent client for speech-to-text and text-to-speech.

    Each provider is built on first use rather than up front, so a caller that only
    transcribes (a video answer) never depends on text-to-speech settings, and a caller
    that only synthesizes (question audio) never depends on speech-to-text settings.
    A provider that fails to build is not cached, so the next use tries again.
    """

    def __init__(self):
        """Create the client without building either provider yet."""
        self._stt_provider: SpeechToTextProvider | None = None
        self._tts_provider: TextToSpeechProvider | None = None

    @property
    def stt_provider(self) -> SpeechToTextProvider:
        """The speech-to-text provider, built on first access.

        Raises:
            VoiceConfigurationError: If speech-to-text is not configured
        """
        if self._stt_provider is None:
            self._stt_provider = _load_stt_provider()
        return self._stt_provider

    @property
    def tts_provider(self) -> TextToSpeechProvider:
        """The text-to-speech provider, built on first access.

        Raises:
            VoiceConfigurationError: If text-to-speech is not configured
        """
        if self._tts_provider is None:
            self._tts_provider = _load_tts_provider()
        return self._tts_provider

    def transcribe(self, audio_bytes: bytes, mime_type: str) -> str:
        """Transcribe spoken audio into text. Uses only the speech-to-text provider.

        Raises:
            VoiceConfigurationError: If speech-to-text is not configured
            RuntimeError: If transcription fails
        """
        return self.stt_provider.transcribe(audio_bytes, mime_type)

    def synthesize(self, text: str) -> tuple[bytes, str]:
        """Synthesize spoken audio from text. Returns (audio_bytes, audio_mime_type).

        Uses only the text-to-speech provider.

        Raises:
            VoiceConfigurationError: If text-to-speech is not configured
            RuntimeError: If synthesis fails
        """
        return self.tts_provider.synthesize(text)

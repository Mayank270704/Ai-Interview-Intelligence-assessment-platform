"""Abstract speech-to-text and text-to-speech provider interfaces."""

from abc import ABC, abstractmethod


# Provider-neutral transcription failures. Each is a RuntimeError, so any caller
# that already treats RuntimeError as "transcription failed" keeps working; a
# caller that wants to tell the user what to do can catch the specific type.


class TranscriptionUnavailableError(RuntimeError):
    """Transcription cannot work with this deployment's provider setup.

    The configured speech-to-text model is not available to the API key (for
    example, retired for new users), or the key itself is rejected. Retrying
    will not help; the configuration has to change.
    """


class UnsupportedAudioError(RuntimeError):
    """The provider rejected the recording itself (e.g. an unreadable format)."""


class TranscriptionRateLimitedError(RuntimeError):
    """The provider's quota was still exhausted after the retries ran out."""


class SpeechToTextProvider(ABC):
    """Abstract interface for speech-to-text providers."""

    @abstractmethod
    def transcribe(self, audio_bytes: bytes, mime_type: str) -> str:
        """
        Transcribe spoken audio into text.

        Args:
            audio_bytes: Raw audio file bytes
            mime_type: MIME type of the audio (e.g. 'audio/wav')

        Returns:
            The transcribed text

        Raises:
            TranscriptionUnavailableError: If the model or key cannot be used
            UnsupportedAudioError: If the provider rejects the audio
            TranscriptionRateLimitedError: If the provider stays rate-limited
            RuntimeError: If transcription fails for any other reason
        """


class TextToSpeechProvider(ABC):
    """Abstract interface for text-to-speech providers."""

    @abstractmethod
    def synthesize(self, text: str) -> tuple[bytes, str]:
        """
        Synthesize spoken audio from text.

        Args:
            text: The text to speak

        Returns:
            A tuple of (audio_bytes, audio_mime_type)

        Raises:
            RuntimeError: If synthesis fails
        """

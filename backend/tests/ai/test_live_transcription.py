"""Live speech-to-text check against the configured Gemini model.

Like tests/ai/test_llm.py, this calls the real Gemini API with GEMINI_API_KEY: it
verifies that the configured GEMINI_STT_MODEL is reachable and transcribes real
speech through the application's own provider code, not application logic. It is
opt-in -- set RUN_LIVE_LLM_TESTS=1 in the process environment (a value in
backend/.env is ignored) -- and every other transcription test mocks the provider.

The fixture is synthetic speech generated offline with the Windows speech
synthesizer (System.Speech), so it carries no real person's voice. It says:
"I improved model accuracy by eighteen percent."
"""

from pathlib import Path

import pytest

import network_guard
from app.ai.voice.client import VoiceClient

SPEECH_SAMPLE = Path(__file__).resolve().parent.parent / "fixtures" / "speech_sample.wav"

pytestmark = [
    pytest.mark.skipif(
        not network_guard.opted_in("RUN_LIVE_LLM_TESTS"),
        reason=(
            "Live Gemini transcription test; set RUN_LIVE_LLM_TESTS=1 in the process "
            "environment to run it against the real API (a value in backend/.env is ignored)."
        ),
    ),
    pytest.mark.allow_network(opt_in="RUN_LIVE_LLM_TESTS"),
]


def test_configured_speech_model_transcribes_real_speech():
    transcript = VoiceClient().transcribe(SPEECH_SAMPLE.read_bytes(), "audio/wav")

    words = transcript.lower()
    assert "accuracy" in words, transcript
    assert "eighteen" in words or "18" in words, transcript

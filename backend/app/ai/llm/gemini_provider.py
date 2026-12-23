"""Gemini LLM provider implementation."""

import logging
import time
from functools import lru_cache
from typing import Type, TypeVar

from google import genai
from google.genai import errors as genai_errors
from google.genai import types
from pydantic import BaseModel

from app.ai.llm.provider import LLMProvider
from app.core.config import GEMINI_THINKING_LEVEL, GEMINI_TIMEOUT_SECONDS
from app.core.exceptions import UsageRefusal
from app.services import usage

logger = logging.getLogger(__name__)

T = TypeVar("T", bound=BaseModel)

# Gemini answers these with a retryable status: the request was never processed,
# so re-sending it is safe and is usually all that is needed.
TRANSIENT_STATUS_CODES = frozenset({408, 429, 500, 502, 503, 504})
MAX_ATTEMPTS = 3
RETRY_BACKOFF_SECONDS = 2.0
# Ceiling on a single server-suggested wait. Gemini's own advice is honoured up
# to this, so one implausible value cannot park a request for minutes; the whole
# retry sequence is separately bounded by GEMINI_TIMEOUT_SECONDS.
MAX_RETRY_DELAY_SECONDS = 30.0
_RETRY_INFO_TYPE_SUFFIX = "google.rpc.RetryInfo"


class LLMUnavailableError(RuntimeError):
    """The model could not be reached, or refused the request temporarily.

    Distinct from a malformed or unparseable response, so a caller can tell an
    upstream outage apart from a bug in its own prompt or schema.
    """


class ContentBlockedError(LLMUnavailableError):
    """Gemini answered, but refused this input on content grounds (a safety block).

    Unlike an outage, the input itself caused this, and retrying it will not help.
    """


# Finish or block reasons that mean the input's content was refused.
_CONTENT_BLOCK_MARKERS = ("SAFETY", "PROHIBITED", "BLOCKLIST", "SPII")


def _blocked_by_content(response) -> bool:
    feedback = getattr(response, "prompt_feedback", None)
    reasons = [str(getattr(feedback, "block_reason", "") or ""), _finish_reason(response)]
    return any(marker in reason.upper() for reason in reasons for marker in _CONTENT_BLOCK_MARKERS)


@lru_cache(maxsize=4)
def shared_client(api_key: str) -> genai.Client:
    """One client per API key, reused across providers.

    Constructing a genai.Client costs roughly half a second, and the interview
    pipeline builds several provider instances per request (question engine,
    answer analysis, reasoning engine, voice). The client itself is stateless
    per request, so sharing it removes that cost without changing behaviour.
    """
    return genai.Client(
        api_key=api_key,
        http_options=types.HttpOptions(timeout=int(GEMINI_TIMEOUT_SECONDS * 1000)),
    )


def base_config_fields(*, thinking: bool = True) -> dict:
    """Config the calls share: no tool calling, and bounded reasoning effort.

    `thinking=False` is for calls whose output must be exactly what the model
    was asked to produce and nothing else -- verbatim transcription, notably,
    where a reasoning preamble ends up inside the transcript itself.
    """
    fields: dict = {
        # No tool is ever passed, so automatic function calling has nothing to
        # do here; declaring that keeps the SDK from arming (and warning about)
        # a call loop this application does not use.
        "automatic_function_calling": types.AutomaticFunctionCallingConfig(disable=True),
    }
    if thinking and GEMINI_THINKING_LEVEL:
        fields["thinking_config"] = types.ThinkingConfig(
            thinking_level=GEMINI_THINKING_LEVEL
        )
    return fields


def _parse_duration(value) -> float | None:
    """Read a protobuf duration string such as '20.138s' as seconds."""
    if isinstance(value, (int, float)):
        seconds = float(value)
    elif isinstance(value, str):
        try:
            seconds = float(value[:-1] if value.endswith("s") else value)
        except ValueError:
            return None
    else:
        return None
    return seconds if seconds >= 0 else None


def api_error_status(exc: BaseException) -> int | None:
    """The HTTP status of a Gemini API error, or None if it is not one.

    The SDK raises two error families: `models.*` calls raise
    google.genai.errors.APIError (status in `.code`), while the Interactions API
    raises its own APIError, which the SDK does not export publicly (status in
    `.status_code`). Reading the attribute, rather than importing that private
    class, keeps both recognisable without depending on SDK internals.
    """
    if isinstance(exc, genai_errors.APIError):
        return exc.code
    status = getattr(exc, "status_code", None)
    if isinstance(status, int) and type(exc).__module__.startswith("google.genai"):
        return status
    return None


def _error_payload(exc: BaseException) -> dict:
    """The parsed error body: `.details` on models.* errors, `.body` on Interactions."""
    for attribute in ("details", "body"):
        payload = getattr(exc, attribute, None)
        if isinstance(payload, dict):
            return payload
    return {}


def api_error_reasons(exc: BaseException) -> set[str]:
    """Machine-readable reasons in a Gemini error, e.g. {"API_KEY_INVALID"}.

    They sit in the structured error body (google.rpc.ErrorInfo details), which
    the Interactions API error does not repeat in its message text.
    """
    error = _error_payload(exc).get("error")
    if not isinstance(error, dict):
        return set()
    reasons = {str(error["status"])} if error.get("status") else set()
    for detail in error.get("details") or []:
        if isinstance(detail, dict) and detail.get("reason"):
            reasons.add(str(detail["reason"]))
    return reasons


def server_retry_delay(exc: BaseException) -> float | None:
    """How long Gemini itself asked the caller to wait, if it said.

    A rate-limited response usually carries a google.rpc.RetryInfo detail (and
    sometimes a Retry-After header) naming the point at which the request would
    actually succeed. Retrying earlier than that just burns an attempt against a
    limit that has not reset, which is what makes a short fixed backoff useless
    against a per-minute quota.
    """
    payload = _error_payload(exc)
    error = payload.get("error")
    details = error.get("details") if isinstance(error, dict) else None
    for detail in details or []:
        if not isinstance(detail, dict):
            continue
        if str(detail.get("@type", "")).endswith(_RETRY_INFO_TYPE_SUFFIX):
            delay = _parse_duration(detail.get("retryDelay"))
            if delay is not None:
                return delay

    headers = getattr(getattr(exc, "response", None), "headers", None)
    if headers is not None:
        try:
            return _parse_duration(headers.get("Retry-After"))
        except Exception:  # noqa: BLE001 - a hostile header must not break retrying
            return None
    return None


def call_with_retry(operation, description: str):
    """Run one Gemini call, retrying only statuses that mean 'not processed yet'.

    The whole sequence is bounded twice over: at most MAX_ATTEMPTS calls, and no
    sleep that would push the sequence past GEMINI_TIMEOUT_SECONDS. When the
    remaining budget cannot cover the wait, the error is raised immediately
    rather than slept on and raised anyway.

    Every attempt, retries included, is first counted against the site-wide
    Gemini limits (usage.reserve_gemini_call); a refusal there raises
    UsageRefusal and the request is not sent.
    """
    deadline = time.monotonic() + GEMINI_TIMEOUT_SECONDS
    for attempt in range(1, MAX_ATTEMPTS + 1):
        usage.reserve_gemini_call(description)
        try:
            return operation()
        except Exception as exc:
            status = api_error_status(exc)
            if status not in TRANSIENT_STATUS_CODES or attempt == MAX_ATTEMPTS:
                raise

            suggested = server_retry_delay(exc)
            delay = min(
                suggested if suggested is not None else RETRY_BACKOFF_SECONDS * attempt,
                MAX_RETRY_DELAY_SECONDS,
            )
            remaining = deadline - time.monotonic()
            if delay >= remaining:
                logger.warning(
                    "%s failed with retryable status %s; no retry budget left "
                    "(needs %.1fs, %.1fs remaining)",
                    description,
                    status,
                    delay,
                    max(remaining, 0.0),
                )
                raise

            logger.warning(
                "%s failed with retryable status %s (attempt %s/%s); retrying in %.1fs%s",
                description,
                status,
                attempt,
                MAX_ATTEMPTS,
                delay,
                " as the server requested" if suggested is not None else "",
            )
            time.sleep(delay)


class GeminiProvider(LLMProvider):
    """Gemini API provider implementation."""

    def __init__(self, api_key: str, model: str):
        """
        Initialize the Gemini provider.

        Args:
            api_key: Google Gemini API key
            model: Model identifier (e.g., 'gemini-3.6-flash')

        Raises:
            ValueError: If api_key or model is not provided
        """
        if not api_key:
            raise ValueError("GEMINI_API_KEY is required")
        if not model:
            raise ValueError("GEMINI_MODEL is required")

        self.client = shared_client(api_key)
        self.model = model

    def generate(self, prompt: str) -> str:
        """
        Generate text response from Gemini.

        Args:
            prompt: The input prompt

        Returns:
            Generated text response

        Raises:
            LLMUnavailableError: If the Gemini API call fails
        """
        try:
            response = call_with_retry(
                lambda: self.client.models.generate_content(
                    model=self.model,
                    contents=prompt,
                    config=types.GenerateContentConfig(**base_config_fields()),
                ),
                "Gemini generation",
            )
            return response.text
        except UsageRefusal:
            raise
        except Exception as e:
            raise LLMUnavailableError(f"Gemini generation failed: {str(e)}")

    def generate_structured(self, prompt: str, response_model: Type[T]) -> T:
        """
        Generate structured output from Gemini using a Pydantic model.

        Args:
            prompt: The input prompt
            response_model: Pydantic model class for the response

        Returns:
            Parsed response as instance of response_model

        Raises:
            LLMUnavailableError: If the Gemini API call fails
            ValueError: If response cannot be parsed to the model
        """
        try:
            response = call_with_retry(
                lambda: self.client.models.generate_content(
                    model=self.model,
                    contents=prompt,
                    config=types.GenerateContentConfig(
                        response_mime_type="application/json",
                        response_schema=response_model,
                        **base_config_fields(),
                    ),
                ),
                f"Gemini structured generation ({response_model.__name__})",
            )
        except UsageRefusal:
            raise
        except Exception as e:
            raise LLMUnavailableError(f"Gemini structured generation failed: {str(e)}")

        # A response truncated by an output-token limit or stopped by a safety
        # filter carries no text; that is an empty answer, not a parse failure.
        response_text = response.text
        if not response_text:
            if _blocked_by_content(response):
                raise ContentBlockedError(
                    f"Gemini refused the input for {response_model.__name__} "
                    f"(finish reason: {_finish_reason(response)})"
                )
            raise LLMUnavailableError(
                f"Gemini returned no content for {response_model.__name__} "
                f"(finish reason: {_finish_reason(response)})"
            )

        try:
            return response_model.model_validate_json(response_text)
        except ValueError as e:
            raise ValueError(
                f"Failed to parse response as {response_model.__name__}: {str(e)}"
            )


def _finish_reason(response) -> str:
    """Why the model stopped, for logs and error detail. Never includes content."""
    candidates = getattr(response, "candidates", None) or []
    if not candidates:
        return "no candidates"
    return str(getattr(candidates[0], "finish_reason", "unknown"))

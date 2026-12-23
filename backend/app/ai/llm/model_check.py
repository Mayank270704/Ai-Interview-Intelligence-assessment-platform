"""Check at startup that GEMINI_MODEL names a model this API key can use.

A mistyped model name (for example a stray character after "gemini-3.5-flash-lite")
otherwise surfaces only when the first upload or interview fails with a generic
error. The lookup is metadata only: it uses no generation quota. It runs in the
background so startup never waits for it, and any failure other than "not found"
(network, an invalid key) is left to the request path to report.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable

logger = logging.getLogger(__name__)


def _is_not_found(exc: BaseException) -> bool:
    code = getattr(exc, "code", None) or getattr(exc, "status_code", None)
    return code == 404 or "NOT_FOUND" in str(exc)


def check_model(model: str, lookup: Callable[[str], object]) -> bool:
    """False, with an error logged, only when the model definitely doesn't exist."""
    try:
        lookup(model)
    except Exception as exc:  # noqa: BLE001 - only "not found" is reported here
        if _is_not_found(exc):
            logger.error(
                "GEMINI_MODEL=%s is not a model this API key can use. Every AI feature "
                "(resume upload, questions, assessments) will fail until it is corrected "
                "in the environment, e.g. backend/.env.",
                model,
            )
            return False
        logger.debug("Startup model check skipped: %s", type(exc).__name__)
    return True


def start_model_check(api_key: str, model: str) -> None:
    """Run check_model in a daemon thread with the shared Gemini client."""

    def run() -> None:
        from app.ai.llm.gemini_provider import shared_client

        check_model(model, lambda name: shared_client(api_key).models.get(model=name))

    threading.Thread(target=run, name="gemini-model-check", daemon=True).start()

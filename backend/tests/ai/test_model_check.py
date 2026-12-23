"""The startup check names a GEMINI_MODEL the API key can't use."""

import logging

from google.genai import errors

from app.ai.llm.model_check import check_model


def _not_found(_name):
    raise errors.ClientError(
        404,
        {"error": {"code": 404, "message": "models/gemini-3.5-flash-lite4 is not found", "status": "NOT_FOUND"}},
    )


def test_a_mistyped_model_is_reported_at_startup(caplog):
    with caplog.at_level(logging.ERROR):
        assert check_model("gemini-3.5-flash-lite4", _not_found) is False
    assert "GEMINI_MODEL=gemini-3.5-flash-lite4 is not a model this API key can use" in caplog.text


def test_an_existing_model_passes_quietly(caplog):
    with caplog.at_level(logging.ERROR):
        assert check_model("gemini-3.5-flash-lite", lambda _name: object()) is True
    assert caplog.text == ""


def test_other_failures_are_left_to_the_request_path(caplog):
    def offline(_name):
        raise ConnectionError("network unreachable")

    with caplog.at_level(logging.ERROR):
        assert check_model("gemini-3.5-flash-lite", offline) is True
    assert caplog.text == ""


def test_the_api_key_is_never_logged(caplog):
    with caplog.at_level(logging.DEBUG):
        check_model("missing-model", _not_found)
    assert "ci-placeholder-key" not in caplog.text

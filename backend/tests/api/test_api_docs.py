"""The interactive API docs are served only outside production."""

import pytest
from fastapi.testclient import TestClient

from app import main
from app.core import config

DOC_ROUTES = ("/docs", "/redoc", "/openapi.json")


@pytest.mark.parametrize(
    ("app_env", "enabled"),
    [
        (None, False),
        ("", False),
        ("production", False),
        ("staging", False),
        ("development", True),
        (" Development ", True),
        ("test", True),
    ],
)
def test_docs_are_on_only_for_development_and_test(app_env, enabled):
    assert config._api_docs_enabled(app_env) is enabled


@pytest.mark.parametrize("path", DOC_ROUTES)
def test_production_serves_no_docs_or_openapi(monkeypatch, path):
    monkeypatch.setattr(config, "API_DOCS_ENABLED", False)
    with TestClient(main.create_app()) as client:
        assert client.get(path).status_code == 404


@pytest.mark.parametrize("path", DOC_ROUTES)
def test_development_serves_the_docs(monkeypatch, path):
    monkeypatch.setattr(config, "API_DOCS_ENABLED", True)
    with TestClient(main.create_app()) as client:
        assert client.get(path).status_code == 200


def test_the_running_app_follows_the_setting():
    with TestClient(main.app) as client:
        for path in DOC_ROUTES:
            expected = 200 if config.API_DOCS_ENABLED else 404
            assert client.get(path).status_code == expected, path


def test_with_no_app_env_the_docs_are_off(monkeypatch):
    # ci.yml sets no APP_ENV, and load_dotenv copies a local .env into os.environ,
    # so this holds whenever neither sets it.
    import os

    if "APP_ENV" in os.environ:
        pytest.skip("APP_ENV is set here")
    assert config.APP_ENV == "production"
    assert config.API_DOCS_ENABLED is False

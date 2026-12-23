"""How the login/signup limiter identifies a visitor behind a reverse proxy."""

from collections.abc import Iterator
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient
from starlette.requests import Request

from app.api.v1.auth import login_account_limiter, login_limiter, login_visitor_limiter, signup_limiter
from app.core import config
from app.core.rate_limit import client_identity, client_key
from app.db import supabase_auth
from app.main import app


def _request(peer: str = "10.0.0.7", forwarded: list[str] | None = None) -> Request:
    headers = [(b"x-forwarded-for", value.encode()) for value in forwarded or []]
    return Request({"type": "http", "headers": headers, "client": (peer, 5000)})


@pytest.fixture
def hops(monkeypatch) -> Iterator:
    def set_hops(value: int) -> None:
        monkeypatch.setattr(config, "TRUSTED_PROXY_HOPS", value)

    yield set_hops


def test_without_trusted_proxies_the_socket_peer_is_used_and_the_header_ignored(hops):
    hops(0)

    assert client_key(_request(peer="203.0.113.9", forwarded=["198.51.100.1"])) == "203.0.113.9"


def test_one_trusted_proxy_uses_the_address_it_appended(hops):
    hops(1)

    assert client_key(_request(forwarded=["198.51.100.20"])) == "198.51.100.20"


def test_a_faked_header_cannot_choose_the_key(hops):
    hops(1)
    # The visitor sent "1.2.3.4"; the trusted proxy appended the real address.
    faked = _request(forwarded=["1.2.3.4, 5.6.7.8", "198.51.100.20"])

    assert client_key(faked) == "198.51.100.20"


def test_two_visitors_behind_the_same_proxy_get_separate_keys(hops):
    hops(1)

    first = client_key(_request(peer="10.0.0.7", forwarded=["198.51.100.20"]))
    second = client_key(_request(peer="10.0.0.7", forwarded=["198.51.100.21"]))

    assert first != second


def test_two_proxy_hops_skip_the_inner_proxy_address(hops):
    hops(2)

    assert client_key(_request(forwarded=["1.2.3.4, 198.51.100.20, 172.64.0.9"])) == "198.51.100.20"


@pytest.mark.parametrize("forwarded", [[], ["not-an-ip"], ["  "]])
def test_a_missing_or_malformed_entry_falls_back_to_the_peer_never_to_a_visitor_value(hops, forwarded):
    hops(2 if forwarded == [] else 1)

    assert client_key(_request(peer="10.0.0.7", forwarded=forwarded)) == "10.0.0.7"


def test_too_few_entries_for_the_configured_hops_falls_back_to_the_peer(hops):
    hops(2)

    assert client_key(_request(peer="10.0.0.7", forwarded=["198.51.100.20"])) == "10.0.0.7"


def test_login_limit_is_per_visitor_and_survives_a_faked_header(hops, monkeypatch):
    hops(1)
    login_limiter.reset()
    monkeypatch.setattr(login_limiter, "_max_requests", 2)
    client = TestClient(app)
    body = {"email": "x@example.com", "password": "wrong-password"}

    def attempt(real: str, faked: str | None = None) -> int:
        header = f"{faked}, {real}" if faked else real
        return client.post("/api/v1/auth/login", json=body, headers={"X-Forwarded-For": header}).status_code

    monkeypatch.setattr(
        supabase_auth,
        "sign_in",
        MagicMock(side_effect=supabase_auth.SupabaseAuthError(401, "Invalid email or password.")),
    )
    try:
        first = [attempt("198.51.100.20", faked=f"9.9.9.{n}") for n in range(3)]
        other_visitor = attempt("198.51.100.21")
    finally:
        login_limiter.reset()

    assert first[-1] == 429, "rotating a faked X-Forwarded-For must not reset the limit"
    assert other_visitor != 429, "another visitor must not share the first visitor's limit"


def test_the_diagnostic_route_is_off_by_default(monkeypatch):
    monkeypatch.setattr(config, "CLIENT_IP_DIAGNOSTICS", False)

    assert TestClient(app).get("/api/v1/health/client").status_code == 404


def test_the_diagnostic_route_shows_the_caller_its_own_headers_when_on(hops, monkeypatch):
    hops(1)
    monkeypatch.setattr(config, "CLIENT_IP_DIAGNOSTICS", True)

    body = TestClient(app).get(
        "/api/v1/health/client", headers={"X-Forwarded-For": "1.2.3.4, 198.51.100.20"}
    ).json()

    assert body["x_forwarded_for"] == ["1.2.3.4", "198.51.100.20"]
    assert body["limiter_key"] == "198.51.100.20"
    assert body["trusted_proxy_hops"] == 1


# --- Limits that hold even when TRUSTED_PROXY_HOPS is wrong ----------------------


@pytest.fixture
def failing_login(monkeypatch):
    monkeypatch.setattr(
        supabase_auth,
        "sign_in",
        MagicMock(side_effect=supabase_auth.SupabaseAuthError(401, "Invalid email or password.")),
    )
    return TestClient(app)


def _login(client: TestClient, email: str, forwarded: str | None = None) -> int:
    headers = {"X-Forwarded-For": forwarded} if forwarded else {}
    return client.post(
        "/api/v1/auth/login", json={"email": email, "password": "wrong-password"}, headers=headers
    ).status_code


def test_an_unconfigured_proxy_marks_the_key_as_shared(hops):
    hops(0)
    assert client_identity(_request(forwarded=["198.51.100.20"])) == ("10.0.0.7", False)
    assert client_identity(_request()) == ("10.0.0.7", True)
    hops(1)
    assert client_identity(_request(forwarded=["198.51.100.20"])) == ("198.51.100.20", True)


def test_users_behind_an_unconfigured_proxy_do_not_share_a_login_limit(hops, monkeypatch, failing_login):
    """Render with TRUSTED_PROXY_HOPS=0: every request comes from the proxy's address."""
    hops(0)
    monkeypatch.setattr(login_limiter, "_max_requests", 2)
    for n in range(3):
        _login(failing_login, "alice@example.com", forwarded=f"198.51.100.{n}")
    assert _login(failing_login, "alice@example.com", forwarded="198.51.100.9") == 429
    # Bob, behind the same proxy address, has his own limit.
    assert _login(failing_login, "bob@example.com", forwarded="198.51.100.30") == 401


@pytest.mark.parametrize("configured_hops", [0, 1])
def test_a_faked_header_never_resets_the_limit_for_an_account(hops, monkeypatch, failing_login, configured_hops):
    hops(configured_hops)
    monkeypatch.setattr(login_limiter, "_max_requests", 2)
    statuses = [
        _login(failing_login, "Alice@Example.com ", forwarded=f"9.9.9.{n}, 198.51.100.20") for n in range(3)
    ]
    assert statuses[-1] == 429


def test_one_account_is_limited_across_many_real_visitors(hops, monkeypatch, failing_login):
    hops(1)
    monkeypatch.setattr(login_account_limiter, "_max_requests", 3)
    statuses = [_login(failing_login, "alice@example.com", forwarded=f"198.51.100.{n}") for n in range(4)]
    assert statuses == [401, 401, 401, 429]


def test_one_visitor_trying_many_accounts_is_limited_only_when_the_key_is_theirs(hops, monkeypatch, failing_login):
    monkeypatch.setattr(login_visitor_limiter, "_max_requests", 3)
    hops(1)
    trusted = [_login(failing_login, f"user{n}@example.com", forwarded="198.51.100.20") for n in range(4)]
    assert trusted[-1] == 429

    login_visitor_limiter.reset()
    hops(0)  # shared proxy address: this limit would lump every visitor together
    shared = [_login(failing_login, f"other{n}@example.com", forwarded="198.51.100.20") for n in range(4)]
    assert 429 not in shared


def test_signups_behind_an_unconfigured_proxy_do_not_share_a_limit(hops, monkeypatch):
    hops(0)
    monkeypatch.setattr(signup_limiter, "_max_requests", 1)
    monkeypatch.setattr(
        supabase_auth, "sign_up", MagicMock(side_effect=supabase_auth.SupabaseAuthError(400, "User already registered"))
    )
    client = TestClient(app)

    def signup(email: str) -> int:
        return client.post(
            "/api/v1/auth/signup",
            json={"email": email, "password": "long-enough-password"},
            headers={"X-Forwarded-For": "198.51.100.20"},
        ).status_code

    assert signup("alice@example.com") == 400
    assert signup("alice@example.com") == 429
    assert signup("bob@example.com") == 400

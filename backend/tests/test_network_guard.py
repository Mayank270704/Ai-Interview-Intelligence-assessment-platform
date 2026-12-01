"""Tests for the test-suite network guard (tests/network_guard.py).

Every connection these tests expect to be refused targets 192.0.2.0/24 (TEST-NET-1,
RFC 5737: reserved for documentation, never routed), so even a broken guard could
not reach a real service from here. Real Gemini/Supabase host names appear only in
checks that never open a connection, or in name resolution, which the guard refuses.

The pytest-lifecycle behaviour (attribution, session failure, opt-ins and .env) is
tested in isolated inner pytest processes, whose environment carries no Gemini,
Supabase, PostgreSQL or opt-in variables and an LLM provider that cannot be built.
"""

from __future__ import annotations

import asyncio
import importlib.util
import os
import shutil
import socket
import subprocess
import sys
import textwrap
import threading
from pathlib import Path

import httpx
import psycopg2
import pytest

import network_guard
from network_guard import ExternalNetworkBlocked, expect_blocked

UNROUTABLE = "192.0.2.1"  # RFC 5737 TEST-NET-1
GEMINI_HOST = "generativelanguage.googleapis.com"
SUPABASE_HOSTS = ["example-project.supabase.co", "db.example-project.supabase.co"]
TESTS_DIR = Path(__file__).resolve().parent
BACKEND_DIR = TESTS_DIR.parent


# ---------------------------------------------------------------------------
# The guard is on for the normal suite
# ---------------------------------------------------------------------------


def test_guard_is_active_for_ordinary_tests():
    assert network_guard.is_blocking()


@pytest.mark.parametrize("host", [GEMINI_HOST, *SUPABASE_HOSTS, UNROUTABLE, "10.0.0.5", "0.0.0.0", "example.com"])
def test_external_hosts_are_not_treated_as_local(host):
    assert not network_guard.is_loopback_host(host)
    assert not network_guard.is_allowed_address((host, 443))


@pytest.mark.parametrize(
    "host", ["127.0.0.1", "127.8.9.10", "::1", "[::1]", "localhost", "LOCALHOST", "::ffff:127.0.0.1"]
)
def test_loopback_hosts_are_local(host):
    assert network_guard.is_loopback_host(host)
    assert network_guard.is_allowed_address((host, 8000))


def test_unix_socket_paths_are_local():
    assert network_guard.is_allowed_address("/tmp/.s.PGSQL.5432")


# ---------------------------------------------------------------------------
# Opt-in values: exact, and never trusted once .env may have been loaded
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "value, accepted",
    [("1", True), (" 1 ", True), ("true", False), ("yes", False), ("01", False), ("0", False), ("", False)],
)
def test_run_live_llm_tests_must_be_exactly_1(monkeypatch, value, accepted):
    monkeypatch.setattr(network_guard._state, "opt_ins", {"RUN_LIVE_LLM_TESTS": value})

    assert network_guard.opted_in("RUN_LIVE_LLM_TESTS") is accepted


@pytest.mark.parametrize(
    "value, accepted",
    [("postgresql+psycopg2://user:pw@host/db", True), ("postgresql://host/db", True), ("sqlite://", False), ("", False)],
)
def test_test_database_url_must_be_a_postgresql_url(monkeypatch, value, accepted):
    monkeypatch.setattr(network_guard._state, "opt_ins", {"TEST_DATABASE_URL": value})

    assert network_guard.opted_in("TEST_DATABASE_URL") is accepted


def test_unregistered_opt_in_names_are_rejected():
    with pytest.raises(KeyError):
        network_guard.opted_in("SOME_OTHER_FLAG")


def test_opt_ins_are_refused_once_the_application_config_is_imported(monkeypatch):
    """Capturing after app.core.config ran load_dotenv could pick up .env values."""
    import app.core.config  # noqa: F401 - the condition under test

    monkeypatch.setattr(network_guard._state, "opt_ins", dict(network_guard._state.opt_ins))
    monkeypatch.setattr(network_guard._state, "opt_ins_refused_reason", None)

    network_guard.capture_opt_ins({"RUN_LIVE_LLM_TESTS": "1", "TEST_DATABASE_URL": "postgresql://h/d"})

    assert not network_guard.opted_in("RUN_LIVE_LLM_TESTS")
    assert not network_guard.opted_in("TEST_DATABASE_URL")
    assert "backend/.env" in network_guard._state.opt_ins_refused_reason


def _load_module(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_live_tests_declare_their_opt_in_marker_and_share_the_snapshot():
    """Inspect the actual pytest marks, not the source text."""
    llm = _load_module(TESTS_DIR / "ai" / "test_llm.py", "_guard_inspect_test_llm")
    llm_marks = {mark.name: mark for mark in llm.pytestmark}
    assert llm_marks["allow_network"].kwargs == {"opt_in": "RUN_LIVE_LLM_TESTS"}
    # The skip condition is the guard's snapshot, not a separate os.getenv read.
    assert llm_marks["skipif"].args[0] is (not network_guard.opted_in("RUN_LIVE_LLM_TESTS"))

    persistence = _load_module(TESTS_DIR / "db" / "test_persistence.py", "_guard_inspect_test_persistence")
    smoke_marks = {
        mark.name: mark for mark in persistence.test_supabase_compatible_postgresql_crud.pytestmark
    }
    assert smoke_marks["allow_network"].kwargs == {"opt_in": "TEST_DATABASE_URL"}


# ---------------------------------------------------------------------------
# External connections are refused, at every layer
# ---------------------------------------------------------------------------


def test_raw_socket_connect_is_blocked_with_guidance():
    with expect_blocked() as blocked, socket.socket() as sock:
        with pytest.raises(ExternalNetworkBlocked) as raised:
            sock.connect((UNROUTABLE, 443))

    assert blocked == [f"{UNROUTABLE}:443"]
    message = str(raised.value)
    assert "Blocked external network access" in message
    assert "RUN_LIVE_LLM_TESTS=1" in message
    assert '@pytest.mark.allow_network(opt_in="RUN_LIVE_LLM_TESTS")' in message
    assert "backend/.env" in message


def test_connect_ex_is_blocked():
    with expect_blocked(), socket.socket() as sock:
        with pytest.raises(ExternalNetworkBlocked):
            sock.connect_ex((UNROUTABLE, 443))


def test_create_connection_is_blocked():
    with expect_blocked():
        with pytest.raises(ExternalNetworkBlocked):
            socket.create_connection((UNROUTABLE, 443), timeout=1)


@pytest.mark.parametrize("host", [GEMINI_HOST, *SUPABASE_HOSTS])
def test_external_names_are_never_resolved(host):
    with expect_blocked() as blocked:
        with pytest.raises(ExternalNetworkBlocked):
            socket.getaddrinfo(host, 443)
        with pytest.raises(ExternalNetworkBlocked):
            socket.gethostbyname(host)

    assert f"{host}:443" in blocked


def test_reverse_lookups_of_external_addresses_are_blocked():
    with expect_blocked() as blocked:
        with pytest.raises(ExternalNetworkBlocked):
            socket.gethostbyaddr(UNROUTABLE)
        with pytest.raises(ExternalNetworkBlocked):
            socket.getnameinfo((UNROUTABLE, 443), 0)

    assert UNROUTABLE in blocked and f"{UNROUTABLE}:443" in blocked


def test_reverse_lookups_of_loopback_are_permitted():
    flags = socket.NI_NUMERICHOST | socket.NI_NUMERICSERV
    assert socket.getnameinfo(("127.0.0.1", 8080), flags) == ("127.0.0.1", "8080")
    try:
        socket.gethostbyaddr("127.0.0.1")
    except OSError:
        pass  # no hosts-file entry is fine; it must simply not be refused by the guard


def test_httpx_request_is_blocked():
    """The HTTP client behind the Supabase Auth/Storage modules and google-genai."""
    with expect_blocked() as blocked:
        with pytest.raises(Exception):
            httpx.get(f"https://{UNROUTABLE}/auth/v1/user", timeout=1)

    assert any(UNROUTABLE in target for target in blocked)


def test_google_genai_sdk_call_is_blocked_even_with_an_api_key_in_the_environment(monkeypatch):
    """Credentials in the environment must not get a request out (the guard ignores them).

    The values are deliberately not in a real key format, so secret scanners
    (e.g. GitHub push protection) never mistake this file for a leak.
    """
    from google import genai
    from google.genai import types

    monkeypatch.setenv("GEMINI_API_KEY", "fake-gemini-api-key-for-network-guard-test")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key-for-network-guard-test")
    client = genai.Client(
        api_key=os.environ["GEMINI_API_KEY"],
        http_options=types.HttpOptions(base_url=f"https://{UNROUTABLE}/", timeout=2000),
    )

    with expect_blocked() as blocked:
        with pytest.raises(Exception):
            client.models.generate_content(model="gemini-2.5-flash", contents="hello")

    assert any(UNROUTABLE in target for target in blocked)
    assert network_guard.is_blocking()


def test_asyncio_connections_are_blocked():
    async def connect():
        await asyncio.open_connection(UNROUTABLE, 443)

    with expect_blocked():
        with pytest.raises(ExternalNetworkBlocked):
            asyncio.run(connect())


def test_application_database_engine_cannot_reach_an_external_database():
    """The path an API test would take if it forgot to override get_session."""
    from sqlalchemy import create_engine, text

    engine = create_engine(f"postgresql+psycopg2://user:pw@{UNROUTABLE}:5432/postgres")
    with expect_blocked():
        with pytest.raises(Exception):
            with engine.connect() as connection:
                connection.execute(text("select 1"))
    engine.dispose()


# ---------------------------------------------------------------------------
# PostgreSQL: explicit arguments, libpq's environment, and services
# ---------------------------------------------------------------------------


@pytest.fixture
def clean_libpq_env(monkeypatch):
    """Start every PostgreSQL test without inherited libpq connection settings."""
    for variable in ("PGHOST", "PGHOSTADDR", "PGSERVICE", "PGSERVICEFILE", "PGPORT"):
        monkeypatch.delenv(variable, raising=False)
    return monkeypatch


@pytest.fixture
def closed_loopback_port():
    """A loopback port nothing listens on, so a permitted connection is refused fast."""
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


@pytest.mark.parametrize(
    "kwargs, target",
    [
        pytest.param({"host": UNROUTABLE, "connect_timeout": 1}, f"PostgreSQL host {UNROUTABLE} (from host=)", id="host-keyword"),
        pytest.param({"hostaddr": UNROUTABLE, "connect_timeout": 1}, f"PostgreSQL hostaddr {UNROUTABLE} (from hostaddr=)", id="hostaddr-keyword"),
        pytest.param({"dsn": f"postgresql://user:pw@{UNROUTABLE}:5432/postgres"}, f"PostgreSQL host {UNROUTABLE} (from host=)", id="uri-dsn"),
        pytest.param({"dsn": f"host={UNROUTABLE} dbname=postgres"}, f"PostgreSQL host {UNROUTABLE} (from host=)", id="keyword-dsn"),
        pytest.param({"host": f"127.0.0.1,{UNROUTABLE}"}, f"PostgreSQL host {UNROUTABLE} (from host=)", id="multi-host"),
    ],
)
def test_explicit_external_postgres_targets_are_blocked(clean_libpq_env, kwargs, target):
    with expect_blocked() as blocked:
        with pytest.raises(ExternalNetworkBlocked):
            psycopg2.connect(**kwargs)

    assert blocked == [target]


def test_pghost_is_used_when_no_host_is_given(clean_libpq_env):
    clean_libpq_env.setenv("PGHOST", UNROUTABLE)

    with expect_blocked() as blocked:
        with pytest.raises(ExternalNetworkBlocked):
            psycopg2.connect(dbname="x", connect_timeout=1)

    assert blocked == [f"PostgreSQL host {UNROUTABLE} (from PGHOST)"]


def test_pghostaddr_applies_even_with_an_explicit_loopback_host(clean_libpq_env):
    """libpq dials hostaddr when present; an explicit host= does not override PGHOSTADDR."""
    clean_libpq_env.setenv("PGHOSTADDR", UNROUTABLE)

    with expect_blocked() as blocked:
        with pytest.raises(ExternalNetworkBlocked):
            psycopg2.connect(host="localhost", dbname="x", connect_timeout=1)

    assert blocked == [f"PostgreSQL hostaddr {UNROUTABLE} (from PGHOSTADDR)"]


def test_pgservice_is_refused(clean_libpq_env):
    clean_libpq_env.setenv("PGSERVICE", "guard-probe-service")

    with expect_blocked() as blocked:
        with pytest.raises(ExternalNetworkBlocked):
            psycopg2.connect(dbname="x", connect_timeout=1)

    assert blocked == ["PostgreSQL service 'guard-probe-service' (from PGSERVICE)"]


@pytest.mark.parametrize(
    "kwargs",
    [
        pytest.param({"service": "guard-probe-service"}, id="service-keyword"),
        pytest.param({"dsn": "service=guard-probe-service dbname=x"}, id="service-in-keyword-dsn"),
        pytest.param({"dsn": "postgresql:///x?service=guard-probe-service"}, id="service-in-uri"),
        pytest.param({"host": "127.0.0.1", "service": "guard-probe-service"}, id="service-with-loopback-host"),
    ],
)
def test_service_connections_are_refused(clean_libpq_env, kwargs):
    """pg_service.conf can name any host, so a service is never treated as local."""
    with expect_blocked() as blocked:
        with pytest.raises(ExternalNetworkBlocked):
            psycopg2.connect(**kwargs)

    assert blocked == ["PostgreSQL service 'guard-probe-service' (service= keyword)"]


def test_explicit_loopback_host_is_permitted_and_overrides_pghost(clean_libpq_env, closed_loopback_port):
    clean_libpq_env.setenv("PGHOST", UNROUTABLE)

    with pytest.raises(psycopg2.OperationalError):  # refused by the OS, not by the guard
        psycopg2.connect(host="127.0.0.1", port=closed_loopback_port, dbname="x", connect_timeout=2)


def test_explicit_loopback_hostaddr_is_permitted(clean_libpq_env, closed_loopback_port):
    with pytest.raises(psycopg2.OperationalError):
        psycopg2.connect(hostaddr="127.0.0.1", port=closed_loopback_port, dbname="x", connect_timeout=2)


@pytest.mark.parametrize("form", ["uri", "keyword"])
def test_loopback_dsn_forms_are_permitted(clean_libpq_env, closed_loopback_port, form):
    dsn = (
        f"postgresql://user:pw@127.0.0.1:{closed_loopback_port}/x?connect_timeout=2"
        if form == "uri"
        else f"host=127.0.0.1 port={closed_loopback_port} dbname=x connect_timeout=2"
    )
    with pytest.raises(psycopg2.OperationalError):
        psycopg2.connect(dsn)


# ---------------------------------------------------------------------------
# Loopback stays open
# ---------------------------------------------------------------------------


@pytest.fixture
def loopback_echo_server():
    """A one-connection echo server on 127.0.0.1 that cannot hang its thread."""
    server = socket.socket()
    server.bind(("127.0.0.1", 0))
    server.listen(1)
    server.settimeout(5)

    def serve():
        try:
            connection, _ = server.accept()
        except OSError:
            return  # the test ended without connecting; nothing to echo
        with connection:
            connection.sendall(connection.recv(64))

    thread = threading.Thread(target=serve, daemon=True)
    thread.start()
    yield server.getsockname()[1]
    server.close()
    thread.join(timeout=6)


@pytest.mark.parametrize("host", ["127.0.0.1", "localhost"])
def test_loopback_connections_are_permitted(loopback_echo_server, host):
    with socket.create_connection((host, loopback_echo_server), timeout=2) as connection:
        connection.sendall(b"ping")
        assert connection.recv(64) == b"ping"


def test_ipv6_loopback_is_permitted():
    if not socket.has_ipv6:
        pytest.skip("IPv6 is unavailable on this machine")
    server = socket.socket(socket.AF_INET6)
    try:
        server.bind(("::1", 0))
    except OSError:
        server.close()
        pytest.skip("IPv6 loopback is unavailable on this machine")
    server.listen(1)
    with server, socket.create_connection(("::1", server.getsockname()[1]), timeout=2):
        pass


def test_asyncio_loopback_and_event_loop_work(loopback_echo_server):
    async def round_trip():
        reader, writer = await asyncio.open_connection("127.0.0.1", loopback_echo_server)
        writer.write(b"ping")
        await writer.drain()
        data = await reader.read(64)
        writer.close()
        await writer.wait_closed()
        return data

    assert asyncio.run(round_trip()) == b"ping"


# ---------------------------------------------------------------------------
# Inner pytest runs
# ---------------------------------------------------------------------------

# Generated projects import the real guard; _run_pytest(pythonpath=TESTS_DIR)
# makes it importable, as backend/pytest.ini does for the real suite.
_INNER_CONFTEST = """
import network_guard

def pytest_configure(config):
    network_guard.install(config)
"""

_SENSITIVE_PREFIXES = ("GEMINI_", "SUPABASE_", "PG")
_SENSITIVE_NAMES = {
    "DATABASE_URL",
    "TEST_DATABASE_URL",
    "RUN_LIVE_LLM_TESTS",
    "LLM_PROVIDER",
    "VOICE_PROVIDER",
    "PYTHONPATH",  # each inner run states its own import path explicitly
}


def _inner_env(extra: dict[str, str] | None = None) -> dict[str, str]:
    """A child environment with no credentials, opt-ins, or libpq settings.

    LLM_PROVIDER names no real provider, so even a regressed guard that let a live
    Gemini test run could not build a client, let alone send a request.
    """
    env = {
        key: value
        for key, value in os.environ.items()
        if key.upper() not in _SENSITIVE_NAMES and not key.upper().startswith(_SENSITIVE_PREFIXES)
    }
    env.update(
        {
            "PYTHONDONTWRITEBYTECODE": "1",
            "LLM_PROVIDER": "disabled-for-network-guard-test",
            "GEMINI_API_KEY": "placeholder-not-a-key",
            "DATABASE_URL": "",
            "SUPABASE_URL": "",
            "SUPABASE_ANON_KEY": "",
            "SUPABASE_SERVICE_ROLE_KEY": "",
        }
    )
    env.update(extra or {})
    return env


def _run_pytest(
    cwd: Path,
    *args: str,
    extra_env: dict[str, str] | None = None,
    pythonpath: Path | None = None,
    timeout: int = 180,
) -> tuple[int, str]:
    env = _inner_env(extra_env)
    if pythonpath is not None:
        env["PYTHONPATH"] = str(pythonpath)
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "-p", "no:cacheprovider", "-rA", "-s", *args],
        cwd=cwd,
        env=env,
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    return result.returncode, result.stdout + result.stderr


def _source(*parts: str) -> str:
    """Join source fragments, dedenting each one on its own."""
    return "\n".join(textwrap.dedent(part) for part in parts)


def _inner_project(tmp_path: Path, *test_parts: str, conftest_parts: tuple[str, ...] = ()) -> Path:
    (tmp_path / "conftest.py").write_text(
        _source(_INNER_CONFTEST, *conftest_parts)
    )
    (tmp_path / "test_inner.py").write_text(_source(*test_parts))
    return tmp_path


_SWALLOW = f"""
import socket

def swallow(address="{UNROUTABLE}"):
    try:
        socket.create_connection((address, 443), timeout=1)
    except Exception:
        pass  # production-style code that turns every error into a fallback
"""


# -- M2: attribution ---------------------------------------------------------


def test_swallowed_attempts_in_setup_call_and_teardown_fail_exactly_that_phase(tmp_path):
    project = _inner_project(
        tmp_path,
        _SWALLOW,
        """
        import pytest

        @pytest.fixture
        def swallows_in_setup():
            swallow()
            yield

        @pytest.fixture
        def swallows_in_teardown():
            yield
            swallow()

        def test_setup(swallows_in_setup):
            pass

        def test_call():
            swallow()

        def test_teardown(swallows_in_teardown):
            pass

        def test_clean():
            pass
        """,
    )

    code, output = _run_pytest(project, pythonpath=TESTS_DIR)

    assert code == 1, output
    assert "1 failed, 2 passed, 2 errors" in output
    assert output.count("ERROR test_inner.py::test_setup") == 1
    assert output.count("FAILED test_inner.py::test_call") == 1
    assert output.count("ERROR test_inner.py::test_teardown") == 1
    assert output.count("PASSED test_inner.py::test_clean") == 1
    for phase in ("setup", "call", "teardown"):
        assert f"Blocked external network access during test {phase}: {UNROUTABLE}:443." in output
    assert "network guard: session failed" not in output  # each attempt reported once


def test_a_swallowed_attempt_during_module_import_fails_collection(tmp_path):
    project = _inner_project(
        tmp_path,
        _SWALLOW,
        """
        swallow()  # at import time, while pytest collects this module

        def test_never_runs():
            pass
        """,
    )

    code, output = _run_pytest(project, pythonpath=TESTS_DIR)

    assert code != 0, output
    assert "ERROR collecting test_inner.py" in output
    assert f"Blocked external network access while collecting test_inner.py (module import): {UNROUTABLE}:443." in output
    assert "PASSED" not in output
    assert "network guard: session failed" not in output  # reported once, by the collector


def test_a_late_thread_attempt_is_not_blamed_on_the_next_test(tmp_path):
    project = _inner_project(
        tmp_path,
        _SWALLOW,
        """
        import threading

        go = threading.Event()
        done = threading.Event()

        def late_worker():
            go.wait(10)
            swallow()
            done.set()

        def test_a_starts_a_thread():
            threading.Thread(target=late_worker, name="late-worker", daemon=True).start()

        def test_b_innocent():
            go.set()          # the worker's attempt now happens during this test
            assert done.wait(10)
        """,
    )

    code, output = _run_pytest(project, pythonpath=TESTS_DIR)

    assert code == 1, output
    assert "2 passed" in output and "FAILED" not in output
    assert "network guard: session failed" in output
    assert (
        f"{UNROUTABLE}:443: late, from background thread 'late-worker' started by "
        "test_inner.py::test_a_starts_a_thread after that test had finished"
    ) in output
    assert output.count(f"{UNROUTABLE}:443: late") == 1


def test_an_attempt_from_a_thread_no_test_started_fails_the_session(tmp_path):
    project = _inner_project(
        tmp_path,
        _SWALLOW,
        """
        import threading

        go = threading.Event()
        done = threading.Event()

        def orphan_worker():
            go.wait(10)
            swallow()
            done.set()

        # Started at import time: no test owns this thread.
        threading.Thread(target=orphan_worker, name="orphan-worker", daemon=True).start()

        def test_trigger():
            go.set()
            assert done.wait(10)
        """,
    )

    code, output = _run_pytest(project, pythonpath=TESTS_DIR)

    assert code == 1, output
    assert "1 passed" in output and "FAILED" not in output
    assert "background thread 'orphan-worker', which no test started" in output
    assert output.count(f"{UNROUTABLE}:443: from background thread") == 1


def test_an_attempt_in_another_hook_fails_the_session_at_termination(tmp_path):
    project = _inner_project(
        tmp_path,
        "def test_ordinary():\n    pass\n",
        conftest_parts=(
            _SWALLOW,
            """
            def pytest_collection_finish(session):
                swallow()  # outside every test and every collector
            """,
        ),
    )

    code, output = _run_pytest(project, pythonpath=TESTS_DIR)

    assert code == 1, output
    assert "1 passed" in output
    assert "network guard: session failed" in output
    assert f"{UNROUTABLE}:443: outside any test" in output


def test_keyboard_interrupt_is_not_converted_into_a_test_failure(tmp_path):
    project = _inner_project(
        tmp_path,
        _SWALLOW,
        """
        def test_interrupted():
            swallow()
            raise KeyboardInterrupt
        """,
    )

    code, output = _run_pytest(project, pythonpath=TESTS_DIR)

    assert code == 2, output  # pytest's "interrupted" exit status
    assert "KeyboardInterrupt" in output
    assert "Failed: Blocked external network access" not in output
    assert "not reported by that test" in output  # still reported, at session end


def test_expect_blocked_does_not_hide_earlier_unrelated_attempts(tmp_path):
    project = _inner_project(
        tmp_path,
        _SWALLOW,
        """
        import network_guard

        def test_earlier_attempt_survives():
            swallow("192.0.2.1")                  # unexpected, swallowed
            with network_guard.expect_blocked():  # expected, consumed
                swallow("192.0.2.2")
        """,
    )

    code, output = _run_pytest(project, pythonpath=TESTS_DIR)

    assert code == 1, output
    assert "Blocked external network access during test call: 192.0.2.1:443." in output
    assert "192.0.2.2:443" not in output


@pytest.mark.parametrize(
    "marker, message",
    [
        ("@pytest.mark.allow_network", "needs an explicit opt-in variable"),
        ('@pytest.mark.allow_network(opt_in="SOME_OTHER_FLAG")', "names an unregistered opt-in"),
    ],
)
def test_the_marker_must_name_a_registered_opt_in(tmp_path, marker, message):
    project = _inner_project(
        tmp_path,
        f"""
        import pytest

        {marker}
        def test_unconditional():
            pass
        """,
    )

    code, output = _run_pytest(project, pythonpath=TESTS_DIR)

    assert code != 0
    assert message in output


# -- H1: .env never enables a live test; only marker + process env does ------

_H1_PROBE = """
import os

import pytest

import network_guard
import app.core.config  # noqa: F401 - runs load_dotenv() on the temporary .env, as the app does


def test_report_environment():
    print("DOTENV_RUN_LIVE=" + os.environ.get("RUN_LIVE_LLM_TESTS", "<unset>"))
    print("DOTENV_DB_SET=" + str(bool(os.environ.get("TEST_DATABASE_URL"))))
    print("OPTED_IN_LLM=" + str(network_guard.opted_in("RUN_LIVE_LLM_TESTS")))
    print("OPTED_IN_DB=" + str(network_guard.opted_in("TEST_DATABASE_URL")))


@pytest.mark.allow_network(opt_in="RUN_LIVE_LLM_TESTS")
def test_marked_llm():
    print("MARKED_LLM_BLOCKING=" + str(network_guard.is_blocking()))


@pytest.mark.allow_network(opt_in="TEST_DATABASE_URL")
def test_marked_db():
    print("MARKED_DB_BLOCKING=" + str(network_guard.is_blocking()))


def test_unmarked():
    print("UNMARKED_BLOCKING=" + str(network_guard.is_blocking()))
"""

# Reserved, unroutable address and a 1s timeout: even a regressed guard could not
# reach a database with this.
_PROBE_DATABASE_URL = f"postgresql+psycopg2://user:pw@{UNROUTABLE}:5432/x?connect_timeout=1"


@pytest.fixture(scope="module")
def h1_project(tmp_path_factory) -> Path:
    """A copy of the application and the real live tests, beside a .env that opts in.

    load_dotenv() searches upward from the calling module, so the copied
    app/core/config.py finds this project's .env -- never the real backend/.env.
    The real pytest.ini comes along, so imports resolve exactly as in backend/.
    """
    project = tmp_path_factory.mktemp("h1_project")
    shutil.copytree(BACKEND_DIR / "app", project / "app", ignore=shutil.ignore_patterns("__pycache__"))
    shutil.copy2(BACKEND_DIR / "pytest.ini", project / "pytest.ini")
    for relative in ("conftest.py", "network_guard.py", "ai/test_llm.py", "db/test_persistence.py"):
        destination = project / "tests" / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(TESTS_DIR / relative, destination)
    (project / "tests" / "test_guard_probe.py").write_text(_H1_PROBE)
    (project / ".env").write_text(f"RUN_LIVE_LLM_TESTS=1\nTEST_DATABASE_URL={_PROBE_DATABASE_URL}\n")
    return project


@pytest.mark.parametrize("import_mode", ["prepend", "importlib"])
def test_opt_ins_from_dotenv_never_enable_live_tests_or_lift_the_guard(h1_project, import_mode):
    code, output = _run_pytest(
        h1_project,
        f"--import-mode={import_mode}",
        "tests/ai/test_llm.py",
        "tests/db/test_persistence.py::test_supabase_compatible_postgresql_crud",
        "tests/test_guard_probe.py",
    )

    assert code == 0, output
    # The .env really was loaded into the environment...
    assert "DOTENV_RUN_LIVE=1" in output
    assert "DOTENV_DB_SET=True" in output
    # ...and still counts for nothing.
    assert "OPTED_IN_LLM=False" in output and "OPTED_IN_DB=False" in output
    assert "MARKED_LLM_BLOCKING=True" in output
    assert "MARKED_DB_BLOCKING=True" in output
    assert "UNMARKED_BLOCKING=True" in output
    assert "4 passed, 2 skipped" in output
    assert "SKIPPED [1] tests" in output and "test_llm.py" in output
    assert "TEST_DATABASE_URL is not set to a PostgreSQL URL in the process environment" in output


@pytest.mark.parametrize(
    "process_env, expected",
    [
        pytest.param(
            {"RUN_LIVE_LLM_TESTS": "1", "TEST_DATABASE_URL": _PROBE_DATABASE_URL},
            {"MARKED_LLM_BLOCKING": "False", "MARKED_DB_BLOCKING": "False"},
            id="both-opted-in",
        ),
        pytest.param(
            {"RUN_LIVE_LLM_TESTS": "1"},
            {"MARKED_LLM_BLOCKING": "False", "MARKED_DB_BLOCKING": "True"},
            id="only-llm-opted-in",
        ),
        pytest.param(
            {"RUN_LIVE_LLM_TESTS": "true"},
            {"MARKED_LLM_BLOCKING": "True", "MARKED_DB_BLOCKING": "True"},
            id="truthy-but-not-1",
        ),
    ],
)
def test_explicit_process_opt_in_lifts_the_guard_only_for_the_matching_marker(h1_project, process_env, expected):
    """Only the probe runs here -- the real live tests are never selected."""
    code, output = _run_pytest(h1_project, "tests/test_guard_probe.py", extra_env=process_env)

    assert code == 0, output
    for name, value in expected.items():
        assert f"{name}={value}" in output
    assert "UNMARKED_BLOCKING=True" in output  # an opt-in alone never lifts it


# -- Import modes: the guard installs and blocks in every mode ----------------


def test_the_guard_suite_passes_under_importlib_import_mode(tmp_path):
    """Every check in this module, against the real backend/pytest.ini, in importlib mode.

    The suite itself runs in the default mode, so this re-runs the module (minus
    this test, to avoid recursion) and both live tests with --import-mode=importlib.
    Its own --basetemp keeps the nested runs away from this run's temporary files.
    """
    code, output = _run_pytest(
        BACKEND_DIR,
        "--import-mode=importlib",
        f"--basetemp={tmp_path / 'importlib-run'}",
        "-k",
        "not importlib_import_mode",
        "tests/test_network_guard.py",
        "tests/ai/test_llm.py",
        "tests/db/test_persistence.py::test_supabase_compatible_postgresql_crud",
        timeout=600,
    )

    assert code == 0, output[-4000:]
    assert "configfile: pytest.ini" in output
    for check in (
        "test_guard_is_active_for_ordinary_tests",
        "test_raw_socket_connect_is_blocked_with_guidance",  # a deliberate external attempt
        "test_create_connection_is_blocked",
        "test_pghost_is_used_when_no_host_is_given",
        "test_a_late_thread_attempt_is_not_blamed_on_the_next_test",
        "test_loopback_connections_are_permitted[127.0.0.1]",
    ):
        assert f"PASSED tests/test_network_guard.py::{check}" in output, check
    assert "SKIPPED [1] tests" in output and " 2 skipped" in output  # both live tests
    assert " failed" not in output and " error" not in output


def test_importlib_mode_without_the_project_config_aborts_instead_of_running_unguarded(tmp_path):
    """If pytest.ini's pythonpath were ever lost, importlib mode must fail loudly."""
    empty_config = tmp_path / "empty.ini"
    empty_config.write_text("[pytest]\n")

    code, output = _run_pytest(
        BACKEND_DIR,
        "--import-mode=importlib",
        "-c",
        str(empty_config),
        "--rootdir",
        str(BACKEND_DIR),
        "tests/test_network_guard.py::test_guard_is_active_for_ordinary_tests",
    )

    assert code != 0
    assert "ImportError while loading conftest" in output
    assert "No module named 'network_guard'" in output
    assert "passed" not in output

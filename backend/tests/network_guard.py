"""Test-suite guard against accidental calls to external services.

Installed for every test run by tests/conftest.py. While it is active, any attempt
to reach a host other than this machine -- Gemini, Supabase Auth/Storage/Postgres,
anything -- raises ExternalNetworkBlocked instead of leaving the process. Loopback
(127.0.0.0/8, ::1, localhost) and Unix-socket connections stay open for local test
servers and the asyncio event loop.

Every blocked attempt is recorded and reported exactly once, even when the code
that made it caught and swallowed the exception:
  * during a test's setup/call/teardown -- that phase fails;
  * while a module is imported for collection -- that collector errors;
  * anywhere else (other hooks, threads no running test owns, threads that outlive
    the test that started them) -- the session fails, with a summary section.
Threads are stamped with the test that started them, so a late attempt from a
finished test's thread is never blamed on whichever test happens to be running.

Live tests: the only way through is a test marked

    @pytest.mark.allow_network(opt_in="RUN_LIVE_LLM_TESTS")

in a run whose *process environment* carries a valid opt-in (see OPT_IN_RULES).
The opt-ins are captured when the guard is installed, before collection imports
the application -- and so before app.core.config runs load_dotenv(). A value in
backend/.env therefore never counts. Live tests read the same snapshot through
opted_in() / opt_in_value() for their skip conditions.

Layers, because no single interception point covers every client:
  * socket.socket.connect / connect_ex and socket.create_connection
    -- requests, httpx (and so the google-genai SDK), urllib
  * socket.getaddrinfo / gethostbyname / gethostbyname_ex, and reverse lookups
    gethostbyaddr / getnameinfo -- no DNS query for an external name leaves either
  * asyncio sock_connect on both event-loop families
    -- the Windows proactor loop connects without socket.socket.connect
  * psycopg2.connect -- libpq opens its own connections in C, invisible to the
    socket layer, so its effective host/hostaddr (explicit or PGHOST/PGHOSTADDR)
    is checked, and service-based connections (service=, PGSERVICE) are refused

Known limits: this is Python-level monkeypatching. Code that drives the C layer
directly (the _socket module, _thread.start_new_thread, other C network clients --
none are used in this project) is not intercepted, nor are UDP sendto,
subprocesses, or attempts after the session has finished.

Importing it: backend/pytest.ini puts backend/tests on sys.path (pythonpath =
. tests) before any conftest loads, so `import network_guard` works in both the
default and `--import-mode=importlib` modes. Without that config, importlib mode
fails to import tests/conftest.py and aborts -- it never runs unguarded.
"""

from __future__ import annotations

import asyncio.proactor_events
import asyncio.selector_events
import ipaddress
import itertools
import os
import socket
import sys
import threading
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Callable, Iterator

import pytest

MARKER = "allow_network"
_LOOPBACK_NAMES = {"localhost", "localhost.", "ip6-localhost", "ip6-loopback"}

# Every live-test opt-in, with the exact value that counts. A marker may only name
# one of these, and anything else -- "true", "yes", a blank -- is not an opt-in.
OPT_IN_RULES: dict[str, tuple[str, Callable[[str], bool]]] = {
    "RUN_LIVE_LLM_TESTS": ("exactly 1", lambda value: value == "1"),
    "TEST_DATABASE_URL": ("a postgresql URL", lambda value: value.startswith("postgresql")),
}

GUIDANCE = (
    "Tests must not reach external services such as Gemini or Supabase: mock the "
    "provider or client instead. A deliberate live integration test must be marked "
    f'@pytest.mark.{MARKER}(opt_in="RUN_LIVE_LLM_TESTS") and run with that variable '
    "set in the process environment, e.g. RUN_LIVE_LLM_TESTS=1. Values in "
    "backend/.env and real credentials in the environment do not lift this guard."
)

_THREAD_ORIGIN = "_network_guard_origin"  # (run id, nodeid) of the test that started a thread
_THREAD_EXPECT = "_network_guard_expect"  # expect_blocked() token inherited by a thread


class ExternalNetworkBlocked(RuntimeError):
    """Raised in place of an outbound connection the test run does not allow.

    A RuntimeError rather than an OSError, so client libraries do not mistake it
    for a transient network failure and retry it.
    """


@dataclass
class _Attempt:
    target: str
    detail: str  # where it came from, for the report
    run_id: int | None = None  # the test run it is attributed to
    phase: str | None = None  # setup / call / teardown / between phases
    collector: str | None = None  # the collector being collected when it happened
    expect_token: int | None = None  # made on purpose inside expect_blocked()


class _State:
    def __init__(self) -> None:
        self.installed = False
        self.lifted_by: str | None = None  # opt-in variable while a live test runs
        self.lock = threading.Lock()
        self.attempts: list[_Attempt] = []
        self.stage = "startup"
        self.current_run: tuple[int, str] | None = None  # (run id, nodeid)
        self.current_phase: str | None = None
        self.collecting: list[str] = []
        self.opt_ins: dict[str, str] = {}
        self.opt_ins_refused_reason: str | None = None


_state = _State()
_local = threading.local()
_run_ids = itertools.count(1)
_expect_tokens = itertools.count(1)
_originals: dict[str, object] = {}


# ---------------------------------------------------------------------------
# Live-test opt-ins: one snapshot of the real process environment
# ---------------------------------------------------------------------------


def capture_opt_ins(environ=None) -> None:
    """Snapshot the opt-in variables from the process environment.

    Called once at install, before collection imports the application. If the
    application's configuration (which calls load_dotenv) is somehow already
    imported, os.environ may already hold values from backend/.env, so every
    opt-in is refused for this run rather than trusted.
    """
    source = os.environ if environ is None else environ
    _state.opt_ins = {}
    _state.opt_ins_refused_reason = None
    if "app.core.config" in sys.modules:
        _state.opt_ins_refused_reason = (
            "app.core.config was imported before the guard captured the opt-ins, so the "
            "environment may contain values loaded from backend/.env"
        )
        return
    _state.opt_ins = {name: source[name] for name in OPT_IN_RULES if name in source}


def opt_in_value(name: str) -> str | None:
    """The captured opt-in value for a registered variable, if it is a valid opt-in."""
    if name not in OPT_IN_RULES:
        raise KeyError(f"{name} is not a registered live-test opt-in: {sorted(OPT_IN_RULES)}")
    value = _state.opt_ins.get(name, "").strip()
    _, accepts = OPT_IN_RULES[name]
    return value if value and accepts(value) else None


def opted_in(name: str) -> bool:
    """Whether the process environment explicitly opted in to this live test."""
    return opt_in_value(name) is not None


# ---------------------------------------------------------------------------
# Decisions
# ---------------------------------------------------------------------------


def is_loopback_host(host) -> bool:
    """Whether a host name or address refers to this machine only."""
    if host is None:
        return True  # getaddrinfo(None, ...) means a local/passive address
    if isinstance(host, bytes):
        host = host.decode("ascii", errors="replace")
    name = str(host).strip().lower().strip("[]")
    if name in _LOOPBACK_NAMES:
        return True
    try:
        address = ipaddress.ip_address(name.split("%", 1)[0])
    except ValueError:
        return False
    if address.version == 6 and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    return address.is_loopback


def is_allowed_address(address) -> bool:
    """Whether a socket address (as passed to connect) stays on this machine."""
    if isinstance(address, (str, bytes)):
        return True  # AF_UNIX socket path
    if isinstance(address, tuple) and address:
        return is_loopback_host(address[0])
    return False


def is_blocking() -> bool:
    """Whether external connections are currently refused."""
    return _state.installed and _state.lifted_by is None


# ---------------------------------------------------------------------------
# Recording and attribution
# ---------------------------------------------------------------------------


def _attribute(target: str) -> _Attempt:
    """Describe who made an attempt, without ever guessing at another test."""
    thread = threading.current_thread()
    with _state.lock:
        run, phase, stage = _state.current_run, _state.current_phase, _state.stage
        collector = _state.collecting[-1] if _state.collecting else None

    if thread is threading.main_thread():
        token = getattr(_local, "expect_token", None)
        if run is not None:
            return _Attempt(target, f"in test {phase or 'between phases'}", run[0], phase or "between phases", None, token)
        if collector is not None:
            return _Attempt(target, f"while collecting {collector or '<session>'} (module import)", collector=collector, expect_token=token)
        return _Attempt(target, f"outside any test ({stage})", expect_token=token)

    token = getattr(thread, _THREAD_EXPECT, None)
    origin = getattr(thread, _THREAD_ORIGIN, None)
    if origin is not None and run is not None and origin[0] == run[0]:
        return _Attempt(target, f"from background thread {thread.name!r} of this test", run[0], phase or "between phases", None, token)
    if origin is not None:
        return _Attempt(
            target,
            f"late, from background thread {thread.name!r} started by {origin[1]} "
            "after that test had finished",
            expect_token=token,
        )
    return _Attempt(target, f"from background thread {thread.name!r}, which no test started ({stage})", expect_token=token)


def _refuse(target: str) -> None:
    attempt = _attribute(target)
    with _state.lock:
        _state.attempts.append(attempt)
    raise ExternalNetworkBlocked(f"Blocked external network access to {target}. {GUIDANCE}")


def _take(predicate: Callable[[_Attempt], bool]) -> list[_Attempt]:
    """Remove and return the matching attempts; each attempt is reported once."""
    with _state.lock:
        taken = [attempt for attempt in _state.attempts if predicate(attempt)]
        _state.attempts = [attempt for attempt in _state.attempts if not predicate(attempt)]
    return taken


def _failure_message(where: str, attempts: list[_Attempt]) -> str:
    targets = ", ".join(dict.fromkeys(attempt.target for attempt in attempts))
    lines = [f"Blocked external network access {where}: {targets}."]
    lines += [f"  - {attempt.target}: {attempt.detail}" for attempt in attempts]
    lines.append(GUIDANCE)
    return "\n".join(lines)


def _describe(address) -> str:
    if isinstance(address, tuple) and len(address) >= 2:
        return f"{address[0]}:{address[1]}"
    return repr(address)


def _check_address(address) -> None:
    if is_blocking() and not is_allowed_address(address):
        _refuse(_describe(address))


def _check_host(host, port=None) -> None:
    if is_blocking() and not is_loopback_host(host):
        _refuse(f"{host}:{port}" if port is not None else str(host))


# ---------------------------------------------------------------------------
# Interception
# ---------------------------------------------------------------------------


def _guarded_connect(self, address):
    _check_address(address)
    return _originals["connect"](self, address)


def _guarded_connect_ex(self, address):
    _check_address(address)
    return _originals["connect_ex"](self, address)


def _guarded_create_connection(address, *args, **kwargs):
    _check_address(address)
    return _originals["create_connection"](address, *args, **kwargs)


def _guarded_getaddrinfo(host, port, *args, **kwargs):
    _check_host(host, port)
    return _originals["getaddrinfo"](host, port, *args, **kwargs)


def _guarded_gethostbyname(host):
    _check_host(host)
    return _originals["gethostbyname"](host)


def _guarded_gethostbyname_ex(host):
    _check_host(host)
    return _originals["gethostbyname_ex"](host)


def _guarded_gethostbyaddr(host):
    _check_host(host)
    return _originals["gethostbyaddr"](host)


def _guarded_getnameinfo(sockaddr, flags):
    _check_address(sockaddr)
    return _originals["getnameinfo"](sockaddr, flags)


def _make_guarded_sock_connect(original):
    async def sock_connect(self, sock, address):
        _check_address(address)
        return await original(self, sock, address)

    return sock_connect


def _guarded_thread_start(self, *args, **kwargs):
    """Stamp a thread with the test (and expect_blocked block) that started it."""
    if not hasattr(self, _THREAD_ORIGIN):
        parent = threading.current_thread()
        if parent is threading.main_thread():
            with _state.lock:
                origin = _state.current_run
            token = getattr(_local, "expect_token", None)
        else:
            origin = getattr(parent, _THREAD_ORIGIN, None)
            token = getattr(parent, _THREAD_EXPECT, None)
        setattr(self, _THREAD_ORIGIN, origin)
        setattr(self, _THREAD_EXPECT, token)
    return _originals["thread.start"](self, *args, **kwargs)


def _postgres_refusals(dsn, kwargs) -> list[str]:
    """Where libpq would actually connect, for every target that is not local.

    libpq fills any parameter not given explicitly from its environment, so the
    effective host is host= or PGHOST, and the effective hostaddr (which, when
    present, is the address actually dialled) is hostaddr= or PGHOSTADDR. A
    service (service= or PGSERVICE) is resolved from pg_service.conf, which this
    guard cannot inspect, so any service-based connection is refused.
    """
    params: dict[str, object] = {}
    if dsn:
        try:
            from psycopg2.extensions import parse_dsn

            params.update(parse_dsn(dsn))
        except Exception:  # noqa: BLE001 - psycopg2 rejects a malformed DSN before connecting
            pass
    params.update({key: value for key, value in kwargs.items() if value is not None})

    refusals: list[str] = []
    service = params.get("service")
    if service:
        refusals.append(f"PostgreSQL service {service!r} (service= keyword)")
    elif os.environ.get("PGSERVICE"):
        refusals.append(f"PostgreSQL service {os.environ['PGSERVICE']!r} (from PGSERVICE)")

    for keyword, variable in (("host", "PGHOST"), ("hostaddr", "PGHOSTADDR")):
        explicit = str(params.get(keyword) or "").strip()
        value, source = (explicit, f"{keyword}=") if explicit else (os.environ.get(variable, "").strip(), variable)
        for part in value.split(","):
            part = part.strip()
            if not part or part.startswith(("/", "@")):  # default, or a Unix socket
                continue
            if not is_loopback_host(part):
                refusals.append(f"PostgreSQL {keyword} {part} (from {source})")
    return refusals


def _guarded_psycopg2_connect(dsn=None, connection_factory=None, cursor_factory=None, **kwargs):
    if is_blocking():
        refusals = _postgres_refusals(dsn, kwargs)
        if refusals:
            _refuse(refusals[0])
    return _originals["psycopg2.connect"](
        dsn, connection_factory=connection_factory, cursor_factory=cursor_factory, **kwargs
    )


# (owner, attribute, original value, whether the owner defined it itself)
_patched: list[tuple[object, str, object, bool]] = []


def _patch(key: str, owner, attribute: str, replacement) -> None:
    original = getattr(owner, attribute)
    own = attribute in vars(owner)
    _originals[key] = original
    _patched.append((owner, attribute, original, own))
    setattr(owner, attribute, replacement)


def _install_patches() -> None:
    _patch("connect", socket.socket, "connect", _guarded_connect)
    _patch("connect_ex", socket.socket, "connect_ex", _guarded_connect_ex)
    _patch("create_connection", socket, "create_connection", _guarded_create_connection)
    _patch("getaddrinfo", socket, "getaddrinfo", _guarded_getaddrinfo)
    _patch("gethostbyname", socket, "gethostbyname", _guarded_gethostbyname)
    _patch("gethostbyname_ex", socket, "gethostbyname_ex", _guarded_gethostbyname_ex)
    _patch("gethostbyaddr", socket, "gethostbyaddr", _guarded_gethostbyaddr)
    _patch("getnameinfo", socket, "getnameinfo", _guarded_getnameinfo)
    for key, loop_class in (
        ("selector.sock_connect", asyncio.selector_events.BaseSelectorEventLoop),
        ("proactor.sock_connect", asyncio.proactor_events.BaseProactorEventLoop),
    ):
        _patch(key, loop_class, "sock_connect", _make_guarded_sock_connect(loop_class.sock_connect))
    _patch("thread.start", threading.Thread, "start", _guarded_thread_start)
    try:
        import psycopg2
    except ImportError:
        return
    _patch("psycopg2.connect", psycopg2, "connect", _guarded_psycopg2_connect)


def _restore_patches() -> None:
    """Put every patched attribute back exactly as it was, in reverse order."""
    while _patched:
        owner, attribute, original, own = _patched.pop()
        if own:
            setattr(owner, attribute, original)
        else:
            delattr(owner, attribute)  # it was inherited; let inheritance resolve it again
    _originals.clear()


# ---------------------------------------------------------------------------
# Helper for the guard's own tests
# ---------------------------------------------------------------------------


@contextmanager
def expect_blocked() -> Iterator[list[str]]:
    """Consume only the attempts made inside this block, on purpose.

    Attempts from this thread -- or from threads it starts -- while the block is
    open are tagged with the block's token and removed when it exits; nothing
    recorded before the block, or by unrelated threads, is touched. Fails if
    nothing was blocked inside it.
    """
    token = next(_expect_tokens)
    previous = getattr(_local, "expect_token", None)
    _local.expect_token = token
    blocked: list[str] = []
    try:
        yield blocked
    finally:
        _local.expect_token = previous
        blocked.extend(attempt.target for attempt in _take(lambda a: a.expect_token == token))
    if not blocked:
        pytest.fail("expected an external connection to be blocked, but none was attempted")


# ---------------------------------------------------------------------------
# pytest integration
# ---------------------------------------------------------------------------

_PASS_THROUGH = (KeyboardInterrupt, SystemExit, pytest.exit.Exception)


def _opt_in_variable(item) -> str | None:
    """The opt-in variable that lifts the guard for this test, if it opted in."""
    marker = item.get_closest_marker(MARKER)
    if marker is None:
        return None
    variable = marker.kwargs.get("opt_in")
    return variable if variable in OPT_IN_RULES and opted_in(variable) else None


def _not_expected(attempt: _Attempt) -> bool:
    return attempt.expect_token is None


class _Plugin:
    def __init__(self) -> None:
        self.session_report: str | None = None

    # -- tests -------------------------------------------------------------

    @pytest.hookimpl(wrapper=True)
    def pytest_runtest_protocol(self, item, nextitem):
        run_id = next(_run_ids)
        with _state.lock:
            _state.current_run = (run_id, item.nodeid)
            _state.stage = "between tests"
        _state.lifted_by = _opt_in_variable(item)
        try:
            return (yield)
        finally:
            _state.lifted_by = None
            with _state.lock:
                _state.current_run = None
            # Anything still attributed to this test (e.g. the run was interrupted)
            # is handed to the session report rather than lost.
            for attempt in _take(lambda a: a.run_id == run_id and _not_expected(a)):
                attempt.run_id = None
                attempt.detail += f" (in {item.nodeid}; not reported by that test)"
                with _state.lock:
                    _state.attempts.append(attempt)

    def _phase(self, phase: str, final: bool):
        """Run one test phase and fail it for any blocked attempt it made.

        The check runs whether or not the phase raised, so a swallowed attempt
        cannot let the test pass. KeyboardInterrupt, SystemExit and pytest.exit
        pass straight through; their attempts are reported at session end.
        """
        with _state.lock:
            run_id = _state.current_run[0] if _state.current_run else None
            _state.current_phase = phase

        def mine(attempt: _Attempt) -> bool:
            return attempt.run_id == run_id and _not_expected(attempt) and (final or attempt.phase == phase)

        try:
            result = yield
        except _PASS_THROUGH:
            raise
        except BaseException:
            attempts = _take(mine)
            if attempts:
                pytest.fail(_failure_message(f"during test {phase}", attempts), pytrace=False)
            raise
        finally:
            with _state.lock:
                _state.current_phase = None
        attempts = _take(mine)
        if attempts:
            pytest.fail(_failure_message(f"during test {phase}", attempts), pytrace=False)
        return result

    @pytest.hookimpl(wrapper=True)
    def pytest_runtest_setup(self, item):
        return (yield from self._phase("setup", final=False))

    @pytest.hookimpl(wrapper=True)
    def pytest_runtest_call(self, item):
        return (yield from self._phase("call", final=False))

    @pytest.hookimpl(wrapper=True)
    def pytest_runtest_teardown(self, item, nextitem):
        # Last phase: also takes attempts this test's threads made between phases.
        return (yield from self._phase("teardown", final=True))

    # -- collection ----------------------------------------------------------

    @pytest.hookimpl(wrapper=True)
    def pytest_collection(self, session):
        with _state.lock:
            _state.stage = "collection"
        try:
            return (yield)
        finally:
            with _state.lock:
                _state.stage = "after collection"

    @pytest.hookimpl(wrapper=True)
    def pytest_make_collect_report(self, collector):
        nodeid = collector.nodeid
        with _state.lock:
            _state.collecting.append(nodeid)
        try:
            report = yield
        finally:
            with _state.lock:
                _state.collecting.pop()
        attempts = _take(lambda a: a.collector == nodeid and _not_expected(a))
        if attempts:
            message = _failure_message(f"while collecting {nodeid or '<session>'} (module import)", attempts)
            if report.passed:
                # A swallowed attempt at import time: turn it into a collection error.
                report.outcome = "failed"
                report.longrepr = message
                report.result = []
            else:
                report.sections.append(("network guard", message))
        return report

    def pytest_collection_modifyitems(self, items):
        for item in items:
            marker = item.get_closest_marker(MARKER)
            if marker is None:
                continue
            variable = marker.kwargs.get("opt_in")
            if not variable:
                raise pytest.UsageError(
                    f"{item.nodeid}: @pytest.mark.{MARKER} needs an explicit opt-in "
                    f'variable, e.g. @pytest.mark.{MARKER}(opt_in="RUN_LIVE_LLM_TESTS")'
                )
            if variable not in OPT_IN_RULES:
                raise pytest.UsageError(
                    f"{item.nodeid}: @pytest.mark.{MARKER}(opt_in={variable!r}) names an "
                    f"unregistered opt-in; register it in OPT_IN_RULES ({sorted(OPT_IN_RULES)})"
                )

    @pytest.hookimpl(wrapper=True)
    def pytest_runtestloop(self, session):
        with _state.lock:
            _state.stage = "between tests"
        try:
            return (yield)
        finally:
            with _state.lock:
                _state.stage = "after the last test"

    # -- session end -----------------------------------------------------------

    @pytest.hookimpl(tryfirst=True)
    def pytest_sessionfinish(self, session, exitstatus):
        with _state.lock:
            _state.stage = "session finish"
        leftover = _take(_not_expected)
        if not leftover:
            return
        self.session_report = _failure_message("outside any test", leftover)
        if int(session.exitstatus) in (int(pytest.ExitCode.OK), int(pytest.ExitCode.NO_TESTS_COLLECTED)):
            session.exitstatus = pytest.ExitCode.TESTS_FAILED

    def pytest_terminal_summary(self, terminalreporter):
        if self.session_report:
            terminalreporter.section("network guard: session failed", sep="=", red=True, bold=True)
            for line in self.session_report.splitlines():
                terminalreporter.line(line, red=True)

    def pytest_unconfigure(self, config):
        _restore_patches()
        _state.installed = False


def install(config) -> None:
    """Activate the guard for this pytest run. Called from tests/conftest.py."""
    if _state.installed:
        return
    capture_opt_ins()
    config.addinivalue_line(
        "markers",
        f"{MARKER}(opt_in): lift the external-network guard for a live integration "
        "test, only while that opt-in is set in the process environment (e.g. "
        f'@pytest.mark.{MARKER}(opt_in="RUN_LIVE_LLM_TESTS") with RUN_LIVE_LLM_TESTS=1).',
    )
    _install_patches()
    _state.installed = True
    config.pluginmanager.register(_Plugin(), "network-guard")

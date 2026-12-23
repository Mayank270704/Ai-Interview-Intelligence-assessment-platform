"""Minimal in-process rate limiting for the authentication endpoints.

Deliberately dependency-free and in-process: it blunts credential-stuffing and
signup-abuse bursts against a single API worker. It is NOT a distributed
limiter -- each worker or replica keeps its own counters, so a production
deployment should also rate-limit at the edge (load balancer / WAF / API
gateway). The client is identified by client_key(): the socket address, or behind a
reverse proxy the X-Forwarded-For entry TRUSTED_PROXY_HOPS places from the right
-- the address the nearest trusted proxy saw. Entries further left are whatever
the visitor sent and are never used, so a faked header cannot buy a fresh limit.
This does not depend on uvicorn's --proxy-headers/FORWARDED_ALLOW_IPS handling,
which with FORWARDED_ALLOW_IPS=* takes the leftmost, visitor-supplied entry.
"""

from __future__ import annotations

import ipaddress
import threading
import time

from fastapi import HTTPException, Request

from app.core import config


class RateLimiter:
    """Sliding-window request counter keyed by client identity."""

    def __init__(self, max_requests: int, window_seconds: float):
        self._max_requests = max_requests
        self._window_seconds = window_seconds
        self._hits: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    def check(self, key: str) -> None:
        """Record one attempt for `key`, raising HTTP 429 once the window is full."""
        now = time.monotonic()
        cutoff = now - self._window_seconds

        with self._lock:
            recent = [moment for moment in self._hits.get(key, []) if moment > cutoff]
            if len(recent) >= self._max_requests:
                self._hits[key] = recent
                retry_after = max(1, int(self._window_seconds - (now - recent[0])) + 1)
                raise HTTPException(
                    status_code=429,
                    detail="Too many attempts. Please wait and try again.",
                    headers={"Retry-After": str(retry_after)},
                )

            recent.append(now)
            self._hits[key] = recent
            self._prune(cutoff)

    def _prune(self, cutoff: float) -> None:
        """Drop keys whose whole window has expired so memory stays bounded."""
        expired = [key for key, moments in self._hits.items() if not moments or moments[-1] <= cutoff]
        for key in expired:
            del self._hits[key]

    def reset(self) -> None:
        """Clear all counters (used by tests)."""
        with self._lock:
            self._hits.clear()


def forwarded_for(request: Request) -> list[str]:
    """The X-Forwarded-For entries, left to right, across repeated headers."""
    entries: list[str] = []
    for value in request.headers.getlist("x-forwarded-for"):
        entries.extend(part.strip() for part in value.split(",") if part.strip())
    return entries


def _is_ip(value: str) -> bool:
    try:
        ipaddress.ip_address(value)
    except ValueError:
        return False
    return True


def client_key(request: Request) -> str:
    """Identify the caller for per-visitor limits.

    With TRUSTED_PROXY_HOPS = n > 0, the caller is the n-th X-Forwarded-For entry
    from the right: the address the outermost trusted proxy received the request
    from. If that entry is missing or not an IP address, the request did not come
    through the expected proxies, and the socket peer is used instead -- never an
    entry the visitor could have written.
    """
    return client_identity(request)[0]


def client_identity(request: Request) -> tuple[str, bool]:
    """(key, distinct): the caller's key, and whether it can be relied on to be theirs alone.

    It cannot when the request arrived through a proxy this API was not told about
    (TRUSTED_PROXY_HOPS = 0 but an X-Forwarded-For header is present): the socket
    peer is then the proxy, shared by every visitor. Limits keyed on the visitor
    alone must not apply to such a key, or all visitors would share one limit.
    """
    hops = config.TRUSTED_PROXY_HOPS
    client = request.client
    peer = client.host if client else "unknown"
    if hops > 0:
        entries = forwarded_for(request)
        if len(entries) >= hops and _is_ip(entries[-hops]):
            return entries[-hops], True
        return peer, True
    return peer, not forwarded_for(request)

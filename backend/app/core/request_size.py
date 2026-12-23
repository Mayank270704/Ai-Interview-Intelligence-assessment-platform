"""Refuse request bodies larger than the route can use, before they are read in full.

Starlette parses a whole multipart form (spooling it to disk) before an endpoint
sees the file, so the per-file checks in the upload endpoints come too late to
stop a huge body. This middleware counts the body as it arrives: a declared
Content-Length over the limit is refused at once, and a body that turns out
larger than its limit (sent without, or with a false, Content-Length) is cut off
and answered with 413 instead of whatever the route would have said.
"""

from __future__ import annotations

import json
from collections.abc import Callable

from app.core.input_limits import FORM_OVERHEAD_BYTES, MAX_JSON_REQUEST_BYTES

Limits = Callable[[str], int]


def _megabytes(size: int) -> str:
    return f"{size / (1024 * 1024):.0f} MB" if size >= 1024 * 1024 else f"{size // 1024} KB"


class _BodyTooLarge(Exception):
    pass


class RequestSizeLimitMiddleware:
    """ASGI middleware: limit_for(path) is the most body bytes a request to path may send."""

    def __init__(self, app, limit_for: Limits) -> None:
        self.app = app
        self.limit_for = limit_for

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        limit = self.limit_for(scope.get("path", ""))
        declared = dict(scope.get("headers") or []).get(b"content-length")
        if declared is not None and declared.isdigit() and int(declared) > limit:
            await self._refuse(send, limit)
            return

        received = 0
        too_large = False
        started = False

        async def counting_receive():
            nonlocal received, too_large
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    too_large = True
                    raise _BodyTooLarge()
            return message

        async def guarded_send(message):
            nonlocal started
            # The route may turn the interrupted read into its own error; the
            # reason it failed is the size, so that is what the caller is told.
            if too_large:
                return
            started = started or message["type"] == "http.response.start"
            await send(message)

        try:
            await self.app(scope, counting_receive, guarded_send)
        except _BodyTooLarge:
            pass
        if too_large and not started:
            await self._refuse(send, limit)

    @staticmethod
    async def _refuse(send, limit: int) -> None:
        body = json.dumps(
            {"detail": f"This request is too large: the limit is {_megabytes(limit)}.", "code": "input_limit"}
        ).encode()
        await send(
            {
                "type": "http.response.start",
                "status": 413,
                "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())],
            }
        )
        await send({"type": "http.response.body", "body": body})


def upload_limits(file_limits: dict[str, int]) -> Limits:
    """A limit_for function: routes ending in a file_limits key take that file size plus
    FORM_OVERHEAD_BYTES; every other route MAX_JSON_REQUEST_BYTES."""

    def limit_for(path: str) -> int:
        for suffix, file_limit in file_limits.items():
            if path.rstrip("/").endswith(suffix):
                return file_limit + FORM_OVERHEAD_BYTES
        return MAX_JSON_REQUEST_BYTES

    return limit_for

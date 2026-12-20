"""Local API security: Host/Origin validation and body limits.

Threat model: the API listens on loopback only, but any website open in the
user's browser could try to reach it. Host validation blocks DNS rebinding and
Origin/Sec-Fetch-Site checks block cross-site requests: browsers set Origin
themselves, so a web page cannot pose as the dashboard or the extension. The
extension is recognised by its fixed origin (chrome-extension://<id>), so it
connects automatically with no pairing step. Processes on the same machine are
trusted, as with any local desktop app.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Literal

from fastapi import Request

from .config import Settings
from .errors import AppError, error_body

DASHBOARD_CSP = (
    b"default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; "
    b"object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
)


class SecurityMiddleware:
    """Pure ASGI middleware: Host check, Origin check, request-size limit."""

    def __init__(self, app, settings: Settings) -> None:
        self.app = app
        self.settings = settings
        self.allowed_origins = settings.dashboard_origins | settings.extension_origins

    async def _reject(self, send, status: int, code: str, message: str) -> None:
        body = json.dumps(error_body(code, message)).encode()
        await send(
            {
                "type": "http.response.start",
                "status": status,
                "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())],
            }
        )
        await send({"type": "http.response.body", "body": body})

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope["headers"]}

        if headers.get("host", "") not in self.settings.allowed_hosts:
            return await self._reject(send, 400, "invalid_host", "Requests must target the local API host.")

        origin = headers.get("origin")
        if origin is not None and origin not in self.allowed_origins:
            return await self._reject(send, 403, "origin_not_allowed", "This origin may not call the local API.")
        if origin is None and headers.get("sec-fetch-site") in {"cross-site", "same-site"}:
            return await self._reject(send, 403, "origin_not_allowed", "Cross-site requests are not allowed.")

        limit = self.settings.max_body_bytes
        declared = headers.get("content-length")
        if declared is not None and declared.isdigit() and int(declared) > limit:
            return await self._reject(send, 413, "payload_too_large", f"Request body exceeds {limit} bytes.")

        received = 0

        async def limited_receive():
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    raise AppError(413, "payload_too_large", f"Request body exceeds {limit} bytes.")
            return message

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                extra = [(b"x-content-type-options", b"nosniff"), (b"referrer-policy", b"no-referrer")]
                if not scope["path"].startswith("/api/"):
                    extra.append((b"content-security-policy", DASHBOARD_CSP))
                message = {**message, "headers": list(message.get("headers", [])) + extra}
            await send(message)

        try:
            await self.app(scope, limited_receive, send_with_headers)
        except AppError as exc:  # body grew past the limit while streaming
            await self._reject(send, exc.status, exc.code, exc.message)


@dataclass(frozen=True)
class Caller:
    kind: Literal["dashboard", "extension"]


def get_caller(request: Request) -> Caller:
    """Extension if the request comes from a configured extension origin, else dashboard.

    The middleware has already rejected every other origin and cross-site requests.
    """
    settings: Settings = request.app.state.settings
    if request.headers.get("origin") in settings.extension_origins:
        return Caller("extension")
    return Caller("dashboard")


def require_extension(request: Request) -> Caller:
    caller = get_caller(request)
    if caller.kind != "extension":
        raise AppError(403, "extension_only", "This action is only available to the ScoutScrape extension.")
    return caller


def require_dashboard(request: Request) -> Caller:
    caller = get_caller(request)
    if caller.kind != "dashboard":
        raise AppError(403, "dashboard_only", "This action is only available in the dashboard.")
    return caller

"""Local API security: Host/Origin validation, body limits, pairing and bearer tokens.

Threat model: the API listens on loopback only, but any website open in the
user's browser could try to reach it. Host validation blocks DNS rebinding,
Origin/Sec-Fetch-Site checks block cross-site requests, and extension calls
require a bearer token obtained with a single-use pairing code shown in the
dashboard. Tokens and codes are never logged; only a SHA-256 hash is stored.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import time
from dataclasses import dataclass
from threading import Lock
from typing import Literal

from fastapi import Request

from .config import Settings
from .errors import AppError, error_body

PAIRING_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"  # no 0/O/1/I/L
TOKEN_HASH_KEY = "extension_token_hash"
PAIRED_AT_KEY = "extension_paired_at"
MAX_PAIR_ATTEMPTS = 5
DASHBOARD_CSP = (
    b"default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; "
    b"object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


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


class PairingCodes:
    """In-memory, single-use, short-lived pairing codes."""

    def __init__(self, ttl_seconds: int) -> None:
        self.ttl = ttl_seconds
        self._code: str | None = None
        self._expires = 0.0
        self._attempts = 0
        self._lock = Lock()

    def issue(self) -> tuple[str, float]:
        with self._lock:
            self._code = "".join(secrets.choice(PAIRING_ALPHABET) for _ in range(8))
            self._expires = time.time() + self.ttl
            self._attempts = 0
            return self._code, self._expires

    def consume(self, code: str) -> bool:
        with self._lock:
            if self._code is None or time.time() > self._expires:
                self._code = None
                return False
            normalized = code.strip().upper().replace("-", "").replace(" ", "")
            if hmac.compare_digest(normalized, self._code):
                self._code = None
                return True
            self._attempts += 1
            if self._attempts >= MAX_PAIR_ATTEMPTS:
                self._code = None
            return False


@dataclass(frozen=True)
class Caller:
    kind: Literal["dashboard", "extension"]


def bearer_token(request: Request) -> str | None:
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip() or None
    return None


def token_is_valid(request: Request, token: str | None) -> bool:
    if not token:
        return False
    stored = request.app.state.token_hash_cache()
    return stored is not None and hmac.compare_digest(hash_token(token), stored)


def get_caller(request: Request) -> Caller:
    """Dashboard (allowed origin / same-origin) or extension (must carry a valid token)."""
    settings: Settings = request.app.state.settings
    origin = request.headers.get("origin")
    token = bearer_token(request)
    if origin in settings.extension_origins or token is not None:
        if not token_is_valid(request, token):
            raise AppError(401, "unauthorized", "Pair the extension with the dashboard first.")
        return Caller("extension")
    return Caller("dashboard")


def require_extension(request: Request) -> Caller:
    if not token_is_valid(request, bearer_token(request)):
        raise AppError(401, "unauthorized", "A paired extension token is required.")
    return Caller("extension")


def require_dashboard(request: Request) -> Caller:
    caller = get_caller(request)
    if caller.kind != "dashboard":
        raise AppError(403, "dashboard_only", "This action is only available in the dashboard.")
    return caller

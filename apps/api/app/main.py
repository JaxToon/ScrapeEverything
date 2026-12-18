"""FastAPI application factory. Run with `python -m app` (binds 127.0.0.1 only)."""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from .api import projects, runs, system
from .core.config import Settings
from .core.entitlements import make_provider
from .core.errors import install_error_handlers
from .core.security import TOKEN_HASH_KEY, PairingCodes, SecurityMiddleware
from .db import Database, get_setting

log = logging.getLogger("scoutscrape")
DEFAULT_DASHBOARD_DIST = Path(__file__).resolve().parents[2] / "dashboard" / "dist"


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()
    db = Database(settings.db_path)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        version = db.migrate()
        with db.sessions() as s:
            recovered = runs.recover_interrupted_runs(s)
        # Never log tokens or page content; counts and paths only.
        log.info("ScoutScrape API ready (schema v%s, %s interrupted run(s) recovered)", version, recovered)
        yield
        db.dispose()

    # No telemetry in the MVP: disable FastAPI's OpenTelemetry hooks and env-based exporters explicitly.
    no_telemetry = {"tracing": False, "metrics": False, "logs": False, "operation_spans": False, "auto_configure": False}
    app = FastAPI(title="ScoutScrape Local API", version=system.VERSION, lifespan=lifespan, telemetry=no_telemetry)
    app.state.settings = settings
    app.state.db = db
    app.state.entitlements = make_provider(settings.entitlement_provider)
    app.state.pairing = PairingCodes(settings.pairing_code_ttl_seconds)

    def token_hash() -> str | None:
        with db.sessions() as s:
            return get_setting(s, TOKEN_HASH_KEY)

    app.state.token_hash_cache = token_hash

    install_error_handlers(app)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=sorted(settings.dashboard_origins | settings.extension_origins),
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Authorization", "Content-Type"],
        max_age=600,
    )
    app.add_middleware(SecurityMiddleware, settings=settings)  # outermost: runs before CORS

    app.include_router(system.router)
    app.include_router(projects.router)
    app.include_router(runs.router)

    dist = settings.dashboard_dist or DEFAULT_DASHBOARD_DIST
    if (dist / "index.html").exists():
        app.mount("/", StaticFiles(directory=dist, html=True), name="dashboard")
    return app

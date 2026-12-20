"""Health, readiness, entitlements, settings and the extension connection check."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from sqlalchemy import text
from sqlalchemy.orm import Session

from ..core.entitlements import Entitlements
from ..core.security import Caller, get_caller, require_dashboard, require_extension
from .deps import get_db, get_entitlements

VERSION = "0.1.0"
router = APIRouter(prefix="/api")


@router.get("/health")
def health(request: Request) -> dict:
    return {"status": "ok", "version": VERSION, "schema_version": request.app.state.db.schema_version()}


@router.get("/ready")
def ready(db: Session = Depends(get_db)) -> dict:
    db.execute(text("SELECT 1"))
    return {"status": "ready"}


@router.get("/entitlements")
def entitlements(_: Caller = Depends(get_caller), ent: Entitlements = Depends(get_entitlements)) -> dict:
    return ent.as_dict()


@router.get("/settings")
def settings_info(request: Request, _: Caller = Depends(require_dashboard)) -> dict:
    s = request.app.state.settings
    return {
        "version": VERSION,
        "data_dir": str(s.data_dir),
        "db_path": str(s.db_path),
        "schema_version": request.app.state.db.schema_version(),
        "extension_origins": sorted(s.extension_origins),
        "api_url": f"http://127.0.0.1:{s.port}",
    }


@router.get("/extension/whoami")
def whoami(_: Caller = Depends(require_extension)) -> dict:
    """Lets the side panel confirm it is recognised as the ScoutScrape extension."""
    return {"connected": True, "version": VERSION}

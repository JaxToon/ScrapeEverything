"""Health, readiness, entitlements, settings and extension pairing."""

from __future__ import annotations

import secrets
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Request
from sqlalchemy import text
from sqlalchemy.orm import Session

from ..core.entitlements import Entitlements
from ..core.errors import AppError
from ..core.security import (
    PAIRED_AT_KEY,
    TOKEN_HASH_KEY,
    Caller,
    get_caller,
    hash_token,
    require_dashboard,
    require_extension,
)
from ..db import get_setting, set_setting
from ..schemas import PairingCodeOut, PairingStatus, PairRequest, PairResponse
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


@router.post("/pairing/code", response_model=PairingCodeOut)
def create_pairing_code(request: Request, _: Caller = Depends(require_dashboard)) -> PairingCodeOut:
    code, expires = request.app.state.pairing.issue()
    return PairingCodeOut(code=code, expires_at=datetime.fromtimestamp(expires, timezone.utc))


@router.get("/pairing/status", response_model=PairingStatus)
def pairing_status(_: Caller = Depends(get_caller), db: Session = Depends(get_db)) -> PairingStatus:
    paired_at = get_setting(db, PAIRED_AT_KEY)
    return PairingStatus(
        paired=get_setting(db, TOKEN_HASH_KEY) is not None,
        paired_at=datetime.fromisoformat(paired_at) if paired_at else None,
    )


@router.delete("/pairing", status_code=204)
def unpair(_: Caller = Depends(require_dashboard), db: Session = Depends(get_db)) -> None:
    set_setting(db, TOKEN_HASH_KEY, None)
    set_setting(db, PAIRED_AT_KEY, None)
    db.commit()


@router.post("/extension/pair", response_model=PairResponse)
def pair_extension(body: PairRequest, request: Request, db: Session = Depends(get_db)) -> PairResponse:
    if not request.app.state.pairing.consume(body.code):
        raise AppError(400, "invalid_pairing_code", "The pairing code is invalid, used, or expired.")
    token = secrets.token_urlsafe(32)
    set_setting(db, TOKEN_HASH_KEY, hash_token(token))
    set_setting(db, PAIRED_AT_KEY, datetime.now(timezone.utc).isoformat())
    db.commit()
    return PairResponse(token=token)


@router.get("/extension/whoami")
def whoami(_: Caller = Depends(require_extension)) -> dict:
    return {"paired": True}

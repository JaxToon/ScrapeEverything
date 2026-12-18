from __future__ import annotations

from collections.abc import Iterator

from fastapi import Request
from sqlalchemy.orm import Session

from ..core.entitlements import Entitlements


def get_db(request: Request) -> Iterator[Session]:
    with request.app.state.db.sessions() as session:
        yield session


def get_entitlements(request: Request) -> Entitlements:
    return request.app.state.entitlements.get()

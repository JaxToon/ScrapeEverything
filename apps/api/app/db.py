"""SQLite engine, sessions and a minimal versioned migration mechanism."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

from sqlalchemy import Engine, create_engine, event, select, text
from sqlalchemy.orm import Session, sessionmaker

from .models import Base, Setting

SCHEMA_VERSION_KEY = "schema_version"


def _migration_1(engine: Engine) -> None:
    Base.metadata.create_all(engine)


def _migration_2(engine: Engine) -> None:
    """Pairing was removed: drop the stored extension token hash."""
    with engine.begin() as conn:
        conn.execute(text("DELETE FROM settings WHERE key IN ('extension_token_hash', 'extension_paired_at')"))


# Append (version, function) pairs; never edit a released migration.
MIGRATIONS: list[tuple[int, Callable[[Engine], None]]] = [(1, _migration_1), (2, _migration_2)]
LATEST_SCHEMA_VERSION = MIGRATIONS[-1][0]


class Database:
    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        self.engine = create_engine(f"sqlite:///{path}", connect_args={"check_same_thread": False})

        @event.listens_for(self.engine, "connect")
        def _pragmas(dbapi_conn, _record):  # pragma: no cover - trivial
            cur = dbapi_conn.cursor()
            cur.execute("PRAGMA foreign_keys=ON")
            cur.execute("PRAGMA journal_mode=WAL")
            cur.close()

        self.sessions = sessionmaker(self.engine, expire_on_commit=False)

    def migrate(self) -> int:
        Setting.__table__.create(self.engine, checkfirst=True)
        with self.sessions() as s:
            row = s.get(Setting, SCHEMA_VERSION_KEY)
            current = int(row.value) if row else 0
        for version, fn in MIGRATIONS:
            if version > current:
                fn(self.engine)
                with self.sessions.begin() as s:
                    s.merge(Setting(key=SCHEMA_VERSION_KEY, value=str(version)))
                current = version
        return current

    def schema_version(self) -> int:
        with self.sessions() as s:
            row = s.scalar(select(Setting).where(Setting.key == SCHEMA_VERSION_KEY))
            return int(row.value) if row else 0

    def dispose(self) -> None:
        self.engine.dispose()


def get_setting(s: Session, key: str) -> str | None:
    row = s.get(Setting, key)
    return row.value if row else None


def set_setting(s: Session, key: str, value: str | None) -> None:
    row = s.get(Setting, key)
    if value is None:
        if row:
            s.delete(row)
    elif row:
        row.value = value
    else:
        s.add(Setting(key=key, value=value))

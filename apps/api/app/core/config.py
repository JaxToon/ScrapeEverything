"""Local settings. Defaults are safe: loopback only, no external services."""

from __future__ import annotations

import os
from functools import cached_property
from pathlib import Path

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Fixed ID derived from the public `key` in apps/extension/public/manifest.json.
DEFAULT_EXTENSION_ID = "pejnihbedbffjidffjlllgigimhbofmh"
REPO_ROOT = Path(__file__).resolve().parents[4]  # apps/api/app/core/config.py -> repo root


def default_data_dir() -> Path:
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / ".local" / "share")
    return Path(base) / "ScoutScrape"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="SCOUTSCRAPE_", env_file=(REPO_ROOT / ".env", ".env"), extra="ignore")

    host: str = "127.0.0.1"
    port: int = 8765
    data_dir: Path = default_data_dir()
    # Comma-separated extension IDs allowed to call the API (exact CORS origins).
    extension_ids: str = DEFAULT_EXTENSION_ID
    # Extra dashboard origins (the Vite dev server). The API's own origin is always allowed.
    dev_origins: str = "http://127.0.0.1:5173,http://localhost:5173"
    entitlement_provider: str = "development"  # development | free
    dashboard_dist: Path | None = None
    max_body_bytes: int = 2_000_000
    max_batch_records: int = 500
    pairing_code_ttl_seconds: int = 300
    # Extra Host header values to accept (tests use "testserver").
    extra_allowed_hosts: str = ""

    @field_validator("host")
    @classmethod
    def _loopback_only(cls, v: str) -> str:
        if v not in {"127.0.0.1", "localhost", "::1"}:
            raise ValueError("ScoutScrape binds to loopback only (127.0.0.1)")
        return v

    @cached_property
    def db_path(self) -> Path:
        return self.data_dir / "scoutscrape.db"

    @cached_property
    def extension_origins(self) -> set[str]:
        return {f"chrome-extension://{i.strip()}" for i in self.extension_ids.split(",") if i.strip()}

    @cached_property
    def dashboard_origins(self) -> set[str]:
        own = {f"http://127.0.0.1:{self.port}", f"http://localhost:{self.port}"}
        return own | {o.strip() for o in self.dev_origins.split(",") if o.strip()}

    @cached_property
    def allowed_hosts(self) -> set[str]:
        hosts = {f"127.0.0.1:{self.port}", f"localhost:{self.port}"}
        return hosts | {h.strip() for h in self.extra_allowed_hosts.split(",") if h.strip()}

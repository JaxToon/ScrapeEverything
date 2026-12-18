"""Central feature-entitlement interface.

All plan checks go through `Entitlements`. UIs read the same object from
GET /api/entitlements; nothing else should branch on a plan name.
No payment integration exists in the MVP.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Protocol

HARD_MAX_PAGES = 50  # safety cap regardless of plan


@dataclass(frozen=True)
class Entitlements:
    plan: str
    max_saved_projects: int | None  # None = unlimited
    pagination_enabled: bool
    max_pages_per_run: int
    infinite_scroll_enabled: bool  # feature not implemented yet (P1)
    scheduler_enabled: bool  # feature not implemented yet (post-MVP)
    xlsx_export_enabled: bool
    advanced_cleanup_enabled: bool
    run_history_enabled: bool

    def as_dict(self) -> dict:
        return asdict(self)


class EntitlementProvider(Protocol):
    def get(self) -> Entitlements: ...


class DevelopmentEntitlementProvider:
    """Unlocks everything for local development."""

    def get(self) -> Entitlements:
        return Entitlements(
            plan="development",
            max_saved_projects=None,
            pagination_enabled=True,
            max_pages_per_run=HARD_MAX_PAGES,
            infinite_scroll_enabled=True,
            scheduler_enabled=True,
            xlsx_export_enabled=True,
            advanced_cleanup_enabled=True,
            run_history_enabled=True,
        )


class FreePlanEntitlementProvider:
    """Placeholder production provider reflecting the Free-tier hypothesis."""

    def get(self) -> Entitlements:
        return Entitlements(
            plan="free",
            max_saved_projects=3,
            pagination_enabled=False,
            max_pages_per_run=1,
            infinite_scroll_enabled=False,
            scheduler_enabled=False,
            xlsx_export_enabled=False,
            advanced_cleanup_enabled=False,
            run_history_enabled=False,
        )


def make_provider(name: str) -> EntitlementProvider:
    providers = {"development": DevelopmentEntitlementProvider, "free": FreePlanEntitlementProvider}
    if name not in providers:
        raise ValueError(f"Unknown entitlement provider: {name}")
    return providers[name]()

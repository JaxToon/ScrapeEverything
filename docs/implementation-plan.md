# ScoutScrape MVP — Implementation Plan

## Repository findings (start of work)

- Repository contained only `SCOUTSCRAPE_MVP_PRD.md` and `SCOUTSCRAPE_CLAUDE_CODE_HANDOVER.md`; no code, no git repo, no existing conventions to preserve.
- Runtime: Windows 11, Python 3.11.9, Node 24 / npm 12, Chrome 159, cached Playwright Chromium.
- Decision: create the PRD's proposed monorepo layout at the repository root.

## Key engineering decisions

| Topic | Decision | Why |
|---|---|---|
| JS workspace | npm workspaces (`apps/dashboard`, `apps/extension`, `packages/contracts`) | One `npm install`; shared TS contracts resolve normally |
| ORM | SQLAlchemy 2.x only | PRD: choose one |
| Migrations | Ordered Python migration functions + `schema_version` row | Simple, versioned, no Alembic dependency |
| Data dir | `%LOCALAPPDATA%\ScoutScrape` (override `SCOUTSCRAPE_DATA_DIR`) | Persistent app-data folder |
| API port | `127.0.0.1:8765`; API also serves the built dashboard | One origin in normal use |
| Dev dashboard | Vite on `127.0.0.1:5173`, proxying `/api` | Hot reload |
| Extension build | esbuild (IIFE content script, ESM service worker, React side panel) | Content scripts injected by file must be classic scripts |
| Extension ID | Fixed via public `key` in manifest | Lets the API use an exact CORS origin with no manual config |
| Host permissions | None required; `optional_host_permissions` `http://*/*`, `https://*/*`, one origin requested at a time | PRD permission strategy |
| Extension → API | CORS + identity by the fixed extension origin; **no pairing** (removed 2026-12-20: it confused users and added no real protection beyond the origin allowlist) | PRD local API security, simplified on user request |
| Run orchestration | Service worker hosts a dependency-injected `Runner` (unit-tested with fakes) | Survives side panel close; testable |
| Dedup/normalize | Authoritative on the API; per-run unique `record_key` | Single source of truth, deterministic |
| Entitlements | Python `EntitlementProvider` (development = all on, free = placeholder limits); exposed at `/api/entitlements`; UIs read one object | No scattered plan checks |
| Fixtures | Served from `tests/fixtures` at `http://localhost:8000` | Different origin than the API, so the permission flow is exercised |

## Checklist

- [x] Inspect repo and environment
- [x] Backend: settings, DB + migrations, models, error format, host/origin guard, body limits
- [x] Backend: projects CRUD + entitlement limits
- [x] Backend: caller identity by origin (pairing removed; migration 2 drops the old token hash)
- [x] Backend: runs, record batches, normalization, dedup, cancel, interrupted-run recovery
- [x] Backend: CSV / XLSX / JSON export (formula-injection safe)
- [x] Backend tests (pytest, 37)
- [x] Shared contracts package (types + zod validators)
- [x] Dashboard: projects, Open in Chrome, runs, records, cancel, export, settings / extension setup help, entitlements
- [x] Dashboard tests (Vitest, 6)
- [x] Extension: manifest, fixed ID, service worker, side panel, automatic connection (Playwright)
- [ ] Extension: grant/revoke site access, toolbar → side panel, side-panel-driven run. **Implemented, but not automatable** (Chrome's permission prompt needs a real user gesture). Needs the manual check in README → "Manual verification".
- [x] Content: Click mode (hover highlight, click suppression, selector diagnostics)
- [x] Content: Similar mode (repeated group scoring, relative selectors)
- [x] Content: Rectangle mode (overlay, hit testing, proposals)
- [x] Content: Auto Detect (tables, articles, lists, cards, generic)
- [x] Content: extraction, access-challenge detection, next-control detection + safety
- [x] Runner: batching, progress, cancel, pagination stop conditions (unit-tested with fakes)
- [x] Extension unit tests (Vitest + jsdom on fixtures, 38)
- [x] Browser tests (Playwright Chromium, real layout, extension loaded, extraction → API → export; 10)
- [x] Fixtures: products, directory, articles, table, paginated pages
- [x] Scripts: `setup.ps1`, `dev.ps1`, `test.ps1`, `serve-fixtures.ps1`
- [x] README, architecture, troubleshooting

## Assumptions

- The dashboard is opened in Chrome, so **Open in Chrome** uses `window.open` in the user's normal Chrome profile.
- Pagination follows `href` targets by tab navigation, and click-only controls by a guarded click. Infinite scroll (P1) is not implemented.
- Pricing is represented only as entitlement flags. There is no billing.

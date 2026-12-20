# ScoutScrape MVP: Architecture

## Components

```
┌──────────────── Chrome (user's profile) ────────────────┐        ┌──── 127.0.0.1:8765 ────┐
│ Side panel (React)  ── chrome.runtime ──▶ Service worker │  HTTP  │ FastAPI                │
│   site access, modes,                    Runner          │──────▶ │  security middleware   │
│   fields, preview                        (batches, Next, │ Origin:│  projects / runs /     │
│        │ chrome.tabs.sendMessage          cancel, stop)  │ ext id │  records / export      │
│        ▼                                       │         │        │  entitlements          │
│ Content script (per granted origin) ◀──────────┘         │        │  SQLAlchemy ─▶ SQLite  │
│   Picker, Rectangle, Auto Detect, extract, pagination    │        └────────▲───────────────┘
└──────────────────────────────────────────────────────────┘                 │ same origin
                                       Dashboard (React, served by the API or Vite :5173 proxy)
```

| Part | Path | Responsibility |
|---|---|---|
| Contracts | `packages/contracts` | Zod schemas and TS types shared by the dashboard and the extension: API shapes, `ExtractionSchema`, content/worker messages |
| API | `apps/api/app` | Storage, validation, normalization and dedup, entitlements, export, caller identity |
| Dashboard | `apps/dashboard/src` | Projects, runs (poll + cancel), records, exports, extension setup help, plan display |
| Service worker | `apps/extension/src/background` | Toolbar → side panel, tab context, `Runner` (runs continue when the panel closes) |
| Side panel | `apps/extension/src/sidepanel` | Workflow UI; requests one origin's permission inside the click handler |
| Content engine | `apps/extension/src/content` | Pure DOM code (also unit-tested in jsdom and bundled to `dist-test/content-core.js` for Playwright) |

## Request flow for a run

1. The side panel sends `RUN_START` (project, schema, start URL, max pages, delay) to the service
   worker.
2. The worker calls `POST /api/runs`. The API applies entitlements: `max_pages` is clamped to 1
   when pagination is not allowed. Any older stale run of that project is marked `abandoned`.
3. For each page: the worker ensures the content script is present, asks for `PAGE_INFO`
   (challenge check, fingerprint) and `EXTRACT`, then posts rows in batches of 100 to
   `POST /api/runs/{id}/records:batch`. The API normalizes values, canonicalizes URLs, computes
   `record_key`, and inserts rows, ignoring ones that conflict on (`run_id`, `record_key`). It
   returns accepted, duplicate and dropped counts plus `cancel_requested`.
4. Next page: `CHECK_NEXT` → `CLICK_NEXT`, then wait for the URL or content fingerprint to change.
   The run stops when it reaches max pages, Next is missing, disabled or unsafe, the URL or content
   is unchanged, there are 2 pages without new records, an access challenge appears, an extraction
   error occurs, or the run is cancelled.
5. `PATCH /api/runs/{id}` sets the final status. If the requested status is `completed` but there
   are 0 records, the API stores `failed` with code `no_records`.

Cancel from the dashboard sets `cancel_requested`. The worker sees it in the next batch response or
poll. A run that has not reported for 30s is finalized right away. When the API starts, any
`queued` or `running` run is marked `partial` (if it has records) or `failed` (if not), with code
`interrupted`.

## Selection engine (content)

- **Selectors** (`selector.ts`): stable attributes (`data-testid`, `data-test`, `data-test-id`,
  `data-qa`, `data-cy`, `itemprop`) are preferred first, then stable ids, then stable classes (hash-like or generated
  tokens are rejected), then an ancestor-scoped path, and positional `:nth-of-type` last. Each
  selector comes with diagnostics: match count, uniqueness and stability.
- **Similar** (`similar.ts`): walks up from the clicked element. At each ancestor level it groups
  siblings by a structural signature (tag, stable classes, descendant tag paths up to depth 3)
  using Jaccard similarity ≥ 0.5. Groups are scored on count, similarity, selector stability,
  field coverage and richness, with a depth penalty.
- **Auto Detect** (`autodetect.ts`): looks at header-labelled tables first, then repeated sibling
  buckets. Each is classified as cards (image + price), article list, list or repeated.
  Proposals inside nav, header or footer are ranked lower.
- **Rectangle** (`rectangle.ts`): keeps elements whose box is at least 60% inside the drawn
  rectangle and that are visible at their own point (`elementsFromPoint`), then votes for a
  repeated group. If no group is found, it falls back to individual fields.
- **Extraction** (`extract.ts`): visible text only. Form controls (`input`, `textarea`,
  `select`, …) are skipped entirely, so passwords, hidden inputs and typed values are never read.
  It also skips scripts, styles and the extension's own overlays. It never touches cookies or
  storage. Links and
  images resolve to absolute `http(s)` URLs.
- **Pagination** (`pagination.ts`): uses `rel=next`, label matching (English and Indonesian) and
  aria labels. It refuses form submits, cross-origin targets, `javascript:` URLs and controls whose
  labels look dangerous (logout, delete, buy, …).

## Security model

- The API binds to loopback only. The settings validator refuses any other host.
- `SecurityMiddleware` (pure ASGI, outermost):
  - `Host` must be `127.0.0.1:<port>` or `localhost:<port>`; this blocks DNS rebinding.
  - `Origin`, when present, must be the dashboard origin or a configured extension origin.
  - Requests without an `Origin` but with a cross-site or same-site `Sec-Fetch-Site` are refused.
  - The request body is capped, including streamed bodies.
  - It adds `nosniff` and `no-referrer` headers, and a strict CSP on dashboard HTML.
- CORS lists exact origins only.
- **Caller roles (no pairing)**:
  - Extension: a request whose `Origin` is a configured extension origin
    (`chrome-extension://pejnihbedbffjidffjlllgigimhbofmh` by default). Chrome sets this header
    itself for the extension's cross-origin requests, so the extension connects automatically.
  - Dashboard: its own origin, or no `Origin` header (a same-origin GET or a local tool).
  - Settings and deletes are dashboard-only. Run writes and `/api/extension/whoami` are
    extension-only (`403 extension_only` otherwise).
  - Why no token: browsers do not let web pages or other extensions forge `Origin`, so the
    middleware's origin allowlist already separates them. A token would only guard against
    programs on the same machine, and those can already act as the dashboard. Pairing added a
    confusing step with no real security gain, so it was removed. Migration 2 deletes the token
    hash older databases stored.
- **Extension**:
  - Required permissions: `sidePanel`, `scripting`, `storage`, `activeTab`.
  - Host access is optional, requested per origin as `scheme://host/*` and revocable.
  - The extension page CSP limits `connect-src` to the extension itself and loopback.
  - Opening the side panel is not treated as granting `activeTab`.
- **No telemetry**: FastAPI 0.168 includes an OpenTelemetry module, which `create_app` disables
  explicitly. No exporter is installed (`opentelemetry-api` is a no-op without an SDK). Nothing
  sends data off the machine.

## Data model (SQLite)

| Table | Key columns |
|---|---|
| `settings` | `key`, `value`: schema version |
| `projects` | `id`, `name`, `start_url`, `origin`, `description`, `item_selector`, `record_key_field`, `pagination_json`, timestamps |
| `project_fields` | `project_id`, `name`, `field_type`, `selector`, `relative_to_item`, `explanation`, `position` |
| `scrape_runs` | `id`, `project_id`, `status`, `cancel_requested`, `pages_visited`, `records_found`, `duplicates_skipped`, `rows_dropped`, `error_code`, `error_message`, `run_config_json` (start URL, max pages, delay, cleanup), timestamps |
| `scraped_records` | `id`, `run_id`, `record_key` (unique per run), `data_json`, `source_url`, `page_number`, `scraped_at` |

Migrations are ordered Python functions in `app/db.py`, tracked by `settings.schema_version`.

## Entitlements

`app/core/entitlements.py` defines one `Entitlements` object. It comes from
`DevelopmentEntitlementProvider` (all features on) or `FreePlanEntitlementProvider`, selected with
`SCOUTSCRAPE_ENTITLEMENT_PROVIDER`. The API enforces the limits:

- project count,
- pagination, via `max_pages`,
- advanced cleanup,
- XLSX export,
- run history.

The dashboard and side panel read `/api/entitlements` only to show locked states. A billing
provider can replace the provider class later without touching feature code.

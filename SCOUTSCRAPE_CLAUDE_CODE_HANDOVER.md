# ScoutScrape — Claude Code Handover Prompt


You are the senior full-stack engineer responsible for implementing **ScoutScrape MVP** in the current repository. Read this entire specification before coding. Treat it as the product source of truth unless the repository contains an existing implementation that should be preserved.

## Mission

Build a working, local-first visual web scraper consisting of:
1. A local React + TypeScript dashboard.
2. A Chrome Manifest V3 extension with a persistent Side Panel and content script.
3. A local Python FastAPI backend.
4. SQLite persistence and CSV/XLSX/JSON export.

Users must be able to open a website in Chrome, visually select fields using Click, Similar, Rectangle, or Auto Detect, preview rows, run a local extraction, and export the result. No cloud browser is part of this MVP.

## Before coding

- Inspect the repository, current branch, existing files, package managers, test tooling, and README.
- Do not overwrite or delete working user code without a clear reason.
- If the repository is empty, create the structure proposed in this PRD. If it is not empty, adapt to its conventions and explain the adaptation.
- Check installed runtime versions. The target environment is Windows with Python 3.11+ and a current Node.js LTS. Do not assume a GPU is available or required.
- Create a concise implementation plan and a checklist in `docs/implementation-plan.md`.
- Ask no questions for routine engineering choices. Make conservative choices, document assumptions, and continue.

## Mandatory engineering constraints

- Local-first: do not require a hosted backend, paid API, cloud browser, LLM API, proxy provider, or external data service.
- Bind the API to `127.0.0.1`, never `0.0.0.0` by default.
- Use Chrome Manifest V3.
- Do not request `<all_urls>` as a required install-time permission. Use `activeTab` for the toolbar-initiated initial tab context and request optional access to only the exact origin after the user clicks **Enable on this site**.
- Do not assume Side Panel button clicks grant `activeTab`. Implement explicit origin permission handling for page access from the Side Panel.
- Provide a clear permission explanation and a revoke permission control.
- Do not implement CAPTCHA solving, paywall/login bypass, anti-bot evasion, proxy rotation, fingerprint spoofing, credential collection, cookie extraction, or rate-limit bypass.
- Never read password fields, hidden form values, browser localStorage/sessionStorage, cookies, or authorization headers.
- Do not upload page content, HTML, selected values, or scrape results to any external service.
- No telemetry in MVP.
- Use typed contracts between dashboard, extension, and API. Validate all API payloads.
- Avoid giant one-shot code generation. Implement and test one vertical slice at a time.
- Keep the UI responsive and extraction cancellable.
- Never silently report success when selectors return zero or unexpected results.

## Technical direction

- Dashboard: React, TypeScript, Vite.
- Extension: TypeScript, Manifest V3, Side Panel, service worker, content script.
- Backend: Python 3.11+, FastAPI, Pydantic, SQLAlchemy 2.x (or SQLModel, but choose only one).
- Database: SQLite stored in a persistent local app-data folder.
- Export: pandas/openpyxl or a lightweight alternative for CSV/XLSX/JSON.
- Testing: pytest for API/logic, Vitest or the repository's existing frontend test runner, and Playwright only for local-fixture browser tests if useful. Playwright is not the production scraping engine.

## Extension permission and messaging flow

- Toolbar action opens the Side Panel; do not define a default popup if using `chrome.action.onClicked` for this.
- Capture the current tab context from the toolbar action.
- In the Side Panel, the user clicks **Enable on this site**.
- Request an optional host permission scoped to the current origin only.
- Inject or activate the content script only after permission is granted.
- Display the granted origin and permission status.
- Provide **Revoke site access**.
- Keep selection/extraction off by default. Content script must restore normal page interaction after selection is stopped.
- Use extension message contracts with explicit message types and runtime validation.
- Extension sends record batches to the local API using a paired local token. Implement a simple one-time pairing code shown in the dashboard, exchanged by the extension for a random bearer token. Do not log the token. Restrict API binding, CORS, and Host validation.

## Selection implementation requirements

**Click:** hover highlight; select one visible element; generate a stable selector; suppress the website's click only while selection is active; restore listeners after selecting or cancelling.

**Similar:** start from the selected element; walk ancestors; score sibling groups by repetition, structural similarity, and stable attributes; choose a candidate repeated container; derive a relative field selector; show count and sample values; allow the user to confirm.

**Rectangle:** render a temporary selection overlay; let the user drag a rectangle; identify intersecting visible DOM elements using bounding boxes and hit testing; propose fields/repeated groups; show preview and count; clean up the overlay and event listeners on exit.

**Auto Detect:** deterministic heuristics for HTML tables, article/news lists, semantic list items, product/listing cards, and generic repeated siblings. Return multiple candidate proposals with type, count, sample fields, and a confidence/diagnostic reason. Never auto-start a scrape.

**Selector quality:** prioritize semantic/data attributes and stable IDs/classes. Avoid generated classes and positional selectors when possible. Verify selector counts and that the intended element is included. Surface ambiguous selectors and zero-match errors.

**Field types:** visible text, absolute link URL, absolute image URL. Do not add arbitrary attribute scraping unless a clearly justified, user-visible design is provided.

## Extraction implementation requirements

- Current page first.
- User-visible preview before full run.
- Batch records to the API.
- Show run progress and page count.
- Add cancel handling.
- Normalize whitespace and empty values.
- Deduplicate by canonical record URL when available, otherwise a stable hash of normalized fields.
- Preserve source URL, page number, and timestamp.
- Pagination: user selects or confirms a Next control; show it before first use; enforce a default low page limit and hard cap; stop on disabled/missing next, unchanged content/URL, repeated no-new-record pages, failure, limit, or cancellation.
- Infinite scroll is P1 and must have a maximum scroll step and idle timeout.
- Do not trigger purchase, delete, submit, or other non-navigation actions.

## Monetization architecture

Do not integrate a payment gateway in MVP. Build a central feature-entitlement interface so monetization can be added later without rewriting components. Use an all-features-enabled development provider.

Initial product hypotheses:
- Free: all four selection modes, current-page extraction, basic preview, CSV/JSON, up to three saved projects/templates.
- Pro test price: Rp79,000/month or Rp699,000/year; unlock unlimited templates, pagination, later infinite scroll, run history, XLSX, advanced cleaning/deduplication, and local scheduling when the app/browser is running.
- Founder offer may be tested later; do not implement lifetime billing yet.
- Team/cloud tier is post-MVP.

Represent entitlements centrally (for example `max_saved_projects`, `pagination_enabled`, `scheduler_enabled`, `xlsx_export_enabled`, `advanced_cleanup_enabled`). Never scatter plan checks across the UI.

## Required deliverables

- Working source code in the repository.
- Clear repo structure and `.gitignore`.
- `.env.example` with safe local defaults only.
- Windows `scripts/dev.ps1` to start backend and dashboard, plus test script.
- API tests and extraction/selector unit tests.
- Local HTML fixtures for a product card grid, business directory, article list, table, and pagination.
- `README.md` with prerequisites, install steps, backend/dashboard startup, Chrome unpacked-extension setup, permission flow, usage, limitations, export, tests, and troubleshooting.
- `docs/architecture.md` and `docs/implementation-plan.md`.
- No secrets, real credentials, or API keys committed.

## Definition of done

A new developer on Windows can clone the repository, install dependencies, start the local app, load the unpacked extension, open a fixture website, enable that origin, select a field and a repeated group, preview rows, run a scrape, cancel a run, restart the app, view persisted results, and export valid CSV, XLSX, and JSON files.

All tests pass. No page data is sent off-device. Permission requests are limited and user initiated. Unsupported pages fail with useful explanations.

## Working protocol

1. First report repository findings and the implementation plan.
2. Implement the backend/database vertical slice and tests.
3. Implement the dashboard/API connection.
4. Implement extension pairing and origin permissions.
5. Implement selection modes one by one, with fixture tests.
6. Implement extraction, persistence, cancellation, pagination, and exports.
7. Run all tests and fix failures.
8. Update README and troubleshooting with commands that were actually tested.
9. At the end, report: implemented features, exact run commands, test results, known limitations, and next recommended phase.

Do not push code, create remote repositories, merge branches, or add a Claude co-author trailer unless the user explicitly asks. Do not claim a feature works unless it has been implemented and tested.

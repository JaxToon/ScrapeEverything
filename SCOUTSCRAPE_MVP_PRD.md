# ScoutScrape — MVP Product Requirements & Architecture

**Document version:** 0.1  
**Status:** Initial build specification  
**Date:** 16 December 2026  
**Product model:** Hybrid local-first web dashboard + Chrome Extension  
**Primary execution:** User's local Chrome browser  
**Initial platform:** Windows 10/11 + Google Chrome

---

## 1. Product overview

ScoutScrape is a visual web data extraction tool. A user enters a public or otherwise authorized website URL, opens it in Chrome, and selects page elements visually. ScoutScrape translates those selections into reusable extraction rules, previews the resulting rows, then extracts data locally and exports it.

The target user should not need to understand HTML, CSS selectors, XPath, or Python.

### Product promise

**Point at the data you want. ScoutScrape identifies the page structure, previews the records, and extracts them locally.**

### Initial use cases

- Public company and business directories.
- Marketplace and product listing pages.
- News, article, and press-release listings.
- Public government or institutional portals.
- Public event, job, property, and catalog listings.

The tool is general-purpose; it must not be marketed as guaranteed to work on every website. Some websites use inaccessible rendering techniques, prohibit automated extraction, or restrict access. Unsupported pages must fail clearly rather than pretending to have succeeded.

## 2. Product decisions already made

| Decision | MVP choice |
|---|---|
| Product form | Hybrid: local dashboard + Chrome Extension |
| Selection modes | Click, Similar, Rectangle, Auto Detect |
| Execution | Local user's Chrome browser and local machine |
| Browser engine | Chrome stable, Manifest V3 |
| Backend | Local FastAPI service bound to loopback only |
| Database | SQLite |
| Export | CSV, XLSX, JSON |
| AI requirement | No external AI or LLM required for MVP |
| Cloud browser | Out of scope for MVP |
| Proxy/CAPTCHA bypass | Explicitly out of scope |

## 3. Target users and initial positioning

### Primary segment

Individual analysts, researchers, operations professionals, and small businesses that repeatedly collect public web information into spreadsheets.

### Initial positioning

A privacy-conscious, local-first visual scraper for people who want control over what gets extracted. The differentiator is not large-scale crawling or anti-bot infrastructure. It is the ability to select data directly on a live page, use the user's existing browser session where permitted, and keep extracted content on the user's machine.

### What ScoutScrape is not

- Not a proxy rotation or CAPTCHA-solving product.
- Not a service that defeats paywalls, login controls, bot checks, or access restrictions.
- Not a hosted data marketplace.
- Not an AI agent that autonomously scrapes any URL without user review.
- Not a crawler for unrestricted high-volume crawling.

## 4. User journey

1. User starts the local ScoutScrape application.
2. User pastes a URL into the dashboard and selects **Open in Chrome**.
3. The target page opens in the user's normal Chrome profile.
4. User clicks the ScoutScrape extension icon to open the Side Panel.
5. User clicks **Enable on this site**. The extension requests access only to the current site origin, not all websites.
6. User chooses Click, Similar, Rectangle, or Auto Detect.
7. User selects a field or asks ScoutScrape to propose a repeating structure.
8. ScoutScrape shows the generated selector, match count, confidence/diagnostic details, and sample preview.
9. User names fields and validates the preview.
10. User starts a local extraction run, sets page/scroll limits where relevant, and can cancel at any time.
11. Results are saved locally and shown in the dashboard.
12. User exports CSV, XLSX, or JSON.

## 5. MVP scope

### P0 — required for the first usable release

- Local dashboard with project list and project creation.
- URL input and **Open in Chrome** action.
- Chrome Extension Manifest V3 with action icon and Side Panel.
- Explicit per-origin permission flow.
- Click-to-select mode with hover highlight.
- Selector generation and uniqueness validation.
- Similar-element detection for repeated cards, rows, list items, and article entries.
- Rectangle selection to identify DOM elements within a drawn region.
- Auto Detect proposals for common tables, article lists, product cards, and repeated sibling structures.
- Field naming and field-type selection.
- Preview of extracted rows before starting a full run.
- Current-page extraction.
- Basic next-page pagination, with a user-visible page limit and confirmation of the detected next control.
- Local run status, progress, cancellation, and error reporting.
- Local SQLite persistence for projects, schemas, runs, and extracted records.
- CSV, XLSX, and JSON export.
- README and Windows PowerShell development scripts.
- Automated tests using local HTML fixtures.

### P1 — include only if P0 is stable and time permits

- Infinite-scroll support with maximum scroll steps and idle timeout.
- Reusable extraction templates.
- Basic text cleanup and deduplication controls.
- Per-run record filtering.
- Re-run a saved template on the same origin.

### Explicitly out of scope for MVP

- Remote/cloud browser execution.
- Scheduled jobs while the machine is asleep or the browser is closed.
- Proxy services, IP rotation, CAPTCHA solving, anti-bot evasion, or stealth fingerprints.
- Automated login, password collection, cookie extraction, or session-token harvesting.
- Cross-domain crawling without a separate, explicit permission grant.
- Closed Shadow DOM, Canvas text extraction, or guaranteed extraction from PDF/browser-internal pages.
- LLM/API-based extraction that sends page content to a third party.
- Team accounts, cloud sync, hosted API, public template marketplace, and billing integration.
- Scraping arbitrary URL lists at high concurrency.

## 6. Technical architecture

### Logical architecture

```text
┌────────────────────────────────────────────────────┐
│             ScoutScrape Local Dashboard             │
│ React + TypeScript + Vite                            │
│ Projects · URL launcher · Runs · Preview · Export   │
└──────────────────────────┬─────────────────────────┘
                           │ HTTP, loopback only
                           ▼
┌────────────────────────────────────────────────────┐
│                 Local FastAPI Backend               │
│ Project service · Run service · Export service      │
│ Selector/schema validation · Local API              │
└──────────────────────────┬─────────────────────────┘
                           │ SQLite
                           ▼
┌────────────────────────────────────────────────────┐
│                  Local SQLite Store                  │
│ Projects · Fields · Runs · Records · Settings       │
└────────────────────────────────────────────────────┘

       Chrome Extension (Manifest V3)
┌──────────────────────┐     ┌────────────────────────┐
│ Extension Service    │◄───►│ Chrome Side Panel      │
│ Worker / Message Bus │     │ Controls · Preview     │
└──────────┬───────────┘     └────────────────────────┘
           │ inject / message
           ▼
┌────────────────────────────────────────────────────┐
│ Content Script on the user's current website        │
│ Hover highlight · Click · Rectangle · DOM analysis  │
│ Similar detection · Auto Detect · Extraction        │
└────────────────────────────────────────────────────┘

Extension sends approved extraction batches to FastAPI.
No website page content is sent to a remote service.
```

### Components

**A. Dashboard**
- React + TypeScript + Vite.
- Runs locally, initially at `http://127.0.0.1:8765` (or a clearly configured local port).
- Project creation, URL launcher, run history, data table, export controls, settings, and license UI placeholder.
- Use a clean, compact interface. Avoid a large admin template or unnecessary charts.

**B. Chrome Extension**
- Manifest V3.
- `service_worker`: lifecycle, message routing, active tab context, permission requests, job state coordination.
- `side_panel`: persistent controls and selection field list.
- `content_script`: DOM inspection, hover highlighting, selection overlay, selector matching, extraction.
- Use typed message contracts and validate all messages.
- Do not place remote code in the extension.

**C. Local API**
- Python 3.11+ and FastAPI.
- Bind strictly to `127.0.0.1`; never bind to `0.0.0.0` by default.
- Own project/run persistence, record batches, data normalization, export generation, and local settings.
- Provide health and readiness endpoints.
- The dashboard and extension must not need a hosted backend.

**D. Database**
- SQLite, with SQLAlchemy 2.x or SQLModel. Choose one; do not use both.
- Store data under the user's local application-data directory, not inside a temporary development directory.
- Provide migrations or a simple versioned schema migration mechanism.

### Chrome permission strategy — important

Do not request `<all_urls>` as a required install-time permission.

Use the smallest manifest permissions needed, such as:
- `sidePanel`
- `scripting`
- `storage`
- `activeTab` for the toolbar action's initial, user-initiated access
- `optional_host_permissions` for `http://*/*` and `https://*/*`, requested one origin at a time at runtime

The extension toolbar action should open the Side Panel. The initial toolbar gesture establishes the current tab context. The user then clicks **Enable on this site** in the Side Panel. Request the exact current origin as an optional host permission and inject/operate only after approval.

Do not assume a button clicked inside the Side Panel itself grants `activeTab`. Side Panel interactions require an explicit host permission for reliable page access. Keep the granted site visible in the UI and provide a **Revoke site access** action using `chrome.permissions.remove`.

Do not request the `tabs` permission unless implementation proves it is necessary. Avoid requesting broad browsing-history access.

### Local API security

- Bind only to `127.0.0.1`.
- Validate Host headers against the configured local host/port.
- Configure exact CORS origins for the local dashboard and configured extension origin; do not use wildcard CORS with credentials.
- Require an unpredictable local bearer token for extension write endpoints. A simple first-run pairing code can be displayed in the dashboard and exchanged by the extension for a token. Pairing code should be single-use and short-lived.
- Keep the token in extension `chrome.storage.local` and local backend configuration; never put it in page DOM or query strings.
- Validate project IDs, run IDs, request sizes, and record batch sizes.
- Never expose the local API to the LAN by default.

## 7. Selection and extraction behaviour

### 7.1 Click mode

- When selection mode is active, hovering an eligible element highlights it with a clear outline and a tooltip showing tag, short text preview, and element type.
- Clicking selects the element and creates a candidate field rule.
- Suppress the page's click/navigation action only while the selection overlay is active. Restore normal page behaviour immediately after selection/cancel.
- Ignore `script`, `style`, `noscript`, `svg` internals, invisible elements, and form controls by default.
- Do not read values from password inputs or hidden form fields.

### 7.2 Similar mode

Given a selected element:
1. Walk up its ancestor chain to identify candidate repeated containers.
2. Inspect siblings and compare tag/class/attribute/child structure.
3. Score candidates using repeated count, structural similarity, visibility, and selector stability.
4. Propose the best repeated group and show the match count.
5. Let the user confirm or choose another candidate.
6. Derive a relative field selector within each repeated item so the same field is extracted per row/card.

Do not assume one CSS class means a valid repeated group. Generated class names and unstable IDs should receive low stability scores.

### 7.3 Rectangle mode

- Show a temporary selection layer above the page.
- User drags a rectangle around a region.
- Use visible DOM element bounding boxes and `document.elementsFromPoint`/intersection checks to identify candidate elements in the region.
- Propose a repeated group or visible text/link/image elements in the selection.
- Show the candidate count and sample before confirming.
- Do not store screenshots as a substitute for DOM extraction.

### 7.4 Auto Detect mode

Use deterministic DOM heuristics only in MVP. No LLM and no outbound page-content request.

Detect likely structures in this order:
1. HTML tables (`table`, `thead`, `tbody`, `tr`, `th`, `td`).
2. Article/news lists (`article`, semantic headings, repeated links/cards).
3. Repeated list items (`ul`, `ol`, `li`).
4. Product/listing cards (repeated sibling structures with title, price-like text, links, and images).
5. Generic repeated sibling containers.

Return proposals, not an automatically started scrape. Each proposal should include type, count, sample fields, and a confidence/diagnostic explanation.

### Selector generation

Prioritize stable selectors in this order:
1. Stable semantic attributes or test attributes (`data-testid`, `itemprop`, stable `aria-*`).
2. Stable IDs when they are not generated or dynamic.
3. Stable class combinations.
4. Semantic tag/attribute combinations.
5. Ancestor-scoped paths.
6. `nth-child`/positional selectors only as a last resort.

For every generated selector:
- Evaluate how many elements it matches.
- Verify the selected element is included.
- Report ambiguity if it matches more than expected.
- Store a human-readable selector explanation.
- Avoid brittle absolute XPath or full DOM paths unless no better option exists.

### Field types

MVP field types:
- `text`: visible normalized text.
- `link`: anchor `href`, resolved to absolute URL.
- `image`: image `src` or `currentSrc`, resolved to absolute URL.

Do not scrape arbitrary attributes by default. An advanced attribute picker can be considered later.

### Pagination

- User can select the Next button/link or accept a suggested next control.
- Recognize common semantics such as `rel="next"`, `aria-label`, title, and visible labels like Next/Older/›.
- Show the detected control and require a preview/confirmation before first use.
- Let user set maximum pages (default 5, hard safety cap in MVP such as 50).
- Stop when the next control is absent/disabled, the URL/content stops changing, no new unique rows appear repeatedly, the limit is reached, or the user cancels.
- Do not click controls that appear to submit forms, purchase, delete, or otherwise perform non-navigation actions.

### Infinite scroll (P1)
- User explicitly enables it.
- Provide max scroll steps and idle timeout.
- Stop after repeated scrolls yield no new unique records.
- Never run unbounded scrolling.

## 8. Data model

Suggested entities:

**Project**
- `id` UUID/string
- `name`
- `start_url`
- `origin`
- `created_at`, `updated_at`
- `description` optional

**ProjectField**
- `id`
- `project_id`
- `name`
- `field_type` (`text`, `link`, `image`)
- `selector_json` or structured selector definition
- `relative_to_item` boolean
- `position`

**ScrapeRun**
- `id`
- `project_id`
- `status` (`queued`, `running`, `completed`, `cancelled`, `failed`, `partial`)
- `started_at`, `finished_at`
- `pages_visited`
- `records_found`
- `error_code`, `error_message`
- `run_config_json`

**ScrapedRecord**
- `id`
- `run_id`
- `record_key`
- `source_url`
- `page_number`
- `scraped_at`
- `data_json`

**LocalSettings**
- database schema version
- paired extension token metadata (never store raw token in logs)
- export directory preference
- feature entitlement placeholder

Data rules:
- Normalize whitespace and empty strings.
- Preserve source URLs and extraction timestamp.
- Deduplicate by canonical record URL when available; otherwise use a stable hash of normalized field values.
- Do not save full page HTML, cookies, browser storage, request headers, or page screenshots by default.
- Batch records to avoid huge messages and memory spikes.

## 9. API contract (initial proposal)

All endpoints are local only.

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/health` | Health check |
| GET | `/api/projects` | List projects |
| POST | `/api/projects` | Create project |
| GET | `/api/projects/{project_id}` | Get project and fields |
| PUT | `/api/projects/{project_id}` | Update project/schema |
| POST | `/api/extension/pair` | Exchange one-time pairing code for extension token |
| POST | `/api/runs` | Create a run |
| GET | `/api/runs/{run_id}` | Get status/progress |
| PATCH | `/api/runs/{run_id}` | Update status/progress |
| POST | `/api/runs/{run_id}/records:batch` | Append validated records |
| GET | `/api/runs/{run_id}/records` | Paginated records for preview |
| GET | `/api/runs/{run_id}/export?format=csv\|xlsx\|json` | Export run data |

Use Pydantic request/response models. Return consistent error objects with a stable error code and user-friendly message. Enforce reasonable request/body/batch limits.

## 10. Monetization strategy

### Positioning

Monetize convenience and repeatability, not scraped row volume. Local execution means we should avoid cloud-style credits in the first version.

### Suggested launch tiers — hypotheses to test, not final market-validated prices

| Plan | Initial hypothesis | Included |
|---|---:|---|
| Free | Rp0 | All four visual selection modes; current-page extraction; basic preview; CSV/JSON; up to 3 saved projects/templates |
| Pro | Rp79.000/month or Rp699.000/year | Unlimited saved projects; pagination; infinite scroll when released; reusable templates; run history; XLSX; field cleanup/dedup options; local scheduling when machine/browser is running |
| Founder offer | Rp499.000 one-time, limited launch cohort | Pro features for version 1.x; clearly define the update/support period before selling |
| Team (later) | Quote or per-seat | Shared templates, team workspace, audit trail, shared exports, role controls, optional managed sync |

The prices are experiments. Test them with 10–15 target users and a landing page or pilot before integrating billing.

### Revenue streams

1. **Freemium to Pro subscription:** the core revenue stream.
2. **Founder/early-access license:** cash flow and early validation; do not promise unlimited lifetime support.
3. **Paid setup/onboarding:** configure a lawful public-source workflow and teach users to maintain it. Treat this as a service, not a promise that every website is supported.
4. **Team/enterprise edition later:** shared templates, governance, support, and optional cloud sync.
5. **Cloud execution add-on later:** only after demand is proven; price by actual infrastructure cost and be transparent about usage.

### Feature gating design

Do not hard-code `if (isPro)` throughout the UI. Create a central entitlement interface, for example:
- `max_saved_projects`
- `pagination_enabled`
- `infinite_scroll_enabled`
- `scheduler_enabled`
- `xlsx_export_enabled`
- `advanced_cleanup_enabled`

Use a development entitlement provider that unlocks all features for local development. Use a placeholder production provider for now. Do not integrate a payment provider or build online account infrastructure in MVP.

### Competitive context (checked 16 December 2026)

- Octoparse lists a Free tier and a Basic plan at USD 19/month; its Standard plan starts at USD 69/month. Its page distinguishes local desktop tasks from cloud/AI task quotas.
- Browse AI lists a Free plan and Personal from USD 19/month when billed annually, with usage credits and website limits.
- Web Scraper Cloud lists paid cloud plans beginning at USD 50/month on annual billing.

These are comparison points only; billing terms, promotions, taxes, and feature definitions differ. ScoutScrape should not compete on cloud scale. Its wedge is local-first, hands-on selection and privacy-conscious extraction.

## 11. Privacy, safety, and responsible-use requirements

- User initiates access to each website origin.
- Show the current origin and permission state clearly.
- Provide a way to revoke site access.
- Extract visible content selected by the user; exclude hidden fields and password inputs.
- Do not collect cookies, localStorage/sessionStorage, credentials, authorization headers, or browser profile data.
- Do not bypass CAPTCHA, paywalls, authentication walls, bot checks, rate limits, or other access controls.
- Respect site terms, applicable law, privacy obligations, and reasonable request rates.
- Add a configurable delay between page navigation/actions; default to conservative behaviour.
- Stop clearly when a site denies access or presents a CAPTCHA/access challenge.
- No analytics or telemetry in MVP. No content leaves the local machine except ordinary website requests initiated by the user's browser.

## 12. Non-functional requirements

- Windows-first setup, with clear PowerShell commands.
- Keep CPU/RAM use modest; no local LLM or GPU dependency.
- UI must remain responsive while extracting; process results in batches.
- Cancellation must stop further navigation and extraction promptly.
- Every run must have visible status and error information.
- Extension must not affect normal page interactions when selection mode is off.
- Use typed TypeScript models and Pydantic validation.
- Keep dependencies minimal and pinned/lockfile-managed.
- Add structured logs without recording extracted page content or secrets.
- A broken/changed selector must produce a visible warning, not silently return plausible but wrong data.

## 13. Suggested repository structure

```text
scoutscrape/
├── apps/
│   ├── dashboard/
│   │   ├── src/
│   │   ├── public/
│   │   └── package.json
│   ├── extension/
│   │   ├── src/
│   │   │   ├── background/
│   │   │   ├── content/
│   │   │   ├── sidepanel/
│   │   │   └── shared/
│   │   ├── public/manifest.json
│   │   └── package.json
│   └── api/
│       ├── app/
│       │   ├── api/
│       │   ├── core/
│       │   ├── models/
│       │   ├── schemas/
│       │   ├── services/
│       │   └── main.py
│       └── pyproject.toml
├── packages/
│   └── contracts/
├── tests/
│   ├── fixtures/
│   ├── api/
│   └── e2e/
├── scripts/
│   ├── dev.ps1
│   └── test.ps1
├── docs/
│   ├── architecture.md
│   └── troubleshooting.md
├── .env.example
├── README.md
└── .gitignore
```

Adjust the structure if the repository already has an established convention. Do not create needless abstractions.

## 14. Acceptance criteria

### Browser and permission
- [ ] User can launch a URL in Chrome from the dashboard.
- [ ] Clicking the extension icon opens the Side Panel.
- [ ] User can explicitly grant access to the current origin.
- [ ] Extension does not request mandatory access to every website on install.
- [ ] User can revoke the origin permission.
- [ ] The extension does not read page content when selection/extraction is inactive.

### Selection
- [ ] Hover highlight identifies the element under the pointer.
- [ ] Click mode selects a field without triggering the page's underlying link/button.
- [ ] Similar mode identifies repeated cards/rows and shows a correct count on fixtures.
- [ ] Rectangle mode finds visible DOM elements within the drawn selection.
- [ ] Auto Detect proposes tables, article lists, and repeated cards on fixtures.
- [ ] Generated selectors are validated and ambiguity is visible.

### Extraction
- [ ] User can name fields and preview at least 5 sample records where available.
- [ ] Current-page extraction produces normalized records.
- [ ] Pagination can follow a user-confirmed Next control up to the configured limit.
- [ ] User can cancel a running job.
- [ ] Duplicate rows are handled deterministically.
- [ ] Failures are visible and do not silently become successful empty runs.

### Data and export
- [ ] Projects and runs persist after app restart.
- [ ] CSV, XLSX, and JSON exports open and contain expected values.
- [ ] No full HTML, cookies, or credentials are persisted.

### Local security
- [ ] Backend listens only on loopback.
- [ ] Extension write endpoints require pairing/token authentication.
- [ ] CORS is restricted to configured local app/extension origins.
- [ ] Logs contain no bearer tokens or extracted page content.

### Quality
- [ ] Unit tests cover selector scoring, repeated-group detection, normalization, and deduplication.
- [ ] Integration tests cover local fixtures for cards, tables, articles, and pagination.
- [ ] A Windows PowerShell script starts the dashboard and API.
- [ ] README explains setup, extension loading, permissions, supported/unsupported pages, and troubleshooting.

## 15. Implementation sequence

1. Inspect the existing repository and preserve established conventions.
2. Create architecture notes, monorepo skeleton, shared contracts, and dev scripts.
3. Implement FastAPI health, SQLite models, project CRUD, and tests.
4. Implement dashboard project creation, URL launcher, local API connection, and run list.
5. Implement extension manifest, action-to-Side-Panel flow, origin permission flow, and local API pairing.
6. Implement content-script hover/click selection and selector diagnostics.
7. Implement Similar mode and repeated-group extraction.
8. Implement Rectangle mode and its overlay lifecycle.
9. Implement deterministic Auto Detect proposals.
10. Implement preview, run pipeline, batching, cancellation, persistence, and export.
11. Implement confirmed pagination if P0 remains stable.
12. Run the complete test suite, manually test in Chrome on local fixtures, and update README/troubleshooting.

Do not attempt to implement every phase in one untested code dump. Finish a vertical slice, test it, then proceed.

## 16. Release and distribution notes

For development, load the unpacked extension from `chrome://extensions` with Developer Mode enabled. Chrome Web Store publication can be considered after the permission UX, privacy disclosures, and product behaviour are stable. Chrome requires a developer registration and a one-time registration fee to publish; confirm the current terms and amount at publication time.

---

# Claude Code Handover Prompt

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

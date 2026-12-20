# ScoutScrape (MVP)

Local-first visual web scraper. A Chrome extension (Manifest V3 side panel) lets you pick data
on a page you have open: **Click**, **Similar**, **Rectangle** or **Auto Detect**. You preview it,
then run the extraction in your own browser, across pages you confirm. A local FastAPI + SQLite
service stores the projects and results, and exports CSV, XLSX or JSON.

- Everything runs on your machine: the API binds to `127.0.0.1`, and there are no cloud browsers,
  external AI, telemetry or paid services.
- The extension requests access **one site at a time**, only when you click **Enable on this
  site**. It never needs `<all_urls>`, and you can revoke access from the side panel.
- It never reads cookies, passwords, hidden form values, local/session storage or auth headers. It
  does not solve CAPTCHAs, rotate proxies, bypass paywalls or evade bot detection. When it detects
  an access challenge, the run stops.

```
apps/api            FastAPI + SQLAlchemy + SQLite (Python 3.11+)
apps/dashboard      React + Vite dashboard (served by the API after build)
apps/extension      Chrome MV3 extension: service worker, side panel, content script
packages/contracts  Shared TypeScript types + zod validators
tests/fixtures      Local test sites (products, directory, articles, table, pagination)
scripts             Windows PowerShell scripts
docs                architecture.md, implementation-plan.md, troubleshooting.md
```

## Requirements

- Windows 10/11 with PowerShell 5.1+
- Python **3.11+**, available as the `py` launcher or `python`
- Node.js **20+** (tested with 24) and npm
- Google Chrome 116+ (the Side Panel API)

## Install

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
```

This creates `apps\api\.venv`, installs `apps\api\requirements.txt`, runs `npm install`, and builds
the dashboard (`apps\dashboard\dist`) and the extension (`apps\extension\dist`).

Optional: copy `.env.example` to `.env` (repo root) to change the port, data folder or plan
simulation. The defaults need no `.env`.

## Run

```powershell
scripts\dev.ps1            # API http://127.0.0.1:8765 + dashboard dev server http://127.0.0.1:5173
scripts\dev.ps1 -ApiOnly   # API only; it serves the built dashboard at http://127.0.0.1:8765/
scripts\serve-fixtures.ps1 # local test sites at http://localhost:8000/
```

If PowerShell blocks scripts, run them as
`powershell -ExecutionPolicy Bypass -File scripts\dev.ps1`.

Data is stored in `%LOCALAPPDATA%\ScoutScrape\scoutscrape.db`. To change that, set
`SCOUTSCRAPE_DATA_DIR`.

## Load the extension (unpacked)

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose `apps\extension\dist`.
3. The ID should be `pejnihbedbffjidffjlllgigimhbofmh`. It is fixed by the manifest `key`, and the
   API allows that origin by default.
4. Pin **ScoutScrape** to the toolbar. Clicking the icon opens the side panel for the current tab.

After rebuilding (`npm run build -w apps/extension`, or `scripts\dev.ps1 -Extension` for watch
mode), click the reload icon on the extension card and reload the target tab.

## Connecting the extension

There is no pairing step. While the app is running, the side panel connects automatically and shows
**Connected**. The API recognises the extension by the `Origin: chrome-extension://<id>` header
that Chrome adds to its requests. Web pages cannot forge that header, and other extensions have
different IDs, so both are refused.

If the side panel shows **App not running**, start `scripts\dev.ps1` and click **Retry**. If you
changed the port, set it under **Advanced**. If it shows **Not allowed**, the extension ID does not
match `SCOUTSCRAPE_EXTENSION_IDS`.

## Usage walkthrough (with the fixtures)

1. Run `scripts\dev.ps1` and `scripts\serve-fixtures.ps1`.
2. In the dashboard, create a project with start URL `http://localhost:8000/products.html`, then
   click **Open in Chrome**.
3. Click the ScoutScrape toolbar icon. The side panel opens for that tab.
4. **1. Site access**: click **Enable on this site**. Chrome asks for permission for that one
   origin only. **Revoke site access** removes it again.
5. **2. Project**: choose the project.
6. **3. Select data**:
   - **Click**: hover to highlight, then click one element. Page links and buttons are
     suppressed while picking. **Esc** cancels.
   - **Similar**: click one example, such as a product title. ScoutScrape proposes the repeated
     group (8 product cards) with a score and reasons.
   - **Rectangle**: drag a box around the records.
   - **Auto Detect**: ranks likely tables, cards, lists and article lists.
7. **4. Fields**: rename fields, set their type, remove fields, and choose the de-duplication key
   (a link field).
8. **5. Pagination (optional, Pro)**: detect or pick **Next**, review the safety check, confirm,
   and set the maximum pages and the delay. Try it on
   `http://localhost:8000/pagination/page-1.html`.
9. **6. Preview & run**: preview shows the first rows and how many matched for each field. **Run**
   extracts in batches. Progress and **Cancel** work from the side panel and from the dashboard.
10. In the dashboard, open the run to see its records, then export **CSV / XLSX / JSON**.

Runs survive closing the side panel because the service worker runs them. If the API restarts
during a run, that run is marked `partial` (if it has records) or `failed` (code `interrupted`).
Its saved records remain available. A run that finds zero records is reported as `failed`
(`no_records`), never as a success.

## Exports

| Format | Notes |
|---|---|
| CSV | UTF-8 with BOM (Excel-friendly). Formula-like cells (`=`, `+`, `@`, tab, CR, `-` not followed by a number) are prefixed with `'`. |
| XLSX | Same formula escaping. Gated by the `xlsx_export` entitlement (Pro). |
| JSON | `{run_id, project, status, exported_at, fields, records:[{data, source_url, page_number, scraped_at}]}` |

CSV and XLSX add `_source_url`, `_page_number` and `_scraped_at` columns.

## Plans and entitlements

There is no billing in the MVP. The API decides features through one entitlement provider:

- `SCOUTSCRAPE_ENTITLEMENT_PROVIDER=development` (the default): every feature is on.
- `SCOUTSCRAPE_ENTITLEMENT_PROVIDER=free`: simulates the Free plan. All four selection modes,
  current page only, CSV/JSON, at most 3 saved projects, latest run only.

Pro (Rp79,000/month or Rp699,000/year) unlocks unlimited projects, pagination, templates, run
history, XLSX and advanced cleanup. The API enforces these limits. The UIs only read
`/api/entitlements` to show locked states.

## Tests

```powershell
scripts\test.ps1          # pytest + typecheck + Vitest
scripts\test.ps1 -E2E     # also Playwright browser tests
```

| Suite | Command | Covers |
|---|---|---|
| API (pytest, 37) | `cd apps\api; .venv\Scripts\python.exe -m pytest` | Host/Origin/CORS guard, body limit, extension identity by origin (other extensions and the dashboard refused), migration removing old pairing data, projects + limits, runs, batches, dedup and normalization, cancel, interrupted recovery, zero-record failure, exports, formula escaping, entitlements |
| Dashboard (Vitest, 6) | `npm test -w apps/dashboard` | Projects, runs, records and export links; XLSX and project-limit gating; offline API state; URL validation; typed API errors |
| Extension (Vitest + jsdom, 38) | `npm test -w apps/extension` | Selectors, Similar groups, Auto Detect, Rectangle proposals, extraction (hidden and sensitive fields skipped), pagination safety, challenge detection, runner stop conditions, cancel, batching |
| Browser (Playwright, 10) | `npm run test:e2e` | Real-layout picking with click suppression, Esc cancel, rectangle drag, Auto Detect, table, Next detection; extension loads with the fixed ID and no granted hosts; side panel connects to a real API automatically (and explains when the app is not running); 3-page extraction → API → de-duplicated records → CSV/XLSX/JSON |

The Playwright tests need a Playwright Chromium build, because branded Chrome ignores
`--load-extension`. See [docs/troubleshooting.md](docs/troubleshooting.md).

### Manual verification (not automatable)

Chrome's site permission prompt needs a real user gesture, so these steps must be checked by hand:

- toolbar icon → side panel;
- **Enable on this site** → Chrome prompt → granted;
- **Revoke site access** removes it (check `chrome://extensions` → Details → Site access);
- a run started from the side panel on `pagination/page-1.html` stops at page 3 with "The next
  control is disabled (last page).";
- **Cancel** stops a run from the side panel and from the dashboard.

## Known limitations

- No infinite scroll, "load more" loops, login automation or scheduling (post-MVP).
- Only pagination you confirm is followed: same origin, link or button, at most 50 pages. Form
  submits and dangerous controls (logout, delete, buy) are refused.
- Pages built from shadow DOM, canvas or cross-origin iframes may extract partially or not at all.
- Programs running on the same computer are trusted, as with any local desktop app. A program
  outside the browser can set any header, so it can act as the dashboard or the extension. The API
  is never exposed off-host, and web pages and other extensions are rejected because the browser
  sets their real `Origin`.
- The service worker keeps itself alive during runs. Chrome may still suspend it in rare cases, and
  a suspended run ends as `partial` or `failed` with its saved records kept.
- Templates and team or cloud features exist only as entitlement flags.

## Troubleshooting

See [docs/troubleshooting.md](docs/troubleshooting.md). Architecture notes:
[docs/architecture.md](docs/architecture.md).

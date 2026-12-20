# Troubleshooting

### Side panel says "App not running"
- Start the API: `scripts\dev.ps1`, or `scripts\dev.ps1 -ApiOnly`.
- Open `http://127.0.0.1:8765/api/health`. It should return `{"status":"ok",...}`.
- If you changed `SCOUTSCRAPE_PORT`, enter the same URL in the side panel's **Local API URL**. Only
  loopback URLs are accepted.

### API answers 403 `origin_not_allowed`, or the browser shows CORS errors
- The extension ID must match `SCOUTSCRAPE_EXTENSION_IDS`. Check it in `chrome://extensions`. The
  bundled manifest `key` pins it to `pejnihbedbffjidffjlllgigimhbofmh`. If you removed the key or
  packed the extension yourself, add the new ID to `.env` and restart the API.
- If the dashboard runs on a port other than 5173, add its origin to `SCOUTSCRAPE_DEV_ORIGINS`.

### API answers 400 `invalid_host`
Use `127.0.0.1` or `localhost`. Other host names are rejected to prevent DNS rebinding.

### Side panel says "Not allowed"
The API refused the extension's origin. Check the ID in `chrome://extensions`. It must be listed in
`SCOUTSCRAPE_EXTENSION_IDS` (default `pejnihbedbffjidffjlllgigimhbofmh`). There is no pairing step
to redo; fix the ID, restart the API and click **Retry**.

### "Enable on this site" is missing or the page is unsupported
- Chrome does not allow extensions on `chrome://` pages, the Chrome Web Store, `file://` URLs or
  PDF viewers. Use an `http(s)` page. For the test sites, run `scripts\serve-fixtures.ps1`.
- If you denied the prompt, click **Enable on this site** again. Site access can also be checked in
  `chrome://extensions` → ScoutScrape → Details → Site access.

### Selection does nothing after reloading the extension
Content scripts from the old version are orphaned. Reload the tab.

### Preview finds 0 rows, or the run fails with `no_records`
- The page may render later. Wait for it to load, then retry.
- The page may have changed its structure. Use **Similar** or **Auto Detect** again and check the
  field match counts in the preview.
- ScoutScrape never reports zero rows as success.

### Run stopped early
The side panel shows the stop reason, and the run stores it:

| Reason | Meaning |
|---|---|
| `next_not_found` / `next_disabled` | Last page reached. |
| `page_limit` | The configured maximum number of pages was reached. |
| `no_new_records` | Pages stopped producing new records (all duplicates). |
| `url_unchanged` / `content_unchanged` | Moving to Next did not load a new page. |
| `access_challenge` | A CAPTCHA or "verify you are human" page appeared. ScoutScrape does not bypass these. |
| `next_unsafe` | The Next control looked like a form submit, a cross-origin link or a dangerous action. |
| `interrupted` | The API restarted during the run. Records saved before that are kept. |

### XLSX export, pagination or a 4th project is "locked"
You are running with `SCOUTSCRAPE_ENTITLEMENT_PROVIDER=free`. Remove it, or set it to
`development`, to enable every feature locally.

### Playwright tests can't load the extension
- Branded Google Chrome 137+ ignores `--load-extension`. The tests use Playwright's Chromium.
- `apps\extension\playwright.config.ts` uses `PLAYWRIGHT_CHROMIUM_PATH` if it is set. Otherwise it
  uses the newest `%LOCALAPPDATA%\ms-playwright\chromium-*\chrome-win64\chrome.exe`. To get one,
  run `npx playwright install chromium` in `apps\extension`.
- The tests start a fixture server on `127.0.0.1:8000` and a temporary API on `127.0.0.1:8766`
  with its own data folder. Free those ports first. A running `serve-fixtures.ps1` is reused.

### PowerShell refuses to run the scripts
Run `powershell -ExecutionPolicy Bypass -File scripts\<name>.ps1`, or
`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

### Reset all local data
Stop the API and delete `%LOCALAPPDATA%\ScoutScrape\scoutscrape.db`, or point
`SCOUTSCRAPE_DATA_DIR` at a new folder.

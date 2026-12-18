import { defineConfig } from "@playwright/test";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const HERE = dirname(fileURLToPath(import.meta.url));
import { tmpdir } from "node:os";

/**
 * Extension loading needs Playwright's Chromium (branded Chrome 137+ ignores --load-extension).
 * Uses PLAYWRIGHT_CHROMIUM_PATH, else the newest cached ms-playwright chromium build, else
 * Playwright's own default (run `npx playwright install chromium`).
 */
function findChromium(): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM_PATH) return process.env.PLAYWRIGHT_CHROMIUM_PATH;
  const root = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "ms-playwright") : null;
  if (!root || !existsSync(root)) return undefined;
  const builds = readdirSync(root)
    .filter((d) => /^chromium-\d+$/.test(d))
    .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  for (const b of builds) {
    const exe = join(root, b, "chrome-win64", "chrome.exe");
    if (existsSync(exe)) return exe;
  }
  return undefined;
}

export const CHROMIUM_PATH = findChromium();
export const FIXTURE_ORIGIN = "http://127.0.0.1:8000";
export const E2E_API_URL = "http://127.0.0.1:8766";

const repo = resolve(HERE, "../..");
const python = process.platform === "win32" ? join(repo, "apps/api/.venv/Scripts/python.exe") : join(repo, "apps/api/.venv/bin/python");

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  workers: 1,
  reporter: [["list"]],
  use: { launchOptions: { executablePath: CHROMIUM_PATH } },
  webServer: [
    {
      command: `"${python}" -m http.server 8000 --bind 127.0.0.1 --directory "${join(repo, "tests/fixtures")}"`,
      url: `${FIXTURE_ORIGIN}/products.html`,
      reuseExistingServer: true,
    },
    {
      command: `"${python}" -m app`,
      cwd: join(repo, "apps/api"),
      url: `${E2E_API_URL}/api/health`,
      reuseExistingServer: false,
      env: { SCOUTSCRAPE_PORT: "8766", SCOUTSCRAPE_DATA_DIR: join(tmpdir(), `scoutscrape-e2e-${Date.now()}`) },
    },
  ],
});

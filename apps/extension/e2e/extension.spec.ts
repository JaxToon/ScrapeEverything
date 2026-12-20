/**
 * Loads the unpacked extension (dist/) in Playwright Chromium and checks the service worker,
 * the fixed extension ID, and that the side panel connects to a real local API (port 8766)
 * automatically, with no pairing.
 * Chrome's host-permission prompt cannot be automated, so site-access granting is not covered here.
 */
import { chromium, expect, test, type BrowserContext } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const HERE = dirname(fileURLToPath(import.meta.url));
import { CHROMIUM_PATH, E2E_API_URL } from "../playwright.config";

const EXT_DIR = join(HERE, "../dist");
const EXT_ID = "pejnihbedbffjidffjlllgigimhbofmh";

let ctx: BrowserContext;

test.beforeAll(async () => {
  ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "scoutscrape-profile-")), {
    executablePath: CHROMIUM_PATH,
    channel: "chromium",
    args: [`--disable-extensions-except=${EXT_DIR}`, `--load-extension=${EXT_DIR}`],
  });
});

test.afterAll(async () => {
  await ctx?.close();
});

test("service worker starts with the fixed extension ID", async () => {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
  expect(new URL(sw.url()).host).toBe(EXT_ID);
});

test("manifest requests no mandatory host access", async () => {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
  const manifest = await sw.evaluate(() => chrome.runtime.getManifest());
  expect(manifest.host_permissions ?? []).toEqual([]);
  expect(JSON.stringify(manifest.permissions)).not.toContain("<all_urls>");
  expect(manifest.optional_host_permissions).toEqual(["http://*/*", "https://*/*"]);
  const granted = await sw.evaluate(() => chrome.permissions.getAll());
  expect(granted.origins ?? []).toEqual([]);
});

test("side panel connects to the local API automatically, with no pairing", async () => {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
  // Start pointed at a port where nothing listens: the panel must explain that the app is not running.
  await sw.evaluate(() => chrome.storage.local.set({ apiUrl: "http://127.0.0.1:8799" }));
  const page = await ctx.newPage();
  await page.goto(`chrome-extension://${EXT_ID}/sidepanel.html`);
  await expect(page.getByText("App not running", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Connect to ScoutScrape" })).toBeVisible();
  await expect(page.getByText(/pairing code/i)).toHaveCount(0);

  // Once the app is reachable, Retry connects without any code or token.
  await page.getByText("Advanced").click();
  await page.getByLabel("Local API URL").fill(E2E_API_URL);
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Connect to ScoutScrape" })).toHaveCount(0);

  // Reopening the panel connects straight away (the URL is remembered, nothing else is stored).
  await page.reload();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  const stored = await sw.evaluate(() => chrome.storage.local.get(null));
  expect(stored).toEqual({ apiUrl: E2E_API_URL });
});

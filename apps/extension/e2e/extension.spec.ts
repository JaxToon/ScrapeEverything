/**
 * Loads the unpacked extension (dist/) in Playwright Chromium and checks the service worker,
 * the fixed extension ID, the side panel UI and pairing against a real local API (port 8766).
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

test("side panel pairs with the local API using a one-time code", async ({ request }) => {
  const page = await ctx.newPage();
  await page.goto(`chrome-extension://${EXT_ID}/sidepanel.html`);
  await expect(page.getByRole("heading", { name: "Pair with dashboard" })).toBeVisible();

  const codeRes = await request.post(`${E2E_API_URL}/api/pairing/code`);
  expect(codeRes.ok()).toBe(true);
  const { code } = await codeRes.json();

  await page.getByLabel("Local API URL").fill(E2E_API_URL);
  await page.getByLabel("Pairing code").fill("WRONG-CODE");
  await page.getByRole("button", { name: "Pair", exact: true }).click();
  await expect(page.locator(".error-text")).toBeVisible();

  await page.getByLabel("Pairing code").fill(code);
  await page.getByRole("button", { name: "Pair", exact: true }).click();
  await expect(page.getByText("Paired", { exact: true })).toBeVisible();

  const status = await (await request.get(`${E2E_API_URL}/api/pairing/status`)).json();
  expect(status.paired).toBe(true);

  // The code is single-use.
  const reuse = await request.post(`${E2E_API_URL}/api/extension/pair`, {
    headers: { Origin: `chrome-extension://${EXT_ID}` },
    data: { code },
  });
  expect(reuse.status()).toBeGreaterThanOrEqual(400);
});

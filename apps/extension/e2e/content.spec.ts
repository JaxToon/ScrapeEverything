/**
 * Real-layout tests: the content engine (dist-test/content-core.js, the same code the content
 * script bundles) injected into fixture pages served on a separate localhost origin.
 */
import { expect, test, type Page } from "@playwright/test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const HERE = dirname(fileURLToPath(import.meta.url));
import { FIXTURE_ORIGIN } from "../playwright.config";

const CORE = join(HERE, "../dist-test/content-core.js");

async function open(page: Page, path: string): Promise<void> {
  await page.goto(`${FIXTURE_ORIGIN}/${path}`);
  await page.addScriptTag({ path: CORE });
  await page.evaluate(() => {
    const w = window as any;
    w.__events = [];
    w.__ctl = new w.ScoutCore.ContentController((e: unknown) => w.__events.push(e));
  });
}

const send = (page: Page, req: unknown) => page.evaluate((r) => (window as any).__ctl.handle(r), req);
const events = (page: Page) => page.evaluate(() => (window as any).__events as any[]);

test("click picker suppresses page actions and returns a stable selector", async ({ page }) => {
  await open(page, "products.html");
  expect((await send(page, { type: "START_PICK", mode: "click", itemSelector: null })).ok).toBe(true);

  // Clicking a link while picking must not navigate; clicking a button must not run its handler.
  await page.click("#trap");
  expect(page.url()).toBe(`${FIXTURE_ORIGIN}/products.html`);
  let ev = await events(page);
  expect(ev[0].type).toBe("PICK_RESULT");
  expect(ev[0].result.tag).toBe("a");

  await send(page, { type: "START_PICK", mode: "click", itemSelector: null });
  await page.locator("button.add-to-cart").first().click();
  expect(await page.evaluate(() => (window as any).__cartClicks ?? 0)).toBe(0);

  await send(page, { type: "START_PICK", mode: "similar", itemSelector: null });
  await page.locator(".product-title a").first().click();
  ev = await events(page);
  const sim = ev[ev.length - 1];
  expect(sim.result.groups[0].itemSelector).toContain("product-card");
  expect(sim.result.groups[0].itemCount).toBe(8); // hidden template card excluded

  // After picking, the page behaves normally again.
  await page.locator("button.add-to-cart").first().click();
  expect(await page.evaluate(() => (window as any).__cartClicks)).toBe(1);
});

test("Escape cancels selection", async ({ page }) => {
  await open(page, "products.html");
  await send(page, { type: "START_PICK", mode: "click", itemSelector: null });
  await page.keyboard.press("Escape");
  expect((await events(page)).at(-1)).toEqual({ type: "SELECTION_ENDED", reason: "cancelled" });
});

test("rectangle drag over the grid proposes the product cards", async ({ page }) => {
  await open(page, "products.html");
  await send(page, { type: "START_RECTANGLE" });
  const box = (await page.locator("#results").boundingBox())!;
  await page.mouse.move(box.x + 2, box.y + 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 2, box.y + box.height - 2, { steps: 5 });
  await page.mouse.up();
  const ev = (await events(page)).at(-1);
  expect(ev.type).toBe("RECT_RESULT");
  expect(ev.proposals[0].itemSelector).toContain("product-card");
  expect(ev.proposals[0].itemCount).toBe(8);
});

test("auto detect + extraction on real layout skip hidden and sensitive content", async ({ page }) => {
  await open(page, "products.html");
  const auto = await send(page, { type: "AUTO_DETECT" });
  const top = auto.data[0];
  expect(top.kind).toBe("cards");
  const schema = {
    item_selector: top.itemSelector,
    fields: top.fields,
    record_key_field: top.recordKeyField,
    pagination: { next_selector: null, max_pages: 1, delay_ms: 1000 },
  };
  const res = await send(page, { type: "EXTRACT", schema });
  expect(res.data.ok).toBe(true);
  expect(res.data.rows).toHaveLength(8);
  const dump = JSON.stringify(res.data.rows);
  expect(dump).not.toContain("hunter2-secret");
  expect(dump).not.toContain("csrf");
});

test("table fixture is detected as a table", async ({ page }) => {
  await open(page, "table.html");
  const auto = await send(page, { type: "AUTO_DETECT" });
  expect(auto.data[0].kind).toBe("table");
  expect(auto.data[0].itemCount).toBe(7);
});

test("pagination: finds rel=next and reports disabled on the last page", async ({ page }) => {
  await open(page, "pagination/page-1.html");
  const found = await send(page, { type: "FIND_NEXT" });
  const sel = found.data[0].selector;
  expect(found.data[0].safe).toBe(true);
  const first = await send(page, { type: "CHECK_NEXT", selector: sel });
  expect(first.data).toMatchObject({ found: true, disabled: false, safe: true });
  await open(page, "pagination/page-3.html");
  const last = await send(page, { type: "CHECK_NEXT", selector: sel });
  expect(last.data.found === false || last.data.disabled === true).toBe(true);
});

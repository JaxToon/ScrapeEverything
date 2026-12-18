/**
 * End-to-end data path without the permission prompt: the content engine extracts the three
 * paginated fixture pages in real Chromium (following Next with CLICK_NEXT, as the runner does),
 * rows go to the real local API as an extension client, and CSV/XLSX/JSON exports are checked.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { E2E_API_URL, FIXTURE_ORIGIN } from "../playwright.config";

const HERE = dirname(fileURLToPath(import.meta.url));
const CORE = join(HERE, "../dist-test/content-core.js");
const EXT_ORIGIN = "chrome-extension://pejnihbedbffjidffjlllgigimhbofmh";

const SCHEMA = {
  item_selector: "li.result",
  record_key_field: "url",
  fields: [
    { name: "title", field_type: "text", selector: "a.result-link", relative_to_item: true },
    { name: "url", field_type: "link", selector: "a.result-link", relative_to_item: true },
    { name: "price", field_type: "text", selector: ".price", relative_to_item: true },
  ],
  pagination: { next_selector: "a[rel=next]", max_pages: 5, delay_ms: 500 },
};

async function inject(page: Page): Promise<void> {
  await page.addScriptTag({ path: CORE });
  await page.evaluate(() => {
    const w = window as any;
    w.__ctl = new w.ScoutCore.ContentController(() => {});
  });
}
const send = (page: Page, req: unknown) => page.evaluate((r) => (window as any).__ctl.handle(r), req);

async function pairExtension(request: APIRequestContext): Promise<Record<string, string>> {
  const { code } = await (await request.post(`${E2E_API_URL}/api/pairing/code`)).json();
  const res = await request.post(`${E2E_API_URL}/api/extension/pair`, { headers: { Origin: EXT_ORIGIN }, data: { code } });
  expect(res.ok()).toBe(true);
  return { Authorization: `Bearer ${(await res.json()).token}`, Origin: EXT_ORIGIN };
}

test("paginated extraction persists de-duplicated records and exports CSV, XLSX and JSON", async ({ page, request }) => {
  const ext = await pairExtension(request);
  const project = await (await request.post(`${E2E_API_URL}/api/projects`, { data: { name: "Rugs", start_url: `${FIXTURE_ORIGIN}/pagination/page-1.html` } })).json();
  expect((await request.put(`${E2E_API_URL}/api/projects/${project.id}`, { data: { schema: SCHEMA } })).ok()).toBe(true);

  const run = await (
    await request.post(`${E2E_API_URL}/api/runs`, {
      headers: ext,
      data: { project_id: project.id, start_url: `${FIXTURE_ORIGIN}/pagination/page-1.html`, max_pages: 5, delay_ms: 500 },
    })
  ).json();
  expect(run.status).toBe("running");

  await page.goto(`${FIXTURE_ORIGIN}/pagination/page-1.html`);
  let pageNo = 0;
  let extracted = 0;
  let accepted = 0;
  let duplicates = 0;
  for (;;) {
    pageNo++;
    await inject(page);
    const res = await send(page, { type: "EXTRACT", schema: SCHEMA });
    expect(res.data.ok).toBe(true);
    extracted += res.data.rows.length;
    const batch = await request.post(`${E2E_API_URL}/api/runs/${run.id}/records:batch`, {
      headers: ext,
      data: { records: res.data.rows.map((data: unknown) => ({ data, source_url: page.url(), page_number: pageNo })) },
    });
    expect(batch.ok()).toBe(true);
    const b = await batch.json();
    accepted += b.accepted;
    duplicates += b.duplicates;

    const next = await send(page, { type: "CHECK_NEXT", selector: SCHEMA.pagination.next_selector });
    if (!next.data.found || next.data.disabled) break;
    const before = page.url();
    await Promise.all([page.waitForURL((u) => u.toString() !== before), send(page, { type: "CLICK_NEXT", selector: SCHEMA.pagination.next_selector })]);
  }
  expect(pageNo).toBe(3);
  expect(accepted + duplicates).toBe(extracted);

  const done = await (
    await request.patch(`${E2E_API_URL}/api/runs/${run.id}`, { headers: ext, data: { status: "completed", pages_visited: pageNo } })
  ).json();
  expect(done.status).toBe("completed");
  expect(done.records_found).toBe(accepted);

  // Persisted records are readable from the dashboard side.
  const recs = await (await request.get(`${E2E_API_URL}/api/runs/${run.id}/records`)).json();
  expect(recs.total).toBe(accepted);

  const json = await (await request.get(`${E2E_API_URL}/api/runs/${run.id}/export?format=json`)).json();
  expect(json.records).toHaveLength(accepted);
  expect(new Set(json.records.map((r: any) => r.data.url)).size).toBe(accepted);
  expect(json.records.map((r: any) => r.page_number)).toContain(3);

  const csv = await (await request.get(`${E2E_API_URL}/api/runs/${run.id}/export?format=csv`)).body();
  expect([...csv.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const lines = csv.toString("utf8").slice(1).trim().split(/\r?\n/);
  expect(lines[0]).toContain("title");
  expect(lines).toHaveLength(accepted + 1);

  const xlsx = await request.get(`${E2E_API_URL}/api/runs/${run.id}/export?format=xlsx`);
  expect(xlsx.ok()).toBe(true);
  expect((await xlsx.body()).subarray(0, 2).toString()).toBe("PK");
});

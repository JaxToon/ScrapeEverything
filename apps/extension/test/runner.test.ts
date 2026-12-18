import { describe, expect, it } from "vitest";
import { emptySchema, type BatchResult, type ExtractionSchema, type RecordIn, type Run, type RunState } from "@scoutscrape/contracts";
import { checkNext, detectChallenge, extractRows, pageFingerprint } from "../src/content/core";
import { Runner, type RunnerDeps } from "../src/background/runner";
import { loadFixture } from "./helpers";

const SCHEMA: ExtractionSchema = {
  ...emptySchema(),
  item_selector: "li.result",
  record_key_field: "url",
  fields: [
    { name: "name", field_type: "text", selector: "a.result-link", relative_to_item: true },
    { name: "url", field_type: "link", selector: "a.result-link", relative_to_item: true },
    { name: "price", field_type: "text", selector: ".price", relative_to_item: true },
  ],
};

class FakeApi {
  runs = new Map<string, Run & { keys: Set<string> }>();
  records: RecordIn[] = [];
  cancelAfterBatches = Infinity;
  batches = 0;
  failCreate = false;

  createRun = async (b: { project_id: string }) => {
    if (this.failCreate) throw new Error("Cannot reach the local ScoutScrape API");
    const run = { id: "run1", project_id: b.project_id, status: "running", cancel_requested: false, records_found: 0, pages_visited: 0, keys: new Set<string>() } as unknown as Run & { keys: Set<string> };
    this.runs.set(run.id, run);
    return run;
  };
  postBatch = async (id: string, recs: RecordIn[]): Promise<BatchResult> => {
    const run = this.runs.get(id)!;
    let accepted = 0;
    let duplicates = 0;
    for (const r of recs) {
      const key = r.data.url ?? JSON.stringify(r.data);
      if (run.keys.has(key)) duplicates++;
      else {
        run.keys.add(key);
        this.records.push(r);
        accepted++;
      }
    }
    run.records_found += accepted;
    if (++this.batches >= this.cancelAfterBatches) run.cancel_requested = true;
    return { accepted, duplicates, dropped: 0, records_found: run.records_found, cancel_requested: run.cancel_requested };
  };
  updateRun = async (id: string, patch: { status?: string; pages_visited?: number; error_code?: string; error_message?: string }) => {
    const run = this.runs.get(id)!;
    Object.assign(run, patch as Partial<Run>);
    if (patch.status === "completed" && run.records_found === 0) run.status = "failed";
    return run;
  };
  getRun = async (id: string) => this.runs.get(id)!;
}

function fixturePage(start: string, opts: { onSleep?: () => void } = {}) {
  loadFixture(start);
  const visited: string[] = [start];
  const page: RunnerDeps["page"] = {
    info: async () => ({ url: location.href, title: document.title, fingerprint: pageFingerprint(document), challenge: detectChallenge(document) }),
    extract: async (s) => extractRows(s, document),
    checkNext: async (sel) => checkNext(sel, document),
    goTo: async (url) => {
      const path = new URL(url).pathname.slice(1);
      visited.push(path);
      loadFixture(path);
    },
    clickNext: async () => undefined, // click that changes nothing
  };
  return { page, visited, opts };
}

function makeRunner(api: FakeApi, page: RunnerDeps["page"], onSleep?: (r: Runner) => void) {
  const states: RunState[] = [];
  const runner: Runner = new Runner({
    api,
    page,
    sleep: async () => onSleep?.(runner),
    onState: (s) => states.push(s),
  });
  return { runner, states };
}

const cfg = (over: Partial<Parameters<Runner["start"]>[0]> = {}) => ({
  projectId: "p1",
  schema: SCHEMA,
  maxPages: 5,
  delayMs: 500,
  nextSelector: "a.page-next",
  ...over,
});

describe("Runner", () => {
  it("follows the confirmed next link until it is disabled and deduplicates", async () => {
    const api = new FakeApi();
    const { page, visited } = fixturePage("pagination/page-1.html");
    const { runner, states } = makeRunner(api, page);
    const final = await runner.start(cfg());
    expect(visited).toEqual(["pagination/page-1.html", "pagination/page-2.html", "pagination/page-3.html"]);
    expect(final).toMatchObject({ phase: "done", status: "completed", page: 3, recordsFound: 9, duplicates: 1, stopReason: "next_not_found" });
    expect(api.records.map((r) => r.page_number)).toEqual([1, 1, 1, 1, 2, 2, 2, 3, 3]);
    expect(api.records[0].source_url).toBe("http://localhost:8000/pagination/page-1.html");
    expect(states.some((s) => s.phase === "navigating")).toBe(true);
  });

  it("stops at the disabled next control when it is still present", async () => {
    const api = new FakeApi();
    const { page } = fixturePage("pagination/page-1.html");
    const { runner } = makeRunner(api, page);
    const final = await runner.start(cfg({ nextSelector: ".pagination .page-next" }));
    expect(final.stopReason).toBe("next_disabled");
    expect(final.page).toBe(3);
  });

  it("enforces the page limit", async () => {
    const api = new FakeApi();
    const { page, visited } = fixturePage("pagination/page-1.html");
    const final = await makeRunner(api, page).runner.start(cfg({ maxPages: 2 }));
    expect(final).toMatchObject({ status: "completed", stopReason: "page_limit", page: 2 });
    expect(visited).toHaveLength(2);
  });

  it("extracts only the current page without a next selector", async () => {
    const api = new FakeApi();
    const { page } = fixturePage("pagination/page-1.html");
    const final = await makeRunner(api, page).runner.start(cfg({ nextSelector: null }));
    expect(final).toMatchObject({ status: "completed", stopReason: "single_page", recordsFound: 4 });
  });

  it("can be cancelled from the panel while waiting between pages", async () => {
    const api = new FakeApi();
    const { page, visited } = fixturePage("pagination/page-1.html");
    const final = await makeRunner(api, page, (r) => r.cancel()).runner.start(cfg());
    expect(final).toMatchObject({ status: "cancelled", stopReason: "cancelled", page: 1 });
    expect(visited).toHaveLength(1);
    expect(api.runs.get("run1")!.status).toBe("cancelled");
  });

  it("honours a cancel requested from the dashboard", async () => {
    const api = new FakeApi();
    api.cancelAfterBatches = 1;
    const { page, visited } = fixturePage("pagination/page-1.html");
    const final = await makeRunner(api, page).runner.start(cfg());
    expect(final.status).toBe("cancelled");
    expect(visited).toHaveLength(1);
  });

  it("stops clearly on an access challenge", async () => {
    const api = new FakeApi();
    const { page } = fixturePage("pagination/page-1.html");
    document.body.insertAdjacentHTML("beforeend", '<div class="g-recaptcha" data-sitekey="x"></div>');
    const final = await makeRunner(api, page).runner.start(cfg());
    expect(final).toMatchObject({ status: "failed", stopReason: "access_challenge" });
    expect(final.error).toMatch(/does not bypass/);
  });

  it("fails visibly when the first page has no matching items", async () => {
    const api = new FakeApi();
    const { page } = fixturePage("products.html");
    const final = await makeRunner(api, page).runner.start(cfg());
    expect(final).toMatchObject({ status: "failed", stopReason: "no_items", recordsFound: 0 });
  });

  it("stops when a click-only next control does not change the page", async () => {
    const api = new FakeApi();
    const { page } = fixturePage("pagination/page-1.html");
    document.querySelector("a.page-next")!.removeAttribute("href");
    document.querySelector("a.page-next")!.setAttribute("role", "button");
    const final = await makeRunner(api, page).runner.start(cfg());
    expect(final).toMatchObject({ status: "completed", stopReason: "content_unchanged", page: 1 });
  });

  it("refuses an unsafe next control and keeps already-saved records as partial", async () => {
    const api = new FakeApi();
    const { page } = fixturePage("pagination/page-1.html");
    const final = await makeRunner(api, page).runner.start(cfg({ nextSelector: "button.buy" }));
    expect(final).toMatchObject({ status: "partial", stopReason: "next_unsafe", recordsFound: 4 });
  });

  it("stops after repeated pages with no new records", async () => {
    const api = new FakeApi();
    const { page } = fixturePage("pagination/page-1.html");
    let n = 0;
    page.goTo = async () => {
      loadFixture("pagination/page-1.html");
      window.history.replaceState(null, "", `/pagination/page-1.html?p=${++n}`);
    };
    const final = await makeRunner(api, page).runner.start(cfg({ maxPages: 10 }));
    expect(final).toMatchObject({ stopReason: "no_new_records", page: 3, recordsFound: 4 });
  });

  it("reports API failures at start without throwing", async () => {
    const api = new FakeApi();
    api.failCreate = true;
    const { page } = fixturePage("pagination/page-1.html");
    const { runner } = makeRunner(api, page);
    const final = await runner.start(cfg());
    expect(final).toMatchObject({ phase: "done", status: "failed" });
    expect(final.error).toMatch(/Cannot reach/);
    expect(runner.busy).toBe(false);
  });
});

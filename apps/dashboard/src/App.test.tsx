import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApiError, parseApiResponse, type Entitlements } from "@scoutscrape/contracts";
import App from "./App";
import { canCreateProject, LOCKED } from "./entitlements";
import { isHttpUrl } from "./api";

const DEV: Entitlements = {
  plan: "development",
  max_saved_projects: null,
  pagination_enabled: true,
  max_pages_per_run: 50,
  infinite_scroll_enabled: true,
  scheduler_enabled: true,
  xlsx_export_enabled: true,
  advanced_cleanup_enabled: true,
  run_history_enabled: true,
};
const FREE: Entitlements = { ...DEV, plan: "free", max_saved_projects: 3, xlsx_export_enabled: false, run_history_enabled: false };

const PROJECT = {
  id: "p1",
  name: "Shop",
  start_url: "http://localhost:8000/products.html",
  origin: "http://localhost:8000",
  description: null,
  created_at: "2026-12-18T00:00:00Z",
  updated_at: "2026-12-18T00:00:00Z",
  run_count: 1,
  schema: {
    item_selector: "article.product-card",
    record_key_field: "url",
    fields: [{ name: "title", field_type: "text", selector: "h2", relative_to_item: true }],
    pagination: { next_selector: null, max_pages: 5, delay_ms: 1500 },
  },
};
const RUN = {
  id: "r1",
  project_id: "p1",
  project_name: "Shop",
  status: "completed",
  cancel_requested: false,
  created_at: "2026-12-18T00:00:00Z",
  started_at: "2026-12-18T00:00:00Z",
  finished_at: "2026-12-18T00:00:05Z",
  updated_at: "2026-12-18T00:00:05Z",
  pages_visited: 1,
  records_found: 1,
  duplicates_skipped: 0,
  rows_dropped: 0,
  error_code: null,
  error_message: null,
  config: {},
};

function mockApi(ent: Entitlements, projects: unknown[] = [PROJECT]) {
  const json = (body: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/health") return json({ status: "ok", version: "0.1.0", schema_version: 1 });
    if (url === "/api/entitlements") return json(ent);
    if (url === "/api/projects" && (!init || init.method === "GET")) return json(projects);
    if (url.startsWith("/api/runs?")) return json([RUN]);
    if (url.startsWith("/api/runs/r1/records"))
      return json({
        total: 1,
        offset: 0,
        limit: 50,
        columns: ["title"],
        items: [{ id: 1, record_key: "k", source_url: PROJECT.start_url, page_number: 1, scraped_at: "", data: { title: "Blue Mug" } }],
      });
    return json({ error: { code: "not_found", message: url } }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("dashboard", () => {
  it("shows projects, runs, records and all export formats with dev entitlements", async () => {
    mockApi(DEV);
    render(<App />);
    expect(await screen.findByText("Local API connected")).toBeTruthy();
    fireEvent.click(await screen.findByText("Shop"));
    expect(await screen.findByText("Blue Mug")).toBeTruthy();
    expect(screen.getByText("Export CSV").getAttribute("href")).toBe("/api/runs/r1/export?format=csv");
    expect(screen.getByText("Export XLSX").getAttribute("href")).toBe("/api/runs/r1/export?format=xlsx");
    expect(screen.getByText("Open in Chrome")).toBeTruthy();
  });

  it("gates XLSX and project creation through the central entitlements", async () => {
    mockApi(FREE, [PROJECT, { ...PROJECT, id: "p2" }, { ...PROJECT, id: "p3" }]);
    render(<App />);
    fireEvent.click((await screen.findAllByText("Shop"))[0]);
    const xlsx = await screen.findByText("Export XLSX (Pro)");
    expect((xlsx as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect((screen.getByText("Create project") as HTMLButtonElement).disabled).toBe(true));
  });

  it("reports an offline API instead of an empty dashboard", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))));
    render(<App />);
    expect(await screen.findByText("Local API offline")).toBeTruthy();
    expect(screen.getByText(/Cannot reach the local API/)).toBeTruthy();
  });
});

describe("helpers", () => {
  it("canCreateProject respects limits", () => {
    expect(canCreateProject(DEV, 100)).toBe(true);
    expect(canCreateProject(FREE, 2)).toBe(true);
    expect(canCreateProject(FREE, 3)).toBe(false);
    expect(canCreateProject(LOCKED, 0)).toBe(false);
  });

  it("isHttpUrl accepts only http(s)", () => {
    expect(isHttpUrl("https://a.com/x")).toBe(true);
    expect(isHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isHttpUrl("chrome://settings")).toBe(false);
    expect(isHttpUrl("not a url")).toBe(false);
  });

  it("parseApiResponse throws typed errors", async () => {
    const res = new Response(JSON.stringify({ error: { code: "x_code", message: "Nope" } }), { status: 409 });
    await expect(parseApiResponse(res)).rejects.toMatchObject({ status: 409, code: "x_code", message: "Nope" });
    await expect(parseApiResponse(new Response("boom", { status: 500 }))).rejects.toBeInstanceOf(ApiError);
  });
});

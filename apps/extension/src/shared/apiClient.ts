/**
 * Extension-side client for the local API. It only ever talks to a loopback
 * URL; the bearer token lives in chrome.storage.local and is never logged or
 * placed in page DOM or URLs.
 */
import {
  ApiError,
  DEFAULT_API_URL,
  parseApiResponse,
  type BatchResult,
  type CleanupOptions,
  type Entitlements,
  type ExtractionSchema,
  type Project,
  type RecordIn,
  type Run,
} from "@scoutscrape/contracts";

export interface Connection {
  apiUrl: string;
  token: string | null;
}

export function isLoopbackUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost") && u.pathname === "/";
  } catch {
    return false;
  }
}

export async function loadConnection(): Promise<Connection> {
  const s = await chrome.storage.local.get(["apiUrl", "token"]);
  return { apiUrl: (s.apiUrl as string) || DEFAULT_API_URL, token: (s.token as string) || null };
}

export async function saveConnection(c: Partial<Connection>): Promise<void> {
  await chrome.storage.local.set(c);
}

export async function clearToken(): Promise<void> {
  await chrome.storage.local.remove("token");
}

function extensionId(): string {
  try {
    return chrome.runtime.id;
  } catch {
    return "unknown";
  }
}

export class ApiClient {
  constructor(
    private readonly conn: Connection,
    private readonly fetchImpl: typeof fetch = (...a) => fetch(...a),
  ) {}

  private async call<T>(method: string, path: string, body?: unknown, auth = true): Promise<T> {
    const base = this.conn.apiUrl.replace(/\/+$/, "");
    if (!isLoopbackUrl(`${base}/`)) throw new ApiError(0, "api_not_local", "The API URL must be http://127.0.0.1:<port> or http://localhost:<port>.");
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (auth && this.conn.token) headers.Authorization = `Bearer ${this.conn.token}`;
    let res: Response;
    try {
      res = await this.fetchImpl(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw new ApiError(
        0,
        "api_unreachable",
        `Cannot reach the local ScoutScrape API at ${base}. Start it with scripts\\dev.ps1. If it is running, make sure extension ID ${extensionId()} is allowed (SCOUTSCRAPE_EXTENSION_IDS).`,
      );
    }
    return parseApiResponse<T>(res);
  }

  pair = (code: string) => this.call<{ token: string }>("POST", "/api/extension/pair", { code }, false);
  whoami = () => this.call<{ paired: boolean }>("GET", "/api/extension/whoami");
  entitlements = () => this.call<Entitlements>("GET", "/api/entitlements");
  listProjects = () => this.call<Project[]>("GET", "/api/projects");
  getProject = (id: string) => this.call<Project>("GET", `/api/projects/${encodeURIComponent(id)}`);
  createProject = (name: string, start_url: string) => this.call<Project>("POST", "/api/projects", { name, start_url });
  saveSchema = (id: string, schema: ExtractionSchema) =>
    this.call<Project>("PUT", `/api/projects/${encodeURIComponent(id)}`, { schema });
  setStartUrl = (id: string, start_url: string) => this.call<Project>("PUT", `/api/projects/${encodeURIComponent(id)}`, { start_url });
  createRun = (body: { project_id: string; start_url: string; max_pages: number; delay_ms: number; cleanup?: CleanupOptions }) =>
    this.call<Run>("POST", "/api/runs", body);
  getRun = (id: string) => this.call<Run>("GET", `/api/runs/${encodeURIComponent(id)}`);
  updateRun = (id: string, patch: { status?: string; pages_visited?: number; error_code?: string; error_message?: string }) =>
    this.call<Run>("PATCH", `/api/runs/${encodeURIComponent(id)}`, patch);
  postBatch = (id: string, records: RecordIn[]) =>
    this.call<BatchResult>("POST", `/api/runs/${encodeURIComponent(id)}/records:batch`, { records });
}

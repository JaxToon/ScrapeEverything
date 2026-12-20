/**
 * Extension-side client for the local API. It only ever talks to a loopback
 * URL. There is no pairing: Chrome adds Origin: chrome-extension://<id> to these
 * requests and the API trusts the fixed ScoutScrape extension ID.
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
  const s = await chrome.storage.local.get(["apiUrl"]);
  return { apiUrl: (s.apiUrl as string) || DEFAULT_API_URL };
}

export async function saveConnection(c: Partial<Connection>): Promise<void> {
  await chrome.storage.local.set(c);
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

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const base = this.conn.apiUrl.replace(/\/+$/, "");
    if (!isLoopbackUrl(`${base}/`)) throw new ApiError(0, "api_not_local", "The API URL must be http://127.0.0.1:<port> or http://localhost:<port>.");
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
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

  whoami = () => this.call<{ connected: boolean; version: string }>("GET", "/api/extension/whoami");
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

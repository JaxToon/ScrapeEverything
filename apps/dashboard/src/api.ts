/** Typed client for the local API (same origin; proxied by Vite in development). */
import {
  parseApiResponse,
  type Entitlements,
  type PairingStatus,
  type Project,
  type RecordPage,
  type Run,
} from "@scoutscrape/contracts";

export interface SettingsInfo {
  version: string;
  data_dir: string;
  db_path: string;
  schema_version: number;
  extension_origins: string[];
  api_url: string;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return parseApiResponse<T>(res);
}

export const api = {
  health: () => call<{ status: string; version: string; schema_version: number }>("GET", "/api/health"),
  entitlements: () => call<Entitlements>("GET", "/api/entitlements"),
  settings: () => call<SettingsInfo>("GET", "/api/settings"),
  listProjects: () => call<Project[]>("GET", "/api/projects"),
  createProject: (name: string, start_url: string, description?: string) =>
    call<Project>("POST", "/api/projects", { name, start_url, description: description || null }),
  updateProject: (id: string, patch: { name?: string; start_url?: string; description?: string }) =>
    call<Project>("PUT", `/api/projects/${encodeURIComponent(id)}`, patch),
  deleteProject: (id: string) => call<void>("DELETE", `/api/projects/${encodeURIComponent(id)}`),
  listRuns: (projectId: string) => call<Run[]>("GET", `/api/runs?project_id=${encodeURIComponent(projectId)}`),
  cancelRun: (id: string) => call<Run>("POST", `/api/runs/${encodeURIComponent(id)}/cancel`),
  deleteRun: (id: string) => call<void>("DELETE", `/api/runs/${encodeURIComponent(id)}`),
  records: (id: string, offset: number, limit: number) =>
    call<RecordPage>("GET", `/api/runs/${encodeURIComponent(id)}/records?offset=${offset}&limit=${limit}`),
  exportUrl: (id: string, format: "csv" | "xlsx" | "json") =>
    `/api/runs/${encodeURIComponent(id)}/export?format=${format}`,
  pairingStatus: () => call<PairingStatus>("GET", "/api/pairing/status"),
  createPairingCode: () => call<{ code: string; expires_at: string }>("POST", "/api/pairing/code"),
  unpair: () => call<void>("DELETE", "/api/pairing"),
};

export function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return (u.protocol === "http:" || u.protocol === "https:") && !!u.hostname;
  } catch {
    return false;
  }
}

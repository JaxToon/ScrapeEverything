/**
 * Local API contracts. Mirrors apps/api/app/schemas.py (snake_case JSON on the wire).
 */
import { z } from "zod";

export const DEFAULT_API_URL = "http://127.0.0.1:8765";
export const HARD_MAX_PAGES = 50;
export const DEFAULT_MAX_PAGES = 5;
export const DEFAULT_DELAY_MS = 1500;
export const META_COLUMNS = ["_source_url", "_page_number", "_scraped_at"] as const;

export const FieldTypeZ = z.enum(["text", "link", "image"]);
export type FieldType = z.infer<typeof FieldTypeZ>;

export const FIELD_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _\-]{0,63}$/;

export const FieldDefZ = z.object({
  name: z.string().regex(FIELD_NAME_RE, "Use letters, digits, space, '_' or '-' (max 64)"),
  field_type: FieldTypeZ,
  selector: z.string().min(1).max(2000),
  relative_to_item: z.boolean(),
  explanation: z.string().max(1000).nullable().optional(),
});
export type FieldDef = z.infer<typeof FieldDefZ>;

export const PaginationConfigZ = z.object({
  next_selector: z.string().max(2000).nullable(),
  max_pages: z.number().int().min(1).max(HARD_MAX_PAGES),
  delay_ms: z.number().int().min(500).max(30000),
});
export type PaginationConfig = z.infer<typeof PaginationConfigZ>;

export const ExtractionSchemaZ = z
  .object({
    item_selector: z.string().min(1).max(2000).nullable(),
    fields: z.array(FieldDefZ).max(50),
    record_key_field: z.string().nullable(),
    pagination: PaginationConfigZ,
  })
  .superRefine((s, ctx) => {
    const names = s.fields.map((f) => f.name.toLowerCase());
    if (new Set(names).size !== names.length) ctx.addIssue({ code: "custom", message: "Field names must be unique" });
    if (!s.item_selector && s.fields.some((f) => f.relative_to_item))
      ctx.addIssue({ code: "custom", message: "Relative fields need a repeated item selector" });
    if (s.record_key_field && !s.fields.some((f) => f.name === s.record_key_field && f.field_type === "link"))
      ctx.addIssue({ code: "custom", message: "record_key_field must name a link field" });
  });
export type ExtractionSchema = z.infer<typeof ExtractionSchemaZ>;

export const emptySchema = (): ExtractionSchema => ({
  item_selector: null,
  fields: [],
  record_key_field: null,
  pagination: { next_selector: null, max_pages: DEFAULT_MAX_PAGES, delay_ms: DEFAULT_DELAY_MS },
});

export interface Project {
  id: string;
  name: string;
  start_url: string;
  origin: string;
  description: string | null;
  created_at: string;
  updated_at: string;
  schema: ExtractionSchema;
  run_count: number;
}

export type RunStatus = "queued" | "running" | "completed" | "cancelled" | "failed" | "partial";
export const TERMINAL_STATUSES: RunStatus[] = ["completed", "cancelled", "failed", "partial"];

export interface CleanupOptions {
  remove_tracking_params: boolean;
  required_fields: string[];
}

export interface Run {
  id: string;
  project_id: string;
  project_name: string;
  status: RunStatus;
  cancel_requested: boolean;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
  pages_visited: number;
  records_found: number;
  duplicates_skipped: number;
  rows_dropped: number;
  error_code: string | null;
  error_message: string | null;
  config: Record<string, unknown>;
}

export interface RecordIn {
  data: Record<string, string | null>;
  source_url: string;
  page_number: number;
}

export interface BatchResult {
  accepted: number;
  duplicates: number;
  dropped: number;
  records_found: number;
  cancel_requested: boolean;
}

export interface RecordItem {
  id: number;
  record_key: string;
  source_url: string;
  page_number: number;
  scraped_at: string;
  data: Record<string, string | null>;
}

export interface RecordPage {
  total: number;
  offset: number;
  limit: number;
  columns: string[];
  items: RecordItem[];
}

export interface Entitlements {
  plan: string;
  max_saved_projects: number | null;
  pagination_enabled: boolean;
  max_pages_per_run: number;
  infinite_scroll_enabled: boolean;
  scheduler_enabled: boolean;
  xlsx_export_enabled: boolean;
  advanced_cleanup_enabled: boolean;
  run_history_enabled: boolean;
}

export interface PairingStatus {
  paired: boolean;
  paired_at: string | null;
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Parse a fetch Response into JSON or throw a typed ApiError. */
export async function parseApiResponse<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let body: unknown = undefined;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) {
    const err = (body as ApiErrorBody | undefined)?.error;
    throw new ApiError(res.status, err?.code ?? "http_error", err?.message ?? `Request failed (${res.status})`, err?.details);
  }
  return body as T;
}

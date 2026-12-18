/**
 * Extension message contracts (side panel / service worker <-> content script).
 * Every message is validated at runtime with zod before it is acted on.
 */
import { z } from "zod";
import { ExtractionSchemaZ, FieldDefZ, FieldTypeZ } from "./api";

const Selector = z.string().min(1).max(2000);

// ---------- data carried in messages ----------

export interface SelectorDiagnostics {
  selector: string;
  matchCount: number;
  includesTarget: boolean;
  unique: boolean;
  strategy: string;
  stability: number;
  explanation: string;
  warnings: string[];
}

export interface GroupCandidate {
  itemSelector: string;
  itemCount: number;
  relativeSelector: string;
  fieldMatchCount: number;
  score: number;
  reasons: string[];
  samples: (string | null)[];
  warnings: string[];
}

export interface PickResult {
  tag: string;
  textPreview: string;
  suggestedType: z.infer<typeof FieldTypeZ>;
  suggestedName: string;
  pageSelector: SelectorDiagnostics;
  /** Set when the element sits inside an item of the current item selector. */
  inItem: { itemSelector: string; relativeSelector: string; itemCount: number; matchCount: number } | null;
  groups: GroupCandidate[];
}

export type Row = Record<string, string | null>;

export interface Proposal {
  id: string;
  kind: "table" | "article-list" | "list" | "cards" | "repeated" | "fields";
  itemSelector: string | null;
  fields: z.infer<typeof FieldDefZ>[];
  itemCount: number;
  sampleRows: Row[];
  recordKeyField: string | null;
  confidence: number;
  reason: string;
}

export interface FieldStat {
  name: string;
  matched: number;
  empty: number;
}

export interface ExtractionResult {
  ok: boolean;
  url: string;
  rows: Row[];
  itemCount: number;
  fieldStats: FieldStat[];
  warnings: string[];
  error: { code: string; message: string } | null;
}

export interface NextCandidate {
  selector: string;
  text: string;
  href: string | null;
  reason: string;
  safe: boolean;
  safetyReason: string;
}

export interface NextCheck {
  found: boolean;
  disabled: boolean;
  safe: boolean;
  href: string | null;
  text: string;
  reason: string;
}

export interface PageInfo {
  url: string;
  title: string;
  fingerprint: string;
  challenge: string | null;
}

// ---------- requests to the content script ----------

export const ContentRequestZ = z.discriminatedUnion("type", [
  z.object({ type: z.literal("PING") }),
  z.object({
    type: z.literal("START_PICK"),
    mode: z.enum(["click", "similar", "next"]),
    itemSelector: Selector.nullable(),
  }),
  z.object({ type: z.literal("START_RECTANGLE") }),
  z.object({ type: z.literal("CANCEL_SELECTION") }),
  z.object({ type: z.literal("AUTO_DETECT") }),
  z.object({ type: z.literal("PREVIEW"), schema: ExtractionSchemaZ, limit: z.number().int().min(1).max(100) }),
  z.object({ type: z.literal("EXTRACT"), schema: ExtractionSchemaZ }),
  z.object({ type: z.literal("FIND_NEXT") }),
  z.object({ type: z.literal("CHECK_NEXT"), selector: Selector }),
  z.object({ type: z.literal("CLICK_NEXT"), selector: Selector }),
  z.object({ type: z.literal("HIGHLIGHT"), selector: Selector, scope: Selector.nullable() }),
  z.object({ type: z.literal("CLEAR_HIGHLIGHT") }),
  z.object({ type: z.literal("PAGE_INFO") }),
  z.object({
    type: z.literal("EVALUATE_GROUP"),
    itemSelector: Selector,
    relativeSelector: Selector,
  }),
]);
export type ContentRequest = z.infer<typeof ContentRequestZ>;

// ---------- events from the content script ----------

export type ContentEvent =
  | { type: "PICK_RESULT"; mode: "click" | "similar" | "next"; result: PickResult; next: NextCheck | null }
  | { type: "RECT_RESULT"; proposals: Proposal[]; elementCount: number }
  | { type: "SELECTION_ENDED"; reason: "cancelled" | "completed" };

export const ContentEventTypeZ = z.object({ type: z.enum(["PICK_RESULT", "RECT_RESULT", "SELECTION_ENDED"]) });

// ---------- side panel <-> service worker ----------

export const RunStartZ = z.object({
  type: z.literal("RUN_START"),
  projectId: z.string().min(1).max(64),
  tabId: z.number().int().nonnegative(),
  maxPages: z.number().int().min(1).max(50),
  delayMs: z.number().int().min(500).max(30000),
  nextSelector: Selector.nullable(),
  schema: ExtractionSchemaZ,
});

export const WorkerRequestZ = z.discriminatedUnion("type", [
  RunStartZ,
  z.object({ type: z.literal("RUN_CANCEL") }),
  z.object({ type: z.literal("RUN_STATE") }),
]);
export type WorkerRequest = z.infer<typeof WorkerRequestZ>;

export type RunPhase = "idle" | "starting" | "extracting" | "navigating" | "waiting" | "finishing" | "done";

export interface RunState {
  phase: RunPhase;
  runId: string | null;
  projectId: string | null;
  page: number;
  maxPages: number;
  recordsFound: number;
  duplicates: number;
  status: string | null;
  stopReason: string | null;
  error: string | null;
  warnings: string[];
}

export const idleRunState = (): RunState => ({
  phase: "idle",
  runId: null,
  projectId: null,
  page: 0,
  maxPages: 0,
  recordsFound: 0,
  duplicates: 0,
  status: null,
  stopReason: null,
  error: null,
  warnings: [],
});

/** Shape every response uses: either ok + data or an error. */
export type Reply<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
export const okReply = <T>(data: T): Reply<T> => ({ ok: true, data });
export const errReply = (code: string, message: string): Reply<never> => ({ ok: false, error: { code, message } });

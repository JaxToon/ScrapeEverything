/**
 * Extraction run orchestration (current page + user-confirmed pagination).
 * Pure logic with injected dependencies so it can be unit-tested; the
 * service worker supplies real chrome/tab/API implementations.
 *
 * Stops on: page limit, missing/disabled/unsafe next control, unchanged
 * URL/content, two consecutive pages without new records, access challenge,
 * extraction failure, API errors, or cancellation (panel or dashboard).
 */
import type {
  BatchResult,
  ExtractionResult,
  ExtractionSchema,
  NextCheck,
  PageInfo,
  RecordIn,
  Run,
  RunState,
} from "@scoutscrape/contracts";
import { idleRunState } from "@scoutscrape/contracts";

export const BATCH_SIZE = 100;
export const NO_NEW_PAGES_LIMIT = 2;

export interface RunnerDeps {
  api: {
    createRun(body: { project_id: string; start_url: string; max_pages: number; delay_ms: number }): Promise<Run>;
    postBatch(runId: string, records: RecordIn[]): Promise<BatchResult>;
    updateRun(runId: string, patch: { status?: string; pages_visited?: number; error_code?: string; error_message?: string }): Promise<Run>;
    getRun(runId: string): Promise<Run>;
  };
  page: {
    info(): Promise<PageInfo>;
    extract(schema: ExtractionSchema): Promise<ExtractionResult>;
    checkNext(selector: string): Promise<NextCheck>;
    goTo(url: string): Promise<void>;
    clickNext(selector: string): Promise<void>;
  };
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  onState(state: RunState): void;
}

export interface RunConfig {
  projectId: string;
  schema: ExtractionSchema;
  maxPages: number;
  delayMs: number;
  nextSelector: string | null;
}

class StopRun extends Error {
  constructor(
    public code: string,
    message: string,
    public failure: boolean,
  ) {
    super(message);
  }
}

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });
}

export class Runner {
  private state: RunState = idleRunState();
  private abort = new AbortController();

  constructor(private readonly deps: RunnerDeps) {}

  get current(): RunState {
    return this.state;
  }

  get busy(): boolean {
    return !["idle", "done"].includes(this.state.phase);
  }

  cancel(): void {
    this.abort.abort();
  }

  private set(patch: Partial<RunState>): void {
    this.state = { ...this.state, ...patch };
    this.deps.onState(this.state);
  }

  private checkCancelled(): void {
    if (this.abort.signal.aborted) throw new StopRun("cancelled", "Cancelled by the user.", false);
  }

  async start(cfg: RunConfig): Promise<RunState> {
    if (this.busy) throw new Error("A run is already in progress.");
    this.abort = new AbortController();
    this.state = { ...idleRunState(), phase: "starting", projectId: cfg.projectId, maxPages: cfg.maxPages };
    this.deps.onState(this.state);
    const { api, page } = this.deps;

    let runId: string;
    try {
      const first = await page.info();
      const run = await api.createRun({ project_id: cfg.projectId, start_url: first.url, max_pages: cfg.maxPages, delay_ms: cfg.delayMs });
      runId = run.id;
      this.set({ runId, status: "running" });
    } catch (e) {
      this.set({ phase: "done", status: "failed", error: e instanceof Error ? e.message : String(e) });
      return this.state;
    }

    let status = "completed";
    let errorCode: string | undefined;
    let errorMessage: string | undefined;
    let noNewStreak = 0;
    let stopReason = "page_limit";
    try {
      for (let n = 1; ; n++) {
        this.checkCancelled();
        const info = await page.info();
        if (info.challenge) throw new StopRun("access_challenge", `Stopped: ${info.challenge} ScoutScrape does not bypass access checks.`, true);

        this.set({ phase: "extracting", page: n });
        const result = await page.extract(cfg.schema);
        if (!result.ok) throw new StopRun(result.error?.code ?? "extraction_failed", result.error?.message ?? "Extraction failed.", true);
        if (result.warnings.length) this.set({ warnings: [...new Set([...this.state.warnings, ...result.warnings])].slice(0, 10) });

        let accepted = 0;
        for (let i = 0; i < result.rows.length; i += BATCH_SIZE) {
          const records = result.rows.slice(i, i + BATCH_SIZE).map((data) => ({ data, source_url: result.url, page_number: n }));
          const b = await api.postBatch(runId, records);
          accepted += b.accepted;
          this.set({ recordsFound: b.records_found, duplicates: this.state.duplicates + b.duplicates });
          if (b.cancel_requested) this.abort.abort();
        }
        await api.updateRun(runId, { pages_visited: n });
        this.checkCancelled();

        if (n >= cfg.maxPages) {
          stopReason = cfg.maxPages === 1 ? "single_page" : "page_limit";
          break;
        }
        if (!cfg.nextSelector) {
          stopReason = "single_page";
          break;
        }
        noNewStreak = accepted === 0 ? noNewStreak + 1 : 0;
        if (noNewStreak >= NO_NEW_PAGES_LIMIT) {
          stopReason = "no_new_records";
          break;
        }
        const next = await page.checkNext(cfg.nextSelector);
        if (!next.found) {
          stopReason = "next_not_found";
          break;
        }
        if (next.disabled) {
          stopReason = "next_disabled";
          break;
        }
        if (!next.safe) throw new StopRun("next_unsafe", `Stopped before clicking the next control: ${next.reason}`, true);
        if (next.href && next.href === info.url) {
          stopReason = "url_unchanged";
          break;
        }

        this.set({ phase: "waiting" });
        await this.deps.sleep(cfg.delayMs, this.abort.signal);
        this.checkCancelled();
        const remote = await api.getRun(runId);
        if (remote.cancel_requested) this.abort.abort();
        this.checkCancelled();

        this.set({ phase: "navigating" });
        if (next.href) await page.goTo(next.href);
        else await page.clickNext(cfg.nextSelector);
        const after = await page.info();
        if (after.url === info.url && after.fingerprint === info.fingerprint) {
          stopReason = "content_unchanged";
          break;
        }
      }
    } catch (e) {
      if (e instanceof StopRun) {
        stopReason = e.code;
        if (e.code === "cancelled") status = "cancelled";
        else if (e.failure) {
          status = this.state.recordsFound > 0 ? "partial" : "failed";
          errorCode = e.code;
          errorMessage = e.message;
        }
      } else {
        status = this.state.recordsFound > 0 ? "partial" : "failed";
        errorCode = "runner_error";
        errorMessage = e instanceof Error ? e.message : String(e);
        stopReason = "error";
      }
    }

    this.set({ phase: "finishing" });
    try {
      const final = await api.updateRun(runId, {
        status,
        pages_visited: this.state.page,
        ...(errorCode ? { error_code: errorCode, error_message: errorMessage } : {}),
      });
      status = final.status;
      if (final.error_message && !errorMessage) errorMessage = final.error_message;
    } catch (e) {
      errorMessage = errorMessage ?? (e instanceof Error ? e.message : String(e));
    }
    this.set({ phase: "done", status, stopReason, error: errorMessage ?? null });
    return this.state;
  }
}

export const STOP_REASON_TEXT: Record<string, string> = {
  single_page: "Extracted the current page.",
  page_limit: "Reached the page limit.",
  next_not_found: "No next control on the last page.",
  next_disabled: "The next control is disabled (last page).",
  no_new_records: "Stopped: pages stopped producing new records.",
  url_unchanged: "Stopped: the next link points to the same page.",
  content_unchanged: "Stopped: the page did not change after moving to the next page.",
  cancelled: "Cancelled.",
  access_challenge: "Stopped: the site presented an access check.",
  next_unsafe: "Stopped: the next control did not look like safe navigation.",
  error: "Stopped because of an error.",
};

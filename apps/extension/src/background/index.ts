/**
 * Service worker: toolbar action -> side panel, tab context capture, and the
 * run orchestrator. It never reads page content itself; it asks the content
 * script (injected only into origins the user granted).
 */
import {
  errReply,
  idleRunState,
  okReply,
  WorkerRequestZ,
  type ContentRequest,
  type ExtractionResult,
  type NextCheck,
  type PageInfo,
  type Reply,
  type RunState,
  type WorkerRequest,
} from "@scoutscrape/contracts";
import { ApiClient, loadConnection } from "../shared/apiClient";
import { ensureContentScript, hasAccess, siteSupport } from "../shared/permissions";
import { abortableSleep, Runner, type RunnerDeps } from "./runner";

const NAV_TIMEOUT_MS = 30_000;
const CLICK_SETTLE_MS = 1_500;

// The toolbar gesture opens the panel and records which tab the user means.
chrome.action.onClicked.addListener((tab) => {
  if (tab.windowId !== undefined) void chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => undefined);
  void chrome.storage.session.set({ tabContext: { tabId: tab.id ?? null, windowId: tab.windowId, url: tab.url ?? null, at: Date.now() } });
});

async function send<T>(tabId: number, msg: ContentRequest): Promise<T> {
  const reply = (await chrome.tabs.sendMessage(tabId, msg)) as Reply<T> | undefined;
  if (!reply) throw new Error("The page did not respond. Reload the page and try again.");
  if (!reply.ok) throw new Error(reply.error.message);
  return reply.data;
}

function waitForNavigation(tabId: number, start: () => Promise<unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    let sawLoading = false;
    const done = (err?: Error) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      err ? reject(err) : resolve();
    };
    const timer = setTimeout(() => done(new Error("The next page took too long to load.")), NAV_TIMEOUT_MS);
    const onUpdated = (id: number, info: chrome.tabs.OnUpdatedInfo) => {
      if (id !== tabId) return;
      if (info.status === "loading") sawLoading = true;
      if (info.status === "complete" && sawLoading) done();
    };
    const onRemoved = (id: number) => id === tabId && done(new Error("The tab was closed."));
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    start().catch((e) => done(e instanceof Error ? e : new Error(String(e))));
  });
}

function tabPage(tabId: number, origin: string): RunnerDeps["page"] {
  const ensure = async () => {
    const tab = await chrome.tabs.get(tabId);
    const s = siteSupport(tab.url);
    if (!s.supported || s.origin !== origin) throw new Error(`The tab left ${origin}; ScoutScrape only has access to that site.`);
    if (!(await hasAccess(s.pattern!))) throw new Error("Site access was revoked.");
    await ensureContentScript(tabId);
  };
  return {
    info: async () => {
      await ensure();
      return send<PageInfo>(tabId, { type: "PAGE_INFO" });
    },
    extract: async (schema) => {
      await ensure();
      return send<ExtractionResult>(tabId, { type: "EXTRACT", schema });
    },
    checkNext: async (selector) => {
      await ensure();
      return send<NextCheck>(tabId, { type: "CHECK_NEXT", selector });
    },
    goTo: async (url) => {
      if (new URL(url).origin !== origin) throw new Error("The next page is on a different site.");
      await waitForNavigation(tabId, () => chrome.tabs.update(tabId, { url }));
    },
    clickNext: async (selector) => {
      await ensure();
      await send(tabId, { type: "CLICK_NEXT", selector });
      await new Promise((r) => setTimeout(r, CLICK_SETTLE_MS));
      const tab = await chrome.tabs.get(tabId);
      if (tab.status === "loading") await waitForNavigation(tabId, async () => undefined);
    },
  };
}

let runner: Runner | null = null;
let keepAlive: ReturnType<typeof setInterval> | null = null;

function publish(state: RunState): void {
  void chrome.storage.session.set({ runState: state });
  chrome.runtime.sendMessage({ type: "RUN_PROGRESS", state }).catch(() => undefined);
  if (state.phase === "done" && keepAlive) {
    clearInterval(keepAlive);
    keepAlive = null;
  }
}

async function handle(req: WorkerRequest): Promise<Reply<unknown>> {
  switch (req.type) {
    case "RUN_STATE": {
      if (runner) return okReply(runner.current);
      const stored = await chrome.storage.session.get("runState");
      return okReply((stored.runState as RunState) ?? idleRunState());
    }
    case "RUN_CANCEL":
      runner?.cancel();
      return okReply({ cancelling: !!runner?.busy });
    case "RUN_START": {
      if (runner?.busy) return errReply("run_in_progress", "A run is already in progress.");
      const conn = await loadConnection();
      if (!conn.token) return errReply("not_paired", "Pair the extension with the dashboard first.");
      const tab = await chrome.tabs.get(req.tabId);
      const site = siteSupport(tab.url);
      if (!site.supported) return errReply("unsupported_page", site.reason ?? "Unsupported page.");
      if (!(await hasAccess(site.pattern!))) return errReply("no_site_access", "Enable ScoutScrape on this site first.");
      runner = new Runner({ api: new ApiClient(conn), page: tabPage(req.tabId, site.origin!), sleep: abortableSleep, onState: publish });
      // Calling an extension API periodically keeps the service worker alive during long waits.
      keepAlive = setInterval(() => void chrome.runtime.getPlatformInfo(), 20_000);
      void runner.start({
        projectId: req.projectId,
        schema: req.schema,
        maxPages: req.maxPages,
        delayMs: req.delayMs,
        nextSelector: req.nextSelector,
      });
      return okReply({ started: true });
    }
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || sender.tab) return false; // extension pages only
  const parsed = WorkerRequestZ.safeParse(msg);
  if (!parsed.success) return false; // not for the worker (e.g. panel-only events)
  handle(parsed.data).then(sendResponse, (e) => sendResponse(errReply("worker_error", e instanceof Error ? e.message : String(e))));
  return true;
});

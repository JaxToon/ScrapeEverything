import { useCallback, useEffect, useMemo, useState } from "react";
import {
  emptySchema,
  ExtractionSchemaZ,
  idleRunState,
  type ContentEvent,
  type ContentRequest,
  type Entitlements,
  type ExtractionResult,
  type ExtractionSchema,
  type FieldDef,
  type FieldType,
  type GroupCandidate,
  type NextCandidate,
  type NextCheck,
  type PickResult,
  type Project,
  type Proposal,
  type Reply,
  type RunState,
} from "@scoutscrape/contracts";
import { ApiClient, isLoopbackUrl, loadConnection, saveConnection, type Connection } from "../shared/apiClient";
import { ensureContentScript, hasAccess, requestAccess, revokeAccess, siteSupport } from "../shared/permissions";
import { STOP_REASON_TEXT } from "../background/runner";

type Mode = null | "click" | "similar" | "rectangle" | "next";
type Msg = { kind: "error" | "info"; text: string } | null;
interface PendingNext {
  selector: string;
  text: string;
  href: string | null;
  safe: boolean;
  reason: string;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export default function App() {
  const [conn, setConn] = useState<Connection | null>(null);
  const api = useMemo(() => (conn ? new ApiClient(conn) : null), [conn]);
  const [apiState, setApiState] = useState<ApiState>("checking");
  const [apiError, setApiError] = useState<string | null>(null);
  const [ent, setEnt] = useState<Entitlements | null>(null);
  const [tab, setTab] = useState<{ tabId: number | null; url: string | null }>({ tabId: null, url: null });
  const site = siteSupport(tab.url);
  const [access, setAccess] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const project = projects.find((p) => p.id === projectId) ?? null;
  const [schema, setSchema] = useState<ExtractionSchema>(emptySchema());
  const [dirty, setDirty] = useState(false);
  const [mode, setMode] = useState<Mode>(null);
  const [pick, setPick] = useState<{ mode: string; result: PickResult } | null>(null);
  const [proposals, setProposals] = useState<Proposal[] | null>(null);
  const [nextCands, setNextCands] = useState<NextCandidate[] | null>(null);
  const [pendingNext, setPendingNext] = useState<PendingNext | null>(null);
  const [preview, setPreview] = useState<ExtractionResult | null>(null);
  const [run, setRun] = useState<RunState>(idleRunState());
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);

  // ---------- connection ----------
  const refreshApi = useCallback(async (c: Connection) => {
    setConn(c);
    setApiState("checking");
    const client = new ApiClient(c);
    try {
      await client.whoami(); // connects automatically: the API recognises this extension's origin
      const [e, p] = await Promise.all([client.entitlements(), client.listProjects()]);
      setEnt(e);
      setProjects(p);
      setApiError(null);
      setApiState("connected");
    } catch (err) {
      const code = (err as { code?: string }).code;
      setApiError(errText(err));
      setApiState(code === "origin_not_allowed" || code === "extension_only" ? "rejected" : "offline");
    }
  }, []);

  useEffect(() => {
    void loadConnection().then(refreshApi);
  }, [refreshApi]);

  // ---------- tab context ----------
  const refreshTab = useCallback(async () => {
    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!active?.id) return setTab({ tabId: null, url: null });
    const stored = (await chrome.storage.session.get("tabContext")).tabContext as { tabId: number; url: string | null } | undefined;
    const url = active.url ?? (stored?.tabId === active.id ? stored.url : null);
    setTab({ tabId: active.id, url: url ?? null });
  }, []);

  useEffect(() => {
    void refreshTab();
    const onActivated = () => void refreshTab();
    const onUpdated = (_id: number, info: chrome.tabs.OnUpdatedInfo) => {
      if (info.url || info.status === "complete") void refreshTab();
    };
    const onSession = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (changes.tabContext) void refreshTab();
    };
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.storage.session.onChanged.addListener(onSession);
    return () => {
      chrome.tabs.onActivated.removeListener(onActivated);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.storage.session.onChanged.removeListener(onSession);
    };
  }, [refreshTab]);

  useEffect(() => {
    if (!site.pattern) return setAccess(false);
    const check = () => void hasAccess(site.pattern!).then(setAccess, () => setAccess(false));
    check();
    chrome.permissions.onAdded.addListener(check);
    chrome.permissions.onRemoved.addListener(check);
    return () => {
      chrome.permissions.onAdded.removeListener(check);
      chrome.permissions.onRemoved.removeListener(check);
    };
  }, [site.pattern]);

  // Pick the project for this site automatically when there is exactly one.
  useEffect(() => {
    if (projectId || !site.origin) return;
    const forSite = projects.filter((p) => p.origin === site.origin);
    if (forSite.length === 1) setProjectId(forSite[0].id);
  }, [projects, site.origin, projectId]);

  useEffect(() => {
    if (project) {
      setSchema(project.schema);
      setDirty(false);
    }
  }, [project?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- messages from content script and worker ----------
  useEffect(() => {
    const listener = (m: { type?: string }, sender: chrome.runtime.MessageSender) => {
      if (sender.id !== chrome.runtime.id) return;
      if (m.type === "RUN_PROGRESS" && !sender.tab) return setRun((m as { state: RunState }).state);
      if (!sender.tab || sender.tab.id !== tab.tabId) return;
      const ev = m as ContentEvent;
      if (ev.type === "PICK_RESULT") {
        setMode(null);
        if (ev.mode === "next") {
          const n = ev.next as NextCheck;
          setPendingNext({ selector: ev.result.pageSelector.selector, text: n.text, href: n.href, safe: n.safe && !n.disabled, reason: n.reason });
        } else setPick({ mode: ev.mode, result: ev.result });
      } else if (ev.type === "RECT_RESULT") {
        setMode(null);
        setProposals(ev.proposals);
        if (!ev.proposals.length) setMsg({ kind: "info", text: "No visible data elements were inside the rectangle." });
      } else if (ev.type === "SELECTION_ENDED") setMode(null);
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, [tab.tabId]);

  useEffect(() => {
    chrome.runtime.sendMessage({ type: "RUN_STATE" }).then(
      (r: Reply<RunState>) => {
        if (r?.ok) setRun(r.data);
      },
      () => undefined,
    );
  }, []);

  // ---------- helpers ----------
  async function content<T>(m: ContentRequest): Promise<T> {
    if (!tab.tabId || !site.pattern) throw new Error("No supported page selected.");
    if (!(await hasAccess(site.pattern))) throw new Error("Enable ScoutScrape on this site first.");
    await ensureContentScript(tab.tabId);
    const r = (await chrome.tabs.sendMessage(tab.tabId, m)) as Reply<T>;
    if (!r?.ok) throw new Error(r ? r.error.message : "The page did not respond.");
    return r.data;
  }

  async function act(fn: () => Promise<unknown>) {
    setMsg(null);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setMsg({ kind: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const update = (fn: (s: ExtractionSchema) => ExtractionSchema) => {
    setSchema((s) => fn(s));
    setDirty(true);
    setPreview(null);
  };

  const uniqueFieldName = (name: string, s: ExtractionSchema) => {
    const used = new Set(s.fields.map((f) => f.name.toLowerCase()));
    let n = name;
    for (let i = 2; used.has(n.toLowerCase()); i++) n = `${name}_${i}`;
    return n;
  };

  function addField(f: FieldDef) {
    update((s) => ({ ...s, fields: [...s.fields, { ...f, name: uniqueFieldName(f.name, s) }] }));
    setPick(null);
  }

  function applyGroup(g: GroupCandidate, name: string, type: FieldType) {
    const replacing = !!schema.item_selector && schema.item_selector !== g.itemSelector;
    if (replacing && schema.fields.some((f) => f.relative_to_item)) {
      if (!confirm("Use this new repeated group? Existing per-item fields will be removed.")) return;
    }
    update((s) => {
      const kept = replacing ? s.fields.filter((f) => !f.relative_to_item) : s.fields;
      const base = { ...s, item_selector: g.itemSelector, fields: kept, record_key_field: replacing ? null : s.record_key_field };
      const field: FieldDef = {
        name: uniqueFieldName(name, base),
        field_type: type,
        selector: g.relativeSelector,
        relative_to_item: true,
        explanation: g.reasons.join("; "),
      };
      return { ...base, fields: [...kept, field] };
    });
    setPick(null);
  }

  function applyProposal(p: Proposal) {
    if (schema.fields.length && !confirm("Replace the current fields with this proposal?")) return;
    update((s) => ({ ...s, item_selector: p.itemSelector, fields: p.fields, record_key_field: p.recordKeyField }));
    setProposals(null);
    void act(() => content({ type: "CLEAR_HIGHLIGHT" }));
  }

  async function save(): Promise<Project> {
    if (!api || !project) throw new Error("Choose a project first.");
    const parsed = ExtractionSchemaZ.safeParse(schema);
    if (!parsed.success) throw new Error(parsed.error.issues.map((i) => i.message).join("; "));
    const saved = await api.saveSchema(project.id, parsed.data);
    setProjects((ps) => ps.map((p) => (p.id === saved.id ? saved : p)));
    setDirty(false);
    return saved;
  }

  async function startRun() {
    if (!project || !tab.tabId) throw new Error("Choose a project and a page.");
    if (project.origin !== site.origin) throw new Error(`This project targets ${project.origin}, but the page is on ${site.origin}.`);
    if (dirty) await save();
    const paginate = !!schema.pagination.next_selector && !!ent?.pagination_enabled;
    const maxPages = paginate ? Math.min(schema.pagination.max_pages, ent!.max_pages_per_run) : 1;
    const r = (await chrome.runtime.sendMessage({
      type: "RUN_START",
      projectId: project.id,
      tabId: tab.tabId,
      maxPages,
      delayMs: schema.pagination.delay_ms,
      nextSelector: paginate ? schema.pagination.next_selector : null,
      schema,
    })) as Reply<unknown>;
    if (!r?.ok) throw new Error(r ? r.error.message : "The background worker did not respond.");
  }

  const running = !["idle", "done"].includes(run.phase);
  const ready = apiState === "connected" && site.supported && access;
  const showOnPage = (selector: string, scope: string | null = null) => act(() => content({ type: "HIGHLIGHT", selector, scope }));

  // ---------- render ----------
  return (
    <div className="panel">
      <header>
        <strong>ScoutScrape</strong>
        <span className={`dot ${apiState}`}>{API_STATE_LABEL[apiState]}</span>
      </header>
      {msg && (
        <div className={`msg ${msg.kind}`} role="alert">
          {msg.text}{" "}
          <button className="link" onClick={() => setMsg(null)}>
            dismiss
          </button>
        </div>
      )}

      {(apiState === "offline" || apiState === "rejected") && conn && (
        <ConnectionHelp conn={conn} state={apiState} error={apiError} onRetry={refreshApi} />
      )}

      <section>
        <h2>1. Site access</h2>
        {tab.url && (
          <p className="url" title={tab.url}>
            {tab.url}
          </p>
        )}
        {!site.supported ? (
          <p className="muted">{site.reason}</p>
        ) : access ? (
          <>
            <p>
              ✓ Access granted to <code>{site.origin}</code>
            </p>
            <button
              className="danger"
              onClick={() =>
                act(async () => {
                  await content({ type: "CANCEL_SELECTION" }).catch(() => undefined);
                  await content({ type: "CLEAR_HIGHLIGHT" }).catch(() => undefined);
                  await revokeAccess(site.pattern!);
                  setAccess(false);
                  setMode(null);
                })
              }
            >
              Revoke site access
            </button>
          </>
        ) : (
          <>
            <p className="muted">
              ScoutScrape needs permission to read <b>{site.origin}</b> only. It reads the page only while you select or extract, and
              keeps results on this computer. You can revoke access at any time.
            </p>
            <button
              className="primary"
              onClick={() => {
                // Must be called directly in the click handler (user gesture).
                requestAccess(site.pattern!).then(
                  async (granted) => {
                    setAccess(granted);
                    if (granted && tab.tabId) await ensureContentScript(tab.tabId);
                    if (!granted) setMsg({ kind: "info", text: "Access was not granted." });
                  },
                  (e) => setMsg({ kind: "error", text: errText(e) }),
                );
              }}
            >
              Enable on this site
            </button>
          </>
        )}
      </section>

      {apiState === "connected" && site.supported && (
        <ProjectPicker
          projects={projects}
          origin={site.origin!}
          value={projectId}
          onChange={(id) => {
            setProjectId(id);
            setPick(null);
            setProposals(null);
            setPreview(null);
          }}
          onCreate={(name) =>
            act(async () => {
              const p = await api!.createProject(name, tab.url!);
              setProjects((ps) => [p, ...ps]);
              setProjectId(p.id);
            })
          }
        />
      )}

      {ready && project && (
        <>
          {project.origin !== site.origin && (
            <div className="msg error">
              This project targets {project.origin}. Open a page on that site, or create a project for {site.origin}.
            </div>
          )}
          <section>
            <h2>3. Select data</h2>
            <div className="modes">
              {(["click", "similar", "rectangle"] as const).map((m) => (
                <button
                  key={m}
                  className={mode === m ? "active" : ""}
                  disabled={busy || running}
                  onClick={() =>
                    act(async () => {
                      setPick(null);
                      setProposals(null);
                      if (m === "rectangle") await content({ type: "START_RECTANGLE" });
                      else await content({ type: "START_PICK", mode: m, itemSelector: schema.item_selector });
                      setMode(m);
                    })
                  }
                >
                  {{ click: "Click", similar: "Similar", rectangle: "Rectangle" }[m]}
                </button>
              ))}
              <button
                disabled={busy || running}
                onClick={() =>
                  act(async () => {
                    setPick(null);
                    const p = await content<Proposal[]>({ type: "AUTO_DETECT" });
                    setProposals(p);
                    if (!p.length) setMsg({ kind: "info", text: "No tables, lists or repeated cards were detected on this page." });
                  })
                }
              >
                Auto Detect
              </button>
            </div>
            {mode && (
              <p className="hint">
                {mode === "rectangle" ? "Drag a rectangle on the page." : "Hover the page and click an element."} Page clicks are paused until
                you pick or press Esc.{" "}
                <button
                  className="link"
                  onClick={() =>
                    act(async () => {
                      await content({ type: "CANCEL_SELECTION" });
                      setMode(null);
                    })
                  }
                >
                  Cancel
                </button>
              </p>
            )}
            {pick && (
              <PickCard
                pick={pick}
                onAddPage={(name, type) =>
                  addField({
                    name,
                    field_type: type,
                    selector: pick.result.pageSelector.selector,
                    relative_to_item: false,
                    explanation: pick.result.pageSelector.explanation,
                  })
                }
                onAddRelative={(name, type) =>
                  addField({
                    name,
                    field_type: type,
                    selector: pick.result.inItem!.relativeSelector,
                    relative_to_item: true,
                    explanation: "Inside the current repeated item",
                  })
                }
                onUseGroup={applyGroup}
                onShow={showOnPage}
                onClose={() => setPick(null)}
              />
            )}
            {proposals && proposals.length > 0 && (
              <div className="cards">
                <h3>Proposals</h3>
                {proposals.map((p) => (
                  <ProposalCard key={p.id} p={p} onShow={() => showOnPage(p.itemSelector ?? p.fields[0].selector)} onUse={() => applyProposal(p)} />
                ))}
                <button className="link" onClick={() => setProposals(null)}>
                  Close proposals
                </button>
              </div>
            )}
          </section>

          <FieldsEditor schema={schema} update={update} />

          <section>
            <h2>5. Pagination (optional)</h2>
            {!ent?.pagination_enabled ? (
              <p className="muted">Pagination is a Pro feature (test price Rp79.000/month). Current-page extraction is available.</p>
            ) : (
              <>
                {schema.pagination.next_selector ? (
                  <p>
                    Next control: <code>{schema.pagination.next_selector}</code>{" "}
                    <button className="link" onClick={() => showOnPage(schema.pagination.next_selector!)}>
                      show
                    </button>
                    <button className="link danger" onClick={() => update((s) => ({ ...s, pagination: { ...s.pagination, next_selector: null } }))}>
                      remove
                    </button>
                  </p>
                ) : (
                  <p className="muted">Without a next control only the current page is extracted.</p>
                )}
                <div className="row">
                  <button disabled={busy || running} onClick={() => act(async () => setNextCands(await content<NextCandidate[]>({ type: "FIND_NEXT" })))}>
                    Detect next button
                  </button>
                  <button
                    disabled={busy || running}
                    onClick={() =>
                      act(async () => {
                        await content({ type: "START_PICK", mode: "next", itemSelector: null });
                        setMode("next");
                      })
                    }
                  >
                    Pick next button
                  </button>
                </div>
                {nextCands && (
                  <ul className="plain">
                    {nextCands.length === 0 && <li className="muted">No next control detected. Try “Pick next button”.</li>}
                    {nextCands.map((c) => (
                      <li key={c.selector}>
                        “{c.text}” <small className="muted">{c.reason}</small>{" "}
                        <button
                          className="link"
                          onClick={() => {
                            setPendingNext({ selector: c.selector, text: c.text, href: c.href, safe: c.safe, reason: c.safetyReason });
                            setNextCands(null);
                          }}
                        >
                          choose
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {pendingNext && (
                  <NextConfirm
                    pending={pendingNext}
                    onShow={() => showOnPage(pendingNext.selector)}
                    onConfirm={() => {
                      update((s) => ({ ...s, pagination: { ...s.pagination, next_selector: pendingNext.selector } }));
                      setPendingNext(null);
                      void act(() => content({ type: "CLEAR_HIGHLIGHT" }));
                    }}
                    onCancel={() => setPendingNext(null)}
                  />
                )}
                <div className="row">
                  <label>
                    Max pages
                    <input
                      type="number"
                      min={1}
                      max={ent.max_pages_per_run}
                      value={schema.pagination.max_pages}
                      onChange={(e) =>
                        update((s) => ({
                          ...s,
                          pagination: { ...s.pagination, max_pages: Math.max(1, Math.min(ent.max_pages_per_run, Number(e.target.value) || 1)) },
                        }))
                      }
                    />
                  </label>
                  <label>
                    Delay (ms)
                    <input
                      type="number"
                      min={500}
                      max={30000}
                      step={500}
                      value={schema.pagination.delay_ms}
                      onChange={(e) =>
                        update((s) => ({
                          ...s,
                          pagination: { ...s.pagination, delay_ms: Math.max(500, Math.min(30000, Number(e.target.value) || 1500)) },
                        }))
                      }
                    />
                  </label>
                </div>
              </>
            )}
          </section>

          <section>
            <h2>6. Preview &amp; run</h2>
            <div className="row">
              <button
                disabled={busy || !schema.fields.length}
                onClick={() => act(async () => setPreview(await content<ExtractionResult>({ type: "PREVIEW", schema, limit: 10 })))}
              >
                Preview rows
              </button>
              <button disabled={busy || !dirty} onClick={() => act(save)}>
                {dirty ? "Save to project" : "Saved"}
              </button>
              <button
                className="primary"
                disabled={busy || running || !schema.fields.length || project.origin !== site.origin}
                onClick={() => act(startRun)}
              >
                Run extraction
              </button>
            </div>
            {preview && <PreviewTable result={preview} schema={schema} />}
            <RunStatus run={run} onCancel={() => void chrome.runtime.sendMessage({ type: "RUN_CANCEL" })} dashboardUrl={conn?.apiUrl ?? ""} />
          </section>
        </>
      )}

      {apiState === "connected" && (
        <footer>
          <button className="link" onClick={() => conn && chrome.tabs.create({ url: conn.apiUrl })}>
            Open dashboard
          </button>
        </footer>
      )}
    </div>
  );
}

type ApiState = "checking" | "connected" | "offline" | "rejected";
const API_STATE_LABEL: Record<ApiState, string> = {
  checking: "Connecting…",
  connected: "Connected",
  offline: "App not running",
  rejected: "Not allowed",
};

/** Shown only when the automatic connection fails. No pairing: just start the app and retry. */
function ConnectionHelp(props: { conn: Connection; state: "offline" | "rejected"; error: string | null; onRetry: (c: Connection) => void }) {
  const [apiUrl, setApiUrl] = useState(props.conn.apiUrl);
  const [error, setError] = useState<string | null>(null);
  const retry = async () => {
    setError(null);
    const base = apiUrl.replace(/\/+$/, "");
    if (!isLoopbackUrl(`${base}/`)) return setError("Use http://127.0.0.1:<port> (local only).");
    await saveConnection({ apiUrl: base });
    props.onRetry({ apiUrl: base });
  };
  return (
    <section>
      <h2>Connect to ScoutScrape</h2>
      {props.state === "offline" ? (
        <p className="muted">
          The ScoutScrape app is not running on this computer. Start it (<code>scripts\dev.ps1</code>), then click Retry. The
          extension connects automatically.
        </p>
      ) : (
        <p className="muted">
          The local app refused this extension. Its ID (<code>{chrome.runtime.id}</code>) must be listed in{" "}
          <code>SCOUTSCRAPE_EXTENSION_IDS</code>.
        </p>
      )}
      {props.error && <p className="error-text">{props.error}</p>}
      <details>
        <summary>Advanced</summary>
        <label>
          Local API URL
          <input value={apiUrl} onChange={(e) => setApiUrl(e.target.value)} />
        </label>
      </details>
      <div className="row">
        <button className="primary" onClick={() => void retry()}>
          Retry
        </button>
      </div>
      {error && <p className="error-text">{error}</p>}
    </section>
  );
}

function ProjectPicker(props: {
  projects: Project[];
  origin: string;
  value: string | null;
  onChange: (id: string | null) => void;
  onCreate: (name: string) => void;
}) {
  const [name, setName] = useState("");
  const forSite = props.projects.filter((p) => p.origin === props.origin);
  const others = props.projects.filter((p) => p.origin !== props.origin);
  return (
    <section>
      <h2>2. Project</h2>
      <select value={props.value ?? ""} onChange={(e) => props.onChange(e.target.value || null)} aria-label="Project">
        <option value="">— choose a project —</option>
        {forSite.length > 0 && (
          <optgroup label="This site">
            {forSite.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </optgroup>
        )}
        {others.length > 0 && (
          <optgroup label="Other sites">
            {others.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.origin})
              </option>
            ))}
          </optgroup>
        )}
      </select>
      <div className="row">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New project name" maxLength={120} />
        <button onClick={() => props.onCreate(name.trim() || new URL(props.origin).hostname)}>Create for this page</button>
      </div>
    </section>
  );
}

function Diagnostics({ d }: { d: PickResult["pageSelector"] }) {
  return (
    <div className="diag">
      <code>{d.selector}</code>
      <div className="muted">
        {d.matchCount} match{d.matchCount === 1 ? "" : "es"} · {d.strategy} · stability {Math.round(d.stability * 100)}%
      </div>
      {d.warnings.map((w) => (
        <div key={w} className="warn">
          ⚠ {w}
        </div>
      ))}
    </div>
  );
}

function PickCard(props: {
  pick: { mode: string; result: PickResult };
  onAddPage: (name: string, type: FieldType) => void;
  onAddRelative: (name: string, type: FieldType) => void;
  onUseGroup: (g: GroupCandidate, name: string, type: FieldType) => void;
  onShow: (selector: string, scope?: string | null) => void;
  onClose: () => void;
}) {
  const r = props.pick.result;
  const [name, setName] = useState(r.suggestedName);
  const [type, setType] = useState<FieldType>(r.suggestedType);
  const [showGroups, setShowGroups] = useState(props.pick.mode === "similar");
  return (
    <div className="card">
      <div className="row spread">
        <b>Selected &lt;{r.tag}&gt;</b>
        <button className="link" onClick={props.onClose}>
          close
        </button>
      </div>
      <p className="preview-text">“{r.textPreview || "(no text)"}”</p>
      <div className="row">
        <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Field name" />
        <select value={type} onChange={(e) => setType(e.target.value as FieldType)} aria-label="Field type">
          <option value="text">text</option>
          <option value="link">link</option>
          <option value="image">image</option>
        </select>
      </div>
      {r.inItem && (
        <button className="primary" onClick={() => props.onAddRelative(name, type)}>
          Add per-item field (found in {r.inItem.matchCount}/{r.inItem.itemCount} items)
        </button>
      )}
      <Diagnostics d={r.pageSelector} />
      <button onClick={() => props.onAddPage(name, type)}>Add as single page field</button>
      <div>
        <button className="link" onClick={() => setShowGroups(!showGroups)}>
          {showGroups ? "Hide" : "Find"} similar elements ({r.groups.length} candidate{r.groups.length === 1 ? "" : "s"})
        </button>
        {showGroups && r.groups.length === 0 && <p className="muted">No repeated structure found around this element.</p>}
        {showGroups &&
          r.groups.map((g, i) => (
            <div key={g.itemSelector} className={`group ${i === 0 ? "best" : ""}`}>
              <div>
                <b>{g.itemCount} items</b> · score {g.score.toFixed(2)} · field in {g.fieldMatchCount}
              </div>
              <code>{g.itemSelector}</code> → <code>{g.relativeSelector}</code>
              <div className="muted">Samples: {g.samples.slice(0, 3).map((s) => s ?? "—").join(" | ")}</div>
              {g.warnings.map((w) => (
                <div key={w} className="warn">
                  ⚠ {w}
                </div>
              ))}
              <div className="row">
                <button className="link" onClick={() => props.onShow(g.itemSelector)}>
                  show on page
                </button>
                <button onClick={() => props.onUseGroup(g, name, type)}>Use this group</button>
              </div>
            </div>
          ))}
      </div>
    </div>
  );
}

function ProposalCard({ p, onShow, onUse }: { p: Proposal; onShow: () => void; onUse: () => void }) {
  const cols = p.fields.map((f) => f.name);
  return (
    <div className="card">
      <div className="row spread">
        <b>
          {p.kind} · {p.itemCount} item{p.itemCount === 1 ? "" : "s"}
        </b>
        <span className="muted">confidence {Math.round(p.confidence * 100)}%</span>
      </div>
      <p className="muted">{p.reason}</p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {p.sampleRows.slice(0, 3).map((r, i) => (
              <tr key={i}>
                {cols.map((c) => (
                  <td key={c}>{r[c] ?? "—"}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row">
        <button className="link" onClick={onShow}>
          show on page
        </button>
        <button className="primary" onClick={onUse}>
          Use proposal
        </button>
      </div>
    </div>
  );
}

function FieldsEditor({ schema, update }: { schema: ExtractionSchema; update: (fn: (s: ExtractionSchema) => ExtractionSchema) => void }) {
  const setType = (i: number, t: FieldType) =>
    update((s) => ({
      ...s,
      record_key_field: s.record_key_field === s.fields[i].name && t !== "link" ? null : s.record_key_field,
      fields: s.fields.map((x, j) => (j === i ? { ...x, field_type: t } : x)),
    }));
  const rename = (i: number, name: string) =>
    update((s) => ({
      ...s,
      record_key_field: s.record_key_field === s.fields[i].name ? name : s.record_key_field,
      fields: s.fields.map((x, j) => (j === i ? { ...x, name } : x)),
    }));
  const remove = (i: number) =>
    update((s) => ({
      ...s,
      record_key_field: s.record_key_field === s.fields[i].name ? null : s.record_key_field,
      fields: s.fields.filter((_, j) => j !== i),
    }));
  return (
    <section>
      <h2>4. Fields</h2>
      {schema.item_selector ? (
        <p>
          Repeated item: <code>{schema.item_selector}</code>{" "}
          <button
            className="link danger"
            onClick={() => update((s) => ({ ...s, item_selector: null, record_key_field: null, fields: s.fields.filter((f) => !f.relative_to_item) }))}
          >
            clear
          </button>
        </p>
      ) : (
        <p className="muted">No repeated item yet: each page yields one record. Use Similar, Rectangle or Auto Detect for lists.</p>
      )}
      {schema.fields.length === 0 && <p className="muted">No fields yet.</p>}
      {schema.fields.map((f, i) => (
        <div key={i} className="field">
          <input value={f.name} onChange={(e) => rename(i, e.target.value)} aria-label="Field name" />
          <select value={f.field_type} onChange={(e) => setType(i, e.target.value as FieldType)} aria-label="Field type">
            <option value="text">text</option>
            <option value="link">link</option>
            <option value="image">image</option>
          </select>
          <span className="badge">{f.relative_to_item ? "per item" : "page"}</span>
          {f.field_type === "link" && (
            <label className="key" title="Deduplicate records by this URL">
              <input type="radio" checked={schema.record_key_field === f.name} onChange={() => update((s) => ({ ...s, record_key_field: f.name }))} /> key
            </label>
          )}
          <button className="link danger" onClick={() => remove(i)} aria-label={`Remove ${f.name}`}>
            ✕
          </button>
          <code className="sel" title={f.explanation ?? ""}>
            {f.selector}
          </code>
        </div>
      ))}
      {schema.fields.some((f) => f.field_type === "link") && (
        <p className="muted small">
          Duplicates are detected by the “key” link when set, otherwise by all field values.{" "}
          {schema.record_key_field && (
            <button className="link" onClick={() => update((s) => ({ ...s, record_key_field: null }))}>
              use all values
            </button>
          )}
        </p>
      )}
    </section>
  );
}

function NextConfirm(props: { pending: PendingNext; onShow: () => void; onConfirm: () => void; onCancel: () => void }) {
  const [ok, setOk] = useState(false);
  const p = props.pending;
  return (
    <div className="card">
      <b>Next control: “{p.text || "(no label)"}”</b>
      <code>{p.selector}</code>
      <div className="muted">{p.href ? `Goes to ${p.href}` : "Click-only control"}</div>
      <div className={p.safe ? "muted" : "warn"}>
        {p.safe ? "✓ " : "⚠ "}
        {p.reason}
      </div>
      <button className="link" onClick={props.onShow}>
        show on page
      </button>
      <label className="check">
        <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} disabled={!p.safe} /> I confirm this is the page’s Next
        control
      </label>
      <div className="row">
        <button className="primary" disabled={!ok || !p.safe} onClick={props.onConfirm}>
          Use as next control
        </button>
        <button onClick={props.onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function PreviewTable({ result, schema }: { result: ExtractionResult; schema: ExtractionSchema }) {
  if (!result.ok) return <div className="msg error">{result.error?.message}</div>;
  const cols = schema.fields.map((f) => f.name);
  return (
    <div>
      <p className="muted">
        {result.itemCount} item{result.itemCount === 1 ? "" : "s"} on this page · showing {result.rows.length}
      </p>
      {result.warnings.map((w) => (
        <div key={w} className="warn">
          ⚠ {w}
        </div>
      ))}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result.rows.map((r, i) => (
              <tr key={i}>
                {cols.map((c) => (
                  <td key={c}>{r[c] ?? "—"}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function RunStatus({ run, onCancel, dashboardUrl }: { run: RunState; onCancel: () => void; dashboardUrl: string }) {
  if (run.phase === "idle") return null;
  const active = run.phase !== "done";
  return (
    <div className={`card run ${run.status ?? ""}`} aria-live="polite">
      <div className="row spread">
        <b>{active ? `Running · ${run.phase}` : `Run ${run.status}`}</b>
        {active && (
          <button className="danger" onClick={onCancel}>
            Cancel run
          </button>
        )}
      </div>
      <div>
        Page {run.page}/{run.maxPages} · {run.recordsFound} records · {run.duplicates} duplicates skipped
      </div>
      {!active && run.stopReason && <div className="muted">{STOP_REASON_TEXT[run.stopReason] ?? run.stopReason}</div>}
      {run.error && <div className="error-text">{run.error}</div>}
      {run.warnings.map((w) => (
        <div key={w} className="warn">
          ⚠ {w}
        </div>
      ))}
      {!active && (
        <button className="link" onClick={() => chrome.tabs.create({ url: dashboardUrl })}>
          View results in dashboard
        </button>
      )}
    </div>
  );
}

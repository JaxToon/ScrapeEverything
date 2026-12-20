import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { Entitlements, Project } from "@scoutscrape/contracts";
import { api, isHttpUrl } from "./api";
import { canCreateProject, EntitlementsProvider, LOCKED, PRO_PRICING_NOTE, useEntitlements } from "./entitlements";
import { ProjectView } from "./ProjectView";
import { SettingsView } from "./SettingsView";

type View = { kind: "project"; id: string } | { kind: "settings" } | { kind: "home" };

export default function App() {
  const [online, setOnline] = useState<boolean | null>(null);
  const [ent, setEnt] = useState<Entitlements>(LOCKED);
  const [projects, setProjects] = useState<Project[]>([]);
  const [view, setView] = useState<View>({ kind: "home" });
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      await api.health();
      setOnline(true);
      const [e, p] = await Promise.all([api.entitlements(), api.listProjects()]);
      setEnt(e);
      setProjects(p);
    } catch (err) {
      setOnline(false);
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const current = view.kind === "project" ? projects.find((p) => p.id === view.id) : undefined;

  return (
    <EntitlementsProvider value={ent}>
      <div className="app">
        <header className="topbar">
          <strong className="brand">ScoutScrape</strong>
          <span className={`status ${online ? "ok" : online === false ? "bad" : ""}`} role="status">
            {online === null ? "Connecting…" : online ? "Local API connected" : "Local API offline"}
          </span>
          <span className="plan" title={PRO_PRICING_NOTE}>
            Plan: {ent.plan}
          </span>
          <button className="link" onClick={() => setView({ kind: "settings" })}>
            Settings
          </button>
        </header>
        <div className="layout">
          <aside className="sidebar">
            <NewProjectForm
              projectCount={projects.length}
              onCreated={(p) => {
                setProjects((ps) => [p, ...ps]);
                setView({ kind: "project", id: p.id });
              }}
            />
            <h2 className="section-title">Projects</h2>
            {projects.length === 0 && <p className="muted">No projects yet.</p>}
            <ul className="project-list">
              {projects.map((p) => (
                <li key={p.id}>
                  <button
                    className={view.kind === "project" && view.id === p.id ? "active" : ""}
                    onClick={() => setView({ kind: "project", id: p.id })}
                  >
                    <span>{p.name}</span>
                    <small>{p.origin}</small>
                  </button>
                </li>
              ))}
            </ul>
          </aside>
          <main className="main">
            {online === false && (
              <div className="alert error">
                Cannot reach the local API ({error}). Start it with <code>scripts\dev.ps1</code> and reload.
              </div>
            )}
            {view.kind === "settings" && <SettingsView />}
            {view.kind === "project" && current && (
              <ProjectView
                key={current.id}
                project={current}
                onChanged={refresh}
                onDeleted={() => {
                  setView({ kind: "home" });
                  void refresh();
                }}
              />
            )}
            {view.kind === "home" && <Welcome />}
          </main>
        </div>
      </div>
    </EntitlementsProvider>
  );
}

function NewProjectForm({ projectCount, onCreated }: { projectCount: number; onCreated: (p: Project) => void }) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const allowed = canCreateProject(useEntitlements(), projectCount);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!isHttpUrl(url)) return setError("Enter a full http(s) URL, e.g. https://example.com/list");
    setBusy(true);
    try {
      const p = await api.createProject(name.trim() || new URL(url).hostname, url.trim());
      setName("");
      setUrl("");
      onCreated(p);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="new-project" onSubmit={submit} aria-label="New project">
      <h2 className="section-title">New project</h2>
      <label>
        Website URL
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/listing" required />
      </label>
      <label>
        Name (optional)
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
      </label>
      <button type="submit" disabled={busy || !allowed}>
        Create project
      </button>
      {!allowed && <p className="muted">Saved-project limit reached for your plan. {PRO_PRICING_NOTE}</p>}
      {error && <p className="error-text">{error}</p>}
    </form>
  );
}

function Welcome() {
  return (
    <section className="card">
      <h1>Point at the data you want</h1>
      <ol className="steps">
        <li>Create a project with the website URL, then choose <b>Open in Chrome</b>.</li>
        <li>On the page, click the ScoutScrape toolbar icon to open the side panel.</li>
        <li>
          Click <b>Enable on this site</b>. ScoutScrape asks for access to that one origin only.
        </li>
        <li>Select fields with Click, Similar, Rectangle or Auto Detect, then preview the rows.</li>
        <li>Run the extraction. Results are saved on this computer and appear here for export.</li>
      </ol>
      <p className="muted">
        First time? Open <b>Settings</b> to see how to install the Chrome extension. It connects automatically.
      </p>
    </section>
  );
}

import { useCallback, useEffect, useState } from "react";
import { TERMINAL_STATUSES, type Project, type RecordPage, type Run } from "@scoutscrape/contracts";
import { api } from "./api";
import { PRO_PRICING_NOTE, useEntitlements } from "./entitlements";

const PAGE = 50;

export function ProjectView({
  project,
  onChanged,
  onDeleted,
}: {
  project: Project;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const [runs, setRuns] = useState<Run[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ent = useEntitlements();

  const loadRuns = useCallback(async () => {
    try {
      const r = await api.listRuns(project.id);
      setRuns(r);
      setSelected((s) => s ?? r[0]?.id ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [project.id]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  const anyActive = runs.some((r) => !TERMINAL_STATUSES.includes(r.status));
  useEffect(() => {
    const t = window.setInterval(() => void loadRuns(), anyActive ? 1500 : 8000);
    return () => window.clearInterval(t);
  }, [anyActive, loadRuns]);

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await loadRuns();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const s = project.schema;
  return (
    <div className="stack">
      <section className="card">
        <div className="row spread">
          <div>
            <h1>{project.name}</h1>
            <p className="muted">
              {project.start_url} · origin <code>{project.origin}</code>
            </p>
          </div>
          <div className="row">
            <button onClick={() => window.open(project.start_url, "_blank", "noopener,noreferrer")}>Open in Chrome</button>
            <button
              className="danger"
              onClick={() => {
                if (confirm(`Delete "${project.name}" and all its runs?`))
                  void api.deleteProject(project.id).then(onDeleted, (e) => setError(String(e.message ?? e)));
              }}
            >
              Delete
            </button>
          </div>
        </div>
        {error && <div className="alert error">{error}</div>}
      </section>

      <section className="card">
        <div className="row spread">
          <h2>Extraction schema</h2>
          <button className="link" onClick={onChanged}>
            Refresh
          </button>
        </div>
        {s.fields.length === 0 ? (
          <p className="muted">
            No fields yet. Open the site in Chrome, open the ScoutScrape side panel, select this project and pick fields.
          </p>
        ) : (
          <>
            <p>
              Repeated item: <code>{s.item_selector ?? "— (single record per page)"}</code>
              {s.pagination.next_selector && (
                <>
                  {" "}
                  · Next control: <code>{s.pagination.next_selector}</code> (max {s.pagination.max_pages} pages)
                </>
              )}
            </p>
            <table className="grid">
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Type</th>
                  <th>Selector</th>
                  <th>Scope</th>
                </tr>
              </thead>
              <tbody>
                {s.fields.map((f) => (
                  <tr key={f.name}>
                    <td>
                      {f.name}
                      {s.record_key_field === f.name && <span className="badge">record key</span>}
                    </td>
                    <td>{f.field_type}</td>
                    <td>
                      <code title={f.explanation ?? ""}>{f.selector}</code>
                    </td>
                    <td>{f.relative_to_item ? "per item" : "page"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>

      <section className="card">
        <h2>Runs</h2>
        {!ent.run_history_enabled && <p className="muted">Only the latest run is shown on your plan. {PRO_PRICING_NOTE}</p>}
        {runs.length === 0 ? (
          <p className="muted">No runs yet. Start one from the extension side panel.</p>
        ) : (
          <table className="grid">
            <thead>
              <tr>
                <th>Status</th>
                <th>Started</th>
                <th>Pages</th>
                <th>Records</th>
                <th>Duplicates</th>
                <th>Details</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => {
                const active = !TERMINAL_STATUSES.includes(r.status);
                return (
                  <tr key={r.id} className={selected === r.id ? "selected" : ""}>
                    <td>
                      <span className={`pill ${r.status}`}>{r.status}</span>
                      {r.cancel_requested && active && <small> cancelling…</small>}
                    </td>
                    <td>{fmt(r.started_at)}</td>
                    <td>{r.pages_visited}</td>
                    <td>{r.records_found}</td>
                    <td>{r.duplicates_skipped}</td>
                    <td className="details">{r.error_message ?? (r.rows_dropped ? `${r.rows_dropped} empty rows dropped` : "")}</td>
                    <td className="row">
                      <button className="link" onClick={() => setSelected(r.id)}>
                        View
                      </button>
                      {active ? (
                        <button className="link" onClick={() => act(() => api.cancelRun(r.id))}>
                          Cancel
                        </button>
                      ) : (
                        <button
                          className="link danger"
                          onClick={() => confirm("Delete this run and its records?") && act(() => api.deleteRun(r.id))}
                        >
                          Delete
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      {selected && runs.some((r) => r.id === selected) && (
        <RecordsCard run={runs.find((r) => r.id === selected)!} />
      )}
    </div>
  );
}

function RecordsCard({ run }: { run: Run }) {
  const [page, setPage] = useState<RecordPage | null>(null);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const ent = useEntitlements();

  useEffect(() => {
    let alive = true;
    api.records(run.id, offset, PAGE).then(
      (p) => alive && setPage(p),
      (e) => alive && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      alive = false;
    };
  }, [run.id, offset, run.records_found]);

  return (
    <section className="card">
      <div className="row spread">
        <h2>Records ({page?.total ?? run.records_found})</h2>
        <div className="row" aria-label="Export">
          <a className="button" href={api.exportUrl(run.id, "csv")} download>
            Export CSV
          </a>
          <a className="button" href={api.exportUrl(run.id, "json")} download>
            Export JSON
          </a>
          {ent.xlsx_export_enabled ? (
            <a className="button" href={api.exportUrl(run.id, "xlsx")} download>
              Export XLSX
            </a>
          ) : (
            <button disabled title={PRO_PRICING_NOTE}>
              Export XLSX (Pro)
            </button>
          )}
        </div>
      </div>
      {error && <div className="alert error">{error}</div>}
      {page && page.total === 0 && <p className="muted">This run has no records.</p>}
      {page && page.total > 0 && (
        <>
          <div className="table-wrap">
            <table className="grid">
              <thead>
                <tr>
                  {page.columns.map((c) => (
                    <th key={c}>{c}</th>
                  ))}
                  <th>page</th>
                  <th>source</th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((it) => (
                  <tr key={it.id}>
                    {page.columns.map((c) => (
                      <td key={c}>{it.data[c] ?? <span className="muted">—</span>}</td>
                    ))}
                    <td>{it.page_number}</td>
                    <td className="details">{it.source_url}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row">
            <button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
              Previous
            </button>
            <span className="muted">
              {offset + 1}–{Math.min(offset + PAGE, page.total)} of {page.total}
            </span>
            <button disabled={offset + PAGE >= page.total} onClick={() => setOffset(offset + PAGE)}>
              Next
            </button>
          </div>
        </>
      )}
    </section>
  );
}

function fmt(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : "—";
}

import { useEffect, useState } from "react";
import type { PairingStatus } from "@scoutscrape/contracts";
import { api, type SettingsInfo } from "./api";
import { FEATURE_LABELS, PRO_PRICING_NOTE, useEntitlements, type BooleanFeature } from "./entitlements";

export function SettingsView() {
  const [info, setInfo] = useState<SettingsInfo | null>(null);
  const [pairing, setPairing] = useState<PairingStatus | null>(null);
  const [code, setCode] = useState<{ code: string; expires_at: string } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [error, setError] = useState<string | null>(null);
  const ent = useEntitlements();

  const load = () =>
    Promise.all([api.settings(), api.pairingStatus()]).then(
      ([i, p]) => {
        setInfo(i);
        setPairing(p);
      },
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    if (!code) return;
    const t = window.setInterval(() => {
      setNow(Date.now());
      void api.pairingStatus().then(setPairing, () => undefined);
    }, 1000);
    return () => window.clearInterval(t);
  }, [code]);

  const remaining = code ? Math.max(0, Math.round((Date.parse(code.expires_at) - now) / 1000)) : 0;

  return (
    <div className="stack">
      <section className="card">
        <h1>Extension pairing</h1>
        <p>
          The Chrome extension sends extracted records to this computer's local API. Pairing gives it a private token;
          the code below is single-use and expires after 5 minutes.
        </p>
        <p>
          Status:{" "}
          {pairing?.paired ? (
            <b>Paired {pairing.paired_at ? `(${new Date(pairing.paired_at).toLocaleString()})` : ""}</b>
          ) : (
            <b>Not paired</b>
          )}
        </p>
        <div className="row">
          <button
            onClick={() =>
              api.createPairingCode().then(
                (c) => {
                  setCode(c);
                  setNow(Date.now());
                },
                (e) => setError(String(e.message ?? e)),
              )
            }
          >
            Generate pairing code
          </button>
          {pairing?.paired && (
            <button className="danger" onClick={() => api.unpair().then(load, (e) => setError(String(e.message ?? e)))}>
              Unpair extension
            </button>
          )}
        </div>
        {code && remaining > 0 && (
          <p className="pair-code" aria-label="Pairing code">
            {code.code.slice(0, 4)}-{code.code.slice(4)} <small>expires in {remaining}s</small>
          </p>
        )}
        {code && remaining === 0 && <p className="muted">Code expired. Generate a new one.</p>}
        <p className="muted">Enter the code in the extension side panel under “Pair with dashboard”.</p>
        {error && <div className="alert error">{error}</div>}
      </section>

      <section className="card">
        <h2>Plan &amp; features</h2>
        <p>
          Current plan: <b>{ent.plan}</b> · Saved projects: {ent.max_saved_projects ?? "unlimited"} · Max pages per run:{" "}
          {ent.max_pages_per_run}
        </p>
        <ul className="features">
          {(Object.keys(FEATURE_LABELS) as BooleanFeature[]).map((k) => (
            <li key={k}>
              <span className={ent[k] ? "on" : "off"}>{ent[k] ? "✓" : "✗"}</span> {FEATURE_LABELS[k]}
            </li>
          ))}
        </ul>
        <p className="muted">{PRO_PRICING_NOTE}</p>
      </section>

      {info && (
        <section className="card">
          <h2>Local data</h2>
          <dl className="kv">
            <dt>API</dt>
            <dd>
              <code>{info.api_url}</code> (loopback only)
            </dd>
            <dt>Database</dt>
            <dd>
              <code>{info.db_path}</code> (schema v{info.schema_version})
            </dd>
            <dt>Allowed extension</dt>
            <dd>
              <code>{info.extension_origins.join(", ")}</code>
            </dd>
            <dt>Version</dt>
            <dd>{info.version}</dd>
          </dl>
          <p className="muted">No telemetry. Extracted data never leaves this computer.</p>
        </section>
      )}
    </div>
  );
}

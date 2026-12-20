import { useEffect, useState } from "react";
import { api, type SettingsInfo } from "./api";
import { FEATURE_LABELS, PRO_PRICING_NOTE, useEntitlements, type BooleanFeature } from "./entitlements";

export function SettingsView() {
  const [info, setInfo] = useState<SettingsInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ent = useEntitlements();

  useEffect(() => {
    api.settings().then(setInfo, (e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  return (
    <div className="stack">
      <section className="card">
        <h1>Chrome extension</h1>
        <p>
          The ScoutScrape extension connects to this app automatically while it is running. There is nothing to pair or
          type in.
        </p>
        <ol>
          <li>
            Open <code>chrome://extensions</code>, turn on <b>Developer mode</b>, click <b>Load unpacked</b> and choose{" "}
            <code>apps\extension\dist</code>.
          </li>
          <li>Click the ScoutScrape icon on a website. The side panel shows “Connected”.</li>
        </ol>
        <p className="muted">
          Only the official ScoutScrape extension ID is accepted; websites and other extensions are refused.
        </p>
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

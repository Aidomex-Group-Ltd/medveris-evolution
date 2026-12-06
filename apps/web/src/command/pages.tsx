import { Fragment, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { COMMAND_BUILTIN_ROLES, COMMAND_PERMISSIONS, COMMAND_PERMISSION_LABELS, COMMAND_OWNER_ROLE, type CommandEnvironment } from "@medveris/authz/command";
import {
  BarList,
  commandAction,
  formatNumber,
  formatPercent,
  formatTime,
  Kpi,
  Notice,
  PageHead,
  Panel,
  QueryState,
  relative,
  roleName,
  SeriesChart,
  SpanPicker,
  Status,
  Unavailable,
  useActionRunner,
  useCommand,
  useCommandQuery,
  useEventStream,
  useLiveOverview,
  type Envelope,
} from "./core";

function useSpan(initial = "1h"): [string, (value: string) => void] {
  return useState(initial);
}

function withQuery(path: string, ...parts: string[]): string {
  const query = parts.filter(Boolean).join("&");
  return query ? `${path}?${query}` : path;
}

// ------------------------------------------------------------------------------------------------
// Overview
// ------------------------------------------------------------------------------------------------

export function OverviewPage() {
  const live = useLiveOverview();
  const [span, setSpan] = useSpan();
  const fallback = useCommandQuery<any>(span === "1h" && live.snapshot ? null : `/overview?span=${span}`, [span]);
  const data = span === "1h" && live.snapshot ? live.snapshot : fallback.data;
  const { environment } = useCommand();
  const envs = ((data?.environments ?? []) as any[]).filter((entry) => environment === "all" || entry.environment === environment);
  const totals = envs.reduce((acc, env) => ({
    requests: env.requests === null || acc.requests === null ? null : acc.requests + env.requests,
    errors: env.errors === null || acc.errors === null ? null : acc.errors + env.errors,
  }), { requests: envs.length ? 0 : null, errors: envs.length ? 0 : null } as { requests: number | null; errors: number | null });
  return (
    <div className="cc-stack">
      <PageHead
        title="Platform overview"
        description={data ? `Generated ${relative(data.generatedAt)} · ${span === "1h" && live.snapshot ? "live stream, refreshed every 30 s" : "on demand"}` : "Real Cloudflare telemetry for Medveris Workers"}
        actions={<SpanPicker value={span} onChange={setSpan} />}
      />
      {!data ? <QueryState loading={fallback.loading || (!live.snapshot && span === "1h")} error={fallback.error} code={fallback.code} /> : null}
      {data && !data.telemetry.configured ? <Notice tone="warn">Cloudflare telemetry credentials are not configured for this deployment; metrics are shown as unavailable.</Notice> : null}
      {data && !data.telemetry.metrics.ok ? <Notice tone="warn">Workers metrics are unavailable: {data.telemetry.metrics.error}. Health is reported as unknown rather than healthy.</Notice> : null}
      {data?.telemetry.metrics.stale ? <Notice tone="warn">Showing the last successful metrics snapshot ({relative(data.telemetry.metrics.fetchedAt)}); the latest refresh failed.</Notice> : null}
      {data ? (
        <>
          <div className="cc-grid cc-grid--kpi">
            <Kpi label="Overall platform" value={<Status value={data.overall} />} hint="Worst of the permitted environments" />
            <Kpi label="Requests" value={formatNumber(totals.requests)} hint={`Window: ${span}`} />
            <Kpi label="Error rate" value={formatPercent(totals.requests ? (totals.errors ?? 0) / totals.requests : null)} hint={`${formatNumber(totals.errors)} failed invocations`} />
            <Kpi label="Active incidents" value={formatNumber(data.incidents.length)} hint={<Link to="/command/incidents">Open incidents</Link>} />
          </div>
          <div className="cc-grid cc-grid--2">
            {envs.map((env: any) => (
              <Panel key={env.environment} title={<span className="cc-row">{env.environment} <Status value={env.health} /></span>} actions={<span className="cc-mono cc-small">{env.script}</span>}>
                <div className="cc-grid cc-grid--3" style={{ gap: 8, marginBottom: 10 }}>
                  <div><div className="cc-kpi__label">Worker</div><Status value={env.deployed === null ? "unknown" : env.deployed ? "deployed" : "not-found"} /></div>
                  <div><div className="cc-kpi__label">Database</div><Status value={env.database.state} /> {env.database.latencyMs !== null ? <span className="cc-small cc-muted">{env.database.latencyMs} ms</span> : null}</div>
                  <div><div className="cc-kpi__label">CPU p99</div>{env.cpuTimeP99Ms === null ? "—" : `${env.cpuTimeP99Ms} ms`}</div>
                  <div><div className="cc-kpi__label">Requests</div>{formatNumber(env.requests)}</div>
                  <div><div className="cc-kpi__label">Errors</div>{formatNumber(env.errors)} ({formatPercent(env.errorRate)})</div>
                  <div><div className="cc-kpi__label">Last deploy</div>{env.latestDeployment ? relative(env.latestDeployment.createdOn) : env.deploymentsAvailable ? "none" : "unavailable"}</div>
                </div>
                {env.database.note ? <p className="cc-small cc-muted">{env.database.note}</p> : null}
                <SeriesChart series={env.series} label={`${env.environment} requests and errors`} />
              </Panel>
            ))}
          </div>
          <div className="cc-grid cc-grid--2">
            <Panel title="Recent deployments">
              <ul className="cc-timeline">
                {envs.map((env: any) => (
                  <li key={env.environment}><span className="cc-muted">{env.environment}</span>
                    <span>{env.latestDeployment ? <>{formatTime(env.latestDeployment.createdOn)} · <span className="cc-mono">{env.latestDeployment.versions?.[0]?.versionId?.slice(0, 8)}</span> {env.latestDeployment.message ?? ""}</> : env.deploymentsAvailable ? "No deployments" : <Unavailable what="Deployments" error={null} />}</span>
                  </li>
                ))}
              </ul>
            </Panel>
            <Panel title="Live operational events" actions={<Link to="/command/live" className="cc-small">Open live logs</Link>}>
              {data.issues.length ? (
                <ul className="cc-timeline">
                  {data.issues.slice(0, 6).map((issue: any) => (
                    <li key={issue.fingerprint}><span className="cc-muted">{relative(issue.lastSeen)}</span><span><Status value={issue.classification === "new" ? "warning" : "info"} label={issue.classification} /> {issue.message} <span className="cc-muted">×{issue.count}</span></span></li>
                  ))}
                </ul>
              ) : data.telemetry.issues && !data.telemetry.issues.ok ? <Unavailable what="Workers Logs" error={data.telemetry.issues.error} /> : <p className="cc-muted cc-small">No error events in this window.</p>}
            </Panel>
          </div>
          <p className="cc-small cc-muted">Cloudflare responses are cached for {data.telemetry.cacheTtlSeconds} s and shared by all operators. Workers metrics come from Cloudflare's adaptive (sampled) analytics.</p>
        </>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------
// Live and historical logs
// ------------------------------------------------------------------------------------------------

interface LogEvent { id?: string; timestamp: string; environment: string | null; script: string | null; level: string | null; outcome: string | null; status: number | null; method: string | null; route: string | null; requestId?: string | null; correlationId?: string | null; message?: string; error?: string | null; logs?: Array<{ level: string; message: string }>; exceptions?: Array<{ name: string; message: string }> }

function LogRow({ event }: { event: LogEvent }) {
  const isError = event.level === "error" || (event.outcome && event.outcome !== "ok") || (event.status ?? 0) >= 500 || (event.exceptions?.length ?? 0) > 0;
  const lines = event.logs?.map((log) => `[${log.level}] ${log.message}`) ?? [];
  const text = [event.message, event.error, ...lines, ...(event.exceptions ?? []).map((error) => `${error.name}: ${error.message}`)].filter(Boolean).join("\n");
  return (
    <div className={`cc-log__row${isError ? " cc-log__row--error" : event.level === "warn" ? " cc-log__row--warn" : ""}`}>
      <span>{formatTime(event.timestamp)}</span>
      <span>{event.environment ?? event.script ?? "—"}</span>
      <span>{event.status ?? event.outcome ?? event.level ?? ""}</span>
      <span className="cc-log__msg">{event.method ? `${event.method} ` : ""}{event.route ?? ""}{event.requestId ? `  req=${event.requestId}` : ""}{text ? `\n${text}` : ""}</span>
    </div>
  );
}

export function LivePage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "search" ? "search" : "live";
  const { can } = useCommand();
  return (
    <div className="cc-stack">
      <PageHead title="Live observability" description="Real-time Workers tail and historical Workers Logs" />
      <div className="cc-tabs" role="tablist">
        {can("observability.logs.live") ? <button role="tab" aria-selected={tab === "live"} onClick={() => setParams({ tab: "live" })}>Live stream</button> : null}
        <button role="tab" aria-selected={tab === "search"} onClick={() => setParams({ tab: "search", q: params.get("q") ?? "" })}>Historical search</button>
      </div>
      {tab === "live" && can("observability.logs.live") ? <LiveStream /> : <LogSearch initialQuery={params.get("q") ?? ""} />}
    </div>
  );
}

function LiveStream() {
  const { environments, environment } = useCommand();
  const [env, setEnv] = useState<CommandEnvironment>(environment !== "all" ? environment : environments.includes("production") ? "production" : environments[0]!);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [filter, setFilter] = useState("");
  const [paused, setPaused] = useState(false);
  const [running, setRunning] = useState(false);
  const [events, setEvents] = useState<LogEvent[]>([]);
  const [held, setHeld] = useState<LogEvent[]>([]);
  const [info, setInfo] = useState<string | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const url = running ? `/api/v1/command/logs/live?environment=${env}${errorsOnly ? "&errorsOnly=true" : ""}` : null;
  const stream = useEventStream(url, {
    ready: (data) => setInfo(data?.disclosure ?? null),
    event: (data) => {
      if (pausedRef.current) setHeld((current) => [data, ...current].slice(0, 1000));
      else setEvents((current) => [data, ...current].slice(0, 1000));
    },
    disconnected: (data) => setInfo(data?.reason ?? "Disconnected"),
  });
  const resume = () => {
    setEvents((current) => [...held, ...current].slice(0, 1000));
    setHeld([]);
    setPaused(false);
  };
  const shown = filter ? events.filter((event) => JSON.stringify(event).toLowerCase().includes(filter.toLowerCase())) : events;
  return (
    <Panel title="Live tail" actions={<Status value={running ? (paused ? "paused" : stream.state) : "idle"} label={running ? (paused ? `Paused (${held.length} held)` : stream.state) : "Stopped"} />}>
      <div className="cc-field-row" style={{ marginBottom: 10 }}>
        <label className="cc-label">Environment
          <select className="cc-select" value={env} disabled={running} onChange={(event) => setEnv(event.target.value as CommandEnvironment)}>
            {environments.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
          </select>
        </label>
        <label className="cc-row cc-small"><input type="checkbox" checked={errorsOnly} disabled={running} onChange={(event) => setErrorsOnly(event.target.checked)} /> Errors only</label>
        <label className="cc-label" style={{ flex: 1 }}>Filter shown events
          <input className="cc-input" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="route, message, status…" />
        </label>
        {!running ? <button className="cc-btn cc-btn--primary" onClick={() => { setEvents([]); setHeld([]); setRunning(true); }}>Start stream</button> : (
          <>
            {paused ? <button className="cc-btn" onClick={resume}>Resume</button> : <button className="cc-btn" onClick={() => setPaused(true)}>Pause</button>}
            <button className="cc-btn cc-btn--danger" onClick={() => { setRunning(false); setPaused(false); }}>Stop</button>
          </>
        )}
        <button className="cc-btn cc-btn--ghost" onClick={() => setEvents([])}>Clear</button>
      </div>
      {info ? <Notice>{info}</Notice> : null}
      {running && stream.state === "reconnecting" ? <Notice tone="warn">The live stream disconnected; reconnecting with backoff. Events during the gap are not replayed. Use historical search for them.</Notice> : null}
      <div className="cc-log" aria-live="off" role="log">
        {shown.length ? shown.map((event, index) => <LogRow key={`${event.timestamp}-${index}`} event={event} />) : <p className="cc-muted cc-small" style={{ padding: 10 }}>{running ? "Waiting for invocations…" : "Start the stream to tail the selected Worker."}</p>}
      </div>
      <p className="cc-small cc-muted">Showing {shown.length} of {events.length} buffered events (maximum 1000). Headers, cookies, query strings and personal data are removed on the server.</p>
    </Panel>
  );
}

function LogSearch({ initialQuery }: { initialQuery: string }) {
  const { envQuery } = useCommand();
  const [span, setSpan] = useSpan();
  const [q, setQ] = useState(initialQuery);
  const [level, setLevel] = useState("");
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [requestId, setRequestId] = useState(/^[A-Za-z0-9-]{6,80}$/.test(initialQuery) && /\d/.test(initialQuery) ? initialQuery : "");
  const [submitted, setSubmitted] = useState(0);
  const query = useMemo(() => {
    const params = new URLSearchParams({ span, limit: "200" });
    if (q.trim() && !requestId) params.set("q", q.trim());
    if (level) params.set("level", level);
    if (errorsOnly) params.set("errorsOnly", "true");
    if (requestId) params.set("requestId", requestId);
    return [params.toString(), envQuery].filter(Boolean).join("&");
  }, [submitted, span, envQuery]);
  const result = useCommandQuery<{ logs: Envelope<{ events: LogEvent[]; statistics: Record<string, unknown> | null }>; disclosure: string }>(`/logs?${query}`, [query]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted((value) => value + 1);
  };
  const events = result.data?.logs.data?.events ?? [];
  return (
    <Panel title="Historical Workers Logs" actions={<a className="cc-btn cc-btn--sm" href={`/api/v1/command/logs/export?${query}`}>Export CSV</a>}>
      <form className="cc-field-row" onSubmit={submit} style={{ marginBottom: 10 }}>
        <label className="cc-label" style={{ flex: 2 }}>Search text<input className="cc-input" value={q} onChange={(event) => setQ(event.target.value)} placeholder="message, route, error…" /></label>
        <label className="cc-label">Request ID<input className="cc-input" value={requestId} onChange={(event) => setRequestId(event.target.value)} /></label>
        <label className="cc-label">Level
          <select className="cc-select" value={level} onChange={(event) => setLevel(event.target.value)}>
            <option value="">Any</option><option value="error">error</option><option value="warn">warn</option><option value="info">info</option><option value="log">log</option><option value="debug">debug</option>
          </select>
        </label>
        <label className="cc-row cc-small"><input type="checkbox" checked={errorsOnly} onChange={(event) => setErrorsOnly(event.target.checked)} /> Errors only</label>
        <SpanPicker value={span} onChange={setSpan} />
        <button className="cc-btn cc-btn--primary" type="submit">Search</button>
      </form>
      <QueryState loading={result.loading} error={result.error} code={result.code} />
      {result.data && !result.data.logs.ok ? <Unavailable what="Workers Logs" error={result.data.logs.error} /> : null}
      {result.data?.logs.ok ? (
        <>
          <p className="cc-small cc-muted">{events.length} events{result.data.logs.data?.statistics ? ` · rows read ${formatNumber(Number(result.data.logs.data.statistics.rows_read ?? 0))}` : ""} · fetched {relative(result.data.logs.fetchedAt)}</p>
          <div className="cc-log" role="log">{events.length ? events.map((event, index) => <LogRow key={event.id ?? index} event={event} />) : <p className="cc-muted cc-small" style={{ padding: 10 }}>No matching events.</p>}</div>
        </>
      ) : null}
      {result.data ? <p className="cc-small cc-muted">{result.data.disclosure}</p> : null}
    </Panel>
  );
}

// ------------------------------------------------------------------------------------------------
// Workers, metrics, tracing, deployments
// ------------------------------------------------------------------------------------------------

export function WorkersPage() {
  const { envQuery } = useCommand();
  const result = useCommandQuery<any>(withQuery("/workers", envQuery), [envQuery]);
  const issues = useCommandQuery<any>(withQuery("/issues", envQuery, "span=24h"), [envQuery]);
  return (
    <div className="cc-stack">
      <PageHead title="Workers & services" description="Medveris Workers discovered in the Cloudflare account" actions={<button className="cc-btn cc-btn--sm" onClick={result.reload}>Refresh</button>} />
      <QueryState loading={result.loading} error={result.error} code={result.code} />
      {result.data && !result.data.inventory.ok ? <Unavailable what="Workers inventory" error={result.data.inventory.error} /> : null}
      {result.data ? (
        <div className="cc-table-wrap">
          <table className="cc-table">
            <thead><tr><th>Worker</th><th>Environment</th><th>Status</th><th>Domains and routes</th><th>Current version</th><th>Last deployment</th><th>Handlers</th><th>Observability</th></tr></thead>
            <tbody>
              {result.data.services.map((service: any) => (
                <tr key={service.script}>
                  <td className="cc-mono">{service.script}</td>
                  <td>{service.environment}</td>
                  <td><Status value={service.status} /></td>
                  <td>{service.hostnames === null ? <span className="cc-muted">unavailable</span> : [...new Set([...(service.hostnames ?? []), ...service.configuredRoutes])].join(", ") || <span className="cc-muted">workers.dev only</span>}</td>
                  <td className="cc-mono">{service.latestDeployment?.versions?.map((version: any) => `${version.versionId.slice(0, 8)} (${version.percentage}%)`).join(", ") ?? (service.deploymentsError ? "unavailable" : "—")}</td>
                  <td>{service.latestDeployment ? `${relative(service.latestDeployment.createdOn)} · ${service.latestDeployment.source ?? ""}` : "—"}</td>
                  <td>{service.worker?.handlers?.join(", ") || "—"}</td>
                  <td>{service.worker?.observability ? <Status value="ok" label="enabled" /> : service.worker ? <span className="cc-muted">not reported</span> : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {result.data?.otherMedverisScripts?.length ? <p className="cc-small cc-muted">Other Medveris scripts in the account: {result.data.otherMedverisScripts.join(", ")}</p> : null}
      <Panel title="Workers issues (last 24 hours)">
        {issues.data && !issues.data.issues.ok ? <Unavailable what="Workers issues" error={issues.data.issues.error} /> : null}
        {issues.data?.issues.ok ? (
          issues.data.issues.data.length ? (
            <div className="cc-table-wrap"><table className="cc-table">
              <thead><tr><th>Issue</th><th>Worker</th><th>Type</th><th>Count</th><th>First seen</th><th>Last seen</th><th>Sample request</th></tr></thead>
              <tbody>{issues.data.issues.data.map((issue: any) => (
                <tr key={issue.fingerprint}><td>{issue.message}</td><td className="cc-mono">{issue.script}</td><td><Status value={issue.classification === "new" ? "warning" : "info"} label={issue.classification} /></td><td className="num">{issue.count}</td><td>{formatTime(issue.firstSeen)}</td><td>{formatTime(issue.lastSeen)}</td>
                  <td>{issue.sampleRequestId ? <Link to={`/command/live?tab=search&q=${encodeURIComponent(issue.sampleRequestId)}`} className="cc-mono">{issue.sampleRequestId.slice(0, 12)}</Link> : "—"}</td></tr>
              ))}</tbody>
            </table></div>
          ) : <p className="cc-muted cc-small">No error events in the last 24 hours.</p>
        ) : null}
        {issues.data ? <p className="cc-small cc-muted">{issues.data.disclosure} Resolution tracking is not stored yet.</p> : null}
      </Panel>
    </div>
  );
}

export function MetricsPage() {
  const { envQuery } = useCommand();
  const [span, setSpan] = useSpan("24h");
  const [compare, setCompare] = useState(false);
  const result = useCommandQuery<any>(withQuery("/metrics", envQuery, `span=${span}`), [envQuery, span]);
  const longer = span === "1h" ? "6h" : span === "6h" ? "24h" : span === "24h" ? "7d" : null;
  const comparison = useCommandQuery<any>(compare && longer ? withQuery("/metrics", envQuery, `span=${longer}`) : null, [envQuery, compare, longer]);
  const metrics = result.data?.metrics;
  return (
    <div className="cc-stack">
      <PageHead title="Metrics & analytics" description="Workers invocations from Cloudflare GraphQL Analytics (workersInvocationsAdaptive)" actions={<><SpanPicker value={span} onChange={setSpan} />{longer ? <label className="cc-row cc-small"><input type="checkbox" checked={compare} onChange={(event) => setCompare(event.target.checked)} /> Compare with {longer} rate</label> : null}</>} />
      <QueryState loading={result.loading} error={result.error} code={result.code} />
      {metrics && !metrics.ok ? <Unavailable what="Workers metrics" error={metrics.error} /> : null}
      {metrics?.ok ? (metrics.data as any[]).map((entry) => {
        const baseline = comparison.data?.metrics?.ok ? (comparison.data.metrics.data as any[]).find((row) => row.script === entry.script) : null;
        return (
          <Panel key={entry.script} title={<span className="cc-row">{entry.environment ?? entry.script} <span className="cc-mono cc-small cc-muted">{entry.script}</span></span>}>
            <div className="cc-grid cc-grid--kpi" style={{ marginBottom: 12 }}>
              <Kpi label="Total requests" value={formatNumber(entry.requests)} />
              <Kpi label="Successful" value={formatNumber(entry.requests - entry.errors)} />
              <Kpi label="Failed" value={formatNumber(entry.errors)} hint={baseline ? `Baseline ${formatPercent(baseline.errorRate)} over ${longer}` : undefined} />
              <Kpi label="Error rate" value={formatPercent(entry.errorRate)} state={entry.errorRate === null ? "unknown" : entry.errorRate >= 0.05 ? "degraded" : "healthy"} />
              <Kpi label="CPU p50 / p99" value={entry.cpuTimeP50Ms === null ? "—" : `${entry.cpuTimeP50Ms} / ${entry.cpuTimeP99Ms} ms`} />
              <Kpi label="Subrequests" value={formatNumber(entry.subrequests)} />
            </div>
            <div className="cc-grid cc-grid--2">
              <div><h3>Request trend</h3><SeriesChart series={entry.series} label={`${entry.script} request trend`} /></div>
              <div><h3>Invocation outcomes</h3><BarList items={Object.entries(entry.invocationStatus as Record<string, number>).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value)} /></div>
            </div>
          </Panel>
        );
      }) : null}
      <Notice>HTTP status distribution comes from sampled request logs (Live observability → Historical search). Bandwidth is not exposed by the documented Workers invocation fields, so it is not shown rather than estimated.</Notice>
    </div>
  );
}

export function TracingPage() {
  const { envQuery } = useCommand();
  const [span, setSpan] = useSpan();
  const [selected, setSelected] = useState<string | null>(null);
  const result = useCommandQuery<any>(withQuery("/traces", envQuery, `span=${span}`), [envQuery, span]);
  const traces = result.data?.traces;
  const trace = traces?.ok ? (traces.data as any[]).find((entry) => entry.traceId === selected) : null;
  return (
    <div className="cc-stack">
      <PageHead title="Distributed tracing" description="Workers tracing spans recorded by Cloudflare" actions={<SpanPicker value={span} onChange={setSpan} />} />
      <QueryState loading={result.loading} error={result.error} code={result.code} />
      {traces && !traces.ok ? <Unavailable what="Traces" error={traces.error} /> : null}
      {traces?.ok ? (
        <div className="cc-grid cc-grid--2">
          <Panel title={`Traces (${traces.data.length})`}>
            {traces.data.length ? (
              <div className="cc-table-wrap"><table className="cc-table">
                <thead><tr><th>Started</th><th>Worker</th><th>Spans</th><th>Duration</th><th>Status</th></tr></thead>
                <tbody>{(traces.data as any[]).map((entry) => (
                  <tr key={entry.traceId} onClick={() => setSelected(entry.traceId)} style={{ cursor: "pointer" }} aria-selected={selected === entry.traceId}>
                    <td><button className="cc-btn cc-btn--ghost cc-btn--sm" onClick={() => setSelected(entry.traceId)}>{formatTime(entry.startedAt)}</button></td>
                    <td className="cc-mono">{entry.script}</td><td className="num">{entry.spanCount}</td><td className="num">{entry.durationMs === null ? "—" : `${entry.durationMs} ms`}</td>
                    <td><Status value={entry.failed ? "error" : "ok"} label={entry.failed ? "failed" : "ok"} /></td>
                  </tr>
                ))}</tbody>
              </table></div>
            ) : <p className="cc-muted cc-small">No trace spans were returned for this window. Spans exist only for sampled invocations.</p>}
          </Panel>
          <Panel title="Trace inspection">
            {trace ? (
              <ul className="cc-timeline">
                {trace.spans.map((spanEntry: any, index: number) => (
                  <li key={spanEntry.spanId ?? index}><span className="cc-mono cc-small">{spanEntry.durationMs === null ? "—" : `${spanEntry.durationMs} ms`}</span>
                    <span><Status value={spanEntry.failed ? "error" : "ok"} label={spanEntry.failed ? "failed" : "ok"} /> {spanEntry.name} <span className="cc-muted cc-small">{formatTime(spanEntry.timestamp)}</span></span></li>
                ))}
              </ul>
            ) : <p className="cc-muted cc-small">Select a trace to inspect its spans.</p>}
          </Panel>
        </div>
      ) : null}
      {result.data ? <p className="cc-small cc-muted">{result.data.disclosure}</p> : null}
    </div>
  );
}

export function DeploymentsPage() {
  const { environments, environment } = useCommand();
  const [env, setEnv] = useState<CommandEnvironment>(environment !== "all" ? environment : environments[0]!);
  const result = useCommandQuery<any>(`/deployments?environment=${env}`, [env]);
  return (
    <div className="cc-stack">
      <PageHead title="Deployments & releases" description="Worker deployments and versions from the Cloudflare API" actions={
        <label className="cc-label">Environment<select className="cc-select" value={env} onChange={(event) => setEnv(event.target.value as CommandEnvironment)}>{environments.map((entry) => <option key={entry} value={entry}>{entry}</option>)}</select></label>
      } />
      <Notice>Deploy and rollback are performed through the gated release pipeline (npm run deploy:production with the production gate). The permissions exist in the operator model but no browser action is offered in this release.</Notice>
      <QueryState loading={result.loading} error={result.error} code={result.code} />
      {result.data ? (
        <div className="cc-grid cc-grid--2">
          <Panel title="Deployment history">
            {!result.data.deployments.ok ? <Unavailable what="Deployments" error={result.data.deployments.error} /> : (
              <div className="cc-table-wrap"><table className="cc-table">
                <thead><tr><th>When</th><th>Versions</th><th>Source</th><th>Message</th><th>Author</th></tr></thead>
                <tbody>{(result.data.deployments.data as any[]).map((deployment, index) => (
                  <tr key={deployment.id}>
                    <td>{formatTime(deployment.createdOn)} {index === 0 ? <Status value="active" label="current" /> : null}</td>
                    <td className="cc-mono">{deployment.versions.map((version: any) => `${version.versionId.slice(0, 8)} ${version.percentage}%`).join(", ")}</td>
                    <td>{deployment.source ?? "—"}{deployment.triggeredBy ? ` · ${deployment.triggeredBy}` : ""}</td>
                    <td>{deployment.message ?? "—"}</td>
                    <td>{deployment.author ?? "—"}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
          </Panel>
          <Panel title="Versions">
            {!result.data.versions.ok ? <Unavailable what="Versions" error={result.data.versions.error} /> : (
              <div className="cc-table-wrap"><table className="cc-table">
                <thead><tr><th>#</th><th>Version</th><th>Created</th><th>Source</th></tr></thead>
                <tbody>{(result.data.versions.data as any[]).map((version) => (
                  <tr key={version.id}><td className="num">{version.number ?? "—"}</td><td className="cc-mono">{version.id.slice(0, 8)}</td><td>{formatTime(version.createdOn)}</td><td>{version.source ?? "—"}</td></tr>
                ))}</tbody>
              </table></div>
            )}
          </Panel>
        </div>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------
// Infrastructure, security, incidents
// ------------------------------------------------------------------------------------------------

function ResourceTable({ title, block, columns }: { title: string; block: { ok: boolean; error: string | null; items: any[] } | undefined; columns: Array<[string, (item: any) => ReactNode]> }) {
  return (
    <Panel title={title}>
      {!block ? null : !block.ok ? <Unavailable what={title} error={block.error} /> : block.items.length ? (
        <div className="cc-table-wrap"><table className="cc-table">
          <thead><tr>{columns.map(([label]) => <th key={label}>{label}</th>)}</tr></thead>
          <tbody>{block.items.map((item, index) => <tr key={index}>{columns.map(([label, render]) => <td key={label}>{render(item)}</td>)}</tr>)}</tbody>
        </table></div>
      ) : <p className="cc-small"><Status value="not-configured" label="none found" /> <span className="cc-muted">No matching resources were discovered.</span></p>}
    </Panel>
  );
}

export function InfrastructurePage() {
  const result = useCommandQuery<any>("/infrastructure");
  const data = result.data;
  return (
    <div className="cc-stack">
      <PageHead title="Infrastructure" description={data ? `Observed from the ${data.observedFrom} deployment` : undefined} actions={<button className="cc-btn cc-btn--sm" onClick={result.reload}>Refresh</button>} />
      <QueryState loading={result.loading} error={result.error} code={result.code} />
      {data ? (
        <>
          <div className="cc-grid cc-grid--kpi">
            <Kpi label="PostgreSQL" value={<Status value={data.database.state} />} hint={data.database.latencyMs !== null ? `${data.database.latencyMs} ms round trip (${data.database.environment ?? "this deployment"})` : data.database.error ?? undefined} />
            <Kpi label="Migrations" value={data.migrations ? (data.migrations.state === "known" ? data.migrations.latest ?? "—" : <Status value="unavailable" />) : <span className="cc-small cc-muted">needs infrastructure.database.read</span>} hint={data.migrations?.state === "known" ? `${data.migrations.applied} applied` : data.migrations?.error ?? undefined} />
            <Kpi label="KV" value={<Status value="not-configured" />} hint={data.kv.note} />
            <Kpi label="Analytics Engine" value={<Status value="not-configured" />} hint={data.analyticsEngine.note} />
          </div>
          <p className="cc-small cc-muted">{data.database.note}</p>
          <div className="cc-grid cc-grid--2">
            <ResourceTable title="Hyperdrive" block={data.hyperdrive} columns={[["Name", (item) => <span className="cc-mono">{item.name}</span>], ["Environment", (item) => item.environment], ["Binding", (item) => item.binding], ["Origin", (item) => item.origin.viaVpcService ? `VPC service → ${item.origin.database}` : `${item.origin.scheme}://${item.origin.host}:${item.origin.port}/${item.origin.database}`], ["Caching", (item) => item.caching === null ? "—" : item.caching ? "on" : "off"]]} />
            <ResourceTable title="R2 buckets" block={data.r2} columns={[["Bucket", (item) => <span className="cc-mono">{item.name}</span>], ["Environment", (item) => item.environment], ["Location", (item) => item.location ?? "—"], ["Created", (item) => formatTime(item.createdOn)]]} />
            <ResourceTable title="Queues" block={data.queues} columns={[["Queue", (item) => <span className="cc-mono">{item.name}</span>], ["Environment", (item) => item.environment], ["Producers", (item) => item.producers], ["Consumers", (item) => item.consumers]]} />
            <ResourceTable title="Durable Objects" block={data.durableObjects} columns={[["Class", (item) => item.className], ["Worker", (item) => <span className="cc-mono">{item.script}</span>], ["Environment", (item) => item.environment]]} />
            <ResourceTable title="Domains and routes" block={data.routes.domains} columns={[["Hostname", (item) => item.hostname], ["Worker", (item) => <span className="cc-mono">{item.service}</span>], ["Zone", (item) => item.zone ?? "—"]]} />
          </div>
          <p className="cc-small cc-muted">{data.r2.metrics}. {data.queues.backlog}.</p>
        </>
      ) : null}
    </div>
  );
}

export function SecurityPage() {
  const [span, setSpan] = useSpan("24h");
  const { can } = useCommand();
  const result = useCommandQuery<any>(`/security?span=${span}`, [span]);
  const runner = useActionRunner();
  const data = result.data;
  return (
    <div className="cc-stack">
      <PageHead title="Security centre" description="Identity, session and privileged-access events (no clinical data)" actions={<SpanPicker value={span} onChange={setSpan} />} />
      <QueryState loading={result.loading} error={result.error} code={result.code} />
      {runner.error ? <Notice tone="bad">{runner.error}</Notice> : null}
      {data ? (
        <>
          <div className="cc-grid cc-grid--kpi">
            <Kpi label="Failed sign-ins" value={formatNumber(data.totals.failedSignIns)} />
            <Kpi label="Command Centre denials" value={formatNumber(data.totals.commandDenials)} />
            <Kpi label="Privileged changes" value={formatNumber(data.totals.privilegedChanges)} />
            <Kpi label="Sessions opened" value={formatNumber(data.totals.sessionsOpened)} />
          </div>
          <div className="cc-grid cc-grid--2">
            <Panel title="Operators and MFA">
              <div className="cc-table-wrap"><table className="cc-table">
                <thead><tr><th>Operator</th><th>Status</th><th>MFA</th><th>Account</th></tr></thead>
                <tbody>{(data.operators as any[]).map((operator) => <tr key={operator.userId}><td>{operator.email}</td><td><Status value={operator.status} /></td><td><Status value={operator.mfaEnrolled ? "ok" : "warning"} label={operator.mfaEnrolled ? "enrolled" : "missing"} /></td><td>{operator.accountStatus}</td></tr>)}</tbody>
              </table></div>
            </Panel>
            <Panel title="Active Command Centre sessions">
              {(data.activeSessions as any[]).length ? (
                <div className="cc-table-wrap"><table className="cc-table">
                  <thead><tr><th>Operator</th><th>Opened</th><th>Last seen</th><th>Expires</th><th /></tr></thead>
                  <tbody>{(data.activeSessions as any[]).map((session) => (
                    <tr key={session.id}><td>{session.email}</td><td>{relative(session.createdAt)}</td><td>{relative(session.lastSeenAt)}</td><td>{formatTime(session.expiresAt)}</td>
                      <td>{can("security.access.manage") || can("operators.deactivate") ? <button className="cc-btn cc-btn--danger cc-btn--sm" disabled={runner.busy === session.userId} onClick={() => void runner.run(session.userId, () => commandAction(`/operators/${session.userId}/sessions/revoke`), "Sessions revoked").then(() => result.reload())}>Revoke</button> : null}</td></tr>
                  ))}</tbody>
                </table></div>
              ) : <p className="cc-muted cc-small">No active sessions.</p>}
            </Panel>
          </div>
          <Panel title="Security events">
            <div className="cc-table-wrap"><table className="cc-table">
              <thead><tr><th>When</th><th>Action</th><th>Decision</th><th>Reason</th><th>Actor</th><th>Network</th><th>Correlation</th></tr></thead>
              <tbody>{(data.events as any[]).map((event) => (
                <tr key={event.id}><td>{formatTime(event.occurredAt)}</td><td className="cc-mono">{event.action}</td><td><Status value={event.decision === "deny" ? "error" : "ok"} label={event.decision} /></td><td>{event.reasonCode ?? "—"}</td><td className="cc-mono">{event.actorUserId ? String(event.actorUserId).slice(0, 8) : event.actorKind}</td><td className="cc-mono">{event.ipPrefix ?? "—"}</td><td className="cc-mono">{event.correlationId ? String(event.correlationId).slice(0, 8) : "—"}</td></tr>
              ))}</tbody>
            </table></div>
          </Panel>
        </>
      ) : null}
    </div>
  );
}

export function IncidentsPage() {
  const live = useLiveOverview();
  const fallback = useCommandQuery<any>(live.snapshot ? null : "/incidents?span=1h");
  const incidents = (live.snapshot?.incidents ?? fallback.data?.incidents ?? []) as any[];
  return (
    <div className="cc-stack">
      <PageHead title="Incidents & alerts" description={live.snapshot ? `Live · updated ${relative(live.snapshot.generatedAt)}` : undefined} />
      <Notice>Incidents are derived live from Workers metrics, inventory, database health and new Workers errors. Acknowledgement and resolution history are not stored yet.</Notice>
      <QueryState loading={!live.snapshot && fallback.loading} error={fallback.error} code={fallback.code} />
      {incidents.length ? (
        <div className="cc-grid cc-grid--2">
          {incidents.map((incident) => (
            <Panel key={incident.id} title={<span className="cc-row"><Status value={incident.severity} /> {incident.title}</span>}>
              <p>{incident.detail}</p>
              <p className="cc-small cc-muted">Source: {incident.source}{incident.environment ? ` · ${incident.environment}` : ""}</p>
              {incident.source === "workers-logs" || incident.source === "metrics" ? <Link to="/command/live?tab=search" className="cc-small">Investigate in logs</Link> : null}
            </Panel>
          ))}
        </div>
      ) : !fallback.loading ? <Panel><p><Status value="healthy" label="No active incidents" /></p></Panel> : null}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------
// Operator management, audit, configuration
// ------------------------------------------------------------------------------------------------

export function OperatorsPage() {
  const { can } = useCommand();
  const [tab, setTab] = useState<"operators" | "invitations" | "roles">("operators");
  return (
    <div className="cc-stack">
      <PageHead title="Operator management" description="Access requests, roles, invitations and suspension" />
      <div className="cc-tabs" role="tablist">
        <button role="tab" aria-selected={tab === "operators"} onClick={() => setTab("operators")}>Operators and requests</button>
        {can("operators.invite") || can("operators.read") ? <button role="tab" aria-selected={tab === "invitations"} onClick={() => setTab("invitations")}>Invitations</button> : null}
        <button role="tab" aria-selected={tab === "roles"} onClick={() => setTab("roles")}>Roles and permissions</button>
      </div>
      {tab === "operators" ? <OperatorList /> : tab === "invitations" ? <Invitations /> : <RolesPanel />}
    </div>
  );
}

function OperatorList() {
  const { can, status } = useCommand();
  const list = useCommandQuery<{ operators: any[] }>("/operators");
  const rbac = useCommandQuery<{ roles: any[] }>("/rbac");
  const runner = useActionRunner();
  const [editing, setEditing] = useState<string | null>(null);
  const [roles, setRoles] = useState<string[]>([]);
  const [envs, setEnvs] = useState<string[]>(["production", "staging"]);
  const [note, setNote] = useState("");
  const isOwner = (status.roles ?? []).includes(COMMAND_OWNER_ROLE);
  const assignable = (rbac.data?.roles ?? []).filter((role) => role.key !== COMMAND_OWNER_ROLE || isOwner);
  const startEdit = (operator: any) => {
    setEditing(operator.userId);
    setRoles(operator.status === "active" ? operator.roles : operator.requestedRole ? [operator.requestedRole] : []);
    setEnvs(operator.environments);
    setNote("");
  };
  const act = async (key: string, fn: () => Promise<unknown>, done: string) => {
    if (await runner.run(key, fn, done)) {
      setEditing(null);
      list.reload();
    }
  };
  return (
    <Panel title="Operators">
      <QueryState loading={list.loading} error={list.error} code={list.code} />
      {runner.error ? <Notice tone="bad">{runner.error}</Notice> : null}
      {runner.done ? <Notice>{runner.done}</Notice> : null}
      {list.data ? (
        <div className="cc-table-wrap"><table className="cc-table">
          <thead><tr><th>Operator</th><th>Status</th><th>Roles</th><th>Environments</th><th>MFA</th><th>Sessions</th><th>Request</th><th>Actions</th></tr></thead>
          <tbody>{list.data.operators.map((operator) => {
            const self = operator.userId === status.user?.id;
            return (
              <tr key={operator.userId}>
                <td><strong>{operator.displayName || operator.email}</strong><div className="cc-small cc-muted">{operator.email}</div></td>
                <td><Status value={operator.status} /><div className="cc-small cc-muted">{operator.source}</div></td>
                <td>{operator.roles.map(roleName).join(", ") || "—"}</td>
                <td>{operator.environments.join(", ")}</td>
                <td><Status value={operator.mfaEnrolled ? "ok" : "warning"} label={operator.mfaEnrolled ? "enrolled" : "missing"} /></td>
                <td className="num">{operator.activeSessions}<div className="cc-small cc-muted">{relative(operator.lastSeenAt)}</div></td>
                <td className="cc-small">{operator.status === "pending" ? <>{roleName(operator.requestedRole ?? "")}: {operator.requestReason}</> : operator.decisionNote ?? "—"}</td>
                <td>
                  {self ? <span className="cc-small cc-muted">You</span> : (
                    <div className="cc-row">
                      {can("operators.roles.assign") && (operator.status === "pending" || operator.status === "active" || operator.status === "rejected") ? <button className="cc-btn cc-btn--sm" onClick={() => startEdit(operator)}>{operator.status === "active" ? "Roles" : "Review"}</button> : null}
                      {can("operators.deactivate") && operator.status === "active" ? <button className="cc-btn cc-btn--danger cc-btn--sm" disabled={runner.busy === `s-${operator.userId}`} onClick={() => { const reason = window.prompt(`Reason for suspending ${operator.email}`); if (reason) void act(`s-${operator.userId}`, () => commandAction(`/operators/${operator.userId}/suspend`, { reason }), "Operator suspended and sessions revoked"); }}>Suspend</button> : null}
                      {can("operators.deactivate") && operator.status === "suspended" ? <button className="cc-btn cc-btn--sm" onClick={() => void act(`r-${operator.userId}`, () => commandAction(`/operators/${operator.userId}/reactivate`), "Operator reactivated")}>Reactivate</button> : null}
                      {(can("security.access.manage") || can("operators.deactivate")) && operator.activeSessions ? <button className="cc-btn cc-btn--ghost cc-btn--sm" onClick={() => void act(`x-${operator.userId}`, () => commandAction(`/operators/${operator.userId}/sessions/revoke`), "Sessions revoked")}>Revoke sessions</button> : null}
                      {can("audit.logs.read") ? <Link className="cc-btn cc-btn--ghost cc-btn--sm" to={`/command/audit?resourceId=${operator.userId}`}>History</Link> : null}
                    </div>
                  )}
                </td>
              </tr>
            );
          })}</tbody>
        </table></div>
      ) : null}
      {editing ? (() => {
        const operator = list.data?.operators.find((entry) => entry.userId === editing);
        if (!operator) return null;
        const pending = operator.status !== "active";
        return (
          <div className="cc-panel" style={{ marginTop: 12 }}>
            <h2>{pending ? "Review access request" : "Change roles"}: {operator.email}</h2>
            <div className="cc-checks" role="group" aria-label="Roles">
              {assignable.map((role) => (
                <label key={role.key}><input type="checkbox" checked={roles.includes(role.key)} onChange={(event) => setRoles((current) => event.target.checked ? [...current, role.key] : current.filter((key) => key !== role.key))} />
                  <span><strong>{role.name}</strong>{role.builtin ? "" : " (custom)"}<div className="cc-small cc-muted">{role.description}</div></span></label>
              ))}
            </div>
            <div className="cc-row" style={{ margin: "10px 0" }} role="group" aria-label="Environments">
              {["production", "staging"].map((env) => <label key={env} className="cc-row cc-small"><input type="checkbox" checked={envs.includes(env)} onChange={(event) => setEnvs((current) => event.target.checked ? [...current, env] : current.filter((entry) => entry !== env))} /> {env}</label>)}
            </div>
            <label className="cc-label">Note{pending ? " (shown to the requester when rejecting)" : ""}<input className="cc-input" value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} /></label>
            <p className="cc-small cc-muted">You can only grant roles whose permissions you hold yourself. Only a Platform Owner can assign Platform Owner.</p>
            <div className="cc-row">
              {pending ? (
                <>
                  <button className="cc-btn cc-btn--primary" disabled={!roles.length || !envs.length} onClick={() => void act("approve", () => commandAction(`/operators/${editing}/approve`, { roles, environments: envs, note: note || undefined }), "Access approved")}>Approve</button>
                  {operator.status === "pending" ? <button className="cc-btn cc-btn--danger" disabled={note.trim().length < 3} onClick={() => void act("reject", () => commandAction(`/operators/${editing}/reject`, { note }), "Request rejected")}>Reject</button> : null}
                </>
              ) : <button className="cc-btn cc-btn--primary" disabled={!envs.length} onClick={() => void act("roles", () => commandAction(`/operators/${editing}/roles`, { roles, environments: envs, reason: note || undefined }, "PUT"), "Roles updated")}>Save roles</button>}
              <button className="cc-btn cc-btn--ghost" onClick={() => setEditing(null)}>Cancel</button>
            </div>
          </div>
        );
      })() : null}
    </Panel>
  );
}

function Invitations() {
  const { can, status } = useCommand();
  const list = useCommandQuery<{ invitations: any[] }>("/invitations");
  const runner = useActionRunner();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("platform_administrator");
  const [envs, setEnvs] = useState<string[]>(status.operator?.environments ?? ["production", "staging"]);
  const [link, setLink] = useState<string | null>(null);
  const isOwner = (status.roles ?? []).includes(COMMAND_OWNER_ROLE);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setLink(null);
    await runner.run("invite", async () => {
      const created = await commandAction<{ acceptUrl: string }>("/invitations", { email, role, environments: envs });
      setLink(created.acceptUrl);
      setEmail("");
      list.reload();
    });
  };
  return (
    <div className="cc-stack">
      {can("operators.invite") ? (
        <Panel title="Invite an operator">
          <form className="cc-field-row" onSubmit={(event) => void submit(event)}>
            <label className="cc-label" style={{ flex: 2 }}>Email<input className="cc-input" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
            <label className="cc-label">Role<select className="cc-select" value={role} onChange={(event) => setRole(event.target.value)}>{COMMAND_BUILTIN_ROLES.filter((entry) => entry.key !== COMMAND_OWNER_ROLE || isOwner).map((entry) => <option key={entry.key} value={entry.key}>{entry.name}</option>)}</select></label>
            {["production", "staging"].filter((env) => status.operator?.environments.includes(env as CommandEnvironment)).map((env) => <label key={env} className="cc-row cc-small"><input type="checkbox" checked={envs.includes(env)} onChange={(event) => setEnvs((current) => event.target.checked ? [...current, env] : current.filter((entry) => entry !== env))} /> {env}</label>)}
            <button className="cc-btn cc-btn--primary" type="submit" disabled={runner.busy === "invite" || !envs.length}>Create invitation</button>
          </form>
          {runner.error ? <Notice tone="bad">{runner.error}</Notice> : null}
          {link ? (
            <Notice>
              <strong>Invitation link (shown once).</strong> Send it to the invitee over a trusted channel. It expires in 7 days and works only for that email address, which must have a verified Medveris identity with two-step verification.
              <div className="cc-row" style={{ marginTop: 6 }}><input className="cc-input cc-mono" readOnly value={link} onFocus={(event) => event.target.select()} aria-label="Invitation link" /><button type="button" className="cc-btn cc-btn--sm" onClick={() => void navigator.clipboard?.writeText(link)}>Copy</button></div>
            </Notice>
          ) : null}
        </Panel>
      ) : null}
      <Panel title="Invitations">
        <QueryState loading={list.loading} error={list.error} code={list.code} />
        {list.data ? (
          <div className="cc-table-wrap"><table className="cc-table">
            <thead><tr><th>Email</th><th>Role</th><th>Environments</th><th>State</th><th>Invited by</th><th>Expires</th><th /></tr></thead>
            <tbody>{list.data.invitations.map((invitation) => (
              <tr key={invitation.id}><td>{invitation.email}</td><td>{roleName(invitation.role)}</td><td>{invitation.environments.join(", ")}</td><td><Status value={invitation.state === "open" ? "pending" : invitation.state === "accepted" ? "active" : "idle"} label={invitation.state} /></td><td>{invitation.invitedBy}</td><td>{formatTime(invitation.expiresAt)}</td>
                <td>{invitation.state === "open" && can("operators.invite") ? <button className="cc-btn cc-btn--danger cc-btn--sm" onClick={() => void runner.run(invitation.id, () => commandAction(`/invitations/${invitation.id}/revoke`)).then(() => list.reload())}>Revoke</button> : null}</td></tr>
            ))}</tbody>
          </table></div>
        ) : null}
      </Panel>
    </div>
  );
}

function RolesPanel() {
  const { can } = useCommand();
  const rbac = useCommandQuery<{ roles: any[] }>("/rbac");
  const runner = useActionRunner();
  const [draft, setDraft] = useState<{ key: string; name: string; description: string; permissions: string[]; editing: boolean } | null>(null);
  const save = async () => {
    if (!draft) return;
    const ok = await runner.run("role", () => draft.editing
      ? commandAction(`/rbac/roles/${draft.key}`, { name: draft.name, description: draft.description, permissions: draft.permissions }, "PUT")
      : commandAction("/rbac/roles", { key: draft.key, name: draft.name, description: draft.description, permissions: draft.permissions }), "Role saved");
    if (ok) {
      setDraft(null);
      rbac.reload();
    }
  };
  return (
    <div className="cc-stack">
      <Panel title="Permission matrix" actions={can("platform.settings.manage") ? <button className="cc-btn cc-btn--sm" onClick={() => setDraft({ key: "", name: "", description: "", permissions: [], editing: false })}>New custom role</button> : null}>
        <QueryState loading={rbac.loading} error={rbac.error} code={rbac.code} />
        {runner.error ? <Notice tone="bad">{runner.error}</Notice> : null}
        {rbac.data ? (
          <div className="cc-table-wrap"><table className="cc-table">
            <thead><tr><th>Permission</th>{rbac.data.roles.map((role) => <th key={role.key} title={role.description}>{role.name}{role.builtin ? "" : " *"}<div className="cc-small">{role.holders} holder(s)</div></th>)}</tr></thead>
            <tbody>{COMMAND_PERMISSIONS.map((permission) => (
              <tr key={permission}><td><span className="cc-mono">{permission}</span><div className="cc-small cc-muted">{COMMAND_PERMISSION_LABELS[permission]}</div></td>
                {rbac.data!.roles.map((role) => <td key={role.key} style={{ textAlign: "center" }}>{role.permissions.includes(permission) ? <span aria-label="granted">●</span> : <span className="cc-muted" aria-label="denied">·</span>}</td>)}</tr>
            ))}
              {can("platform.settings.manage") ? (
                <tr><td /> {rbac.data.roles.map((role) => <td key={role.key}>{role.builtin ? <span className="cc-small cc-muted">built-in</span> : <div className="cc-row"><button className="cc-btn cc-btn--sm" onClick={() => setDraft({ key: role.key, name: role.name, description: role.description, permissions: role.permissions, editing: true })}>Edit</button><button className="cc-btn cc-btn--danger cc-btn--sm" onClick={() => void runner.run(role.key, () => commandAction(`/rbac/roles/${role.key}`, undefined, "DELETE")).then(() => rbac.reload())}>Delete</button></div>}</td>)}</tr>
              ) : null}
            </tbody>
          </table></div>
        ) : null}
      </Panel>
      {draft ? (
        <Panel title={draft.editing ? `Edit ${draft.name}` : "New custom role"}>
          <div className="cc-field-row">
            <label className="cc-label">Key<input className="cc-input cc-mono" value={draft.key} disabled={draft.editing} onChange={(event) => setDraft({ ...draft, key: event.target.value })} placeholder="release_watcher" /></label>
            <label className="cc-label">Name<input className="cc-input" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
            <label className="cc-label" style={{ flex: 2 }}>Description<input className="cc-input" value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} /></label>
          </div>
          <div className="cc-checks" style={{ margin: "12px 0" }}>
            {COMMAND_PERMISSIONS.map((permission) => <label key={permission}><input type="checkbox" checked={draft.permissions.includes(permission)} onChange={(event) => setDraft({ ...draft, permissions: event.target.checked ? [...draft.permissions, permission] : draft.permissions.filter((entry) => entry !== permission) })} /><span><span className="cc-mono">{permission}</span><div className="cc-small cc-muted">{COMMAND_PERMISSION_LABELS[permission]}</div></span></label>)}
          </div>
          <div className="cc-row"><button className="cc-btn cc-btn--primary" disabled={!draft.key || !draft.name || !draft.permissions.length} onClick={() => void save()}>Save role</button><button className="cc-btn cc-btn--ghost" onClick={() => setDraft(null)}>Cancel</button></div>
        </Panel>
      ) : null}
    </div>
  );
}

export function AuditPage() {
  const [params] = useSearchParams();
  const [action, setAction] = useState("");
  const resourceId = params.get("resourceId");
  const result = useCommandQuery<{ events: any[]; disclosure: string }>(withQuery("/audit", "limit=200", action ? `action=${encodeURIComponent(action)}` : "", resourceId ? `resourceId=${resourceId}` : ""), [action, resourceId]);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="cc-stack">
      <PageHead title="Audit & compliance" description={resourceId ? `Access history for operator ${resourceId.slice(0, 8)}` : "Command Centre and platform-operator activity"} actions={
        <label className="cc-label">Action<input className="cc-input cc-mono" value={action} onChange={(event) => setAction(event.target.value)} placeholder="command.operator.approve" /></label>
      } />
      <QueryState loading={result.loading} error={result.error} code={result.code} />
      {result.data ? (
        <Panel>
          <div className="cc-table-wrap"><table className="cc-table">
            <thead><tr><th>When</th><th>Action</th><th>Outcome</th><th>Operator</th><th>Target</th><th>Environment</th><th>Correlation</th><th>Integrity</th></tr></thead>
            <tbody>{result.data.events.map((event) => (
              <Fragment key={event.id}>
                <tr onClick={() => setOpen(open === event.id ? null : event.id)} style={{ cursor: "pointer" }}>
                  <td>{formatTime(event.occurredAt)}</td><td className="cc-mono">{event.action}</td>
                  <td><Status value={event.decision === "deny" ? "error" : "ok"} label={event.metadata?.outcome ?? event.decision} /></td>
                  <td className="cc-mono">{event.actorUserId ? String(event.actorUserId).slice(0, 8) : "system"}</td>
                  <td>{event.resourceType ?? "—"} <span className="cc-mono">{event.resourceId ? String(event.resourceId).slice(0, 8) : ""}</span></td>
                  <td>{event.metadata?.environment ?? "—"}</td>
                  <td className="cc-mono">{event.correlationId ? String(event.correlationId).slice(0, 8) : "—"}</td>
                  <td className="cc-mono" title={event.eventHash}>{event.signatureKeyId}</td>
                </tr>
                {open === event.id ? <tr><td colSpan={8}><pre className="cc-mono" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{JSON.stringify(event.metadata, null, 2)}</pre></td></tr> : null}
              </Fragment>
            ))}</tbody>
          </table></div>
          <p className="cc-small cc-muted">{result.data.disclosure}</p>
        </Panel>
      ) : null}
    </div>
  );
}

export function ConfigurationPage() {
  const result = useCommandQuery<any>("/configuration");
  const data = result.data;
  return (
    <div className="cc-stack">
      <PageHead title="Platform configuration" description="Non-secret configuration and Cloudflare API capabilities" actions={<button className="cc-btn cc-btn--sm" onClick={result.reload}>Re-check</button>} />
      <QueryState loading={result.loading} error={result.error} code={result.code} />
      {data ? (
        <>
          <Panel title="Cloudflare API capabilities">
            <p className="cc-small cc-muted">Each check calls Cloudflare with the server-side token. The token is never sent to the browser.</p>
            <div className="cc-table-wrap"><table className="cc-table">
              <thead><tr><th>Capability</th><th>Status</th><th>Token permission needed</th><th>Detail</th></tr></thead>
              <tbody>{(data.cloudflare.capabilities as any[]).map((probe) => <tr key={probe.key}><td>{probe.label}</td><td><Status value={probe.ok ? "ok" : "unavailable"} label={probe.ok ? "available" : "unavailable"} /></td><td>{probe.permission}</td><td className="cc-small">{probe.error ?? "—"}</td></tr>)}</tbody>
            </table></div>
          </Panel>
          <div className="cc-grid cc-grid--2">
            <Panel title="Deployment">
              <ul className="cc-timeline">
                <li><span className="cc-muted">Environment</span><span>{data.environment}</span></li>
                <li><span className="cc-muted">Observability</span><span>{data.cloudflare.observabilityEnabled ? "enabled" : "disabled"} · credentials {data.cloudflare.credentialsPresent ? "present" : "missing"}</span></li>
                <li><span className="cc-muted">API cache</span><span>{Math.round(data.cloudflare.cacheTtlMs / 1000)} s · timeout {Math.round(data.cloudflare.timeoutMs / 1000)} s</span></li>
                <li><span className="cc-muted">Request logs</span><span>sample rate {data.requestLogSampleRate}</span></li>
                <li><span className="cc-muted">Command session</span><span>{data.commandSession.ttlHours} h · lockout after {data.commandSession.stepUpMaxFailures} bad codes</span></li>
              </ul>
            </Panel>
            <Panel title="Environments">
              {(data.environments as any[]).map((env) => <p key={env.environment} className="cc-small"><strong>{env.environment}</strong> · <span className="cc-mono">{env.script}</span> · {env.hostnames.join(", ") || "workers.dev"} · Hyperdrive {env.hyperdrive.length} · R2 {env.r2Buckets.join(", ")} · Queues {env.queues.length}</p>)}
            </Panel>
          </div>
          <Notice>{data.mutations}</Notice>
        </>
      ) : null}
    </div>
  );
}

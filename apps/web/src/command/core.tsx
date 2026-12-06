import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { COMMAND_ENVIRONMENTS, type CommandEnvironment, type CommandPermission } from "@medveris/authz/command";
import { api, ApiError, errorMessage } from "../lib/api";

/** Shapes returned by /api/v1/command/auth/status. */
export interface CommandStatus {
  signedIn: boolean;
  environment: string;
  user?: { id: string; email: string; displayName: string; emailVerified: boolean; mfaEnrolled: boolean; mfaVerified: boolean; status: string };
  operator?: { status: "pending" | "active" | "suspended" | "rejected"; environments: CommandEnvironment[]; requestedRole: string | null; requestReason: string | null; createdAt: string; decidedAt: string | null; decisionNote: string | null } | null;
  roles?: string[];
  permissions?: CommandPermission[];
  session?: { active: boolean; expiresAt: string | null };
}

export interface Envelope<T> {
  ok: boolean;
  data: T | null;
  error: string | null;
  source: string;
  fetchedAt: string;
  stale: boolean;
}

interface CommandContextValue {
  status: CommandStatus;
  refresh: () => Promise<void>;
  can: (permission: CommandPermission) => boolean;
  environments: CommandEnvironment[];
  environment: CommandEnvironment | "all";
  setEnvironment: (environment: CommandEnvironment | "all") => void;
  /** The environment query parameter for the current selection ("" for all permitted). */
  envQuery: string;
}

const CommandCtx = createContext<CommandContextValue | null>(null);

export function useCommand(): CommandContextValue {
  const value = useContext(CommandCtx);
  if (!value) throw new Error("useCommand must be used inside the Command Centre");
  return value;
}

export function CommandProvider({ status, refresh, children }: { status: CommandStatus; refresh: () => Promise<void>; children: ReactNode }) {
  const environments = useMemo(
    () => COMMAND_ENVIRONMENTS.filter((env) => status.operator?.environments.includes(env)),
    [status.operator?.environments],
  );
  const [environment, setEnvironmentState] = useState<CommandEnvironment | "all">(() => {
    const saved = typeof window === "undefined" ? null : window.localStorage.getItem("mv-command-env");
    return saved === "production" || saved === "staging" ? saved : "all";
  });
  const effective: CommandEnvironment | "all" = environment !== "all" && !environments.includes(environment) ? "all" : environment;
  const setEnvironment = useCallback((next: CommandEnvironment | "all") => {
    setEnvironmentState(next);
    window.localStorage.setItem("mv-command-env", next);
  }, []);
  const permissions = useMemo(() => new Set(status.permissions ?? []), [status.permissions]);
  const value = useMemo<CommandContextValue>(() => ({
    status,
    refresh,
    can: (permission) => permissions.has(permission),
    environments,
    environment: effective,
    setEnvironment,
    envQuery: effective === "all" ? "" : `environment=${effective}`,
  }), [status, refresh, permissions, environments, effective, setEnvironment]);
  return <CommandCtx.Provider value={value}>{children}</CommandCtx.Provider>;
}

/** GET a Command Centre endpoint; a refused command session sends the operator back to step-up. */
export function useCommandQuery<T>(path: string | null, deps: unknown[] = []) {
  const [state, setState] = useState<{ data: T | null; error: string | null; code: string | null; loading: boolean }>({ data: null, error: null, code: null, loading: Boolean(path) });
  const [version, setVersion] = useState(0);
  const { refresh } = useCommand();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    setState((current) => ({ ...current, loading: true, error: null, code: null }));
    api<T>(`/command${path}`, { signal: controller.signal })
      .then((data) => setState({ data, error: null, code: null, loading: false }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const code = error instanceof ApiError ? error.code : null;
        setState({ data: null, error: errorMessage(error), code, loading: false });
        if (code === "command_step_up_required" || code === "command_operator_suspended") void refresh();
      });
    return () => controller.abort();
  }, [path, version, ...deps]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { ...state, reload };
}

export async function commandAction<T>(path: string, body?: unknown, method = "POST"): Promise<T> {
  return api<T>(`/command${path}`, { method, body });
}

export type StreamState = "connecting" | "connected" | "reconnecting" | "offline" | "paused";

/** Overview snapshots shared by the shell (incident badge, connection state) and the pages. */
export interface LiveOverview {
  snapshot: any | null;
  state: StreamState;
  lastEventAt: number | null;
}
export const OverviewCtx = createContext<LiveOverview>({ snapshot: null, state: "offline", lastEventAt: null });
export function useLiveOverview(): LiveOverview {
  return useContext(OverviewCtx);
}

/**
 * Server-Sent Events with reconnection and exponential backoff (2 s doubling to 60 s). The server
 * ends streams after a fixed lifetime; an "end" event reconnects immediately.
 */
export function useEventStream(url: string | null, handlers: Record<string, (data: any) => void>, options: { paused?: boolean } = {}) {
  const [state, setState] = useState<StreamState>(url ? "connecting" : "offline");
  const [lastEventAt, setLastEventAt] = useState<number | null>(null);
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  useEffect(() => {
    if (!url || options.paused) {
      setState(options.paused ? "paused" : "offline");
      return;
    }
    let source: EventSource | null = null;
    let retry = 2_000;
    let timer: number | undefined;
    let disposed = false;
    const names = new Set(["ready", "heartbeat", "end", "error", "disconnected", ...Object.keys(handlersRef.current)]);
    const connect = () => {
      if (disposed) return;
      setState((current) => (current === "connected" ? "reconnecting" : current === "offline" ? "connecting" : current));
      source = new EventSource(url, { withCredentials: true });
      for (const name of names) {
        source.addEventListener(name, (event) => {
          setLastEventAt(Date.now());
          setState("connected");
          retry = 2_000;
          const message = event as MessageEvent<string>;
          let data: unknown = null;
          try {
            data = message.data ? JSON.parse(message.data) : null;
          } catch {
            data = null;
          }
          handlersRef.current[name]?.(data);
          if (name === "end") {
            source?.close();
            timer = window.setTimeout(connect, 250);
          }
        });
      }
      source.onerror = () => {
        source?.close();
        if (disposed) return;
        setState("reconnecting");
        timer = window.setTimeout(connect, retry);
        retry = Math.min(retry * 2, 60_000);
      };
    };
    connect();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      source?.close();
    };
  }, [url, options.paused]);
  return { state, lastEventAt };
}

// ---------------------------------------------------------------------------------------------
// Presentation
// ---------------------------------------------------------------------------------------------

export function Status({ value, label }: { value: string | null | undefined; label?: string }) {
  const key = (value ?? "unknown").toLowerCase();
  return <span className={`cc-status cc-status--${key}`}>{label ?? (value ? value.replace(/-/g, " ") : "unknown")}</span>;
}

export function Panel({ title, actions, children, id }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="cc-panel" aria-labelledby={id}>
      {title ? <h2 id={id}><span>{title}</span>{actions ? <span className="cc-row">{actions}</span> : null}</h2> : null}
      {children}
    </section>
  );
}

export function PageHead({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="cc-page-head">
      <div>
        <h1>{title}</h1>
        {description ? <p>{description}</p> : null}
      </div>
      {actions ? <div className="cc-row">{actions}</div> : null}
    </div>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warn" | "bad"; children: ReactNode }) {
  return <div className={`cc-notice${tone === "info" ? "" : ` cc-notice--${tone}`}`} role={tone === "bad" ? "alert" : "status"}>{children}</div>;
}

/** Renders an upstream envelope's failure honestly instead of showing zeros. */
export function Unavailable({ what, error }: { what: string; error: string | null | undefined }) {
  return (
    <div className="cc-row cc-small">
      <Status value="unavailable" />
      <span className="cc-muted">{what} unavailable{error ? `: ${error}` : ""}</span>
    </div>
  );
}

export function Kpi({ label, value, hint, state }: { label: string; value: ReactNode; hint?: ReactNode; state?: string }) {
  return (
    <div className="cc-panel">
      <div className="cc-between"><span className="cc-kpi__label">{label}</span>{state ? <Status value={state} /> : null}</div>
      <div className="cc-kpi__value">{value}</div>
      {hint ? <div className="cc-kpi__hint">{hint}</div> : null}
    </div>
  );
}

export function formatNumber(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : new Intl.NumberFormat().format(value);
}

export function formatPercent(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : `${(value * 100).toFixed(value < 0.01 ? 2 : 1)}%`;
}

export function formatTime(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}

export function relative(value: string | number | null | undefined): string {
  if (!value) return "—";
  const ms = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(ms)) return "—";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86_400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86_400)}d ago`;
}

/** Minimal accessible time-series chart (SVG); the table toggle offers the same data as text. */
export function SeriesChart({ series, label }: { series: Array<{ time: string; requests: number; errors: number }>; label: string }) {
  const [asTable, setAsTable] = useState(false);
  if (!series.length) return <p className="cc-muted cc-small">No data points in this window.</p>;
  const width = 600;
  const height = 160;
  const pad = 28;
  const max = Math.max(1, ...series.map((point) => point.requests));
  const x = (index: number) => pad + (index * (width - pad * 2)) / Math.max(1, series.length - 1);
  const y = (value: number) => height - pad - (value * (height - pad * 2)) / max;
  const line = (key: "requests" | "errors") => series.map((point, index) => `${index ? "L" : "M"}${x(index).toFixed(1)},${y(point[key]).toFixed(1)}`).join(" ");
  return (
    <div>
      <div className="cc-between">
        <div className="cc-legend">
          <span style={{ ["--cc-swatch" as string]: "var(--cc-chart-1)" }}>Requests</span>
          <span style={{ ["--cc-swatch" as string]: "var(--cc-chart-2)" }}>Errors</span>
        </div>
        <button type="button" className="cc-btn cc-btn--ghost cc-btn--sm" onClick={() => setAsTable((v) => !v)}>{asTable ? "Chart" : "Table"}</button>
      </div>
      {asTable ? (
        <div className="cc-table-wrap">
          <table className="cc-table"><thead><tr><th>Time</th><th>Requests</th><th>Errors</th></tr></thead>
            <tbody>{series.map((point) => <tr key={point.time}><td>{formatTime(point.time)}</td><td className="num">{formatNumber(point.requests)}</td><td className="num">{formatNumber(point.errors)}</td></tr>)}</tbody>
          </table>
        </div>
      ) : (
        <svg className="cc-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${label}: ${series.length} points, peak ${max} requests`} preserveAspectRatio="none">
          {[0, 0.5, 1].map((t) => <line key={t} className="grid" x1={pad} x2={width - pad} y1={y(max * t)} y2={y(max * t)} />)}
          <text x={2} y={y(max) + 4}>{formatNumber(max)}</text>
          <text x={2} y={y(0) + 4}>0</text>
          <path d={line("requests")} fill="none" stroke="var(--cc-chart-1)" strokeWidth={2} />
          <path d={line("errors")} fill="none" stroke="var(--cc-chart-2)" strokeWidth={2} />
          <text x={pad} y={height - 6}>{new Date(series[0]!.time).toLocaleTimeString()}</text>
          <text x={width - pad} y={height - 6} textAnchor="end">{new Date(series[series.length - 1]!.time).toLocaleTimeString()}</text>
        </svg>
      )}
    </div>
  );
}

export function BarList({ items }: { items: Array<{ label: string; value: number }> }) {
  const max = Math.max(1, ...items.map((item) => item.value));
  if (!items.length) return <p className="cc-muted cc-small">No data in this window.</p>;
  return (
    <ul className="cc-stack" style={{ listStyle: "none", padding: 0, margin: 0, gap: 8 }}>
      {items.map((item) => (
        <li key={item.label}>
          <div className="cc-between cc-small"><span>{item.label}</span><span className="cc-mono">{formatNumber(item.value)}</span></div>
          <div className="cc-bar"><span style={{ width: `${(item.value / max) * 100}%` }} /></div>
        </li>
      ))}
    </ul>
  );
}

export function SpanPicker({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="cc-label">Time range
      <select className="cc-select" value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="1h">Last hour</option>
        <option value="6h">Last 6 hours</option>
        <option value="24h">Last 24 hours</option>
        <option value="7d">Last 7 days</option>
      </select>
    </label>
  );
}

export function QueryState({ loading, error, code }: { loading: boolean; error: string | null; code?: string | null }) {
  if (loading) return <p className="cc-muted" aria-live="polite">Loading…</p>;
  if (error) return <Notice tone={code === "command_permission_denied" || code === "command_environment_denied" ? "warn" : "bad"}>{error}</Notice>;
  return null;
}

export function useActionRunner() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const run = useCallback(async (key: string, action: () => Promise<unknown>, success?: string) => {
    setBusy(key);
    setError(null);
    setDone(null);
    try {
      await action();
      if (success) setDone(success);
      return true;
    } catch (failure) {
      setError(errorMessage(failure));
      return false;
    } finally {
      setBusy(null);
    }
  }, []);
  return { busy, error, done, run, setError };
}

export const ROLE_NAMES: Record<string, string> = {
  platform_owner: "Platform Owner",
  platform_administrator: "Platform Administrator",
  infrastructure_engineer: "Infrastructure Engineer",
  devops_engineer: "DevOps Engineer",
  security_officer: "Security Officer",
  observability_analyst: "Observability Analyst",
  support_engineer: "Support Engineer",
  auditor: "Auditor",
};

export function roleName(key: string): string {
  return ROLE_NAMES[key] ?? key.replace(/_/g, " ");
}

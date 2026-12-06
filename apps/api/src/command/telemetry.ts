import { routeShape } from "../lib/observability.js";
import {
  CloudflareObservabilityClient,
  CloudflareObservabilityError,
  timeRangeFor,
  type CloudflareClientOptions,
  type ObservabilityEnvelope,
  type ObservabilitySpan,
} from "../observability/cloudflare-client.js";
import { COMMAND_ENVIRONMENT_MANIFEST, environmentOfScript } from "./environments.js";

/**
 * Command Centre telemetry over the real Cloudflare APIs for the Medveris account.
 *
 * Privacy: every Cloudflare payload is reduced to an allowlist of operational fields before it
 * leaves this module. Request headers, cookies, query strings, `cf` objects and raw logged objects
 * are never returned; free text (log messages, exception messages) is passed through `redact`.
 * Medveris logs are emitted PHI-free at source (`safeFields`); this is a second line of defence.
 *
 * Honesty: nothing here invents data. A refused or failing upstream call returns an envelope with
 * `ok: false` and Cloudflare's reason; callers render "unavailable", never zero.
 */

export interface TelemetryEvent {
  id: string;
  timestamp: string;
  script: string | null;
  environment: string | null;
  outcome: string | null;
  level: string | null;
  message: string;
  status: number | null;
  method: string | null;
  route: string | null;
  requestId: string | null;
  correlationId: string | null;
  version: string | null;
  cpuMs: number | null;
  wallMs: number | null;
  error: string | null;
  traceId: string | null;
  spanId: string | null;
}

export interface MetricsBucket {
  time: string;
  requests: number;
  errors: number;
  subrequests: number;
}

export interface WorkerMetrics {
  script: string;
  environment: string | null;
  requests: number;
  errors: number;
  subrequests: number;
  errorRate: number | null;
  cpuTimeP50Ms: number | null;
  cpuTimeP99Ms: number | null;
  invocationStatus: Record<string, number>;
  series: MetricsBucket[];
}

export interface WorkerIssue {
  fingerprint: string;
  message: string;
  script: string | null;
  count: number;
  firstSeen: string;
  lastSeen: string;
  classification: "new" | "recurring";
  sampleRequestId: string | null;
}

export interface TraceSummary {
  traceId: string;
  script: string | null;
  startedAt: string;
  durationMs: number | null;
  spanCount: number;
  failed: boolean;
  spans: Array<{ spanId: string | null; name: string; durationMs: number | null; failed: boolean; timestamp: string }>;
}

export interface DeploymentRecord {
  id: string;
  createdOn: string;
  source: string | null;
  strategy: string | null;
  author: string | null;
  message: string | null;
  triggeredBy: string | null;
  versions: Array<{ versionId: string; percentage: number }>;
}

export interface VersionRecord {
  id: string;
  number: number | null;
  createdOn: string | null;
  source: string | null;
  author: string | null;
}

export interface LiveTailEvent {
  timestamp: string;
  script: string | null;
  outcome: string | null;
  method: string | null;
  route: string | null;
  status: number | null;
  logs: Array<{ level: string; message: string; timestamp: string | null }>;
  exceptions: Array<{ name: string; message: string }>;
}

export interface LogQuery {
  scripts: string[];
  span: ObservabilitySpan;
  search?: string | null;
  level?: string | null;
  outcome?: string | null;
  errorsOnly?: boolean;
  limit?: number;
  offset?: number;
  requestId?: string | null;
}

export interface CapabilityProbe {
  key: string;
  label: string;
  permission: string;
  ok: boolean;
  error: string | null;
}

/** Opens a WebSocket to a Cloudflare tail URL. The Workers runtime supports outbound WebSockets via fetch. */
export type TailSocketOpener = (url: string) => Promise<TailSocket>;
export interface TailSocket {
  onMessage(listener: (data: string) => void): void;
  onClose(listener: () => void): void;
  close(): void;
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const BEARER = /\b(bearer|token|secret|password|passwd|apikey|api_key|authorization)\b\s*[:=]?\s*\S+/gi;
const LONG_SECRET = /\b(?![0-9a-f]{8}-[0-9a-f]{4}-)[A-Za-z0-9+/_-]{32,}={0,2}/g;
const PHONE = /\+?\d[\d\s().-]{8,}\d/g;

/** Removes contact details, credentials and token-like strings from free text, then truncates. */
export function redact(value: unknown, max = 500): string {
  const text = typeof value === "string" ? value : value === undefined || value === null ? "" : safeStringify(value);
  return text
    .replace(EMAIL, "[email]")
    .replace(BEARER, "$1 [redacted]")
    .replace(LONG_SECRET, "[redacted]")
    .replace(PHONE, "[number]")
    .slice(0, max);
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function num(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length ? value : null;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function shapeOf(pathOrUrl: unknown): string | null {
  const raw = str(pathOrUrl);
  if (!raw) return null;
  try {
    const path = raw.startsWith("http") ? new URL(raw).pathname : raw.split("?")[0]!;
    return routeShape(path);
  } catch {
    return null;
  }
}

/** Reduces one Workers Observability event to the allowlisted fields. */
export function normalizeTelemetryEvent(raw: unknown, index = 0): TelemetryEvent {
  const event = record(raw);
  const meta = record(event.$metadata);
  const workers = record(event.$workers);
  const source = record(event.source);
  const workersEvent = record(workers.event);
  const request = record(workersEvent.request);
  const response = record(workersEvent.response);
  const version = record(workers.scriptVersion);
  const script = str(workers.scriptName) ?? str(meta.service);
  const messageSource = str(meta.message) ?? str(source.message) ?? str(source.event) ?? (typeof event.source === "string" ? event.source : null);
  const timestampRaw = event.timestamp ?? meta.timestamp;
  const timestamp = typeof timestampRaw === "number"
    ? new Date(timestampRaw).toISOString()
    : str(timestampRaw) ?? new Date(0).toISOString();
  return {
    id: str(meta.id) ?? `${timestamp}-${index}`,
    timestamp,
    script,
    environment: script ? environmentOfScript(script) : null,
    outcome: str(workers.outcome),
    level: str(meta.level) ?? str(source.level),
    message: redact(messageSource ?? ""),
    status: num(response.status) ?? num(source.status) ?? num(meta.statusCode),
    method: str(request.method) ?? str(source.method),
    route: str(source.route) ?? shapeOf(request.path ?? request.url ?? meta.url ?? source.path),
    requestId: str(workers.requestId) ?? str(meta.requestId),
    correlationId: str(source.correlationId),
    version: str(version.id) ?? str(version.tag),
    cpuMs: num(workers.cpuTimeMs),
    wallMs: num(workers.wallTimeMs) ?? num(source.ms),
    error: str(meta.error) ? redact(meta.error) : null,
    traceId: str(meta.traceId) ?? str(event.traceId),
    spanId: str(meta.spanId) ?? str(event.spanId),
  };
}

/** Reduces one tail (trace-v1) event to the allowlisted fields. Headers, cookies and cf are dropped. */
export function sanitizeTailEvent(raw: unknown): LiveTailEvent {
  const event = record(raw);
  const inner = record(event.event);
  const request = record(inner.request);
  const response = record(inner.response);
  const logs = Array.isArray(event.logs) ? event.logs : [];
  const exceptions = Array.isArray(event.exceptions) ? event.exceptions : [];
  const ts = num(event.eventTimestamp);
  return {
    timestamp: ts ? new Date(ts).toISOString() : new Date().toISOString(),
    script: str(event.scriptName),
    outcome: str(event.outcome),
    method: str(request.method),
    route: shapeOf(request.url),
    status: num(response.status),
    logs: logs.slice(0, 50).map((entry) => {
      const log = record(entry);
      const parts = Array.isArray(log.message) ? log.message : [log.message];
      const tsLog = num(log.timestamp);
      return {
        level: str(log.level) ?? "log",
        message: redact(parts.map((part) => (typeof part === "string" ? part : safeStringify(part))).join(" ")),
        timestamp: tsLog ? new Date(tsLog).toISOString() : null,
      };
    }),
    exceptions: exceptions.slice(0, 10).map((entry) => {
      const error = record(entry);
      return { name: str(error.name) ?? "Error", message: redact(error.message) };
    }),
  };
}

/** Groups error events into issues: same normalized message and script within the window. */
export function deriveIssues(events: TelemetryEvent[], windowStart: string, recentSince: string): WorkerIssue[] {
  const groups = new Map<string, WorkerIssue>();
  for (const event of events) {
    const text = event.error ?? event.message;
    if (!text) continue;
    const normalized = text.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, "<id>").replace(/\d+/g, "<n>").slice(0, 200);
    const fingerprint = `${event.script ?? "unknown"}|${normalized}`;
    const existing = groups.get(fingerprint);
    if (existing) {
      existing.count += 1;
      if (event.timestamp < existing.firstSeen) existing.firstSeen = event.timestamp;
      if (event.timestamp > existing.lastSeen) {
        existing.lastSeen = event.timestamp;
        existing.sampleRequestId = event.requestId ?? existing.sampleRequestId;
      }
    } else {
      groups.set(fingerprint, {
        fingerprint,
        message: text,
        script: event.script,
        count: 1,
        firstSeen: event.timestamp,
        lastSeen: event.timestamp,
        classification: "recurring",
        sampleRequestId: event.requestId,
      });
    }
  }
  const issues = [...groups.values()];
  for (const issue of issues) {
    issue.classification = issue.firstSeen >= recentSince && issue.firstSeen > windowStart ? "new" : "recurring";
  }
  return issues.sort((a, b) => b.count - a.count || b.lastSeen.localeCompare(a.lastSeen));
}

export function groupTraces(events: TelemetryEvent[]): TraceSummary[] {
  const byTrace = new Map<string, TelemetryEvent[]>();
  for (const event of events) {
    if (!event.traceId) continue;
    const list = byTrace.get(event.traceId) ?? [];
    list.push(event);
    byTrace.set(event.traceId, list);
  }
  return [...byTrace.entries()].map(([traceId, spans]) => {
    spans.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    const durations = spans.map((span) => span.wallMs).filter((value): value is number => value !== null);
    return {
      traceId,
      script: spans[0]?.script ?? null,
      startedAt: spans[0]?.timestamp ?? "",
      durationMs: durations.length ? Math.max(...durations) : null,
      spanCount: spans.length,
      failed: spans.some((span) => span.level === "error" || (span.outcome !== null && span.outcome !== "ok") || (span.status ?? 0) >= 500),
      spans: spans.slice(0, 100).map((span) => ({
        spanId: span.spanId,
        name: span.message || span.route || "span",
        durationMs: span.wallMs,
        failed: span.level === "error" || (span.status ?? 0) >= 500,
        timestamp: span.timestamp,
      })),
    };
  }).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

const SPAN_BUCKET: Record<ObservabilitySpan, number> = { "1h": 300_000, "6h": 900_000, "24h": 3_600_000, "7d": 21_600_000 };

function bucketStart(iso: string, size: number): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(Math.floor(ms / size) * size).toISOString() : iso;
}

export interface CommandTelemetryOptions extends CloudflareClientOptions {
  tailSocketOpener?: TailSocketOpener;
}

export class CommandTelemetryClient extends CloudflareObservabilityClient {
  private readonly tailSocketOpener: TailSocketOpener;

  constructor(options: CommandTelemetryOptions) {
    super(options);
    this.tailSocketOpener = options.tailSocketOpener ?? workersTailSocket(options.fetchImpl ?? fetch);
  }

  private account(): string {
    return this.requireAuth().accountId;
  }

  /** Workers inventory, scoped to Medveris scripts. */
  async workers(): Promise<ObservabilityEnvelope<Array<{ name: string; modifiedOn: string | null; createdOn: string | null; usageModel: string | null; handlers: string[]; environment: string | null; logpush: boolean | null; observability: unknown }>>> {
    return this.cached("command.workers", "1h", async () => {
      const scripts = await this.restGet<Array<Record<string, unknown>>>(`/accounts/${this.account()}/workers/scripts`);
      return scripts
        .filter((script) => String(script.id ?? "").startsWith("medveris-"))
        .map((script) => ({
          name: String(script.id),
          modifiedOn: str(script.modified_on),
          createdOn: str(script.created_on),
          usageModel: str(script.usage_model),
          handlers: Array.isArray(script.handlers) ? script.handlers.map(String) : [],
          environment: environmentOfScript(String(script.id)),
          logpush: typeof script.logpush === "boolean" ? script.logpush : null,
          observability: script.observability ?? null,
        }));
    }, "cloudflare-rest");
  }

  async deployments(script: string): Promise<ObservabilityEnvelope<DeploymentRecord[]>> {
    return this.cached(`command.deployments.${script}`, "7d", async () => {
      const result = await this.restGet<{ deployments?: Array<Record<string, unknown>> }>(
        `/accounts/${this.account()}/workers/scripts/${encodeURIComponent(script)}/deployments`,
      );
      return (result.deployments ?? []).map((deployment) => {
        const annotations = record(deployment.annotations);
        return {
          id: String(deployment.id),
          createdOn: String(deployment.created_on ?? ""),
          source: str(deployment.source),
          strategy: str(deployment.strategy),
          author: str(deployment.author_email),
          message: str(annotations["workers/message"]) ? redact(annotations["workers/message"], 300) : null,
          triggeredBy: str(annotations["workers/triggered_by"]),
          versions: (Array.isArray(deployment.versions) ? deployment.versions : []).map((entry) => {
            const version = record(entry);
            return { versionId: String(version.version_id ?? ""), percentage: num(version.percentage) ?? 0 };
          }),
        };
      });
    }, "cloudflare-rest");
  }

  async versions(script: string): Promise<ObservabilityEnvelope<VersionRecord[]>> {
    return this.cached(`command.versions.${script}`, "7d", async () => {
      const result = await this.restGet<{ items?: Array<Record<string, unknown>> }>(
        `/accounts/${this.account()}/workers/scripts/${encodeURIComponent(script)}/versions?per_page=20`,
      );
      return (result.items ?? []).map((item) => {
        const metadata = record(item.metadata);
        return {
          id: String(item.id),
          number: num(item.number),
          createdOn: str(metadata.created_on),
          source: str(metadata.source),
          author: str(metadata.author_email),
        };
      });
    }, "cloudflare-rest");
  }

  async domains(): Promise<ObservabilityEnvelope<Array<{ hostname: string; service: string; environment: string | null; zone: string | null }>>> {
    return this.cached("command.domains", "1h", async () => {
      const result = await this.restGet<Array<Record<string, unknown>>>(`/accounts/${this.account()}/workers/domains`);
      return result
        .filter((domain) => String(domain.service ?? "").startsWith("medveris-"))
        .map((domain) => ({
          hostname: String(domain.hostname),
          service: String(domain.service),
          environment: environmentOfScript(String(domain.service)),
          zone: str(domain.zone_name),
        }));
    }, "cloudflare-rest");
  }

  /** Invocation metrics from the documented workersInvocationsAdaptive fields. */
  async metrics(scripts: string[], span: ObservabilitySpan): Promise<ObservabilityEnvelope<WorkerMetrics[]>> {
    return this.cached(`command.metrics.${span}.${scripts.join(",")}`, span, async (range) => {
      const query = `
        query MedverisWorkerMetrics($accountTag: string!, $since: Time!, $until: Time!, $scripts: [string!]) {
          viewer {
            accounts(filter: { accountTag: $accountTag }) {
              workersInvocationsAdaptive(limit: 10000, filter: { datetime_geq: $since, datetime_leq: $until, scriptName_in: $scripts }) {
                sum { requests errors subrequests }
                quantiles { cpuTimeP50 cpuTimeP99 }
                dimensions { datetime scriptName status }
              }
            }
          }
        }`;
      type Row = {
        sum?: { requests?: number; errors?: number; subrequests?: number };
        quantiles?: { cpuTimeP50?: number; cpuTimeP99?: number };
        dimensions?: { datetime?: string; scriptName?: string; status?: string };
      };
      const data = await this.graphql<{ viewer?: { accounts?: Array<{ workersInvocationsAdaptive?: Row[] }> } }>(
        query,
        { accountTag: this.account(), since: range.start, until: range.end, scripts },
      );
      const rows = data.viewer?.accounts?.[0]?.workersInvocationsAdaptive ?? [];
      const size = SPAN_BUCKET[span];
      const byScript = new Map<string, WorkerMetrics & { cpu50: number[]; cpu99: number[]; buckets: Map<string, MetricsBucket> }>();
      for (const script of scripts) {
        byScript.set(script, {
          script, environment: environmentOfScript(script), requests: 0, errors: 0, subrequests: 0, errorRate: null,
          cpuTimeP50Ms: null, cpuTimeP99Ms: null, invocationStatus: {}, series: [], cpu50: [], cpu99: [], buckets: new Map(),
        });
      }
      for (const row of rows) {
        const name = row.dimensions?.scriptName ?? "";
        const entry = byScript.get(name);
        if (!entry) continue;
        const requests = Number(row.sum?.requests ?? 0);
        const errors = Number(row.sum?.errors ?? 0);
        const subrequests = Number(row.sum?.subrequests ?? 0);
        entry.requests += requests;
        entry.errors += errors;
        entry.subrequests += subrequests;
        const status = row.dimensions?.status ?? "unknown";
        entry.invocationStatus[status] = (entry.invocationStatus[status] ?? 0) + requests;
        if (row.quantiles?.cpuTimeP50 != null) entry.cpu50.push(Number(row.quantiles.cpuTimeP50));
        if (row.quantiles?.cpuTimeP99 != null) entry.cpu99.push(Number(row.quantiles.cpuTimeP99));
        if (row.dimensions?.datetime) {
          const key = bucketStart(row.dimensions.datetime, size);
          const bucket = entry.buckets.get(key) ?? { time: key, requests: 0, errors: 0, subrequests: 0 };
          bucket.requests += requests;
          bucket.errors += errors;
          bucket.subrequests += subrequests;
          entry.buckets.set(key, bucket);
        }
      }
      // cpuTime quantiles are reported in microseconds.
      return [...byScript.values()].map(({ cpu50, cpu99, buckets, ...entry }) => ({
        ...entry,
        errorRate: entry.requests > 0 ? entry.errors / entry.requests : null,
        cpuTimeP50Ms: cpu50.length ? Math.round((cpu50.reduce((a, b) => a + b, 0) / cpu50.length) / 10) / 100 : null,
        cpuTimeP99Ms: cpu99.length ? Math.round(Math.max(...cpu99) / 10) / 100 : null,
        series: [...buckets.values()].sort((a, b) => a.time.localeCompare(b.time)),
      }));
    }, "cloudflare-graphql");
  }

  private telemetryBody(query: LogQuery, view: "events", extraFilters: Array<Record<string, unknown>> = []) {
    const range = timeRangeFor(query.span, this.now());
    const filters: Array<Record<string, unknown>> = [];
    if (query.scripts.length === 1) filters.push({ key: "$workers.scriptName", operation: "eq", type: "string", value: query.scripts[0] });
    else if (query.scripts.length > 1) filters.push({ key: "$workers.scriptName", operation: "in", type: "string", value: query.scripts });
    if (query.level) filters.push({ key: "$metadata.level", operation: "eq", type: "string", value: query.level });
    if (query.errorsOnly) filters.push({ key: "$metadata.level", operation: "eq", type: "string", value: "error" });
    if (query.outcome) filters.push({ key: "$workers.outcome", operation: "eq", type: "string", value: query.outcome });
    if (query.requestId) filters.push({ key: "$workers.requestId", operation: "eq", type: "string", value: query.requestId });
    filters.push(...extraFilters);
    return {
      queryId: "medveris-command-centre",
      timeframe: { from: Date.parse(range.start), to: Date.parse(range.end) },
      view,
      limit: Math.max(1, Math.min(query.limit ?? 100, 2000)),
      ...(query.offset ? { offset: String(query.offset) } : {}),
      dry: false,
      parameters: {
        datasets: ["cloudflare-workers"],
        filters,
        filterCombination: "and",
        ...(query.search ? { needle: { value: query.search, isRegex: false, matchCase: false } } : {}),
      },
    };
  }

  private async telemetryEvents(query: LogQuery, extraFilters: Array<Record<string, unknown>> = []): Promise<{ events: TelemetryEvent[]; statistics: Record<string, unknown> | null }> {
    const body = this.telemetryBody(query, "events", extraFilters);
    const result = await this.rest<Record<string, unknown>>("POST", `/accounts/${this.account()}/workers/observability/telemetry/query`, body);
    const eventsBlock = record(result.events);
    const list = Array.isArray(eventsBlock.events) ? eventsBlock.events : Array.isArray(result.events) ? (result.events as unknown[]) : [];
    const run = record(result.run);
    return {
      events: list.map((event, index) => normalizeTelemetryEvent(event, index)),
      statistics: Object.keys(record(run.statistics)).length ? record(run.statistics) : (result.statistics ? record(result.statistics) : null),
    };
  }

  /** Historical Workers Logs search (Workers Observability telemetry query, events view). */
  async logs(query: LogQuery): Promise<ObservabilityEnvelope<{ events: TelemetryEvent[]; statistics: Record<string, unknown> | null }>> {
    const key = `command.logs.${query.span}.${query.scripts.join(",")}.${query.search ?? ""}.${query.level ?? ""}.${query.outcome ?? ""}.${query.errorsOnly ? 1 : 0}.${query.limit ?? 100}.${query.offset ?? 0}.${query.requestId ?? ""}`;
    return this.cached(key, query.span, () => this.telemetryEvents(query), "cloudflare-rest");
  }

  /** Issues derived from error events in the window (sampled by Workers Logs head sampling). */
  async issues(scripts: string[], span: ObservabilitySpan): Promise<ObservabilityEnvelope<WorkerIssue[]>> {
    return this.cached(`command.issues.${span}.${scripts.join(",")}`, span, async (range) => {
      const { events } = await this.telemetryEvents({ scripts, span, errorsOnly: true, limit: 2000 });
      const recentMs = Math.min(SPAN_BUCKET[span] * 4, Date.parse(range.end) - Date.parse(range.start));
      return deriveIssues(events, range.start, new Date(Date.parse(range.end) - recentMs).toISOString());
    }, "cloudflare-rest");
  }

  /** Trace spans recorded by Workers tracing (wrangler `observability.traces.enabled`). */
  async traces(scripts: string[], span: ObservabilitySpan, limit = 500): Promise<ObservabilityEnvelope<TraceSummary[]>> {
    return this.cached(`command.traces.${span}.${scripts.join(",")}.${limit}`, span, async () => {
      const { events } = await this.telemetryEvents(
        { scripts, span, limit },
        [{ key: "$metadata.traceId", operation: "exists", type: "string" }],
      );
      return groupTraces(events);
    }, "cloudflare-rest");
  }

  async hyperdrive(): Promise<ObservabilityEnvelope<Array<{ id: string; name: string; environment: string | null; binding: string | null; origin: { scheme: string | null; database: string | null; host: string | null; port: number | null; viaVpcService: boolean }; caching: boolean | null }>>> {
    return this.cached("command.hyperdrive", "1h", async () => {
      const configs = await this.restGet<Array<Record<string, unknown>>>(`/accounts/${this.account()}/hyperdrive/configs`);
      const known = new Map<string, { environment: string; binding: string }>();
      for (const manifest of Object.values(COMMAND_ENVIRONMENT_MANIFEST)) {
        for (const entry of manifest.hyperdrive) known.set(entry.id, { environment: manifest.environment, binding: entry.binding });
      }
      return configs
        .filter((config) => known.has(String(config.id)))
        .map((config) => {
          const origin = record(config.origin);
          const caching = record(config.caching);
          return {
            id: String(config.id),
            name: String(config.name ?? ""),
            environment: known.get(String(config.id))?.environment ?? null,
            binding: known.get(String(config.id))?.binding ?? null,
            origin: {
              scheme: str(origin.scheme),
              database: str(origin.database),
              host: str(origin.host),
              port: num(origin.port),
              viaVpcService: Boolean(origin.service_id),
            },
            caching: typeof caching.disabled === "boolean" ? !caching.disabled : null,
          };
        });
    }, "cloudflare-rest");
  }

  async r2(): Promise<ObservabilityEnvelope<Array<{ name: string; environment: string | null; createdOn: string | null; location: string | null }>>> {
    return this.cached("command.r2", "1h", async () => {
      const result = await this.restGet<{ buckets?: Array<Record<string, unknown>> }>(`/accounts/${this.account()}/r2/buckets`);
      const known = new Map<string, string>();
      for (const manifest of Object.values(COMMAND_ENVIRONMENT_MANIFEST)) for (const bucket of manifest.r2Buckets) known.set(bucket, manifest.environment);
      return (result.buckets ?? [])
        .filter((bucket) => known.has(String(bucket.name)))
        .map((bucket) => ({
          name: String(bucket.name),
          environment: known.get(String(bucket.name)) ?? null,
          createdOn: str(bucket.creation_date),
          location: str(bucket.location),
        }));
    }, "cloudflare-rest");
  }

  async queues(): Promise<ObservabilityEnvelope<Array<{ name: string; id: string; environment: string | null; producers: number; consumers: number; createdOn: string | null; modifiedOn: string | null }>>> {
    return this.cached("command.queues", "1h", async () => {
      const result = await this.restGet<Array<Record<string, unknown>>>(`/accounts/${this.account()}/queues`);
      const known = new Map<string, string>();
      for (const manifest of Object.values(COMMAND_ENVIRONMENT_MANIFEST)) for (const queue of manifest.queues) known.set(queue, manifest.environment);
      return result
        .filter((queue) => known.has(String(queue.queue_name)))
        .map((queue) => ({
          name: String(queue.queue_name),
          id: String(queue.queue_id ?? ""),
          environment: known.get(String(queue.queue_name)) ?? null,
          producers: Array.isArray(queue.producers) ? queue.producers.length : num(queue.producers_total_count) ?? 0,
          consumers: Array.isArray(queue.consumers) ? queue.consumers.length : num(queue.consumers_total_count) ?? 0,
          createdOn: str(queue.created_on),
          modifiedOn: str(queue.modified_on),
        }));
    }, "cloudflare-rest");
  }

  async durableObjects(): Promise<ObservabilityEnvelope<Array<{ id: string; name: string; script: string; className: string; environment: string | null }>>> {
    return this.cached("command.durable-objects", "1h", async () => {
      const result = await this.restGet<Array<Record<string, unknown>>>(`/accounts/${this.account()}/workers/durable_objects/namespaces`);
      return result
        .filter((namespace) => String(namespace.script ?? "").startsWith("medveris-"))
        .map((namespace) => ({
          id: String(namespace.id),
          name: String(namespace.name ?? ""),
          script: String(namespace.script),
          className: String(namespace.class ?? ""),
          environment: environmentOfScript(String(namespace.script)),
        }));
    }, "cloudflare-rest");
  }

  /** Checks which Cloudflare APIs the configured token can read. Reports reasons, never the token. */
  async capabilities(): Promise<CapabilityProbe[]> {
    if (!this.isConfigured()) {
      return [{ key: "configuration", label: "Cloudflare API credentials", permission: "CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID", ok: false, error: "Not configured" }];
    }
    const script = COMMAND_ENVIRONMENT_MANIFEST.production.script;
    const probes: Array<{ key: string; label: string; permission: string; run: () => Promise<unknown> }> = [
      { key: "scripts", label: "Workers scripts and inventory", permission: "Workers Scripts Read", run: () => this.restGet(`/accounts/${this.account()}/workers/scripts`) },
      { key: "deployments", label: "Deployments and versions", permission: "Workers Scripts Read", run: () => this.restGet(`/accounts/${this.account()}/workers/scripts/${script}/deployments`) },
      { key: "domains", label: "Custom domains", permission: "Workers Scripts Read", run: () => this.restGet(`/accounts/${this.account()}/workers/domains`) },
      { key: "metrics", label: "Workers metrics (GraphQL)", permission: "Account Analytics Read", run: () => this.graphql(`query { viewer { accounts(filter: { accountTag: "${this.account()}" }) { workersInvocationsAdaptive(limit: 1, filter: { datetime_geq: "${new Date(this.now() - 3_600_000).toISOString()}", datetime_leq: "${new Date(this.now()).toISOString()}" }) { sum { requests } } } } }`, {}) },
      { key: "telemetry", label: "Workers Logs and traces (telemetry query)", permission: "Workers Observability (Cloudflare documents Write for the query endpoint)", run: () => this.rest("POST", `/accounts/${this.account()}/workers/observability/telemetry/query`, this.telemetryBody({ scripts: [script], span: "1h", limit: 1 }, "events")) },
      { key: "hyperdrive", label: "Hyperdrive configurations", permission: "Hyperdrive Read", run: () => this.restGet(`/accounts/${this.account()}/hyperdrive/configs`) },
      { key: "r2", label: "R2 buckets", permission: "Workers R2 Storage Read", run: () => this.restGet(`/accounts/${this.account()}/r2/buckets`) },
      { key: "queues", label: "Queues", permission: "Queues Read", run: () => this.restGet(`/accounts/${this.account()}/queues`) },
      { key: "durable-objects", label: "Durable Objects namespaces", permission: "Workers Scripts Read", run: () => this.restGet(`/accounts/${this.account()}/workers/durable_objects/namespaces`) },
    ];
    return Promise.all(probes.map(async (probe) => {
      try {
        await probe.run();
        return { key: probe.key, label: probe.label, permission: probe.permission, ok: true, error: null };
      } catch (error) {
        return { key: probe.key, label: probe.label, permission: probe.permission, ok: false, error: error instanceof Error ? error.message : "Request failed" };
      }
    }));
  }

  /**
   * Opens a Cloudflare tail on a Medveris script and relays sanitized events. The tail session is
   * deleted when the listener stops. Tail data is sampled by Cloudflare under high load.
   */
  async openLiveTail(script: string, onEvent: (event: LiveTailEvent) => void, onClosed: (reason: string) => void): Promise<{ close: () => Promise<void>; expiresAt: string | null }> {
    if (!environmentOfScript(script)) throw new CloudflareObservabilityError("Live tail is limited to Medveris Workers", "upstream");
    const tail = await this.rest<{ id: string; url: string; expires_at?: string }>(
      "POST",
      `/accounts/${this.account()}/workers/scripts/${encodeURIComponent(script)}/tails`,
      {},
    );
    let socket: TailSocket;
    try {
      socket = await this.tailSocketOpener(tail.url);
    } catch (error) {
      await this.deleteTail(script, tail.id);
      throw error;
    }
    let closed = false;
    socket.onMessage((data) => {
      try {
        const parsed = JSON.parse(data) as unknown;
        for (const item of Array.isArray(parsed) ? parsed : [parsed]) onEvent(sanitizeTailEvent(item));
      } catch {
        // Ignore frames that are not JSON tail events.
      }
    });
    socket.onClose(() => {
      if (!closed) onClosed("Cloudflare closed the tail session");
    });
    return {
      expiresAt: str(tail.expires_at),
      close: async () => {
        closed = true;
        try {
          socket.close();
        } finally {
          await this.deleteTail(script, tail.id);
        }
      },
    };
  }

  private async deleteTail(script: string, id: string): Promise<void> {
    try {
      await this.rest("DELETE", `/accounts/${this.account()}/workers/scripts/${encodeURIComponent(script)}/tails/${encodeURIComponent(id)}`);
    } catch {
      // Tails also expire on their own; a failed cleanup must not break the stream.
    }
  }
}

/** Outbound WebSocket through fetch, as supported by the Workers runtime (trace-v1 subprotocol). */
function workersTailSocket(fetchImpl: (input: string, init?: RequestInit) => Promise<Response>): TailSocketOpener {
  return async (url) => {
    const response = await fetchImpl(url.replace(/^wss:/, "https:").replace(/^ws:/, "http:"), {
      headers: { upgrade: "websocket", "sec-websocket-protocol": "trace-v1" },
    });
    const ws = (response as Response & { webSocket?: WebSocket & { accept(): void } }).webSocket;
    if (!ws) throw new CloudflareObservabilityError("Live tail needs the Workers runtime (outbound WebSocket was not established)", "upstream");
    ws.accept();
    return {
      onMessage: (listener) => ws.addEventListener("message", (event) => {
        const data = (event as MessageEvent).data;
        listener(typeof data === "string" ? data : new TextDecoder().decode(data as ArrayBuffer));
      }),
      onClose: (listener) => ws.addEventListener("close", () => listener()),
      close: () => ws.close(1000, "operator closed the stream"),
    };
  };
}

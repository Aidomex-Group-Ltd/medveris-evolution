import type { Sql } from "@medveris/db";
import { errorFields, logEvent, metric } from "@medveris/platform";
import { claimOutboxEvent, failOutboxEvent, outboxMetrics, reclaimStaleOutbox, type OutboxMetrics, type ReclaimResult } from "./outbox.js";
import type { DispatchResult, OutboxEvent } from "./outbox.js";
import { checkpointAllTenants, type CheckpointResult } from "./integrity.js";
import { handleEvent, relayOutbox, type QueueProducer, type RealtimeSink, type RelayResult } from "./queue.js";
import { runBillingCycle, type BillingCycleResult } from "./billing.js";
import { maybeExpireStaleGrants, type GrantExpiryResult } from "./grants.js";
import { maybeExpireRbacShadowGrants, type RbacExpiryResult } from "./rbac.js";
import { maybeEscalateDepartmentRequests, type DepartmentEscalationResult } from "./department-escalation.js";
import { maybePurgeExpiredExports, type ExportPurgeResult } from "./exports.js";
import { maybeRunCareBilling, type CareBillingResult } from "./care-billing.js";
import { maybeFlagSecurityAnomaly, type SecurityAnomalyResult } from "./security.js";

export interface JobsCycleResult {
  processed: number;
  relay: RelayResult | null;
  reclaimed: ReclaimResult;
  backlog: OutboxMetrics[];
  checkpoints: CheckpointResult[];
  checkpointError: string | null;
  billing: BillingCycleResult | null;
  billingError: string | null;
  notifications: number | null;
  notificationsError: string | null;
  grants: GrantExpiryResult | null;
  grantsError: string | null;
  rbac: RbacExpiryResult | null;
  rbacError: string | null;
  departmentEscalations: DepartmentEscalationResult | null;
  departmentEscalationsError: string | null;
  exports: ExportPurgeResult | null;
  exportsError: string | null;
  security: SecurityAnomalyResult | null;
  securityError: string | null;
  careBilling: CareBillingResult | null;
  careBillingError: string | null;
}

/** Subscription lifecycle work is daily or hourly in nature; running it every few minutes is enough. */
const BILLING_INTERVAL_MS = 10 * 60_000;
let lastBillingRun = 0;

/** Inventory thresholds change slowly; a scan every few minutes is plenty. */
const NOTIFICATION_INTERVAL_MS = 5 * 60_000;
let lastNotificationScan = 0;

async function maybeRunBilling(sql: Sql): Promise<{ billing: BillingCycleResult | null; billingError: string | null }> {
  if (Date.now() - lastBillingRun < BILLING_INTERVAL_MS) return { billing: null, billingError: null };
  lastBillingRun = Date.now();
  try {
    const billing = await runBillingCycle(sql);
    metric("jobs.billing_cycle", 1, billing as unknown as Record<string, unknown>);
    return { billing, billingError: null };
  } catch (error) {
    logEvent("error", "billing_cycle_failed", errorFields(error, false));
    return { billing: null, billingError: (error as Error).message };
  }
}

async function maybeScanNotifications(sql: Sql): Promise<{ notifications: number | null; notificationsError: string | null }> {
  if (Date.now() - lastNotificationScan < NOTIFICATION_INTERVAL_MS) return { notifications: null, notificationsError: null };
  lastNotificationScan = Date.now();
  try {
    const rows = await sql`select app.enqueue_inventory_notifications() as inserted`;
    const notifications = Number(rows[0]?.inserted ?? 0);
    if (notifications > 0) metric("jobs.notifications_enqueued", notifications, {});
    return { notifications, notificationsError: null };
  } catch (error) {
    logEvent("error", "notification_scan_failed", errorFields(error, false));
    return { notifications: null, notificationsError: (error as Error).message };
  }
}

async function maybeRunGrants(sql: Sql, signingKey: string, keyId: string): Promise<{ grants: GrantExpiryResult | null; grantsError: string | null }> {
  const result = await maybeExpireStaleGrants(sql, signingKey, keyId);
  return { grants: result, grantsError: result.error };
}

async function maybeRunRbacExpiry(sql: Sql): Promise<{ rbac: RbacExpiryResult | null; rbacError: string | null }> {
  const result = await maybeExpireRbacShadowGrants(sql);
  return { rbac: result, rbacError: result.error };
}

async function maybeRunDepartmentEscalations(sql: Sql): Promise<{
  departmentEscalations: DepartmentEscalationResult | null;
  departmentEscalationsError: string | null;
}> {
  const result = await maybeEscalateDepartmentRequests(sql);
  return { departmentEscalations: result, departmentEscalationsError: result.error };
}

async function maybeRunExportPurge(sql: Sql): Promise<{ exports: ExportPurgeResult | null; exportsError: string | null }> {
  const result = await maybePurgeExpiredExports(sql);
  return { exports: result, exportsError: result.error };
}


export interface JobsCycleOptions {
  /** Optional override for the outbox dispatcher (the AI inference consumer uses this). */
  dispatch?: (event: OutboxEvent) => DispatchResult | Promise<DispatchResult>;
  maxEvents?: number;
  /** With a queue, events are relayed to it; without one they are handled in-process. */
  producer?: QueueProducer | null;
  realtime?: RealtimeSink | null;
  realtimeEventTypes?: readonly string[];
  relayBatchSize?: number;
  perTenantBatchLimit?: number;
  /** Phase 4 recurring-care billing and overdue reminders; follows FEATURE_UNIVERSAL_BILLING (default off). */
  careBilling?: boolean;
}

export async function drainOutbox(sql: Sql, maxEvents = Number.POSITIVE_INFINITY, options: Pick<JobsCycleOptions, "realtime" | "realtimeEventTypes" | "dispatch"> = {}): Promise<number> {
  let processed = 0;
  const deps = { sql, dlq: null, realtime: options.realtime ?? null, realtimeEventTypes: options.realtimeEventTypes ?? [], dispatch: options.dispatch };
  for (let claimed = 0; claimed < maxEvents; claimed += 1) {
    const event = await claimOutboxEvent(sql);
    if (!event) break;
    try {
      await handleEvent(deps, event);
      processed += 1;
    } catch (error) {
      await failOutboxEvent(sql, event, (error as Error).message);
    }
  }
  return processed;
}

const PROCESSING_LEASE_SECONDS = 600;
const QUEUED_REDELIVER_SECONDS = 1800;

export async function runJobsCycle(
  sql: Sql,
  signingKey: string,
  keyId: string,
  options: JobsCycleOptions = {},
): Promise<JobsCycleResult> {
  const reclaimed = await reclaimStaleOutbox(sql, { processingLeaseSeconds: PROCESSING_LEASE_SECONDS, queuedRedeliverSeconds: QUEUED_REDELIVER_SECONDS });
  if (reclaimed.processing || reclaimed.queued) metric("jobs.reclaimed", reclaimed.processing + reclaimed.queued, reclaimed as unknown as Record<string, unknown>);
  let processed = 0;
  let relay: RelayResult | null = null;
  if (options.producer) {
    relay = await relayOutbox(sql, options.producer, {
      batchSize: options.relayBatchSize ?? 100,
      perTenant: options.perTenantBatchLimit ?? 25,
      maxBatches: Math.max(1, Math.ceil((options.maxEvents ?? 500) / (options.relayBatchSize ?? 100))),
    });
  } else {
    processed = await drainOutbox(sql, options.maxEvents, options);
  }
  const backlog = await outboxMetrics(sql).catch((error: unknown) => {
    logEvent("warn", "outbox_metrics_failed", errorFields(error, false));
    return [] as OutboxMetrics[];
  });
  for (const row of backlog) {
    metric("jobs.backlog", row.events, { status: row.status, oldestSeconds: Math.round(row.oldestSeconds), maxAttempts: row.maxAttempts });
  }
  const billing = await maybeRunBilling(sql);
  const notifications = await maybeScanNotifications(sql);
  const grants = await maybeRunGrants(sql, signingKey, keyId);
  const rbacExpiry = await maybeRunRbacExpiry(sql);
  const departmentEscalations = await maybeRunDepartmentEscalations(sql);
  const exports = await maybeRunExportPurge(sql);
  const security = await maybeFlagSecurityAnomaly(sql).catch((error: unknown) => {
    logEvent("error", "security_anomaly_failed", errorFields(error, false));
    return null;
  });
  const securityPart = { security, securityError: security?.error ?? null };
  const careBilling = await maybeRunCareBilling(sql, options.careBilling ?? process.env.FEATURE_UNIVERSAL_BILLING === "true");
  const careBillingPart = { careBilling, careBillingError: careBilling?.error ?? null };
  try {
    const checkpoints = await checkpointAllTenants(sql, signingKey, keyId);
    return { processed, relay, reclaimed, backlog, checkpoints, checkpointError: null, ...billing, ...notifications, ...grants, ...rbacExpiry, ...departmentEscalations, ...exports, ...securityPart, ...careBillingPart };
  } catch (error) {
    return { processed, relay, reclaimed, backlog, checkpoints: [], checkpointError: (error as Error).message, ...billing, ...notifications, ...grants, ...rbacExpiry, ...departmentEscalations, ...exports, ...securityPart, ...careBillingPart };
  }
}

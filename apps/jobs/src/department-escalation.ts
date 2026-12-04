import type { Sql, Tx } from "@medveris/db";
import { withContext } from "@medveris/db";
import { departmentRequestNeedsEscalation, OPEN_DEPARTMENT_REQUEST_STATUSES } from "@medveris/domain";
import { errorFields, logEvent, metric } from "@medveris/platform";
import type { DispatchResult, OutboxEvent } from "./outbox.js";

/**
 * Escalation sweep for open departmental requests.
 *
 * Overdue and escalation flags are computed from `due_at` and status, so this runner does not
 * mutate the request: it records one `escalated` event per request and due date and publishes a
 * `department.request.escalated` outbox event so notification consumers can act on it. The
 * request row and its version stay untouched, and the event trail remains append-only.
 *
 * Re-running is safe. The event/outbox pair is keyed on the request id plus its due timestamp, so a
 * later due-date change (which yields a new timestamp) escalates again while an unchanged overdue
 * request is reported once.
 */

export interface DepartmentEscalationResult {
  escalated: number;
  tenants: number;
  error: string | null;
}

/** Due windows move at clinical pace; a scan every few minutes is sufficient and stays idempotent. */
const DEPARTMENT_ESCALATION_INTERVAL_MS = 5 * 60_000;
let lastEscalationRun = 0;

interface DueRequestRow {
  id: string;
  patientId: string;
  departmentId: string;
  routingCode: string;
  priority: string;
  status: string;
  dueAt: Date;
  assignedTo: string | null;
  escalationPolicy: string | null;
}

function dueKey(dueAt: Date): string {
  return dueAt.toISOString();
}

async function escalateTenant(tx: Tx, tenantId: string, now: Date): Promise<number> {
  const rows = await tx<DueRequestRow[]>`
    select r.id, r.patient_id as "patientId", r.department_id as "departmentId",
           r.routing_code as "routingCode", r.priority, r.status, r.due_at as "dueAt",
           r.assigned_to as "assignedTo", r.escalation_policy as "escalationPolicy"
      from department_requests r
     where r.tenant_id = ${tenantId}
       and r.status = any(${OPEN_DEPARTMENT_REQUEST_STATUSES as unknown as string[]}::text[])
       and r.due_at is not null
       and not exists (
         select 1
           from department_request_events e
          where e.tenant_id = r.tenant_id
            and e.request_id = r.id
            and e.event = 'escalated'
            and e.changes ->> 'dueAt' = to_char(r.due_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
       )
     order by r.due_at
     limit 200
  `;

  let escalated = 0;
  for (const row of rows) {
    if (!departmentRequestNeedsEscalation(row.status, row.dueAt, now)) continue;
    const key = dueKey(row.dueAt);
    const eventId = crypto.randomUUID();
    await tx`
      insert into department_request_events (
        id, tenant_id, request_id, event, from_status, to_status, note, changes, actor_user_id, actor_roles
      ) values (
        ${eventId}, ${tenantId}, ${row.id}, ${"escalated"}, ${row.status}, ${row.status},
        ${"Due date reached; department escalation recorded by the scheduled sweep."},
        ${tx.json({
          dueAt: key,
          priority: row.priority,
          routingCode: row.routingCode,
          departmentId: row.departmentId,
          assignedTo: row.assignedTo,
          escalationPolicy: row.escalationPolicy,
          source: "jobs.department-escalation",
        } as never)},
        ${null}, ${[]}
      )
    `;
    await tx`
      insert into outbox_events (id, tenant_id, event_type, aggregate_id, aggregate_version, payload, occurred_at, idempotency_key)
      values (
        ${crypto.randomUUID()}, ${tenantId}, ${"department.request.escalated"}, ${row.id}, ${null},
        ${tx.json({
          requestId: row.id,
          patientId: row.patientId,
          departmentId: row.departmentId,
          routingCode: row.routingCode,
          priority: row.priority,
          dueAt: key,
          escalationPolicy: row.escalationPolicy,
          source: "jobs.department-escalation",
        } as never)},
        ${now}, ${`department-escalation:${row.id}:${key}`}
      )
    `;
    escalated += 1;
  }
  return escalated;
}

/**
 * Delivery half of the escalation: turns a `department.request.escalated` outbox event into inbox
 * rows for the receiving department's leads (facility administrators when no lead is assigned).
 *
 * The dedupe key is the same request/due-date pair the sweep uses, so a redelivered event or a
 * replayed outbox row cannot notify twice. The text is aggregate-only: it names the routing code,
 * priority and due time, never a patient or a free-text request description.
 */
export async function handleDepartmentEscalationNotification(sql: Sql, event: OutboxEvent): Promise<DispatchResult> {
  const requestId = event.aggregateId;
  if (!event.tenantId || !requestId) return { handled: true, detail: "department-escalation-missing-scope" };
  const payload = event.payload;
  const routingCode = typeof payload.routingCode === "string" ? payload.routingCode : "department";
  const priority = typeof payload.priority === "string" ? payload.priority : "routine";
  const dueAt = typeof payload.dueAt === "string" ? payload.dueAt : null;
  const dedupeKey = `department-escalation:${requestId}:${dueAt ?? "unknown"}`;
  const title = `Overdue ${routingCode} request`;
  const body = dueAt
    ? `A ${priority} request in the ${routingCode} queue passed its due time of ${dueAt}. Review it in the department queue.`
    : `A ${priority} request in the ${routingCode} queue is overdue. Review it in the department queue.`;

  const rows = await withContext(sql, { tenantId: event.tenantId, actorKind: "system" }, (tx) => tx`
    select app.enqueue_department_escalation_notification(
      ${event.tenantId}, ${requestId}, ${title}, ${body}, ${dedupeKey}
    ) as recipients`);
  const recipients = Number(rows[0]?.recipients ?? 0);
  if (recipients) metric("jobs.department_escalation_notifications", recipients, {});
  return {
    handled: true,
    detail: recipients ? `department-escalation-notified:${recipients}` : "department-escalation-no-new-recipients",
  };
}

export async function maybeEscalateDepartmentRequests(
  sql: Sql,
  now = Date.now(),
): Promise<DepartmentEscalationResult> {
  if (now - lastEscalationRun < DEPARTMENT_ESCALATION_INTERVAL_MS) {
    return { escalated: 0, tenants: 0, error: null };
  }
  lastEscalationRun = now;
  try {
    const tenants = await sql<{ id: string }[]>`
      select id from tenants where status = 'active' order by created_at
    `;
    let escalated = 0;
    for (const tenant of tenants) {
      const tenantId = String(tenant.id);
      escalated += await withContext(sql, { tenantId, actorKind: "system" }, (tx) =>
        escalateTenant(tx, tenantId, new Date(now)));
    }
    if (escalated) metric("jobs.department_escalations", escalated, { tenants: tenants.length });
    return { escalated, tenants: tenants.length, error: null };
  } catch (error) {
    logEvent("error", "department_escalation_failed", errorFields(error, false));
    return { escalated: 0, tenants: 0, error: (error as Error).message };
  }
}

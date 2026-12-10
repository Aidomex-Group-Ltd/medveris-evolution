import { Hono, type Context } from "hono";
import {
  departmentQueueQuerySchema,
  departmentRequestAssignSchema,
  departmentRequestCreateSchema,
  departmentRequestInvoiceSchema,
  departmentRequestPaymentOverrideSchema,
  departmentRequestQuerySchema,
  departmentRequestStageSchema,
  departmentRequestTransitionSchema,
  departmentRequestUpdateSchema,
  uuidSchema,
} from "@medveris/contracts";
import {
  canReadClinical,
  canWorkQueue,
  hasRole,
  type ActorContext,
  type QueueDepartment,
} from "@medveris/authz";
import type { Tx } from "@medveris/db";
import {
  assertDepartmentRequestTransition,
  departmentRequestIsOverdue,
  departmentRequestNeedsEscalation,
  departmentStageLabel,
  OPEN_DEPARTMENT_REQUEST_STATUSES,
  paymentClearanceBlocksStart,
  paymentClearanceMessage,
  resolvePaymentClearance,
  resolveStage,
  SERVICE_START_STATUSES,
  stagesFor,
  type ClearanceCoverFacts,
  type PaymentClearance,
  type ResolvedClearance,
  type DepartmentRequestActor,
  type DepartmentRequestRoutingCode,
  type DepartmentRequestStatus,
} from "@medveris/domain";
import { requireStaff, withStaffActor } from "../auth/middleware.js";
import { requestActor, requestAudit, requireRows } from "../lib/actor.js";
import { writeAudit, writeOutbox } from "../lib/audit.js";
import { AppError, ConflictError, ForbiddenError, ValidationError } from "../lib/errors.js";
import { ensureMatch, parseJson, parseQuery } from "../lib/http.js";
import { idempotencyKey, uniqueViolation } from "../lib/idempotency.js";
import type { AppEnv } from "../types.js";

export const departmentRequestRoutes = new Hono<AppEnv>();

/**
 * Legacy queue permissions are keyed by the workflow department; the request routing code adds
 * nursing, maternity, finance and records. Department staff may work their own routing code.
 */
const QUEUE_FOR_ROUTING: Readonly<Record<DepartmentRequestRoutingCode, QueueDepartment | null>> = Object.freeze({
  nursing: "procedure",
  maternity: "procedure",
  laboratory: "laboratory",
  imaging: "imaging",
  pharmacy: "pharmacy",
  theatre: "theatre",
  procedure: "procedure",
  finance: null,
  records: null,
  other: "other",
});

/** Roles that coordinate requests across departments (create, assign, reprioritise, decide). */
const COORDINATOR_ROLES = [
  "facility_admin", "department_admin", "unit_lead", "clinician", "specialist_clinician",
] as const;

/** Roles that may see requests, in addition to the staff of the receiving queue. */
const REQUEST_READ_ROLES = [
  ...COORDINATOR_ROLES, "nurse", "midwife", "receptionist", "records", "finance", "auditor",
] as const;

/** Non-administrative requests need a clinician authoriser and a canonical record. */
const CLINICAL_REQUEST_KINDS = new Set(["clinical-order", "prescription", "referral", "result-follow-up"]);

const REQUEST_SELECT = (tx: Tx) => tx`
  r.id, r.tenant_id, r.patient_id, r.encounter_id, r.department_id, r.unit_id, r.routing_code, r.request_kind,
  r.description, r.instructions, r.authorization_basis, r.authorizing_clinician_id,
  r.service_order_id, r.medication_order_id, r.pharmacy_prescription_id, r.referral_id, r.follow_up_id,
  r.priority, r.status, r.status_note, r.assigned_to, r.assigned_by, r.assigned_at, r.due_at,
  r.escalation_policy, r.source, r.version, r.requested_by, r.created_at, r.updated_at, r.completed_at,
  d.code as department_code, d.name as department_name,
  u.name as unit_name,
  requester.display_name as requested_by_name,
  assignee.display_name as assignee_name,
  assigner.display_name as assigned_by_name,
  p.public_id, p.patient_number, p.given_name, p.family_name,
  e.state as encounter_state,
  ${requestProgressSelect(tx)}
`;

/**
 * Stage, clinical-progress and payment columns for a request aliased `r`. Shared with the work
 * queue (workflow.ts) so both views label and gate a request the same way.
 */
export const requestProgressSelect = (tx: Tx) => tx`
  r.invoice_id, r.stage, r.payment_clearance, r.payment_clearance_note, r.payment_cleared_at,
  (select so.status from service_orders so where so.id = r.service_order_id and so.tenant_id = r.tenant_id) as order_status,
  (select rr.status from radiology_reports rr
    where rr.order_id = r.service_order_id and rr.tenant_id = r.tenant_id and rr.status <> 'cancelled'
    order by case rr.status when 'final' then 0 when 'corrected' then 0 when 'preliminary' then 1 else 2 end, rr.created_at desc
    limit 1) as report_status,
  (select bool_and(exists (select 1 from lab_results lr where lr.order_item_id = i.id and lr.status = 'final'))
     from service_order_items i
    where i.order_id = r.service_order_id and i.tenant_id = r.tenant_id and i.status <> 'cancelled') as results_final,
  (select to_jsonb(f) from app.department_request_payment_facts(r.id) f) as payment_facts,
  app.department_request_cover_facts(r.id) as cover_facts
`;

/**
 * Pay-before-service policy (spec §7). It applies only when universal care billing is switched on;
 * with the switch off, no department waits for payment and nothing changes for existing facilities.
 */
interface PrepaymentPolicy {
  routingCodes: readonly string[];
  depositPercent: number;
}

const NO_PREPAYMENT: PrepaymentPolicy = Object.freeze({ routingCodes: [], depositPercent: 0 });

export async function loadPrepaymentPolicy(tx: Tx, c: Context<AppEnv>, tenantId: string): Promise<PrepaymentPolicy> {
  if (!c.get("deps").config.features.universalBilling) return NO_PREPAYMENT;
  const [row] = await tx`
    select prepayment_routing_codes, deposit_percent::float8 as deposit_percent
      from facility_billing_settings where tenant_id = ${tenantId}
  `;
  if (!row) return NO_PREPAYMENT;
  return { routingCodes: (row.prepaymentRoutingCodes as string[]) ?? [], depositPercent: Number(row.depositPercent ?? 0) };
}

/** The client camel-cases jsonb keys too, so the function's snake_case columns arrive camelCased. */
interface PaymentFacts { invoiceTotal: number | string; invoicePaid: number | string; currency: string; invoiceStatus: string }

/** Cover facts arrive camel-cased (jsonb keys too); amounts may be numeric strings. */
function coversOf(raw: unknown): ClearanceCoverFacts | null {
  if (!raw || typeof raw !== "object") return null;
  const facts = raw as Record<string, any>;
  const list = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);
  return {
    insurance: facts.insurance ? {
      id: String(facts.insurance.id), status: String(facts.insurance.status), coverageLimit: Number(facts.insurance.coverageLimit),
      usedAmount: Number(facts.insurance.usedAmount), scope: list(facts.insurance.scope), validUntil: facts.insurance.validUntil ?? null,
    } : null,
    credit: facts.credit ? {
      id: String(facts.credit.id), status: String(facts.credit.status), creditLimit: Number(facts.credit.creditLimit),
      usedAmount: Number(facts.credit.usedAmount), scope: list(facts.credit.scope),
    } : null,
    exception: facts.exception ? {
      id: String(facts.exception.id), kind: facts.exception.kind === "emergency" ? "emergency" : "financial",
      amount: facts.exception.amount === null || facts.exception.amount === undefined ? null : Number(facts.exception.amount),
      expiresAt: String(facts.exception.expiresAt),
    } : null,
    plan: facts.plan ? {
      id: String(facts.plan.id), deposit: Number(facts.plan.deposit),
      installments: (facts.plan.installments ?? []).map((row: any) => ({ sequence: Number(row.sequence), dueOn: String(row.dueOn).slice(0, 10), amount: Number(row.amount) })),
    } : null,
  };
}

function resolveClearanceOf(row: Record<string, unknown>, policy: PrepaymentPolicy): ResolvedClearance {
  const facts = (row.paymentFacts as PaymentFacts | null) ?? null;
  const total = Number(facts?.invoiceTotal);
  const paid = Number(facts?.invoicePaid);
  // A void invoice or unreadable amounts never clear a request: fail closed to "no-invoice".
  const invoice = facts && facts.invoiceStatus !== "void" && Number.isFinite(total) && Number.isFinite(paid)
    ? { total, paid, currency: facts.currency }
    : null;
  return resolvePaymentClearance({
    routingCode: String(row.routingCode),
    priority: String(row.priority),
    prepaymentRoutingCodes: policy.routingCodes,
    depositPercent: policy.depositPercent,
    invoice,
    overridden: row.paymentClearance === "overridden",
    recorded: (row.paymentClearance as string | null) ?? null,
    covers: coversOf(row.coverFacts),
  });
}

function clearanceOf(row: Record<string, unknown>, policy: PrepaymentPolicy): PaymentClearance {
  return resolveClearanceOf(row, policy).clearance;
}

interface RequestRow {
  id: string;
  patientId: string;
  encounterId: string | null;
  departmentId: string;
  routingCode: DepartmentRequestRoutingCode;
  requestKind: string;
  status: DepartmentRequestStatus;
  priority: string;
  version: number;
  requestedBy: string;
  dueAt: string | null;
  assignedTo: string | null;
  description: string;
  instructions: string | null;
  [key: string]: unknown;
}

function actor(c: Context<AppEnv>): ActorContext {
  return requestActor(c);
}

function tenantOf(c: Context<AppEnv>): string {
  return c.get("auth")!.activeTenant!.id;
}

function queueFor(routingCode: string): QueueDepartment | null {
  return QUEUE_FOR_ROUTING[routingCode as DepartmentRequestRoutingCode] ?? null;
}

function canViewRequest(actorContext: ActorContext, routingCode: string): boolean {
  if (hasRole(actorContext, ...REQUEST_READ_ROLES)) return true;
  const queue = queueFor(routingCode);
  return queue ? canWorkQueue(actorContext, queue) : false;
}

function canCoordinateRequest(actorContext: ActorContext, routingCode: string): boolean {
  if (hasRole(actorContext, ...COORDINATOR_ROLES)) return true;
  const queue = queueFor(routingCode);
  return queue ? canWorkQueue(actorContext, queue) : false;
}

function canCreateRequest(actorContext: ActorContext, routingCode: string): boolean {
  if (hasRole(actorContext, "receptionist", "nurse", "midwife", "records", ...COORDINATOR_ROLES)) return true;
  const queue = queueFor(routingCode);
  return queue ? canWorkQueue(actorContext, queue) : false;
}

/** Requesters may cancel their own open request; the department decides everything else. */
function transitionActor(actorContext: ActorContext, row: RequestRow, to: DepartmentRequestStatus): DepartmentRequestActor {
  const departmentSide = canCoordinateRequest(actorContext, row.routingCode);
  if (to === "cancelled") {
    if (String(row.requestedBy) === actorContext.userId || hasRole(actorContext, ...COORDINATOR_ROLES)) return "requester";
    throw new ForbiddenError("Only the requester can cancel this request");
  }
  if (!departmentSide) throw new ForbiddenError("Only the receiving department can decide this request");
  return "department";
}

/** Overdue and escalation flags are computed, never stored, so every consumer agrees. */
function present(row: Record<string, unknown>, now = new Date(), policy?: PrepaymentPolicy) {
  const status = String(row.status);
  const dueAt = (row.dueAt as string | null) ?? null;
  return {
    id: row.id,
    patientId: row.patientId,
    patient: {
      id: row.patientId,
      publicId: row.publicId,
      patientNumber: row.patientNumber,
      givenName: row.givenName,
      familyName: row.familyName,
    },
    encounterId: row.encounterId,
    encounterState: row.encounterState ?? null,
    departmentId: row.departmentId,
    departmentCode: row.departmentCode,
    departmentName: row.departmentName,
    unitId: row.unitId ?? null,
    unitName: row.unitName ?? null,
    routingCode: row.routingCode,
    requestKind: row.requestKind,
    description: row.description,
    instructions: row.instructions ?? null,
    authorizationBasis: row.authorizationBasis ?? null,
    authorizingClinicianId: row.authorizingClinicianId ?? null,
    references: {
      serviceOrderId: row.serviceOrderId ?? null,
      medicationOrderId: row.medicationOrderId ?? null,
      pharmacyPrescriptionId: row.pharmacyPrescriptionId ?? null,
      referralId: row.referralId ?? null,
      followUpId: row.followUpId ?? null,
    },
    priority: row.priority,
    status,
    statusNote: row.statusNote ?? null,
    ...presentProgress(row, policy),
    assignedTo: row.assignedTo ?? null,
    assigneeName: row.assigneeName ?? null,
    assignedBy: row.assignedBy ?? null,
    assignedByName: row.assignedByName ?? null,
    assignedAt: row.assignedAt ?? null,
    dueAt,
    escalationPolicy: row.escalationPolicy ?? null,
    overdue: departmentRequestIsOverdue(status, dueAt, now),
    escalationDue: departmentRequestNeedsEscalation(status, dueAt, now),
    source: row.source,
    version: Number(row.version),
    requestedBy: row.requestedBy,
    requestedByName: row.requestedByName ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    completedAt: row.completedAt ?? null,
  };
}

/** Stage label, stages and payment clearance; payment is null when no policy was loaded. */
export function presentProgress(row: Record<string, unknown>, policy?: PrepaymentPolicy) {
  const status = String(row.status);
  const clearance = policy ? clearanceOf(row, policy) : null;
  return {
    stage: row.stage ?? null,
    stageLabel: departmentStageLabel({
      routingCode: String(row.routingCode), status, stage: (row.stage as string | null) ?? null,
      clinical: {
        orderStatus: (row.orderStatus as string | null) ?? null,
        reportStatus: (row.reportStatus as string | null) ?? null,
        resultsFinal: (row.resultsFinal as boolean | null) ?? null,
      },
    }),
    stages: stagesFor(String(row.routingCode)).map((stage) => ({ code: stage.code, label: stage.label, status: stage.status })),
    invoiceId: row.invoiceId ?? null,
    // Only the clearance outcome is shown: department staff never see invoice amounts here.
    payment: clearance === null ? null : {
      clearance,
      blocksStart: paymentClearanceBlocksStart(clearance),
      note: row.paymentClearance === "overridden" ? (row.paymentClearanceNote ?? null) : null,
      clearedAt: row.paymentClearedAt ?? null,
    },
  };
}

async function loadRequest(tx: Tx, tenantId: string, id: string, lock = false): Promise<RequestRow> {
  const rows = await tx`
    select ${REQUEST_SELECT(tx)}
      from department_requests r
      join departments d on d.id = r.department_id
      left join units u on u.id = r.unit_id
      join users requester on requester.id = r.requested_by
      left join users assignee on assignee.id = r.assigned_to
      left join users assigner on assigner.id = r.assigned_by
      join patients p on p.id = r.patient_id
      left join encounters e on e.id = r.encounter_id
     where r.id = ${id} and r.tenant_id = ${tenantId}
     ${lock ? tx`for update of r` : tx``}
  `;
  return requireRows(rows as unknown as RequestRow[], "Department request not found");
}

async function recordEvent(tx: Tx, c: Context<AppEnv>, input: {
  requestId: string;
  event: "created" | "status-changed" | "assigned" | "reassigned" | "priority-changed" | "due-date-changed" | "note" | "escalated"
    | "stage-changed" | "invoice-linked" | "payment-overridden" | "payment-bypassed" | "payment-covered";
  fromStatus?: string | null;
  toStatus?: string | null;
  note?: string | null;
  changes?: Record<string, unknown>;
}): Promise<void> {
  const auth = c.get("auth")!;
  await tx`
    insert into department_request_events (id, tenant_id, request_id, event, from_status, to_status, note, changes, actor_user_id, actor_roles)
    values (${crypto.randomUUID()}, ${auth.activeTenant!.id}, ${input.requestId}, ${input.event}, ${input.fromStatus ?? null},
      ${input.toStatus ?? null}, ${input.note ?? null}, ${tx.json((input.changes ?? {}) as never)}, ${auth.user.id}, ${auth.activeTenant!.roles})
  `;
}

async function requireActiveDepartment(tx: Tx, tenantId: string, departmentId: string) {
  return requireRows(await tx`
    select id, name, code from departments where id = ${departmentId} and tenant_id = ${tenantId} and enabled
  `, "Department not found");
}

async function requireActiveAssignee(tx: Tx, tenantId: string, userId: string) {
  const rows = await tx`
    select u.id, u.display_name
      from users u
      join memberships m on m.user_id = u.id and m.tenant_id = ${tenantId}
     where u.id = ${userId} and u.status = 'active' and m.status = 'active'
  `;
  return requireRows(rows, "The assignee is not active staff in this facility");
}

/**
 * Pay before service: starting or completing the work needs payment clearance when the facility
 * requires it for this department. Returns true when an urgent or emergency request goes ahead
 * unpaid, so the caller records the bypass after its own update.
 */
async function requirePaymentClearance(
  tx: Tx, c: Context<AppEnv>, tenantId: string, row: RequestRow, from: DepartmentRequestStatus, to: DepartmentRequestStatus,
): Promise<{ bypass: boolean; cover: ResolvedClearance["cover"] }> {
  if (!SERVICE_START_STATUSES.includes(to) || from === "in-progress") return { bypass: false, cover: null };
  const policy = await loadPrepaymentPolicy(tx, c, tenantId);
  let resolved = resolveClearanceOf(row as unknown as Record<string, unknown>, policy);
  // A limit is consumed by the start: serialise starts against the same cover, then decide again.
  if (resolved.cover && (resolved.cover.kind === "insurance" || resolved.cover.kind === "credit")) {
    await tx`select pg_advisory_xact_lock(hashtextextended(${resolved.cover.id}, 0))`;
    const [fresh] = await tx`select app.department_request_cover_facts(${row.id}) as cover_facts`;
    resolved = resolveClearanceOf({ ...(row as unknown as Record<string, unknown>), coverFacts: fresh?.coverFacts }, policy);
  }
  if (paymentClearanceBlocksStart(resolved.clearance)) {
    throw new AppError(402, "payment_required", paymentClearanceMessage(resolved.clearance, policy.depositPercent), { clearance: resolved.clearance });
  }
  return { bypass: resolved.clearance === "urgent-bypass" && row.paymentClearance == null, cover: row.paymentClearance == null ? resolved.cover : null };
}

/** Records which cover let the service start, so later starts count it against the same limit. */
async function recordCover(tx: Tx, c: Context<AppEnv>, tenantId: string, row: RequestRow, cover: NonNullable<ResolvedClearance["cover"]>): Promise<void> {
  const clearance = cover.kind === "insurance" ? "insurance-authorized" : cover.kind === "credit" ? "credit-authorized" : cover.kind === "plan" ? "payment-plan" : "exception";
  await tx`
    update department_requests
       set payment_clearance = ${clearance}, payment_cleared_at = now(), payment_cleared_by = ${c.get("auth")!.user.id},
           payment_cover_kind = ${cover.kind}, payment_cover_id = ${cover.id}, payment_covered_amount = ${cover.amount}
     where id = ${row.id} and tenant_id = ${tenantId} and payment_clearance is null
  `;
  await recordEvent(tx, c, { requestId: row.id, event: "payment-covered", changes: { clearance, coverKind: cover.kind } });
  await writeAudit(tx, c.get("deps").config, requestAudit(c, "department.request.payment.covered", {
    subjectPatientId: String(row.patientId), resourceType: "DepartmentRequest", resourceId: row.id,
    metadata: { clearance, coverKind: cover.kind, coverId: cover.id, amount: cover.amount, routingCode: row.routingCode },
  }));
}

async function recordUrgentBypass(tx: Tx, c: Context<AppEnv>, tenantId: string, row: RequestRow): Promise<void> {
  await tx`
    update department_requests
       set payment_clearance = 'urgent-bypass', payment_cleared_at = now(), payment_cleared_by = ${c.get("auth")!.user.id}
     where id = ${row.id} and tenant_id = ${tenantId} and payment_clearance is null
  `;
  await recordEvent(tx, c, { requestId: row.id, event: "payment-bypassed", changes: { priority: row.priority } });
  await writeAudit(tx, c.get("deps").config, requestAudit(c, "department.request.payment.bypass", {
    subjectPatientId: String(row.patientId), resourceType: "DepartmentRequest", resourceId: row.id,
    metadata: { priority: row.priority, routingCode: row.routingCode, invoiceId: row.invoiceId ?? null },
  }));
}

/** A stage survives a status change only while it still describes the new status. */
function stageAfterStatus(row: RequestRow, to: DepartmentRequestStatus): string | null {
  const current = (row.stage as string | null) ?? null;
  if (!current) return null;
  const stage = stagesFor(String(row.routingCode)).find((candidate) => candidate.code === current);
  return stage && stage.status === to ? current : null;
}

/** Finance, the front desk and administrators handle invoices; RLS lets only them read invoices. */
const INVOICE_LINK_ROLES = ["finance", "facility_admin", "receptionist"] as const;
/** Owner decision 2026-12-06: finance and facility administrators (owners imply admin) may override. */
const PAYMENT_OVERRIDE_ROLES = ["finance", "facility_admin"] as const;

departmentRequestRoutes.post("/department-requests", async (c) => {
  requireStaff(c);
  const actorContext = actor(c);
  const auth = c.get("auth")!;
  const tenantId = tenantOf(c);
  const body = await parseJson(c, departmentRequestCreateSchema);
  const key = idempotencyKey(c);

  if (!canCreateRequest(actorContext, body.routingCode)) {
    throw new ForbiddenError("Staff of the receiving department, clinicians or the front desk create department requests");
  }
  const clinical = CLINICAL_REQUEST_KINDS.has(body.requestKind);
  if (clinical && !hasRole(actorContext, "clinician", "specialist_clinician")) {
    throw new ForbiddenError("A clinician must authorise this clinical request");
  }
  if (clinical) {
    const references = [
      body.serviceOrderId, body.medicationOrderId, body.pharmacyPrescriptionId, body.referralId, body.followUpId,
    ].filter(Boolean);
    if (references.length !== 1) {
      throw new ValidationError("A clinical request needs exactly one canonical order, prescription, referral or follow-up record");
    }
  } else {
    const references = [
      body.serviceOrderId, body.medicationOrderId, body.pharmacyPrescriptionId, body.referralId, body.followUpId,
    ].filter(Boolean);
    if (references.length) throw new ValidationError("An administrative request cannot reference a clinical record");
  }

  const id = crypto.randomUUID();
  const replay = async (): Promise<string | null> => {
    if (!key) return null;
    const [existing] = await withStaffActor(c, async (tx) => tx`
      select id from department_requests where tenant_id = ${tenantId} and idempotency_key = ${key}
    `);
    return existing ? String(existing.id) : null;
  };
  const replayed = await replay();
  if (replayed) {
    const row = await withStaffActor(c, (tx) => loadRequest(tx, tenantId, replayed));
    return c.json({ ok: true, request: present(row as unknown as Record<string, unknown>), replayed: true }, 200);
  }

  try {
    await withStaffActor(c, async (tx) => {
      await requireActiveDepartment(tx, tenantId, body.departmentId);
      const linked = await tx`
        select 1 from tenant_patient_links where tenant_id = ${tenantId} and patient_id = ${body.patientId}
      `;
      if (!linked[0]) throw new ValidationError("This patient is not linked to the active facility");
      if (body.assignedTo) await requireActiveAssignee(tx, tenantId, body.assignedTo);
      const authorizingClinicianId = body.authorizingClinicianId
        ?? (clinical ? auth.user.id : null);
      await tx`
        insert into department_requests (
          id, tenant_id, patient_id, encounter_id, department_id, unit_id, routing_code, request_kind,
          description, instructions, authorization_basis, authorizing_clinician_id,
          service_order_id, medication_order_id, pharmacy_prescription_id, referral_id, follow_up_id,
          priority, assigned_to, assigned_by, assigned_at, due_at, escalation_policy, source, idempotency_key, requested_by
        ) values (
          ${id}, ${tenantId}, ${body.patientId}, ${body.encounterId ?? null}, ${body.departmentId}, ${body.unitId ?? null},
          ${body.routingCode}, ${body.requestKind}, ${body.description}, ${body.instructions || null},
          ${body.authorizationBasis || null}, ${authorizingClinicianId},
          ${body.serviceOrderId ?? null}, ${body.medicationOrderId ?? null}, ${body.pharmacyPrescriptionId ?? null},
          ${body.referralId ?? null}, ${body.followUpId ?? null}, ${body.priority},
          ${body.assignedTo ?? null}, ${body.assignedTo ? auth.user.id : null},
          ${body.assignedTo ? tx`now()` : null}, ${body.dueAt ?? null}, ${body.escalationPolicy || null},
          ${body.source}, ${key}, ${auth.user.id}
        )
      `;
      await recordEvent(tx, c, {
        requestId: id, event: "created", toStatus: "requested", note: body.instructions || null,
        changes: { routingCode: body.routingCode, requestKind: body.requestKind, departmentId: body.departmentId },
      });
      await writeAudit(tx, c.get("deps").config, requestAudit(c, "department.request.create", {
        subjectPatientId: body.patientId,
        resourceType: "DepartmentRequest",
        resourceId: id,
        metadata: {
          departmentId: body.departmentId, routingCode: body.routingCode, requestKind: body.requestKind,
          priority: body.priority, source: body.source,
        },
      }));
      await writeOutbox(tx, {
        tenantId, eventType: "department.request.created", aggregateId: id, aggregateVersion: 1,
        payload: { patientId: body.patientId, departmentId: body.departmentId, routingCode: body.routingCode },
      });
    });
  } catch (error) {
    if (uniqueViolation(error) === "department_requests_idempotency") {
      const raced = await replay();
      if (raced) {
        const row = await withStaffActor(c, (tx) => loadRequest(tx, tenantId, raced));
        return c.json({ ok: true, request: present(row as unknown as Record<string, unknown>), replayed: true }, 200);
      }
    }
    throw error;
  }

  const row = await withStaffActor(c, (tx) => loadRequest(tx, tenantId, id));
  return c.json({ ok: true, request: present(row as unknown as Record<string, unknown>) }, 201);
});

departmentRequestRoutes.get("/department-requests", async (c) => {
  requireStaff(c);
  const actorContext = actor(c);
  const tenantId = tenantOf(c);
  const query = parseQuery(c, departmentRequestQuerySchema);
  const statuses = query.status === "open" ? [...OPEN_DEPARTMENT_REQUEST_STATUSES]
    : query.status === "completed" ? ["completed"]
      : query.status === "closed" ? ["completed", "declined", "cancelled"]
        : ["requested", "accepted", "in-progress", "completed", "declined", "cancelled"];
  const allowedRouting = (Object.keys(QUEUE_FOR_ROUTING) as DepartmentRequestRoutingCode[])
    .filter((code) => canViewRequest(actorContext, code));
  if (!allowedRouting.length) throw new ForbiddenError("This role cannot read department requests");
  const rows = await withStaffActor(c, async (tx) => tx`
    select ${REQUEST_SELECT(tx)}
      from department_requests r
      join departments d on d.id = r.department_id
      left join units u on u.id = r.unit_id
      join users requester on requester.id = r.requested_by
      left join users assignee on assignee.id = r.assigned_to
      left join users assigner on assigner.id = r.assigned_by
      join patients p on p.id = r.patient_id
      left join encounters e on e.id = r.encounter_id
     where r.tenant_id = ${tenantId}
       and r.routing_code = any(${allowedRouting}::text[])
       and r.status = any(${statuses}::text[])
       and (${query.patientId ?? null}::uuid is null or r.patient_id = ${query.patientId ?? null})
       and (${query.departmentId ?? null}::uuid is null or r.department_id = ${query.departmentId ?? null})
       and (${query.assignedTo ?? null}::uuid is null or r.assigned_to = ${query.assignedTo ?? null})
       and (${query.routingCode ?? null}::text is null or r.routing_code = ${query.routingCode ?? null})
       and (${query.requestKind ?? null}::text is null or r.request_kind = ${query.requestKind ?? null})
       and (${query.priority ?? null}::text is null or r.priority = ${query.priority ?? null})
       and (${query.overdue ?? null}::text is null
         or (${query.overdue ?? null}::text = 'true'
           and r.due_at is not null and r.due_at < now()
           and r.status = any(${[...OPEN_DEPARTMENT_REQUEST_STATUSES]}::text[]))
         or (${query.overdue ?? null}::text = 'false'
           and (r.due_at is null or r.due_at >= now()
             or r.status <> all(${[...OPEN_DEPARTMENT_REQUEST_STATUSES]}::text[]))))
     order by case r.status when 'in-progress' then 0 when 'accepted' then 1 when 'requested' then 2 else 3 end,
              case r.priority when 'emergency' then 0 when 'urgent' then 1 else 2 end,
              r.due_at nulls last, r.created_at desc
     limit ${query.limit}
  `);
  const policy = await withStaffActor(c, (tx) => loadPrepaymentPolicy(tx, c, tenantId));
  const now = new Date();
  return c.json({ requests: rows.map((row) => present(row as unknown as Record<string, unknown>, now, policy)) });
});

departmentRequestRoutes.get("/department-requests/:id", async (c) => {
  requireStaff(c);
  const actorContext = actor(c);
  const tenantId = tenantOf(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const data = await withStaffActor(c, async (tx) => {
    const row = await loadRequest(tx, tenantId, id);
    if (!canViewRequest(actorContext, String(row.routingCode))) {
      throw new ForbiddenError("This request belongs to a department you do not work in");
    }
    const events = await tx`
      select e.id, e.event, e.from_status, e.to_status, e.note, e.changes, e.occurred_at, e.actor_roles,
             u.display_name as actor_name
        from department_request_events e
        left join users u on u.id = e.actor_user_id
       where e.tenant_id = ${tenantId} and e.request_id = ${id}
       order by e.occurred_at, e.id
    `;
    return { row, events, policy: await loadPrepaymentPolicy(tx, c, tenantId) };
  });
  return c.json({ request: present(data.row as unknown as Record<string, unknown>, new Date(), data.policy), events: data.events });
});

departmentRequestRoutes.patch("/department-requests/:id", async (c) => {
  requireStaff(c);
  const actorContext = actor(c);
  const auth = c.get("auth")!;
  const tenantId = tenantOf(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, departmentRequestUpdateSchema);
  const result = await withStaffActor(c, async (tx) => {
    const row = await loadRequest(tx, tenantId, id, true);
    if (!canCoordinateRequest(actorContext, String(row.routingCode))) {
      throw new ForbiddenError("Only the receiving department or a coordinator can change this request");
    }
    ensureMatch(body.expectedVersion, Number(row.version));
    if (row.status === "completed" || row.status === "declined" || row.status === "cancelled") {
      throw new ConflictError(`A ${row.status} request can no longer be changed`);
    }
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    const priority = body.priority ?? String(row.priority);
    const instructions = body.instructions === undefined ? (row.instructions as string | null) : (body.instructions || null);
    const dueAt = body.dueAt === undefined ? row.dueAt : body.dueAt;
    const escalationPolicy = body.escalationPolicy === undefined
      ? (row.escalationPolicy as string | null)
      : (body.escalationPolicy || null);
    if (priority !== row.priority) changes.priority = { from: row.priority, to: priority };
    if (instructions !== (row.instructions ?? null)) changes.instructions = { from: row.instructions, to: instructions };
    if (dueAt !== row.dueAt) changes.dueAt = { from: row.dueAt, to: dueAt };
    if (escalationPolicy !== (row.escalationPolicy ?? null)) {
      changes.escalationPolicy = { from: row.escalationPolicy, to: escalationPolicy };
    }
    if (!Object.keys(changes).length) {
      return { id, version: Number(row.version), status: row.status };
    }
    const updated = await tx`
      update department_requests
         set priority = ${priority}, instructions = ${instructions}, due_at = ${dueAt ?? null},
             escalation_policy = ${escalationPolicy}, version = version + 1, updated_at = now()
       where id = ${id} and tenant_id = ${tenantId} and version = ${body.expectedVersion}
       returning version
    `;
    if (!updated[0]) throw new ConflictError("The request changed while you were updating it");
    const version = Number(updated[0].version);
    const event = changes.priority ? "priority-changed" : changes.dueAt ? "due-date-changed" : "note";
    await recordEvent(tx, c, {
      requestId: id, event, fromStatus: String(row.status), toStatus: String(row.status), changes,
    });
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "department.request.update", {
      subjectPatientId: String(row.patientId), resourceType: "DepartmentRequest", resourceId: id,
      metadata: { fields: Object.keys(changes) },
    }));
    await writeOutbox(tx, {
      tenantId, eventType: "department.request.updated", aggregateId: id, aggregateVersion: version,
      payload: { fields: Object.keys(changes), changedBy: auth.user.id },
    });
    return { id, version, status: row.status };
  });
  return c.json({ ok: true, request: result });
});

departmentRequestRoutes.post("/department-requests/:id/transitions", async (c) => {
  requireStaff(c);
  const actorContext = actor(c);
  const tenantId = tenantOf(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, departmentRequestTransitionSchema);
  const result = await withStaffActor(c, async (tx) => {
    const row = await loadRequest(tx, tenantId, id, true);
    if (!canViewRequest(actorContext, String(row.routingCode))) {
      throw new ForbiddenError("This request belongs to a department you do not work in");
    }
    ensureMatch(body.expectedVersion, Number(row.version));
    const from = String(row.status) as DepartmentRequestStatus;
    const side = transitionActor(actorContext, row, body.status);
    assertDepartmentRequestTransition(from, body.status, side);
    const note = body.note || null;
    if ((body.status === "declined" || body.status === "cancelled") && (!note || note.trim().length < 3)) {
      throw new ValidationError("Give a short reason so the requester and the department know why");
    }
    const terminal = body.status === "completed" || body.status === "declined" || body.status === "cancelled";
    const { bypass, cover } = await requirePaymentClearance(tx, c, tenantId, row, from, body.status);
    const stage = stageAfterStatus(row, body.status);
    const updated = await tx`
      update department_requests
         set status = ${body.status}, status_note = ${note ?? (row.statusNote as string | null)},
             stage = ${stage}, version = version + 1, updated_at = now(),
             completed_at = ${body.status === "completed" ? tx`now()` : null}
       where id = ${id} and tenant_id = ${tenantId} and status = ${from} and version = ${body.expectedVersion}
       returning version
    `;
    if (!updated[0]) throw new ConflictError("The request changed while you were updating it");
    const version = Number(updated[0].version);
    if (bypass) await recordUrgentBypass(tx, c, tenantId, row);
    if (cover) await recordCover(tx, c, tenantId, row, cover);
    await recordEvent(tx, c, {
      requestId: id, event: "status-changed", fromStatus: from, toStatus: body.status, note,
    });
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "department.request.transition", {
      subjectPatientId: String(row.patientId), resourceType: "DepartmentRequest", resourceId: id,
      metadata: { from, to: body.status, note },
    }));
    await writeOutbox(tx, {
      tenantId, eventType: "department.request.status-changed", aggregateId: id, aggregateVersion: version,
      payload: { from, to: body.status, patientId: row.patientId, terminal },
    });
    return { id, status: body.status, version };
  });
  return c.json({ ok: true, request: result });
});

departmentRequestRoutes.post("/department-requests/:id/stage", async (c) => {
  requireStaff(c);
  const actorContext = actor(c);
  const tenantId = tenantOf(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, departmentRequestStageSchema);
  const result = await withStaffActor(c, async (tx) => {
    const row = await loadRequest(tx, tenantId, id, true);
    if (!canCoordinateRequest(actorContext, String(row.routingCode))) {
      throw new ForbiddenError("Only the receiving department can record its stages");
    }
    ensureMatch(body.expectedVersion, Number(row.version));
    const stage = resolveStage(String(row.routingCode), body.stage);
    const from = String(row.status) as DepartmentRequestStatus;
    if (from !== stage.status) assertDepartmentRequestTransition(from, stage.status, "department");
    const { bypass, cover } = from !== stage.status
      ? await requirePaymentClearance(tx, c, tenantId, row, from, stage.status)
      : { bypass: false, cover: null };
    const updated = await tx`
      update department_requests
         set stage = ${stage.code}, status = ${stage.status}, version = version + 1, updated_at = now()
       where id = ${id} and tenant_id = ${tenantId} and version = ${body.expectedVersion}
       returning version
    `;
    if (!updated[0]) throw new ConflictError("The request changed while you were updating it");
    const version = Number(updated[0].version);
    await recordEvent(tx, c, {
      requestId: id, event: "stage-changed", fromStatus: from, toStatus: stage.status,
      changes: { stage: { from: row.stage ?? null, to: stage.code } },
    });
    if (bypass) await recordUrgentBypass(tx, c, tenantId, row);
    if (cover) await recordCover(tx, c, tenantId, row, cover);
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "department.request.stage", {
      subjectPatientId: String(row.patientId), resourceType: "DepartmentRequest", resourceId: id,
      metadata: { from: row.stage ?? null, to: stage.code, status: stage.status },
    }));
    if (from !== stage.status) {
      await writeOutbox(tx, {
        tenantId, eventType: "department.request.status-changed", aggregateId: id, aggregateVersion: version,
        payload: { from, to: stage.status, patientId: row.patientId, terminal: false },
      });
    }
    return { id, status: stage.status, stage: stage.code, stageLabel: stage.label, version };
  });
  return c.json({ ok: true, request: result });
});

departmentRequestRoutes.post("/department-requests/:id/invoice", async (c) => {
  requireStaff(c);
  const actorContext = actor(c);
  const tenantId = tenantOf(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, departmentRequestInvoiceSchema);
  if (!hasRole(actorContext, ...INVOICE_LINK_ROLES)) {
    throw new ForbiddenError("Finance, the front desk or an administrator links invoices to requests");
  }
  const result = await withStaffActor(c, async (tx) => {
    const row = await loadRequest(tx, tenantId, id, true);
    ensureMatch(body.expectedVersion, Number(row.version));
    if (!OPEN_DEPARTMENT_REQUEST_STATUSES.includes(row.status)) {
      throw new ValidationError("Only an open request can be linked to an invoice");
    }
    if (body.invoiceId) {
      const [invoice] = await tx`
        select id, patient_id, status from invoices where id = ${body.invoiceId} and tenant_id = ${tenantId}
      `;
      if (!invoice) throw new ValidationError("Invoice not found in this facility");
      if (String(invoice.patientId) !== String(row.patientId)) throw new ValidationError("The invoice belongs to a different patient");
      if (invoice.status === "void") throw new ValidationError("A void invoice cannot pay for a service");
    }
    const updated = await tx`
      update department_requests
         set invoice_id = ${body.invoiceId}, version = version + 1, updated_at = now()
       where id = ${id} and tenant_id = ${tenantId} and version = ${body.expectedVersion}
       returning version
    `;
    if (!updated[0]) throw new ConflictError("The request changed while you were updating it");
    await recordEvent(tx, c, {
      requestId: id, event: "invoice-linked", changes: { invoiceId: { from: row.invoiceId ?? null, to: body.invoiceId } },
    });
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "department.request.invoice.link", {
      subjectPatientId: String(row.patientId), resourceType: "DepartmentRequest", resourceId: id,
      metadata: { from: row.invoiceId ?? null, to: body.invoiceId },
    }));
    return { id, invoiceId: body.invoiceId, version: Number(updated[0].version) };
  });
  return c.json({ ok: true, request: result });
});

departmentRequestRoutes.post("/department-requests/:id/payment-override", async (c) => {
  requireStaff(c);
  const actorContext = actor(c);
  const tenantId = tenantOf(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, departmentRequestPaymentOverrideSchema);
  if (!hasRole(actorContext, ...PAYMENT_OVERRIDE_ROLES)) {
    throw new ForbiddenError("Only finance or a facility administrator can override payment before service");
  }
  const result = await withStaffActor(c, async (tx) => {
    const row = await loadRequest(tx, tenantId, id, true);
    ensureMatch(body.expectedVersion, Number(row.version));
    if (!OPEN_DEPARTMENT_REQUEST_STATUSES.includes(row.status)) {
      throw new ValidationError("Only an open request can be cleared for service");
    }
    const policy = await loadPrepaymentPolicy(tx, c, tenantId);
    const clearance = clearanceOf(row as unknown as Record<string, unknown>, policy);
    if (!paymentClearanceBlocksStart(clearance)) {
      throw new ValidationError("This request does not need a payment override");
    }
    const updated = await tx`
      update department_requests
         set payment_clearance = 'overridden', payment_clearance_note = ${body.reason},
             payment_cleared_by = ${c.get("auth")!.user.id}, payment_cleared_at = now(),
             version = version + 1, updated_at = now()
       where id = ${id} and tenant_id = ${tenantId} and version = ${body.expectedVersion}
       returning version
    `;
    if (!updated[0]) throw new ConflictError("The request changed while you were updating it");
    await recordEvent(tx, c, { requestId: id, event: "payment-overridden", note: body.reason, changes: { previous: clearance } });
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "department.request.payment.override", {
      subjectPatientId: String(row.patientId), resourceType: "DepartmentRequest", resourceId: id,
      metadata: { previous: clearance, reason: body.reason, routingCode: row.routingCode, invoiceId: row.invoiceId ?? null },
    }));
    return { id, payment: { clearance: "overridden" as const }, version: Number(updated[0].version) };
  });
  return c.json({ ok: true, request: result });
});

departmentRequestRoutes.post("/department-requests/:id/assign", async (c) => {
  requireStaff(c);
  const actorContext = actor(c);
  const auth = c.get("auth")!;
  const tenantId = tenantOf(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, departmentRequestAssignSchema);
  const result = await withStaffActor(c, async (tx) => {
    const row = await loadRequest(tx, tenantId, id, true);
    if (!canCoordinateRequest(actorContext, String(row.routingCode))) {
      throw new ForbiddenError("Only the receiving department or a coordinator can assign this request");
    }
    ensureMatch(body.expectedVersion, Number(row.version));
    if (row.status === "completed" || row.status === "declined" || row.status === "cancelled") {
      throw new ConflictError(`A ${row.status} request can no longer be assigned`);
    }
    if (body.assigneeUserId) await requireActiveAssignee(tx, tenantId, body.assigneeUserId);
    const reassigned = row.assignedTo !== null;
    const updated = await tx`
      update department_requests
         set assigned_to = ${body.assigneeUserId}, assigned_by = ${body.assigneeUserId ? auth.user.id : null},
             assigned_at = ${body.assigneeUserId ? tx`now()` : null},
             version = version + 1, updated_at = now()
       where id = ${id} and tenant_id = ${tenantId} and version = ${body.expectedVersion}
       returning version
    `;
    if (!updated[0]) throw new ConflictError("The request changed while you were assigning it");
    const version = Number(updated[0].version);
    await recordEvent(tx, c, {
      requestId: id, event: reassigned ? "reassigned" : "assigned",
      fromStatus: String(row.status), toStatus: String(row.status), note: body.note || null,
      changes: { from: row.assignedTo, to: body.assigneeUserId },
    });
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "department.request.assign", {
      subjectPatientId: String(row.patientId), resourceType: "DepartmentRequest", resourceId: id,
      metadata: { from: row.assignedTo, to: body.assigneeUserId },
    }));
    await writeOutbox(tx, {
      tenantId, eventType: "department.request.assigned", aggregateId: id, aggregateVersion: version,
      payload: { assigneeUserId: body.assigneeUserId, reassigned },
    });
    return { id, assignedTo: body.assigneeUserId, version };
  });
  return c.json({ ok: true, request: result });
});

// ---------------------------------------------------------------- department queues

departmentRequestRoutes.get("/department-queues", async (c) => {
  requireStaff(c);
  const actorContext = actor(c);
  const tenantId = tenantOf(c);
  const rows = await withStaffActor(c, async (tx) => tx`
    select r.department_id, r.routing_code, r.status, r.priority,
           count(*)::int as count,
           count(*) filter (
             where r.due_at is not null and r.due_at < now()
               and r.status = any(${[...OPEN_DEPARTMENT_REQUEST_STATUSES]}::text[])
           )::int as overdue,
           count(*) filter (where r.assigned_to is null)::int as unassigned
      from department_requests r
     where r.tenant_id = ${tenantId}
     group by r.department_id, r.routing_code, r.status, r.priority
  `);
  const departments = await withStaffActor(c, async (tx) => tx`
    select id, code, name from departments where tenant_id = ${tenantId} and enabled order by name
  `);
  const canSeeEverything = hasRole(actorContext, ...COORDINATOR_ROLES);
  const open = new Set<string>(OPEN_DEPARTMENT_REQUEST_STATUSES);
  const visible = departments
    .filter((department) => {
      const routing = rows.filter((row) => row.departmentId === department.id).map((row) => String(row.routingCode));
      return canSeeEverything || routing.some((code) => canViewRequest(actorContext, code));
    })
    .map((department) => {
      const departmentRows = rows.filter((row) => row.departmentId === department.id && open.has(String(row.status)));
      return {
        departmentId: department.id,
        code: department.code,
        name: department.name,
        open: departmentRows.reduce((sum, row) => sum + Number(row.count), 0),
        overdue: departmentRows.reduce((sum, row) => sum + Number(row.overdue), 0),
        unassigned: departmentRows.reduce((sum, row) => sum + Number(row.unassigned), 0),
        emergency: departmentRows.filter((row) => row.priority === "emergency").reduce((sum, row) => sum + Number(row.count), 0),
        urgent: departmentRows.filter((row) => row.priority === "urgent").reduce((sum, row) => sum + Number(row.count), 0),
      };
    });
  return c.json({ departments: visible });
});

departmentRequestRoutes.get("/department-queues/:departmentId", async (c) => {
  requireStaff(c);
  const actorContext = actor(c);
  const tenantId = tenantOf(c);
  const departmentId = uuidSchema.parse(c.req.param("departmentId"));
  const query = parseQuery(c, departmentQueueQuerySchema);
  const department = await withStaffActor(c, (tx) => requireActiveDepartment(tx, tenantId, departmentId));
  const statuses = query.status === "open" ? [...OPEN_DEPARTMENT_REQUEST_STATUSES]
    : query.status === "completed" ? ["completed"]
      : query.status === "closed" ? ["completed", "declined", "cancelled"]
        : ["requested", "accepted", "in-progress", "completed", "declined", "cancelled"];
  const rows = await withStaffActor(c, async (tx) => tx`
    select ${REQUEST_SELECT(tx)}
      from department_requests r
      join departments d on d.id = r.department_id
      left join units u on u.id = r.unit_id
      join users requester on requester.id = r.requested_by
      left join users assignee on assignee.id = r.assigned_to
      left join users assigner on assigner.id = r.assigned_by
      join patients p on p.id = r.patient_id
      left join encounters e on e.id = r.encounter_id
     where r.tenant_id = ${tenantId} and r.department_id = ${departmentId}
       and r.status = any(${statuses}::text[])
     order by case r.status when 'in-progress' then 0 when 'accepted' then 1 when 'requested' then 2 else 3 end,
              case r.priority when 'emergency' then 0 when 'urgent' then 1 else 2 end,
              r.due_at nulls last, r.created_at desc
     limit ${query.limit}
  `);
  const usable = rows.filter((row) => canViewRequest(actorContext, String(row.routingCode)));
  if (!usable.length && !canViewRequest(actorContext, "other") && !hasRole(actorContext, ...REQUEST_READ_ROLES)) {
    throw new ForbiddenError("You do not work in this department's queue");
  }
  const showClinical = canReadClinical(actorContext);
  const policy = await withStaffActor(c, (tx) => loadPrepaymentPolicy(tx, c, tenantId));
  const now = new Date();
  return c.json({
    department: { id: department.id, code: department.code, name: department.name },
    items: usable.map((row) => {
      const item = present(row as unknown as Record<string, unknown>, now, policy);
      return {
        ...item,
        instructions: showClinical || canViewRequest(actorContext, String(row.routingCode)) ? item.instructions : null,
      };
    }),
  });
});

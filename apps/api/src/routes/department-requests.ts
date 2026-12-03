import { Hono, type Context } from "hono";
import {
  departmentQueueQuerySchema,
  departmentRequestAssignSchema,
  departmentRequestCreateSchema,
  departmentRequestQuerySchema,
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
  OPEN_DEPARTMENT_REQUEST_STATUSES,
  type DepartmentRequestActor,
  type DepartmentRequestRoutingCode,
  type DepartmentRequestStatus,
} from "@medveris/domain";
import { requireStaff, withStaffActor } from "../auth/middleware.js";
import { requestActor, requestAudit, requireRows } from "../lib/actor.js";
import { writeAudit, writeOutbox } from "../lib/audit.js";
import { ConflictError, ForbiddenError, ValidationError } from "../lib/errors.js";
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
  e.state as encounter_state
`;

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
function present(row: Record<string, unknown>, now = new Date()) {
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
  event: "created" | "status-changed" | "assigned" | "reassigned" | "priority-changed" | "due-date-changed" | "note" | "escalated";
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
  const now = new Date();
  return c.json({ requests: rows.map((row) => present(row as unknown as Record<string, unknown>, now)) });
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
    return { row, events };
  });
  return c.json({ request: present(data.row as unknown as Record<string, unknown>), events: data.events });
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
    const updated = await tx`
      update department_requests
         set status = ${body.status}, status_note = ${note ?? (row.statusNote as string | null)},
             version = version + 1, updated_at = now(),
             completed_at = ${body.status === "completed" ? tx`now()` : null}
       where id = ${id} and tenant_id = ${tenantId} and status = ${from} and version = ${body.expectedVersion}
       returning version
    `;
    if (!updated[0]) throw new ConflictError("The request changed while you were updating it");
    const version = Number(updated[0].version);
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
  const now = new Date();
  return c.json({
    department: { id: department.id, code: department.code, name: department.name },
    items: usable.map((row) => {
      const item = present(row as unknown as Record<string, unknown>, now);
      return {
        ...item,
        instructions: showClinical || canViewRequest(actorContext, String(row.routingCode)) ? item.instructions : null,
      };
    }),
  });
});

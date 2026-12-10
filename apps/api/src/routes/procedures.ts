import { Hono, type Context } from "hono";
import {
  procedureCatalogUpdateSchema,
  procedureDocumentationSchema,
  procedureReasonSchema,
  procedureRequestSchema,
  procedureTransitionSchema,
  uuidSchema,
} from "@medveris/contracts";
import {
  canProcedureTransition, decideProcedure, procedureFormFor, systemProcedureCatalog, validateProcedureForm, validateProcedureRecord,
  type ProcedureAction, type ProcedureForm,
} from "@medveris/domain";
import type { Tx } from "@medveris/db";
import { requireStaff, withStaffActor } from "../auth/middleware.js";
import { requestActor, requestAudit, requireRows } from "../lib/actor.js";
import { writeAudit } from "../lib/audit.js";
import { AppError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../lib/errors.js";
import { ensureMatch, parseJson } from "../lib/http.js";
import { loadStaffAccessActor } from "../services/access.js";
import { checkConsent } from "./clinical-consent.js";
import type { AppEnv } from "../types.js";

/**
 * Procedures (HMS parity): the facility catalogue with its documentation forms, and procedure records
 * from request to review. Every action goes through decideProcedure (deny by default): eligible role,
 * an active privilege and verified credential where the entry names a privilege, approval, order,
 * consent (the WS7 consent check) and supervision. Supervised procedures are countersigned.
 */
export const procedureRoutes = new Hono<AppEnv>();

type Ctx = Context<AppEnv>;
const roles = (c: Ctx) => requestActor(c).roles;
const hasAny = (c: Ctx, allowed: readonly string[]) => roles(c).some((role) => allowed.includes(role));
const CLINICAL = ["clinician", "specialist_clinician", "nurse"];
const CATALOG_EDITORS = ["medical_director"];

/** Refused by the central decision: 403 with every unmet condition. */
class ProcedureDeniedError extends AppError {
  constructor(reasons: string[]) {
    super(403, "procedure_not_permitted", reasons[0] ?? "This procedure action is not permitted", { reasons });
  }
}

interface CatalogRow {
  id: string; code: string; name: string; discipline: string; eligibleRoles: string[]; requiresApproval: boolean; requiresOrder: boolean;
  requiresConsent: boolean; supervision: "none" | "indirect" | "direct"; riskClass: string; privilegeCode: string | null; form: ProcedureForm; status: string; version: number;
}

async function catalogEntry(tx: Tx, tenantId: string, where: { id?: string; code?: string }): Promise<CatalogRow> {
  const [row] = where.id
    ? await tx`select * from procedure_catalog where tenant_id = ${tenantId} and id = ${where.id}`
    : await tx`select * from procedure_catalog where tenant_id = ${tenantId} and code = ${where.code!}`;
  if (!row) throw new NotFoundError("Procedure not in this facility's catalogue");
  return row as unknown as CatalogRow;
}

async function recordEvent(tx: Tx, tenantId: string, procedureId: string, action: string, fromStatus: string | null, toStatus: string | null, actorId: string, reason?: string | null, decision?: unknown) {
  await tx`
    insert into procedure_events (id, tenant_id, procedure_id, action, from_status, to_status, reason, decision, actor_id)
    values (${crypto.randomUUID()}, ${tenantId}, ${procedureId}, ${action}, ${fromStatus}, ${toStatus}, ${reason ?? null}, ${decision ? tx.json(decision as never) : null}, ${actorId})
  `;
}

/** Everything the decision needs about the acting user and the record. */
async function decide(c: Ctx, tx: Tx, entry: CatalogRow, record: Record<string, any> | null, action: ProcedureAction, supervisorId: string | null) {
  const auth = c.get("auth")!;
  let privilegeActive = true;
  let credentialVerified = true;
  let privilegeSupervised = false;
  if (entry.privilegeCode && (action === "start" || action === "complete")) {
    const access = await loadStaffAccessActor(c);
    privilegeActive = access.summary.privileges.includes(entry.privilegeCode);
    const [privilege] = await tx`select requires_credential from privilege_catalog where tenant_id = ${auth.activeTenant!.id} and code = ${entry.privilegeCode}`;
    credentialVerified = !privilege?.requiresCredential || access.summary.credentialValid;
    const [grant] = await tx`
      select g.supervision_required from privilege_grants g join privilege_catalog p on p.id = g.privilege_id
        join engagements e on e.id = g.engagement_id join staff_persons sp on sp.id = e.staff_person_id
       where g.tenant_id = ${auth.activeTenant!.id} and p.code = ${entry.privilegeCode} and sp.user_id = ${auth.user.id} and g.status = 'approved'
       limit 1
    `;
    privilegeSupervised = Boolean(grant?.supervisionRequired);
  }
  let consentSatisfied = true;
  if (entry.requiresConsent && record && (action === "start" || action === "complete")) {
    const check = await checkConsent(tx, {
      tenantId: auth.activeTenant!.id, patientId: String(record.patientId), department: record.admissionId ? "inpatient" : "outpatient",
      trigger: "procedure", procedureCode: entry.code, procedureId: String(record.id),
    });
    // A rule may not exist for this code or department: the catalogue's own consent flag still needs a consent or exception.
    consentSatisfied = check.applies ? check.satisfied : await hasProcedureConsent(tx, auth.activeTenant!.id, String(record.patientId), entry.code, String(record.id));
  }
  return decideProcedure({
    action,
    entry: { ...entry, active: entry.status === "active" },
    roles: roles(c),
    privilegeActive, credentialVerified, privilegeSupervised,
    supervisorNamed: Boolean(supervisorId ?? record?.supervisorId),
    approved: Boolean(record?.approvedBy),
    ordered: Boolean(record?.orderedBy),
    consentSatisfied,
  });
}

async function hasProcedureConsent(tx: Tx, tenantId: string, patientId: string, code: string, procedureId: string): Promise<boolean> {
  const [row] = await tx`
    select 1 from consent_records
     where tenant_id = ${tenantId} and patient_id = ${patientId} and category_code = 'procedure' and status in ('active', 'verified')
       and (expires_at is null or expires_at > now()) and (procedure_id = ${procedureId} or (procedure_code = ${code} and procedure_id is null))
     limit 1
  `;
  return Boolean(row);
}

// ---------------------------------------------------------------- catalogue

procedureRoutes.get("/procedures/catalog", async (c) => {
  requireStaff(c);
  if (!hasAny(c, [...CLINICAL, "medical_director", "facility_admin"])) throw new ForbiddenError("The procedures catalogue is not available to this role");
  const auth = c.get("auth")!;
  const rows = await withStaffActor(c, async (tx) => tx`select * from procedure_catalog where tenant_id = ${auth.activeTenant!.id} order by discipline, code`);
  return c.json({ catalog: rows });
});

/** Loads the 24 HMS procedures with their forms, skipping codes the facility already has. */
procedureRoutes.post("/procedures/catalog/standard", async (c) => {
  requireStaff(c);
  if (!hasAny(c, ["medical_director", "facility_admin"])) throw new ForbiddenError("Only the medical director or a facility administrator loads the catalogue");
  const auth = c.get("auth")!;
  const added = await withStaffActor(c, async (tx) => {
    const out: string[] = [];
    for (const entry of systemProcedureCatalog()) {
      const [exists] = await tx`select 1 from procedure_catalog where tenant_id = ${auth.activeTenant!.id} and code = ${entry.code}`;
      if (exists) continue;
      const id = crypto.randomUUID();
      await tx`
        insert into procedure_catalog (id, tenant_id, code, name, discipline, category, eligible_roles, requires_approval, requires_order, requires_consent,
          supervision, risk_class, privilege_code, form, updated_by, change_reason)
        values (${id}, ${auth.activeTenant!.id}, ${entry.code}, ${entry.name}, ${entry.discipline}, ${entry.category}, ${entry.eligibleRoles},
          ${entry.requiresApproval}, ${entry.requiresOrder}, ${entry.requiresConsent}, ${entry.supervision}, ${entry.riskClass}, ${entry.privilegeCode},
          ${tx.json(entry.form as never)}, ${auth.user.id}, 'Standard catalogue')
      `;
      await tx`
        insert into procedure_catalog_versions (id, tenant_id, catalog_id, version, snapshot, changed_by, change_reason)
        values (${crypto.randomUUID()}, ${auth.activeTenant!.id}, ${id}, 1, ${tx.json(entry as never)}, ${auth.user.id}, 'Standard catalogue')
      `;
      out.push(entry.code);
    }
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "procedure.catalog.standard", { resourceType: "ProcedureCatalog", resourceId: null, metadata: { added: out.length } }));
    return out;
  });
  return c.json({ ok: true, added }, 201);
});

/** The medical director edits an entry: optimistic locking, a reason, and a kept version. */
procedureRoutes.patch("/procedures/catalog/:id", async (c) => {
  requireStaff(c);
  if (!hasAny(c, CATALOG_EDITORS)) throw new ForbiddenError("Only the medical director edits the procedures catalogue");
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, procedureCatalogUpdateSchema);
  await withStaffActor(c, async (tx) => {
    const entry = await requireRows(await tx`select * from procedure_catalog where id = ${id} and tenant_id = ${auth.activeTenant!.id} for update`, "Procedure not found");
    ensureMatch(body.expectedVersion, Number(entry.version));
    const form = body.form ? validateProcedureForm(body.form) : null;
    if (form && !form.ok) throw new ValidationError(form.error, { field: `form.${form.field}` });
    const next = {
      name: body.name ?? entry.name, eligibleRoles: body.eligibleRoles ?? entry.eligibleRoles, requiresApproval: body.requiresApproval ?? entry.requiresApproval,
      requiresOrder: body.requiresOrder ?? entry.requiresOrder, requiresConsent: body.requiresConsent ?? entry.requiresConsent, supervision: body.supervision ?? entry.supervision,
      riskClass: body.riskClass ?? entry.riskClass, privilegeCode: body.privilegeCode === undefined ? entry.privilegeCode : body.privilegeCode,
      form: form && form.ok ? form.value : entry.form,
    };
    await tx`
      update procedure_catalog set name = ${next.name}, eligible_roles = ${next.eligibleRoles}, requires_approval = ${next.requiresApproval},
        requires_order = ${next.requiresOrder}, requires_consent = ${next.requiresConsent}, supervision = ${next.supervision}, risk_class = ${next.riskClass},
        privilege_code = ${next.privilegeCode}, form = ${tx.json(next.form as never)}, version = version + 1, updated_by = ${auth.user.id},
        change_reason = ${body.reason}, updated_at = now()
       where id = ${id}
    `;
    await tx`
      insert into procedure_catalog_versions (id, tenant_id, catalog_id, version, snapshot, changed_by, change_reason)
      values (${crypto.randomUUID()}, ${auth.activeTenant!.id}, ${id}, ${Number(entry.version) + 1}, ${tx.json({ code: entry.code, discipline: entry.discipline, ...next } as never)}, ${auth.user.id}, ${body.reason})
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "procedure.catalog.update", { resourceType: "ProcedureCatalog", resourceId: id, metadata: { code: entry.code, reason: body.reason } }));
  });
  return c.json({ ok: true });
});

procedureRoutes.post("/procedures/catalog/:id/withdraw", async (c) => {
  requireStaff(c);
  if (!hasAny(c, ["medical_director", "facility_admin"])) throw new ForbiddenError("Only the medical director or a facility administrator withdraws a procedure");
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, procedureReasonSchema);
  await withStaffActor(c, async (tx) => {
    const updated = await tx`
      update procedure_catalog set status = 'withdrawn', change_reason = ${body.reason}, updated_by = ${auth.user.id}, version = version + 1, updated_at = now()
       where id = ${id} and tenant_id = ${auth.activeTenant!.id} and status = 'active' returning code
    `;
    if (!updated[0]) throw new ConflictError("The procedure was not found or is already withdrawn");
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "procedure.catalog.withdraw", { resourceType: "ProcedureCatalog", resourceId: id, metadata: { code: updated[0].code, reason: body.reason } }));
  });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- records

const RECORD_SELECT = (tx: Tx) => tx`
  r.*, cat.name, cat.discipline, cat.risk_class, cat.supervision, cat.requires_consent, cat.requires_approval, cat.requires_order,
  p.given_name, p.family_name, rq.display_name as requested_by_name, pf.display_name as performer_name, sv.display_name as supervisor_name
`;
const RECORD_FROM = (tx: Tx) => tx`
  procedure_records r join procedure_catalog cat on cat.id = r.catalog_id join patients p on p.id = r.patient_id
  join users rq on rq.id = r.requested_by left join users pf on pf.id = r.performer_id left join users sv on sv.id = r.supervisor_id
`;

procedureRoutes.get("/patients/:id/procedures", async (c) => {
  requireStaff(c);
  if (!hasAny(c, [...CLINICAL, "facility_admin"])) throw new ForbiddenError("Procedures are not available to this role");
  const auth = c.get("auth")!;
  const patientId = uuidSchema.parse(c.req.param("id"));
  const rows = await withStaffActor(c, async (tx) => {
    const [link] = await tx`select 1 from tenant_patient_links where tenant_id = ${auth.activeTenant!.id} and patient_id = ${patientId}`;
    if (!link) throw new NotFoundError("Patient not found in this facility");
    return tx`select ${RECORD_SELECT(tx)} from ${RECORD_FROM(tx)} where r.tenant_id = ${auth.activeTenant!.id} and r.patient_id = ${patientId} order by r.created_at desc`;
  });
  await withStaffActor(c, async (tx) => writeAudit(tx, c.get("deps").config, requestAudit(c, "procedure.records.read", { subjectPatientId: patientId, resourceType: "ProcedureRecord", resourceId: patientId })));
  return c.json({ procedures: rows });
});

procedureRoutes.get("/procedures/countersign-queue", async (c) => {
  requireStaff(c);
  if (!hasAny(c, CLINICAL)) throw new ForbiddenError("Procedures are not available to this role");
  const auth = c.get("auth")!;
  const rows = await withStaffActor(c, async (tx) => tx`
    select ${RECORD_SELECT(tx)} from ${RECORD_FROM(tx)}
     where r.tenant_id = ${auth.activeTenant!.id} and r.supervisor_id = ${auth.user.id} and r.countersign_required and r.countersigned_at is null
       and r.status in ('completed', 'reviewed')
     order by r.completed_at
  `);
  return c.json({ procedures: rows });
});

procedureRoutes.get("/procedures/:id", async (c) => {
  requireStaff(c);
  if (!hasAny(c, [...CLINICAL, "facility_admin"])) throw new ForbiddenError("Procedures are not available to this role");
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const data = await withStaffActor(c, async (tx) => {
    const record = await requireRows(await tx`select ${RECORD_SELECT(tx)} from ${RECORD_FROM(tx)} where r.id = ${id} and r.tenant_id = ${auth.activeTenant!.id}`, "Procedure not found");
    const [version] = await tx`select snapshot from procedure_catalog_versions where catalog_id = ${record.catalogId} and version = ${record.catalogVersion}`;
    const events = await tx`
      select e.action, e.from_status, e.to_status, e.reason, e.decision, e.created_at, u.display_name as actor_name
        from procedure_events e join users u on u.id = e.actor_id where e.procedure_id = ${id} order by e.created_at
    `;
    return { record, form: ((version?.snapshot as { form?: ProcedureForm } | undefined)?.form) ?? procedureFormFor(String(record.code)), events };
  });
  await withStaffActor(c, async (tx) => writeAudit(tx, c.get("deps").config, requestAudit(c, "procedure.record.read", { subjectPatientId: String(data.record.patientId), resourceType: "ProcedureRecord", resourceId: id })));
  return c.json(data);
});

procedureRoutes.post("/patients/:id/procedures", async (c) => {
  requireStaff(c);
  if (!hasAny(c, CLINICAL)) throw new ForbiddenError("Only clinical staff request procedures");
  const auth = c.get("auth")!;
  const patientId = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, procedureRequestSchema);
  const id = crypto.randomUUID();
  const reference = `PRC-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
  await withStaffActor(c, async (tx) => {
    const [link] = await tx`select 1 from tenant_patient_links where tenant_id = ${auth.activeTenant!.id} and patient_id = ${patientId}`;
    if (!link) throw new NotFoundError("Patient not found in this facility");
    const entry = await catalogEntry(tx, auth.activeTenant!.id, { code: body.code });
    if (entry.status !== "active") throw new ConflictError("This procedure has been withdrawn from the catalogue");
    // Clinicians may order any procedure; others request procedures their role is eligible for.
    const clinician = hasAny(c, ["clinician", "specialist_clinician"]);
    if (!clinician && !roles(c).some((role) => entry.eligibleRoles.includes(role))) throw new ProcedureDeniedError(["Your role is not eligible to request this procedure."]);
    if (body.admissionId) {
      const [admission] = await tx`select patient_id from admissions where id = ${body.admissionId} and tenant_id = ${auth.activeTenant!.id}`;
      if (!admission || String(admission.patientId) !== patientId) throw new ValidationError("The admission belongs to another patient");
    }
    await tx`
      insert into procedure_records (id, tenant_id, reference, patient_id, admission_id, encounter_id, catalog_id, catalog_version, code, status, indication,
        requested_by, ordered_by, scheduled_for)
      values (${id}, ${auth.activeTenant!.id}, ${reference}, ${patientId}, ${body.admissionId ?? null}, ${body.encounterId ?? null}, ${entry.id}, ${entry.version},
        ${entry.code}, 'requested', ${body.indication}, ${auth.user.id}, ${clinician ? auth.user.id : null}, ${body.scheduledFor ? new Date(body.scheduledFor) : null})
    `;
    await recordEvent(tx, auth.activeTenant!.id, id, "request", null, "requested", auth.user.id, body.indication);
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "procedure.request", { subjectPatientId: patientId, resourceType: "ProcedureRecord", resourceId: id, metadata: { code: entry.code } }));
  });
  return c.json({ ok: true, procedure: { id, reference, status: "requested" } }, 201);
});

const ACTION_FOR: Record<string, ProcedureAction> = { approved: "approve", scheduled: "request", in_progress: "start", cancelled: "cancel", deferred: "defer" };

/** Approve, schedule, start, cancel or defer. Completion goes through documentation. */
procedureRoutes.post("/procedures/:id/transition", async (c) => {
  requireStaff(c);
  if (!hasAny(c, CLINICAL)) throw new ForbiddenError("Only clinical staff act on procedures");
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, procedureTransitionSchema);
  const result = await withStaffActor(c, async (tx) => {
    const record = await requireRows(await tx`select * from procedure_records where id = ${id} and tenant_id = ${auth.activeTenant!.id} for update`, "Procedure not found");
    ensureMatch(body.expectedVersion, Number(record.version));
    const from = String(record.status);
    if (!canProcedureTransition(from, body.to)) throw new ConflictError(`A ${from.replace("_", " ")} procedure cannot move to ${body.to.replace("_", " ")}`);
    if (["cancelled", "deferred"].includes(body.to) && (body.reason ?? "").trim().length < 3) throw new ValidationError("Give the reason");
    const entry = await catalogEntry(tx, auth.activeTenant!.id, { id: String(record.catalogId) });
    if (body.supervisorId) {
      if (body.supervisorId === auth.user.id) throw new ValidationError("Name a supervisor other than yourself");
      const [member] = await tx`select 1 from memberships where tenant_id = ${auth.activeTenant!.id} and user_id = ${body.supervisorId} and status = 'active' and roles && array['clinician', 'specialist_clinician', 'medical_director']::text[]`;
      if (!member) throw new ValidationError("The supervisor must be an active clinician in this facility");
    }
    const decision = await decide(c, tx, entry, record, ACTION_FOR[body.to] ?? "request", body.supervisorId ?? null);
    if (!decision.allowed) {
      await writeAudit(tx, c.get("deps").config, requestAudit(c, "procedure.denied", { subjectPatientId: String(record.patientId), resourceType: "ProcedureRecord", resourceId: id, decision: "deny", metadata: { to: body.to, reasons: decision.reasons } }));
      return { status: from, denied: decision.reasons };
    }
    await tx`
      update procedure_records set status = ${body.to}, status_reason = ${body.reason || null},
        approved_by = case when ${body.to === "approved"} then ${auth.user.id}::uuid else approved_by end,
        performer_id = case when ${body.to === "in_progress"} then ${auth.user.id}::uuid else performer_id end,
        supervisor_id = coalesce(${body.supervisorId ?? null}::uuid, supervisor_id),
        countersign_required = case when ${body.to === "in_progress"} then ${decision.countersignRequired} else countersign_required end,
        started_at = case when ${body.to === "in_progress"} then now() else started_at end,
        scheduled_for = coalesce(${body.scheduledFor ? new Date(body.scheduledFor) : null}::timestamptz, scheduled_for),
        version = version + 1, updated_at = now()
       where id = ${id}
    `;
    await recordEvent(tx, auth.activeTenant!.id, id, `transition.${body.to}`, from, body.to, auth.user.id, body.reason || null, decision);
    await writeAudit(tx, c.get("deps").config, requestAudit(c, `procedure.${body.to}`, { subjectPatientId: String(record.patientId), resourceType: "ProcedureRecord", resourceId: id, metadata: { from, code: entry.code } }));
    return { status: body.to, denied: null as string[] | null };
  });
  // A denial is audited above inside the transaction, then answered with every reason.
  if (result.denied) throw new ProcedureDeniedError(result.denied);
  return c.json({ ok: true, status: result.status });
});

/** Saves documentation; with mode "final" the procedure completes (all checks and required fields). */
procedureRoutes.post("/procedures/:id/documentation", async (c) => {
  requireStaff(c);
  if (!hasAny(c, CLINICAL)) throw new ForbiddenError("Only clinical staff document procedures");
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, procedureDocumentationSchema);
  const status = await withStaffActor(c, async (tx) => {
    const record = await requireRows(await tx`select * from procedure_records where id = ${id} and tenant_id = ${auth.activeTenant!.id} for update`, "Procedure not found");
    ensureMatch(body.expectedVersion, Number(record.version));
    if (record.status !== "in_progress") throw new ConflictError("Documentation is recorded while the procedure is in progress");
    if (String(record.performerId) !== auth.user.id) throw new ForbiddenError("The clinician performing the procedure documents it");
    const [version] = await tx`select snapshot from procedure_catalog_versions where catalog_id = ${record.catalogId} and version = ${record.catalogVersion}`;
    const form = ((version?.snapshot as { form?: ProcedureForm } | undefined)?.form) ?? procedureFormFor(String(record.code));
    const checked = validateProcedureRecord(form, { checks: body.checks, values: body.values }, body.mode);
    if (!checked.ok) throw new ValidationError(checked.error, { field: checked.field });
    if (body.mode === "final") {
      const entry = await catalogEntry(tx, auth.activeTenant!.id, { id: String(record.catalogId) });
      const decision = await decide(c, tx, entry, record, "complete", null);
      if (!decision.allowed) throw new ProcedureDeniedError(decision.reasons);
    }
    const next = body.mode === "final" ? "completed" : "in_progress";
    await tx`
      update procedure_records set checks = ${tx.json(checked.value.checks as never)}, values = ${tx.json(checked.value.values as never)}, summary = ${checked.value.summary},
        status = ${next}, completed_at = case when ${next === "completed"} then now() else completed_at end, version = version + 1, updated_at = now()
       where id = ${id}
    `;
    await recordEvent(tx, auth.activeTenant!.id, id, body.mode === "final" ? "complete" : "document.draft", "in_progress", next, auth.user.id);
    await writeAudit(tx, c.get("deps").config, requestAudit(c, body.mode === "final" ? "procedure.complete" : "procedure.document", { subjectPatientId: String(record.patientId), resourceType: "ProcedureRecord", resourceId: id }));
    return next;
  });
  return c.json({ ok: true, status });
});

/** The named supervisor countersigns a supervised procedure; nobody countersigns their own. */
procedureRoutes.post("/procedures/:id/countersign", async (c) => {
  requireStaff(c);
  if (!hasAny(c, ["clinician", "specialist_clinician"])) throw new ForbiddenError("Only a clinician countersigns");
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  await withStaffActor(c, async (tx) => {
    const record = await requireRows(await tx`select * from procedure_records where id = ${id} and tenant_id = ${auth.activeTenant!.id} for update`, "Procedure not found");
    if (!record.countersignRequired) throw new ConflictError("This procedure does not need a countersignature");
    if (record.countersignedAt) throw new ConflictError("This procedure is already countersigned");
    if (!["completed", "reviewed"].includes(String(record.status))) throw new ConflictError("Countersign once the procedure is completed");
    if (String(record.supervisorId) !== auth.user.id) throw new ForbiddenError("Only the named supervisor countersigns this procedure");
    await tx`update procedure_records set countersigned_by = ${auth.user.id}, countersigned_at = now(), version = version + 1, updated_at = now() where id = ${id}`;
    await recordEvent(tx, auth.activeTenant!.id, id, "countersign", String(record.status), String(record.status), auth.user.id);
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "procedure.countersign", { subjectPatientId: String(record.patientId), resourceType: "ProcedureRecord", resourceId: id }));
  });
  return c.json({ ok: true });
});

/** A clinician other than the performer reviews a completed procedure. */
procedureRoutes.post("/procedures/:id/review", async (c) => {
  requireStaff(c);
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, procedureReasonSchema);
  await withStaffActor(c, async (tx) => {
    const record = await requireRows(await tx`select * from procedure_records where id = ${id} and tenant_id = ${auth.activeTenant!.id} for update`, "Procedure not found");
    if (record.status !== "completed") throw new ConflictError("Only a completed procedure is reviewed");
    if (String(record.performerId) === auth.user.id) throw new ForbiddenError("A procedure is reviewed by someone other than the clinician who performed it");
    const entry = await catalogEntry(tx, auth.activeTenant!.id, { id: String(record.catalogId) });
    const decision = await decide(c, tx, entry, record, "review", null);
    if (!decision.allowed) throw new ProcedureDeniedError(decision.reasons);
    await tx`update procedure_records set status = 'reviewed', reviewed_by = ${auth.user.id}, status_reason = ${body.reason}, version = version + 1, updated_at = now() where id = ${id}`;
    await recordEvent(tx, auth.activeTenant!.id, id, "review", "completed", "reviewed", auth.user.id, body.reason);
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "procedure.review", { subjectPatientId: String(record.patientId), resourceType: "ProcedureRecord", resourceId: id }));
  });
  return c.json({ ok: true });
});

import { Hono, type Context } from "hono";
import {
  financialExceptionRevokeSchema,
  financialExceptionSchema,
  insuranceAuthorizationDecisionSchema,
  insuranceAuthorizationRequestSchema,
  paymentPlanCancelSchema,
  paymentPlanSchema,
  uuidSchema,
} from "@medveris/contracts";
import { planSchedule, planStanding, validateExceptionExpiry } from "@medveris/domain";
import type { Tx } from "@medveris/db";
import { requireStaff, withStaffActor } from "../auth/middleware.js";
import { requestActor, requestAudit, requireRows } from "../lib/actor.js";
import { writeAudit } from "../lib/audit.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../lib/errors.js";
import { ensureMatch, parseJson } from "../lib/http.js";
import type { AppEnv } from "../types.js";

/**
 * Financial clearance covers (HMS parity): insurer authorizations, payment plans and time-limited
 * exceptions. The pay-before-service gate on department requests reads them; nothing here moves money.
 * Installment payments are ordinary invoice payments (POST /invoices/:id/payments).
 */
export const financeClearanceRoutes = new Hono<AppEnv>();

/** Roles that see a patient's covers and record insurer requests. */
const FINANCE_DESK = ["finance", "billing_officer", "facility_finance_manager", "facility_admin", "receptionist"];
/** Roles that decide authorizations, approve plans and grant financial exceptions. */
const FINANCE_DECIDE = ["finance", "facility_finance_manager", "facility_admin"];
/** Clinicians may grant a short emergency exception; the medical director's governance role grants none. */
const EMERGENCY_GRANT = ["clinician", "specialist_clinician"];

type Ctx = Context<AppEnv>;

function roles(c: Ctx): readonly string[] {
  return requestActor(c).roles;
}

function requireAny(c: Ctx, allowed: readonly string[], message: string): void {
  requireStaff(c);
  if (!roles(c).some((role) => allowed.includes(role))) throw new ForbiddenError(message);
}

async function linkedPatient(tx: Tx, tenantId: string, patientId: string): Promise<void> {
  const [link] = await tx`select 1 from tenant_patient_links where tenant_id = ${tenantId} and patient_id = ${patientId}`;
  if (!link) throw new NotFoundError("Patient not found in this facility");
}

async function invoiceFacts(tx: Tx, tenantId: string, invoiceId: string) {
  const [row] = await tx`
    select i.id, i.patient_id, i.currency, i.status,
           coalesce((select sum(ii.amount) from invoice_items ii where ii.invoice_id = i.id and ii.released_at is null), 0)::float8 as total,
           app.invoice_net_paid(i.id)::float8 as paid
      from invoices i where i.id = ${invoiceId} and i.tenant_id = ${tenantId}
  `;
  if (!row) throw new NotFoundError("Invoice not found");
  return { id: String(row.id), patientId: String(row.patientId), currency: String(row.currency), status: String(row.status), total: Number(row.total), paid: Number(row.paid) };
}

// ---------------------------------------------------------------- overview

financeClearanceRoutes.get("/patients/:id/financial-clearance", async (c) => {
  requireAny(c, [...FINANCE_DESK, ...EMERGENCY_GRANT], "Financial clearance is not available to this role");
  const auth = c.get("auth")!;
  const patientId = uuidSchema.parse(c.req.param("id"));
  const finance = roles(c).some((role) => FINANCE_DESK.includes(role));
  const data = await withStaffActor(c, async (tx) => {
    await linkedPatient(tx, auth.activeTenant!.id, patientId);
    const exceptions = await tx`
      select e.*, u.display_name as approved_by_name from financial_exceptions e join users u on u.id = e.approved_by
       where e.tenant_id = ${auth.activeTenant!.id} and e.patient_id = ${patientId} order by e.created_at desc limit 50
    `;
    if (!finance) return { insurance: [], plans: [], exceptions };
    const insurance = await tx`
      select a.*, a.used_adjustment + coalesce((
               select sum(d.payment_covered_amount) from department_requests d
                where d.tenant_id = a.tenant_id and d.payment_cover_kind = 'insurance' and d.payment_cover_id = a.id), 0) as used_amount
        from insurance_authorizations a
       where a.tenant_id = ${auth.activeTenant!.id} and a.patient_id = ${patientId} order by a.created_at desc limit 50
    `;
    const plans = await tx`
      select p.*, p.used_adjustment + coalesce((
               select sum(d.payment_covered_amount) from department_requests d
                where d.tenant_id = p.tenant_id and d.payment_cover_kind = 'credit' and d.payment_cover_id = p.id), 0) as used_amount,
             case when p.invoice_id is null then null else app.invoice_net_paid(p.invoice_id) end as invoice_paid
        from payment_plans p
       where p.tenant_id = ${auth.activeTenant!.id} and p.patient_id = ${patientId} order by p.created_at desc limit 50
    `;
    const installments = plans.length ? await tx`
      select plan_id, sequence, to_char(due_on, 'YYYY-MM-DD') as due_on, amount::float8 as amount
        from payment_plan_installments where plan_id in ${tx(plans.map((plan) => String(plan.id)))} order by sequence
    ` : [];
    const today = new Date().toISOString().slice(0, 10);
    return {
      insurance,
      exceptions,
      plans: plans.map((plan) => {
        const rows = installments.filter((row) => String(row.planId) === String(plan.id)).map((row) => ({ sequence: Number(row.sequence), dueOn: String(row.dueOn), amount: Number(row.amount) }));
        const standing = plan.mode === "installment"
          ? planStanding({ deposit: Number(plan.deposit), installments: rows, netPaid: Number(plan.invoicePaid ?? 0), today })
          : null;
        return { ...plan, standing };
      }),
    };
  });
  await withStaffActor(c, async (tx) => writeAudit(tx, c.get("deps").config, requestAudit(c, "finance.clearance.read", {
    subjectPatientId: patientId, resourceType: "FinancialClearance", resourceId: patientId,
  })));
  return c.json(data);
});

// ---------------------------------------------------------------- insurer authorizations

financeClearanceRoutes.post("/patients/:id/insurance-authorizations", async (c) => {
  requireAny(c, FINANCE_DESK, "Only billing or front-desk staff can request an insurer authorization");
  const auth = c.get("auth")!;
  const patientId = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, insuranceAuthorizationRequestSchema);
  const id = crypto.randomUUID();
  await withStaffActor(c, async (tx) => {
    await linkedPatient(tx, auth.activeTenant!.id, patientId);
    await tx`
      insert into insurance_authorizations (id, tenant_id, patient_id, payer_name, member_number, authorization_number, currency,
        coverage_limit, scope, valid_until, notes, requested_by)
      values (${id}, ${auth.activeTenant!.id}, ${patientId}, ${body.payerName}, ${body.memberNumber || null}, ${body.authorizationNumber || null},
        ${body.currency}, ${body.coverageLimit ?? 0}, ${body.scope}, ${body.validUntil ?? null}, ${body.notes || null}, ${auth.user.id})
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "finance.insurance_authorization.request", {
      subjectPatientId: patientId, resourceType: "InsuranceAuthorization", resourceId: id, metadata: { payer: body.payerName, scope: body.scope },
    }));
  });
  return c.json({ ok: true, authorization: { id, status: "requested" } }, 201);
});

financeClearanceRoutes.post("/insurance-authorizations/:id/decision", async (c) => {
  requireAny(c, FINANCE_DECIDE, "Only finance staff can record an insurer decision");
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, insuranceAuthorizationDecisionSchema);
  await withStaffActor(c, async (tx) => {
    const current = await requireRows(await tx`
      select id, patient_id, status, version from insurance_authorizations where id = ${id} and tenant_id = ${auth.activeTenant!.id} for update
    `, "Insurer authorization not found");
    ensureMatch(body.expectedVersion, Number(current.version));
    if (["denied", "cancelled"].includes(String(current.status))) throw new ConflictError("A denied or cancelled authorization cannot change");
    const decided = ["authorized", "partially_authorized", "denied"].includes(body.status);
    await tx`
      update insurance_authorizations
         set status = ${body.status},
             coverage_limit = coalesce(${body.coverageLimit ?? null}, coverage_limit),
             authorization_number = coalesce(${body.authorizationNumber || null}, authorization_number),
             valid_until = coalesce(${body.validUntil ?? null}, valid_until),
             decision_note = ${body.decisionNote || null},
             decided_by = ${decided ? auth.user.id : null}, decided_at = ${decided ? new Date() : null},
             version = version + 1, updated_at = now()
       where id = ${id}
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "finance.insurance_authorization.decide", {
      subjectPatientId: String(current.patientId), resourceType: "InsuranceAuthorization", resourceId: id,
      metadata: { from: current.status, to: body.status, coverageLimit: body.coverageLimit ?? null },
    }));
  });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- payment plans

financeClearanceRoutes.post("/patients/:id/payment-plans", async (c) => {
  requireAny(c, FINANCE_DECIDE, "Only finance staff can approve a payment plan");
  const auth = c.get("auth")!;
  const patientId = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, paymentPlanSchema);
  const id = crypto.randomUUID();
  const result = await withStaffActor(c, async (tx) => {
    await linkedPatient(tx, auth.activeTenant!.id, patientId);
    if (body.mode === "credit") {
      await tx`
        insert into payment_plans (id, tenant_id, patient_id, mode, currency, credit_limit, scope, reason, approved_by)
        values (${id}, ${auth.activeTenant!.id}, ${patientId}, 'credit', ${body.currency}, ${body.creditLimit}, ${body.scope}, ${body.reason}, ${auth.user.id})
      `;
      await writeAudit(tx, c.get("deps").config, requestAudit(c, "finance.payment_plan.create", {
        subjectPatientId: patientId, resourceType: "PaymentPlan", resourceId: id, metadata: { mode: "credit", creditLimit: body.creditLimit, scope: body.scope },
      }));
      return { id, mode: "credit", installments: [] };
    }
    const invoice = await invoiceFacts(tx, auth.activeTenant!.id, body.invoiceId);
    if (invoice.patientId !== patientId) throw new ValidationError("The invoice belongs to another patient");
    if (invoice.status === "void") throw new ConflictError("A void invoice cannot be put on a payment plan");
    if (invoice.paid >= invoice.total - 0.005) throw new ConflictError("The invoice is already paid");
    const schedule = planSchedule({
      total: invoice.total, initialDeposit: body.initialDeposit, count: body.count, firstDueOn: body.firstDueOn,
      frequency: body.frequency, intervalDays: body.intervalDays ?? null,
    });
    if (!schedule.ok) throw new ValidationError(schedule.error);
    try {
      await tx`
        insert into payment_plans (id, tenant_id, patient_id, invoice_id, mode, currency, total, deposit, frequency, reason, approved_by)
        values (${id}, ${auth.activeTenant!.id}, ${patientId}, ${invoice.id}, 'installment', ${invoice.currency}, ${invoice.total},
          ${schedule.deposit}, ${body.frequency}, ${body.reason}, ${auth.user.id})
      `;
    } catch (error) {
      if ((error as { constraint_name?: string }).constraint_name === "payment_plans_active_invoice_idx") throw new ConflictError("This invoice already has an active payment plan");
      throw error;
    }
    for (const installment of schedule.installments) {
      await tx`
        insert into payment_plan_installments (id, tenant_id, plan_id, sequence, due_on, amount)
        values (${crypto.randomUUID()}, ${auth.activeTenant!.id}, ${id}, ${installment.sequence}, ${installment.dueOn}, ${installment.amount})
      `;
    }
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "finance.payment_plan.create", {
      subjectPatientId: patientId, resourceType: "PaymentPlan", resourceId: id,
      metadata: { mode: "installment", invoiceId: invoice.id, total: invoice.total, deposit: schedule.deposit, installments: schedule.installments.length },
    }));
    return { id, mode: "installment", deposit: schedule.deposit, installments: schedule.installments };
  });
  return c.json({ ok: true, plan: result }, 201);
});

financeClearanceRoutes.post("/payment-plans/:id/cancel", async (c) => {
  requireAny(c, FINANCE_DECIDE, "Only finance staff can cancel a payment plan");
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, paymentPlanCancelSchema);
  await withStaffActor(c, async (tx) => {
    const plan = await requireRows(await tx`
      select id, patient_id, status, version from payment_plans where id = ${id} and tenant_id = ${auth.activeTenant!.id} for update
    `, "Payment plan not found");
    ensureMatch(body.expectedVersion, Number(plan.version));
    if (plan.status !== "active") throw new ConflictError("Only an active plan can be cancelled");
    await tx`
      update payment_plans set status = 'cancelled', cancelled_by = ${auth.user.id}, cancel_reason = ${body.reason}, version = version + 1, updated_at = now()
       where id = ${id}
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "finance.payment_plan.cancel", {
      subjectPatientId: String(plan.patientId), resourceType: "PaymentPlan", resourceId: id, metadata: { reason: body.reason },
    }));
  });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- exceptions

financeClearanceRoutes.post("/patients/:id/financial-exceptions", async (c) => {
  requireStaff(c);
  const auth = c.get("auth")!;
  const patientId = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, financialExceptionSchema);
  const actorRoles = roles(c);
  if (body.kind === "emergency") {
    if (!actorRoles.some((role) => EMERGENCY_GRANT.includes(role))) throw new ForbiddenError("Only a clinician can grant an emergency exception");
    // The medical director's clinician access is implied by the role and carries no financial authority.
    if (actorRoles.includes("medical_director")) {
      const explicit = await withStaffActor(c, async (tx) => tx`
        select 1 from memberships where tenant_id = ${auth.activeTenant!.id} and user_id = ${auth.user.id} and status = 'active'
           and roles && ${EMERGENCY_GRANT}::text[]
      `);
      if (!explicit[0]) throw new ForbiddenError("The medical director does not grant financial exceptions");
    }
  } else if (!actorRoles.some((role) => FINANCE_DECIDE.includes(role))) {
    throw new ForbiddenError("Only finance staff can grant a financial exception");
  }
  const problem = validateExceptionExpiry(body.kind, body.expiresAt);
  if (problem) throw new ValidationError(problem, { field: "expiresAt" });
  const id = crypto.randomUUID();
  await withStaffActor(c, async (tx) => {
    await linkedPatient(tx, auth.activeTenant!.id, patientId);
    await tx`
      insert into financial_exceptions (id, tenant_id, patient_id, kind, routing_codes, amount, reason, expires_at, approved_by)
      values (${id}, ${auth.activeTenant!.id}, ${patientId}, ${body.kind}, ${body.routingCodes}, ${body.amount ?? null}, ${body.reason},
        ${new Date(body.expiresAt)}, ${auth.user.id})
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, `finance.exception.${body.kind}`, {
      subjectPatientId: patientId, resourceType: "FinancialException", resourceId: id,
      metadata: { routingCodes: body.routingCodes, amount: body.amount ?? null, expiresAt: body.expiresAt, reason: body.reason },
    }));
  });
  return c.json({ ok: true, exception: { id } }, 201);
});

financeClearanceRoutes.post("/financial-exceptions/:id/revoke", async (c) => {
  requireAny(c, FINANCE_DECIDE, "Only finance staff can revoke a financial exception");
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, financialExceptionRevokeSchema);
  await withStaffActor(c, async (tx) => {
    const updated = await tx`
      update financial_exceptions set revoked_at = now(), revoked_by = ${auth.user.id}, revoke_reason = ${body.reason}
       where id = ${id} and tenant_id = ${auth.activeTenant!.id} and revoked_at is null
       returning patient_id
    `;
    if (!updated[0]) throw new ConflictError("The exception was not found or is already revoked");
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "finance.exception.revoke", {
      subjectPatientId: String(updated[0].patientId), resourceType: "FinancialException", resourceId: id, metadata: { reason: body.reason },
    }));
  });
  return c.json({ ok: true });
});

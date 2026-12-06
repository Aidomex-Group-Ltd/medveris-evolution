import { Hono, type Context } from "hono";
import { z } from "zod";
import { careBillingAgreementSchema, documentShareLinkSchema, uuidSchema } from "@medveris/contracts";
import { assertFinance } from "@medveris/authz";
import { withContext } from "@medveris/db";
import { AGEING_BUCKETS, ageingBucket, DEPARTMENT_REQUEST_ROUTING_CODES, daysPastDue, depositRequired, isoDate, roundMoney, type AgeingBucket } from "@medveris/domain";
import { billDueAgreements, recordOverdueReminders } from "../../../jobs/src/care-billing.js";
import { requireStaff, withStaffActor } from "../auth/middleware.js";
import { requestActor, requestAudit, requireRows } from "../lib/actor.js";
import { writeAudit } from "../lib/audit.js";
import { auditMeta, parseJson } from "../lib/http.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../lib/errors.js";
import { enforceRateLimit } from "../lib/rate-limit.js";
import { dateOnly, newShareToken, sha256Hex, snapshotInvoice, snapshotReceipt } from "../services/care-billing.js";
import type { AppEnv } from "../types.js";

/**
 * Universal facility-care billing surfaces (ENHANCEMENTS Phase 4; DEC-05 A, DEC-09 B, DEC-10 A).
 *
 * Reports (ageing, patient statement, reconciliation) are read-only and always available to finance.
 * Everything that creates documents, links or agreements requires FEATURE_UNIVERSAL_BILLING, which
 * defaults off, so a deployment without the flag behaves exactly as before.
 */
export const careBillingRoutes = new Hono<AppEnv>();

const SNAPSHOT_ROLES = ["finance", "facility_admin", "receptionist", "pharmacist", "owner", "auditor"];
const SHARE_ROLES = ["finance", "facility_admin", "receptionist", "pharmacist", "owner"];

function requireUniversalBilling(c: Context<AppEnv>): void {
  if (!c.get("deps").config.features.universalBilling) {
    throw new ForbiddenError("Universal care billing is not enabled for this deployment");
  }
}

function requireFinance(c: Context<AppEnv>): void {
  requireStaff(c);
  assertFinance(requestActor(c));
}

function requireAnyRole(c: Context<AppEnv>, roles: string[], message: string): void {
  requireStaff(c);
  if (!requestActor(c).roles.some((role) => roles.includes(role))) throw new ForbiddenError(message);
}

const asOfSchema = z.string().date().optional();

/** Ageing of open balances by due date (invoices without terms are "current" until terms apply). */
careBillingRoutes.get("/finance/ageing", async (c) => {
  requireFinance(c);
  const tenantId = c.get("auth")!.activeTenant!.id;
  const asOfRaw = asOfSchema.safeParse(c.req.query("asOf") || undefined);
  if (!asOfRaw.success) throw new ValidationError("asOf must be a date (YYYY-MM-DD)");
  const asOf = asOfRaw.data ?? isoDate(new Date());
  const rows = await withStaffActor(c, async (tx) => tx`
    select i.id, i.number, i.currency, i.due_date, i.patient_id, p.public_id, p.patient_number, p.given_name, p.family_name,
           coalesce((select sum(ii.amount) from invoice_items ii where ii.invoice_id = i.id and ii.released_at is null), 0)::float8 as total,
           app.invoice_net_paid(i.id)::float8 as paid
      from invoices i join patients p on p.id = i.patient_id
     where i.tenant_id = ${tenantId} and i.status in ('open','part-paid')
     order by i.due_date nulls last, i.created_at
     limit 2000
  `);
  const buckets: Record<string, Record<AgeingBucket, number>> = {};
  const invoices = [];
  for (const row of rows) {
    const balance = roundMoney(Number(row.total) - Number(row.paid));
    if (balance <= 0) continue;
    const due = dateOnly(row.dueDate);
    const bucket: AgeingBucket = due ? ageingBucket(due, asOf) : "current";
    const currency = String(row.currency);
    buckets[currency] ??= Object.fromEntries(AGEING_BUCKETS.map((b) => [b, 0])) as Record<AgeingBucket, number>;
    buckets[currency][bucket] = roundMoney(buckets[currency][bucket] + balance);
    invoices.push({
      id: row.id, number: row.number, currency, dueDate: due, daysPastDue: due ? daysPastDue(due, asOf) : 0, bucket, balance,
      patient: { id: row.patientId, publicId: row.publicId, patientNumber: row.patientNumber, givenName: row.givenName, familyName: row.familyName },
    });
  }
  return c.json({ asOf, buckets, invoices });
});

/** A patient's account statement (DEC-09 B: accounts are patient-only). */
careBillingRoutes.get("/finance/patients/:patientId/statement", async (c) => {
  requireFinance(c);
  const tenantId = c.get("auth")!.activeTenant!.id;
  const patientId = uuidSchema.parse(c.req.param("patientId"));
  const data = await withStaffActor(c, async (tx) => {
    const patient = await requireRows(await tx`
      select p.id, p.public_id, p.patient_number, p.given_name, p.family_name
        from patients p join tenant_patient_links l on l.patient_id = p.id and l.tenant_id = ${tenantId}
       where p.id = ${patientId}
    `, "Patient is not linked to this facility");
    const invoices = await tx`
      select i.id, i.number, i.status, i.currency, i.created_at, i.due_date, i.source_kind,
             coalesce((select sum(ii.amount) from invoice_items ii where ii.invoice_id = i.id and ii.released_at is null), 0)::float8 as total,
             app.invoice_net_paid(i.id)::float8 as paid
        from invoices i where i.tenant_id = ${tenantId} and i.patient_id = ${patientId}
       order by i.created_at
    `;
    const payments = await tx`
      select p.id, p.invoice_id, p.amount::float8 as amount, p.method, p.receipt_number, p.received_at, p.reversed_at
        from payments p join invoices i on i.id = p.invoice_id
       where p.tenant_id = ${tenantId} and i.patient_id = ${patientId} order by p.received_at
    `;
    const refunds = await tx`
      select r.id, r.invoice_id, r.amount::float8 as amount, r.receipt_number, r.refunded_at
        from payment_refunds r join invoices i on i.id = r.invoice_id
       where r.tenant_id = ${tenantId} and i.patient_id = ${patientId} order by r.refunded_at
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "finance.statement.read", {
      subjectPatientId: patientId, resourceType: "Patient", resourceId: patientId,
    }));
    return { patient, invoices, payments, refunds };
  });
  const balances: Record<string, number> = {};
  for (const invoice of data.invoices) {
    if (invoice.status === "void") continue;
    const currency = String(invoice.currency);
    balances[currency] = roundMoney((balances[currency] ?? 0) + Number(invoice.total) - Number(invoice.paid));
  }
  return c.json({ ...data, balances });
});

/** Daily reconciliation: collections by method, refunds, and POS sales that lack a canonical invoice. */
careBillingRoutes.get("/finance/reconciliation", async (c) => {
  requireFinance(c);
  const tenantId = c.get("auth")!.activeTenant!.id;
  const dateRaw = asOfSchema.safeParse(c.req.query("date") || undefined);
  if (!dateRaw.success) throw new ValidationError("date must be a date (YYYY-MM-DD)");
  const date = dateRaw.data ?? isoDate(new Date());
  const data = await withStaffActor(c, async (tx) => {
    const collections = await tx`
      select p.method, coalesce(p.currency, i.currency) as currency, count(*)::int as count, sum(p.amount)::float8 as amount
        from payments p join invoices i on i.id = p.invoice_id
       where p.tenant_id = ${tenantId} and p.reversed_at is null and p.received_at::date = ${date}::date
       group by 1, 2 order by 1, 2
    `;
    const reversals = await tx`
      select count(*)::int as count, coalesce(sum(amount), 0)::float8 as amount
        from payments where tenant_id = ${tenantId} and reversed_at::date = ${date}::date
    `;
    const refunds = await tx`
      select currency, count(*)::int as count, sum(amount)::float8 as amount
        from payment_refunds where tenant_id = ${tenantId} and refunded_at::date = ${date}::date group by 1
    `;
    const posWithoutInvoice = await tx`
      select count(*)::int as count, coalesce(sum(total), 0)::float8 as amount
        from pharmacy_sales where tenant_id = ${tenantId} and status = 'completed' and invoice_id is null and created_at::date = ${date}::date
    `;
    return { collections, reversals: reversals[0], refunds, posWithoutInvoice: posWithoutInvoice[0] };
  });
  return c.json({ date, ...data, universalBilling: c.get("deps").config.features.universalBilling });
});

const policySchema = z.object({
  defaultPaymentTermsDays: z.number().int().min(0).max(365),
  depositPercent: z.number().min(0).max(100),
  reminderIntervalDays: z.number().int().min(1).max(90),
  /** Departments that need the deposit paid before service starts (spec §7). Omitted keeps the current list. */
  prepaymentRoutingCodes: z.array(z.enum(DEPARTMENT_REQUEST_ROUTING_CODES)).max(DEPARTMENT_REQUEST_ROUTING_CODES.length).optional(),
});

careBillingRoutes.get("/finance/billing-policy", async (c) => {
  requireFinance(c);
  const tenantId = c.get("auth")!.activeTenant!.id;
  const [row] = await withStaffActor(c, (tx) => tx`
    select default_payment_terms_days, deposit_percent::float8 as deposit_percent, reminder_interval_days, prepayment_routing_codes
      from facility_billing_settings where tenant_id = ${tenantId}
  `);
  return c.json({
    policy: {
      defaultPaymentTermsDays: Number(row?.defaultPaymentTermsDays ?? 0),
      depositPercent: Number(row?.depositPercent ?? 0),
      reminderIntervalDays: Number(row?.reminderIntervalDays ?? 7),
      prepaymentRoutingCodes: (row?.prepaymentRoutingCodes as string[] | undefined) ?? [],
    },
    universalBilling: c.get("deps").config.features.universalBilling,
  });
});

careBillingRoutes.put("/finance/billing-policy", async (c) => {
  requireFinance(c);
  requireUniversalBilling(c);
  if (!requestActor(c).roles.some((role) => ["finance", "facility_admin"].includes(role))) throw new ForbiddenError("The finance role is required");
  const auth = c.get("auth")!;
  const tenantId = auth.activeTenant!.id;
  const body = await parseJson(c, policySchema);
  const prepayment = body.prepaymentRoutingCodes ? [...new Set(body.prepaymentRoutingCodes)] : null;
  await withStaffActor(c, async (tx) => {
    await tx`
      insert into facility_billing_settings (tenant_id, allowed_currencies, default_payment_terms_days, deposit_percent, reminder_interval_days, prepayment_routing_codes, updated_by, updated_at)
      -- allowed_currencies has had no default since 036; a facility's first save starts with UGX (the 035 default).
      values (${tenantId}, array['UGX']::text[], ${body.defaultPaymentTermsDays}, ${body.depositPercent}, ${body.reminderIntervalDays},
        coalesce(${prepayment}::text[], array[]::text[]), ${auth.user.id}, now())
      on conflict (tenant_id) do update set
        default_payment_terms_days = excluded.default_payment_terms_days, deposit_percent = excluded.deposit_percent,
        reminder_interval_days = excluded.reminder_interval_days,
        prepayment_routing_codes = coalesce(${prepayment}::text[], facility_billing_settings.prepayment_routing_codes),
        updated_by = excluded.updated_by, updated_at = now(),
        version = facility_billing_settings.version + 1
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "finance.billing-policy.update", { metadata: body }));
  });
  return c.json({ ok: true, policy: body });
});

/** Terms, due date, deposit and ageing for one invoice. */
careBillingRoutes.get("/invoices/:id/terms", async (c) => {
  requireFinance(c);
  const tenantId = c.get("auth")!.activeTenant!.id;
  const id = uuidSchema.parse(c.req.param("id"));
  const data = await withStaffActor(c, async (tx) => {
    const invoice = await requireRows(await tx`
      select i.id, i.number, i.currency, i.status, i.payment_terms_days, i.due_date, i.service_period_start, i.service_period_end, i.source_kind,
             coalesce((select sum(ii.amount) from invoice_items ii where ii.invoice_id = i.id and ii.released_at is null), 0)::float8 as total,
             app.invoice_net_paid(i.id)::float8 as paid
        from invoices i where i.id = ${id} and i.tenant_id = ${tenantId}
    `, "Invoice not found");
    const [policy] = await tx`select deposit_percent::float8 as deposit_percent from facility_billing_settings where tenant_id = ${tenantId}`;
    return { invoice, depositPercent: Number(policy?.depositPercent ?? 0) };
  });
  const today = isoDate(new Date());
  const due = dateOnly(data.invoice.dueDate);
  const total = Number(data.invoice.total);
  const paid = Number(data.invoice.paid);
  return c.json({
    invoiceId: id,
    number: data.invoice.number,
    paymentTermsDays: data.invoice.paymentTermsDays,
    dueDate: due,
    servicePeriod: data.invoice.servicePeriodStart ? { start: dateOnly(data.invoice.servicePeriodStart), end: dateOnly(data.invoice.servicePeriodEnd) } : null,
    sourceKind: data.invoice.sourceKind,
    total,
    paid,
    balance: roundMoney(total - paid),
    deposit: { percent: data.depositPercent, required: depositRequired(total, data.depositPercent, String(data.invoice.currency)), met: paid >= depositRequired(total, data.depositPercent, String(data.invoice.currency)) },
    ageing: due && data.invoice.status !== "void" && data.invoice.status !== "paid" ? { bucket: ageingBucket(due, today), daysPastDue: daysPastDue(due, today) } : null,
  });
});

/** The immutable receipt for a payment. Created on first request for payments made before snapshots existed. */
careBillingRoutes.get("/payments/:id/receipt-snapshot", async (c) => {
  requireAnyRole(c, SNAPSHOT_ROLES, "Billing document access is required");
  const auth = c.get("auth")!;
  const tenantId = auth.activeTenant!.id;
  const id = uuidSchema.parse(c.req.param("id"));
  const data = await withStaffActor(c, async (tx) => {
    const [existing] = await tx`
      select id, number, version, snapshot, snapshot_sha256, created_at from billing_document_snapshots
       where tenant_id = ${tenantId} and document_kind = 'receipt' and document_id = ${id} and version = 1
    `;
    if (existing) return existing;
    if (!c.get("deps").config.features.universalBilling) throw new NotFoundError("No receipt snapshot exists for this payment");
    const [payment] = await tx`select 1 from payments where id = ${id} and tenant_id = ${tenantId}`;
    if (!payment) throw new NotFoundError("Payment not found");
    const ref = await snapshotReceipt(tx, tenantId, id, auth.user.id);
    const [created] = await tx`select id, number, version, snapshot, snapshot_sha256, created_at from billing_document_snapshots where id = ${ref.id}`;
    return created!;
  });
  return c.json({ snapshot: data });
});

/** Takes a new immutable invoice version (idempotent when nothing changed since the last version). */
careBillingRoutes.post("/invoices/:id/snapshots", async (c) => {
  requireAnyRole(c, SHARE_ROLES, "Billing document access is required");
  requireUniversalBilling(c);
  const auth = c.get("auth")!;
  const tenantId = auth.activeTenant!.id;
  const id = uuidSchema.parse(c.req.param("id"));
  const ref = await withStaffActor(c, async (tx) => {
    const invoice = await requireRows(await tx`select id, patient_id from invoices where id = ${id} and tenant_id = ${tenantId}`, "Invoice not found");
    const snapshot = await snapshotInvoice(tx, tenantId, id, auth.user.id);
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "invoice.snapshot", {
      subjectPatientId: String(invoice.patientId), resourceType: "Invoice", resourceId: id, metadata: { version: snapshot.version, sha256: snapshot.sha256 },
    }));
    return snapshot;
  });
  return c.json({ snapshot: ref }, 201);
});

/** Issues an expiring link to one snapshot. The token is returned once and only its hash is stored. */
careBillingRoutes.post("/billing-snapshots/:id/share-links", async (c) => {
  requireAnyRole(c, SHARE_ROLES, "Billing document access is required");
  requireUniversalBilling(c);
  const auth = c.get("auth")!;
  const tenantId = auth.activeTenant!.id;
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, documentShareLinkSchema);
  const token = newShareToken();
  const tokenHash = await sha256Hex(token);
  const linkId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + body.hours * 3_600_000);
  await withStaffActor(c, async (tx) => {
    const snapshot = await requireRows(await tx`
      select id, patient_id, document_kind, number from billing_document_snapshots where id = ${id} and tenant_id = ${tenantId}
    `, "Billing document not found");
    await tx`
      insert into document_share_links (id, tenant_id, snapshot_id, token_sha256, expires_at, created_by)
      values (${linkId}, ${tenantId}, ${id}, ${tokenHash}, ${expiresAt}, ${auth.user.id})
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "billing.document.share", {
      subjectPatientId: String(snapshot.patientId), resourceType: "BillingDocument", resourceId: id,
      metadata: { linkId, kind: snapshot.documentKind, number: snapshot.number, expiresAt: expiresAt.toISOString() },
    }));
  });
  return c.json({ link: { id: linkId, token, expiresAt: expiresAt.toISOString(), path: `/api/v1/public/billing-documents/${token}` } }, 201);
});

careBillingRoutes.post("/share-links/:id/revoke", async (c) => {
  requireAnyRole(c, SHARE_ROLES, "Billing document access is required");
  const auth = c.get("auth")!;
  const tenantId = auth.activeTenant!.id;
  const id = uuidSchema.parse(c.req.param("id"));
  await withStaffActor(c, async (tx) => {
    const updated = await tx`
      update document_share_links set revoked_at = now(), revoked_by = ${auth.user.id}
       where id = ${id} and tenant_id = ${tenantId} and revoked_at is null returning snapshot_id
    `;
    if (!updated.length) throw new ConflictError("The link is already revoked or does not exist");
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "billing.document.share.revoke", { resourceType: "DocumentShareLink", resourceId: id }));
  });
  return c.json({ ok: true });
});

/** Public read of a shared snapshot. Unknown, expired and revoked tokens are indistinguishable (404). */
careBillingRoutes.get("/public/billing-documents/:token", async (c) => {
  await enforceRateLimit(c, "api.public", c.req.header("cf-connecting-ip") ?? "anonymous");
  const deps = c.get("deps");
  if (!deps.config.features.universalBilling) throw new NotFoundError("Document not found");
  const token = c.req.param("token");
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) throw new NotFoundError("Document not found");
  const tokenHash = await sha256Hex(token);
  const [owner] = await deps.sql`select app.document_share_link_tenant(${tokenHash}) as tenant_id`;
  const tenantId = owner?.tenantId ? String(owner.tenantId) : null;
  if (!tenantId) throw new NotFoundError("Document not found");
  const document = await withContext(deps.sql, { tenantId, actorKind: "system" }, async (tx) => {
    const [row] = await tx`
      update document_share_links l set access_count = access_count + 1, last_accessed_at = now()
        from billing_document_snapshots s
       where l.token_sha256 = ${tokenHash} and l.tenant_id = ${tenantId} and s.id = l.snapshot_id
         and l.revoked_at is null and l.expires_at > now()
      returning s.id, s.patient_id, s.document_kind, s.number, s.version, s.snapshot, s.snapshot_sha256, l.expires_at, l.id as link_id
    `;
    if (!row) return null;
    await writeAudit(tx, deps.config, {
      tenantId, actorKind: "anonymous", action: "billing.document.shared-read", subjectPatientId: String(row.patientId),
      resourceType: "BillingDocument", resourceId: String(row.id), ...auditMeta(c), metadata: { linkId: String(row.linkId) },
    });
    return row;
  });
  if (!document) throw new NotFoundError("Document not found");
  c.header("Cache-Control", "no-store");
  c.header("X-Robots-Tag", "noindex");
  return c.json({
    kind: document.documentKind, number: document.number, version: document.version,
    sha256: document.snapshotSha256, expiresAt: document.expiresAt, document: document.snapshot,
  });
});

careBillingRoutes.get("/care-billing-agreements", async (c) => {
  requireFinance(c);
  const tenantId = c.get("auth")!.activeTenant!.id;
  const rows = await withStaffActor(c, (tx) => tx`
    select a.*, p.public_id, p.given_name, p.family_name from care_billing_agreements a join patients p on p.id = a.patient_id
     where a.tenant_id = ${tenantId} order by a.created_at desc limit 200
  `);
  return c.json({ agreements: rows });
});

careBillingRoutes.post("/care-billing-agreements", async (c) => {
  requireFinance(c);
  requireUniversalBilling(c);
  const auth = c.get("auth")!;
  const tenantId = auth.activeTenant!.id;
  const body = await parseJson(c, careBillingAgreementSchema);
  if (body.endsOn && body.endsOn < body.startsOn) throw new ValidationError("An agreement must end on or after its start");
  const id = crypto.randomUUID();
  await withStaffActor(c, async (tx) => {
    const [linked] = await tx`select 1 from tenant_patient_links where tenant_id = ${tenantId} and patient_id = ${body.patientId}`;
    if (!linked) throw new ValidationError("Patient is not linked to this facility");
    const service = await requireRows(await tx`
      select id, active, price_status from service_catalog where id = ${body.serviceId} and tenant_id = ${tenantId}
    `, "Service not found");
    if (!service.active || service.priceStatus !== "approved") throw new ValidationError("The service must be active with an approved price");
    await tx`
      insert into care_billing_agreements (id, tenant_id, patient_id, service_id, description, billing_interval, quantity, payment_terms_days,
        starts_on, ends_on, next_period_start, created_by)
      values (${id}, ${tenantId}, ${body.patientId}, ${body.serviceId}, ${body.description}, ${body.interval}, ${body.quantity},
        ${body.paymentTermsDays}, ${body.startsOn}, ${body.endsOn ?? null}, ${body.startsOn}, ${auth.user.id})
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "care-billing-agreement.create", {
      subjectPatientId: body.patientId, resourceType: "CareBillingAgreement", resourceId: id, metadata: { interval: body.interval, serviceId: body.serviceId },
    }));
  });
  return c.json({ ok: true, agreement: { id } }, 201);
});

careBillingRoutes.post("/care-billing-agreements/:id/status", async (c) => {
  requireFinance(c);
  requireUniversalBilling(c);
  const tenantId = c.get("auth")!.activeTenant!.id;
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, z.object({ status: z.enum(["active", "paused", "ended"]) }));
  await withStaffActor(c, async (tx) => {
    const [row] = await tx`select status from care_billing_agreements where id = ${id} and tenant_id = ${tenantId} for update`;
    if (!row) throw new NotFoundError("Agreement not found");
    if (row.status === "ended") throw new ConflictError("An ended agreement cannot change");
    await tx`update care_billing_agreements set status = ${body.status}, updated_at = now(), version = version + 1 where id = ${id}`;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "care-billing-agreement.status", {
      resourceType: "CareBillingAgreement", resourceId: id, metadata: { from: row.status, to: body.status },
    }));
  });
  return c.json({ ok: true });
});

/** Runs agreement billing and reminders for this facility now (the scheduled job runs the same code). */
careBillingRoutes.post("/finance/care-billing/run", async (c) => {
  requireFinance(c);
  requireUniversalBilling(c);
  const auth = c.get("auth")!;
  const tenantId = auth.activeTenant!.id;
  const body = await parseJson(c, z.object({ asOf: z.string().date().optional() }));
  const asOf = body.asOf ? new Date(`${body.asOf}T12:00:00Z`) : new Date();
  const result = await withContext(c.get("deps").sql, { tenantId, actorKind: "system" }, async (tx) => ({
    agreementInvoices: await billDueAgreements(tx, tenantId, asOf, auth.user.id),
    reminders: await recordOverdueReminders(tx, tenantId, asOf),
  }));
  await withStaffActor(c, (tx) => writeAudit(tx, c.get("deps").config, requestAudit(c, "finance.care-billing.run", { metadata: { ...result, asOf: isoDate(asOf) } })));
  return c.json({ ok: true, ...result });
});

import { Hono, type Context } from "hono";
import { accommodationTierSchema, accommodationTierUpdateSchema, uuidSchema } from "@medveris/contracts";
import { assertWardView } from "@medveris/authz";
import { DEFAULT_ACCOMMODATION_TIERS, stayCharges } from "@medveris/domain";
import type { Tx } from "@medveris/db";
import { requireStaff, withStaffActor } from "../auth/middleware.js";
import { requestActor, requestAudit, requireRows } from "../lib/actor.js";
import { writeAudit, writeOutbox } from "../lib/audit.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../lib/errors.js";
import { ensureMatch, parseJson } from "../lib/http.js";
import { createCanonicalInvoice } from "../services/care-billing.js";
import type { AppEnv } from "../types.js";

/**
 * Ward accommodation (HMS parity): tiers with a nightly rate, the stay quote for an admission, and
 * billing a closed stay. Periods are recorded by bed assignment and discharge (inpatient.ts).
 */
export const accommodationRoutes = new Hono<AppEnv>();

type Ctx = Context<AppEnv>;
const TIER_ADMIN = ["facility_admin", "facility_finance_manager"];
const FINANCE = ["finance", "billing_officer", "facility_finance_manager", "facility_admin"];
const CLOSED = ["discharged", "transferred-out", "deceased"];

function hasAny(c: Ctx, roles: readonly string[]): boolean {
  return requestActor(c).roles.some((role) => roles.includes(role));
}

async function facilityCurrency(tx: Tx, tenantId: string): Promise<string> {
  const [row] = await tx`select allowed_currencies from facility_billing_settings where tenant_id = ${tenantId}`;
  return ((row?.allowedCurrencies as string[] | undefined) ?? [])[0] ?? "UGX";
}

/**
 * The stay of one admission. Finance cannot read admissions under RLS, so everything billing needs
 * comes from the stay periods (readable by ward staff and finance): the patient, the rates and whether
 * the stay is closed (every period ended, the last one by discharge, transfer out or death).
 */
async function stayFor(tx: Tx, tenantId: string, admissionId: string) {
  const periods = await tx`
    select s.id, s.patient_id, s.ward_id, w.name as ward_name, s.tier_name, s.nightly_rate::float8 as nightly_rate, s.currency,
           s.started_at, s.ended_at, s.end_reason, p.given_name, p.family_name
      from admission_stay_periods s join wards w on w.id = s.ward_id join patients p on p.id = s.patient_id
     where s.admission_id = ${admissionId} and s.tenant_id = ${tenantId}
     order by s.started_at
  `;
  const [admission] = await tx`select id, patient_id, encounter_id, status from admissions where id = ${admissionId} and tenant_id = ${tenantId}`;
  if (!admission && !periods.length) throw new NotFoundError("Admission not found");
  const last = periods[periods.length - 1];
  const closed = periods.length > 0 && periods.every((row) => row.endedAt) && CLOSED.includes(String(last?.endReason));
  const quote = stayCharges(periods.map((row) => ({
    startedAt: row.startedAt as string, endedAt: (row.endedAt as string | null) ?? null, nightlyRate: Number(row.nightlyRate), tierName: String(row.tierName),
  })));
  const [invoice] = await tx`
    select id, number, status from invoices where tenant_id = ${tenantId} and source_kind = 'accommodation' and source_id = ${admissionId}
  `;
  return {
    patientId: String(admission?.patientId ?? last?.patientId),
    encounterId: (admission?.encounterId as string | null | undefined) ?? null,
    givenName: last?.givenName ?? null,
    familyName: last?.familyName ?? null,
    status: admission ? String(admission.status) : closed ? String(last?.endReason) : "admitted",
    closed,
    endedAt: closed ? last?.endedAt ?? null : null,
    periods: periods.map((row, index) => ({
      id: row.id, wardId: row.wardId, wardName: row.wardName, tierName: row.tierName, nightlyRate: Number(row.nightlyRate), currency: row.currency,
      startedAt: row.startedAt, endedAt: row.endedAt, endReason: row.endReason, nights: quote.periods[index]?.nights ?? 0, amount: quote.periods[index]?.amount ?? 0,
    })),
    nights: quote.nights,
    total: quote.total,
    currency: periods[0] ? String(periods[0].currency) : null,
    invoice: invoice ?? null,
  };
}

// ---------------------------------------------------------------- tiers

accommodationRoutes.get("/accommodation/tiers", async (c) => {
  requireStaff(c);
  if (!hasAny(c, [...FINANCE, "clinician", "nurse", "receptionist"])) throw new ForbiddenError("Accommodation tiers are not available to this role");
  const auth = c.get("auth")!;
  const tiers = await withStaffActor(c, async (tx) => tx`
    select t.*, (select count(*)::int from wards w where w.tier_id = t.id) as ward_count
      from accommodation_tiers t where t.tenant_id = ${auth.activeTenant!.id} order by t.nightly_rate, t.name
  `);
  return c.json({ tiers });
});

accommodationRoutes.post("/accommodation/tiers", async (c) => {
  requireStaff(c);
  if (!hasAny(c, TIER_ADMIN)) throw new ForbiddenError("Only a facility administrator can set accommodation tiers");
  const auth = c.get("auth")!;
  const body = await parseJson(c, accommodationTierSchema);
  const id = crypto.randomUUID();
  await withStaffActor(c, async (tx) => {
    const [exists] = await tx`select 1 from accommodation_tiers where tenant_id = ${auth.activeTenant!.id} and code = ${body.code}`;
    if (exists) throw new ConflictError(`A tier with code ${body.code} already exists`);
    await tx`
      insert into accommodation_tiers (id, tenant_id, code, name, nightly_rate, currency, included_services, created_by)
      values (${id}, ${auth.activeTenant!.id}, ${body.code}, ${body.name}, ${body.nightlyRate}, ${body.currency}, ${body.includedServices}, ${auth.user.id})
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "accommodation.tier.create", {
      resourceType: "AccommodationTier", resourceId: id, metadata: { code: body.code, nightlyRate: body.nightlyRate, currency: body.currency },
    }));
  });
  return c.json({ ok: true, tier: { id } }, 201);
});

/** Creates the three HMS tiers (Basic, Standard, Premium) in the facility currency, skipping codes in use. */
accommodationRoutes.post("/accommodation/tiers/defaults", async (c) => {
  requireStaff(c);
  if (!hasAny(c, TIER_ADMIN)) throw new ForbiddenError("Only a facility administrator can set accommodation tiers");
  const auth = c.get("auth")!;
  const created = await withStaffActor(c, async (tx) => {
    const currency = await facilityCurrency(tx, auth.activeTenant!.id);
    const out: string[] = [];
    for (const tier of DEFAULT_ACCOMMODATION_TIERS) {
      const [exists] = await tx`select 1 from accommodation_tiers where tenant_id = ${auth.activeTenant!.id} and code = ${tier.code}`;
      if (exists) continue;
      await tx`
        insert into accommodation_tiers (id, tenant_id, code, name, nightly_rate, currency, included_services, created_by)
        values (${crypto.randomUUID()}, ${auth.activeTenant!.id}, ${tier.code}, ${tier.name}, ${tier.nightlyRate}, ${currency}, ${[...tier.includedServices]}, ${auth.user.id})
      `;
      out.push(tier.code);
    }
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "accommodation.tier.defaults", {
      resourceType: "AccommodationTier", resourceId: null, metadata: { created: out, currency },
    }));
    return out;
  });
  return c.json({ ok: true, created }, 201);
});

accommodationRoutes.patch("/accommodation/tiers/:id", async (c) => {
  requireStaff(c);
  if (!hasAny(c, TIER_ADMIN)) throw new ForbiddenError("Only a facility administrator can change accommodation tiers");
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, accommodationTierUpdateSchema);
  await withStaffActor(c, async (tx) => {
    const tier = await requireRows(await tx`
      select id, version, nightly_rate from accommodation_tiers where id = ${id} and tenant_id = ${auth.activeTenant!.id} for update
    `, "Accommodation tier not found");
    ensureMatch(body.expectedVersion, Number(tier.version));
    // A new rate applies to periods opened from now; stays already running keep their snapshotted rate.
    await tx`
      update accommodation_tiers
         set name = coalesce(${body.name ?? null}, name), nightly_rate = coalesce(${body.nightlyRate ?? null}, nightly_rate),
             included_services = coalesce(${body.includedServices ?? null}, included_services), active = coalesce(${body.active ?? null}, active),
             version = version + 1, updated_at = now()
       where id = ${id}
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "accommodation.tier.update", {
      resourceType: "AccommodationTier", resourceId: id, metadata: { ...body, previousRate: Number(tier.nightlyRate) },
    }));
  });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- stay quote and billing

accommodationRoutes.get("/admissions/:id/accommodation", async (c) => {
  requireStaff(c);
  if (!hasAny(c, FINANCE)) assertWardView(requestActor(c));
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const stay = await withStaffActor(c, async (tx) => stayFor(tx, auth.activeTenant!.id, id));
  await withStaffActor(c, async (tx) => writeAudit(tx, c.get("deps").config, requestAudit(c, "accommodation.stay.read", {
    subjectPatientId: stay.patientId, resourceType: "Admission", resourceId: id,
  })));
  return c.json({ periods: stay.periods, nights: stay.nights, total: stay.total, currency: stay.currency, invoice: stay.invoice, status: stay.status, closed: stay.closed });
});

/** Closed stays with nights to bill and no accommodation invoice yet: finance's billing queue. */
accommodationRoutes.get("/finance/accommodation/pending", async (c) => {
  requireStaff(c);
  if (!hasAny(c, FINANCE)) throw new ForbiddenError("Finance access is required");
  const auth = c.get("auth")!;
  const rows = await withStaffActor(c, async (tx) => {
    // Admissions whose last stay period ended by discharge, transfer out or death and that have no
    // accommodation invoice yet. Read from stay periods: finance cannot read admissions.
    const admissions = await tx`
      select s.admission_id as id, max(s.ended_at) as ended_at from admission_stay_periods s
       where s.tenant_id = ${auth.activeTenant!.id}
         and not exists (select 1 from invoices i where i.tenant_id = s.tenant_id and i.source_kind = 'accommodation' and i.source_id = s.admission_id)
       group by s.admission_id
      having bool_and(s.ended_at is not null)
       order by max(s.ended_at) desc limit 100
    `;
    const out = [];
    for (const row of admissions) {
      const stay = await stayFor(tx, auth.activeTenant!.id, String(row.id));
      if (!stay.closed) continue;
      out.push({
        admissionId: String(row.id), patientId: stay.patientId, givenName: stay.givenName, familyName: stay.familyName,
        status: stay.status, dischargedAt: stay.endedAt, nights: stay.nights, total: stay.total, currency: stay.currency,
      });
    }
    return out;
  });
  return c.json({ stays: rows });
});

accommodationRoutes.post("/admissions/:id/accommodation/invoice", async (c) => {
  requireStaff(c);
  if (!hasAny(c, ["finance", "facility_finance_manager", "facility_admin"])) throw new ForbiddenError("Only finance staff can bill accommodation");
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const result = await withStaffActor(c, async (tx) => {
    const stay = await stayFor(tx, auth.activeTenant!.id, id);
    if (stay.invoice) return { replayed: true, invoice: stay.invoice };
    if (!stay.closed) throw new ConflictError("Bill accommodation once the patient has left; the quote shows the running total");
    if (!stay.periods.length || stay.total <= 0) throw new ConflictError("This stay has no accommodation nights to bill");
    const currencies = new Set(stay.periods.map((period) => String(period.currency)));
    if (currencies.size > 1) throw new ConflictError("The stay was priced in more than one currency; bill it manually");
    const currency = [...currencies][0]!;
    const lines = stay.periods.filter((period) => period.nights > 0).map((period) => ({
      description: `Accommodation — ${period.tierName}, ${period.wardName} (${period.nights} night${period.nights === 1 ? "" : "s"})`,
      quantity: period.nights, unitPrice: Number(period.nightlyRate), amount: period.amount,
    }));
    const created = await createCanonicalInvoice(tx, {
      tenantId: auth.activeTenant!.id, patientId: stay.patientId, encounterId: stay.encounterId,
      currency, sourceKind: "accommodation", sourceId: id, issuedBy: auth.user.id,
      notes: `Inpatient accommodation, ${stay.nights} night${stay.nights === 1 ? "" : "s"}.`, lines,
    });
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "accommodation.invoice", {
      subjectPatientId: stay.patientId, resourceType: "Invoice", resourceId: created.id,
      metadata: { admissionId: id, nights: stay.nights, total: created.total, currency },
    }));
    await writeOutbox(tx, { tenantId: auth.activeTenant!.id, eventType: "invoice.created", aggregateId: created.id, payload: { number: created.number, source: "accommodation" } });
    return { replayed: false, invoice: { id: created.id, number: created.number, total: created.total } };
  });
  return c.json({ ok: true, ...result }, result.replayed ? 200 : 201);
});

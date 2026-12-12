import { Hono } from "hono";
import {
  ELECTRONIC_PAYMENT_METHODS,
  POS_PRICE_BASES,
  pharmacySaleReturnSchema,
  pharmacySaleSchema,
  pharmacySaleVoidSchema,
  prescriptionCancelSchema,
  prescriptionSchema,
  uuidSchema,
} from "@medveris/contracts";
import { requireStaff, withStaffActor } from "../auth/middleware.js";
import { requestActor, requestAudit, requireRows } from "../lib/actor.js";
import { ensureMatch, parseJson } from "../lib/http.js";
import { writeAudit, writeOutbox } from "../lib/audit.js";
import { writeJourneyEvent } from "../lib/journey-events.js";
import { idempotencyKey, uniqueViolation } from "../lib/idempotency.js";
import { AppError, ConflictError, ForbiddenError, ValidationError } from "../lib/errors.js";
import { allergyConflicts, canonicalPaymentMethod, dispensingDecision, roundToCurrency, validateAllergyOverride, type AllergyConflict } from "@medveris/domain";
import type { Tx } from "@medveris/db";
import { allocateDocumentNumber, createCanonicalInvoice, refreshCanonicalStatus, snapshotReceipt } from "../services/care-billing.js";
import { facilityDispensingPolicy } from "../lib/facility-policy.js";
import { actorScope, assertLocationInScope } from "../lib/scope.js";
import { postMovement } from "./inventory.js";
import type { AppEnv } from "../types.js";
import { activeAllergyNames, AllergyConflictError } from "../services/allergy-check.js";
import { posPriceLists, requirePosPriceList, resolvePosPrices, type PosPriceBasis } from "../services/pos-pricing.js";

/** Retail pharmacy sale, prescription and reporting routes built on the departmental inventory ledger. */
export const pharmacyPosRoutes = new Hono<AppEnv>();

type HandlerContext = Parameters<typeof requireStaff>[0];

const POS_ROLES = ["pharmacist", "finance", "facility_admin", "owner"];
const PRESCRIBER_ROLES = ["clinician", "specialist_clinician"];
const VOID_ROLES = ["pharmacist", "facility_admin", "owner"];
const REPORT_ROLES = ["pharmacist", "finance", "facility_admin", "owner", "auditor"];
/** May sell at a price other than the chosen price list's, with a recorded reason. */
const PRICE_OVERRIDE_ROLES = ["finance", "facility_admin", "owner"];
/** May see every operator's sales in a Drugshop; other POS operators see their own (owner decision D7). */
const SALES_REVIEW_ROLES = ["finance", "facility_admin", "owner", "auditor"];
const RETURN_ROLES = VOID_ROLES;
const PATIENT_LOOKUP_ROLES = ["pharmacist", "finance", "facility_admin", "owner", "receptionist", "nurse", "clinician", "specialist_clinician"];

function hasAnyRole(c: HandlerContext, roles: readonly string[]): boolean {
  return requestActor(c).roles.some((role) => roles.includes(role));
}

function requireAnyRole(c: HandlerContext, roles: readonly string[], message: string): void {
  if (!hasAnyRole(c, roles)) throw new ForbiddenError(message);
}

/** In a Drugshop, an operator without a review role sees only the sales they made. Returns that operator's id, or null for everyone. */
async function ownSalesScope(c: HandlerContext): Promise<string | null> {
  if (hasAnyRole(c, SALES_REVIEW_ROLES)) return null;
  const policy = await facilityDispensingPolicy(c as never);
  return policy.experience === "drugshop" ? c.get("auth")!.user.id : null;
}

function priceBasisParam(value: string | undefined): PosPriceBasis {
  if (!value) return "item";
  if (!(POS_PRICE_BASES as readonly string[]).includes(value)) throw new ValidationError("priceBasis must be item, global or list");
  return value as PosPriceBasis;
}

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

interface DispensingDenial {
  itemId: string;
  itemName: string;
  code: string;
  reason: string;
}

/** A restricted sale is refused with a specific, actionable reason and recorded in the audit trail. */
class DispensingBlockedError extends AppError {
  readonly denials: DispensingDenial[];
  constructor(denials: DispensingDenial[]) {
    super(403, "dispensing_not_permitted", denials[0]!.reason, { denials });
    this.denials = denials;
  }
}


function optionalUuid(value: string | undefined, field: string): string | null {
  if (!value) return null;
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) throw new ValidationError(`${field} must be a valid identifier`);
  return parsed.data;
}

function optionalDate(value: string | undefined, field: string): string | null {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new ValidationError(`${field} must be a date (YYYY-MM-DD)`);
  }
  return value;
}

function csvEscape(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function toCsv(rows: Record<string, unknown>[]): string {
  const first = rows[0];
  if (!first) return "";
  const headers = Object.keys(first);
  return [headers.join(","), ...rows.map((row) => headers.map((header) => csvEscape(row[header])).join(","))].join("\n");
}

async function nextSaleNumber(tx: Parameters<Parameters<typeof withStaffActor>[1]>[0], tenantId: string): Promise<string> {
  const year = new Date().getUTCFullYear();
  await tx`select pg_advisory_xact_lock(hashtext(${`pharmacy:sale:${tenantId}:${year}`}))`;
  const [row] = await tx`select count(*)::int as n from pharmacy_sales where tenant_id = ${tenantId} and sale_number like ${`SALE-${year}-%`}`;
  return `SALE-${year}-${String(Number(row?.n ?? 0) + 1).padStart(5, "0")}`;
}

async function linkedPatient(tx: Parameters<Parameters<typeof withStaffActor>[1]>[0], tenantId: string, patientId: string): Promise<{ id: string; publicId: string; givenName: string; familyName: string }> {
  const rows = await tx`
    select p.id, p.public_id, p.patient_number, p.given_name, p.family_name
      from tenant_patient_links l join patients p on p.id = l.patient_id
     where l.tenant_id = ${tenantId} and l.patient_id = ${patientId} and p.merged_into is null
  `;
  return requireRows(rows, "Patient is not linked to this facility") as never;
}

interface LoadedPrescription {
  id: string;
  patientId: string;
  status: string;
  version: number;
  expiresOn: string | null;
  items: Array<{ id: string; itemId: string; quantity: number; repeatsAllowed: number; repeatsUsed: number; dispensedQuantity: number }>;
}

async function loadPrescription(
  tx: Parameters<Parameters<typeof withStaffActor>[1]>[0],
  tenantId: string,
  id: string,
  lock = false,
): Promise<LoadedPrescription> {
  const rows = lock
    ? await tx`select id, patient_id, status, version, to_char(expires_on, 'YYYY-MM-DD') as expires_on from pharmacy_prescriptions where id = ${id} and tenant_id = ${tenantId} for update`
    : await tx`select id, patient_id, status, version, to_char(expires_on, 'YYYY-MM-DD') as expires_on from pharmacy_prescriptions where id = ${id} and tenant_id = ${tenantId}`;
  const prescription = await requireRows(rows, "Prescription not found");
  const items = await tx`
    select id, item_id, quantity, repeats_allowed, repeats_used, dispensed_quantity
      from pharmacy_prescription_items where prescription_id = ${id} and tenant_id = ${tenantId}
  `;
  return {
    id: String(prescription.id),
    patientId: String(prescription.patientId),
    status: String(prescription.status),
    version: Number(prescription.version),
    expiresOn: prescription.expiresOn ? String(prescription.expiresOn) : null,
    items: items.map((item) => ({
      id: String(item.id),
      itemId: String(item.itemId),
      quantity: Number(item.quantity),
      repeatsAllowed: Number(item.repeatsAllowed),
      repeatsUsed: Number(item.repeatsUsed),
      dispensedQuantity: Number(item.dispensedQuantity),
    })),
  };
}

// ---------------------------------------------------------------- catalogue and patients

interface PosInvoice {
  id: string;
  number: string;
  paymentId: string | null;
  receiptNumber: string | null;
  receiptSnapshotId: string | null;
}

/**
 * Turns a completed POS sale into one canonical invoice with its payment and immutable receipt
 * (Phase 4, DEC-10 A). Invoice lines carry each sale line's tax-inclusive total; a sale-level
 * discount is spread across lines in proportion, with the remainder on the last line, so the invoice
 * total equals the sale total exactly.
 */
async function invoicePosSale(tx: Tx, input: {
  tenantId: string; saleId: string; saleNumber: string; patientId: string; currency: string; total: number;
  paymentMethod: string; paymentReference: string | null; cashierId: string;
  amountTendered?: number | null; change?: number | null;
}): Promise<PosInvoice> {
  const lines = await tx`
    select item_id, description, quantity::float8 as quantity, unit_price::float8 as unit_price, line_total::float8 as line_total
      from pharmacy_sale_lines where sale_id = ${input.saleId} and tenant_id = ${input.tenantId} order by description, id
  `;
  const gross = lines.reduce((sum, line) => sum + Number(line.lineTotal), 0);
  let remaining = roundToCurrency(input.total, input.currency);
  const invoiceLines = lines.map((line, index) => {
    const share = index === lines.length - 1 ? remaining : roundToCurrency(gross > 0 ? Number(line.lineTotal) * input.total / gross : 0, input.currency);
    remaining = roundToCurrency(remaining - share, input.currency);
    return { description: `${String(line.description)} (POS ${input.saleNumber})`, quantity: Number(line.quantity), unitPrice: Number(line.unitPrice), amount: Math.max(0, share) };
  });
  const invoice = await createCanonicalInvoice(tx, {
    tenantId: input.tenantId, patientId: input.patientId, currency: input.currency, sourceKind: "pharmacy-pos", sourceId: input.saleId,
    issuedBy: input.cashierId, paymentTermsDays: 0, notes: `Pharmacy sale ${input.saleNumber}`, lines: invoiceLines,
  });
  await tx`update pharmacy_sales set invoice_id = ${invoice.id} where id = ${input.saleId} and tenant_id = ${input.tenantId}`;
  if (input.total <= 0) return { id: invoice.id, number: invoice.number, paymentId: null, receiptNumber: null, receiptSnapshotId: null };
  const paymentId = crypto.randomUUID();
  const receipt = await allocateDocumentNumber(tx, "receipt");
  await tx`
    insert into payments (id, tenant_id, invoice_id, amount, method, reference, notes, received_by, receipt_number, currency,
      amount_tendered, change_due)
    values (${paymentId}, ${input.tenantId}, ${invoice.id}, ${input.total}, ${canonicalPaymentMethod(input.paymentMethod)},
      ${input.paymentReference}, ${`POS ${input.paymentMethod}`}, ${input.cashierId}, ${receipt}, ${input.currency},
      ${input.amountTendered ?? null}, ${input.change ?? null})
  `;
  await refreshCanonicalStatus(tx, input.tenantId, invoice.id);
  const snapshot = await snapshotReceipt(tx, input.tenantId, paymentId, input.cashierId);
  return { id: invoice.id, number: invoice.number, paymentId, receiptNumber: receipt, receiptSnapshotId: snapshot.id };
}

/** Reverses the sale's canonical payment and voids its invoice; the records and receipt snapshot are kept. */
async function voidPosInvoice(tx: Tx, tenantId: string, invoiceId: string, actorUserId: string, reason: string): Promise<void> {
  const [refunded] = await tx`select 1 from payment_refunds where invoice_id = ${invoiceId} limit 1`;
  if (refunded) throw new ConflictError("This sale's invoice has a refund. Settle it in finance before voiding the sale.");
  await tx`
    update payments set reversed_at = now(), reversed_by = ${actorUserId}, reversal_reason = ${reason}
     where invoice_id = ${invoiceId} and tenant_id = ${tenantId} and reversed_at is null
  `;
  await tx`
    update invoices set status = 'void', void_reason = ${reason}, voided_by = ${actorUserId}, voided_at = now()
     where id = ${invoiceId} and tenant_id = ${tenantId} and status <> 'void'
  `;
}

/** Price sources an operator may sell from today: shop retail prices, the global catalogue, and published facility lists. */
pharmacyPosRoutes.get("/pharmacy/pos/price-lists", async (c) => {
  requireStaff(c);
  requireAnyRole(c, POS_ROLES, "Point-of-sale access is required");
  const tenantId = c.get("auth")!.activeTenant!.id;
  const lists = await withStaffActor(c, async (tx) => posPriceLists(tx, tenantId));
  return c.json({ priceLists: lists, canOverridePrice: hasAnyRole(c, PRICE_OVERRIDE_ROLES) });
});

/**
 * The counters this operator can sell from: exactly the locations a sale accepts (`assertLocationInScope`).
 * A workspace-wide actor may sell from any active location; a department or unit actor only from its own.
 * The Stock page's narrower "my locations" view hid a new Drugshop's counter from its own owner.
 */
pharmacyPosRoutes.get("/pharmacy/pos/counters", async (c) => {
  requireStaff(c);
  requireAnyRole(c, [...POS_ROLES, "auditor"], "Point-of-sale access is required");
  const tenantId = c.get("auth")!.activeTenant!.id;
  const counters = await withStaffActor(c, async (tx) => {
    const scope = await actorScope(tx, c);
    return tx`
      select l.id, l.code, l.name, l.location_type, l.status
        from inventory_locations l
       where l.tenant_id = ${tenantId} and l.status = 'active'
         ${scope.kind === "workspace" ? tx`` : tx`and l.department_id = ${scope.departmentId}`}
         ${scope.kind === "unit" ? tx`and l.unit_id = ${scope.unitId}` : tx``}
       order by l.name
    `;
  });
  return c.json({ counters });
});

pharmacyPosRoutes.get("/pharmacy/pos/catalog", async (c) => {
  requireStaff(c);
  requireAnyRole(c, POS_ROLES, "Point-of-sale access is required");
  const auth = c.get("auth")!;
  const tenantId = auth.activeTenant!.id;
  const q = c.req.query("q")?.trim().toLowerCase();
  const category = c.req.query("category")?.trim() || null;
  const locationId = optionalUuid(c.req.query("locationId"), "locationId");
  const basis = priceBasisParam(c.req.query("priceBasis"));
  const priceListId = optionalUuid(c.req.query("priceListId"), "priceListId");
  const currency = (c.req.query("currency") ?? "UGX").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new ValidationError("currency must be a 3-letter code");
  const { items, categories } = await withStaffActor(c, async (tx) => {
    if (locationId) await assertLocationInScope(tx, c, locationId);
    const priceList = await requirePosPriceList(tx, tenantId, basis, priceListId);
    const rows = await tx`
      select i.id, i.item_code, i.name, i.generic_name, i.brand_name, i.strength, i.form, i.category, i.catalogue_code, i.dispensing_scope,
             i.subcategory, i.classification, i.base_unit, i.barcode, i.currency,
             i.selling_price::float8 as selling_price, i.tax_rate::float8 as tax_rate,
             i.prescription_only, i.lot_tracked, i.expiry_tracked, i.reorder_threshold::float8 as reorder_threshold,
             coalesce((
               select sum(b.on_hand - b.reserved - b.quarantined)
                 from inventory_balances b
                where b.tenant_id = i.tenant_id and b.item_id = i.id
                  and (${locationId ?? null}::uuid is null or b.location_id = ${locationId ?? null}::uuid)
                  and (not i.lot_tracked or exists (
                    select 1 from inventory_lots lt
                     where lt.id = b.lot_id and lt.status = 'available'
                       and (not i.expiry_tracked or lt.expires_on is null or lt.expires_on >= current_date)
                  ))
             ), 0)::float8 as available_quantity
        from inventory_items i
       where i.tenant_id = ${auth.activeTenant!.id} and i.status = 'active'
         ${q ? tx`and (lower(i.name) like ${`%${q}%`} or lower(coalesce(i.generic_name, '')) like ${`%${q}%`}
           or lower(coalesce(i.brand_name, '')) like ${`%${q}%`}
           or lower(i.item_code) like ${`%${q}%`} or lower(coalesce(i.barcode, '')) = ${q})` : tx``}
         ${category ? tx`and i.category = ${category}` : tx``}
       order by i.name
       limit 500
    `;
    const prices = await resolvePosPrices(tx, tenantId, priceList, rows.map((row) => String(row.id)), currency);
    const categoryRows = await tx`
      select distinct category from inventory_items where tenant_id = ${tenantId} and status = 'active' and category is not null order by category
    `;
    return {
      categories: categoryRows.map((row) => String(row.category)),
      items: rows.map((row) => {
        const price = prices.get(String(row.id));
        return {
          ...row,
          price: price?.unitPrice ?? null,
          priceSource: price?.source ?? null,
          priceMissingReason: price?.missingReason ?? "No selling price",
        };
      }),
    };
  });
  return c.json({ items, categories });
});

pharmacyPosRoutes.get("/pharmacy/pos/items/:id/lots", async (c) => {
  requireStaff(c);
  requireAnyRole(c, POS_ROLES, "Point-of-sale access is required");
  const auth = c.get("auth")!;
  const itemId = uuidSchema.parse(c.req.param("id"));
  const locationId = optionalUuid(c.req.query("locationId"), "locationId");
  if (!locationId) throw new ValidationError("A stock location is required");
  const lots = await withStaffActor(c, async (tx) => {
    await assertLocationInScope(tx, c, locationId);
    return tx`
      select lt.id, lt.lot_number, lt.expires_on, lt.status, lt.supplier, lt.receipt_reference,
             (b.on_hand - b.reserved - b.quarantined)::float8 as available
        from inventory_lots lt
        join inventory_balances b on b.lot_id = lt.id and b.tenant_id = lt.tenant_id
       where lt.tenant_id = ${auth.activeTenant!.id} and lt.item_id = ${itemId} and b.location_id = ${locationId}
         and lt.status = 'available' and (lt.expires_on is null or lt.expires_on >= current_date)
         and (b.on_hand - b.reserved - b.quarantined) > 0
       order by lt.expires_on asc nulls last, lt.created_at
    `;
  });
  return c.json({ lots });
});

pharmacyPosRoutes.get("/pharmacy/pos/patients", async (c) => {
  requireStaff(c);
  requireAnyRole(c, PATIENT_LOOKUP_ROLES, "Patient lookup is not permitted for this role");
  const auth = c.get("auth")!;
  const q = (c.req.query("q") ?? "").trim().toLowerCase();
  const term = `${q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
  const patients = await withStaffActor(c, async (tx) => tx`
    select p.id, p.public_id, p.patient_number, p.given_name, p.family_name, to_char(p.date_of_birth, 'YYYY-MM-DD') as date_of_birth,
           p.sex, l.local_mrn
      from tenant_patient_links l join patients p on p.id = l.patient_id
     where l.tenant_id = ${auth.activeTenant!.id} and p.merged_into is null
       ${q ? tx`and (p.family_name ilike ${term} or p.given_name ilike ${term} or p.public_id ilike ${term} or l.local_mrn ilike ${term})` : tx``}
     order by lower(p.family_name), lower(p.given_name)
     limit 25
  `);
  return c.json({ patients });
});

// ---------------------------------------------------------------- prescriptions

pharmacyPosRoutes.post("/pharmacy/prescriptions", async (c) => {
  requireStaff(c);
  requireAnyRole(c, [...PRESCRIBER_ROLES, "facility_admin", "owner"], "Only an authorized prescriber may issue a prescription");
  const auth = c.get("auth")!;
  const body = await parseJson(c, prescriptionSchema);
  const id = crypto.randomUUID();
  try {
    await withStaffActor(c, async (tx) => {
      await linkedPatient(tx, auth.activeTenant!.id, body.patientId);
      if (body.encounterId) {
        const encounter = await tx`
          select id, patient_id from encounters where id = ${body.encounterId} and tenant_id = ${auth.activeTenant!.id}
        `;
        if (!encounter[0]) throw new ValidationError("The consultation was not found in this workspace");
        if (String(encounter[0].patientId) !== body.patientId) throw new ValidationError("The consultation does not belong to the selected patient");
      }
      const seen = new Set<string>();
      const conflicts: AllergyConflict[] = [];
      const allergies = await activeAllergyNames(tx, body.patientId);
      for (const item of body.items) {
        if (seen.has(item.itemId)) throw new ValidationError("The same product appears more than once on the prescription");
        seen.add(item.itemId);
        const product = await tx`
          select id, name, prescription_only from inventory_items
           where id = ${item.itemId} and tenant_id = ${auth.activeTenant!.id} and status = 'active'
        `;
        if (!product[0]) throw new ValidationError("A prescribed product does not exist in this workspace");
        conflicts.push(...allergyConflicts(allergies, String(product[0].name)));
      }
      const overrideReason = body.allergyOverrideReason?.trim() || null;
      if (conflicts.length && !overrideReason) throw new AllergyConflictError("A prescribed medicine", conflicts);
      if (conflicts.length) {
        const problem = validateAllergyOverride(overrideReason);
        if (problem) throw new ValidationError(problem, { conflicts });
      }
      const acceptedOverride = conflicts.length ? overrideReason : null;
      const issuedOn = body.issuedOn ?? new Date().toISOString().slice(0, 10);
      if (body.expiresOn && body.expiresOn < issuedOn) throw new ValidationError("The prescription expiry cannot be before it was issued");
      await tx`
        insert into pharmacy_prescriptions (id, tenant_id, patient_id, encounter_id, prescriber_id, reference, issued_on, expires_on, notes, created_by,
          allergy_override_reason, allergy_override_by, allergy_override_at)
        values (${id}, ${auth.activeTenant!.id}, ${body.patientId}, ${body.encounterId ?? null}, ${auth.user.id},
          ${body.reference}, ${issuedOn}, ${body.expiresOn ?? null}, ${body.notes || null}, ${auth.user.id},
          ${acceptedOverride}, ${acceptedOverride ? auth.user.id : null}, ${acceptedOverride ? new Date() : null})
      `;
      if (acceptedOverride) {
        await writeAudit(tx, c.get("deps").config, requestAudit(c, "pharmacy.prescription.allergy_override", {
          subjectPatientId: body.patientId, resourceType: "PharmacyPrescription", resourceId: id,
          metadata: { reason: acceptedOverride, conflicts: conflicts.map((conflict) => conflict.allergy) },
        }));
      }
      for (const item of body.items) {
        await tx`
          insert into pharmacy_prescription_items (id, tenant_id, prescription_id, item_id, dose_text, route, frequency,
            quantity, repeats_allowed, directions, prescription_only)
          values (${crypto.randomUUID()}, ${auth.activeTenant!.id}, ${id}, ${item.itemId}, ${item.doseText}, ${item.route},
            ${item.frequency}, ${item.quantity}, ${item.repeatsAllowed}, ${item.directions || null}, ${item.prescriptionOnly})
        `;
      }
      await writeAudit(tx, c.get("deps").config, requestAudit(c, "pharmacy.prescription.create", {
        subjectPatientId: body.patientId, resourceType: "PharmacyPrescription", resourceId: id,
        metadata: { reference: body.reference, items: body.items.length, encounterId: body.encounterId ?? null },
      }));
      await writeOutbox(tx, { tenantId: auth.activeTenant!.id, eventType: "pharmacy.prescription.issued", aggregateId: id, payload: { patientId: body.patientId } });
      await writeJourneyEvent(tx, {
        tenantId: auth.activeTenant!.id, event: "prescription.created", aggregateId: id,
        payload: { prescriptionId: id, patientId: body.patientId, encounterId: body.encounterId ?? null, source: "pharmacy-prescription" },
      });
    });
  } catch (error) {
    if (uniqueViolation(error) === "pharmacy_prescriptions_tenant_id_reference_key") {
      throw new ConflictError(`Prescription reference ${body.reference} is already used in this workspace`);
    }
    throw error;
  }
  return c.json({ ok: true, prescription: { id, reference: body.reference } }, 201);
});

pharmacyPosRoutes.get("/pharmacy/prescriptions", async (c) => {
  requireStaff(c);
  requireAnyRole(c, [...POS_ROLES, ...PRESCRIBER_ROLES, "auditor"], "Prescription access is not permitted for this role");
  const auth = c.get("auth")!;
  const patientId = optionalUuid(c.req.query("patientId"), "patientId");
  const status = c.req.query("status");
  const q = c.req.query("q")?.trim().toLowerCase();
  const prescriptions = await withStaffActor(c, async (tx) => tx`
    select pr.id, pr.reference, pr.status, pr.issued_on, pr.expires_on, pr.notes, pr.version, pr.created_at,
           p.id as patient_id, p.public_id, p.patient_number, p.given_name, p.family_name,
           u.display_name as prescriber_name,
           (select json_agg(json_build_object(
              'id', pi.id, 'itemId', pi.item_id, 'name', i.name, 'doseText', pi.dose_text,
              'route', pi.route, 'frequency', pi.frequency, 'quantity', pi.quantity::float8,
              'repeatsAllowed', pi.repeats_allowed, 'repeatsUsed', pi.repeats_used,
              'directions', pi.directions, 'prescriptionOnly', pi.prescription_only,
              'dispensedQuantity', pi.dispensed_quantity::float8) order by i.name)
              from pharmacy_prescription_items pi join inventory_items i on i.id = pi.item_id
             where pi.prescription_id = pr.id) as items
      from pharmacy_prescriptions pr
      join patients p on p.id = pr.patient_id
      join users u on u.id = pr.prescriber_id
     where pr.tenant_id = ${auth.activeTenant!.id}
       ${patientId ? tx`and pr.patient_id = ${patientId}` : tx``}
       ${status ? tx`and pr.status = ${status}` : tx``}
       ${q ? tx`and (lower(pr.reference) like ${`%${q}%`} or lower(p.family_name) like ${`%${q}%`} or lower(p.given_name) like ${`%${q}%`})` : tx``}
     order by pr.created_at desc limit 100
  `);
  return c.json({ prescriptions });
});

pharmacyPosRoutes.get("/pharmacy/prescriptions/:id", async (c) => {
  requireStaff(c);
  requireAnyRole(c, [...POS_ROLES, ...PRESCRIBER_ROLES, "auditor"], "Prescription access is not permitted for this role");
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const prescription = await withStaffActor(c, async (tx) => {
    const rows = await tx`
      select pr.*, p.public_id, p.patient_number, p.given_name, p.family_name, u.display_name as prescriber_name
        from pharmacy_prescriptions pr join patients p on p.id = pr.patient_id join users u on u.id = pr.prescriber_id
       where pr.id = ${id} and pr.tenant_id = ${auth.activeTenant!.id}
    `;
    const loaded = await requireRows(rows, "Prescription not found");
    const items = await tx`
      select pi.*, i.name as item_name, i.strength, i.form
        from pharmacy_prescription_items pi join inventory_items i on i.id = pi.item_id
       where pi.prescription_id = ${id} order by i.name
    `;
    return { ...loaded, items };
  });
  return c.json({ prescription });
});

pharmacyPosRoutes.post("/pharmacy/prescriptions/:id/cancel", async (c) => {
  requireStaff(c);
  requireAnyRole(c, [...PRESCRIBER_ROLES, "pharmacist", "facility_admin", "owner"], "Only a prescriber or pharmacist may cancel a prescription");
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, prescriptionCancelSchema);
  await withStaffActor(c, async (tx) => {
    const prescription = await requireRows(await tx`
      select id, patient_id, status, version from pharmacy_prescriptions
       where id = ${id} and tenant_id = ${auth.activeTenant!.id} for update
    `, "Prescription not found");
    ensureMatch(body.expectedVersion, Number(prescription.version));
    if (!["issued", "partially-dispensed"].includes(String(prescription.status))) {
      throw new ConflictError("Only an issued prescription can be cancelled");
    }
    await tx`
      update pharmacy_prescriptions set status = 'cancelled', version = version + 1, updated_at = now() where id = ${id}
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "pharmacy.prescription.cancel", {
      subjectPatientId: String(prescription.patientId), resourceType: "PharmacyPrescription", resourceId: id,
      metadata: { reason: body.reason, previousVersion: prescription.version },
    }));
  });
  return c.json({ ok: true });
});

function ensureDispensable(prescription: LoadedPrescription): void {
  if (!["issued", "partially-dispensed"].includes(prescription.status)) {
    throw new ConflictError("This prescription is not available for dispensing");
  }
  if (prescription.expiresOn && prescription.expiresOn < new Date().toISOString().slice(0, 10)) {
    throw new ConflictError("This prescription has expired");
  }
}

// ---------------------------------------------------------------- point of sale

pharmacyPosRoutes.post("/pharmacy/sales", async (c) => {
  requireStaff(c);
  requireAnyRole(c, POS_ROLES, "Point-of-sale access is required");
  const auth = c.get("auth")!;
  const body = await parseJson(c, pharmacySaleSchema);
  const key = idempotencyKey(c);
  const tenantId = auth.activeTenant!.id;

  const replay = async () => {
    if (!key) return null;
    const [existing] = await withStaffActor(c, async (tx) => tx`
      select id, sale_number, total::float8 as total, status from pharmacy_sales
       where tenant_id = ${tenantId} and idempotency_key = ${key}
    `);
    if (!existing) return null;
    return c.json({ ok: true, sale: existing, replayed: true }, 200);
  };
  const replayed = await replay();
  if (replayed) return replayed;

  // Catalogue visibility is not dispensing authority: the facility's own licence and each item's
  // recorded classification are checked before any sale line is written.
  const policy = await facilityDispensingPolicy(c);
  // In a Drugshop a discount is a manager's decision, like a price change (spec: authorized discounts).
  if (policy.experience === "drugshop" && (body.discount > 0 || body.lines.some((line) => line.discount > 0))) {
    requireAnyRole(c, PRICE_OVERRIDE_ROLES, "Only a manager may give a discount");
  }

  const saleId = crypto.randomUUID();
  const universal = c.get("deps").config.features.universalBilling;
  let canonical: PosInvoice | null = null;
  try {
    const result = await withStaffActor(c, async (tx) => {
      const location = await requireRows(await tx`
        select id, name from inventory_locations where id = ${body.locationId} and tenant_id = ${tenantId} and status = 'active'
      `, "The selling location was not found");
      await assertLocationInScope(tx, c, body.locationId);

      if (body.patientId) await linkedPatient(tx, tenantId, body.patientId);

      let prescription: LoadedPrescription | null = null;
      if (body.prescriptionId) {
        prescription = await loadPrescription(tx, tenantId, body.prescriptionId, true);
        ensureDispensable(prescription);
        if (body.patientId && prescription.patientId !== body.patientId) {
          throw new ValidationError("The prescription belongs to a different patient");
        }
        if (!body.patientId) body.patientId = prescription.patientId;
      } else if (body.prescriptionReference) {
        const rows = await tx`
          select id from pharmacy_prescriptions where tenant_id = ${tenantId} and reference = ${body.prescriptionReference}
        `;
        if (!rows[0]) throw new ValidationError("The prescription reference was not found in this workspace");
        prescription = await loadPrescription(tx, tenantId, String(rows[0].id), true);
        ensureDispensable(prescription);
        if (body.patientId && prescription.patientId !== body.patientId) {
          throw new ValidationError("The prescription belongs to a different patient");
        }
        if (!body.patientId) body.patientId = prescription.patientId;
      }

      // DEC-10 A: with universal billing every sale is a canonical, patient-attributed invoice.
      if (universal && !body.patientId) {
        throw new ValidationError("Choose the patient for this sale: every pharmacy sale is invoiced to a patient");
      }

      if (policy.experience === "drugshop") {
        const denials: DispensingDenial[] = [];
        for (const line of body.lines) {
          const rows = await tx`
            select name, prescription_only, dispensing_scope
              from inventory_items where id = ${line.itemId} and tenant_id = ${tenantId}
          `;
          // A missing product is reported by the sale loop below with its own message.
          if (!rows[0]) continue;
          const decision = dispensingDecision({
            experience: policy.experience,
            licenceStatus: policy.licenceStatus,
            dispensingScope: rows[0].dispensingScope as string | null,
            prescriptionOnly: Boolean(rows[0].prescriptionOnly),
            itemName: String(rows[0].name),
          });
          if (!decision.allowed) {
            denials.push({ itemId: line.itemId, itemName: String(rows[0].name), code: decision.code!, reason: decision.reason! });
          }
        }
        if (denials.length) throw new DispensingBlockedError(denials);
      }

      // The chosen price source is the only authority for a line's price (owner decision D3).
      const priceList = await requirePosPriceList(tx, tenantId, body.priceBasis ?? "item", body.priceListId);
      const prices = await resolvePosPrices(tx, tenantId, priceList, body.lines.map((line) => line.itemId), body.currency);

      // An electronic payment reference proves one payment: it cannot settle a second sale.
      const paymentReference = body.paymentReference?.trim() || null;
      const electronic = (ELECTRONIC_PAYMENT_METHODS as readonly string[]).includes(body.paymentMethod);
      if (electronic && !paymentReference) throw new ValidationError("A payment reference is required for this payment method");
      if (electronic) {
        const [duplicate] = await tx`
          select sale_number from pharmacy_sales
           where tenant_id = ${tenantId} and payment_method = ${body.paymentMethod} and status = 'completed'
             and lower(btrim(payment_reference)) = lower(${paymentReference})
        `;
        if (duplicate) throw new ConflictError(`Payment reference ${paymentReference} was already used for sale ${String(duplicate.saleNumber)}`);
      }

      const saleNumber = await nextSaleNumber(tx, tenantId);
      await tx`
        insert into pharmacy_sales (id, tenant_id, location_id, sale_number, patient_id, prescription_id, cashier_id, currency,
          payment_method, payment_reference, idempotency_key, price_basis, price_list_id, price_list_name)
        values (${saleId}, ${tenantId}, ${body.locationId}, ${saleNumber}, ${body.patientId ?? null},
          ${prescription?.id ?? null}, ${auth.user.id}, ${body.currency}, ${body.paymentMethod},
          ${paymentReference}, ${key}, ${priceList.basis}, ${priceList.id}, ${priceList.name})
      `;

      let subtotal = 0;
      let taxTotal = 0;

      for (const line of body.lines) {
        const item = await requireRows(await tx`
          select id, name, base_unit, selling_price::float8 as selling_price, tax_rate::float8 as tax_rate,
                 unit_cost::float8 as unit_cost, prescription_only, lot_tracked, expiry_tracked, status
            from inventory_items where id = ${line.itemId} and tenant_id = ${tenantId}
        `, "A product on this sale was not found");
        if (String(item.status) !== "active") throw new ValidationError(`${item.name} is not available for sale`);
        // Selling to a known patient never goes into a recorded allergy. Only a prescriber can accept
        // that risk, by documenting an override on the prescription this item is sold against.
        if (body.patientId) {
          const conflicts = allergyConflicts(await activeAllergyNames(tx, body.patientId), String(item.name));
          if (conflicts.length) {
            const onPrescription = prescription?.items.some((candidate) => candidate.itemId === line.itemId) ?? false;
            const [override] = prescription && onPrescription
              ? await tx`select allergy_override_reason from pharmacy_prescriptions where id = ${prescription.id} and tenant_id = ${tenantId}`
              : [];
            if (!override?.allergyOverrideReason) throw new AllergyConflictError(String(item.name), conflicts, "supply");
          }
        }

        let prescriptionItemId: string | null = null;
        if (Boolean(item.prescriptionOnly)) {
          requireAnyRole(c, ["pharmacist", "facility_admin", "owner"], `${item.name} is prescription-only and must be dispensed by a pharmacist`);
          if (!prescription) throw new ValidationError(`${item.name} requires a valid prescription`);
          if (!body.patientId) throw new ValidationError("A patient is required for a prescription sale");
          const match = prescription.items.find((candidate) =>
            candidate.itemId === line.itemId && (!line.prescriptionItemId || candidate.id === line.prescriptionItemId));
          if (!match) throw new ValidationError(`${item.name} is not on the linked prescription`);
          const allowed = match.quantity * (match.repeatsAllowed + 1);
          const remaining = allowed - match.dispensedQuantity;
          if (line.quantity - remaining > 0.00005) {
            throw new ConflictError(`${item.name}: only ${Math.max(remaining, 0)} remain on this prescription`);
          }
          prescriptionItemId = match.id;
          await tx`
            update pharmacy_prescription_items
               set dispensed_quantity = dispensed_quantity + ${line.quantity}
             where id = ${match.id} and tenant_id = ${tenantId}
          `;
        }
        const resolved = prices.get(line.itemId);
        const listPrice = resolved?.unitPrice ?? null;
        let unitPrice: number;
        let priceSource: string;
        let overrideReason: string | null = null;
        if (line.unitPrice !== undefined && (listPrice === null || Math.abs(line.unitPrice - listPrice) > 0.00005)) {
          requireAnyRole(c, PRICE_OVERRIDE_ROLES, `Only a manager may change the price of ${item.name}`);
          if (!line.priceOverrideReason) throw new ValidationError(`Give a reason for changing the price of ${item.name}`);
          if (!(line.unitPrice > 0)) throw new ValidationError(`${item.name}: a changed price must be above zero; use a discount instead`);
          unitPrice = line.unitPrice;
          priceSource = "override";
          overrideReason = line.priceOverrideReason;
        } else if (listPrice === null) {
          throw new ValidationError(`${item.name} cannot be sold: ${resolved?.missingReason ?? "no selling price"}.`);
        } else {
          unitPrice = listPrice;
          priceSource = resolved!.source!;
        }
        const lineBase = money(unitPrice * line.quantity - line.discount);
        if (lineBase < 0) throw new ValidationError(`The discount for ${item.name} exceeds its price`);
        const lineTax = money(lineBase * Number(item.taxRate) / 100);
        const lineTotal = money(lineBase + lineTax);
        subtotal = money(subtotal + lineBase);
        taxTotal = money(taxTotal + lineTax);

        const lineId = crypto.randomUUID();
        await tx`
          insert into pharmacy_sale_lines (id, tenant_id, sale_id, item_id, prescription_item_id, description,
            quantity, unit_price, discount, tax, line_total, price_source, price_list_id, list_unit_price, catalogue_code,
            price_override_reason, price_override_by)
          values (${lineId}, ${tenantId}, ${saleId}, ${line.itemId}, ${prescriptionItemId}, ${item.name},
            ${line.quantity}, ${unitPrice}, ${line.discount}, ${lineTax}, ${lineTotal}, ${priceSource}, ${priceList.id},
            ${listPrice}, ${resolved?.catalogueCode ?? null}, ${overrideReason}, ${overrideReason ? auth.user.id : null})
        `;

        // Lot-tracked products are allocated FEFO from available, unexpired lots. Products without
        // lot tracking are sold from the location's untracked balance.
        const allocations = Boolean(item.lotTracked)
          ? await tx`
              select b.id, b.lot_id, lt.expires_on, (b.on_hand - b.reserved - b.quarantined)::float8 as available
                from inventory_balances b
                join inventory_lots lt on lt.id = b.lot_id
               where b.tenant_id = ${tenantId} and b.location_id = ${body.locationId} and b.item_id = ${line.itemId}
                 and (b.on_hand - b.reserved - b.quarantined) > 0
                 and lt.status = 'available'
                 and (lt.expires_on is null or lt.expires_on >= current_date)
               order by lt.expires_on asc nulls last, b.updated_at asc
               for update of b
            `
          : await tx`
              select b.id, b.lot_id, null::date as expires_on, (b.on_hand - b.reserved - b.quarantined)::float8 as available
                from inventory_balances b
               where b.tenant_id = ${tenantId} and b.location_id = ${body.locationId} and b.item_id = ${line.itemId}
                 and b.lot_id is null and (b.on_hand - b.reserved - b.quarantined) > 0
               order by b.updated_at asc
               for update of b
            `;
        let remaining = line.quantity;
        for (const allocation of allocations) {
          if (remaining <= 0.00005) break;
          const take = Math.min(remaining, Number(allocation.available));
          if (take <= 0.00005) continue;
          const lotId = allocation.lotId ? String(allocation.lotId) : null;
          await postMovement(tx, tenantId, auth.user.id, {
            itemId: line.itemId,
            lotId,
            sourceLocationId: body.locationId,
            quantity: take,
            unit: String(item.baseUnit),
            movementType: "issue",
            reason: `Pharmacy sale ${saleNumber}`,
            referenceType: "pharmacy-sale",
            referenceId: saleNumber,
          });
          await tx`
            insert into pharmacy_sale_allocations (id, tenant_id, sale_line_id, lot_id, quantity, expires_on, unit_cost)
            values (${crypto.randomUUID()}, ${tenantId}, ${lineId}, ${lotId}, ${take},
              ${allocation.expiresOn ?? null}, ${Number(item.unitCost)})
          `;
          remaining = Math.round((remaining - take) * 10000) / 10000;
        }
        if (remaining > 0.00005) {
          throw new ConflictError(`Insufficient available stock for ${item.name}`, { requested: line.quantity, shortfall: remaining });
        }
      }

      const saleDiscount = money(body.discount);
      if (saleDiscount > subtotal + taxTotal) throw new ValidationError("The sale discount exceeds the sale total");
      const total = money(subtotal + taxTotal - saleDiscount);

      // A sale is recorded as paid only on evidence: cash counted against the total, or an
      // electronic payment the operator confirmed with its reference.
      let amountTendered: number | null = null;
      let change: number | null = null;
      if (body.paymentMethod === "cash") {
        if (body.amountTendered !== undefined) {
          amountTendered = money(body.amountTendered);
          if (amountTendered + 0.00005 < total) {
            throw new ValidationError(`Cash received (${amountTendered}) is less than the total (${total})`);
          }
          change = money(amountTendered - total);
        } else if (body.priceBasis) {
          throw new ValidationError("Enter the cash received");
        }
      } else if (body.paymentConfirmed !== true) {
        throw new ValidationError("Confirm that the payment was received before completing the sale");
      }
      await tx`
        update pharmacy_sales set subtotal = ${subtotal}, tax = ${taxTotal}, discount = ${saleDiscount}, total = ${total},
          amount_tendered = ${amountTendered}, change_given = ${change},
          payment_confirmed_by = ${body.paymentMethod === "cash" ? null : auth.user.id},
          payment_confirmed_at = ${body.paymentMethod === "cash" ? null : new Date()},
          updated_at = now()
         where id = ${saleId} and tenant_id = ${tenantId}
      `;
      if (universal) {
        canonical = await invoicePosSale(tx, { tenantId, saleId, saleNumber, patientId: body.patientId!, currency: body.currency, total,
          paymentMethod: body.paymentMethod, paymentReference, cashierId: auth.user.id, amountTendered, change });
      }

      if (prescription) {
        const remainingItems = await tx`
          select count(*)::int as n from pharmacy_prescription_items
           where prescription_id = ${prescription.id} and dispensed_quantity < quantity * (repeats_allowed + 1)
        `;
        const nextStatus = Number(remainingItems[0]?.n ?? 0) === 0 ? "dispensed" : "partially-dispensed";
        await tx`
          update pharmacy_prescriptions set status = ${nextStatus}, version = version + 1, updated_at = now()
           where id = ${prescription.id} and tenant_id = ${tenantId}
        `;
      }

      await writeAudit(tx, c.get("deps").config, requestAudit(c, "pharmacy.sale.complete", {
        subjectPatientId: body.patientId ?? null, resourceType: "PharmacySale", resourceId: saleId,
        metadata: {
          saleNumber, locationId: body.locationId, lines: body.lines.length, total,
          paymentMethod: body.paymentMethod, prescriptionId: prescription?.id ?? null,
          priceBasis: priceList.basis, priceListId: priceList.id, amountTendered, change,
          overrides: body.lines.filter((line) => line.priceOverrideReason).length,
        },
      }));
      await writeOutbox(tx, {
        tenantId, eventType: "pharmacy.sale.completed", aggregateId: saleId,
        payload: { saleNumber, patientId: body.patientId ?? null, total },
      });
      return {
        saleNumber, total, subtotal, tax: taxTotal, discount: saleDiscount, locationName: location.name, invoice: canonical,
        amountTendered, change, priceListName: priceList.name, paymentMethod: body.paymentMethod, paymentReference,
      };
    });
    return c.json({ ok: true, sale: { id: saleId, ...result, status: "completed" } }, 201);
  } catch (error) {
    if (error instanceof DispensingBlockedError) {
      // The refused sale rolled back; the audit record is written separately so it survives.
      await withStaffActor(c, async (tx) => {
        await writeAudit(tx, c.get("deps").config, requestAudit(c, "pharmacy.dispense.blocked", {
          subjectPatientId: body.patientId ?? null,
          resourceType: "PharmacySale",
          resourceId: saleId,
          metadata: {
            locationId: body.locationId,
            licence: policy.licence?.identifier ?? null,
            denials: error.denials,
          },
        }));
      });
    }
    const violated = uniqueViolation(error);
    if (violated === "pharmacy_sales_idempotency") {
      const raced = await replay();
      if (raced) return raced;
    }
    if (violated === "pharmacy_sales_payment_reference_unique") {
      throw new ConflictError("This payment reference was already used for another sale");
    }
    throw error;
  }
});

pharmacyPosRoutes.post("/pharmacy/sales/:id/void", async (c) => {
  requireStaff(c);
  requireAnyRole(c, VOID_ROLES, "Only a pharmacist or owner may void a completed sale");
  const auth = c.get("auth")!;
  const tenantId = auth.activeTenant!.id;
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, pharmacySaleVoidSchema);
  await withStaffActor(c, async (tx) => {
    const sale = await requireRows(await tx`
      select id, sale_number, location_id, status, patient_id, invoice_id from pharmacy_sales
       where id = ${id} and tenant_id = ${tenantId} for update
    `, "Sale not found");
    if (String(sale.status) === "voided") throw new ConflictError("This sale has already been voided");
    const [returned] = await tx`select 1 from pharmacy_sale_returns where sale_id = ${id} and tenant_id = ${tenantId} limit 1`;
    if (returned) throw new ConflictError("Part of this sale was already returned. Return the remaining items instead of voiding the sale.");
    if (sale.invoiceId) await voidPosInvoice(tx, tenantId, String(sale.invoiceId), auth.user.id, `Sale ${sale.saleNumber} voided: ${body.reason}`);
    const allocations = await tx`
      select a.lot_id, a.quantity, i.id as item_id, i.base_unit
        from pharmacy_sale_allocations a
        join pharmacy_sale_lines l on l.id = a.sale_line_id
        join inventory_items i on i.id = l.item_id
       where l.sale_id = ${id} and a.tenant_id = ${tenantId}
    `;
    for (const allocation of allocations) {
      await postMovement(tx, tenantId, auth.user.id, {
        itemId: String(allocation.itemId),
        lotId: allocation.lotId ? String(allocation.lotId) : null,
        destinationLocationId: String(sale.locationId),
        quantity: Number(allocation.quantity),
        unit: String(allocation.baseUnit),
        movementType: "return",
        reason: `Void sale ${sale.saleNumber}: ${body.reason}`,
        referenceType: "pharmacy-sale-void",
        referenceId: String(sale.saleNumber),
        allowIneligible: true,
      });
    }
    const dispensed = await tx`
      select l.prescription_item_id, l.quantity, s.prescription_id
        from pharmacy_sale_lines l join pharmacy_sales s on s.id = l.sale_id
       where l.sale_id = ${id} and l.tenant_id = ${tenantId} and l.prescription_item_id is not null
    `;
    const prescriptionIds = new Set<string>();
    for (const line of dispensed) {
      await tx`
        update pharmacy_prescription_items
           set dispensed_quantity = greatest(dispensed_quantity - ${Number(line.quantity)}, 0)
         where id = ${String(line.prescriptionItemId)} and tenant_id = ${tenantId}
      `;
      if (line.prescriptionId) prescriptionIds.add(String(line.prescriptionId));
    }
    for (const prescriptionId of prescriptionIds) {
      const [totals] = await tx`
        select (count(*) filter (where dispensed_quantity < quantity * (repeats_allowed + 1)))::int as outstanding,
               coalesce(sum(dispensed_quantity), 0)::float8 as dispensed
          from pharmacy_prescription_items where prescription_id = ${prescriptionId}
      `;
      const nextStatus = Number(totals?.outstanding ?? 0) === 0 ? "dispensed" : Number(totals?.dispensed ?? 0) > 0 ? "partially-dispensed" : "issued";
      await tx`
        update pharmacy_prescriptions set status = ${nextStatus}, version = version + 1, updated_at = now()
         where id = ${prescriptionId} and tenant_id = ${tenantId}
           and status in ('dispensed','partially-dispensed')
      `;
    }
    await tx`
      update pharmacy_sales set status = 'voided', voided_by = ${auth.user.id}, voided_at = now(),
        void_reason = ${body.reason}, updated_at = now()
       where id = ${id} and tenant_id = ${tenantId}
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "pharmacy.sale.void", {
      subjectPatientId: sale.patientId ? String(sale.patientId) : null, resourceType: "PharmacySale", resourceId: id,
      metadata: { saleNumber: sale.saleNumber, reason: body.reason, allocations: allocations.length },
    }));
    await writeOutbox(tx, { tenantId, eventType: "pharmacy.sale.voided", aggregateId: id, payload: { saleNumber: sale.saleNumber } });
  });
  return c.json({ ok: true });
});

pharmacyPosRoutes.get("/pharmacy/sales", async (c) => {
  requireStaff(c);
  requireAnyRole(c, [...POS_ROLES, "auditor"], "Sales access is not permitted for this role");
  const auth = c.get("auth")!;
  const ownOnly = await ownSalesScope(c);
  const q = c.req.query("q")?.trim().toLowerCase() || null;
  const cashierId = ownOnly ?? optionalUuid(c.req.query("cashierId"), "cashierId");
  const locationId = optionalUuid(c.req.query("locationId"), "locationId");
  const paymentMethod = c.req.query("paymentMethod") || null;
  const patientId = optionalUuid(c.req.query("patientId"), "patientId");
  const statusParam = c.req.query("status");
  const status = statusParam && statusParam !== "all" ? statusParam : undefined;
  const from = optionalDate(c.req.query("from"), "from");
  const to = optionalDate(c.req.query("to"), "to");
  const sales = await withStaffActor(c, async (tx) => tx`
    select s.id, s.sale_number, s.status, s.currency, s.subtotal::float8 as subtotal, s.discount::float8 as discount,
           s.tax::float8 as tax, s.total::float8 as total, s.payment_method, s.payment_reference, s.created_at,
           s.voided_at, s.void_reason, p.id as patient_id, p.public_id, p.patient_number, p.given_name, p.family_name,
           u.display_name as cashier_name, l.name as location_name, s.cashier_id, s.location_id, s.price_list_name,
           (select count(*)::int from pharmacy_sale_lines line where line.sale_id = s.id) as line_count,
           (select coalesce(sum(r.refund_amount), 0)::float8 from pharmacy_sale_returns r where r.sale_id = s.id) as refunded
      from pharmacy_sales s
      left join patients p on p.id = s.patient_id
      join users u on u.id = s.cashier_id
      join inventory_locations l on l.id = s.location_id
     where s.tenant_id = ${auth.activeTenant!.id}
       ${patientId ? tx`and s.patient_id = ${patientId}` : tx``}
       ${status ? tx`and s.status = ${status}` : tx``}
       ${cashierId ? tx`and s.cashier_id = ${cashierId}` : tx``}
       ${locationId ? tx`and s.location_id = ${locationId}` : tx``}
       ${paymentMethod ? tx`and s.payment_method = ${paymentMethod}` : tx``}
       ${q ? tx`and (lower(s.sale_number) like ${`%${q}%`} or exists (
         select 1 from pharmacy_sale_lines sl join inventory_items si on si.id = sl.item_id
          where sl.sale_id = s.id and (lower(sl.description) like ${`%${q}%`} or lower(si.item_code) like ${`%${q}%`}
            or lower(coalesce(si.barcode, '')) = ${q})))` : tx``}
       ${from ? tx`and s.created_at >= ${from}::date` : tx``}
       ${to ? tx`and s.created_at < (${to}::date + interval '1 day')` : tx``}
     order by s.created_at desc limit 200
  `);
  return c.json({ sales, ownSalesOnly: ownOnly !== null });
});

type SaleTx = Parameters<Parameters<typeof withStaffActor>[1]>[0];

/** A sale with its lines, lot allocations and returns. An operator limited to their own sales gets "not found" for anyone else's. */
async function loadSaleDetail(tx: SaleTx, tenantId: string, id: string, ownOnly: string | null) {
  const rows = await tx`
    select s.*, p.public_id, p.patient_number, p.given_name, p.family_name, u.display_name as cashier_name, l.name as location_name
      from pharmacy_sales s left join patients p on p.id = s.patient_id
      join users u on u.id = s.cashier_id join inventory_locations l on l.id = s.location_id
     where s.id = ${id} and s.tenant_id = ${tenantId}
       ${ownOnly ? tx`and s.cashier_id = ${ownOnly}` : tx``}
  `;
  // The sale row is returned as stored, with every column; callers read the fields they need.
  const loaded = (await requireRows(rows, "Sale not found")) as Record<string, any>;
  const lines = await tx`
    select l.*, l.quantity::float8 as quantity, l.unit_price::float8 as unit_price, l.discount::float8 as discount,
           l.tax::float8 as tax, l.line_total::float8 as line_total, l.list_unit_price::float8 as list_unit_price,
           i.item_code, i.base_unit, i.prescription_only,
           coalesce((select sum(rl.quantity) from pharmacy_sale_return_lines rl where rl.sale_line_id = l.id), 0)::float8 as returned_quantity,
           (select json_agg(json_build_object('id', a.id, 'lotId', a.lot_id, 'lotNumber', lt.lot_number,
              'quantity', a.quantity::float8, 'expiresOn', a.expires_on, 'unitCost', a.unit_cost::float8)
              order by lt.expires_on asc nulls last)
              from pharmacy_sale_allocations a left join inventory_lots lt on lt.id = a.lot_id
             where a.sale_line_id = l.id) as allocations
      from pharmacy_sale_lines l join inventory_items i on i.id = l.item_id
     where l.sale_id = ${id} and l.tenant_id = ${tenantId} order by l.created_at, l.id
  `;
  const returns = await tx`
    select r.id, r.return_number, r.reason, r.refund_method, r.refund_reference, r.refund_amount::float8 as refund_amount,
           r.currency, r.created_at, u.display_name as created_by_name,
           (select json_agg(json_build_object('saleLineId', rl.sale_line_id, 'lotId', rl.lot_id, 'quantity', rl.quantity::float8,
              'condition', rl.condition, 'restocked', rl.restocked, 'refundAmount', rl.refund_amount::float8))
              from pharmacy_sale_return_lines rl where rl.return_id = r.id) as lines
      from pharmacy_sale_returns r join users u on u.id = r.created_by
     where r.sale_id = ${id} and r.tenant_id = ${tenantId} order by r.created_at
  `;
  return Object.assign(loaded, { lines, returns });
}

pharmacyPosRoutes.get("/pharmacy/sales/:id", async (c) => {
  requireStaff(c);
  requireAnyRole(c, [...POS_ROLES, "auditor"], "Sales access is not permitted for this role");
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const ownOnly = await ownSalesScope(c);
  const sale = await withStaffActor(c, async (tx) => loadSaleDetail(tx, auth.activeTenant!.id, id, ownOnly));
  return c.json({ sale });
});

/** Everything a printed or downloaded receipt shows, including the facility's own name, address, contacts and licence. */
pharmacyPosRoutes.get("/pharmacy/sales/:id/receipt", async (c) => {
  requireStaff(c);
  requireAnyRole(c, [...POS_ROLES, "auditor"], "Sales access is not permitted for this role");
  const auth = c.get("auth")!;
  const tenantId = auth.activeTenant!.id;
  const id = uuidSchema.parse(c.req.param("id"));
  const ownOnly = await ownSalesScope(c);
  const policy = await facilityDispensingPolicy(c);
  const receipt = await withStaffActor(c, async (tx) => {
    const sale = await loadSaleDetail(tx, tenantId, id, ownOnly);
    const [facility] = await tx`select name, address, city, district, phone, email from tenants where id = ${tenantId}`;
    const [payment] = sale.invoiceId
      ? await tx`select receipt_number, reference from payments where invoice_id = ${sale.invoiceId} and tenant_id = ${tenantId} order by received_at nulls last limit 1`
      : [];
    return {
      facility: {
        name: String(facility?.name ?? ""),
        address: [facility?.address, facility?.city, facility?.district].filter(Boolean).join(", ") || null,
        phone: facility?.phone ?? null,
        email: facility?.email ?? null,
        licence: policy.licence?.identifier ?? null,
        experience: policy.experience,
      },
      receiptNumber: payment?.receiptNumber ?? sale.saleNumber,
      sale,
    };
  });
  await withStaffActor(c, async (tx) => {
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "pharmacy.sale.receipt", {
      subjectPatientId: receipt.sale.patientId ? String(receipt.sale.patientId) : null,
      resourceType: "PharmacySale", resourceId: id, metadata: { saleNumber: receipt.sale.saleNumber },
    }));
  });
  return c.json({ receipt });
});

async function nextReturnNumber(tx: SaleTx, tenantId: string): Promise<string> {
  const year = new Date().getUTCFullYear();
  await tx`select pg_advisory_xact_lock(hashtext(${`pharmacy:return:${tenantId}:${year}`}))`;
  const [row] = await tx`select count(*)::int as n from pharmacy_sale_returns where tenant_id = ${tenantId} and return_number like ${`RET-${year}-%`}`;
  return `RET-${year}-${String(Number(row?.n ?? 0) + 1).padStart(5, "0")}`;
}

/**
 * Returns part or all of a completed sale against its original receipt. Quantities are limited to what
 * was sold less what was already returned, batch by batch. Only resaleable goods from a lot that is
 * still available and in date go back on the shelf; damaged or expired returns are recorded without
 * restocking. The sale, its lines and allocations are never changed. For an invoiced sale the money is
 * refunded in Finance against the original payment, which keeps finance's own controls.
 */
pharmacyPosRoutes.post("/pharmacy/sales/:id/returns", async (c) => {
  requireStaff(c);
  requireAnyRole(c, RETURN_ROLES, "Only a pharmacist, manager or owner may accept a return");
  const auth = c.get("auth")!;
  const tenantId = auth.activeTenant!.id;
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, pharmacySaleReturnSchema);
  const key = idempotencyKey(c);
  const findExisting = async () => {
    if (!key) return null;
    const [existing] = await withStaffActor(c, async (tx) => tx`
      select id, return_number, refund_amount::float8 as refund_amount from pharmacy_sale_returns
       where tenant_id = ${tenantId} and idempotency_key = ${key}
    `);
    return existing ?? null;
  };
  const prior = await findExisting();
  if (prior) return c.json({ ok: true, return: prior, replayed: true }, 200);
  const returnId = crypto.randomUUID();
  try {
    const result = await withStaffActor(c, async (tx) => {
      const sale = await requireRows(await tx`
        select id, sale_number, location_id, status, currency, total::float8 as total, discount::float8 as discount,
               patient_id, prescription_id, invoice_id
          from pharmacy_sales where id = ${id} and tenant_id = ${tenantId} for update
      `, "Sale not found");
      if (String(sale.status) !== "completed") throw new ConflictError("Only a completed sale can take a return");
      if (sale.invoiceId && body.refundMethod !== "none") {
        throw new ValidationError("This sale was invoiced: record the return with refund method 'none' and refund the payment in Finance");
      }
      if (["mobile-money", "bank-transfer", "card"].includes(body.refundMethod) && !body.refundReference) {
        throw new ValidationError("A refund reference is required for this refund method");
      }
      const saleLines = await tx`
        select id, item_id, description, quantity::float8 as quantity, line_total::float8 as line_total, prescription_item_id
          from pharmacy_sale_lines where sale_id = ${id} and tenant_id = ${tenantId}
      `;
      const grossLines = saleLines.reduce((sum, line) => sum + Number(line.lineTotal), 0);
      const [refundedRow] = await tx`select coalesce(sum(refund_amount), 0)::float8 as total from pharmacy_sale_returns where sale_id = ${id}`;
      let refundable = money(Number(sale.total) - Number(refundedRow?.total ?? 0));
      const returnNumber = await nextReturnNumber(tx, tenantId);
      // Returns are append-only: every row is computed first, then the return and its lines are written once.
      const returnLines: Array<{ saleLineId: string; allocationId: string; lotId: string | null; quantity: number; restock: boolean; refund: number }> = [];
      let refundTotal = 0;
      let restockedQuantity = 0;
      const seen = new Set<string>();
      for (const requested of body.lines) {
        if (seen.has(requested.saleLineId)) throw new ValidationError("Each sale line may appear once in a return");
        seen.add(requested.saleLineId);
        const line = saleLines.find((candidate) => String(candidate.id) === requested.saleLineId);
        if (!line) throw new ValidationError("A returned line is not part of this sale");
        const allocations = await tx`
          select a.id, a.lot_id, a.quantity::float8 as quantity, i.base_unit, i.lot_tracked,
                 lt.status as lot_status, (lt.expires_on is not null and lt.expires_on < current_date) as lot_expired,
                 coalesce((select sum(rl.quantity) from pharmacy_sale_return_lines rl where rl.allocation_id = a.id), 0)::float8 as returned
            from pharmacy_sale_allocations a
            join inventory_items i on i.id = ${String(line.itemId)}
            left join inventory_lots lt on lt.id = a.lot_id
           where a.sale_line_id = ${requested.saleLineId} and a.tenant_id = ${tenantId}
           order by lt.expires_on desc nulls first, a.created_at desc
        `;
        const available = allocations.reduce((sum, allocation) => sum + Number(allocation.quantity) - Number(allocation.returned), 0);
        if (requested.quantity - available > 0.00005) {
          throw new ConflictError(`${line.description}: only ${Math.max(available, 0)} can still be returned`);
        }
        // The line's share of a sale-level discount is refunded in proportion, never more than was paid.
        const lineNet = Number(line.lineTotal) - (grossLines > 0 ? Number(line.lineTotal) / grossLines * Number(sale.discount) : 0);
        let remaining = requested.quantity;
        for (const allocation of allocations) {
          if (remaining <= 0.00005) break;
          const take = Math.min(remaining, Number(allocation.quantity) - Number(allocation.returned));
          if (take <= 0.00005) continue;
          const lotId = allocation.lotId ? String(allocation.lotId) : null;
          const lotUsable = !lotId || (String(allocation.lotStatus) === "available" && !allocation.lotExpired);
          const restock = requested.condition === "resaleable" && lotUsable;
          if (restock) {
            await postMovement(tx, tenantId, auth.user.id, {
              itemId: String(line.itemId), lotId, destinationLocationId: String(sale.locationId), quantity: take,
              unit: String(allocation.baseUnit), movementType: "return",
              reason: `Return ${returnNumber} on sale ${sale.saleNumber}: ${body.reason}`,
              referenceType: "pharmacy-sale-return", referenceId: returnNumber,
            });
            restockedQuantity += take;
          }
          const lineRefund = Math.min(refundable, money(lineNet * take / Number(line.quantity)));
          refundable = money(refundable - lineRefund);
          refundTotal = money(refundTotal + lineRefund);
          returnLines.push({ saleLineId: requested.saleLineId, allocationId: String(allocation.id), lotId, quantity: take, restock, refund: lineRefund });
          remaining = Math.round((remaining - take) * 10000) / 10000;
        }
        if (line.prescriptionItemId) {
          await tx`
            update pharmacy_prescription_items set dispensed_quantity = greatest(dispensed_quantity - ${requested.quantity}, 0)
             where id = ${String(line.prescriptionItemId)} and tenant_id = ${tenantId}
          `;
        }
      }
      if (sale.prescriptionId) {
        const [totals] = await tx`
          select (count(*) filter (where dispensed_quantity < quantity * (repeats_allowed + 1)))::int as outstanding,
                 coalesce(sum(dispensed_quantity), 0)::float8 as dispensed
            from pharmacy_prescription_items where prescription_id = ${String(sale.prescriptionId)}
        `;
        const nextStatus = Number(totals?.outstanding ?? 0) === 0 ? "dispensed" : Number(totals?.dispensed ?? 0) > 0 ? "partially-dispensed" : "issued";
        await tx`
          update pharmacy_prescriptions set status = ${nextStatus}, version = version + 1, updated_at = now()
           where id = ${String(sale.prescriptionId)} and tenant_id = ${tenantId} and status in ('dispensed','partially-dispensed')
        `;
      }
      // With no refund (an exchange, or an invoiced sale refunded in Finance) the amount owed is still recorded per line.
      await tx`
        insert into pharmacy_sale_returns (id, tenant_id, sale_id, return_number, reason, refund_method, refund_reference,
          refund_amount, currency, idempotency_key, created_by)
        values (${returnId}, ${tenantId}, ${id}, ${returnNumber}, ${body.reason}, ${body.refundMethod},
          ${body.refundReference || null}, ${body.refundMethod === "none" ? 0 : refundTotal}, ${sale.currency}, ${key}, ${auth.user.id})
      `;
      for (const row of returnLines) {
        const requested = body.lines.find((line) => line.saleLineId === row.saleLineId)!;
        await tx`
          insert into pharmacy_sale_return_lines (id, tenant_id, return_id, sale_line_id, allocation_id, lot_id, quantity,
            condition, restocked, refund_amount)
          values (${crypto.randomUUID()}, ${tenantId}, ${returnId}, ${row.saleLineId}, ${row.allocationId}, ${row.lotId},
            ${row.quantity}, ${requested.condition}, ${row.restock}, ${row.refund})
        `;
      }
      const [payment] = sale.invoiceId
        ? await tx`select id from payments where invoice_id = ${String(sale.invoiceId)} and tenant_id = ${tenantId} and reversed_at is null limit 1`
        : [];
      await writeAudit(tx, c.get("deps").config, requestAudit(c, "pharmacy.sale.return", {
        subjectPatientId: sale.patientId ? String(sale.patientId) : null, resourceType: "PharmacySaleReturn", resourceId: returnId,
        metadata: { saleId: id, saleNumber: sale.saleNumber, returnNumber, reason: body.reason, refundMethod: body.refundMethod,
          refundAmount: refundTotal, restockedQuantity, lines: body.lines.length },
      }));
      await writeOutbox(tx, { tenantId, eventType: "pharmacy.sale.returned", aggregateId: id, payload: { saleNumber: sale.saleNumber, returnNumber, refundAmount: refundTotal } });
      return {
        id: returnId, returnNumber, refundAmount: body.refundMethod === "none" ? 0 : refundTotal, amountDue: refundTotal,
        restockedQuantity, financeRefundPaymentId: payment ? String(payment.id) : null,
      };
    });
    return c.json({ ok: true, return: result }, 201);
  } catch (error) {
    if (uniqueViolation(error) === "pharmacy_sale_returns_idempotency") {
      const raced = await findExisting();
      if (raced) return c.json({ ok: true, return: raced, replayed: true }, 200);
    }
    throw error;
  }
});

pharmacyPosRoutes.get("/pharmacy/sales/:id/returns", async (c) => {
  requireStaff(c);
  requireAnyRole(c, [...POS_ROLES, "auditor"], "Sales access is not permitted for this role");
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const ownOnly = await ownSalesScope(c);
  const returns = await withStaffActor(c, async (tx) => (await loadSaleDetail(tx, auth.activeTenant!.id, id, ownOnly)).returns);
  return c.json({ returns });
});

// ---------------------------------------------------------------- reports

pharmacyPosRoutes.get("/pharmacy/reports/sales", async (c) => {
  requireStaff(c);
  requireAnyRole(c, REPORT_ROLES, "Sales reporting is not permitted for this role");
  const auth = c.get("auth")!;
  const tenantId = auth.activeTenant!.id;
  const from = optionalDate(c.req.query("from"), "from");
  const to = optionalDate(c.req.query("to"), "to");
  const locationId = optionalUuid(c.req.query("locationId"), "locationId");
  const ownOnly = await ownSalesScope(c);
  const cashierId = ownOnly ?? optionalUuid(c.req.query("cashierId"), "cashierId");
  const data = await withStaffActor(c, async (tx) => {
    // Completed sales in the period; every breakdown below starts from this set.
    const scope = tx`
      s.tenant_id = ${tenantId} and s.status = 'completed'
      ${from ? tx`and s.created_at >= ${from}::date` : tx``}
      ${to ? tx`and s.created_at < (${to}::date + interval '1 day')` : tx``}
      ${locationId ? tx`and s.location_id = ${locationId}` : tx``}
      ${cashierId ? tx`and s.cashier_id = ${cashierId}` : tx``}
    `;
    const summary = await tx`
      select date_trunc('day', s.created_at)::date as day,
             count(*)::int as sales,
             coalesce(sum(s.total), 0)::float8 as revenue,
             coalesce(sum(s.tax), 0)::float8 as tax,
             coalesce(sum(s.discount), 0)::float8 as discount
        from pharmacy_sales s
       where ${scope}
       group by day order by day
    `;
    const [totals] = await tx`
      select count(*)::int as sales,
             coalesce(sum(s.total), 0)::float8 as net_sales,
             coalesce(sum(s.tax), 0)::float8 as tax,
             coalesce(sum(s.discount), 0)::float8 as sale_discounts,
             coalesce(sum((select sum(l.discount) from pharmacy_sale_lines l where l.sale_id = s.id)), 0)::float8 as line_discounts,
             coalesce(sum((select sum(l.unit_price * l.quantity + l.tax) from pharmacy_sale_lines l where l.sale_id = s.id)), 0)::float8 as gross_sales,
             coalesce(sum((select sum(r.refund_amount) from pharmacy_sale_returns r where r.sale_id = s.id)), 0)::float8 as returns
        from pharmacy_sales s
       where ${scope}
    `;
    const byOperator = await tx`
      select s.cashier_id, u.display_name as name, count(*)::int as sales, coalesce(sum(s.total), 0)::float8 as revenue
        from pharmacy_sales s join users u on u.id = s.cashier_id
       where ${scope} group by s.cashier_id, u.display_name order by revenue desc
    `;
    const byLocation = await tx`
      select s.location_id, l.name, count(*)::int as sales, coalesce(sum(s.total), 0)::float8 as revenue
        from pharmacy_sales s join inventory_locations l on l.id = s.location_id
       where ${scope} group by s.location_id, l.name order by revenue desc
    `;
    const byPaymentMethod = await tx`
      select s.payment_method, count(*)::int as sales, coalesce(sum(s.total), 0)::float8 as revenue
        from pharmacy_sales s where ${scope} group by s.payment_method order by revenue desc
    `;
    const byCategory = await tx`
      select coalesce(i.category, 'Uncategorised') as category, coalesce(sum(l.quantity), 0)::float8 as quantity,
             coalesce(sum(l.line_total), 0)::float8 as revenue
        from pharmacy_sale_lines l join pharmacy_sales s on s.id = l.sale_id join inventory_items i on i.id = l.item_id
       where ${scope} group by 1 order by revenue desc
    `;
    // Margin is reported only for products whose every allocation carries a purchase cost.
    const items = await tx`
      select i.id as item_id, i.item_code, i.name, i.category,
             coalesce(sum(l.quantity), 0)::float8 as quantity,
             coalesce(sum(l.line_total), 0)::float8 as revenue,
             coalesce(sum(a.cost), 0)::float8 as cost,
             bool_and(coalesce(a.cost_known, false)) as cost_reliable,
             coalesce(sum(l.line_total) - sum(a.cost), 0)::float8 as margin
        from pharmacy_sale_lines l
        join pharmacy_sales s on s.id = l.sale_id
        join inventory_items i on i.id = l.item_id
        left join (
          select sale_line_id, sum(quantity * unit_cost) as cost, bool_and(unit_cost > 0) as cost_known
            from pharmacy_sale_allocations group by sale_line_id
        ) a on a.sale_line_id = l.id
       where ${scope}
       group by i.id, i.item_code, i.name, i.category
       order by revenue desc
    `;
    const returns = await tx`
      select r.return_number, s.sale_number, r.reason, r.refund_method, r.refund_amount::float8 as refund_amount, r.created_at,
             u.display_name as created_by_name
        from pharmacy_sale_returns r join pharmacy_sales s on s.id = r.sale_id join users u on u.id = r.created_by
       where r.tenant_id = ${tenantId}
         ${from ? tx`and r.created_at >= ${from}::date` : tx``}
         ${to ? tx`and r.created_at < (${to}::date + interval '1 day')` : tx``}
         ${locationId ? tx`and s.location_id = ${locationId}` : tx``}
         ${cashierId ? tx`and s.cashier_id = ${cashierId}` : tx``}
       order by r.created_at desc limit 200
    `;
    const movement = await tx`
      select i.item_code, i.name,
             coalesce((select sum(a.quantity) from pharmacy_sale_allocations a join pharmacy_sale_lines l on l.id = a.sale_line_id
                        join pharmacy_sales s on s.id = l.sale_id where l.item_id = i.id and ${scope}), 0)::float8 as issued,
             coalesce((select sum(rl.quantity) from pharmacy_sale_return_lines rl join pharmacy_sale_lines l on l.id = rl.sale_line_id
                        join pharmacy_sales s on s.id = l.sale_id where l.item_id = i.id and rl.restocked and ${scope}), 0)::float8 as restocked
        from inventory_items i
       where i.tenant_id = ${tenantId} and exists (
         select 1 from pharmacy_sale_lines l join pharmacy_sales s on s.id = l.sale_id where l.item_id = i.id and ${scope})
       order by issued desc
    `;
    const net = Number(totals?.netSales ?? 0);
    const returned = Number(totals?.returns ?? 0);
    return {
      summary,
      totals: {
        sales: Number(totals?.sales ?? 0),
        grossSales: Number(totals?.grossSales ?? 0),
        discounts: money(Number(totals?.saleDiscounts ?? 0) + Number(totals?.lineDiscounts ?? 0)),
        tax: Number(totals?.tax ?? 0),
        netSales: net,
        returns: returned,
        netAfterReturns: money(net - returned),
      },
      byOperator, byLocation, byPaymentMethod, byCategory,
      items: items.map((item) => item.costReliable ? item : { ...item, cost: null, margin: null }),
      returns,
      movement,
      ownSalesOnly: ownOnly !== null,
    };
  });
  if (c.req.query("format") === "csv") {
    await withStaffActor(c, async (tx) => {
      await writeAudit(tx, c.get("deps").config, requestAudit(c, "pharmacy.report.export", {
        resourceType: "PharmacySalesReport", resourceId: null,
        metadata: { from: from ?? null, to: to ?? null, rows: data.items.length },
      }));
    });
    c.header("content-type", "text/csv; charset=utf-8");
    c.header("content-disposition", 'attachment; filename="pharmacy-sales.csv"');
    return c.body(toCsv(data.items as Record<string, unknown>[]));
  }
  return c.json(data);
});

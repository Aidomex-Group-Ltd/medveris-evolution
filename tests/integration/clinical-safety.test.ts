import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withContext } from "@medveris/db";
import { createHarness, KAMPALA_TENANT, type Session } from "./support.js";

// WS2 clinical safety: prescribing and dispensing never go silently into a recorded allergy, and
// structured triage computes BMI and an advisory priority that orders the waiting queue.
const h = createHarness("clinical-safety");
const db = (query: (tx: any) => Promise<any[]>): Promise<any[]> =>
  withContext(h.sql, { tenantId: KAMPALA_TENANT, actorKind: "staff", roles: ["clinician", "nurse", "pharmacist"] }, query);

const SNOMED = "http://snomed.info/sct";
const SNOMED_VERSION = "http://snomed.info/sct/version/20240131-medveris-synthetic";
const amoxicillinAllergy = { system: SNOMED, version: SNOMED_VERSION, code: "372687004", display: "Amoxicillin" };

let reception: Session;
let clinician: Session;
let nurse: Session;
let pharmacist: Session;
let patientId = "";
let encounterId = "";

async function medicine(name: string, strength: string): Promise<string> {
  const created = await h.post(pharmacist, "/api/v1/medicines", { name: `${name} ${crypto.randomUUID().slice(0, 6)}`, strength, form: "capsule", route: "oral" });
  return created.medicine.id;
}

async function lot(medicineId: string): Promise<string> {
  const created = await h.post(pharmacist, "/api/v1/stock/lots", {
    medicineId, lotNumber: `SAFE-${crypto.randomUUID().slice(0, 8)}`, quantity: 30, location: "Pharmacy main",
    expiresOn: new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10),
  });
  return created.lot.id;
}

const order = (medicineId: string, extra: Record<string, unknown> = {}) => ({
  patientId, encounterId, medicineId, doseText: "500 mg", route: "oral", frequency: "three times daily", durationDays: 5, ...extra,
});

beforeAll(async () => {
  [reception, clinician, nurse, pharmacist] = await Promise.all([
    h.login("reception@medveris.local"),
    h.login("clinician@medveris.local"),
    h.login("nurse@medveris.local"),
    h.login("pharmacist@medveris.local"),
  ]);
  patientId = await h.registerPatient(reception);
  const encounter = await h.post(reception, "/api/v1/encounters", { patientId, type: "walk-in", reason: "Clinical safety integration (synthetic)" });
  encounterId = encounter.encounterId;
});

afterAll(async () => {
  await h.sql.end({ timeout: 5 });
});

describe("structured triage", () => {
  it("computes BMI, flags danger signs, records under-triage and sets the queue priority", async () => {
    const body = await h.expectOk(await h.call(nurse, `/api/v1/encounters/${encounterId}/triage`, {
      method: "POST",
      body: JSON.stringify({
        complaint: "Fever and breathlessness", urgency: "urgent", allergyState: "unknown",
        vitals: { spo2: 86, pulseBpm: 125, temperatureC: 38.5, weightKg: 70, heightCm: 175, bpSystolic: 118, bpDiastolic: 76 },
      }),
    }));
    expect(body.triage).toMatchObject({ bmi: 22.9, underTriaged: true });
    expect(body.triage.suggestion.priority).toBe("emergency");
    const [record] = await db((tx) => tx`select bmi, suggested_priority, vitals from triage_records where encounter_id = ${encounterId} order by created_at desc limit 1`);
    expect(Number(record!.bmi)).toBe(22.9);
    expect(record!.suggestedPriority).toBe("emergency");
    expect(record!.vitals.spo2).toBe(86);
    const queue = await db((tx) => tx`select priority from queue_entries where encounter_id = ${encounterId}`);
    for (const entry of queue) expect(entry.priority).toBe("urgent");
  });

  it("refuses implausible or unpaired vital signs", async () => {
    const unpaired = await h.call(nurse, `/api/v1/encounters/${encounterId}/triage`, {
      method: "POST", body: JSON.stringify({ complaint: "Headache", urgency: "routine", allergyState: "unknown", vitals: { bpSystolic: 120 } }),
    });
    expect(unpaired.status).toBe(422);
    const outOfRange = await h.call(nurse, `/api/v1/encounters/${encounterId}/triage`, {
      method: "POST", body: JSON.stringify({ complaint: "Headache", urgency: "routine", allergyState: "unknown", vitals: { spo2: 120 } }),
    });
    expect(outOfRange.status).toBe(422);
  });
});

describe("allergy safety", () => {
  let orderedBeforeAllergy = "";
  let orderedBeforeAllergyLot = "";

  it("records the order before any allergy is known", async () => {
    const flucloxacillin = await medicine("Flucloxacillin", "500 mg");
    orderedBeforeAllergyLot = await lot(flucloxacillin);
    const created = await h.post(clinician, "/api/v1/medication-orders", order(flucloxacillin));
    orderedBeforeAllergy = created.order.id;
    await h.expectOk(await h.call(pharmacist, `/api/v1/medication-orders/${orderedBeforeAllergy}/review`, {
      method: "POST", body: JSON.stringify({ decision: "approved", note: "No interaction identified in synthetic review" }),
    }));
  });

  it("records a penicillin-class allergy at triage", async () => {
    await h.expectOk(await h.call(nurse, `/api/v1/encounters/${encounterId}/triage`, {
      method: "POST", body: JSON.stringify({
        complaint: "Fever", urgency: "urgent", allergyState: "recorded", allergy: { substance: amoxicillinAllergy, note: "Rash as a child" },
      }),
    }));
  });

  it("refuses a class-conflicting prescription until a documented reason is given", async () => {
    const ampicillin = await medicine("Ampicillin", "250 mg");
    const refused = await h.call(clinician, "/api/v1/medication-orders", { method: "POST", body: JSON.stringify(order(ampicillin)) });
    expect(refused.status).toBe(409);
    const error = (await h.json(refused)).error;
    expect(error.code).toBe("allergy_conflict");
    expect(error.details.conflicts[0].drugClass).toBe("penicillin");
    const shortReason = await h.call(clinician, "/api/v1/medication-orders", { method: "POST", body: JSON.stringify(order(ampicillin, { allergyOverrideReason: "ok" })) });
    expect(shortReason.status).toBe(422);
    const accepted = await h.post(clinician, "/api/v1/medication-orders", order(ampicillin, { allergyOverrideReason: "Childhood rash only; no alternative available" }));
    const [row] = await db((tx) => tx`select allergy_override_reason, allergy_override_by, allergy_conflicts from medication_orders where id = ${accepted.order.id}`);
    expect(row!.allergyOverrideReason).toBe("Childhood rash only; no alternative available");
    expect(row!.allergyOverrideBy).toBeTruthy();
    expect(row!.allergyConflicts[0].allergy).toBe("amoxicillin");
    const [audit] = await withContext(h.sql, { tenantId: KAMPALA_TENANT, actorKind: "staff", roles: ["auditor"] }, (tx: any): Promise<any[]> =>
      tx`select metadata from audit_events where action = 'medication.order.allergy_override' and resource_id = ${accepted.order.id}`);
    expect(audit?.metadata.reason).toBe("Childhood rash only; no alternative available");
  });

  it("lets an unrelated medicine through without an override", async () => {
    const paracetamol = await medicine("Paracetamol", "500 mg");
    await h.post(clinician, "/api/v1/medication-orders", order(paracetamol));
  });

  it("stops the pharmacist dispensing an older order into the new allergy", async () => {
    const blocked = await h.call(pharmacist, "/api/v1/dispenses", {
      method: "POST", body: JSON.stringify({ orderId: orderedBeforeAllergy, lotId: orderedBeforeAllergyLot, quantity: 5 }),
    });
    expect(blocked.status).toBe(409);
    expect((await h.json(blocked)).error.code).toBe("allergy_conflict");
  });

  it("unblocks once the allergy is marked entered in error, and keeps the record", async () => {
    const [allergy] = await db((tx) => tx`select id from allergies where patient_id = ${patientId} and state = 'recorded' and status = 'active'`);
    const tooShort = await h.call(clinician, `/api/v1/allergies/${allergy!.id}/status`, { method: "POST", body: JSON.stringify({ status: "entered-in-error", reason: "no" }) });
    expect(tooShort.status).toBe(422);
    await h.expectOk(await h.call(clinician, `/api/v1/allergies/${allergy!.id}/status`, {
      method: "POST", body: JSON.stringify({ status: "entered-in-error", reason: "Recorded against the wrong patient" }),
    }));
    const again = await h.call(clinician, `/api/v1/allergies/${allergy!.id}/status`, {
      method: "POST", body: JSON.stringify({ status: "inactive", reason: "Recorded against the wrong patient" }),
    });
    expect(again.status).toBe(409);
    await h.post(pharmacist, "/api/v1/dispenses", { orderId: orderedBeforeAllergy, lotId: orderedBeforeAllergyLot, quantity: 5 });
    const [kept] = await db((tx) => tx`select status, status_reason from allergies where id = ${allergy!.id}`);
    expect(kept).toMatchObject({ status: "entered-in-error", statusReason: "Recorded against the wrong patient" });
  });

  it("does not let pharmacists read allergy records directly", async () => {
    const rows = await withContext(h.sql, { tenantId: KAMPALA_TENANT, actorKind: "staff", roles: ["pharmacist"] }, (tx: any) =>
      tx`select id from allergies where patient_id = ${patientId}`);
    expect(rows).toHaveLength(0);
  });
});

describe("allergy safety at the pharmacy point of sale", () => {
  const stamp = crypto.randomUUID().slice(0, 8);
  const future = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);
  let admin: Session;
  let locationId = "";
  let rxPenicillinId = "";
  let otcPenicillinId = "";
  let posPatientId = "";

  async function product(name: string, prescriptionOnly: boolean): Promise<string> {
    const created = await h.post(admin, "/api/v1/inventory/items", {
      itemCode: `SAFE-${name.slice(0, 4)}-${stamp}`, name: `${name} ${stamp}`, category: "Pharmacy", classification: "consumable",
      baseUnit: "tablet", criticality: "standard", lotTracked: true, expiryTracked: true, unitCost: 100, currency: "UGX",
      sellingPrice: 500, taxRate: 0, prescriptionOnly,
      units: [{ unit: "tablet", conversionFactor: 1, isBase: true, purchasingUnit: true, issuingUnit: true }],
    });
    const itemId = created.item.id as string;
    await h.post(pharmacist, "/api/v1/inventory/receipts", {
      locationId, itemId, lotNumber: `SAFE-${itemId.slice(0, 8)}`, expiresOn: future, supplier: "Synthetic wholesaler",
      receiptReference: `GRN-SAFE-${itemId.slice(0, 8)}`, quantity: 50, unit: "tablet", reason: "Synthetic allergy safety stock",
    });
    return itemId;
  }

  const sale = (lines: Array<{ itemId: string; quantity: number }>, prescriptionId?: string) => ({
    locationId, patientId: posPatientId, ...(prescriptionId ? { prescriptionId } : {}), currency: "UGX", discount: 0, paymentMethod: "cash",
    lines: lines.map((line) => ({ ...line, discount: 0 })),
  });

  beforeAll(async () => {
    admin = await h.login("admin@medveris.local");
    const location = await h.post(admin, "/api/v1/inventory/locations", { code: `SAFE-${stamp}`, name: "Safety counter", locationType: "department-store" });
    locationId = location.location.id;
    rxPenicillinId = await product("Amoxicillin capsules", true);
    otcPenicillinId = await product("Ampicillin syrup", false);
    posPatientId = await h.registerPatient(reception);
    const encounter = await h.post(reception, "/api/v1/encounters", { patientId: posPatientId, type: "walk-in", reason: "POS allergy safety (synthetic)" });
    await h.expectOk(await h.call(nurse, `/api/v1/encounters/${encounter.encounterId}/triage`, {
      method: "POST", body: JSON.stringify({ complaint: "Sore throat", urgency: "routine", allergyState: "recorded", allergy: { substance: amoxicillinAllergy } }),
    }));
  });

  it("refuses a conflicting POS prescription until the prescriber documents why", async () => {
    const prescription = (extra: Record<string, unknown> = {}) => ({
      patientId: posPatientId, reference: `RX-SAFE-${crypto.randomUUID().slice(0, 8)}`,
      items: [{ itemId: rxPenicillinId, doseText: "1 capsule", route: "oral", frequency: "three times daily", quantity: 15, repeatsAllowed: 0, prescriptionOnly: true }],
      ...extra,
    });
    const refused = await h.call(clinician, "/api/v1/pharmacy/prescriptions", { method: "POST", body: JSON.stringify(prescription()) });
    expect(refused.status).toBe(409);
    expect((await h.json(refused)).error.code).toBe("allergy_conflict");
    const issued = await h.post(clinician, "/api/v1/pharmacy/prescriptions", prescription({ allergyOverrideReason: "Desensitised under supervision last year" }));
    const sold = await h.post(pharmacist, "/api/v1/pharmacy/sales", sale([{ itemId: rxPenicillinId, quantity: 5 }], issued.prescription.id), 201, `safe-rx-${stamp}`);
    expect(sold.sale.id).toBeTruthy();
  });

  it("refuses an over-the-counter sale into the recorded allergy", async () => {
    const refused = await h.call(pharmacist, "/api/v1/pharmacy/sales", {
      method: "POST", body: JSON.stringify(sale([{ itemId: otcPenicillinId, quantity: 1 }])), headers: { "idempotency-key": `safe-otc-${stamp}` },
    });
    expect(refused.status).toBe(409);
    expect((await h.json(refused)).error.code).toBe("allergy_conflict");
  });
});

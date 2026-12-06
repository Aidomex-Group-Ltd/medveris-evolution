import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withContext } from "@medveris/db";
import { CLINICAL_REGISTER_DISPENSE_ROLES, permissionsForRoles, withImpliedRoles } from "@medveris/authz";
import { createHarness, KAMPALA_TENANT, type Session } from "./support.js";

/**
 * Front-line clinical staff (doctors, nurses, midwives, clinicians) register patients and dispense
 * approved medication. Each event is audited and notifies the facility's oversight (administrators and
 * owner; pharmacists too for dispensing), never the actor. Counters come from the server.
 */
const h = createHarness("clinical-register-dispense");
const stamp = Date.now();

let admin: Session;
let reception: Session;
let nurse: Session;
let midwife: Session;
let clinician: Session;
let pharmacist: Session;

async function notifications(session: Session, query = "") {
  return h.expectOk(await h.call(session, `/api/v1/notifications${query}`));
}

async function summary(session: Session) {
  return h.expectOk(await h.call(session, "/api/v1/notifications/summary"));
}

async function register(session: Session, label: string) {
  const created = await h.post(session, "/api/v1/reception/patients", {
    givenName: label, familyName: `Clinical${stamp}${label}`, dateOfBirth: "1990-03-03", sex: "female",
    identityConfidence: "confirmed-verbal",
  });
  return String(created.patient.patientId);
}

async function auditCount(action: string, resourceId: string): Promise<number> {
  const rows = await withContext(h.sql, { tenantId: KAMPALA_TENANT, actorKind: "staff", roles: ["auditor"] }, async (tx) => tx`
    select count(*)::int as n from audit_events where action = ${action} and resource_id = ${resourceId}
  `);
  return Number(rows[0]?.n ?? 0);
}

/** Medicine, stock and an approved order, ready to dispense. */
async function approvedOrder(patientId: string) {
  const medicine = await h.post(pharmacist, "/api/v1/medicines", {
    name: `Clinical dispense medicine ${stamp}-${crypto.randomUUID().slice(0, 6)}`, strength: "500 mg", form: "tablet", route: "oral",
  });
  const lot = await h.post(pharmacist, "/api/v1/stock/lots", {
    medicineId: medicine.medicine.id, lotNumber: `CLIN-${crypto.randomUUID().slice(0, 8)}`,
    expiresOn: new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10), quantity: 30, location: "Pharmacy main",
  });
  const encounter = await h.post(reception, "/api/v1/encounters", { patientId, type: "walk-in", reason: "Synthetic dispensing" });
  const order = await h.post(clinician, "/api/v1/medication-orders", {
    patientId, encounterId: encounter.encounterId, medicineId: medicine.medicine.id, doseText: "500 mg", route: "oral", frequency: "twice daily", durationDays: 3,
  });
  await h.expectOk(await h.call(pharmacist, `/api/v1/medication-orders/${order.order.id}/review`, {
    method: "POST", body: JSON.stringify({ decision: "approved", note: "Synthetic review" }),
  }));
  return { orderId: String(order.order.id), lotId: String(lot.lot.id) };
}

beforeAll(async () => {
  [admin, reception, nurse, midwife, clinician, pharmacist] = await Promise.all([
    h.login("admin@medveris.local"),
    h.login("reception@medveris.local"),
    h.login("nurse@medveris.local"),
    h.login("midwife@medveris.local"),
    h.login("clinician@medveris.local"),
    h.login("pharmacist@medveris.local"),
  ]);
});

afterAll(async () => {
  await h.sql.end();
});

describe("clinical roles: permissions", () => {
  it("grants patient registration and dispensing to doctors, nurses, midwives and clinicians", () => {
    for (const role of CLINICAL_REGISTER_DISPENSE_ROLES) {
      const granted = permissionsForRoles(withImpliedRoles([role]));
      expect(granted.has("patient.register"), role).toBe(true);
      expect(granted.has("medication.dispense"), role).toBe(true);
    }
    expect(permissionsForRoles(["receptionist"]).has("medication.dispense")).toBe(false);
  });
});

describe("patient registration by clinical staff", () => {
  it("lets a nurse and a midwife register, audits it and notifies administrators but not the actor", async () => {
    const before = (await summary(admin)).unread as number;
    const byNurse = await register(nurse, "Nurse");
    const byMidwife = await register(midwife, "Midwife");

    expect(await auditCount("patient.assisted-register", byNurse)).toBe(1);
    expect(await auditCount("patient.assisted-register", byMidwife)).toBe(1);

    const inbox = await notifications(admin, "?kind=patient-registered&limit=100");
    const ids = inbox.notifications.map((row: { resourceId: string }) => row.resourceId);
    expect(ids).toEqual(expect.arrayContaining([byNurse, byMidwife]));
    const row = inbox.notifications.find((entry: { resourceId: string }) => entry.resourceId === byNurse);
    expect(row).toMatchObject({ kind: "patient-registered", resourceType: "Patient", readAt: null });

    const after = await summary(admin);
    expect(after.unread).toBeGreaterThanOrEqual(before + 2);
    expect(after.byKind.find((entry: { kind: string }) => entry.kind === "patient-registered").unread).toBeGreaterThanOrEqual(2);

    const own = await notifications(nurse, "?kind=patient-registered&limit=100");
    expect(own.notifications.map((entry: { resourceId: string }) => entry.resourceId)).not.toContain(byNurse);
  });

  it("does not notify for the receptionist's ordinary registrations", async () => {
    const byReception = await register(reception, "Reception");
    const inbox = await notifications(admin, "?kind=patient-registered&limit=100");
    expect(inbox.notifications.map((row: { resourceId: string }) => row.resourceId)).not.toContain(byReception);
  });
});

describe("dispensing by clinical staff", () => {
  it("lets a midwife dispense an approved order, decrements stock, audits and notifies pharmacists and administrators", async () => {
    const patientId = await register(reception, "Dispense");
    const { orderId, lotId } = await approvedOrder(patientId);

    const dispensed = await h.post(midwife, "/api/v1/dispenses", { orderId, lotId, quantity: 4 });
    const dispenseId = String(dispensed.dispense.id);
    expect(await auditCount("medication.dispense", dispenseId)).toBe(1);

    const lots = await h.expectOk(await h.call(pharmacist, "/api/v1/stock/lots"));
    expect(Number(lots.lots.find((lot: { id: string }) => lot.id === lotId).quantity)).toBe(26);

    for (const session of [pharmacist, admin]) {
      const inbox = await notifications(session, "?kind=medication-dispensed&limit=100");
      expect(inbox.notifications.map((row: { resourceId: string }) => row.resourceId)).toContain(dispenseId);
    }
    const own = await notifications(midwife, "?kind=medication-dispensed&limit=100");
    expect(own.notifications.map((row: { resourceId: string }) => row.resourceId)).not.toContain(dispenseId);
  });

  it("lets a doctor dispense and still refuses roles outside pharmacy and clinical care", async () => {
    const patientId = await register(reception, "Doctor");
    const { orderId, lotId } = await approvedOrder(patientId);
    const refused = await h.call(reception, "/api/v1/dispenses", { method: "POST", body: JSON.stringify({ orderId, lotId, quantity: 1 }) });
    expect(refused.status).toBe(403);
    await h.post(clinician, "/api/v1/dispenses", { orderId, lotId, quantity: 2 });
  });

  it("keeps the stock and order safeguards for clinical dispensing", async () => {
    const patientId = await register(reception, "Safeguard");
    const { orderId, lotId } = await approvedOrder(patientId);
    const tooMuch = await h.call(nurse, "/api/v1/dispenses", { method: "POST", body: JSON.stringify({ orderId, lotId, quantity: 31 }) });
    expect(tooMuch.status).toBe(409);
  });
});

describe("notification counters and actions", () => {
  it("counts unread on the server beyond one page and marks all read, optionally by kind", async () => {
    const first = await summary(admin);
    expect(first.total).toBeGreaterThanOrEqual(first.unread);
    const page = await notifications(admin, "?limit=1");
    expect(page.notifications).toHaveLength(1);
    expect(page.hasMore).toBe(first.total > 1);

    const cleared = await h.expectOk(await h.call(admin, "/api/v1/notifications/read-all?kind=patient-registered", { method: "POST" }));
    expect(cleared.updated).toBeGreaterThanOrEqual(1);
    const afterKind = await summary(admin);
    expect(afterKind.byKind.find((entry: { kind: string }) => entry.kind === "patient-registered")?.unread ?? 0).toBe(0);

    await h.expectOk(await h.call(admin, "/api/v1/notifications/read-all", { method: "POST" }));
    expect((await summary(admin)).unread).toBe(0);
    expect((await notifications(admin, "?unread=true")).notifications).toEqual([]);
  });

  it("rejects unknown kinds", async () => {
    expect((await h.call(admin, "/api/v1/notifications?kind=bogus")).status).toBe(422);
  });

  it("cannot be used to announce another facility's records or by non-runtime callers", async () => {
    const rows = await withContext(h.sql, { tenantId: KAMPALA_TENANT, actorKind: "staff", roles: ["nurse"], userId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" }, async (tx) => tx`
      select app.enqueue_activity_notification('patient-registered', 'Patient', ${crypto.randomUUID()}::uuid, 't', 'b') as inserted
    `);
    expect(Number(rows[0]?.inserted)).toBe(0);
  });
});

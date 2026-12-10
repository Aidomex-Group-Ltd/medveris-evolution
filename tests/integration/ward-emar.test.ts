import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withContext } from "@medveris/db";
import { createHarness, KAMPALA_TENANT, type Session } from "./support.js";

// Ward endpoints that had no test coverage: bed-allocation ward link, fluid balance totals,
// nursing task assign/escalate/omit, and the ward eMAR (schedule, administer, omit, read).
const h = createHarness("ward-emar");
/** Direct reads run inside a ward-staff tenant context so forced RLS returns the rows. */
const db = (query: (tx: any) => Promise<any[]>): Promise<any[]> =>
  withContext(h.sql, { tenantId: KAMPALA_TENANT, actorKind: "staff", roles: ["clinician", "nurse", "pharmacist"] }, query);

let reception: Session;
let clinician: Session;
let nurse: Session;
let pharmacist: Session;
let wardManager: Session;
let otherTenantClinician: Session;
let nurseUserId = "";
let patientId = "";
let encounterId = "";
let admissionId = "";
let wardId = "";

beforeAll(async () => {
  [reception, clinician, nurse, pharmacist] = await Promise.all([
    h.login("reception@medveris.local"),
    h.login("clinician@medveris.local"),
    h.login("nurse@medveris.local"),
    h.login("pharmacist@medveris.local"),
  ]);
  // A non-prescriber for the schedule check. (The shared test database can hold role grants that
  // other suites gave the seeded nurse, so the check does not rely on her account.)
  wardManager = await h.login("wardmanager@medveris.local");
  otherTenantClinician = await h.login("clinician.b@medveris.local", "22222222-2222-4222-8222-222222222222", { facilitySlug: "entebbe-family" });
  const me = await h.expectOk(await h.call(nurse, "/api/v1/me"));
  nurseUserId = String(me.user.id);
  patientId = await h.registerPatient(reception);
  const encounter = await h.post(reception, "/api/v1/encounters", { patientId, type: "walk-in", reason: "Ward eMAR integration (synthetic)" });
  encounterId = encounter.encounterId;
  const wards = await h.expectOk(await h.call(clinician, "/api/v1/wards"));
  wardId = wards.wards[0].id;
  const bed = await h.post(clinician, `/api/v1/wards/${wardId}/beds`, { label: `E-${Date.now()}` });
  const admission = await h.post(clinician, "/api/v1/admissions", {
    patientId, encounterId, wardType: "general", reason: "Ward eMAR integration (synthetic)",
  });
  admissionId = admission.admission.id;
  await h.post(clinician, `/api/v1/admissions/${admissionId}/bed`, { bedId: bed.bed.id, expectedVersion: 1, reason: "Initial allocation" }, 200);
});

afterAll(async () => {
  await h.sql.end({ timeout: 5 });
});

describe("ward foundations", () => {
  it("links the admission to the ward of its bed", async () => {
    const [row] = await db((tx) => tx`select ward_id from admissions where id = ${admissionId}`);
    expect(String(row!.wardId)).toBe(wardId);
  });

  it("totals fluid intake and output, including a negative balance", async () => {
    const at = new Date().toISOString();
    await h.post(nurse, `/api/v1/admissions/${admissionId}/fluid-balance`, { occurredAt: at, intakeMl: 500, source: "oral" });
    await h.post(nurse, `/api/v1/admissions/${admissionId}/fluid-balance`, { occurredAt: at, outputMl: 200, source: "urine" });
    let body = await h.expectOk(await h.call(nurse, `/api/v1/admissions/${admissionId}/fluid-balance`));
    expect(body.summary).toMatchObject({ totalIntakeMl: 500, totalOutputMl: 200, netBalanceMl: 300 });
    await h.post(nurse, `/api/v1/admissions/${admissionId}/fluid-balance`, { occurredAt: at, outputMl: 600, source: "drain" });
    body = await h.expectOk(await h.call(nurse, `/api/v1/admissions/${admissionId}/fluid-balance`));
    expect(body.summary.netBalanceMl).toBe(-300);
    expect(body.entries).toHaveLength(3);
  });

  it("assigns, escalates and omits a nursing task without losing the escalation reason", async () => {
    const created = await h.post(nurse, `/api/v1/admissions/${admissionId}/tasks`, { description: "Turn patient two-hourly" });
    const taskId = created.task.id;
    await h.expectOk(await h.call(nurse, `/api/v1/admissions/${admissionId}/tasks/${taskId}/assign`, {
      method: "PATCH", body: JSON.stringify({ assignedToUserId: nurseUserId, taskType: "turning" }),
    }));
    await h.expectOk(await h.call(nurse, `/api/v1/admissions/${admissionId}/tasks/${taskId}/escalate`, {
      method: "POST", body: JSON.stringify({ escalatedToUserId: nurseUserId, reason: "Pressure area reddening noted" }),
    }));
    let [task] = await db((tx) => tx`select assigned_to_user_id, task_type, escalated_at, omitted_reason, status from nursing_tasks where id = ${taskId}`);
    expect(String(task!.assignedToUserId)).toBe(nurseUserId);
    expect(task!.taskType).toBe("turning");
    expect(task!.escalatedAt).toBeTruthy();
    expect(task!.omittedReason).toBeNull();
    await h.expectOk(await h.call(nurse, `/api/v1/admissions/${admissionId}/tasks/${taskId}/omit`, {
      method: "POST", body: JSON.stringify({ note: "Patient declined repositioning" }),
    }));
    [task] = await db((tx) => tx`select status, omitted_reason from nursing_tasks where id = ${taskId}`);
    expect(task).toMatchObject({ status: "cancelled", omittedReason: "Patient declined repositioning" });
  });
});

describe("ward eMAR", () => {
  let medicineId = "";
  let lotId = "";
  let orderId = "";
  let givenId = "";

  beforeAll(async () => {
    const medicine = await h.post(pharmacist, "/api/v1/medicines", {
      name: `Synthetic ward medicine ${Date.now()}`, strength: "500 mg", form: "tablet", route: "oral",
    });
    medicineId = medicine.medicine.id;
    const lot = await h.post(pharmacist, "/api/v1/stock/lots", {
      medicineId, lotNumber: `WARD-${Date.now()}`, quantity: 20, location: "Pharmacy main",
      expiresOn: new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10),
    });
    lotId = lot.lot.id;
  });

  const schedule = () => ({ medicineId, doseText: "500 mg", route: "oral", frequency: "three times daily", scheduledFrom: new Date().toISOString(), durationDays: 5 });

  it("lets only prescribers schedule, and the order waits for pharmacist review", async () => {
    expect((await h.call(wardManager, `/api/v1/admissions/${admissionId}/medication-schedules`, { method: "POST", body: JSON.stringify(schedule()) })).status).toBe(403);
    const created = await h.post(clinician, `/api/v1/admissions/${admissionId}/medication-schedules`, schedule());
    expect(created.order.status).toBe("pending-review");
    orderId = created.order.id;
    const [order] = await db((tx) => tx`select status, ordered_by from medication_orders where id = ${orderId}`);
    expect(order!.status).toBe("pending-review");
    expect(order!.orderedBy).toBeTruthy();
  });

  it("refuses doses before review and before dispensing, and needs a reason for a dose not given", async () => {
    const base = Date.now();
    const dose = (status: string, minutes: number, reason?: string) => ({
      orderId, doseText: "500 mg", administeredAt: new Date(base - minutes * 60_000).toISOString(), status, ...(reason ? { reason } : {}),
    });
    const unreviewed = await h.call(nurse, `/api/v1/admissions/${admissionId}/administrations`, { method: "POST", body: JSON.stringify(dose("administered", 30)) });
    expect(unreviewed.status).toBe(409);
    await h.expectOk(await h.call(pharmacist, `/api/v1/medication-orders/${orderId}/review`, {
      method: "POST", body: JSON.stringify({ decision: "approved", note: "Synthetic review" }),
    }));
    const undispensed = await h.call(nurse, `/api/v1/admissions/${admissionId}/administrations`, { method: "POST", body: JSON.stringify(dose("administered", 30)) });
    expect(undispensed.status).toBe(409);
    const heldWithoutReason = await h.call(nurse, `/api/v1/admissions/${admissionId}/administrations`, { method: "POST", body: JSON.stringify(dose("held", 25)) });
    expect(heldWithoutReason.status).toBe(422);
    await h.post(nurse, `/api/v1/admissions/${admissionId}/administrations`, dose("held", 25, "Nil by mouth before theatre"));
    await h.post(pharmacist, "/api/v1/dispenses", { orderId, lotId, quantity: 5 });
    const given = await h.post(nurse, `/api/v1/admissions/${admissionId}/administrations`, dose("administered", 20));
    givenId = given.administration.id;
    const duplicate = await h.call(nurse, `/api/v1/admissions/${admissionId}/administrations`, { method: "POST", body: JSON.stringify(dose("administered", 20)) });
    expect(duplicate.status).toBe(409);
  });

  it("shows the admission's orders and doses, and corrects a dose to omitted once", async () => {
    const record = await h.expectOk(await h.call(nurse, `/api/v1/admissions/${admissionId}/medications`));
    const order = record.orders.find((row: any) => row.id === orderId);
    expect(order).toMatchObject({ status: "active", dispensed: true });
    expect(record.administrations.map((row: any) => row.status).sort()).toEqual(["administered", "held"]);
    await h.expectOk(await h.call(nurse, `/api/v1/admissions/${admissionId}/administrations/${givenId}/omit`, {
      method: "POST", body: JSON.stringify({ reason: "Recorded against the wrong time" }),
    }));
    const [row] = await db((tx) => tx`select status, reason from medication_administrations where id = ${givenId}`);
    expect(row).toMatchObject({ status: "omitted", reason: "Recorded against the wrong time" });
    const again = await h.call(nurse, `/api/v1/admissions/${admissionId}/administrations/${givenId}/omit`, {
      method: "POST", body: JSON.stringify({ reason: "Recorded against the wrong time" }),
    });
    expect(again.status).toBe(409);
  });

  it("hides the medication record from another facility", async () => {
    expect((await h.call(otherTenantClinician, `/api/v1/admissions/${admissionId}/medications`)).status).toBe(404);
  });

  it("keeps fluid balance readable after discharge", async () => {
    const [admission] = await db((tx) => tx`select version from admissions where id = ${admissionId}`);
    await h.expectOk(await h.call(clinician, `/api/v1/admissions/${admissionId}/transition`, {
      method: "POST", body: JSON.stringify({ status: "discharged", expectedVersion: Number(admission!.version), summary: "Synthetic discharge" }),
    }));
    const body = await h.expectOk(await h.call(nurse, `/api/v1/admissions/${admissionId}/fluid-balance?window=all`));
    expect(body.entries).toHaveLength(3);
  });
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Session } from "./support.js";

// WS11 offline operation: devices, policy, provisioning and exactly-once replay through the normal endpoints.
const h = createHarness("offline-sync");

let reception: Session;
let clinician: Session;
let admin: Session;
let finance: Session;

const device = () => `dev_${crypto.randomUUID()}`;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function op(deviceId: string, type: string, payload: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return { opId: crypto.randomUUID(), type, deviceId, clientCreatedAt: ago(30), payload, ...extra };
}

async function register(session: Session, deviceId = device()) {
  await h.post(session, "/api/v1/offline/devices", { deviceId, label: "Ward tablet" });
  return deviceId;
}

async function sync(session: Session, deviceId: string, ops: unknown[]) {
  return h.expectOk(await h.call(session, "/api/v1/offline/sync", { method: "POST", body: JSON.stringify({ deviceId, ops }) }));
}

async function setPolicy(changes: Record<string, unknown>) {
  const { policy } = await h.expectOk(await h.call(admin, "/api/v1/offline/policy"));
  return h.expectOk(await h.call(admin, "/api/v1/offline/policy", {
    method: "PUT",
    body: JSON.stringify({ enabled: policy.enabled, maxOfflineHours: policy.maxOfflineHours, inactivityLockMinutes: policy.inactivityLockMinutes, allowOfflinePayments: policy.allowOfflinePayments, expectedVersion: policy.version, ...changes }),
  }));
}

beforeAll(async () => {
  [reception, clinician, admin, finance] = await Promise.all([
    h.login("reception@medveris.local"), h.login("clinician@medveris.local"), h.login("admin@medveris.local"), h.login("finance@medveris.local"),
  ]);
  await setPolicy({ enabled: true, allowOfflinePayments: false });
});

afterAll(async () => {
  await h.sql.end({ timeout: 5 });
});

describe("exactly-once replay through the normal endpoints", () => {
  it("registers a patient queued offline once, and a replay returns the stored outcome", async () => {
    const deviceId = await register(reception);
    const familyName = `Offline${Date.now()}`;
    const registration = op(deviceId, "patient.register", { givenName: "Queued", familyName, dateOfBirth: "1992-02-02", sex: "female", identityConfidence: "confirmed-verbal" }, { localId: `local_${crypto.randomUUID()}` });
    const first = await sync(reception, deviceId, [registration]);
    expect(first.results[0]).toMatchObject({ outcome: "applied", httpStatus: 201 });
    const patientId = first.results[0].serverId;
    expect(patientId).toMatch(/^[0-9a-f-]{36}$/);

    const again = await sync(reception, deviceId, [registration]);
    expect(again.results[0]).toMatchObject({ outcome: "applied", serverId: patientId, replayed: true });
    const found = await h.expectOk(await h.call(reception, `/api/v1/patients/search?q=${familyName}`));
    expect(found.patients.filter((row: any) => row.familyName === familyName)).toHaveLength(1);

    // The child is refused while it still points at a local id, then applies once resolved.
    const local = op(deviceId, "encounter.walkin", { patientId: "local_notyetsynced", reason: "Offline walk-in" });
    expect((await sync(reception, deviceId, [local])).results[0]).toMatchObject({ outcome: "rejected", httpStatus: 422 });
    const visit = await sync(reception, deviceId, [op(deviceId, "encounter.walkin", { patientId, reason: "Offline walk-in" })]);
    expect(visit.results[0]).toMatchObject({ outcome: "applied", httpStatus: 201 });
    expect(visit.results[0].serverId).toMatch(/^[0-9a-f-]{36}$/);

    const log = await h.expectOk(await h.call(reception, "/api/v1/offline/sync-log"));
    expect(log.operations.some((row: any) => row.opId === registration.opId && row.status === "applied")).toBe(true);
  });

  it("re-checks the role and the endpoint's own rules at upload time", async () => {
    const deviceId = await register(reception);
    const patientId = await h.registerPatient(reception);
    const visit = await h.post(reception, "/api/v1/encounters", { patientId, type: "walk-in", reason: "Offline triage" });
    const triage = { encounterId: visit.encounterId, complaint: "Fever", urgency: "urgent", allergyState: "unknown" };
    // A receptionist cannot triage, whatever the device queued.
    expect((await sync(reception, deviceId, [op(deviceId, "triage.record", triage)])).results[0]).toMatchObject({ outcome: "rejected", httpStatus: 403 });
    // The clinician's queued triage goes through the normal endpoint.
    const clinicianDevice = await register(clinician);
    expect((await sync(clinician, clinicianDevice, [op(clinicianDevice, "triage.record", triage)])).results[0]).toMatchObject({ outcome: "applied" });
    // The endpoint's validation still applies: implausible vitals are refused.
    const implausible = await sync(clinician, clinicianDevice, [op(clinicianDevice, "triage.record", { ...triage, vitals: { spo2: 140 } })]);
    expect(implausible.results[0].outcome).toBe("rejected");
  });

  it("never lets a payload choose the endpoint", async () => {
    const deviceId = await register(clinician);
    const result = await sync(clinician, deviceId, [op(deviceId, "triage.record", { encounterId: "../../admin/users", complaint: "x", urgency: "routine", allergyState: "unknown" })]);
    expect(result.results[0]).toMatchObject({ outcome: "rejected", httpStatus: 422 });
  });

  it("refuses an operation id another user already used", async () => {
    const mine = await register(reception);
    const theirs = await register(clinician);
    const shared = op(mine, "patient.register", { givenName: "Shared", familyName: `Shared${Date.now()}`, dateOfBirth: "1990-01-01", sex: "male", identityConfidence: "confirmed-verbal" });
    expect((await sync(reception, mine, [shared])).results[0].outcome).toBe("applied");
    const stolen = await sync(clinician, theirs, [{ ...shared, deviceId: theirs }]);
    expect(stolen.results[0]).toMatchObject({ outcome: "rejected", httpStatus: 409 });
  });
});

describe("clinical notes, prescriptions and cash payments queued offline", () => {
  it("applies a draft note and a prescription through the clinical endpoints", async () => {
    const deviceId = await register(clinician);
    const patientId = await h.registerPatient(reception);
    const visit = await h.post(reception, "/api/v1/encounters", { patientId, type: "walk-in", reason: "Offline consultation" });
    const pharmacist = await h.login("pharmacist@medveris.local");
    const medicine = await h.post(pharmacist, "/api/v1/medicines", { name: `Paracetamol ${crypto.randomUUID().slice(0, 6)}`, strength: "500 mg", form: "tablet", route: "oral" });
    const note = op(deviceId, "note.draft", {
      encounterId: visit.encounterId, title: "Consultation note (recorded offline)", subjective: "Fever two days", objective: "T 38.4", assessment: "Viral illness",
      plan: "Fluids, review in 48h", clinicalOccurredAt: ago(30), changeNote: "Recorded offline",
    }, { localId: `local_${crypto.randomUUID()}` });
    const prescription = op(deviceId, "prescription.create", {
      patientId, encounterId: visit.encounterId, medicineId: medicine.medicine.id, doseText: "1 g", route: "oral", frequency: "three times daily", durationDays: 3,
    }, { localId: `local_${crypto.randomUUID()}` });
    // A note needs triage first (the endpoint's own rule), so the queued triage goes in the same upload.
    const triage = op(deviceId, "triage.record", { encounterId: visit.encounterId, complaint: "Fever", urgency: "routine", allergyState: "none" });
    const early = await sync(clinician, deviceId, [note]);
    expect(early.results[0]).toMatchObject({ outcome: "conflict", httpStatus: 409 });
    const note2 = { ...note, opId: crypto.randomUUID() };
    const result = await sync(clinician, deviceId, [prescription, triage, note2]);
    expect(result.results.map((row: any) => row.outcome), JSON.stringify(result.results)).toEqual(["applied", "applied", "applied"]);
    expect(/^[0-9a-f-]{36}$/.test(result.results[0].serverId) && /^[0-9a-f-]{36}$/.test(result.results[2].serverId)).toBe(true);
    const orders = await h.expectOk(await h.call(clinician, "/api/v1/medication-orders"));
    expect(orders.orders.filter((row: any) => row.id === result.results[0].serverId)).toHaveLength(1);
  });

  it("records an offline cash payment only when the facility allows it", async () => {
    const patientId = await h.registerPatient(reception);
    const invoice = await h.post(finance, "/api/v1/invoices", { patientId, items: [{ description: "Offline consultation fee", quantity: 1, unitPrice: 20000 }] });
    await setPolicy({ allowOfflinePayments: true });
    try {
      const cashier = await register(finance);
      const provision = await h.expectOk(await h.call(finance, `/api/v1/offline/provision?deviceId=${cashier}`));
      expect(provision.invoices.find((row: any) => row.id === invoice.invoice.id)).toMatchObject({ total: 20000, paid: 0 });
      const payment = op(cashier, "payment.cash", { invoiceId: invoice.invoice.id, amount: 5000, method: "mobile-money", reference: "RCPT-OFF-1" }, { localId: `local_${crypto.randomUUID()}` });
      const first = await sync(finance, cashier, [payment]);
      expect(first.results[0]).toMatchObject({ outcome: "applied" });
      expect((await sync(finance, cashier, [payment])).results[0]).toMatchObject({ outcome: "applied", replayed: true, serverId: first.results[0].serverId });
      const after = await h.expectOk(await h.call(finance, `/api/v1/offline/provision?deviceId=${cashier}`));
      expect(after.invoices.find((row: any) => row.id === invoice.invoice.id)).toMatchObject({ paid: 5000 });
    } finally {
      await setPolicy({ allowOfflinePayments: false });
    }
  });
});

describe("devices and policy", () => {
  it("provisions only today's role-scoped work for the caller's own device", async () => {
    const deviceId = await register(clinician);
    const data = await h.expectOk(await h.call(clinician, `/api/v1/offline/provision?deviceId=${deviceId}`));
    expect(data).toHaveProperty("worklist");
    expect(data).toHaveProperty("medicines");
    expect(data.invoices).toEqual([]);
    const other = await register(reception);
    expect((await h.call(clinician, `/api/v1/offline/provision?deviceId=${other}`)).status).toBe(403);
  });

  it("stops a revoked device and tells it to wipe local data", async () => {
    const deviceId = await register(reception);
    await h.expectOk(await h.call(admin, `/api/v1/offline/devices/${deviceId}/revoke`, { method: "POST", body: JSON.stringify({ reason: "Tablet reported lost" }) }));
    const refused = await h.call(reception, "/api/v1/offline/sync", { method: "POST", body: JSON.stringify({ deviceId, ops: [op(deviceId, "encounter.walkin", { patientId: crypto.randomUUID(), reason: "x" })] }) });
    expect(refused.status).toBe(403);
    expect((await h.json(refused)).error.code).toBe("device_revoked");
    expect((await h.call(reception, "/api/v1/offline/devices", { method: "POST", body: JSON.stringify({ deviceId }) })).status).toBe(403);
    const all = await h.expectOk(await h.call(admin, "/api/v1/offline/devices?all=1"));
    expect(all.devices.find((row: any) => row.id === deviceId)).toMatchObject({ status: "revoked", revokeReason: "Tablet reported lost" });
  });

  it("refuses a device id that belongs to another account", async () => {
    const deviceId = await register(reception);
    expect((await h.call(clinician, "/api/v1/offline/devices", { method: "POST", body: JSON.stringify({ deviceId }) })).status).toBe(409);
  });

  it("lets only the facility administrator change the policy, and honours it", async () => {
    const { policy } = await h.expectOk(await h.call(reception, "/api/v1/offline/policy"));
    expect((await h.call(reception, "/api/v1/offline/policy", { method: "PUT", body: JSON.stringify({ ...policy, expectedVersion: policy.version }) })).status).toBe(403);

    const cashier = await register(finance);
    const payment = op(cashier, "payment.cash", { invoiceId: crypto.randomUUID(), amount: 5000 });
    expect((await sync(finance, cashier, [payment])).results[0]).toMatchObject({ outcome: "rejected", httpStatus: 403 });

    await setPolicy({ enabled: false });
    const off = await h.call(reception, "/api/v1/offline/devices", { method: "POST", body: JSON.stringify({ deviceId: device() }) });
    expect((await h.json(off)).error.code).toBe("offline_disabled");
    await setPolicy({ enabled: true });
  });
});

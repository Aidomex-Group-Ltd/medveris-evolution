import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Session } from "./support.js";

const h = createHarness("patient-workspace");
const run = crypto.randomUUID().slice(0, 8);

let reception: Session;
let admin: Session;
let records: Session;
let finance: Session;
let clinician: Session;
let porter: Session;
let entebbe: Session;

beforeAll(async () => {
  [reception, admin, records, finance, clinician, porter] = await Promise.all([
    h.login("reception@medveris.local"),
    h.login("admin@medveris.local"),
    h.login("records@medveris.local"),
    h.login("finance@medveris.local"),
    h.login("clinician@medveris.local"),
    h.login("porter@medveris.local"),
  ]);
  entebbe = await h.login("clinician.b@medveris.local");
});

afterAll(async () => {
  await h.sql.end({ timeout: 5 });
});

async function register(familyName: string, extra: Record<string, unknown> = {}) {
  const body = await h.post(reception, "/api/v1/reception/patients", {
    givenName: "Synthetic", familyName, dateOfBirth: "1984-04-04", sex: "female", identityConfidence: "confirmed-verbal", ...extra,
  });
  return body.patient as { patientId: string; publicId: string };
}

describe("purpose-bound patient discovery", () => {
  it("returns facility-linked patients projected for the stated purpose and audits the purpose", async () => {
    const family = `Discover${run}`;
    const patient = await register(family);
    const care = await h.expectOk(await h.call(clinician, `/api/v1/patients/discover?q=${family}&purpose=care`));
    expect(care.patients.map((p: any) => p.id)).toContain(patient.patientId);
    expect(care.patients[0]).toHaveProperty("sex");

    const billing = await h.expectOk(await h.call(finance, `/api/v1/patients/discover?q=${family}&purpose=billing`));
    expect(billing.patients[0]).not.toHaveProperty("sex");
    expect(billing.patients[0]).not.toHaveProperty("localMrn");
  });

  it("rejects a purpose the caller's role may not use", async () => {
    const response = await h.call(finance, `/api/v1/patients/discover?q=Discover${run}&purpose=care`);
    expect(response.status).toBe(403);
  });

  it("rejects a missing purpose", async () => {
    const response = await h.call(clinician, `/api/v1/patients/discover?q=Discover${run}`);
    expect(response.status).toBe(422);
  });

  it("lists the purposes the caller may use", async () => {
    const body = await h.expectOk(await h.call(finance, "/api/v1/patients/discover/purposes"));
    expect(body.purposes).toEqual(["billing"]);
  });
});

describe("patient workspace", () => {
  let patient: { patientId: string; publicId: string };

  beforeAll(async () => {
    patient = await register(`Workspace${run}`);
    await h.post(reception, "/api/v1/encounters", { patientId: patient.patientId, type: "walk-in", reason: "Synthetic workspace visit" });
  });

  it("opens by public ID with role-composed sections", async () => {
    const body = await h.expectOk(await h.call(clinician, `/api/v1/patients/${patient.publicId}/workspace`));
    expect(body.patient.id).toBe(patient.patientId);
    expect(body.encounters.length).toBeGreaterThan(0);
    expect(body).not.toHaveProperty("invoices");
  });

  it("gives finance invoices but no encounters", async () => {
    const body = await h.expectOk(await h.call(finance, `/api/v1/patients/${patient.patientId}/workspace`));
    expect(body.sections).toEqual(["demographics", "invoices"]);
    expect(body).toHaveProperty("invoices");
    expect(body).not.toHaveProperty("encounters");
  });

  it("denies roles without patient access", async () => {
    expect((await h.call(porter, `/api/v1/patients/${patient.publicId}/workspace`)).status).toBe(403);
  });

  it("does not reveal a patient to another facility", async () => {
    expect((await h.call(entebbe, `/api/v1/patients/${patient.publicId}/workspace`)).status).toBe(404);
    expect((await h.call(entebbe, `/api/v1/patients/${patient.publicId}/resolve`)).status).toBe(404);
  });

  it("rejects malformed keys", async () => {
    expect((await h.call(clinician, "/api/v1/patients/bad'key/workspace")).status).toBe(422);
  });

  it("redirects a merged identity to its survivor across workspace and resolve", async () => {
    const family = `WsMerge${run}`;
    const survivor = await register(family);
    const duplicate = await register(family, {
      confirmDuplicate: true, duplicateReason: "Synthetic workspace fixture: intentional duplicate identity for merge redirect.",
    });
    const requested = await h.post(admin, "/api/v1/patient-merges", {
      sourcePatientId: duplicate.patientId, survivorPatientId: survivor.patientId,
      reason: "Same person registered twice (synthetic workspace)", evidence: "Identity document checked (synthetic)",
    });
    await h.post(records, `/api/v1/patient-merges/${requested.merge.id}/approve`, { note: "Second-person review agrees (synthetic)" }, 200);

    const redirected = await h.expectOk(await h.call(clinician, `/api/v1/patients/${duplicate.publicId}/workspace`));
    expect(redirected.redirect).toEqual({ publicId: survivor.publicId, id: survivor.patientId });
    expect(redirected.mergedFrom).toBe(duplicate.publicId);

    const resolved = await h.expectOk(await h.call(records, `/api/v1/patients/${duplicate.patientId}/resolve`));
    expect(resolved.patient.id).toBe(survivor.patientId);

    const survivorWorkspace = await h.expectOk(await h.call(records, `/api/v1/patients/${survivor.publicId}/workspace`));
    expect(survivorWorkspace.mergedIdentities.map((m: any) => m.id)).toContain(duplicate.patientId);
  });
});

describe("departmental patient pickers", () => {
  let patient: { patientId: string; publicId: string };
  let completedEncounterId: string;
  let activeEncounterId: string;
  let lab: Session;
  let pharmacist: Session;
  let radiographer: Session;

  beforeAll(async () => {
    [lab, pharmacist, radiographer] = await Promise.all([
      h.login("lab@medveris.local"),
      h.login("pharmacist@medveris.local"),
      h.login("radiographer@medveris.local"),
    ]);
    patient = await register(`Picker${run}`);
    const first = await h.post(reception, "/api/v1/encounters", { patientId: patient.patientId, type: "walk-in", reason: "Synthetic finished visit" }, 201);
    completedEncounterId = first.encounterId;
    // Finish the first visit through the clinical workflow so the patient has a completed and an active encounter.
    const opened = await h.expectOk(await h.call(clinician, `/api/v1/encounters/${completedEncounterId}`));
    let version = Number(opened.encounter.version);
    for (const state of ["in-progress", "completed"]) {
      const moved = await h.post(clinician, `/api/v1/encounters/${completedEncounterId}/transitions`, { state, expectedVersion: version }, 200);
      version = Number(moved.encounter.version);
    }
    const second = await h.post(reception, "/api/v1/encounters", { patientId: patient.patientId, type: "walk-in", reason: "Synthetic current visit" }, 201);
    activeEncounterId = second.encounterId;
  });

  it("lets departmental roles find a reception-registered patient that /patients/recent refuses them", async () => {
    for (const session of [lab, pharmacist, radiographer]) {
      expect((await h.call(session, "/api/v1/patients/recent")).status).toBe(403);
      const purposes = await h.expectOk(await h.call(session, "/api/v1/patients/discover/purposes"));
      expect(purposes.purposes).toContain("care");
      const found = await h.expectOk(await h.call(session, `/api/v1/patients/discover?q=Picker${run}&purpose=care`));
      expect(found.patients.map((p: any) => p.id)).toContain(patient.patientId);
    }
    const billing = await h.expectOk(await h.call(finance, `/api/v1/patients/discover?q=Picker${run}&purpose=billing`));
    expect(billing.patients.map((p: any) => p.id)).toContain(patient.patientId);
  });

  it("lists completed and active encounters for finance so invoices can attach to finished visits", async () => {
    const body = await h.expectOk(await h.call(finance, `/api/v1/patients/${patient.patientId}/encounters`));
    const byId = new Map(body.encounters.map((e: any) => [e.id, e.state]));
    expect(byId.get(completedEncounterId)).toBe("completed");
    expect(byId.has(activeEncounterId)).toBe(true);
    expect(body.encounters.every((e: any) => e.patientId === patient.patientId)).toBe(true);
  });

  it("lists encounters for clinical departmental roles and accepts the public ID", async () => {
    for (const session of [clinician, lab, pharmacist, radiographer]) {
      const body = await h.expectOk(await h.call(session, `/api/v1/patients/${patient.publicId}/encounters`));
      expect(body.encounters.map((e: any) => e.id)).toContain(activeEncounterId);
    }
  });

  it("denies roles without encounter or billing access and hides other facilities' patients", async () => {
    expect((await h.call(porter, `/api/v1/patients/${patient.patientId}/encounters`)).status).toBe(403);
    expect((await h.call(entebbe, `/api/v1/patients/${patient.patientId}/encounters`)).status).toBe(404);
  });

  it("creates an invoice without an encounter and against a completed encounter", async () => {
    const items = [{ description: "Synthetic picker consultation", quantity: 1, unitPrice: 10000 }];
    const unlinked = await h.post(finance, "/api/v1/invoices", { patientId: patient.patientId, items }, 201);
    expect(unlinked.invoice.id).toBeTruthy();
    const linked = await h.post(finance, "/api/v1/invoices", { patientId: patient.patientId, encounterId: completedEncounterId, items }, 201);
    expect(linked.invoice.id).toBeTruthy();
  });
});

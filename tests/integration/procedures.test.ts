import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Session } from "./support.js";

// WS6 procedures: the standard catalogue, the central decision (role, approval, consent, supervision),
// documentation against the procedure's own form, countersigning and review.
const h = createHarness("procedures");
const SIG = `data:image/png;base64,${"iVBORw0KGgo".padEnd(400, "A")}`;

let reception: Session;
let clinician: Session;
let nurse: Session;
let midwife: Session;
let director: Session;
let admin: Session;
let directorId = "";
let patientId = "";

const lpChecks = { identity: true, allergies: true, explained: true, contraindications: true, aseptic: true };
const lpValues = { position: "Lateral decubitus", level: "L3-L4", needle: "22G", attempts: 1, csf: "Clear", outcome: "Completed as planned", complications: "None" };

async function procedure(id: string) {
  return (await h.expectOk(await h.call(clinician, `/api/v1/procedures/${id}`))).record;
}

beforeAll(async () => {
  [reception, clinician, nurse, director, admin, midwife] = await Promise.all([
    h.login("reception@medveris.local"), h.login("clinician@medveris.local"), h.login("nurse@medveris.local"), h.login("md@medveris.local"), h.login("admin@medveris.local"),
    h.login("midwife@medveris.local"),
  ]);
  directorId = String((await h.expectOk(await h.call(director, "/api/v1/me"))).user.id);
  patientId = await h.registerPatient(reception);
  await h.post(admin, "/api/v1/procedures/catalog/standard", {});
});

afterAll(async () => {
  await h.sql.end({ timeout: 5 });
});

describe("catalogue", () => {
  it("loads the 24 standard procedures once and lets only the medical director edit them", async () => {
    const catalog = await h.expectOk(await h.call(nurse, "/api/v1/procedures/catalog"));
    expect(catalog.catalog.length).toBeGreaterThanOrEqual(24);
    const again = await h.post(admin, "/api/v1/procedures/catalog/standard", {});
    expect(again.added).toEqual([]);
    const sut = catalog.catalog.find((entry: any) => entry.code === "MED-SUT");
    expect((await h.call(admin, `/api/v1/procedures/catalog/${sut.id}`, { method: "PATCH", body: JSON.stringify({ supervision: "direct", reason: "Supervised suturing", expectedVersion: sut.version }) })).status).toBe(403);
    await h.expectOk(await h.call(director, `/api/v1/procedures/catalog/${sut.id}`, { method: "PATCH", body: JSON.stringify({ supervision: "direct", reason: "Junior staff suture under supervision", expectedVersion: sut.version }) }));
    expect((await h.call(director, `/api/v1/procedures/catalog/${sut.id}`, { method: "PATCH", body: JSON.stringify({ supervision: "none", reason: "Stale edit attempt", expectedVersion: sut.version }) })).status).toBe(409);
  });
});

describe("lumbar puncture: consent before starting", () => {
  let id = "";
  let version = 1;

  it("refuses to start without consent and says why", async () => {
    const created = await h.post(clinician, `/api/v1/patients/${patientId}/procedures`, { code: "MED-LP", indication: "Suspected meningitis" });
    id = created.procedure.id;
    const denied = await h.call(clinician, `/api/v1/procedures/${id}/transition`, { method: "POST", body: JSON.stringify({ to: "in_progress", expectedVersion: version }) });
    expect(denied.status).toBe(403);
    const body = await h.json(denied);
    expect(body.error.code).toBe("procedure_not_permitted");
    expect(body.error.details.reasons).toContain("Valid consent is required before this procedure.");
  });

  it("starts once consent is recorded, documents against its own form and completes", async () => {
    const consent = await h.post(clinician, `/api/v1/patients/${patientId}/clinical-consents`, { categoryCode: "procedure", procedureCode: "MED-LP" });
    await h.expectOk(await h.call(clinician, `/api/v1/clinical-consents/${consent.consent.id}/decision`, {
      method: "POST", body: JSON.stringify({ decision: "agree", signerType: "patient", capacity: "has_capacity", method: "digital", signature: SIG, risksExplained: "Headache, bleeding", alternativesExplained: "Imaging only", clinicianAttests: true, expectedVersion: 1 }),
    }));
    await h.expectOk(await h.call(clinician, `/api/v1/procedures/${id}/transition`, { method: "POST", body: JSON.stringify({ to: "in_progress", expectedVersion: version }) }));
    version = (await procedure(id)).version;
    const incomplete = await h.call(clinician, `/api/v1/procedures/${id}/documentation`, { method: "POST", body: JSON.stringify({ mode: "final", checks: { identity: true }, values: lpValues, expectedVersion: version }) });
    expect(incomplete.status).toBe(422);
    await h.expectOk(await h.call(clinician, `/api/v1/procedures/${id}/documentation`, { method: "POST", body: JSON.stringify({ mode: "draft", checks: lpChecks, values: { csf: "Clear" }, expectedVersion: version }) }));
    version = (await procedure(id)).version;
    const done = await h.expectOk(await h.call(clinician, `/api/v1/procedures/${id}/documentation`, { method: "POST", body: JSON.stringify({ mode: "final", checks: lpChecks, values: lpValues, expectedVersion: version }) }));
    expect(done.status).toBe("completed");
    const record = await procedure(id);
    expect(record.summary).toMatch(/CSF appearance: Clear/);
  });

  it("is reviewed by someone other than the performer", async () => {
    expect((await h.call(clinician, `/api/v1/procedures/${id}/review`, { method: "POST", body: JSON.stringify({ reason: "Self review attempt" }) })).status).toBe(403);
    await h.expectOk(await h.call(director, `/api/v1/procedures/${id}/review`, { method: "POST", body: JSON.stringify({ reason: "Indication and technique appropriate" }) }));
    const detail = await h.expectOk(await h.call(clinician, `/api/v1/procedures/${id}`));
    expect(detail.events.map((event: any) => event.action)).toEqual(expect.arrayContaining(["request", "transition.in_progress", "complete", "review"]));
  });
});

describe("approval and supervision", () => {
  // The midwife (who holds the nurse role) is used here because content.test.ts grants the shared
  // nurse account a temporary clinician role in the same test database.
  it("needs approval before a catheter, and a nurse cannot approve it", async () => {
    const nurse = midwife;
    const created = await h.post(nurse, `/api/v1/patients/${patientId}/procedures`, { code: "NUR-CATH", indication: "Urinary retention" });
    const id = created.procedure.id;
    const early = await h.call(nurse, `/api/v1/procedures/${id}/transition`, { method: "POST", body: JSON.stringify({ to: "in_progress", expectedVersion: 1 }) });
    expect(early.status).toBe(403);
    expect((await h.json(early)).error.details.reasons).toContain("This procedure must be approved first.");
    expect((await h.call(nurse, `/api/v1/procedures/${id}/transition`, { method: "POST", body: JSON.stringify({ to: "approved", expectedVersion: 1 }) })).status).toBe(403);
    await h.expectOk(await h.call(clinician, `/api/v1/procedures/${id}/transition`, { method: "POST", body: JSON.stringify({ to: "approved", expectedVersion: 1 }) }));
    // A catheter is high risk, so it also needs consent before it starts.
    const consent = await h.post(clinician, `/api/v1/patients/${patientId}/clinical-consents`, { categoryCode: "procedure", procedureCode: "NUR-CATH" });
    await h.expectOk(await h.call(clinician, `/api/v1/clinical-consents/${consent.consent.id}/decision`, {
      method: "POST", body: JSON.stringify({ decision: "agree", signerType: "patient", capacity: "has_capacity", method: "digital", signature: SIG, risksExplained: "Infection, discomfort", alternativesExplained: "Intermittent catheterisation", clinicianAttests: true, expectedVersion: 1 }),
    }));
    await h.expectOk(await h.call(nurse, `/api/v1/procedures/${id}/transition`, { method: "POST", body: JSON.stringify({ to: "in_progress", expectedVersion: 2 }) }));
  });

  it("names a supervisor for a supervised procedure, who alone countersigns it", async () => {
    const created = await h.post(clinician, `/api/v1/patients/${patientId}/procedures`, { code: "MED-SUT", indication: "Forearm laceration" });
    const id = created.procedure.id;
    const unnamed = await h.call(clinician, `/api/v1/procedures/${id}/transition`, { method: "POST", body: JSON.stringify({ to: "in_progress", expectedVersion: 1 }) });
    expect((await h.json(unnamed)).error.details.reasons).toContain("Name the supervising clinician for this procedure.");
    await h.expectOk(await h.call(clinician, `/api/v1/procedures/${id}/transition`, { method: "POST", body: JSON.stringify({ to: "in_progress", supervisorId: directorId, expectedVersion: 1 }) }));
    const checks = { identity: true, allergies: true, explained: true, aseptic: true };
    const values = { site: "Left forearm", length_cm: 3, material: "Nylon 4-0", anaesthesia: "Local infiltration", outcome: "Completed as planned", complications: "None" };
    await h.expectOk(await h.call(clinician, `/api/v1/procedures/${id}/documentation`, { method: "POST", body: JSON.stringify({ mode: "final", checks, values, expectedVersion: 2 }) }));
    expect((await h.call(clinician, `/api/v1/procedures/${id}/countersign`, { method: "POST" })).status).toBe(403);
    const queue = await h.expectOk(await h.call(director, "/api/v1/procedures/countersign-queue"));
    expect(queue.procedures.some((row: any) => row.id === id)).toBe(true);
    await h.expectOk(await h.call(director, `/api/v1/procedures/${id}/countersign`, { method: "POST" }));
    expect((await procedure(id)).countersignedBy).toBe(directorId);
  });
});

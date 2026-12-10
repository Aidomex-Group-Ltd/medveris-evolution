import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withContext } from "@medveris/db";
import { createHarness, KAMPALA_TENANT, type Session } from "./support.js";

// WS7 clinical consent: four-eyes document approval, the default inpatient rules, decisions with
// signatures, verification by someone else, withdrawal, voiding, hash-chained events and emergency
// exceptions reviewed by the medical director.
const h = createHarness("clinical-consent");
const SIG = `data:image/png;base64,${"iVBORw0KGgo".padEnd(400, "A")}`;
const run = crypto.randomUUID().slice(0, 4).toUpperCase();

let reception: Session;
let clinician: Session;
let nurse: Session;
let admin: Session;
let director: Session;
let otherFacility: Session;
let patientId = "";

const agree = (version: number, extra: Record<string, unknown> = {}) => ({
  decision: "agree", signerType: "patient", signerName: "Synthetic Patient", capacity: "has_capacity", method: "digital", signature: SIG,
  risksExplained: "Headache, bleeding, infection", alternativesExplained: "Imaging only, or no procedure", clinicianAttests: true, expectedVersion: version, ...extra,
});

beforeAll(async () => {
  [reception, clinician, nurse, admin, director] = await Promise.all([
    h.login("reception@medveris.local"), h.login("clinician@medveris.local"), h.login("nurse@medveris.local"), h.login("admin@medveris.local"), h.login("md@medveris.local"),
  ]);
  otherFacility = await h.login("clinician.b@medveris.local", "22222222-2222-4222-8222-222222222222", { facilitySlug: "entebbe-family" });
  patientId = await h.registerPatient(reception);
});

afterAll(async () => {
  await h.sql.end({ timeout: 5 });
});

describe("consent documents", () => {
  it("blocks submission with placeholders and needs a second person to approve", async () => {
    const sections = [{ key: "procedure", heading: "The procedure", text: "A lumbar puncture at [[facility name]] to test spinal fluid." }];
    const draft = await h.post(admin, "/api/v1/consent/documents", { code: `LP-${run}`, categoryCode: "procedure", title: "Lumbar puncture consent", sections });
    expect(draft.document.placeholders).toEqual(["facility name"]);
    expect((await h.call(admin, `/api/v1/consent/documents/${draft.document.id}/actions`, { method: "POST", body: JSON.stringify({ action: "submit" }) })).status).toBe(422);
    const ready = await h.post(admin, "/api/v1/consent/documents", { code: `LP-${run}`, categoryCode: "procedure", title: "Lumbar puncture consent", sections: [{ ...sections[0], text: "A lumbar puncture on the ward to test spinal fluid." }] });
    expect(ready.document.version).toBe(2);
    await h.expectOk(await h.call(admin, `/api/v1/consent/documents/${ready.document.id}/actions`, { method: "POST", body: JSON.stringify({ action: "submit" }) }));
    expect((await h.call(admin, `/api/v1/consent/documents/${ready.document.id}/actions`, { method: "POST", body: JSON.stringify({ action: "approve" }) })).status).toBe(403);
    expect((await h.call(nurse, "/api/v1/consent/documents", { method: "POST", body: JSON.stringify({ code: "X-1", categoryCode: "procedure", title: "Nurse document", sections }) })).status).toBe(403);
    const approved = await h.expectOk(await h.call(director, `/api/v1/consent/documents/${ready.document.id}/actions`, { method: "POST", body: JSON.stringify({ action: "approve" }) }));
    expect(approved.status).toBe("published");
  });
});

describe("requirements and decisions", () => {
  let consentId = "";

  it("applies the default inpatient policy until the facility sets its own", async () => {
    const rules = await h.expectOk(await h.call(clinician, "/api/v1/consent/requirements"));
    expect(["default-inpatient-pilot", "facility"]).toContain(rules.source);
    const check = await h.expectOk(await h.call(clinician, `/api/v1/patients/${patientId}/consent-check?trigger=procedure&procedureCode=MED-LP`));
    expect(check).toMatchObject({ applies: true, mode: "enforce", satisfied: false });
  });

  it("records an agreement with a signature and a hash-chained history, which then satisfies the rule", async () => {
    const presented = await h.post(clinician, `/api/v1/patients/${patientId}/clinical-consents`, { categoryCode: "procedure", procedureCode: "MED-LP" });
    consentId = presented.consent.id;
    const missingRisks = await h.call(clinician, `/api/v1/clinical-consents/${consentId}/decision`, { method: "POST", body: JSON.stringify(agree(1, { risksExplained: "" })) });
    expect(missingRisks.status).toBe(422);
    const decided = await h.expectOk(await h.call(clinician, `/api/v1/clinical-consents/${consentId}/decision`, { method: "POST", body: JSON.stringify(agree(1)) }));
    expect(decided.status).toBe("active");
    const check = await h.expectOk(await h.call(nurse, `/api/v1/patients/${patientId}/consent-check?trigger=procedure&procedureCode=MED-LP`));
    expect(check.satisfied).toBe(true);
    const detail = await h.expectOk(await h.call(nurse, `/api/v1/clinical-consents/${consentId}`));
    expect(detail.signatures).toHaveLength(1);
    expect(detail.signatures[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(detail.events.map((event: any) => event.action)).toEqual(["present", "decision.agree"]);
    expect(detail.events[1].hash).not.toBe(detail.events[0].hash);
    const [chain] = await withContext(h.sql, { tenantId: KAMPALA_TENANT, actorKind: "staff", roles: ["clinician"] }, (tx: any): Promise<any[]> =>
      tx`select prev_hash from consent_events where consent_id = ${consentId} and seq = 2`);
    expect(chain!.prevHash).toBe(detail.events[0].hash);
  });

  it("refuses a decision once made, and voids only for its obtainer or the medical director", async () => {
    expect((await h.call(clinician, `/api/v1/clinical-consents/${consentId}/decision`, { method: "POST", body: JSON.stringify(agree(2)) })).status).toBe(409);
    expect((await h.call(nurse, `/api/v1/clinical-consents/${consentId}/void`, { method: "POST", body: JSON.stringify({ reason: "Wrong patient selected" }) })).status).toBe(403);
  });

  it("withdraws consent, after which the rule is no longer met", async () => {
    await h.expectOk(await h.call(nurse, `/api/v1/clinical-consents/${consentId}/withdraw`, {
      method: "POST", body: JSON.stringify({ scope: "full", requestedBy: "patient", requesterName: "Synthetic Patient", verificationMethod: "Wristband checked", reason: "Changed her mind" }),
    }));
    const check = await h.expectOk(await h.call(nurse, `/api/v1/patients/${patientId}/consent-check?trigger=procedure&procedureCode=MED-LP`));
    expect(check.satisfied).toBe(false);
    const list = await h.expectOk(await h.call(nurse, `/api/v1/patients/${patientId}/clinical-consents`));
    expect(list.consents.find((row: any) => row.id === consentId).state).toBe("withdrawn");
  });

  it("needs a representative for a patient without capacity, and a witness for verbal consent", async () => {
    const presented = await h.post(clinician, `/api/v1/patients/${patientId}/clinical-consents`, { categoryCode: "procedure", procedureCode: "MED-LP" });
    const decide = (body: object) => h.call(clinician, `/api/v1/clinical-consents/${presented.consent.id}/decision`, { method: "POST", body: JSON.stringify(body) });
    expect((await decide(agree(1, { capacity: "lacks_capacity" }))).status).toBe(422);
    const representative = await h.post(nurse, `/api/v1/patients/${patientId}/consent-representatives`, {
      name: "Synthetic Relative", relationship: "Brother", authorityBasis: "clinical_next_of_kin", verificationMethod: "National ID seen",
    });
    expect((await decide(agree(1, { signerType: "representative", capacity: "lacks_capacity", representativeId: representative.representative.id, method: "verbal", signature: null }))).status).toBe(422);
    const ok = await decide(agree(1, { signerType: "representative", capacity: "lacks_capacity", representativeId: representative.representative.id, method: "verbal", signature: null, witnessName: "Sr. Synthetic" }));
    expect(ok.status).toBe(200);
  });
});

describe("verification and exceptions", () => {
  it("has an information-sharing authorization verified by someone other than its obtainer", async () => {
    const presented = await h.post(clinician, `/api/v1/patients/${patientId}/clinical-consents`, { categoryCode: "information_sharing" });
    const decided = await h.expectOk(await h.call(clinician, `/api/v1/clinical-consents/${presented.consent.id}/decision`, {
      method: "POST", body: JSON.stringify(agree(1, { risksExplained: "", alternativesExplained: "" })),
    }));
    expect(decided.status).toBe("signed");
    expect((await h.call(clinician, `/api/v1/clinical-consents/${presented.consent.id}/verify`, { method: "POST" })).status).toBe(403);
    await h.expectOk(await h.call(director, `/api/v1/clinical-consents/${presented.consent.id}/verify`, { method: "POST" }));
  });

  it("allows an emergency exception only where the rule permits, reviewed by the medical director", async () => {
    // A patient with no consent on record, so only the exception can satisfy the rule.
    const patientId = await h.registerPatient(reception);
    const exception = { trigger: "procedure", procedureCode: "MED-LP", emergency: "Suspected meningitis, deteriorating fast", intervention: "Lumbar puncture", reasonNoConsent: "Unconscious, no relative reachable", justification: "Treatment cannot wait for a relative", hours: 6 };
    expect((await h.call(clinician, `/api/v1/patients/${patientId}/consent-exceptions`, { method: "POST", body: JSON.stringify({ ...exception, trigger: "research", procedureCode: null }) })).status).toBe(403);
    expect((await h.call(clinician, `/api/v1/patients/${patientId}/consent-exceptions`, { method: "POST", body: JSON.stringify({ ...exception, hours: 30 }) })).status).toBe(422);
    const created = await h.post(clinician, `/api/v1/patients/${patientId}/consent-exceptions`, exception);
    const check = await h.expectOk(await h.call(clinician, `/api/v1/patients/${patientId}/consent-check?trigger=procedure&procedureCode=MED-LP`));
    expect(check).toMatchObject({ satisfied: true });
    expect(check.message).toContain(created.exception.reference);
    const pending = await h.expectOk(await h.call(director, "/api/v1/consent-exceptions?review=pending"));
    expect(pending.exceptions.some((row: any) => row.id === created.exception.id)).toBe(true);
    expect((await h.call(clinician, `/api/v1/consent-exceptions/${created.exception.id}/review`, { method: "POST", body: JSON.stringify({ outcome: "appropriate", note: "Reviewed" }) })).status).toBe(403);
    await h.expectOk(await h.call(director, `/api/v1/consent-exceptions/${created.exception.id}/review`, { method: "POST", body: JSON.stringify({ outcome: "appropriate", note: "Clinically justified" }) }));
    expect((await h.call(director, `/api/v1/consent-exceptions/${created.exception.id}/review`, { method: "POST", body: JSON.stringify({ outcome: "concerns", note: "Second look" }) })).status).toBe(409);
  });

  it("keeps consent inside the facility", async () => {
    expect((await h.call(otherFacility, `/api/v1/patients/${patientId}/clinical-consents`)).status).toBe(404);
    expect((await h.call(reception, `/api/v1/patients/${patientId}/clinical-consents`)).status).toBe(403);
  });
});

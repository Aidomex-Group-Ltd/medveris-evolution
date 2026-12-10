import { describe, expect, it } from "vitest";
import {
  canConsentTransition, checkConsentTemplateAction, consentEventCanonical, consentPlaceholders, consentRecordState, consentStatusAfterDecision,
  evaluateConsentRequirement, representativeNeedsDocument, signatureImage, validateConsentDecision, validateConsentTemplate, validateConsentWithdrawal,
  type ConsentCategory, type ConsentRequirement,
} from "@medveris/domain";

// Cases carried over from the HMS consent_policy tests.
const NOW = new Date("2026-12-06T10:00:00Z");
const SIG = `data:image/png;base64,${"A".repeat(400)}`;
const procedure: ConsentCategory = { code: "procedure", kind: "clinical", signatureRequired: true, witnessRequired: false, verificationRequired: false, defaultValidityDays: 30 };
const transfusion: ConsentCategory = { ...procedure, code: "transfusion", witnessRequired: true };
const sharing: ConsentCategory = { code: "information_sharing", kind: "authorization", signatureRequired: true, witnessRequired: false, verificationRequired: true, defaultValidityDays: 180 };
const agree = { decision: "agree", signerType: "patient", capacity: "has_capacity", method: "digital", signature: SIG, risksExplained: "Bleeding, infection", alternativesExplained: "No procedure", clinicianAttests: true };

describe("lifecycle", () => {
  it("allows only listed moves, keeps final states final and computes expiry", () => {
    expect(canConsentTransition("presented", "active")).toBe(true);
    expect(canConsentTransition("active", "withdrawn")).toBe(true);
    expect(canConsentTransition("withdrawn", "active")).toBe(false);
    expect(canConsentTransition("voided", "active")).toBe(false);
    expect(canConsentTransition("declined", "active")).toBe(false);
    expect(consentRecordState({ status: "active", validFrom: "2026-12-01 10:00:00", expiresAt: "2026-12-05 10:00:00" }, NOW)).toBe("expired");
    expect(consentRecordState({ status: "active", validFrom: "2026-12-01 10:00:00", expiresAt: "2026-12-31 10:00:00" }, NOW)).toBe("active");
  });
});

describe("consent documents", () => {
  it("validates sections and requires approval by someone other than the author or submitter", () => {
    expect(validateConsentTemplate({ title: "Consent", body: { sections: [] } })).toMatchObject({ ok: false, field: "sections" });
    expect(validateConsentTemplate({ title: "A consent form", language: "fr", body: { sections: [{ heading: "h", text: "long enough text" }] } })).toMatchObject({ ok: false, field: "language" });
    expect(validateConsentTemplate({ title: "A consent form", body: { sections: [{ key: "a", heading: "h", text: "long enough text" }, { key: "a", heading: "h", text: "long enough text" }] } }).ok).toBe(false);
    const author = { id: "u1", canEdit: true, canApprove: true };
    const director = { id: "u2", canEdit: true, canApprove: true };
    expect(checkConsentTemplateAction({ status: "draft", authorId: "u1" }, "submit", author)).toEqual({ to: "submitted" });
    expect(checkConsentTemplateAction({ status: "draft", authorId: "u1" }, "submit", { id: "n", canEdit: false, canApprove: false })).toMatchObject({ status: 403 });
    expect(checkConsentTemplateAction({ status: "submitted", authorId: "u1", submittedBy: "u1" }, "approve", author)).toMatchObject({ status: 403 });
    expect(checkConsentTemplateAction({ status: "submitted", authorId: "u3", submittedBy: "u2" }, "approve", director)).toMatchObject({ status: 403 });
    expect(checkConsentTemplateAction({ status: "submitted", authorId: "u1", submittedBy: "u1" }, "approve", director)).toEqual({ to: "published" });
    expect(checkConsentTemplateAction({ status: "draft", authorId: "u1" }, "approve", director)).toMatchObject({ status: 409 });
    expect(checkConsentTemplateAction({ status: "draft", authorId: "u1" }, "retire", director)).toMatchObject({ status: 409 });
  });

  it("finds placeholders that block submission", () => {
    expect(consentPlaceholders([{ key: "a", heading: "x", text: "Admitted to [[facility name]] by [[team]]" }])).toEqual(["facility name", "team"]);
    expect(consentPlaceholders([{ key: "a", heading: "x", text: "no placeholders here" }])).toEqual([]);
  });
});

describe("decisions", () => {
  it("checks signature images", () => {
    expect("base64" in signatureImage(SIG)).toBe(true);
    expect("error" in signatureImage("data:image/jpeg;base64,AAAA")).toBe(true);
    expect("error" in signatureImage("data:image/png;base64,AAAA")).toBe(true);
    expect("error" in signatureImage(`data:image/png;base64,${"A".repeat(300000)}`)).toBe(true);
  });

  it("checks capacity, representative, risks, method, witness and attestation", () => {
    expect(validateConsentDecision(agree, procedure).ok).toBe(true);
    expect(validateConsentDecision({ ...agree, capacity: "lacks_capacity" }, procedure)).toMatchObject({ field: "capacity" });
    expect(validateConsentDecision({ ...agree, signerType: "representative" }, procedure)).toMatchObject({ field: "representativeId" });
    const representative = { status: "active", authorityBasis: "clinical_next_of_kin", expiresAt: null };
    expect(validateConsentDecision({ ...agree, signerType: "representative", capacity: "lacks_capacity" }, procedure, representative).ok).toBe(true);
    expect(validateConsentDecision({ ...agree, signerType: "representative", capacity: "lacks_capacity" }, procedure, { ...representative, status: "revoked" })).toMatchObject({ field: "representativeId" });
    expect(validateConsentDecision({ ...agree, risksExplained: "" }, procedure)).toMatchObject({ field: "risksExplained" });
    expect(validateConsentDecision({ ...agree, signature: null }, procedure)).toMatchObject({ field: "signature" });
    expect(validateConsentDecision({ ...agree, method: "physical", signature: null }, procedure)).toMatchObject({ field: "scanDocumentId" });
    expect(validateConsentDecision({ ...agree, method: "verbal" }, procedure)).toMatchObject({ field: "witnessName" });
    expect(validateConsentDecision({ ...agree, method: "verbal", witnessName: "Sr. Akello" }, procedure).ok).toBe(true);
    expect(validateConsentDecision({ ...agree, method: "verbal", witnessName: "Sr. Akello" }, transfusion)).toMatchObject({ field: "method" });
    expect(validateConsentDecision(agree, transfusion)).toMatchObject({ field: "witnessName" });
    expect(validateConsentDecision({ ...agree, witnessName: "Sr. Akello" }, transfusion)).toMatchObject({ field: "witnessSignature" });
    expect(validateConsentDecision({ ...agree, witnessName: "Sr. Akello", witnessSignature: SIG }, transfusion).ok).toBe(true);
    expect(validateConsentDecision({ ...agree, clinicianAttests: false }, procedure)).toMatchObject({ field: "clinicianAttests" });
    expect(validateConsentDecision({ ...agree, validDays: 31 }, procedure)).toMatchObject({ field: "validDays" });
    expect(validateConsentDecision({ decision: "decline", signerType: "patient", capacity: "has_capacity", method: "digital", clinicianAttests: true, decisionNote: "Religious grounds" }, transfusion).ok).toBe(true);
    expect([consentStatusAfterDecision("agree", procedure), consentStatusAfterDecision("agree", sharing), consentStatusAfterDecision("decline", procedure), consentStatusAfterDecision("defer", procedure)])
      .toEqual(["active", "signed", "declined", "deferred"]);
  });
});

describe("withdrawal, representatives, requirements and events", () => {
  it("validates withdrawal and representative documents", () => {
    const withdrawal = { scope: "full", requestedBy: "patient", requesterName: "Jane", verificationMethod: "Patient wristband" };
    expect(validateConsentWithdrawal(withdrawal, { status: "active" }).ok).toBe(true);
    expect(validateConsentWithdrawal(withdrawal, { status: "declined" })).toMatchObject({ status: 409 });
    expect(validateConsentWithdrawal({ ...withdrawal, scope: "partial" }, { status: "active" })).toMatchObject({ field: "scopeText" });
    expect(representativeNeedsDocument("legal_guardian")).toBe(true);
    expect(representativeNeedsDocument("clinical_next_of_kin")).toBe(false);
  });

  it("evaluates enforce and warn rules, exceptions and scope", () => {
    const rules: ConsentRequirement[] = [
      { id: "r1", department: "inpatient", trigger: "procedure", procedureCode: "MED-LP", categoryCode: "procedure", mode: "enforce", emergencyException: true, graceHours: 0 },
      { id: "r2", department: "inpatient", trigger: "admission", procedureCode: null, categoryCode: "general_treatment", mode: "warn", emergencyException: true, graceHours: 24 },
      { id: "r3", department: "inpatient", trigger: "research", procedureCode: null, categoryCode: "research", mode: "enforce", emergencyException: false, graceHours: 0 },
    ];
    const base = { requirements: rules, consents: [], exceptions: [], department: "inpatient", now: NOW };
    expect(evaluateConsentRequirement({ ...base, department: "outpatient", trigger: "procedure", procedureCode: "MED-LP" }).applies).toBe(false);
    expect(evaluateConsentRequirement({ ...base, trigger: "procedure", procedureCode: "NUR-VIT" }).applies).toBe(false);
    expect(evaluateConsentRequirement({ ...base, trigger: "procedure", procedureCode: "MED-LP" })).toMatchObject({ applies: true, mode: "enforce", satisfied: false });
    const consent = { categoryCode: "procedure", procedureCode: "MED-LP", procedureId: null, status: "active", validFrom: "2026-12-05 10:00:00", expiresAt: "2026-12-20 10:00:00" };
    expect(evaluateConsentRequirement({ ...base, consents: [consent], trigger: "procedure", procedureCode: "MED-LP" }).satisfied).toBe(true);
    expect(evaluateConsentRequirement({ ...base, consents: [{ ...consent, procedureId: "other" }], trigger: "procedure", procedureCode: "MED-LP", procedureId: "p1" }).satisfied).toBe(false);
    expect(evaluateConsentRequirement({ ...base, consents: [{ ...consent, status: "withdrawn" }], trigger: "procedure", procedureCode: "MED-LP" }).satisfied).toBe(false);
    const exception = { reference: "CEX-1", trigger: "procedure", procedureCode: "MED-LP", expiresAt: "2026-12-06 20:00:00" };
    const viaException = evaluateConsentRequirement({ ...base, exceptions: [exception], trigger: "procedure", procedureCode: "MED-LP" });
    expect(viaException.satisfied).toBe(true);
    expect(viaException.message).toMatch(/CEX-1/);
    expect(evaluateConsentRequirement({ ...base, exceptions: [{ ...exception, expiresAt: "2026-12-06 09:00:00" }], trigger: "procedure", procedureCode: "MED-LP" }).satisfied).toBe(false);
    expect(evaluateConsentRequirement({ ...base, exceptions: [{ ...exception, trigger: "research", procedureCode: null }], trigger: "research" }).satisfied).toBe(false);
    expect(evaluateConsentRequirement({ ...base, trigger: "admission", admittedAt: "2026-12-06 02:00:00" })).toMatchObject({ mode: "warn", satisfied: false, overdue: false });
    expect(evaluateConsentRequirement({ ...base, trigger: "admission", admittedAt: "2026-12-04 02:00:00" }).overdue).toBe(true);
  });

  it("chains every event field and the previous hash", () => {
    const event = { consentId: "c", seq: 2, action: "withdraw", fromStatus: "active", toStatus: "withdrawn", reason: "r", actorId: "u", createdAt: "t", prevHash: "h1" };
    expect(consentEventCanonical(event)).not.toBe(consentEventCanonical({ ...event, prevHash: "h2" }));
    expect(consentEventCanonical(event)).not.toBe(consentEventCanonical({ ...event, reason: "x" }));
  });
});

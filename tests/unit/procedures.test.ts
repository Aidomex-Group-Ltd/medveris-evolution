import { describe, expect, it } from "vitest";
import {
  canProcedureTransition, decideProcedure, procedureFormFor, summarizeProcedure, systemProcedureCatalog, validateProcedureForm, validateProcedureRecord,
  type ProcedureDecisionInput,
} from "@medveris/domain";

// Cases carried over from the HMS procedure_rules tests, adapted to Medveris roles.
describe("catalogue and forms", () => {
  it("starts with the 24 HMS procedures, each with a valid form", () => {
    const catalog = systemProcedureCatalog();
    expect(catalog).toHaveLength(24);
    for (const entry of catalog) expect(validateProcedureForm(entry.form).ok, entry.code).toBe(true);
    expect(catalog.find((entry) => entry.code === "NUR-DRS")!.eligibleRoles).toContain("nurse");
    expect(catalog.find((entry) => entry.code === "MED-LP")).toMatchObject({ riskClass: "high", requiresConsent: true });
    expect(catalog.find((entry) => entry.code === "NUR-CATH")).toMatchObject({ requiresApproval: true });
  });

  it("gives each procedure its own checks and fields plus the common outcome", () => {
    const lp = procedureFormFor("MED-LP");
    expect(lp.checks.some((check) => check.key === "identity")).toBe(true);
    expect(lp.checks.some((check) => check.key === "contraindications")).toBe(true);
    expect(lp.fields.some((field) => field.key === "csf")).toBe(true);
    expect(lp.fields.some((field) => field.key === "outcome")).toBe(true);
    expect(procedureFormFor("NUR-DRS").fields.map((field) => field.key)).not.toEqual(lp.fields.map((field) => field.key));
  });

  it("refuses a form without the outcome fields or the identity check", () => {
    const form = procedureFormFor("NUR-DRS");
    expect(validateProcedureForm({ ...form, fields: form.fields.filter((field) => field.key !== "outcome") })).toMatchObject({ ok: false, field: "fields" });
    expect(validateProcedureForm({ ...form, checks: [] })).toMatchObject({ ok: false, field: "checks" });
  });
});

describe("documentation", () => {
  it("is lenient for drafts and strict for final records", () => {
    const form = procedureFormFor("NUR-IVC");
    expect(validateProcedureRecord(form, { values: { gauge: "20G" } }, "draft").ok).toBe(true);
    expect(validateProcedureRecord(form, { values: {} }, "final")).toMatchObject({ ok: false, field: "checks.identity" });
    const allChecks = Object.fromEntries(form.checks.map((check) => [check.key, true]));
    expect(validateProcedureRecord(form, { checks: allChecks, values: { site: "Forearm" } })).toMatchObject({ field: "values.gauge" });
    const good = { site: "Forearm", gauge: "20G", attempts: 1, patent: true, outcome: "Completed as planned", complications: "None" };
    expect(validateProcedureRecord(form, { checks: allChecks, values: { ...good, attempts: 9 } })).toMatchObject({ field: "values.attempts" });
    expect(validateProcedureRecord(form, { checks: allChecks, values: { ...good, gauge: "30G" } })).toMatchObject({ field: "values.gauge" });
    const ok = validateProcedureRecord(form, { checks: allChecks, values: good });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.summary).toMatch(/Gauge: 20G/);
      expect(ok.value.summary).toMatch(/Flushed and patent: yes/);
    }
    expect(summarizeProcedure(form, {})).toBe("");
  });

  it("follows the HMS lifecycle", () => {
    expect(canProcedureTransition("requested", "in_progress")).toBe(true);
    expect(canProcedureTransition("completed", "reviewed")).toBe(true);
    expect(canProcedureTransition("reviewed", "in_progress")).toBe(false);
    expect(canProcedureTransition("cancelled", "requested")).toBe(false);
  });
});

describe("the procedure decision", () => {
  const base: ProcedureDecisionInput = {
    action: "start",
    entry: { active: true, eligibleRoles: ["clinician"], requiresApproval: false, requiresOrder: false, requiresConsent: false, supervision: "none", privilegeCode: null },
    roles: ["clinician"], privilegeActive: false, credentialVerified: false, privilegeSupervised: false, supervisorNamed: false, approved: false, ordered: false, consentSatisfied: false,
  };

  it("allows an eligible performer with nothing else required", () => {
    expect(decideProcedure(base)).toMatchObject({ allowed: true, reasons: [], countersignRequired: false });
  });

  it("denies by default and says every reason", () => {
    const decision = decideProcedure({
      ...base, roles: ["nurse"],
      entry: { ...base.entry, active: false, privilegeCode: "LP", requiresApproval: true, requiresOrder: true, requiresConsent: true, supervision: "direct" },
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reasons).toHaveLength(8);
    expect(decision.countersignRequired).toBe(true);
  });

  it("clears each condition when met", () => {
    const decision = decideProcedure({
      ...base, entry: { ...base.entry, privilegeCode: "LP", requiresApproval: true, requiresOrder: true, requiresConsent: true, supervision: "direct" },
      privilegeActive: true, credentialVerified: true, approved: true, ordered: true, consentSatisfied: true, supervisorNamed: true,
    });
    expect(decision).toMatchObject({ allowed: true, countersignRequired: true });
  });

  it("lets only clinicians or the medical director approve and review", () => {
    expect(decideProcedure({ ...base, action: "approve", roles: ["nurse"], entry: { ...base.entry, eligibleRoles: ["nurse"] } }).allowed).toBe(false);
    expect(decideProcedure({ ...base, action: "review", roles: ["medical_director", "clinician"] }).allowed).toBe(true);
  });
});

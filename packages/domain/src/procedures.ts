/**
 * Procedures catalogue, documentation forms and the procedure decision, ported from the HMS procedure
 * rules. Each of the 24 HMS procedures has its own form: safety checks that must all be confirmed,
 * procedure-specific fields, and a common outcome block. Eligibility uses Medveris roles; privileges,
 * credentials, supervision, approval, order and consent are checked by decideProcedure, deny by default.
 * The form definitions and procedure list are taken verbatim from HMS.
 */

export type ProcedureDiscipline = "nursing" | "midwifery" | "clinical" | "medical";
export const FIELD_TYPES = ["text", "textarea", "number", "select", "boolean", "datetime"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export interface FormField { key: string; label: string; type: FieldType; required?: boolean; options?: string[]; unit?: string; min?: number; max?: number }
export interface ProcedureForm { checks: Array<{ key: string; label: string }>; fields: FormField[] }

export const RISK_CLASSES = ["low", "moderate", "high"] as const;
export const SUPERVISION_LEVELS = ["none", "indirect", "direct"] as const;
/** Medveris roles that may be eligible to perform procedures. */
export const PROCEDURE_ROLES = ["nurse", "midwife", "clinician", "specialist_clinician", "medical_director"] as const;

const t = (key: string, label: string, o: Partial<FormField> = {}): FormField => ({ key, label, type: "text", ...o });
const ta = (key: string, label: string, o: Partial<FormField> = {}): FormField => ({ key, label, type: "textarea", ...o });
const n = (key: string, label: string, unit: string, min: number, max: number, o: Partial<FormField> = {}): FormField => ({ key, label, type: "number", unit, min, max, ...o });
const s = (key: string, label: string, options: string[], o: Partial<FormField> = {}): FormField => ({ key, label, type: "select", options, ...o });
const b = (key: string, label: string, o: Partial<FormField> = {}): FormField => ({ key, label, type: "boolean", ...o });
const R = { required: true };

export const PROCEDURE_LIST: Readonly<Record<ProcedureDiscipline, ReadonlyArray<{ code: string; name: string; category: string; requiresApproval?: boolean }>>> = {
  nursing: [
    { code: "NUR-DRS", name: "Wound dressing", category: "Wound care" },
    { code: "NUR-INJ", name: "Injection (IM / IV / SC)", category: "Medication" },
    { code: "NUR-CATH", name: "Urinary catheter insertion / care", category: "Bedside", requiresApproval: true },
    { code: "NUR-IVC", name: "IV cannulation", category: "Bedside" },
    { code: "NUR-VIT", name: "Vital signs monitoring", category: "Observation" },
    { code: "NUR-MED", name: "Medication administration", category: "Medication" },
    { code: "NUR-OBS", name: "Nursing observation round", category: "Observation" },
    { code: "NUR-NEB", name: "Nebulisation", category: "Bedside" },
  ],
  midwifery: [
    { code: "MID-ANC", name: "Antenatal assessment", category: "Antenatal" },
    { code: "MID-MAT", name: "Maternal observations", category: "Antenatal" },
    { code: "MID-LAB", name: "Labour monitoring (partograph)", category: "Labour" },
    { code: "MID-DEL", name: "Delivery documentation", category: "Labour" },
    { code: "MID-PNC", name: "Postnatal assessment", category: "Postnatal" },
    { code: "MID-NBN", name: "Newborn observations", category: "Newborn" },
  ],
  clinical: [
    { code: "CLN-ASM", name: "Clinical assessment", category: "Assessment" },
    { code: "CLN-MIN", name: "Minor procedure (incision & drainage, suturing)", category: "Minor procedure" },
    { code: "CLN-DXP", name: "Diagnostic procedure", category: "Diagnostic" },
    { code: "CLN-TRT", name: "Treatment intervention", category: "Treatment" },
    { code: "CLN-REF", name: "Referral", category: "Referral" },
  ],
  medical: [
    { code: "MED-MIN", name: "Minor surgical procedure", category: "Surgical", requiresApproval: false },
    { code: "MED-LP", name: "Lumbar puncture", category: "Diagnostic" },
    { code: "MED-ASP", name: "Aspiration / drainage", category: "Diagnostic" },
    { code: "MED-SUT", name: "Complex wound repair", category: "Surgical" },
    { code: "MED-OTH", name: "Other procedure (specify)", category: "Other" },
  ],
};

export const STANDARD_CHECKS: ReadonlyArray<{ key: string; label: string }> = [
  { key: "identity", label: "Patient identity confirmed with two identifiers" },
  { key: "allergies", label: "Allergies checked" },
  { key: "explained", label: "Procedure explained and the patient agrees" },
];
export const OUTCOME_FIELDS: readonly FormField[] = [
  s("outcome", "Outcome", ["Completed as planned", "Partially completed", "Abandoned"], R),
  s("complications", "Complications", ["None", "Minor", "Significant (escalated)"], R),
  ta("complication_details", "Complication details"),
  ta("post_instructions", "Aftercare / instructions"),
];

const FORMS: Readonly<Record<string, { checks: Array<[string, string]>; fields: FormField[] }>> = {
  "NUR-DRS": { checks: [["hand_hygiene", "Hand hygiene and clean technique"]], fields: [
    t("site", "Wound site", R), s("wound_type", "Wound type", ["Surgical", "Traumatic", "Pressure injury", "Burn", "Diabetic foot", "Leg ulcer", "Other"], R),
    n("length_cm", "Length", "cm", 0, 100), n("width_cm", "Width", "cm", 0, 100),
    s("exudate", "Exudate", ["None", "Low", "Moderate", "High"], R), s("infection", "Signs of infection", ["None", "Suspected", "Present (escalated)"], R),
    t("cleansing", "Cleansing solution"), t("dressing", "Dressing applied", R), t("next_due", "Next dressing due"),
  ] },
  "NUR-INJ": { checks: [["prescription", "Valid prescription checked: right drug, dose, route, time"]], fields: [
    t("medication", "Medicine", R), t("dose", "Dose", R), s("route", "Route", ["IM", "IV", "SC", "ID"], R), t("site", "Injection site", R),
    t("batch", "Batch number"), s("reaction", "Reaction observed", ["None", "Local", "Systemic (escalated)"], R),
  ] },
  "NUR-CATH": { checks: [["aseptic", "Aseptic technique"], ["indication_valid", "Indication documented and current"]], fields: [
    s("catheter_type", "Procedure", ["Indwelling urethral insertion", "Catheter change", "Catheter care", "Intermittent catheterisation", "Removal"], R),
    n("size_fr", "Catheter size", "Fr", 6, 26), n("balloon_ml", "Balloon", "ml", 0, 30), n("residual_ml", "Residual urine", "ml", 0, 5000),
    s("urine", "Urine appearance", ["Clear", "Concentrated", "Cloudy", "Haematuria", "None drained"], R),
  ] },
  "NUR-IVC": { checks: [["hand_hygiene", "Hand hygiene and skin prepared"]], fields: [
    s("site", "Site", ["Dorsum of hand", "Forearm", "Antecubital fossa", "Other"], R), s("gauge", "Gauge", ["14G", "16G", "18G", "20G", "22G", "24G"], R),
    n("attempts", "Attempts", "", 1, 5, R), b("patent", "Flushed and patent", R), n("vip", "VIP score", "", 0, 5),
  ] },
  "NUR-VIT": { checks: [], fields: [
    b("recorded", "Observations recorded in the observation chart", R), n("news2", "NEWS2 score", "", 0, 20, R),
    s("escalation", "Escalation", ["Not needed", "Nurse in charge informed", "Doctor informed", "Rapid response called"], R),
  ] },
  "NUR-MED": { checks: [["prescription", "Valid prescription checked: right patient, drug, dose, route, time"]], fields: [
    t("medication", "Medicine", R), t("dose", "Dose", R), s("route", "Route", ["Oral", "Sublingual", "Topical", "Inhaled", "PR", "PV", "Eye/ear/nose", "Other"], R),
    { key: "given_at", label: "Time given", type: "datetime", required: true }, b("mar", "Recorded on the MAR", R),
  ] },
  "NUR-OBS": { checks: [], fields: [
    s("condition", "General condition", ["Stable", "Improving", "Deteriorating (escalated)"], R), n("pain", "Pain score", "/10", 0, 10, R),
    b("pressure_areas", "Pressure areas checked"), b("fluids", "Fluid balance up to date"), ta("concerns", "Concerns"),
  ] },
  "NUR-NEB": { checks: [["prescription", "Valid prescription checked"]], fields: [
    t("medication", "Medicine and dose", R), n("duration_min", "Duration", "min", 1, 60, R), n("spo2_before", "SpO₂ before", "%", 50, 100), n("spo2_after", "SpO₂ after", "%", 50, 100),
    s("response", "Response", ["Improved", "No change", "Worse (escalated)"], R),
  ] },
  "MID-ANC": { checks: [], fields: [
    n("gestation_weeks", "Gestation", "weeks", 4, 44, R), n("fundal_height", "Fundal height", "cm", 0, 50), s("presentation", "Presentation", ["Not yet assessable", "Cephalic", "Breech", "Transverse", "Oblique"]),
    n("fhr", "Fetal heart rate", "bpm", 60, 220), s("urine_protein", "Urine protein", ["Negative", "Trace", "+", "++", "+++"]), s("oedema", "Oedema", ["None", "Pedal", "Generalised"]),
  ] },
  "MID-MAT": { checks: [], fields: [
    n("sbp", "Systolic BP", "mmHg", 50, 260, R), n("dbp", "Diastolic BP", "mmHg", 30, 160, R), n("pulse", "Pulse", "bpm", 30, 220, R), n("temp", "Temperature", "°C", 33, 43),
    s("bleeding", "Vaginal bleeding", ["None", "Spotting", "Moderate", "Heavy (escalated)"], R),
  ] },
  "MID-LAB": { checks: [], fields: [
    n("dilation", "Cervical dilatation", "cm", 0, 10, R), n("contractions", "Contractions", "per 10 min", 0, 10, R), n("fhr", "Fetal heart rate", "bpm", 60, 220, R),
    s("membranes", "Membranes / liquor", ["Intact", "Ruptured, clear", "Ruptured, meconium", "Ruptured, blood-stained"], R), n("descent", "Descent", "fifths palpable", 0, 5),
    b("partograph", "Plotted on the partograph", R),
  ] },
  "MID-DEL": { checks: [["uterotonic", "Uterotonic given per protocol (or reason recorded)"]], fields: [
    s("mode", "Mode of birth", ["Spontaneous vaginal", "Assisted vaginal", "Caesarean (record by theatre team)"], R), { key: "birth_time", label: "Time of birth", type: "datetime", required: true },
    s("placenta", "Placenta", ["Complete", "Incomplete (escalated)", "Retained (escalated)"], R), n("ebl_ml", "Estimated blood loss", "ml", 0, 5000, R),
    s("perineum", "Perineum", ["Intact", "1st degree tear", "2nd degree tear", "3rd/4th degree tear (escalated)", "Episiotomy"], R),
  ] },
  "MID-PNC": { checks: [], fields: [
    n("days", "Days since birth", "days", 0, 60, R), s("uterus", "Uterus", ["Well contracted", "Boggy (escalated)", "Not palpable"]), s("lochia", "Lochia", ["Normal", "Heavy (escalated)", "Offensive (escalated)"]),
    s("breasts", "Breasts / feeding", ["No problems", "Engorged", "Cracked nipples", "Mastitis suspected"]), s("mood", "Mood", ["Well", "Low mood", "Concern (referred)"]),
  ] },
  "MID-NBN": { checks: [], fields: [
    n("apgar1", "Apgar at 1 min", "", 0, 10), n("apgar5", "Apgar at 5 min", "", 0, 10), n("weight_g", "Weight", "g", 300, 7000, R), n("temp", "Temperature", "°C", 30, 42, R),
    s("feeding", "Feeding", ["Breastfeeding well", "Needs support", "Not feeding (escalated)"], R), s("cord", "Cord", ["Clean and dry", "Bleeding", "Signs of infection"]), b("vitamin_k", "Vitamin K given"),
  ] },
  "CLN-ASM": { checks: [], fields: [ta("complaint", "Presenting complaint", R), ta("examination", "Examination findings", R), t("impression", "Impression", R), ta("plan", "Plan")] },
  "CLN-MIN": { checks: [["aseptic", "Aseptic technique"]], fields: [
    s("procedure", "Procedure", ["Incision and drainage", "Suturing", "Foreign body removal", "Other"], R), t("site", "Site", R),
    s("anaesthesia", "Anaesthesia", ["None", "Local infiltration", "Ring block"], R), t("agent_dose", "Agent and dose"), t("sutures", "Sutures / material"), b("specimen", "Specimen sent"),
  ] },
  "CLN-DXP": { checks: [], fields: [t("test", "Test / procedure performed", R), ta("result", "Result", R)] },
  "CLN-TRT": { checks: [], fields: [t("intervention", "Intervention", R), s("response", "Response", ["Improved", "No change", "Worse (escalated)"], R)] },
  "CLN-REF": { checks: [], fields: [t("referred_to", "Referred to", R), ta("reason", "Reason", R), s("urgency", "Urgency", ["Routine", "Urgent", "Emergency"], R)] },
  "MED-MIN": { checks: [["aseptic", "Aseptic technique"], ["site_marked", "Site confirmed"]], fields: [
    t("procedure", "Procedure performed", R), s("anaesthesia", "Anaesthesia", ["None", "Local", "Regional block"], R), ta("findings", "Findings", R),
    n("ebl_ml", "Estimated blood loss", "ml", 0, 2000), b("specimen", "Specimen sent"),
  ] },
  "MED-LP": { checks: [["contraindications", "Raised ICP signs and coagulation/platelets reviewed"], ["aseptic", "Aseptic technique"]], fields: [
    s("position", "Position", ["Lateral decubitus", "Sitting"], R), s("level", "Level", ["L3-L4", "L4-L5", "L5-S1"], R), s("needle", "Needle", ["20G", "22G", "25G"], R),
    n("attempts", "Attempts", "", 1, 6, R), n("opening_pressure", "Opening pressure", "cmH₂O", 0, 60),
    s("csf", "CSF appearance", ["Clear", "Turbid", "Blood-stained", "Xanthochromic"], R), t("samples", "Samples sent"),
  ] },
  "MED-ASP": { checks: [["site_marked", "Site confirmed (imaging where indicated)"], ["aseptic", "Aseptic technique"]], fields: [
    s("kind", "Aspiration", ["Pleural", "Ascitic", "Joint", "Abscess", "Other"], R), b("guided", "Ultrasound guided"), n("volume_ml", "Volume", "ml", 0, 10000, R),
    s("appearance", "Fluid appearance", ["Clear/straw", "Turbid", "Purulent", "Blood-stained", "Chylous"], R), t("samples", "Samples sent"),
  ] },
  "MED-SUT": { checks: [["aseptic", "Aseptic technique"]], fields: [
    t("site", "Site", R), n("length_cm", "Length", "cm", 0, 100, R), n("layers", "Layers", "", 1, 4), t("material", "Suture material", R),
    s("anaesthesia", "Anaesthesia", ["Local infiltration", "Regional block", "None"], R), s("tetanus", "Tetanus status", ["Up to date", "Booster given", "Unknown (advised)"]),
  ] },
  "MED-OTH": { checks: [], fields: [t("procedure", "Procedure performed", R), ta("details", "Details", R)] },
};

const withKeys = (list: Array<[string, string]>) => list.map(([key, label]) => ({ key, label }));

/** The documentation form for a code: standard checks + specific checks, fields + outcome. */
export function procedureFormFor(code: string): ProcedureForm {
  const form = FORMS[code] ?? FORMS["MED-OTH"]!;
  return { checks: [...STANDARD_CHECKS, ...withKeys(form.checks)], fields: [...form.fields, ...OUTCOME_FIELDS] };
}

/** Who may perform a discipline's procedures by default (HMS: doctors any; clinicians clinical/medical). */
const DEFAULT_ROLES: Readonly<Record<ProcedureDiscipline, readonly string[]>> = {
  nursing: ["nurse", "clinician", "specialist_clinician"],
  midwifery: ["midwife", "clinician", "specialist_clinician"],
  clinical: ["clinician", "specialist_clinician"],
  medical: ["clinician", "specialist_clinician"],
};
const HIGH_RISK = ["MED-LP", "MED-ASP", "NUR-CATH", "MID-DEL"];

export interface CatalogEntry {
  code: string; name: string; discipline: ProcedureDiscipline; category: string | null; eligibleRoles: string[]; requiresApproval: boolean;
  requiresOrder: boolean; requiresConsent: boolean; supervision: (typeof SUPERVISION_LEVELS)[number]; riskClass: (typeof RISK_CLASSES)[number];
  privilegeCode: string | null; form: ProcedureForm;
}

/** The catalogue a facility starts with: the 24 HMS procedures with their forms. */
export function systemProcedureCatalog(): CatalogEntry[] {
  return (Object.entries(PROCEDURE_LIST) as Array<[ProcedureDiscipline, ReadonlyArray<{ code: string; name: string; category: string; requiresApproval?: boolean }>]>).flatMap(([discipline, list]) => list.map((entry) => ({
    code: entry.code, name: entry.name, discipline, category: entry.category, eligibleRoles: [...DEFAULT_ROLES[discipline]],
    requiresApproval: Boolean(entry.requiresApproval), requiresOrder: false, requiresConsent: HIGH_RISK.includes(entry.code) && entry.code !== "MID-DEL",
    supervision: "none" as const, riskClass: HIGH_RISK.includes(entry.code) ? "high" as const : discipline === "medical" ? "moderate" as const : "low" as const,
    privilegeCode: null, form: procedureFormFor(entry.code),
  })));
}

// ---------------------------------------------------------------- lifecycle

export const PROCEDURE_STATUSES = ["requested", "approved", "scheduled", "in_progress", "completed", "reviewed", "cancelled", "deferred"] as const;
export type ProcedureStatus = (typeof PROCEDURE_STATUSES)[number];
export const PROCEDURE_TRANSITIONS: Readonly<Record<ProcedureStatus, readonly ProcedureStatus[]>> = Object.freeze({
  requested: ["approved", "scheduled", "in_progress", "cancelled", "deferred"],
  approved: ["scheduled", "in_progress", "cancelled", "deferred"],
  scheduled: ["in_progress", "cancelled", "deferred"],
  in_progress: ["completed", "cancelled", "deferred"],
  deferred: ["scheduled", "in_progress", "cancelled"],
  completed: ["reviewed"],
  reviewed: [],
  cancelled: [],
});

export const canProcedureTransition = (from: string, to: string) => Boolean(PROCEDURE_TRANSITIONS[from as ProcedureStatus]?.includes(to as ProcedureStatus));

// ---------------------------------------------------------------- validation

const txt = (value: unknown, max: number) => String(value ?? "").trim().slice(0, max);
const keyOf = (label: unknown) => String(label ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);

export function validateProcedureForm(input: { checks?: unknown; fields?: unknown }): { ok: true; value: ProcedureForm } | { ok: false; field: string; error: string } {
  const checks = (Array.isArray(input.checks) ? input.checks as Array<Record<string, unknown>> : []).map((check) => ({ key: keyOf(check.key || check.label), label: txt(check.label, 200) })).filter((check) => check.label);
  const fields: FormField[] = [];
  for (const [index, raw] of (Array.isArray(input.fields) ? input.fields as Array<Record<string, unknown>> : []).entries()) {
    const label = txt(raw?.label, 120);
    if (!label) return { ok: false, field: `fields.${index}.label`, error: `Field ${index + 1} needs a label.` };
    const type = (FIELD_TYPES as readonly string[]).includes(String(raw.type)) ? raw.type as FieldType : "text";
    const item: FormField = { key: keyOf(raw.key || label), label, type, required: Boolean(raw.required) };
    if (!item.key) return { ok: false, field: `fields.${index}.key`, error: `${label}: invalid key.` };
    if (type === "select") {
      const options = (Array.isArray(raw.options) ? raw.options : String(raw.options ?? "").split(/[,;\n]/)).map((option) => txt(option, 80)).filter(Boolean);
      if (options.length < 2) return { ok: false, field: `fields.${index}.options`, error: `${label}: give at least two choices.` };
      item.options = [...new Set(options)];
    }
    if (type === "number") {
      item.unit = txt(raw.unit, 20) || undefined;
      for (const bound of ["min", "max"] as const) {
        if (raw[bound] === "" || raw[bound] === null || raw[bound] === undefined) continue;
        const value = Number(raw[bound]);
        if (!Number.isFinite(value)) return { ok: false, field: `fields.${index}.${bound}`, error: `${label}: ${bound} must be a number.` };
        item[bound] = value;
      }
      if (item.min !== undefined && item.max !== undefined && item.min > item.max) return { ok: false, field: `fields.${index}.max`, error: `${label}: max is below min.` };
    }
    fields.push(item);
  }
  const keys = [...checks.map((check) => `c:${check.key}`), ...fields.map((field) => field.key)];
  if (new Set(keys).size !== keys.length) return { ok: false, field: "fields", error: "Two checks or fields have the same key." };
  for (const required of ["outcome", "complications"]) if (!fields.some((field) => field.key === required)) return { ok: false, field: "fields", error: `Keep the "${required}" field: every procedure records it.` };
  if (!checks.some((check) => check.key === "identity")) return { ok: false, field: "checks", error: "Keep the patient identity check." };
  if (fields.length > 60 || checks.length > 20) return { ok: false, field: "fields", error: "Too many fields." };
  return { ok: true, value: { checks, fields } };
}

/**
 * Validates documentation against a form. "draft" accepts partial input; "final" requires every check
 * confirmed and every required field. Returns the checks, values and a plain-text summary.
 */
export function validateProcedureRecord(form: ProcedureForm, input: { checks?: Record<string, unknown>; values?: Record<string, unknown> }, mode: "draft" | "final" = "final"):
  { ok: true; value: { checks: Record<string, boolean>; values: Record<string, string | number | boolean>; summary: string } } | { ok: false; field: string; error: string } {
  const checks: Record<string, boolean> = {};
  for (const check of form.checks) {
    checks[check.key] = input.checks?.[check.key] === true;
    if (mode === "final" && !checks[check.key]) return { ok: false, field: `checks.${check.key}`, error: `Confirm: ${check.label}.` };
  }
  const values: Record<string, string | number | boolean> = {};
  for (const field of form.fields) {
    const raw = input.values?.[field.key];
    const empty = raw === null || raw === undefined || raw === "" || (field.type === "boolean" && raw !== true && raw !== false);
    if (empty) {
      if (mode === "final" && field.required) return { ok: false, field: `values.${field.key}`, error: `${field.label} is required.` };
      continue;
    }
    if (field.type === "number") {
      const value = Number(raw);
      if (!Number.isFinite(value)) return { ok: false, field: `values.${field.key}`, error: `${field.label} must be a number.` };
      if ((field.min !== undefined && value < field.min) || (field.max !== undefined && value > field.max)) {
        return { ok: false, field: `values.${field.key}`, error: `${field.label} must be between ${field.min ?? "…"} and ${field.max ?? "…"}${field.unit ? ` ${field.unit}` : ""}.` };
      }
      values[field.key] = value;
    } else if (field.type === "select") {
      if (!field.options?.includes(String(raw))) return { ok: false, field: `values.${field.key}`, error: `${field.label}: choose a listed option.` };
      values[field.key] = String(raw);
    } else if (field.type === "boolean") {
      values[field.key] = raw === true;
    } else if (field.type === "datetime") {
      if (Number.isNaN(Date.parse(String(raw)))) return { ok: false, field: `values.${field.key}`, error: `${field.label}: use a valid date and time.` };
      if (Date.parse(String(raw)) > Date.now() + 5 * 60_000) return { ok: false, field: `values.${field.key}`, error: `${field.label} cannot be in the future.` };
      values[field.key] = String(raw).slice(0, 25);
    } else {
      values[field.key] = txt(raw, field.type === "textarea" ? 4000 : 400);
    }
  }
  return { ok: true, value: { checks, values, summary: summarizeProcedure(form, values) } };
}

/** Plain-text note of the documented values. */
export function summarizeProcedure(form: ProcedureForm, values: Record<string, string | number | boolean>): string {
  return form.fields.filter((field) => values[field.key] !== undefined && values[field.key] !== "")
    .map((field) => `${field.label}: ${field.type === "boolean" ? (values[field.key] ? "yes" : "no") : `${values[field.key]}${field.unit ? ` ${field.unit}` : ""}`}`).join("\n").slice(0, 8000);
}

// ---------------------------------------------------------------- the decision

export type ProcedureAction = "request" | "approve" | "start" | "complete" | "review" | "cancel" | "defer";

export interface ProcedureDecisionInput {
  action: ProcedureAction;
  entry: Pick<CatalogEntry, "eligibleRoles" | "requiresApproval" | "requiresOrder" | "requiresConsent" | "supervision" | "privilegeCode"> & { active: boolean };
  roles: readonly string[];
  /** The performer holds an active privilege for the entry's privilege code (when it has one). */
  privilegeActive: boolean;
  /** The privilege needs a verified credential and the performer has one (true when not needed). */
  credentialVerified: boolean;
  /** The privilege requires supervision. */
  privilegeSupervised: boolean;
  supervisorNamed: boolean;
  approved: boolean;
  ordered: boolean;
  consentSatisfied: boolean;
}

/**
 * The single place a procedure action is allowed or refused. Deny by default; every unmet condition is
 * returned so the screen and the audit trail say exactly why.
 */
export function decideProcedure(input: ProcedureDecisionInput): { allowed: boolean; reasons: string[]; countersignRequired: boolean } {
  const reasons: string[] = [];
  const performs = input.action === "start" || input.action === "complete";
  if (!input.entry.active) reasons.push("This procedure has been withdrawn from the catalogue.");
  if (input.action === "approve" || input.action === "review") {
    if (!input.roles.some((role) => ["clinician", "specialist_clinician", "medical_director"].includes(role))) reasons.push("Only a clinician or the medical director approves or reviews procedures.");
  } else if (!input.roles.some((role) => input.entry.eligibleRoles.includes(role))) {
    reasons.push("Your role is not eligible for this procedure.");
  }
  if (performs) {
    if (input.entry.privilegeCode && !input.privilegeActive) reasons.push("You do not hold an active privilege for this procedure.");
    if (input.entry.privilegeCode && !input.credentialVerified) reasons.push("The privilege needs a verified credential on file.");
    if (input.entry.requiresApproval && !input.approved) reasons.push("This procedure must be approved first.");
    if (input.entry.requiresOrder && !input.ordered) reasons.push("This procedure needs an order from a clinician.");
    if (input.entry.requiresConsent && !input.consentSatisfied) reasons.push("Valid consent is required before this procedure.");
  }
  const supervised = input.entry.supervision !== "none" || input.privilegeSupervised;
  if (performs && supervised && !input.supervisorNamed) reasons.push("Name the supervising clinician for this procedure.");
  return { allowed: reasons.length === 0, reasons, countersignRequired: supervised };
}

/** Amend / void reasons. */
export const procedureReasonProblem = (reason: unknown) => (String(reason ?? "").trim().length >= 5 ? null : "Give the reason (at least 5 characters).");

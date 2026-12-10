/**
 * Clinical consent rules ported from the HMS consent policy: the record lifecycle, consent document
 * (template) validation and four-eyes approval, decision validation (capacity, representative, risks,
 * method, signature, witness, attestation), withdrawal, representatives, emergency exceptions,
 * requirement evaluation and the hash-chained event input. HMS roles become capability flags here;
 * the API maps Medveris roles onto them.
 */

export const CONSENT_DECISIONS = ["agree", "decline", "defer"] as const;
export const CONSENT_SIGNER_TYPES = ["patient", "representative"] as const;
export const CONSENT_CAPACITY = ["has_capacity", "lacks_capacity", "minor", "not_assessed"] as const;
export const CONSENT_METHODS = ["digital", "physical", "verbal"] as const;
export const AUTHORITY_BASES = ["parent_of_minor", "legal_guardian", "court_order", "power_of_attorney", "clinical_next_of_kin"] as const;
export const CONSENT_TRIGGERS = ["admission", "procedure", "transfusion", "photography", "research", "disclosure"] as const;
export const CONSENT_LANGUAGES = { en: "English", lg: "Luganda" } as const;
export const SIGNATURE_MAX_BYTES = 200 * 1024;
export const CONSENT_EXCEPTION_MAX_HOURS = 24;

export type ConsentStatus =
  | "draft" | "presented" | "pending_signature" | "signed" | "verified" | "active" | "deferred" | "declined"
  | "withdrawn" | "expired" | "superseded" | "voided";

/** Lifecycle: the statuses each status may move to. Withdrawn, superseded and voided are final. */
export const CONSENT_TRANSITIONS: Readonly<Record<ConsentStatus, readonly ConsentStatus[]>> = Object.freeze({
  draft: ["presented", "voided"],
  presented: ["pending_signature", "declined", "deferred", "voided", "active", "signed"],
  pending_signature: ["active", "signed", "declined", "deferred", "voided"],
  signed: ["verified", "active", "withdrawn", "voided", "superseded", "expired"],
  verified: ["active", "withdrawn", "voided", "superseded", "expired"],
  active: ["withdrawn", "voided", "superseded", "expired"],
  deferred: ["voided", "superseded"],
  declined: ["superseded", "voided"],
  withdrawn: [],
  expired: ["superseded"],
  superseded: [],
  voided: [],
});

export const canConsentTransition = (from: string, to: string): boolean => Boolean(CONSENT_TRANSITIONS[from as ConsentStatus]?.includes(to as ConsentStatus));

const txt = (value: unknown, max: number) => String(value ?? "").trim().slice(0, max);
const ts = (value: unknown): number => {
  if (!value) return Number.NaN;
  if (value instanceof Date) return value.getTime();
  const text = String(value);
  return Date.parse(text.includes("T") ? text : `${text.replace(" ", "T")}Z`);
};

export interface ConsentRecordLike {
  status: string;
  validFrom?: string | Date | null;
  expiresAt?: string | Date | null;
  categoryCode?: string;
  procedureCode?: string | null;
  procedureId?: string | null;
  admissionId?: string | null;
}

/** The effective state of a consent at a moment: "active" only while in force. */
export function consentRecordState(record: ConsentRecordLike | null | undefined, now: Date = new Date()): string {
  if (!record) return "none";
  if (record.status === "active" || record.status === "verified") {
    if (record.validFrom && ts(record.validFrom) > now.getTime() + 5 * 60_000) return "not_yet";
    if (record.expiresAt && ts(record.expiresAt) <= now.getTime()) return "expired";
    return "active";
  }
  return record.status;
}

// ---------------------------------------------------------------- consent documents

export interface ConsentSection { key: string; heading: string; text: string }

export type TemplateValidation =
  | { ok: true; value: { title: string; language: keyof typeof CONSENT_LANGUAGES; body: { sections: ConsentSection[] } } }
  | { ok: false; field: string; error: string };

export function validateConsentTemplate(input: { title?: unknown; language?: unknown; body?: { sections?: unknown } }): TemplateValidation {
  const title = txt(input.title, 200);
  if (title.length < 5) return { ok: false, field: "title", error: "Give the document a title (at least 5 characters)." };
  const language = (input.language || "en") as keyof typeof CONSENT_LANGUAGES;
  if (!CONSENT_LANGUAGES[language]) return { ok: false, field: "language", error: `Language must be one of: ${Object.values(CONSENT_LANGUAGES).join(", ")}.` };
  const raw = Array.isArray(input.body?.sections) ? (input.body!.sections as Array<Record<string, unknown>>) : null;
  if (!raw || !raw.length) return { ok: false, field: "sections", error: "Add at least one section." };
  if (raw.length > 30) return { ok: false, field: "sections", error: "A consent document has at most 30 sections." };
  const keys = new Set<string>();
  const sections: ConsentSection[] = [];
  for (const [index, section] of raw.entries()) {
    const key = txt(section?.key, 40).toLowerCase().replace(/[^a-z0-9_]+/g, "_") || `section_${index + 1}`;
    const heading = txt(section?.heading, 200);
    const text = txt(section?.text, 8000);
    if (!heading || text.length < 10) return { ok: false, field: `sections.${index}`, error: `Section ${index + 1} needs a heading and its text.` };
    if (keys.has(key)) return { ok: false, field: `sections.${index}`, error: `Two sections use the key ${key}.` };
    keys.add(key);
    sections.push({ key, heading, text });
  }
  return { ok: true, value: { title, language, body: { sections } } };
}

/** The exact text a content hash covers: title and sections, in a stable order. */
export const consentTemplateCanonical = (title: string, body: { sections: ConsentSection[] }) =>
  JSON.stringify({ title, sections: (body.sections ?? []).map((section) => [section.key, section.heading, section.text]) });

/** [[placeholders]] still to be completed in a document. A document with any cannot be submitted. */
export function consentPlaceholders(sections: readonly ConsentSection[]): string[] {
  const found = new Set<string>();
  for (const section of sections) for (const match of `${section.heading} ${section.text}`.matchAll(/\[\[([^\]]+)\]\]/g)) found.add(match[1]!.trim());
  return [...found];
}

export type TemplateAction = "submit" | "approve" | "reject" | "retire";

/**
 * Document workflow: submit (an editor), approve / reject (an approver who is neither the author nor
 * the submitter), retire (an editor, published versions only).
 */
export function checkConsentTemplateAction(
  version: { status: string; authorId: string; submittedBy?: string | null } | null,
  action: TemplateAction,
  user: { id: string; canEdit: boolean; canApprove: boolean },
): { to: string } | { status: 403 | 404 | 409; error: string } {
  if (!version) return { status: 404, error: "Consent document version not found." };
  if (action === "submit") {
    if (!user.canEdit) return { status: 403, error: "Only the medical director or a facility administrator submits consent documents." };
    if (!["draft", "rejected"].includes(version.status)) return { status: 409, error: `This version is ${version.status}; only a draft can be submitted.` };
    return { to: "submitted" };
  }
  if (action === "approve" || action === "reject") {
    if (!user.canApprove) return { status: 403, error: "Only the medical director or a facility administrator approves consent documents." };
    if (version.status !== "submitted") return { status: 409, error: "Only a submitted version can be approved or rejected." };
    if (version.authorId === user.id || version.submittedBy === user.id) return { status: 403, error: "A consent document must be approved by someone other than its author or submitter." };
    return { to: action === "approve" ? "published" : "rejected" };
  }
  if (!user.canEdit) return { status: 403, error: "Only the medical director or a facility administrator retires consent documents." };
  if (version.status !== "published") return { status: 409, error: "Only a published version can be retired." };
  return { to: "retired" };
}

// ---------------------------------------------------------------- decisions and signatures

const PNG_DATA = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/;

/** Validates a drawn signature (PNG data URL); returns its base64 and size, or an error. */
export function signatureImage(dataUrl: unknown): { base64: string; bytes: number } | { error: string } {
  const match = PNG_DATA.exec(String(dataUrl ?? ""));
  if (!match) return { error: "Draw the signature in the box." };
  const bytes = Math.floor((match[1]!.length * 3) / 4);
  if (bytes < 200) return { error: "The signature is empty. Ask the signer to sign in the box." };
  if (bytes > SIGNATURE_MAX_BYTES) return { error: "The signature image is too large." };
  return { base64: match[1]!, bytes };
}

export interface ConsentCategory {
  code: string;
  kind: "clinical" | "authorization";
  signatureRequired: boolean;
  witnessRequired: boolean;
  verificationRequired: boolean;
  defaultValidityDays: number;
}

export interface ConsentRepresentative { status: string; authorityBasis: string; expiresAt?: string | Date | null }

export interface DecisionInput {
  decision?: string; signerType?: string; capacity?: string; method?: string; signature?: string | null; scanDocumentId?: string | null;
  witnessName?: string | null; witnessSignature?: string | null; interpreter?: string | null; risksExplained?: string | null;
  benefitsExplained?: string | null; alternativesExplained?: string | null; questions?: string | null; decisionNote?: string | null;
  validDays?: number | null; clinicianAttests?: boolean;
}

export type DecisionValidation =
  | { ok: true; value: { decision: (typeof CONSENT_DECISIONS)[number]; signerType: string; capacity: string; method: string; signature: { base64: string; bytes: number } | null; scanDocumentId: string | null; witnessName: string | null; witnessSignature: { base64: string; bytes: number } | null; interpreter: string | null; risks: string | null; benefits: string | null; alternatives: string | null; questions: string | null; decisionNote: string | null; validDays: number } }
  | { ok: false; field: string; error: string };

export function validateConsentDecision(input: DecisionInput, category: ConsentCategory, representative: ConsentRepresentative | null = null, now: Date = new Date()): DecisionValidation {
  if (!(CONSENT_DECISIONS as readonly string[]).includes(String(input.decision))) return { ok: false, field: "decision", error: "Record the decision: agrees, declines or wants more time." };
  if (!(CONSENT_SIGNER_TYPES as readonly string[]).includes(String(input.signerType))) return { ok: false, field: "signerType", error: "Say who is deciding: the patient or their representative." };
  if (!(CONSENT_CAPACITY as readonly string[]).includes(String(input.capacity))) return { ok: false, field: "capacity", error: "Record the capacity assessment." };
  if (input.signerType === "patient" && input.capacity !== "has_capacity") return { ok: false, field: "capacity", error: "A patient decides for themselves only when they have capacity; otherwise their representative decides." };
  if (input.signerType === "representative") {
    if (!representative) return { ok: false, field: "representativeId", error: "Choose the patient's verified representative (record one first)." };
    if (representative.status !== "active") return { ok: false, field: "representativeId", error: "That representative's authority is no longer active." };
    if (representative.expiresAt && ts(representative.expiresAt) <= now.getTime()) return { ok: false, field: "representativeId", error: "That representative's authority has expired." };
    if (input.capacity === "has_capacity" && representative.authorityBasis !== "power_of_attorney") return { ok: false, field: "capacity", error: "An adult with capacity decides for themselves." };
  }
  const risks = txt(input.risksExplained, 2000);
  const alternatives = txt(input.alternativesExplained, 2000);
  const benefits = txt(input.benefitsExplained, 2000);
  if (input.decision === "agree" && category.kind === "clinical" && category.code !== "general_treatment") {
    if (risks.length < 5) return { ok: false, field: "risksExplained", error: "Record the material risks that were explained." };
    if (alternatives.length < 3) return { ok: false, field: "alternativesExplained", error: "Record the alternatives explained, including doing nothing." };
  }
  if (!(CONSENT_METHODS as readonly string[]).includes(String(input.method))) return { ok: false, field: "method", error: "Choose how the decision is captured: on screen, on a paper form, or verbally." };
  const needsSignature = category.signatureRequired && input.decision === "agree";
  if (input.method === "verbal" && needsSignature && !["general_treatment", "procedure"].includes(category.code)) {
    return { ok: false, field: "method", error: "This consent must be signed (on screen or on paper); verbal consent is not accepted for it." };
  }
  let signature: { base64: string; bytes: number } | null = null;
  if (input.method === "digital") {
    const checked = signatureImage(input.signature);
    if ("error" in checked && (needsSignature || input.signature)) return { ok: false, field: "signature", error: checked.error };
    signature = "error" in checked ? null : checked;
  }
  const scan = txt(input.scanDocumentId, 80) || null;
  if (input.method === "physical" && !scan) return { ok: false, field: "scanDocumentId", error: "Attach the scanned signed form." };
  const witnessName = txt(input.witnessName, 120);
  const witnessNeeded = input.decision === "agree" && (category.witnessRequired || input.method === "verbal");
  if (witnessNeeded && witnessName.length < 3) return { ok: false, field: "witnessName", error: input.method === "verbal" ? "Verbal consent needs a witness." : "This consent needs a witness." };
  let witnessSignature: { base64: string; bytes: number } | null = null;
  if (witnessName && input.method === "digital") {
    const checked = signatureImage(input.witnessSignature);
    if ("error" in checked) return { ok: false, field: "witnessSignature", error: `Witness: ${checked.error.toLowerCase()}` };
    witnessSignature = checked;
  }
  if (input.clinicianAttests !== true) return { ok: false, field: "clinicianAttests", error: "Confirm that you explained the information and answered the questions." };
  const maxDays = Math.max(1, Number(category.defaultValidityDays) || 30);
  const days = input.validDays === null || input.validDays === undefined ? maxDays : Number(input.validDays);
  if (input.decision === "agree" && (!Number.isInteger(days) || days < 1 || days > maxDays)) return { ok: false, field: "validDays", error: `Valid for 1 to ${maxDays} days.` };
  return {
    ok: true,
    value: {
      decision: input.decision as (typeof CONSENT_DECISIONS)[number], signerType: String(input.signerType), capacity: String(input.capacity), method: String(input.method),
      signature, scanDocumentId: scan, witnessName: witnessName || null, witnessSignature, interpreter: txt(input.interpreter, 120) || null,
      risks: risks || null, benefits: benefits || null, alternatives: alternatives || null, questions: txt(input.questions, 2000) || null,
      decisionNote: txt(input.decisionNote, 1000) || null, validDays: days,
    },
  };
}

/** Status after a decision: agreeing makes the consent active, or signed when it awaits verification. */
export function consentStatusAfterDecision(decision: string, category: Pick<ConsentCategory, "verificationRequired">): ConsentStatus {
  if (decision === "decline") return "declined";
  if (decision === "defer") return "deferred";
  return category.verificationRequired ? "signed" : "active";
}

// ---------------------------------------------------------------- withdrawal, representatives, exceptions

export function validateConsentWithdrawal(
  input: { scope?: string; scopeText?: string | null; requestedBy?: string; requesterName?: string; verificationMethod?: string; reason?: string | null },
  record: { status: string } | null,
): { ok: true; value: { scope: "full" | "partial"; scopeText: string | null; requestedBy: string; requesterName: string; verification: string; reason: string | null } } | { ok: false; status?: 404 | 409; field?: string; error: string } {
  if (!record) return { ok: false, status: 404, error: "Consent not found." };
  if (!["active", "verified", "signed"].includes(record.status)) return { ok: false, status: 409, error: `This consent is ${record.status.replace(/_/g, " ")}; only consent in force can be withdrawn.` };
  const scope = input.scope === "partial" ? "partial" : "full";
  const scopeText = txt(input.scopeText, 1000);
  if (scope === "partial" && scopeText.length < 5) return { ok: false, field: "scopeText", error: "Describe which part is withdrawn." };
  if (!(CONSENT_SIGNER_TYPES as readonly string[]).includes(String(input.requestedBy))) return { ok: false, field: "requestedBy", error: "Say who withdrew it: the patient or their representative." };
  const requesterName = txt(input.requesterName, 120);
  if (requesterName.length < 2) return { ok: false, field: "requesterName", error: "Give the name of the person withdrawing." };
  const verification = txt(input.verificationMethod, 200);
  if (verification.length < 3) return { ok: false, field: "verificationMethod", error: "Record how their identity was confirmed." };
  return { ok: true, value: { scope, scopeText: scopeText || null, requestedBy: String(input.requestedBy), requesterName, verification, reason: txt(input.reason, 1000) || null } };
}

/** Court orders, powers of attorney and guardianship must be attached. */
export function representativeNeedsDocument(authorityBasis: string): boolean {
  return ["court_order", "power_of_attorney", "legal_guardian"].includes(authorityBasis);
}

export interface ConsentRequirement {
  id: string;
  department: string;
  trigger: string;
  procedureCode: string | null;
  categoryCode: string;
  mode: "enforce" | "warn" | "off";
  emergencyException: boolean;
  graceHours: number;
}

export interface ConsentExceptionLike { reference: string; trigger: string; procedureCode: string | null; expiresAt: string | Date }

/** The rule for a trigger (and procedure code) in a department: a code-specific rule first. */
export function findConsentRequirement(requirements: readonly ConsentRequirement[], scope: { department: string; trigger: string; procedureCode?: string | null }): ConsentRequirement | null {
  const list = requirements.filter((rule) => rule.department === scope.department && rule.trigger === scope.trigger && rule.mode !== "off");
  return list.find((rule) => scope.procedureCode && rule.procedureCode === scope.procedureCode) ?? list.find((rule) => !rule.procedureCode) ?? null;
}

/** Whether a consent covers this scope: the right category, in force, and for this procedure or admission. */
export function consentCovers(record: ConsentRecordLike, scope: { categoryCode: string; procedureCode?: string | null; procedureId?: string | null; admissionId?: string | null }, now: Date = new Date()): boolean {
  if (record.categoryCode !== scope.categoryCode || consentRecordState(record, now) !== "active") return false;
  if (scope.categoryCode === "procedure") {
    return Boolean((scope.procedureId && record.procedureId === scope.procedureId) || (scope.procedureCode && record.procedureCode === scope.procedureCode && !record.procedureId));
  }
  if (scope.categoryCode === "general_treatment") return !record.admissionId || !scope.admissionId || record.admissionId === scope.admissionId;
  return true;
}

export interface RequirementEvaluation {
  applies: boolean;
  mode: "enforce" | "warn" | null;
  satisfied: boolean;
  consent: ConsentRecordLike | null;
  exception: ConsentExceptionLike | null;
  overdue: boolean;
  categoryCode: string | null;
  requirementId: string | null;
  emergencyAllowed: boolean;
  message: string | null;
}

/** Evaluates one requirement. Not satisfied with mode "enforce" blocks; "warn" only informs. */
export function evaluateConsentRequirement(input: {
  requirements: readonly ConsentRequirement[]; consents: readonly ConsentRecordLike[]; exceptions: readonly ConsentExceptionLike[];
  department: string; trigger: string; procedureCode?: string | null; procedureId?: string | null; admissionId?: string | null;
  admittedAt?: string | Date | null; now?: Date;
}): RequirementEvaluation {
  const now = input.now ?? new Date();
  const rule = findConsentRequirement(input.requirements, input);
  if (!rule) return { applies: false, mode: null, satisfied: true, consent: null, exception: null, overdue: false, categoryCode: null, requirementId: null, emergencyAllowed: false, message: null };
  const scope = { categoryCode: rule.categoryCode, procedureCode: input.procedureCode ?? null, procedureId: input.procedureId ?? null, admissionId: input.admissionId ?? null };
  const consent = input.consents.find((record) => consentCovers(record, scope, now)) ?? null;
  const exception = !consent && rule.emergencyException
    ? input.exceptions.find((row) => row.trigger === input.trigger && (!row.procedureCode || row.procedureCode === input.procedureCode) && ts(row.expiresAt) > now.getTime()) ?? null
    : null;
  const satisfied = Boolean(consent || exception);
  const dueAt = input.admittedAt && rule.graceHours ? ts(input.admittedAt) + rule.graceHours * 3_600_000 : null;
  const overdue = !satisfied && (dueAt === null ? true : dueAt <= now.getTime());
  let message: string | null = null;
  if (exception) message = `Proceeding under emergency exception ${exception.reference}; obtain consent as soon as the patient or a representative can give it.`;
  else if (!consent) message = rule.mode === "enforce" ? "Valid consent is required before this can proceed." : `Consent should be recorded${rule.graceHours ? ` within ${rule.graceHours} hours of admission` : ""}.`;
  return { applies: true, mode: rule.mode === "off" ? null : rule.mode, satisfied, consent, exception, overdue, categoryCode: rule.categoryCode, requirementId: rule.id, emergencyAllowed: rule.emergencyException, message };
}

/** Event hash input, chained on the previous hash so any change to history is detectable. */
export const consentEventCanonical = (event: { consentId: string; seq: number; action: string; fromStatus?: string | null; toStatus?: string | null; reason?: string | null; actorId: string; createdAt: string; prevHash?: string | null }) =>
  JSON.stringify([event.consentId, event.seq, event.action, event.fromStatus ?? null, event.toStatus ?? null, event.reason ?? null, event.actorId, event.createdAt, event.prevHash ?? null]);

/**
 * The HMS inpatient pilot policy, applied while a facility has set no rules of its own: admission
 * consent within 24 hours (warning), high-risk procedures, transfusion, photography, research and
 * disclosure enforced; emergency exceptions except for photography, research and disclosure.
 */
export const INPATIENT_PILOT_CONSENT_RULES: readonly ConsentRequirement[] = Object.freeze([
  { id: "default-admission", department: "inpatient", trigger: "admission", procedureCode: null, categoryCode: "general_treatment", mode: "warn", emergencyException: true, graceHours: 24 },
  { id: "default-lp", department: "inpatient", trigger: "procedure", procedureCode: "MED-LP", categoryCode: "procedure", mode: "enforce", emergencyException: true, graceHours: 0 },
  { id: "default-asp", department: "inpatient", trigger: "procedure", procedureCode: "MED-ASP", categoryCode: "procedure", mode: "enforce", emergencyException: true, graceHours: 0 },
  { id: "default-cath", department: "inpatient", trigger: "procedure", procedureCode: "NUR-CATH", categoryCode: "procedure", mode: "warn", emergencyException: true, graceHours: 0 },
  { id: "default-min", department: "inpatient", trigger: "procedure", procedureCode: "MED-MIN", categoryCode: "procedure", mode: "warn", emergencyException: true, graceHours: 0 },
  { id: "default-sut", department: "inpatient", trigger: "procedure", procedureCode: "MED-SUT", categoryCode: "procedure", mode: "warn", emergencyException: true, graceHours: 0 },
  { id: "default-transfusion", department: "inpatient", trigger: "transfusion", procedureCode: null, categoryCode: "transfusion", mode: "enforce", emergencyException: true, graceHours: 0 },
  { id: "default-photo", department: "inpatient", trigger: "photography", procedureCode: null, categoryCode: "photography", mode: "enforce", emergencyException: false, graceHours: 0 },
  { id: "default-research", department: "inpatient", trigger: "research", procedureCode: null, categoryCode: "research", mode: "enforce", emergencyException: false, graceHours: 0 },
  { id: "default-disclosure", department: "inpatient", trigger: "disclosure", procedureCode: null, categoryCode: "information_sharing", mode: "enforce", emergencyException: false, graceHours: 0 },
]);

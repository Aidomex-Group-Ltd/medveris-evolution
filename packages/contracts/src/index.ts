import { z } from "zod";
import {
  BILLABLE_ITEM_TYPES,
  CARE_LEVEL_CODES,
  CATALOGUE_CATEGORIES,
  DEPARTMENT_REQUEST_KINDS,
  DEPARTMENT_REQUEST_ROUTING_CODES,
  DEPARTMENT_REQUEST_STATUSES,
  FACILITY_PRICE_CURRENCIES,
  HMIS_AGE_BANDS,
  HMIS_METRICS,
  LEVEL_STATUSES,
  MODULE_CODES,
  OFFICIAL_LEVEL_SOURCES,
  OWNERSHIP_TYPES,
  PRICE_STATUSES,
  RECOMMENDATION_STATUSES,
  REGISTRATION_KINDS,
  SERVICE_CATEGORY_CODES,
  WORKFLOW_DEPARTMENTS,
  WORKSPACE_KINDS,
  isPatientNumber,
  normalizePatientNumber,
} from "@medveris/domain";

export const uuidSchema = z.string().uuid();
export const emailSchema = z.string().trim().toLowerCase().email().max(254);
/**
 * Medveris account passwords. Boundary whitespace is never significant: the sign-in and set-password
 * schemas trim identically so a stray space when copying the seeded password cannot lock an account
 * out, and enabling this at registration keeps the two in agreement. Interior spaces remain valid.
 */
export const passwordSchema = z.string().trim().min(10).max(200);
/**
 * Canonicalises a typed public patient ID: case, spaces and dashes are ignored, and the Crockford
 * look-alikes O→0 and I/L→1 are corrected. Input that is not 16 ID characters after "MV" is returned
 * unchanged so validation still rejects it.
 */
export function normalizePatientPublicId(input: string): string {
  const compact = input.toUpperCase().replace(/[\s\-_.]/g, "");
  if (!compact.startsWith("MV")) return input.trim();
  const body = compact.slice(2).replace(/O/g, "0").replace(/[IL]/g, "1");
  if (body.length !== 16) return input.trim();
  return `MV-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}-${body.slice(12)}`;
}

export const publicPatientIdSchema = z.preprocess(
  (value) => (typeof value === "string" ? normalizePatientPublicId(value) : value),
  z.string().regex(/^MV-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/),
);

/** The canonical MVS-XXX-NNN patient number. */
export const patientNumberSchema = z.preprocess(
  (value) => (typeof value === "string" ? normalizePatientNumber(value) : value),
  z.string().regex(/^MVS-[A-Z]{3}-[0-9]{3,}$/, "Use the patient identifier format MVS-FMC-001"),
);

/**
 * A lookup accepts either the human-readable PT ID or the permanent legacy public ID. The API keeps
 * resolving the latter so old cards, integrations and links remain valid.
 */
export const patientIdentifierSchema = z.preprocess(
  (value) => {
    if (typeof value !== "string") return value;
    const compact = value.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    // A legacy public ID whose first random character is "S" also starts with "MVS", so only treat the
    // input as a patient number when it actually normalises to one.
    if (compact.startsWith("MVS")) {
      const number = normalizePatientNumber(value);
      if (isPatientNumber(number)) return number;
    }
    return normalizePatientPublicId(value);
  },
  z.string().regex(/^(MVS-[A-Z]{3}-[0-9]{3,}|MV-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4})$/, "Use the patient identifier format MVS-FMC-001"),
);

export const roleSchema = z.enum([
  "patient",
  "proxy",
  "receptionist",
  "nurse",
  "midwife",
  "clinician",
  "specialist_clinician",
  "diagnostic_practitioner",
  "department_lead",
  "facility_admin",
  "finance",
  "auditor",
  "credential_reviewer",
  "medical_director",
  "pharmacist",
  "laboratory",
  "radiology",
  "radiographer",
  "radiologist",
  "lab_validator",
  "ward_manager",
  "privacy_officer",
  "public_health",
  "hr",
  "records",
  "theatre",
  "housekeeping",
  "porter",
  "mortuary",
  "cssd",
  "biomedical",
  "quality",
  "it_admin",
  "research",
  "content_editor",
  "content_reviewer",
  "opportunity_moderator",
  "owner",
  "department_admin",
  "unit_lead",
  "staff",
  "report_viewer",
]);

export const serviceCategorySchema = z.enum(SERVICE_CATEGORY_CODES as [string, ...string[]]);

export const codingSchema = z.object({
  system: z.string().url().max(500),
  version: z.string().min(1).max(500),
  code: z.string().min(1).max(100),
  display: z.string().min(1).max(1000),
  text: z.string().max(5000).optional(),
  userSelected: z.boolean().optional(),
});

/**
 * Explicit platform-terms acceptance. Optional in the transport schema so an old client gets the
 * route's precise 422 instead of a generic schema error; the route always requires it. Marketing,
 * cookie and clinical consent are deliberately not part of this object.
 */
export const legalAcceptanceSchema = z.object({
  termsVersion: z.string().trim().min(1).max(20),
  privacyVersion: z.string().trim().min(1).max(20),
  termsAccepted: z.boolean(),
  privacyAcknowledged: z.boolean(),
}).strict();

export const registerPatientSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  givenName: z.string().trim().min(1).max(120),
  familyName: z.string().trim().min(1).max(120),
  dateOfBirth: z.string().date(),
  sex: z.enum(["female", "male", "other", "unknown"]).default("unknown"),
  phone: z.string().trim().max(40).optional().or(z.literal("")),
  legal: legalAcceptanceSchema.optional(),
  acceptedLegal: z.literal(true).optional(),
});

export const registerFacilitySchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  givenName: z.string().trim().min(1).max(120),
  familyName: z.string().trim().min(1).max(120),
  facilityName: z.string().trim().min(2).max(200),
  facilityType: z.string().trim().min(1).max(80).default("outpatient"),
  city: z.string().trim().max(120).optional().or(z.literal("")),
  country: z.string().trim().max(120).default("Uganda"),
  legal: legalAcceptanceSchema.optional(),
  acceptedLegal: z.literal(true).optional(),
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().trim().min(1).max(200),
});

export const mfaLoginSchema = z.object({
  challengeId: uuidSchema,
  /** Six digits from the authenticator app or an emailed code, or a 12-character recovery code. */
  code: z.string().trim().regex(/^(\d{6}|[A-Za-z0-9_-]{12})$/),
});

export const mfaEmailCodeSchema = z.object({
  challengeId: uuidSchema,
});

export const mfaEnrollVerifySchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/),
});

/** Only the emailed token identifies an invitation; facility, role and inviter come from the server record. */
export const invitationTokenSchema = z.object({
  token: z.string().min(20).max(200).regex(/^[A-Za-z0-9_-]+$/),
});

export const invitationRegisterSchema = invitationTokenSchema.extend({
  password: passwordSchema,
  givenName: z.string().trim().min(1).max(120),
  familyName: z.string().trim().min(1).max(120),
  legal: legalAcceptanceSchema.optional(),
  acceptedLegal: z.literal(true).optional(),
});

export const membershipScopeSchema = z.object({
  /** Limits department_admin, unit_lead and other scoped roles to one department or unit. */
  scopeDepartmentId: uuidSchema.nullable().optional(),
  scopeUnitId: uuidSchema.nullable().optional(),
});

export const createInvitationSchema = z.object({
  email: emailSchema,
  roles: z.array(roleSchema).min(1),
}).merge(membershipScopeSchema);

export const updateMembershipSchema = z.object({
  roles: z.array(roleSchema).min(1),
}).merge(membershipScopeSchema);

export const createPatientByStaffSchema = z.object({
  givenName: z.string().trim().min(1).max(120),
  familyName: z.string().trim().min(1).max(120),
  dateOfBirth: z.string().date(),
  sex: z.enum(["female", "male", "other", "unknown"]).default("unknown"),
  phone: z.string().trim().max(40).optional().or(z.literal("")),
  email: z.string().email().max(254).optional().or(z.literal("")),
  identityConfidence: z.enum(["confirmed-document", "confirmed-verbal", "temporary", "uncertain"]).default("confirmed-verbal"),
  assistedWithoutContactDetails: z.boolean().default(false),
  /** Set only after staff reviewed the duplicate candidates and confirmed this is a distinct person. */
  confirmDuplicate: z.boolean().default(false),
  duplicateReason: z.string().trim().min(3).max(500).optional(),
});

export const resolvePatientSchema = z.object({
  publicId: patientIdentifierSchema,
  familyName: z.string().trim().min(1).max(120),
  dateOfBirth: z.string().date(),
});

/** Enrol an existing global patient at this facility after identity is confirmed (same proof as resolve). */
export const enrollPatientSchema = z.object({
  publicId: patientIdentifierSchema,
  familyName: z.string().trim().min(1).max(120),
  dateOfBirth: z.string().date(),
});

export const patientSearchSchema = z.object({
  q: z.string().trim().min(2).max(120),
  dateOfBirth: z.string().date().optional().or(z.literal("").transform(() => undefined)),
  limit: z.coerce.number().int().min(1).max(50).default(25),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});

export const appointmentSchema = z.object({
  patientId: uuidSchema,
  clinicianUserId: uuidSchema.optional().nullable(),
  startAt: z.string().datetime(),
  durationMinutes: z.number().int().min(5).max(480).default(20),
  reason: z.string().trim().min(1).max(1000),
});

export const appointmentRescheduleSchema = z.object({
  startAt: z.string().datetime(),
  durationMinutes: z.number().int().min(5).max(480),
  clinicianUserId: uuidSchema.optional().nullable(),
  note: z.string().trim().min(5).max(2000),
  expectedVersion: z.number().int().min(1),
});

export const appointmentStatusSchema = z.object({
  status: z.enum(["cancelled", "no-show"]),
  note: z.string().trim().min(5).max(2000),
  expectedVersion: z.number().int().min(1),
});

export const queueEntrySchema = z.object({
  patientId: uuidSchema,
  appointmentId: uuidSchema.optional().nullable(),
  priority: z.enum(["routine", "urgent", "emergency"]).default("routine"),
});

export const createEncounterSchema = z.object({
  patientId: uuidSchema,
  appointmentId: uuidSchema.optional().nullable(),
  queueEntryId: uuidSchema.optional().nullable(),
  type: z.enum(["walk-in", "scheduled", "follow-up", "emergency", "inpatient", "theatre", "telehealth"]).default("walk-in"),
  reason: z.string().trim().min(1).max(2000),
  departmentId: uuidSchema.nullable().optional(),
  unitId: uuidSchema.nullable().optional(),
});

export const transitionEncounterSchema = z.object({
  state: z.enum(["planned", "arrived", "triaged", "in-progress", "completed", "cancelled", "entered-in-error"]),
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(1).max(2000).optional(),
});

/** Structured triage vital signs; plausible ranges match the HMS triage rules. */
export const triageVitalsSchema = z.object({
  bpSystolic: z.number().min(40).max(300).nullable().optional(),
  bpDiastolic: z.number().min(20).max(200).nullable().optional(),
  temperatureC: z.number().min(25).max(45).nullable().optional(),
  pulseBpm: z.number().min(20).max(260).nullable().optional(),
  respiratoryRate: z.number().min(2).max(90).nullable().optional(),
  spo2: z.number().min(40).max(100).nullable().optional(),
  weightKg: z.number().min(0.3).max(400).nullable().optional(),
  heightCm: z.number().min(20).max(260).nullable().optional(),
  painScore: z.number().int().min(0).max(10).nullable().optional(),
});

export const triageSchema = z.object({
  complaint: z.string().trim().min(1).max(4000),
  urgency: z.enum(["routine", "urgent", "emergency"]),
  notes: z.string().trim().max(4000).optional().or(z.literal("")),
  vitals: triageVitalsSchema.optional().nullable(),
  observations: z
    .array(
      z.object({
        coding: codingSchema,
        value: z.number().finite(),
        unit: z.object({ code: z.string().min(1).max(30), system: z.string().url().default("http://unitsofmeasure.org") }),
        occurredAt: z.string().datetime(),
      }),
    )
    .default([]),
  allergyState: z.enum(["unknown", "none", "recorded"]),
  allergy: z
    .object({
      substance: codingSchema,
      reaction: codingSchema.optional().nullable(),
      note: z.string().max(2000).optional().or(z.literal("")),
    })
    .optional()
    .nullable(),
});

export const triageCompleteSchema = z.object({
  complaint: z.string().trim().min(1).max(4000),
  urgency: z.enum(["routine", "urgent", "emergency"]),
  notes: z.string().trim().max(4000).optional().or(z.literal("")),
});

export const clinicalNoteTypeSchema = z.enum([
  "consultation", "progress", "admission", "nursing", "discharge", "referral", "procedure", "followup", "maternity", "pediatric",
]);

export const createDraftEntrySchema = z.object({
  title: z.string().trim().min(1).max(300),
  subjective: z.string().trim().max(20000),
  objective: z.string().trim().max(20000),
  assessment: z.string().trim().max(20000),
  plan: z.string().trim().max(20000),
  clinicalOccurredAt: z.string().datetime(),
  changeNote: z.string().trim().min(5).max(2000),
  noteType: clinicalNoteTypeSchema.optional().default("consultation"),
});

export const noteVoidSchema = z.object({
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(10).max(2000),
});

export const noteArchiveSchema = z.object({
  reason: z.string().trim().min(5).max(2000).optional(),
});

export const noteAttachmentSchema = z.object({
  uploadId: uuidSchema,
});

export const updateDraftEntrySchema = createDraftEntrySchema.extend({
  expectedVersion: z.number().int().min(1),
});

export const signEntrySchema = z.object({
  expectedVersion: z.number().int().min(1),
});

export const amendEntrySchema = z.object({
  expectedVersion: z.number().int().min(1),
  changeNote: z.string().trim().min(10).max(2000),
  title: z.string().trim().min(1).max(300),
  subjective: z.string().trim().max(20000),
  objective: z.string().trim().max(20000),
  assessment: z.string().trim().max(20000),
  plan: z.string().trim().max(20000),
  clinicalOccurredAt: z.string().datetime(),
});

export const enteredInErrorSchema = z.object({
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(10).max(2000),
});

export const aiAssistSchema = z.object({
  patientId: uuidSchema,
  encounterId: uuidSchema,
  encounterState: z.enum(["planned", "arrived", "triaged", "in-progress", "completed", "cancelled", "entered-in-error"]),
  existingContent: z.string().trim().max(20000).optional(),
});

export const observationSchema = z.object({
  coding: codingSchema,
  value: z.number().finite(),
  unit: z.object({
    code: z.string().min(1).max(30),
    system: z.string().url().default("http://unitsofmeasure.org"),
  }),
  occurredAt: z.string().datetime(),
  note: z.string().max(2000).optional().or(z.literal("")),
});

export const conditionSchema = z.object({
  coding: codingSchema,
  clinicalStatus: z.enum(["active", "recurrence", "relapse", "inactive", "remission", "resolved"]).default("active"),
  onsetDate: z.string().date().optional().nullable(),
  note: z.string().max(4000).optional().or(z.literal("")),
});

export const allergyStatusSchema = z.object({
  status: z.enum(["inactive", "entered-in-error"]),
  reason: z.string().trim().min(5).max(2000),
});

export const allergySchema = z.object({
  state: z.enum(["unknown", "none", "recorded"]),
  substance: codingSchema.optional().nullable(),
  reaction: codingSchema.optional().nullable(),
  severity: z.enum(["mild", "moderate", "severe", "unknown"]).default("unknown"),
  note: z.string().max(2000).optional().or(z.literal("")),
});

export const followUpSchema = z.object({
  dueDate: z.string().date(),
  instructions: z.string().trim().min(1).max(4000),
});

export const referralSchema = z.object({
  toFacility: z.string().trim().min(1).max(300),
  reason: z.string().trim().min(1).max(4000),
  priority: z.enum(["routine", "urgent", "emergency"]).default("routine"),
});

export const createGrantSchema = z.object({
  patientId: uuidSchema,
  recipientTenantId: uuidSchema,
  sourceTenantIds: z.array(uuidSchema).min(1),
  categories: z
    .array(z.enum(["encounter", "note", "observation", "condition", "allergy", "follow-up", "referral"]))
    .min(1),
  purpose: z.string().trim().min(5).max(1000),
  legalBasis: z.enum(["patient-consent", "continuing-care", "emergency", "statutory"]),
  authorizationEvidence: z.string().trim().min(5).max(2000),
  startsAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  sensitivityExclusions: z
    .array(z.enum(["mental-health", "reproductive-health", "genetic", "hiv"]))
    .default([]),
});

export const revokeGrantSchema = z.object({
  reason: z.string().trim().min(5).max(2000),
});

export const emergencyOverrideSchema = z.object({
  patientId: uuidSchema,
  encounterId: uuidSchema,
  reason: z.string().trim().min(10).max(2000),
  password: z.string().trim().min(1).max(200),
  totpCode: z.string().trim().regex(/^\d{6}$/),
});

export const emergencyOverrideRevokeSchema = z.object({
  reason: z.string().trim().min(5).max(2000),
});

export const credentialSchema = z.object({
  subjectType: z.enum(["practitioner", "facility"]),
  subjectUserId: uuidSchema.optional().nullable(),
  subjectTenantId: uuidSchema.optional().nullable(),
  onboardingCaseId: uuidSchema.optional().nullable(),
  credentialType: z.string().trim().min(1).max(120),
  issuer: z.string().trim().min(1).max(300),
  jurisdiction: z.string().trim().min(1).max(120),
  regulatorCode: z.string().trim().max(40).optional().or(z.literal("")),
  registrationNumber: z.string().trim().max(120).optional().or(z.literal("")),
  licenceNumber: z.string().trim().max(120).optional().or(z.literal("")),
  credentialNumber: z.string().trim().min(1).max(120),
  qualifications: z.string().trim().max(2000).optional().or(z.literal("")),
  specialtyCredentials: z.array(z.string().trim().min(1).max(160)).max(20).default([]),
  scope: z.string().trim().max(1000).optional().or(z.literal("")),
  issuedOn: z.string().date(),
  expiresOn: z.string().date(),
  evidenceUploadId: uuidSchema.optional().nullable(),
});

export const credentialDecisionSchema = z.object({
  decision: z.enum(["verified", "rejected"]),
  reason: z.string().trim().min(10).max(2000),
  checksPerformed: z.string().trim().min(5).max(3000),
  expiresOn: z.string().date().optional().nullable(),
});

export const facilityCredentialDecisionSchema = z.object({
  decision: z.enum(["verified", "rejected", "suspended", "expired"]),
  reason: z.string().trim().min(10).max(2000),
  checksPerformed: z.string().trim().max(3000).optional().or(z.literal("")),
  expiresOn: z.string().date().optional().nullable(),
});

export const uploadSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  declaredType: z.string().trim().min(3).max(120),
  dataBase64: z.string().min(1).max(7 * 1024 * 1024),
  patientId: uuidSchema.optional(),
});

export const passwordForgotSchema = z.object({ email: emailSchema });
export const passwordResetSchema = z.object({
  token: z.string().min(20),
  password: passwordSchema,
});

export const switchTenantSchema = z.object({ tenantId: uuidSchema });
export const verifyEmailSchema = z.object({ token: z.string().min(20) });

export const terminologyLookupSchema = z.object({
  system: z.string().url(),
  code: z.string().min(1).max(100),
  version: z.string().max(500).optional(),
  display: z.string().max(1000).optional(),
});

export const terminologyValidateSchema = terminologyLookupSchema.extend({
  valueSet: z.string().url().optional(),
  valueSetVersion: z.string().max(500).optional(),
});

export const terminologyExpandSchema = z.object({
  valueSet: z.string().url(),
  valueSetVersion: z.string().max(500).optional(),
  filter: z.string().max(200).optional(),
  count: z.number().int().min(1).max(100).default(50),
  offset: z.number().int().min(0).default(0),
  activeOnly: z.boolean().default(true),
});

export const terminologyTranslateSchema = z.object({
  conceptMap: z.string().url(),
  conceptMapVersion: z.string().max(500).optional(),
  system: z.string().url(),
  code: z.string().min(1).max(100),
});

export type Role = z.infer<typeof roleSchema>;
export type Coding = z.infer<typeof codingSchema>;

// M2 clinical departments and M3 operations.
export const wardSchema = z.object({
  name: z.string().trim().min(2).max(120),
  wardType: z.enum(["general", "adult-male", "adult-female", "pediatric", "surgical", "maternity", "nicu", "icu"]),
  description: z.string().trim().max(1000).optional().or(z.literal("")),
  /** The accommodation tier that prices nights on this ward. */
  tierId: uuidSchema.optional().nullable(),
});

export const bedSchema = z.object({
  label: z.string().trim().min(1).max(40),
  features: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}),
});

export const wardUpdateSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  status: z.enum(["open", "closed"]).optional(),
  description: z.string().trim().max(1000).optional().or(z.literal("")),
  tierId: uuidSchema.optional().nullable(),
}).refine((value) => value.name !== undefined || value.status !== undefined || value.description !== undefined || value.tierId !== undefined, {
  message: "Provide at least one field to update",
});

/** Staff set these by hand; a bed becomes occupied only through an admission. */
export const bedStatusSchema = z.object({
  status: z.enum(["available", "cleaning", "unavailable", "reserved"]),
  reason: z.string().trim().max(1000).optional(),
  expectedVersion: z.number().int().min(1).optional(),
}).refine((value) => !["unavailable", "reserved"].includes(value.status) || (value.reason ?? "").trim().length >= 5, {
  message: "Give the reason the bed is reserved or out of use (at least 5 characters)",
  path: ["reason"],
});

export const accommodationTierSchema = z.object({
  code: z.string().trim().regex(/^[A-Z][A-Z0-9_]{1,30}$/, "Use capital letters, digits and underscores"),
  name: z.string().trim().min(2).max(80),
  nightlyRate: z.number().positive().max(1e9),
  currency: z.string().trim().regex(/^[A-Z]{3}$/),
  includedServices: z.array(z.string().trim().min(2).max(120)).max(20).default([]),
});

export const accommodationTierUpdateSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  nightlyRate: z.number().positive().max(1e9).optional(),
  includedServices: z.array(z.string().trim().min(2).max(120)).max(20).optional(),
  active: z.boolean().optional(),
  expectedVersion: z.number().int().min(1),
});

export const admissionSchema = z.object({
  patientId: uuidSchema,
  encounterId: uuidSchema,
  wardType: z.enum(["general", "adult-male", "adult-female", "pediatric", "surgical", "maternity", "nicu", "icu"]),
  wardId: uuidSchema.optional().nullable(),
  attendingUserId: uuidSchema.optional().nullable(),
  reason: z.string().trim().min(5).max(4000),
});

export const admissionBedSchema = z.object({
  bedId: uuidSchema,
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().max(1000).optional(),
});

export const admissionTransitionSchema = z.object({
  status: z.enum(["discharged", "transferred-out", "deceased", "cancelled"]),
  expectedVersion: z.number().int().min(1),
  summary: z.string().trim().max(20000).optional().or(z.literal("")),
  reason: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const nursingAssessmentSchema = z.object({
  shift: z.enum(["day", "evening", "night"]),
  notes: z.string().trim().min(2).max(10000),
  painScore: z.number().int().min(0).max(10).optional().nullable(),
  mobility: z.string().trim().max(500).optional().or(z.literal("")),
  skin: z.string().trim().max(500).optional().or(z.literal("")),
});

export const nursingTaskSchema = z.object({
  description: z.string().trim().min(2).max(2000),
  dueAt: z.string().datetime().optional().nullable(),
});

export const nursingTaskUpdateSchema = z.object({
  status: z.enum(["completed", "cancelled"]),
  note: z.string().trim().max(1000).optional().or(z.literal("")),
});

/** Shift handover. SBAR fields are preferred; a plain summary is still accepted from older clients. */
export const handoffSchema = z.object({
  toUserId: uuidSchema,
  shift: z.enum(["day", "evening", "night"]).optional().nullable(),
  summary: z.string().trim().max(10000).optional().or(z.literal("")),
  situation: z.string().trim().max(1000).optional().or(z.literal("")),
  background: z.string().trim().max(1000).optional().or(z.literal("")),
  assessment: z.string().trim().max(1000).optional().or(z.literal("")),
  recommendation: z.string().trim().max(1000).optional().or(z.literal("")),
  pendingTasks: z.string().trim().max(1000).optional().or(z.literal("")),
}).refine((handoff) => (handoff.situation ?? "").trim().length >= 3 || (handoff.summary ?? "").trim().length >= 5, {
  message: "Write the situation (or a summary) for the handover",
  path: ["situation"],
});

/** Ward observations; NEWS2 is computed on the server from these values. */
export const nursingObservationSchema = z.object({
  takenAt: z.string().datetime().optional().nullable(),
  respiratoryRate: z.number().min(2).max(90).optional().nullable(),
  spo2: z.number().min(40).max(100).optional().nullable(),
  spo2Scale: z.union([z.literal(1), z.literal(2)]).optional().nullable(),
  onOxygen: z.boolean().optional().nullable(),
  oxygenFlow: z.number().min(0).max(60).optional().nullable(),
  oxygenDevice: z.string().trim().max(60).optional().nullable(),
  bpSystolic: z.number().min(40).max(300).optional().nullable(),
  bpDiastolic: z.number().min(20).max(200).optional().nullable(),
  pulseBpm: z.number().min(20).max(260).optional().nullable(),
  consciousness: z.enum(["A", "C", "V", "P", "U"]).optional().nullable(),
  temperatureC: z.number().min(25).max(45).optional().nullable(),
  painScore: z.number().int().min(0).max(10).optional().nullable(),
  bloodGlucose: z.number().min(0.5).max(40).optional().nullable(),
  notes: z.string().trim().max(1000).optional().or(z.literal("")),
});

export const nursingNoteSchema = z.object({
  noteType: z.enum(["progress", "assessment", "procedure", "communication", "incident", "admission", "discharge"]),
  shift: z.enum(["day", "evening", "night"]),
  body: z.string().trim().min(5).max(4000),
});

export const nursingCarePlanSchema = z.object({
  problem: z.string().trim().min(3).max(200),
  goal: z.string().trim().min(3).max(600),
  interventions: z.string().trim().min(5).max(2000),
  priority: z.enum(["high", "medium", "low"]).default("medium"),
  reviewDue: z.string().date().optional().nullable(),
});

export const nursingCarePlanReviewSchema = z.object({
  progress: z.enum(["improving", "unchanged", "deteriorating", "goal_met"]),
  evaluation: z.string().trim().min(5).max(2000),
  interventions: z.string().trim().max(2000).optional().or(z.literal("")),
  status: z.enum(["active", "resolved", "discontinued"]).optional().nullable(),
  nextReview: z.string().date().optional().nullable(),
  expectedVersion: z.number().int().min(1),
});

/** Correcting a ward record (observation, note, fluid entry): never deleted, marked entered-in-error with a reason. */
export const wardRecordErrorSchema = z.object({
  reason: z.string().trim().min(5).max(500),
});

export const theatreSchema = z.object({
  name: z.string().trim().min(2).max(120),
  status: z.enum(["available", "maintenance", "closed"]).default("available"),
});

export const theatreCaseSchema = z.object({
  patientId: uuidSchema,
  encounterId: uuidSchema,
  admissionId: uuidSchema.optional().nullable(),
  procedureName: z.string().trim().min(2).max(500),
  procedureCoding: codingSchema.optional().nullable(),
  laterality: z.enum(["left", "right", "bilateral", "not-applicable"]).default("not-applicable"),
  site: z.string().trim().max(200).optional().or(z.literal("")),
  urgency: z.enum(["routine", "urgent", "emergency"]).default("routine"),
  scheduledAt: z.string().datetime(),
  theatreId: uuidSchema.optional().nullable(),
  surgeonUserId: uuidSchema.optional().nullable(),
  anesthetistUserId: uuidSchema.optional().nullable(),
});

export const theatreCaseTransitionSchema = z.object({
  status: z.enum(["scheduled", "preop-ready", "in-theatre", "recovery", "completed", "cancelled"]),
  expectedVersion: z.number().int().min(1),
  emergencyExceptionReason: z.string().trim().min(10).max(2000).optional(),
  cancellationReason: z.string().trim().min(5).max(2000).optional(),
});

export const preopAssessmentSchema = z.object({
  investigationsReviewed: z.boolean(),
  fitness: z.string().trim().min(2).max(4000),
  notes: z.string().trim().max(10000).optional().or(z.literal("")),
});

export const theatreConsentSchema = z.object({
  procedureConsent: z.boolean(),
  siteMarked: z.boolean(),
  consentReference: z.string().trim().min(2).max(500),
});

export const theatreChecklistSchema = z.object({
  stage: z.enum(["sign-in", "time-out", "sign-out"]),
  items: z.record(z.string(), z.boolean()),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const anesthesiaRecordSchema = z.object({
  anesthesiaType: z.string().trim().min(2).max(200),
  notes: z.string().trim().min(2).max(20000),
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime().optional().nullable(),
});

export const recoveryObservationSchema = z.object({
  respiratory: z.string().trim().min(1).max(1000),
  circulation: z.string().trim().min(1).max(1000),
  consciousness: z.string().trim().min(1).max(1000),
  pain: z.string().trim().min(1).max(1000),
  notes: z.string().trim().max(4000).optional().or(z.literal("")),
  occurredAt: z.string().datetime(),
});

export const theatreCountSchema = z.object({
  itemType: z.string().trim().min(1).max(200),
  expectedCount: z.number().int().min(0),
  actualCount: z.number().int().min(0),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const theatreSpecimenSchema = z.object({
  specimenType: z.string().trim().min(1).max(200),
  destination: z.string().trim().min(1).max(300),
});

export const labTestSchema = z.object({
  name: z.string().trim().min(2).max(300),
  loincSystem: z.string().url().default("http://loinc.org"),
  loincVersion: z.string().trim().min(1).max(200),
  loincCode: z.string().trim().min(1).max(100),
  specimenType: z.string().trim().min(1).max(200),
  method: z.string().trim().max(300).optional().or(z.literal("")),
  unitCode: z.string().trim().min(1).max(60),
  mappedReviewed: z.boolean().default(false),
});

export const serviceOrderSchema = z.object({
  patientId: uuidSchema,
  encounterId: uuidSchema,
  orderType: z.enum(["laboratory", "imaging", "other"]),
  priority: z.enum(["routine", "urgent", "emergency"]).default("routine"),
  clinicalNote: z.string().trim().min(2).max(4000),
  items: z.array(z.object({
    labTestId: uuidSchema.optional().nullable(),
    name: z.string().trim().min(1).max(300),
    specimenType: z.string().trim().max(200).optional().or(z.literal("")),
  })).min(1).max(50),
});

export const orderTransitionSchema = z.object({
  status: z.enum(["collected", "in-progress", "resulted", "cancelled"]),
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().max(2000).optional(),
});

export const specimenSchema = z.object({
  orderItemId: uuidSchema,
  specimenType: z.string().trim().min(1).max(200),
  collectedAt: z.string().datetime().optional().nullable(),
});

export const specimenTransitionSchema = z.object({
  status: z.enum(["received", "rejected"]),
  reason: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const labResultSchema = z.object({
  orderItemId: uuidSchema,
  valueNum: z.number().finite().optional().nullable(),
  valueText: z.string().trim().max(4000).optional().or(z.literal("")),
  unitCode: z.string().trim().max(60).optional().or(z.literal("")),
  referenceRange: z.string().trim().max(500).optional().or(z.literal("")),
  interpretation: z.enum(["normal", "abnormal", "critical", "indeterminate"]).default("indeterminate"),
  critical: z.boolean().default(false),
  status: z.enum(["preliminary", "final"]).default("preliminary"),
});

export const labResultCorrectionSchema = z.object({
  valueNum: z.number().finite().optional().nullable(),
  valueText: z.string().trim().max(4000).optional().or(z.literal("")),
  unitCode: z.string().trim().max(60).optional().or(z.literal("")),
  referenceRange: z.string().trim().max(500).optional().or(z.literal("")),
  interpretation: z.enum(["normal", "abnormal", "critical", "indeterminate"]).default("indeterminate"),
  critical: z.boolean().default(false),
  changeReason: z.string().trim().min(10).max(2000),
  expectedVersion: z.number().int().min(1),
});

export const criticalCommunicationSchema = z.object({
  recipientUserId: uuidSchema,
  method: z.enum(["phone", "in-person", "secure-message"]),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const imagingStudySchema = z.object({
  orderItemId: uuidSchema,
  modality: z.string().trim().min(2).max(20),
  bodySite: z.string().trim().min(1).max(200),
  studyInstanceUid: z.string().trim().max(200).optional().or(z.literal("")),
  accession: z.string().trim().max(100).optional().or(z.literal("")),
  pacsState: z.enum(["not-configured", "pending", "reconciled", "quarantined"]).default("not-configured"),
  reconciliationNote: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const diagnosticReportSchema = z.object({
  orderItemId: uuidSchema,
  studyId: uuidSchema.optional().nullable(),
  findings: z.string().trim().min(2).max(20000),
  impression: z.string().trim().min(2).max(10000),
  critical: z.boolean().default(false),
  status: z.enum(["preliminary", "final"]).default("preliminary"),
});

export const diagnosticReportCorrectionSchema = z.object({
  findings: z.string().trim().min(2).max(20000),
  impression: z.string().trim().min(2).max(10000),
  critical: z.boolean().default(false),
  changeReason: z.string().trim().min(10).max(2000),
  expectedVersion: z.number().int().min(1),
});

export const diagnosticAssignmentSchema = z.object({
  reporterUserId: uuidSchema,
});

export const diagnosticReleaseSchema = z.object({
  releaseNote: z.string().trim().min(5).max(2000),
  expectedVersion: z.number().int().min(1).optional(),
});

export const criticalAcknowledgementSchema = z.object({
  note: z.string().trim().min(5).max(2000),
});

export const medicineSchema = z.object({
  name: z.string().trim().min(2).max(300),
  strength: z.string().trim().min(1).max(100),
  form: z.string().trim().min(1).max(100),
  route: z.string().trim().min(1).max(100),
  codeSystem: z.string().url().optional().or(z.literal("")),
  codeVersion: z.string().trim().max(200).optional().or(z.literal("")),
  code: z.string().trim().max(100).optional().or(z.literal("")),
  knowledgeSource: z.string().trim().max(500).optional().or(z.literal("")),
});

export const medicationOrderSchema = z.object({
  patientId: uuidSchema,
  encounterId: uuidSchema,
  medicineId: uuidSchema,
  doseText: z.string().trim().min(1).max(300),
  route: z.string().trim().min(1).max(100),
  frequency: z.string().trim().min(1).max(200),
  durationDays: z.number().int().min(1).max(365).optional().nullable(),
  /** Required only when the medicine conflicts with a recorded allergy: why it is still prescribed. */
  allergyOverrideReason: z.string().trim().max(2000).optional().nullable(),
});

export const medicationReviewSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  note: z.string().trim().min(5).max(4000),
});

export const dispenseSchema = z.object({
  orderId: uuidSchema,
  lotId: uuidSchema,
  quantity: z.number().positive().max(100000),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const administrationSchema = z.object({
  orderId: uuidSchema,
  doseText: z.string().trim().min(1).max(300),
  administeredAt: z.string().datetime(),
  site: z.string().trim().max(200).optional().or(z.literal("")),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
  status: z.enum(["administered", "refused", "held"]).default("administered"),
  witnessedBy: uuidSchema.optional().nullable(),
});

export const stockLotSchema = z.object({
  medicineId: uuidSchema,
  lotNumber: z.string().trim().min(1).max(100),
  expiresOn: z.string().date(),
  quantity: z.number().min(0).max(10000000),
  location: z.string().trim().min(1).max(200),
});

export const stockMovementSchema = z.object({
  lotId: uuidSchema,
  delta: z.number().min(-10000000).max(10000000),
  reason: z.string().trim().min(3).max(1000),
});

export const prescriptionItemSchema = z.object({
  itemId: uuidSchema,
  doseText: z.string().trim().min(1).max(300),
  route: z.string().trim().min(1).max(100),
  frequency: z.string().trim().min(1).max(200),
  quantity: z.number().positive().max(100000),
  repeatsAllowed: z.number().int().min(0).max(24).default(0),
  directions: z.string().trim().max(1000).optional().or(z.literal("")),
  prescriptionOnly: z.boolean().default(true),
});

export const prescriptionSchema = z.object({
  patientId: uuidSchema,
  encounterId: uuidSchema.nullable().optional(),
  reference: z.string().trim().min(3).max(80),
  issuedOn: z.string().date().optional(),
  expiresOn: z.string().date().nullable().optional(),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
  items: z.array(prescriptionItemSchema).min(1).max(50),
  /** Required only when a prescribed medicine conflicts with a recorded allergy: why it is still prescribed. */
  allergyOverrideReason: z.string().trim().max(2000).optional().nullable(),
});

export const prescriptionCancelSchema = z.object({
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(5).max(1000),
});

export const pharmacySaleLineSchema = z.object({
  itemId: uuidSchema,
  quantity: z.number().positive().max(100000),
  /** A price that differs from the chosen price list is an override: it needs an authorized role and a reason. */
  unitPrice: z.number().min(0).max(1_000_000_000).optional(),
  priceOverrideReason: z.string().trim().min(5).max(500).optional(),
  discount: z.number().min(0).max(1_000_000_000).default(0),
  prescriptionItemId: uuidSchema.nullable().optional(),
});

/** Where a Drugshop POS takes its selling prices from: the item's own price, the global catalogue, or a published facility price list. */
export const POS_PRICE_BASES = ["item", "global", "list"] as const;
export const ELECTRONIC_PAYMENT_METHODS = ["mobile-money", "bank-transfer", "card"] as const;

export const pharmacySaleSchema = z.object({
  locationId: uuidSchema,
  patientId: uuidSchema.nullable().optional(),
  prescriptionId: uuidSchema.nullable().optional(),
  prescriptionReference: z.string().trim().max(80).optional().or(z.literal("")),
  currency: z.string().trim().length(3).regex(/^[A-Z]{3}$/).default("UGX"),
  discount: z.number().min(0).max(1_000_000_000).default(0),
  paymentMethod: z.enum(["cash", "mobile-money", "bank-transfer", "card", "manual"]),
  paymentReference: z.string().trim().max(200).optional().or(z.literal("")),
  /** Price source for the whole sale. Omitted keeps the legacy behaviour: the item's own selling price. */
  priceBasis: z.enum(POS_PRICE_BASES).optional(),
  priceListId: uuidSchema.nullable().optional(),
  /** Cash handed over by the customer. Required for cash sales from the Drugshop POS; change is computed by the server. */
  amountTendered: z.number().min(0).max(1_000_000_000).optional(),
  /** The operator's confirmation that an electronic payment was received with the given reference. */
  paymentConfirmed: z.boolean().optional(),
  lines: z.array(pharmacySaleLineSchema).min(1).max(100),
}).superRefine((value, ctx) => {
  if (value.priceBasis === "list" && !value.priceListId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["priceListId"], message: "Choose the price list" });
  }
  if (value.priceListId && value.priceBasis !== "list") {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["priceBasis"], message: "A price list id needs priceBasis 'list'" });
  }
});

export const pharmacySaleReturnSchema = z.object({
  reason: z.string().trim().min(5).max(1000),
  refundMethod: z.enum(["cash", "mobile-money", "bank-transfer", "card", "manual", "none"]),
  refundReference: z.string().trim().max(200).optional().or(z.literal("")),
  lines: z.array(z.object({
    saleLineId: uuidSchema,
    quantity: z.number().positive().max(100000),
    condition: z.enum(["resaleable", "damaged", "expired"]),
  })).min(1).max(100),
});

export const pharmacySaleVoidSchema = z.object({
  reason: z.string().trim().min(5).max(1000),
});

export const serviceCatalogSchema = z.object({
  code: z.string().trim().min(1).max(50),
  name: z.string().trim().min(2).max(300),
  category: z.enum(CATALOGUE_CATEGORIES),
  itemType: z.enum(BILLABLE_ITEM_TYPES).default("service"),
  price: z.number().min(0).max(100000000),
  currency: z.enum(FACILITY_PRICE_CURRENCIES),
  departmentId: uuidSchema.nullable().optional(),
  description: z.string().trim().max(1000).optional().or(z.literal("")),
  unitOfMeasure: z.string().trim().max(40).optional().or(z.literal("")),
  active: z.boolean().default(true),
  /** Test prices are for training and set-up; they can never be charged on a bill. */
  priceStatus: z.enum(PRICE_STATUSES).default("approved"),
}).strict();

export const serviceCatalogUpdateSchema = z.object({
  expectedVersion: z.number().int().min(1),
  name: z.string().trim().min(2).max(300).optional(),
  category: z.enum(CATALOGUE_CATEGORIES).optional(),
  itemType: z.enum(BILLABLE_ITEM_TYPES).optional(),
  price: z.number().min(0).max(100000000).optional(),
  currency: z.enum(FACILITY_PRICE_CURRENCIES).optional(),
  departmentId: uuidSchema.nullable().optional(),
  description: z.string().trim().max(1000).optional().or(z.literal("")),
  unitOfMeasure: z.string().trim().max(40).optional().or(z.literal("")),
  active: z.boolean().optional(),
  priceStatus: z.enum(PRICE_STATUSES).optional(),
  reason: z.string().trim().max(500).optional().or(z.literal("")),
  /** Acknowledges a significant price change, approving a price, or deactivating an item in use. */
  confirm: z.boolean().optional(),
}).strict();

export const facilityBillingSettingsSchema = z.object({
  expectedVersion: z.number().int().min(0),
  allowedCurrencies: z.array(z.enum(FACILITY_PRICE_CURRENCIES)).min(1).max(FACILITY_PRICE_CURRENCIES.length),
  allowZeroPrices: z.boolean(),
  allowManualCharges: z.boolean(),
  significantChangePercent: z.number().min(1).max(100),
  registrationChargeEnabled: z.boolean().default(false),
  registrationChargeCatalogId: uuidSchema.nullable().default(null),
}).strict();

export const priceConversionQuoteSchema = z.object({ targetCurrency: z.enum(FACILITY_PRICE_CURRENCIES) }).strict();

export const priceConversionApplySchema = z.object({
  lockId: uuidSchema,
  expectedVersion: z.number().int().min(1),
  confirm: z.literal(true),
}).strict();

export const paymentRefundSchema = z.object({
  amount: z.number().positive().max(100000000),
  method: z.enum(["cash", "mobile-money", "bank-transfer", "other"]),
  reference: z.string().trim().max(200).optional().or(z.literal("")),
  reason: z.string().trim().min(5).max(500),
}).strict();

export const invoiceVoidSchema = z.object({ reason: z.string().trim().min(5).max(500) }).strict();

export const billingWaiverSchema = z.object({
  recommendationIds: z.array(uuidSchema).max(200).default([]),
  supplyUsageIds: z.array(uuidSchema).max(200).default([]),
  reason: z.string().trim().min(5).max(500),
}).strict().refine((body) => body.recommendationIds.length + body.supplyUsageIds.length > 0, { message: "Choose at least one item to waive" });

// ---------------------------------------------------------------- platform subscription

export const planQuoteSchema = z.object({ planId: uuidSchema }).strict();

export const planAcceptSchema = z.object({
  planId: uuidSchema,
  disclosureDigest: z.string().regex(/^[0-9a-f]{64}$/),
  accept: z.literal(true),
}).strict();

export const subscriptionCancelSchema = z.object({ reason: z.string().trim().min(3).max(500) }).strict();

const majorAmount = z.string().trim().regex(/^\d{1,9}(\.\d{1,2})?$/, "Enter an amount such as 15 or 15.50");

export const subscriptionPaymentSchema = z.object({
  amount: majorAmount,
  method: z.enum(["bank-transfer", "card", "mobile-money", "cash", "other"]),
  status: z.enum(["succeeded", "failed"]),
  reference: z.string().trim().min(2).max(200),
  failureReason: z.string().trim().min(3).max(500).optional(),
}).strict().refine((body) => body.status !== "failed" || Boolean(body.failureReason), { message: "A failed payment needs a reason", path: ["failureReason"] });

export const subscriptionRefundSchema = z.object({ amount: majorAmount, reason: z.string().trim().min(5).max(500) }).strict();

export const subscriptionStatusActionSchema = z.object({
  action: z.enum(["suspend", "reinstate", "grant-trial"]),
  reason: z.string().trim().min(5).max(500),
}).strict();

export const usageCorrectionSchema = z.object({
  correctedQuantity: z.number().min(0).max(1e15),
  reason: z.string().trim().min(5).max(500),
}).strict();

export const planDraftSchema = z.object({
  code: z.enum(["basic", "standard", "advanced", "enterprise"]),
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(1000).default(""),
  monthlyPrice: majorAmount,
  maxMonthlyCharge: majorAmount.optional(),
  usageOverages: z.boolean(),
  features: z.array(z.string().trim().regex(/^[a-z][a-z0-9-]{1,40}$/)).max(40),
  contractRequired: z.boolean().default(false),
  rules: z.array(z.object({
    resource: z.string().trim().regex(/^[a-z][a-z0-9_.]+$/),
    treatment: z.enum(["included", "excluded", "billable"]),
    includedQuantity: z.number().min(0).nullable(),
    limitQuantity: z.number().min(0).nullable(),
    unitRateMinor: z.number().min(0).nullable(),
    rateUnitQuantity: z.number().positive().default(1),
  }).strict()).max(20),
}).strict();

export const planApproveSchema = z.object({ approvalReference: z.string().trim().min(5).max(300) }).strict();

export const subscriptionPricingSettingsSchema = z.object({
  automaticConversionEnabled: z.boolean(),
  cacheValidityHours: z.number().int().min(1).max(720),
  note: z.string().trim().max(500).optional(),
}).strict();

export const subscriptionFxManualRateSchema = z.object({
  base: z.literal("USD").default("USD"),
  quote: z.literal("UGX").default("UGX"),
  rate: z.number().finite().positive().max(1_000_000),
  expiresAt: z.string().datetime(),
  note: z.string().trim().max(500).optional(),
}).strict();

export const subscriptionPlanLocalPriceSchema = z.object({
  billingInterval: z.enum(["daily", "weekly", "monthly", "quarterly", "annually"]).default("monthly"),
  currency: z.literal("UGX").default("UGX"),
  localPriceUgx: z.number().int().positive().max(1_000_000_000_000),
  effectiveFrom: z.string().datetime().optional(),
  effectiveTo: z.string().datetime().nullable().optional(),
  note: z.string().trim().max(500).optional(),
}).strict();


export const legalAcknowledgmentSchema = z.object({
  termsAccepted: z.boolean().default(false),
  privacyPolicyAccepted: z.boolean().default(false),
  termsDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  acceptedAt: z.string().datetime().optional(),
}).strict();

export const importExportSchema = z.object({
  format: z.enum(["csv", "json", "xml"]),
  scope: z.enum(["tenant", "department", "unit"]),
  roleRequirement: z.enum(["any", "cashier", "finance", "department_admin", "unit_lead", "facility_admin"]),
  allowPartial: z.boolean().default(false),
  validateAgainstCatalogue: z.boolean().default(true),
}).strict();

export const importDataSchema = z.object({
  sourceFormat: z.enum(["csv", "json", "fhir"]),
  tenantId: uuidSchema.optional().nullable(),
  departmentId: uuidSchema.optional().nullable(),
  unitId: uuidSchema.optional().nullable(),
  data: z.any(),
  validate: z.boolean().default(true),
}).strict();

export const exportDataSchema = z.object({
  format: z.enum(["csv", "json", "fhir"]),
  scope: z.enum(["tenant", "department", "unit"]),
  includeSensitive: z.boolean().default(false),
  filterByRole: z.enum(["any", "cashier", "finance", "department_admin", "unit_lead", "facility_admin"]).optional(),
}).strict();

export const reportingRuleSchema = z.object({
  code: z.string().min(3).max(80),
  label: z.string().min(1).max(200),
  metric: z.string().min(1).max(80),
  periodType: z.enum(["Monthly", "Quarterly", "Weekly"]),
  reportingFrequency: z.enum(["daily", "weekly", "monthly", "quarterly"]),
  submissionDueDay: z.number().int().min(1).max(31),
  validationStartDay: z.number().int().min(1).max(31),
  validationEndDay: z.number().int().min(1).max(31),
  lockAfterDay: z.number().int().min(1).max(31),
  unitId: uuidSchema.optional().nullable(),
  departmentId: uuidSchema.optional().nullable(),
}).strict();

export const reportingTemplateSchema = z.object({
  code: z.string().min(3).max(80),
  name: z.string().min(2).max(200),
  description: z.string().trim().max(1000).optional().or(z.literal("")),
  metric: z.string().min(1).max(80),
  periodType: z.enum(["Monthly", "Quarterly", "Weekly"]),
  unitId: uuidSchema.optional().nullable(),
  departmentId: uuidSchema.optional().nullable(),
  filters: z.record(z.string(), z.string()).optional(),
  aggregateFunctions: z.array(z.enum(["count", "sum", "average", "min", "max"])).default([]),
  displayUnits: z.array(z.string().min(1).max(60)).default([]),
}).strict();

// ---------------------------------------------------------------- referral sharing

export const REFERRAL_SHARE_CATEGORIES = ["encounter", "note", "observation", "condition", "allergy", "referral"] as const;

export const referralShareSchema = z.object({
  recipientTenantId: uuidSchema,
  categories: z.array(z.enum(REFERRAL_SHARE_CATEGORIES)).min(1).max(REFERRAL_SHARE_CATEGORIES.length),
  days: z.number().int().min(1).max(30),
  purpose: z.string().trim().min(5).max(500),
}).strict();

export const referralShareRevokeSchema = z.object({ reason: z.string().trim().min(5).max(500) }).strict();

// ---------------------------------------------------------------- patient workflow

export const recommendationCreateSchema = z.object({
  department: z.enum(WORKFLOW_DEPARTMENTS),
  catalogItemId: uuidSchema.nullable().optional(),
  description: z.string().trim().min(2).max(300).optional(),
  quantity: z.number().positive().max(10000).default(1),
  priority: z.enum(["routine", "urgent", "emergency"]).default("routine"),
  instructions: z.string().trim().max(4000).optional().or(z.literal("")),
  departmentId: uuidSchema.nullable().optional(),
  /** Named requester when a department accepts a walk-in or an outside referral directly. */
  externalReferrer: z.string().trim().max(300).optional().or(z.literal("")),
});

export const recommendationUpdateSchema = z.object({
  expectedVersion: z.number().int().min(1),
  priority: z.enum(["routine", "urgent", "emergency"]).optional(),
  quantity: z.number().positive().max(10000).optional(),
  instructions: z.string().trim().max(4000).optional().or(z.literal("")),
});

export const recommendationTransitionSchema = z.object({
  status: z.enum(RECOMMENDATION_STATUSES),
  expectedVersion: z.number().int().min(1),
  note: z.string().trim().max(4000).optional().or(z.literal("")),
});

/** Maps a free-text request to a priced catalogue item before it can be billed. */
export const recommendationCatalogueMapSchema = z.object({
  expectedVersion: z.number().int().min(1),
  catalogItemId: uuidSchema,
  note: z.string().trim().max(1000).optional().or(z.literal("")),
}).strict();

export const workQueueQuerySchema = z.object({
  status: z.enum(["open", "completed", "closed", "all"]).default("open"),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

// ---------------------------------------------------------------- departmental requests

/**
 * A departmental request routes work to an authoritative department. Clinical kinds must carry a
 * canonical record; administrative kinds are patient-level and never fabricate an encounter.
 */
// ---------------------------------------------------------------- financial clearance (WS4)
const routingScopeSchema = z.array(z.enum(DEPARTMENT_REQUEST_ROUTING_CODES)).max(20).default([]);
const currencyCodeSchema = z.string().trim().regex(/^[A-Z]{3}$/, "Use a three-letter currency code");

export const insuranceAuthorizationRequestSchema = z.object({
  payerName: z.string().trim().min(2).max(200),
  memberNumber: z.string().trim().max(100).optional().or(z.literal("")),
  authorizationNumber: z.string().trim().max(100).optional().or(z.literal("")),
  currency: currencyCodeSchema,
  coverageLimit: z.number().min(0).max(1e12).optional().nullable(),
  scope: routingScopeSchema,
  validUntil: z.string().date().optional().nullable(),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const insuranceAuthorizationDecisionSchema = z.object({
  status: z.enum(["eligibility_verified", "authorized", "partially_authorized", "denied", "expired", "cancelled"]),
  coverageLimit: z.number().min(0).max(1e12).optional().nullable(),
  authorizationNumber: z.string().trim().max(100).optional().or(z.literal("")),
  validUntil: z.string().date().optional().nullable(),
  decisionNote: z.string().trim().max(2000).optional().or(z.literal("")),
  expectedVersion: z.number().int().min(1),
}).refine((decision) => !["authorized", "partially_authorized"].includes(decision.status) || (decision.coverageLimit ?? 0) > 0, {
  message: "An authorization needs the amount the insurer covers",
  path: ["coverageLimit"],
});

export const paymentPlanSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("installment"),
    invoiceId: uuidSchema,
    initialDeposit: z.number().min(0).max(1e12).default(0),
    count: z.number().int().min(1).max(60),
    firstDueOn: z.string().date(),
    frequency: z.enum(["weekly", "monthly", "custom"]).default("monthly"),
    intervalDays: z.number().int().min(1).max(365).optional().nullable(),
    reason: z.string().trim().min(5).max(2000),
  }),
  z.object({
    mode: z.literal("credit"),
    currency: currencyCodeSchema,
    creditLimit: z.number().positive().max(1e12),
    scope: routingScopeSchema,
    reason: z.string().trim().min(5).max(2000),
  }),
]);

export const paymentPlanCancelSchema = z.object({
  reason: z.string().trim().min(5).max(2000),
  expectedVersion: z.number().int().min(1),
});

export const financialExceptionSchema = z.object({
  kind: z.enum(["emergency", "financial"]),
  routingCodes: routingScopeSchema,
  amount: z.number().positive().max(1e12).optional().nullable(),
  reason: z.string().trim().min(10).max(2000),
  expiresAt: z.string().datetime(),
}).refine((exception) => exception.kind !== "emergency" || exception.routingCodes.length > 0, {
  message: "An emergency exception names the departments it is for",
  path: ["routingCodes"],
});

export const financialExceptionRevokeSchema = z.object({
  reason: z.string().trim().min(5).max(2000),
});

export const departmentRequestCreateSchema = z.object({
  patientId: uuidSchema,
  encounterId: uuidSchema.nullable().optional(),
  departmentId: uuidSchema,
  unitId: uuidSchema.nullable().optional(),
  routingCode: z.enum(DEPARTMENT_REQUEST_ROUTING_CODES),
  requestKind: z.enum(DEPARTMENT_REQUEST_KINDS).default("administrative"),
  description: z.string().trim().min(2).max(300),
  instructions: z.string().trim().max(4000).optional().or(z.literal("")),
  authorizationBasis: z.string().trim().min(5).max(1000).optional().or(z.literal("")),
  authorizingClinicianId: uuidSchema.nullable().optional(),
  serviceOrderId: uuidSchema.nullable().optional(),
  medicationOrderId: uuidSchema.nullable().optional(),
  pharmacyPrescriptionId: uuidSchema.nullable().optional(),
  referralId: uuidSchema.nullable().optional(),
  followUpId: uuidSchema.nullable().optional(),
  priority: z.enum(["routine", "urgent", "emergency"]).default("routine"),
  assignedTo: uuidSchema.nullable().optional(),
  dueAt: z.string().datetime({ offset: true }).nullable().optional(),
  escalationPolicy: z.string().trim().max(200).optional().or(z.literal("")),
  source: z.enum(["staff", "patient", "external", "system"]).default("staff"),
});

export const departmentRequestUpdateSchema = z.object({
  expectedVersion: z.number().int().min(1),
  priority: z.enum(["routine", "urgent", "emergency"]).optional(),
  instructions: z.string().trim().max(4000).optional().or(z.literal("")),
  dueAt: z.string().datetime({ offset: true }).nullable().optional(),
  escalationPolicy: z.string().trim().max(200).optional().or(z.literal("")),
});

export const departmentRequestTransitionSchema = z.object({
  status: z.enum(DEPARTMENT_REQUEST_STATUSES),
  expectedVersion: z.number().int().min(1),
  note: z.string().trim().max(4000).optional().or(z.literal("")),
});

/** Set a department's operational stage (spec §5); clinical facts are never settable here. */
export const departmentRequestStageSchema = z.object({
  stage: z.string().trim().regex(/^[a-z][a-z-]{1,40}$/),
  expectedVersion: z.number().int().min(1),
});

/** Link the patient's invoice that pays for the requested service (spec §7.4). */
export const departmentRequestInvoiceSchema = z.object({
  invoiceId: uuidSchema.nullable(),
  expectedVersion: z.number().int().min(1),
});

/** Finance or administrator override of pay-before-service for one routine request. */
export const departmentRequestPaymentOverrideSchema = z.object({
  reason: z.string().trim().min(3).max(1000),
  expectedVersion: z.number().int().min(1),
});

export const departmentRequestAssignSchema = z.object({
  expectedVersion: z.number().int().min(1),
  assigneeUserId: uuidSchema.nullable(),
  note: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const departmentRequestQuerySchema = z.object({
  patientId: uuidSchema.optional(),
  departmentId: uuidSchema.optional(),
  assignedTo: uuidSchema.optional(),
  routingCode: z.enum(DEPARTMENT_REQUEST_ROUTING_CODES).optional(),
  requestKind: z.enum(DEPARTMENT_REQUEST_KINDS).optional(),
  priority: z.enum(["routine", "urgent", "emergency"]).optional(),
  status: z.enum(["open", "completed", "closed", "all"]).default("open"),
  overdue: z.enum(["true", "false"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export const departmentQueueQuerySchema = z.object({
  status: z.enum(["open", "completed", "closed", "all"]).default("open"),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export const supplyUsageSchema = z.object({
  catalogItemId: uuidSchema,
  quantity: z.number().positive().max(10000),
  recommendationId: uuidSchema.nullable().optional(),
  note: z.string().trim().max(1000).optional().or(z.literal("")),
});

export const supplyVoidSchema = z.object({ reason: z.string().trim().min(5).max(1000) });

export const encounterBillSchema = z.object({
  recommendationIds: z.array(uuidSchema).max(200).default([]),
  supplyUsageIds: z.array(uuidSchema).max(200).default([]),
}).refine((value) => value.recommendationIds.length + value.supplyUsageIds.length > 0, { message: "Select at least one item to bill" });

// ---------------------------------------------------------------- point of sale

export const cashPaymentSchema = z.object({
  amount: z.number().positive().max(100000000),
  amountTendered: z.number().positive().max(100000000).optional(),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const mobileMoneyRequestSchema = z.object({
  msisdn: z.string().trim().min(9).max(20),
  amount: z.number().positive().max(100000000),
});

export const invoiceSchema = z.object({
  patientId: uuidSchema,
  encounterId: uuidSchema.optional().nullable(),
  items: z.array(z.object({
    serviceId: uuidSchema.optional().nullable(),
    description: z.string().trim().min(1).max(300),
    quantity: z.number().positive().max(10000),
    unitPrice: z.number().min(0).max(100000000).optional(),
  })).min(1).max(100),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
  departmentId: uuidSchema.nullable().optional(),
  unitId: uuidSchema.nullable().optional(),
  /** Phase 4 terms (honoured when universal billing is enabled). */
  paymentTermsDays: z.number().int().min(0).max(365).optional(),
  servicePeriodStart: z.string().date().optional(),
  servicePeriodEnd: z.string().date().optional(),
  sourceKind: z.enum(["care", "diagnostics", "other"]).optional(),
}).refine((value) => Boolean(value.servicePeriodStart) === Boolean(value.servicePeriodEnd), {
  message: "A service period needs both a start and an end", path: ["servicePeriodEnd"],
}).refine((value) => !value.servicePeriodStart || !value.servicePeriodEnd || value.servicePeriodEnd >= value.servicePeriodStart, {
  message: "A service period must end on or after its start", path: ["servicePeriodEnd"],
});

export const documentShareLinkSchema = z.object({
  hours: z.number().int().min(1).max(168).default(72),
});

export const careBillingAgreementSchema = z.object({
  patientId: uuidSchema,
  serviceId: uuidSchema,
  description: z.string().trim().min(3).max(500),
  interval: z.enum(["weekly", "monthly", "quarterly"]),
  quantity: z.number().positive().max(10000).default(1),
  paymentTermsDays: z.number().int().min(0).max(365).default(0),
  startsOn: z.string().date(),
  endsOn: z.string().date().optional(),
});

export const paymentSchema = z.object({
  invoiceId: uuidSchema,
  amount: z.number().positive().max(100000000),
  method: z.enum(["cash", "bank-transfer", "mobile-money", "manual"]),
  reference: z.string().trim().max(200).optional().or(z.literal("")),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const paymentReversalSchema = z.object({
  reason: z.string().trim().min(10).max(2000),
});

export const claimSchema = z.object({
  invoiceId: uuidSchema,
  insurer: z.string().trim().min(2).max(300),
  coverAmount: z.number().positive().max(100000000),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const programmeSchema = z.object({
  name: z.string().trim().min(2).max(300),
  programmeType: z.enum(["primary-care", "preventive", "immunization", "chronic", "maternal", "hospice", "palliative", "community"]),
  description: z.string().trim().max(2000).optional().or(z.literal("")),
  conditionCoding: codingSchema.optional().nullable(),
});

export const enrolmentSchema = z.object({
  patientId: uuidSchema,
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const carePlanSchema = z.object({
  goals: z.array(z.object({
    description: z.string().trim().min(2).max(1000),
    targetDate: z.string().date().optional().nullable(),
  })).max(50),
  interventions: z.string().trim().min(2).max(20000),
  reviewDue: z.string().date().optional().nullable(),
  changeNote: z.string().trim().min(5).max(2000),
});

export const programmeEventSchema = z.object({
  eventType: z.enum(["immunization", "screening", "community-referral", "home-visit", "symptom", "review"]),
  details: z.string().trim().min(2).max(10000),
  occurredAt: z.string().datetime(),
  coding: codingSchema.optional().nullable(),
});

export const advanceCareSchema = z.object({
  documentType: z.enum(["advance-directive", "treatment-preference", "resuscitation-preference", "other"]),
  content: z.string().trim().min(5).max(20000),
  witnessedBy: z.string().trim().max(200).optional().or(z.literal("")),
});

export const publicHealthReportSchema = z.object({
  programmeId: uuidSchema.optional().nullable(),
  title: z.string().trim().min(3).max(300),
  periodStart: z.string().date(),
  periodEnd: z.string().date(),
  conditionSystem: z.string().url().optional().or(z.literal("")),
  conditionCode: z.string().trim().max(100).optional().or(z.literal("")),
  ageMin: z.number().int().min(0).max(130).optional().nullable(),
  ageMax: z.number().int().min(0).max(130).optional().nullable(),
  caseDefinitionVersion: z.string().trim().min(1).max(100),
  minCell: z.number().int().min(2).max(100).default(5),
});

export const publicHealthReviewSchema = z.object({
  decision: z.enum(["reviewed", "rejected"]),
  note: z.string().trim().min(5).max(4000),
  expectedVersion: z.number().int().min(1),
});

export const publicHealthReleaseSchema = z.object({
  recipient: z.string().trim().min(2).max(300),
  purpose: z.string().trim().min(5).max(1000),
  note: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const telehealthSessionSchema = z.object({
  appointmentId: uuidSchema.optional().nullable(),
  patientId: uuidSchema,
  clinicianUserId: uuidSchema,
  scheduledAt: z.string().datetime(),
});

export const telehealthConsentSchema = z.object({
  consent: z.boolean(),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const telehealthCompleteSchema = z.object({
  connectionStatus: z.enum(["completed", "failed"]),
  notes: z.string().trim().max(10000).optional().or(z.literal("")),
});

export const deviceSchema = z.object({
  serial: z.string().trim().min(3).max(200),
  manufacturer: z.string().trim().min(2).max(200),
  model: z.string().trim().min(1).max(200),
  firmware: z.string().trim().max(100).optional().or(z.literal("")),
  site: z.string().trim().max(300).optional().or(z.literal("")),
  supportedMetrics: z.array(z.object({
    nativeCode: z.string().trim().min(1).max(100),
    loincSystem: z.string().url().default("http://loinc.org"),
    loincVersion: z.string().trim().min(1).max(200),
    loincCode: z.string().trim().min(1).max(100),
    display: z.string().trim().min(1).max(300),
    unitCode: z.string().trim().min(1).max(60),
  })).default([]),
});

export const deviceAssignmentSchema = z.object({
  patientId: uuidSchema,
  encounterId: uuidSchema,
});

export const deviceObservationSchema = z.object({
  eventId: z.string().trim().min(8).max(200),
  sequence: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  nativeCode: z.string().trim().min(1).max(100),
  value: z.number().finite(),
  unit: z.string().trim().min(1).max(60),
  measuredAt: z.string().datetime(),
  quality: z.enum(["valid", "questionable", "invalid"]).default("valid"),
});

export const alertAcknowledgementSchema = z.object({
  note: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const aiJobSchema = z.object({
  taskType: z.enum(["record-summary", "diagnostic-support", "prediction", "radiology-assist", "image-analysis"]),
  patientId: uuidSchema,
  evidenceEntryIds: z.array(uuidSchema).default([]),
  studyId: uuidSchema.optional().nullable(),
});
export const carePlanUpdateSchema = carePlanSchema.extend({
  expectedVersion: z.number().int().min(1),
});

export const labResultFinalizeSchema = z.object({
  expectedVersion: z.number().int().min(1),
  note: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const operatorAlertSchema = z.object({
  id: z.string().uuid(),
  title: z.string().trim().min(2).max(200),
  level: z.enum(["info", "warn", "error", "critical"]),
  message: z.string().trim().min(5).max(2000),
  category: z.string().trim().min(3).max(80).optional(),
  operatorId: uuidSchema,
  tenantId: uuidSchema,
  departmentId: uuidSchema.optional().nullable(),
  unitId: uuidSchema.optional().nullable(),
  metadata: z.record(z.string(), z.string()).optional(),
  createdAt: z.string().datetime(),
  acknowledgedAt: z.string().datetime().optional(),
}).strict();

export const operatorNotificationSchema = z.object({
  alertId: z.string().uuid(),
  recipientRole: z.enum(["organization_admin", "department_admin", "unit_lead", "finance", "cashier"]),
  recipientId: uuidSchema.optional(),
  deliveryMethod: z.enum(["email", "sms", "in-app"]).default("email"),
  sentAt: z.string().datetime().optional(),
  deliveredAt: z.string().datetime().optional(),
  readAt: z.string().datetime().optional(),
}).strict();

// Emergency care.
export const emergencyCaseSchema = z
  .object({
    patientId: uuidSchema.optional().nullable(),
    temporaryPatient: z
      .object({
        givenName: z.string().trim().min(1).max(120).default("Unknown"),
        familyName: z.string().trim().min(1).max(120).default("Emergency"),
        dateOfBirth: z.string().date(),
        sex: z.enum(["female", "male", "other", "unknown"]).default("unknown"),
      })
      .optional()
      .nullable(),
    reason: z.string().trim().min(1).max(2000),
    arrivalMode: z.enum(["walk-in", "ambulance", "referral", "police", "other"]).default("walk-in"),
    location: z.string().trim().max(120).optional().or(z.literal("")),
    assignedUserId: uuidSchema.optional().nullable(),
  })
  .refine((value) => Boolean(value.patientId) !== Boolean(value.temporaryPatient), {
    message: "Provide either an existing patient or temporary patient details, not both",
    path: ["patientId"],
  });

export const emergencyObservationSchema = observationSchema;

/** Emergency handoffs keep the plain recipient + summary shape (ward handover uses SBAR). */
export const emergencyHandoffSchema = z.object({
  toUserId: uuidSchema,
  summary: z.string().trim().min(5).max(10000),
});

export const emergencyDispositionSchema = z.object({
  disposition: z.enum(["admitted", "discharged", "transferred", "deceased", "left-without-seen", "cancelled"]),
  note: z.string().trim().min(5).max(4000),
  expectedVersion: z.number().int().min(1),
});

// Controlled interoperability.
export const fhirBundleSchema = z.object({
  resourceType: z.literal("Bundle"),
  type: z.enum(["searchset", "collection", "document", "transaction", "batch", "history", "message", "history-instance"]).optional(),
  timestamp: z.string().datetime().optional(),
  entry: z.array(z.object({
    fullUrl: z.string().url(),
    resource: z.any(),
    search: z.object({
      mode: z.enum(["match", "include", "reset"]).optional(),
    }).optional(),
    searchParams: z.record(z.string(), z.string()).optional(),
  })).optional(),
  flag: z.object({
    idle: z.boolean().default(false),
    instant: z.boolean().default(false),
    persist: z.boolean().default(false),
  }).optional(),
}).strict();

export const fhirResourceSchema = z.object({
  resourceType: z.string().min(1).max(100),
  id: z.string().uuid().optional(),
  meta: z.object({
    lastUpdated: z.string().datetime().optional(),
    source: z.string().url().optional(),
    tag: z.array(z.object({
      system: z.string().url(),
      code: z.string().min(1).max(100),
    })).optional(),
    security: z.string().min(1).max(50).optional(),
  }).optional(),
  implicitRules: z.string().optional(),
  language: z.string().regex(/^[a-z]{2,3}(-[a-z]{1,8})?$/).optional(),
  text: z.object({
    status: z.enum(["generated", "extensions", "additional", "empty"]).default("generated"),
    div: z.string().optional(),
  }).optional(),
  metaExtension: z.array(z.object({
    url: z.string().url(),
    valueString: z.string().optional(),
    valueBoolean: z.boolean().optional(),
    valueInteger: z.number().optional(),
  })).optional(),
  extension: z.array(z.object({
    url: z.string().url(),
    valueString: z.string().optional(),
    valueBoolean: z.boolean().optional(),
    valueInteger: z.number().optional(),
  })).optional(),
  discriminator: z.object({
    type: z.string(),
    pattern: z.string().optional(),
  }).optional(),
  implicitlyKnowntype: z.boolean().default(false),
}).strict();

export const integrationClientSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(2).max(200),
  description: z.string().trim().max(1000).optional().or(z.literal("")),
  kind: z.enum(["fhir-server", "hl7-v2", "rest-api", "smtp", "sms"]),
  status: z.enum(["sandbox", "production", "retired"]).default("sandbox"),
  endpoint: z.string().url().max(500).optional(),
  authentication: z.object({
    type: z.enum(["oauth2", "api-key", "client-certificate", "http-basic"]),
    config: z.record(z.string(), z.string()).optional(),
  }).optional(),
  tenantId: uuidSchema.optional(),
  departmentId: uuidSchema.optional().nullable(),
  unitId: uuidSchema.optional().nullable(),
  allowedRoles: z.array(z.string().min(1).max(80)).default([]),
  authenticated: z.boolean().default(false),
  lastVerification: z.string().datetime().optional(),
  verificationMode: z.enum(["manual", "auto", "sandbox"]).default("manual"),
}).strict();

export const integrationVerificationSchema = z.object({
  id: z.string().uuid(),
  integrationId: z.string().uuid(),
  endpoint: z.string().url(),
  request: z.any(),
  response: z.any().optional(),
  status: z.enum(["pending", "passed", "failed"]).default("pending"),
  mode: z.enum(["sandbox", "production"]).default("sandbox"),
  testedAt: z.string().datetime(),
  testedBy: uuidSchema.optional(),
  notes: z.string().trim().max(1000).optional().or(z.literal("")),
}).strict();

// Local follow-up and referral tracking. These records are not external
// referral transmissions.
export const followUpStatusSchema = z.object({
  status: z.enum(["completed", "cancelled"]),
  note: z.string().trim().min(5).max(2000),
  expectedVersion: z.number().int().min(1),
});

export const referralStatusSchema = z.object({
  status: z.enum(["accepted", "declined", "completed", "cancelled"]),
  note: z.string().trim().min(5).max(2000),
  expectedVersion: z.number().int().min(1),
});

// Organisation and workforce.
export const departmentSchema = z.object({
  code: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9-]+$/),
  name: z.string().trim().min(2).max(160),
  departmentType: z.enum([
    "governance","patient-access","outpatient","emergency","inpatient","maternity",
    "pediatrics","critical-care","theatre","laboratory","blood-bank","radiology",
    "pharmacy","renal","mental-health","rehabilitation","nutrition","dental",
    "eye-ent","primary-community","palliative","ipc-quality","cssd","mortuary",
    "housekeeping","portering","engineering","catering","security","finance",
    "hr","procurement","digital-health","other",
  ]),
  description: z.string().trim().max(2000).optional().or(z.literal("")),
  parentDepartmentId: uuidSchema.optional().nullable(),
  enabled: z.boolean().default(true),
  /** Service category of a service unit inside the facility, e.g. pharmacy or dental; it inherits the host level. */
  serviceCategory: serviceCategorySchema.nullable().optional(),
});

export const unitSchema = z.object({
  code: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9-]+$/),
  name: z.string().trim().min(2).max(160),
  unitType: z.string().trim().min(2).max(80).default("general"),
  description: z.string().trim().max(1000).optional().or(z.literal("")),
  enabled: z.boolean().default(true),
});

export const locationSchema = z.object({
  code: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9-]+$/),
  name: z.string().trim().min(1).max(160),
  locationType: z.enum(["ward","room","bed-space","theatre","laboratory-bench","storage","office","reception","vehicle","other"]),
  description: z.string().trim().max(1000).optional().or(z.literal("")),
});

export const cadreSchema = z.object({
  code: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9-]+$/),
  name: z.string().trim().min(2).max(160),
  category: z.string().trim().min(2).max(80),
  isco08Code: z.string().trim().max(8).optional().or(z.literal("")),
  isco08Reviewed: z.boolean().default(false),
  description: z.string().trim().max(1000).optional().or(z.literal("")),
});

export const jobTitleSchema = z.object({
  name: z.string().trim().min(2).max(160),
  cadreId: uuidSchema.optional().nullable(),
  grade: z.string().trim().max(80).optional().or(z.literal("")),
});

export const onboardingStartSchema = z.object({
  givenName: z.string().trim().min(1).max(120),
  familyName: z.string().trim().min(1).max(120),
  preferredName: z.string().trim().max(120).optional().or(z.literal("")),
  professionalDisplayName: z.string().trim().max(160).optional().or(z.literal("")),
  email: z.string().email().max(254).optional().or(z.literal("")),
  phone: z.string().trim().max(40).optional().or(z.literal("")),
  preferredLanguage: z.string().trim().max(20).default("en"),
  engagementType: z.enum(["employee","contractor","student","intern","trainee","volunteer","locum","visiting-practitioner"]).default("employee"),
  employer: z.string().trim().max(200).optional().or(z.literal("")),
  employeeNumber: z.string().trim().max(80).optional().or(z.literal("")),
  startDate: z.string().date(),
  endDate: z.string().date().optional().nullable(),
  jobTitleId: uuidSchema.optional().nullable(),
  grade: z.string().trim().max(80).optional().or(z.literal("")),
  cadreId: uuidSchema.optional().nullable(),
  primaryDepartmentId: uuidSchema.optional().nullable(),
  primaryUnitId: uuidSchema.optional().nullable(),
  additionalDepartmentIds: z.array(uuidSchema).max(20).default([]),
  appointmentTitle: z.string().trim().max(160).optional().or(z.literal("")),
  catalogueTitleCode: z.string().trim().max(80).optional().or(z.literal("")),
  catalogueCadreCode: z.string().trim().max(80).optional().or(z.literal("")),
  specialtyCodes: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  customTitleRequestId: uuidSchema.optional().nullable(),
  staffPersonId: uuidSchema.optional().nullable(),
  catalogueVersion: z.number().int().positive().optional(),
  requestedSystemRoles: z.array(roleSchema).max(5).default([]),
});

export const onboardingCataloguePublishSchema = z.object({
  countryCode: z.string().trim().length(2).toUpperCase().default("UG"),
  version: z.number().int().positive(),
  notice: z.string().trim().max(4000).optional(),
  content: z.unknown().optional(),
  status: z.enum(["draft", "published"]).default("published"),
});

export const onboardingCatalogueDraftPublishSchema = z.object({
  reason: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const customTitleRequestSchema = z.object({
  proposedName: z.string().trim().min(2).max(160),
  cadreCode: z.string().trim().max(80).optional().or(z.literal("")),
  departmentCodes: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  specialtyCodes: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  explanation: z.string().trim().min(10).max(2000),
  onboardingCaseId: uuidSchema.optional().nullable(),
});

export const customTitleDecisionSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  reason: z.string().trim().min(10).max(2000),
  approvedName: z.string().trim().min(2).max(160).optional(),
});

export const facilityCredentialPolicySchema = z.object({
  cadreCode: z.string().trim().max(80).optional().or(z.literal("")),
  credentialType: z.string().trim().min(2).max(120),
  regulatorCode: z.string().trim().max(40).optional().or(z.literal("")),
  requiresDocument: z.boolean().default(true),
  requiresLicence: z.boolean().default(true),
  reviewRequired: z.boolean().default(true),
  active: z.boolean().default(true),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const proxyScopesSchema = z.enum(["profile", "appointments", "records", "consent"]);

export const proxyRequestSchema = z.object({
  proxyEmail: emailSchema.optional(),
  proxyUserId: uuidSchema.optional(),
  relationship: z.string().trim().min(2).max(80),
  scopes: z.array(proxyScopesSchema).min(1).max(4),
  expiresAt: z.string().datetime({ offset: true }).optional().nullable(),
}).refine((value) => Boolean(value.proxyEmail || value.proxyUserId), {
  message: "A proxy email or user identifier is required",
  path: ["proxyEmail"],
});

export const proxyDecisionSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  reason: z.string().trim().min(10).max(1000),
});

export const onboardingUpdateSchema = z.object({
  status: z.enum(["invited","identity","employment","professional","assignments","credentials","privileges","review","access","induction","active","rejected","withdrawn"]).optional(),
  currentStep: z.number().int().min(1).max(20).optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});

export const onboardingDecisionSchema = z.object({
  decision: z.enum(["approve","reject","return"]),
  reason: z.string().trim().min(10).max(2000),
});

export const assignmentSchema = z.object({
  departmentId: uuidSchema,
  unitId: uuidSchema.optional().nullable(),
  locationId: uuidSchema.optional().nullable(),
  isPrimary: z.boolean().default(false),
  appointmentTitle: z.string().trim().max(160).optional().or(z.literal("")),
  reportingManagerStaffId: uuidSchema.optional().nullable(),
  onCallEligible: z.boolean().default(false),
  startsOn: z.string().date(),
  endsOn: z.string().date().optional().nullable(),
});

export const privilegeRequestSchema = z.object({
  privilegeId: uuidSchema,
  scope: z.string().trim().max(1000).optional().or(z.literal("")),
  requestedFor: z.string().date().optional().nullable(),
  expiresOn: z.string().date().optional().nullable(),
});

export const privilegeDecisionSchema = z.object({
  decision: z.enum(["approved","rejected"]),
  reason: z.string().trim().min(10).max(2000),
  scope: z.string().trim().max(1000).optional().or(z.literal("")),
  effectiveFrom: z.string().date().optional().nullable(),
  expiresOn: z.string().date().optional().nullable(),
});

export const trainingRecordSchema = z.object({
  trainingType: z.string().trim().min(2).max(200),
  completedOn: z.string().date().optional().nullable(),
  expiresOn: z.string().date().optional().nullable(),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

// Document and template registry.
const templateFieldSchema = z.object({
  key: z.string().trim().min(2).max(80),
  label: z.string().trim().min(1).max(200),
  type: z.enum(["text","textarea","number","decimal","boolean","date","datetime","select","coded","quantity","repeating-group"]),
  required: z.boolean().default(false),
  unit: z.string().trim().max(40).optional(),
  options: z.array(z.string().trim().min(1).max(200)).optional(),
  section: z.string().trim().max(120).optional(),
  sensitivity: z.string().trim().max(80).optional(),
});

export const templateSchema = z.object({
  templateKey: z.string().trim().min(2).max(100).regex(/^[a-z0-9][a-z0-9.-]+$/),
  name: z.string().trim().min(2).max(240),
  description: z.string().trim().max(2000).optional().or(z.literal("")),
  departmentId: uuidSchema.optional().nullable(),
  context: z.enum(["clinical","nursing","maternity","theatre","diagnostic","pharmacy","administrative","operational","hr","mortuary","housekeeping","portering","technical"]).default("clinical"),
  purpose: z.string().trim().max(1000).optional().or(z.literal("")),
  sensitivity: z.enum(["standard","sensitive","restricted"]).default("standard"),
  fields: z.array(templateFieldSchema).min(1).max(200),
  authorRoles: z.array(roleSchema).min(1).default(["clinician","nurse"]),
  reviewerRoles: z.array(roleSchema).default(["clinician"]),
  signingRequired: z.boolean().default(true),
  countersignRequired: z.boolean().default(false),
  amendmentRules: z.string().trim().max(2000).optional().or(z.literal("")),
  retentionClass: z.string().trim().max(80).default("clinical-standard"),
  effectiveFrom: z.string().date().optional().nullable(),
});

export const templatePublishSchema = z.object({
  expectedVersion: z.number().int().min(1),
  approvalNote: z.string().trim().min(5).max(2000),
});

export const documentCreateSchema = z.object({
  templateId: uuidSchema,
  subjectType: z.enum(["patient","staff","operational"]).default("patient"),
  patientId: uuidSchema.optional().nullable(),
  encounterId: uuidSchema.optional().nullable(),
  staffSubjectId: uuidSchema.optional().nullable(),
  departmentId: uuidSchema.optional().nullable(),
  unitId: uuidSchema.optional().nullable(),
  title: z.string().trim().min(1).max(300),
  occurredAt: z.string().datetime(),
  content: z.record(z.string(), z.unknown()),
  changeNote: z.string().trim().min(5).max(2000).default("Initial draft"),
  sensitivity: z.array(z.string().trim().max(80)).default([]),
});

export const documentDraftUpdateSchema = z.object({
  expectedVersion: z.number().int().min(1),
  title: z.string().trim().min(1).max(300),
  occurredAt: z.string().datetime(),
  content: z.record(z.string(), z.unknown()),
  changeNote: z.string().trim().min(5).max(2000),
});

export const documentSignSchema = z.object({
  expectedVersion: z.number().int().min(1),
  note: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const documentAmendSchema = z.object({
  expectedVersion: z.number().int().min(1),
  title: z.string().trim().min(1).max(300),
  occurredAt: z.string().datetime(),
  content: z.record(z.string(), z.unknown()),
  changeNote: z.string().trim().min(10).max(2000),
});

export const documentErrorSchema = z.object({
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(10).max(2000),
});

// Maternity.
export const maternityEpisodeSchema = z.object({
  patientId: uuidSchema,
  encounterId: uuidSchema.optional().nullable(),
  gravidity: z.number().int().min(0).max(30).optional().nullable(),
  parity: z.number().int().min(0).max(30).optional().nullable(),
  estimatedDueDate: z.string().date().optional().nullable(),
  datingBasis: z.enum(["lmp","ultrasound","clinical","unknown"]).optional().nullable(),
  riskLevel: z.enum(["not-assessed","low","moderate","high"]).default("not-assessed"),
  notes: z.string().trim().max(5000).optional().or(z.literal("")),
  lmpDate: z.string().date().optional().nullable(),
  abortions: z.number().int().min(0).max(25).optional().nullable(),
  livingChildren: z.number().int().min(0).max(25).optional().nullable(),
  previousCaesareans: z.number().int().min(0).max(25).optional().nullable(),
  hbGdl: z.number().min(2).max(22).optional().nullable(),
  bloodGroup: z.enum(["A", "B", "AB", "O"]).optional().nullable(),
  rhesus: z.enum(["positive", "negative"]).optional().nullable(),
  hivStatus: z.enum(["not_done", "negative", "positive", "unknown"]).optional().nullable(),
  syphilisStatus: z.enum(["not_done", "negative", "positive", "unknown"]).optional().nullable(),
  plannedPlaceOfBirth: z.string().trim().max(120).optional().nullable(),
});

export const maternityEpisodeUpdateSchema = z.object({
  status: z.enum(["active","delivered","closed","transferred-out","cancelled"]).optional(),
  riskLevel: z.enum(["not-assessed","low","moderate","high"]).optional(),
  gravidity: z.number().int().min(0).max(30).optional().nullable(),
  parity: z.number().int().min(0).max(30).optional().nullable(),
  estimatedDueDate: z.string().date().optional().nullable(),
  datingBasis: z.enum(["lmp","ultrasound","clinical","unknown"]).optional().nullable(),
  notes: z.string().trim().max(5000).optional().or(z.literal("")),
  expectedVersion: z.number().int().min(1).optional(),
  lmpDate: z.string().date().optional().nullable(),
  abortions: z.number().int().min(0).max(25).optional().nullable(),
  livingChildren: z.number().int().min(0).max(25).optional().nullable(),
  previousCaesareans: z.number().int().min(0).max(25).optional().nullable(),
  hbGdl: z.number().min(2).max(22).optional().nullable(),
  bloodGroup: z.enum(["A", "B", "AB", "O"]).optional().nullable(),
  rhesus: z.enum(["positive", "negative"]).optional().nullable(),
  hivStatus: z.enum(["not_done", "negative", "positive", "unknown"]).optional().nullable(),
  syphilisStatus: z.enum(["not_done", "negative", "positive", "unknown"]).optional().nullable(),
  plannedPlaceOfBirth: z.string().trim().max(120).optional().nullable(),
});

export const postnatalVisitSchema = z.object({
  contact: z.enum(["within_24h", "day_3", "day_7_14", "week_6"]),
  visitedAt: z.string().datetime().optional().nullable(),
  bpSystolic: z.number().int().min(50).max(260),
  bpDiastolic: z.number().int().min(30).max(180),
  temperatureC: z.number().min(33).max(43).optional().nullable(),
  pulseBpm: z.number().int().min(30).max(220).optional().nullable(),
  uterus: z.enum(["contracted", "boggy", "not_palpable"]).optional().nullable(),
  lochia: z.enum(["normal", "heavy", "offensive"]).optional().nullable(),
  breasts: z.enum(["normal", "engorged", "cracked_nipples", "mastitis"]).optional().nullable(),
  perineumWound: z.enum(["healing", "infected", "not_applicable"]).optional().nullable(),
  mood: z.enum(["well", "concern"]).optional().nullable(),
  familyPlanning: z.string().trim().max(200).optional().or(z.literal("")),
  babyTemperatureC: z.number().min(30).max(43).optional().nullable(),
  babyWeightG: z.number().int().min(300).max(9000).optional().nullable(),
  babyFeeding: z.enum(["exclusive_breastfeeding", "mixed", "replacement", "poor"]).optional().nullable(),
  cord: z.enum(["clean", "infected", "separated"]).optional().nullable(),
  jaundice: z.enum(["no", "yes"]).optional().nullable(),
  immunisation: z.string().trim().max(200).optional().or(z.literal("")),
  dangerSigns: z.string().trim().max(500).optional().or(z.literal("")),
  notes: z.string().trim().max(1500).optional().or(z.literal("")),
}).refine((visit) => visit.bpDiastolic < visit.bpSystolic, { message: "Diastolic must be lower than systolic", path: ["bpDiastolic"] });

export const labourObservationSchema = z.object({
  templateType: z.enum(["labour-care-guide","partograph"]),
  clinicalOccurredAt: z.string().datetime(),
  maternal: z.record(z.string(), z.union([z.number(), z.string(), z.null()])).default({}),
  fetal: z.record(z.string(), z.union([z.number(), z.string(), z.null()])).default({}),
  notes: z.string().trim().max(5000).optional().or(z.literal("")),
  lateEntry: z.boolean().default(false),
});

export const deliveryRecordSchema = z.object({
  deliveredAt: z.string().datetime(),
  mode: z.enum(["spontaneous-vaginal","assisted-vaginal","caesarean","other"]),
  outcome: z.enum(["live-birth","stillbirth","multiple","other"]),
  bloodLossMl: z.number().min(0).max(20000).optional().nullable(),
  perineum: z.string().trim().max(500).optional().or(z.literal("")),
  complications: z.string().trim().max(5000).optional().or(z.literal("")),
  notes: z.string().trim().max(5000).optional().or(z.literal("")),
});

export const newbornRecordSchema = z.object({
  givenName: z.string().trim().min(1).max(120).default("Baby"),
  familyName: z.string().trim().min(1).max(120),
  sex: z.enum(["female","male","other","unknown"]).default("unknown"),
  bornAt: z.string().datetime().optional().nullable(),
  weightG: z.number().int().min(200).max(10000).optional().nullable(),
  apgar1: z.number().int().min(0).max(10).optional().nullable(),
  apgar5: z.number().int().min(0).max(10).optional().nullable(),
  feeding: z.string().trim().max(500).optional().or(z.literal("")),
  notes: z.string().trim().max(5000).optional().or(z.literal("")),
});

// Ward operations, housekeeping, portering and mortuary.
// (Definitions provided later in the inpatient extensions section.)

export const mortuaryCaseSchema = z.object({
  patientId: uuidSchema.optional().nullable(),
  deceasedName: z.string().trim().min(2).max(200),
  identityStatus: z.enum(["unknown","provisional","verified"]).default("unknown"),
  receivedFrom: z.string().trim().min(1).max(300),
  storageLocation: z.string().trim().min(1).max(200),
  deathConfirmedAt: z.string().datetime().optional().nullable(),
  deathDocumentRef: z.string().trim().max(200).optional().or(z.literal("")),
  causeDocumentRef: z.string().trim().max(200).optional().or(z.literal("")),
  notes: z.string().trim().max(5000).optional().or(z.literal("")),
});

export const mortuaryMovementSchema = z.object({
  movementType: z.enum(["receipt","internal-transfer","post-mortem","release","return","other"]),
  fromLocation: z.string().trim().max(200).optional().or(z.literal("")),
  toLocation: z.string().trim().min(1).max(200),
  identityChecked: z.boolean(),
  witnessedBy: z.string().trim().max(200).optional().or(z.literal("")),
  occurredAt: z.string().datetime().optional().nullable(),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const mortuaryEffectsSchema = z.object({
  description: z.string().trim().min(1).max(500),
  quantity: z.number().int().min(1).max(1000).default(1),
  notes: z.string().trim().max(1000).optional().or(z.literal("")),
});

export const mortuaryReleaseSchema = z.object({
  releasedToName: z.string().trim().min(2).max(200),
  relationship: z.string().trim().min(2).max(160),
  authorityReference: z.string().trim().min(2).max(300),
  identificationMethod: z.string().trim().min(2).max(300),
  identityVerifiedBy: uuidSchema,
  handoverWitness: z.string().trim().min(2).max(200),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const engineeringAssetSchema = z.object({
  assetRef: z.string().trim().min(2).max(80),
  name: z.string().trim().min(2).max(200),
  category: z.string().trim().min(2).max(120),
  location: z.string().trim().max(200).optional().or(z.literal("")),
  nextMaintenanceOn: z.string().date().optional().nullable(),
});

export const maintenanceOrderSchema = z.object({
  assetId: uuidSchema,
  fault: z.string().trim().min(5).max(4000),
  priority: z.enum(["routine","urgent","emergency"]).default("routine"),
  assignedToUserId: uuidSchema.optional().nullable(),
});

export const maintenanceTransitionSchema = z.object({
  status: z.enum(["assigned","in-progress","completed","verified","cancelled"]),
  releaseNote: z.string().trim().max(4000).optional().or(z.literal("")),
});

export const cssdCycleSchema = z.object({
  sterilizer: z.string().trim().min(1).max(120),
  cycleRef: z.string().trim().min(1).max(120),
  loadCount: z.number().int().min(0).max(10000).default(0),
  indicatorResult: z.enum(["pass","fail","pending"]),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const cssdReleaseSchema = z.object({
  releaseNote: z.string().trim().min(5).max(2000),
  expectedVersion: z.number().int().min(1).optional(),
});

// Consultation note type support. Structured sections are additive; legacy
// SOAP content remains valid.
export const consultationNoteTypeSchema = z.enum([
  "initial-consultation","follow-up-consultation","soap","admission-clerking","progress-note",
  "specialist-consultation","procedure-note","referral","handoff","discharge-summary","teleconsultation",
]);

export const consultationSectionsSchema = z.object({
  presentingComplaint: z.string().trim().max(10000).optional().or(z.literal("")),
  historyOfPresentingIllness: z.string().trim().max(20000).optional().or(z.literal("")),
  medicalHistory: z.string().trim().max(10000).optional().or(z.literal("")),
  medicationHistory: z.string().trim().max(10000).optional().or(z.literal("")),
  allergyStatus: z.string().trim().max(2000).optional().or(z.literal("")),
  familySocialHistory: z.string().trim().max(10000).optional().or(z.literal("")),
  reviewOfSystems: z.string().trim().max(10000).optional().or(z.literal("")),
  investigationReview: z.string().trim().max(10000).optional().or(z.literal("")),
  differential: z.string().trim().max(10000).optional().or(z.literal("")),
  diagnoses: z.string().trim().max(10000).optional().or(z.literal("")),
  procedures: z.string().trim().max(10000).optional().or(z.literal("")),
  counselling: z.string().trim().max(10000).optional().or(z.literal("")),
  followUp: z.string().trim().max(10000).optional().or(z.literal("")),
  disposition: z.string().trim().max(5000).optional().or(z.literal("")),
  reviewedUnchanged: z.boolean().default(false),
  copiedForward: z.boolean().default(false),
});

// Versioned non-clinical content and professional opportunities.
export const contentAudienceSchema = z.enum(["general","patient","professional","specialty","organization","department"]);
export const contentScopeSchema = z.enum(["public","authenticated","patient","professional","specialty","organization","department"]);
export const contentStatusSchema = z.enum(["draft","in-review","published","archived","withdrawn"]);

export const contentCreateSchema = z.object({
  contentType: z.enum(["public-health-advisory","health-education","research-update","guideline","professional-learning","facility-announcement","health-news"]),
  slug: z.string().trim().min(2).max(160).regex(/^[a-z0-9][a-z0-9-]+$/),
  title: z.string().trim().min(2).max(300),
  summary: z.string().trim().min(10).max(4000),
  body: z.string().trim().max(60000).optional().or(z.literal("")),
  sourceId: uuidSchema.optional().nullable(),
  sourceOrganization: z.string().trim().max(300).optional().or(z.literal("")),
  sourceUrl: z.string().url().max(2000).optional().nullable(),
  publicationDate: z.string().date().optional().nullable(),
  language: z.string().trim().min(2).max(20).default("en"),
  geography: z.string().trim().max(160).optional().or(z.literal("")),
  audience: contentAudienceSchema.default("general"),
  specialtyTags: z.array(z.string().trim().min(1).max(120)).max(30).default([]),
  visibilityScope: contentScopeSchema.default("public"),
  visibilityValues: z.array(z.string().trim().min(1).max(160)).max(30).default([]),
  attribution: z.string().trim().max(1000).optional().or(z.literal("")),
  reuseTerms: z.string().trim().max(2000).optional().or(z.literal("")),
  sponsorshipDisclosure: z.string().trim().max(2000).optional().or(z.literal("")),
  studyType: z.string().trim().max(160).optional().or(z.literal("")),
  population: z.string().trim().max(500).optional().or(z.literal("")),
  findingsSummary: z.string().trim().max(8000).optional().or(z.literal("")),
  limitations: z.string().trim().max(8000).optional().or(z.literal("")),
  peerReviewStatus: z.enum(["peer-reviewed","preprint","not-applicable","unknown"]).optional().nullable(),
  editorialPriority: z.number().int().min(0).max(100).default(50),
  reviewDueOn: z.string().date().optional().nullable(),
});

export const contentUpdateSchema = contentCreateSchema.partial().extend({
  expectedVersion: z.number().int().min(1),
  changeNote: z.string().trim().min(5).max(2000),
});

export const contentDecisionSchema = z.object({
  expectedVersion: z.number().int().min(1),
  note: z.string().trim().min(5).max(4000),
  reviewDueOn: z.string().date().optional().nullable(),
});

export const contentPreferencesSchema = z.object({
  language: z.string().trim().min(2).max(20).default("en"),
  geography: z.string().trim().max(160).optional().or(z.literal("")),
  specialtyTags: z.array(z.string().trim().min(1).max(120)).max(30).default([]),
  interests: z.array(z.string().trim().min(1).max(120)).max(30).default([]),
  hidePatientOpportunities: z.boolean().default(false),
  hideProfessionalOpportunities: z.boolean().default(false),
});

export const contentReportSchema = z.object({
  reason: z.enum(["inaccurate","outdated","unsafe","spam","copyright","privacy","other"]),
  detail: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const opportunityCreateSchema = z.object({
  opportunityType: z.enum(["employment","locum","cpd","conference","fellowship","training","research-collaboration","community-screening","health-education","patient-support","study-participation","funding"]),
  title: z.string().trim().min(2).max(300),
  description: z.string().trim().min(10).max(20000),
  organization: z.string().trim().min(2).max(300),
  audience: z.enum(["patient","professional","both"]).default("professional"),
  specialtyTags: z.array(z.string().trim().min(1).max(120)).max(30).default([]),
  eligibility: z.string().trim().max(4000).optional().or(z.literal("")),
  location: z.string().trim().max(300).optional().or(z.literal("")),
  remote: z.boolean().default(false),
  applicationUrl: z.string().url().max(2000).optional().nullable(),
  contactRoute: z.string().trim().max(500).optional().or(z.literal("")),
  opensOn: z.string().date().optional().nullable(),
  closesOn: z.string().date().optional().nullable(),
  compensation: z.string().trim().max(500).optional().or(z.literal("")),
  cpdDetails: z.string().trim().max(2000).optional().or(z.literal("")),
  sourceEvidence: z.string().trim().max(2000).optional().or(z.literal("")),
  sponsorshipStatus: z.enum(["none","sponsored","unknown"]).default("none"),
});

export const opportunityUpdateSchema = opportunityCreateSchema.partial().extend({
  expectedVersion: z.number().int().min(1).optional(),
});

export const opportunityDecisionSchema = z.object({
  decision: z.enum(["publish","reject","archive"]),
  note: z.string().trim().min(5).max(4000),
  verificationStatus: z.enum(["unverified","details-checked","source-verified"]).optional(),
  verifiedChecks: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const contentSourceSchema = z.object({
  name: z.string().trim().min(2).max(200),
  sourceKind: z.enum(["public-health-authority","government","professional-body","journal-index","institutional","opportunity-board","manual"]),
  baseUrl: z.string().url().max(2000).optional().nullable(),
  rssUrl: z.string().url().max(2000).optional().nullable(),
  termsNote: z.string().trim().max(2000).optional().or(z.literal("")),
  tenantScoped: z.boolean().default(true),
});

export const contentFeedIngestSchema = z.object({
  enabled: z.boolean(),
  note: z.string().trim().min(5).max(1000),
});

export const importedWithdrawSchema = z.object({
  note: z.string().trim().min(5).max(1000),
});

export const roleGrantRequestSchema = z.object({
  userId: uuidSchema,
  role: roleSchema,
  departmentId: uuidSchema.optional().nullable(),
  scopeNote: z.string().trim().max(1000).optional().or(z.literal("")),
  startsAt: z.string().datetime().optional(),
  expiresAt: z.string().datetime().optional().nullable(),
});

export const roleGrantDecisionSchema = z.object({
  decision: z.enum(["approved","rejected","revoked"]),
  reason: z.string().trim().min(10).max(2000),
});

export const responsibilityRequestSchema = z.object({
  membershipId: uuidSchema,
  responsibilityCode: z.string().trim().regex(/^[a-z][a-z0-9_]{1,63}$/),
  departmentId: uuidSchema.optional().nullable(),
  unitId: uuidSchema.optional().nullable(),
  reason: z.string().trim().min(10).max(2000),
  startsAt: z.string().datetime().optional(),
  expiresAt: z.string().datetime().optional().nullable(),
});

export const permissionGrantRequestSchema = z.object({
  membershipId: uuidSchema,
  permissionCode: z.string().trim().min(2).max(128).regex(/^[a-z][a-z0-9._-]+$/),
  effect: z.enum(["allow", "deny"]),
  departmentId: uuidSchema.optional().nullable(),
  unitId: uuidSchema.optional().nullable(),
  reason: z.string().trim().min(10).max(2000),
  startsAt: z.string().datetime().optional(),
  expiresAt: z.string().datetime().optional().nullable(),
});

export const careTeamAssignmentSchema = z.object({
  patientId: uuidSchema,
  userId: uuidSchema.optional().nullable(),
  relationship: z.enum(["primary","covering","consulting","multidisciplinary","nursing","diagnostic"]),
  departmentId: uuidSchema.optional().nullable(),
  purpose: z.string().trim().max(1000).optional().or(z.literal("")),
  endsAt: z.string().datetime().optional().nullable(),
});

// Departmental inventory and fixed assets.
export const inventoryLocationSchema = z.object({
  code: z.string().trim().min(2).max(60).regex(/^[A-Za-z0-9][A-Za-z0-9._-]+$/),
  name: z.string().trim().min(2).max(200),
  locationType: z.enum(["central-store","department-store","unit-store","ward-store","room","cabinet","bin","equipment-location"]),
  parentId: uuidSchema.optional().nullable(),
  departmentId: uuidSchema.optional().nullable(),
  unitId: uuidSchema.optional().nullable(),
  physicalLocationId: uuidSchema.optional().nullable(),
  custodianUserId: uuidSchema.optional().nullable(),
  description: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const inventoryItemUnitSchema = z.object({
  unit: z.string().trim().min(1).max(40),
  conversionFactor: z.number().positive().max(1000000),
  isBase: z.boolean().default(false),
  purchasingUnit: z.boolean().default(false),
  issuingUnit: z.boolean().default(false),
});

export const inventoryItemSchema = z.object({
  itemCode: z.string().trim().min(2).max(80),
  name: z.string().trim().min(2).max(300),
  description: z.string().trim().max(4000).optional().or(z.literal("")),
  category: z.string().trim().min(1).max(120),
  subcategory: z.string().trim().max(120).optional().or(z.literal("")),
  classification: z.enum(["consumable","medicine","asset","reusable","returnable"]),
  baseUnit: z.string().trim().min(1).max(40),
  medicineId: uuidSchema.optional().nullable(),
  manufacturer: z.string().trim().max(200).optional().or(z.literal("")),
  supplierName: z.string().trim().max(200).optional().or(z.literal("")),
  barcode: z.string().trim().max(200).optional().or(z.literal("")),
  lotTracked: z.boolean().default(false),
  serialTracked: z.boolean().default(false),
  expiryTracked: z.boolean().default(false),
  storageRequirements: z.string().trim().max(1000).optional().or(z.literal("")),
  criticality: z.enum(["standard","medium","high","critical"]).default("standard"),
  unitCost: z.number().min(0).max(1000000000).default(0),
  currency: z.string().trim().length(3).regex(/^[A-Z]{3}$/).default("UGX"),
  genericName: z.string().trim().max(300).optional().or(z.literal("")),
  brandName: z.string().trim().max(300).optional().or(z.literal("")),
  strength: z.string().trim().max(120).optional().or(z.literal("")),
  form: z.string().trim().max(120).optional().or(z.literal("")),
  sellingPrice: z.number().min(0).max(1000000000).default(0),
  catalogueCode: z.string().trim().max(50).optional().or(z.literal("")),
  taxRate: z.number().min(0).max(100).default(0),
  prescriptionOnly: z.boolean().default(false),
  /** Lawful dispensing classification; `unverified` (the default) permits no Drugshop dispensing. */
  dispensingScope: z.enum(["otc","prescription-only","pharmacy-only","not-dispensable","unverified"]).default("unverified"),
  reorderThreshold: z.number().min(0).max(1000000000).optional().nullable(),
  units: z.array(inventoryItemUnitSchema).min(1),
});

/** One row of a bulk stock-item import: a global catalogue code, or a facility's own item. */
export const inventoryImportRowSchema = z.object({
  catalogueCode: z.string().trim().max(50).optional().or(z.literal("")),
  itemCode: z.string().trim().max(80).optional().or(z.literal("")),
  name: z.string().trim().max(300).optional().or(z.literal("")),
  category: z.string().trim().max(120).optional().or(z.literal("")),
  classification: z.enum(["consumable","medicine","reusable","returnable"]).optional(),
  baseUnit: z.string().trim().max(40).optional().or(z.literal("")),
  strength: z.string().trim().max(120).optional().or(z.literal("")),
  form: z.string().trim().max(120).optional().or(z.literal("")),
  sellingPrice: z.number().min(0).max(1000000000).optional().nullable(),
  unitCost: z.number().min(0).max(1000000000).optional().nullable(),
  openingQuantity: z.number().min(0).max(100000000).optional().nullable(),
});

/** Bulk stock-item import: the whole global catalogue (filtered), or uploaded rows. */
export const inventoryImportSchema = z.object({
  source: z.enum(["catalogue","rows"]),
  catalogue: z.object({
    types: z.array(z.enum(["MEDICINE","SUPPLY"])).min(1).default(["MEDICINE","SUPPLY"]),
    category: z.string().trim().max(120).optional().or(z.literal("")),
    pricedOnly: z.boolean().default(false),
  }).optional(),
  rows: z.array(inventoryImportRowSchema).max(5000).optional(),
  /** Where opening quantities are received; required when any row has one. */
  locationId: uuidSchema.optional().nullable(),
  reason: z.string().trim().min(5).max(2000).default("Opening stock from bulk import"),
  dryRun: z.boolean().default(false),
});

export const inventoryItemUpdateSchema = z.object({
  name: z.string().trim().min(2).max(300).optional(),
  description: z.string().trim().max(4000).optional().or(z.literal("")),
  category: z.string().trim().min(1).max(120).optional(),
  subcategory: z.string().trim().max(120).optional().or(z.literal("")),
  criticality: z.enum(["standard","medium","high","critical"]).optional(),
  unitCost: z.number().min(0).max(1000000000).optional(),
  currency: z.string().trim().length(3).regex(/^[A-Z]{3}$/).optional(),
  storageRequirements: z.string().trim().max(1000).optional().or(z.literal("")),
  status: z.enum(["active","discontinued"]).optional(),
  genericName: z.string().trim().max(300).optional().or(z.literal("")),
  brandName: z.string().trim().max(300).optional().or(z.literal("")),
  strength: z.string().trim().max(120).optional().or(z.literal("")),
  form: z.string().trim().max(120).optional().or(z.literal("")),
  sellingPrice: z.number().min(0).max(1000000000).optional(),
  /** Price-catalogue code; an empty string removes the link. */
  catalogueCode: z.string().trim().max(50).optional().or(z.literal("")),
  taxRate: z.number().min(0).max(100).optional(),
  prescriptionOnly: z.boolean().optional(),
  dispensingScope: z.enum(["otc","prescription-only","pharmacy-only","not-dispensable","unverified"]).optional(),
  reorderThreshold: z.number().min(0).max(1000000000).optional().nullable(),
});

export const inventoryPolicySchema = z.object({
  locationId: uuidSchema,
  itemId: uuidSchema,
  minimumQuantity: z.number().min(0).default(0),
  maximumQuantity: z.number().min(0).optional().nullable(),
  reorderQuantity: z.number().min(0).default(0),
  criticality: z.enum(["standard","medium","high","critical"]).default("standard"),
});

export const inventoryReceiptSchema = z.object({
  locationId: uuidSchema,
  itemId: uuidSchema,
  lotNumber: z.string().trim().max(120).optional().or(z.literal("")),
  expiresOn: z.string().date().optional().nullable(),
  manufactureOn: z.string().date().optional().nullable(),
  supplier: z.string().trim().max(200).optional().or(z.literal("")),
  receiptReference: z.string().trim().max(200).optional().or(z.literal("")),
  quantity: z.number().positive().max(100000000),
  unit: z.string().trim().min(1).max(40),
  occurredAt: z.string().datetime().optional(),
  reason: z.string().trim().min(5).max(2000),
  referenceType: z.string().trim().max(80).optional().or(z.literal("")),
  referenceId: z.string().trim().max(200).optional().or(z.literal("")),
});

export const inventoryIssueSchema = z.object({
  locationId: uuidSchema,
  itemId: uuidSchema,
  lotId: uuidSchema.optional().nullable(),
  quantity: z.number().positive().max(100000000),
  unit: z.string().trim().min(1).max(40),
  destinationLocationId: uuidSchema.optional().nullable(),
  movementType: z.enum(["issue","consumption","return","write-off"]).default("issue"),
  reason: z.string().trim().min(5).max(2000),
  occurredAt: z.string().datetime().optional(),
  referenceType: z.string().trim().max(80).optional().or(z.literal("")),
  referenceId: z.string().trim().max(200).optional().or(z.literal("")),
  reservationId: uuidSchema.optional().nullable(),
});

export const stockReservationSchema = z.object({
  locationId: uuidSchema,
  itemId: uuidSchema,
  lotId: uuidSchema.optional().nullable(),
  quantity: z.number().positive().max(100000000),
  sourceType: z.string().trim().min(2).max(80),
  sourceId: z.string().trim().max(200).optional().or(z.literal("")),
  expiresAt: z.string().datetime().optional().nullable(),
});

export const inventoryRequisitionSchema = z.object({
  requestingLocationId: uuidSchema.optional().nullable(),
  requestingDepartmentId: uuidSchema.optional().nullable(),
  fulfillingLocationId: uuidSchema,
  reason: z.string().trim().min(5).max(2000),
  lines: z.array(z.object({
    itemId: uuidSchema,
    quantity: z.number().positive().max(100000000),
    unit: z.string().trim().min(1).max(40),
    notes: z.string().trim().max(1000).optional().or(z.literal("")),
  })).min(1).max(200),
});

export const inventoryRequisitionDecisionSchema = z.object({
  decision: z.enum(["approve","reject"]),
  reason: z.string().trim().min(10).max(2000),
  lines: z.array(z.object({
    lineId: uuidSchema,
    approvedQuantity: z.number().min(0).max(100000000),
  })).optional(),
  expectedVersion: z.number().int().min(1),
});

export const inventoryRequisitionIssueSchema = z.object({
  lineId: uuidSchema,
  quantity: z.number().positive().max(100000000),
  unit: z.string().trim().min(1).max(40),
  lotId: uuidSchema.optional().nullable(),
  expectedVersion: z.number().int().min(1),
});

export const inventoryTransferSchema = z.object({
  sourceLocationId: uuidSchema,
  destinationLocationId: uuidSchema,
  lines: z.array(z.object({
    itemId: uuidSchema,
    lotId: uuidSchema.optional().nullable(),
    quantity: z.number().positive().max(100000000),
    unit: z.string().trim().min(1).max(40),
  })).min(1).max(200),
  note: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const inventoryTransferDispatchSchema = z.object({
  expectedVersion: z.number().int().min(1),
});

export const inventoryTransferReceiveSchema = z.object({
  lines: z.array(z.object({
    lineId: uuidSchema,
    receivedQuantity: z.number().min(0).max(100000000),
    rejectedQuantity: z.number().min(0).max(100000000).default(0),
    discrepancyReason: z.string().trim().max(2000).optional().or(z.literal("")),
  })).min(1),
  expectedVersion: z.number().int().min(1),
});

export const inventoryCountSchema = z.object({
  locationId: uuidSchema,
  blind: z.boolean().default(false),
  note: z.string().trim().max(2000).optional().or(z.literal("")),
  lines: z.array(z.object({
    itemId: uuidSchema,
    lotId: uuidSchema.optional().nullable(),
    countedQuantity: z.number().min(0).max(100000000),
    reasonCode: z.string().trim().max(80).optional().or(z.literal("")),
  })).min(1).max(500),
});

export const inventoryCountDecisionSchema = z.object({
  decision: z.enum(["approve","reject"]),
  reason: z.string().trim().min(10).max(2000),
  expectedVersion: z.number().int().min(1),
});

export const inventoryAdjustmentSchema = z.object({
  locationId: uuidSchema,
  itemId: uuidSchema,
  lotId: uuidSchema.optional().nullable(),
  quantityDelta: z.number().min(-100000000).max(100000000).refine((value) => value !== 0, "A non-zero adjustment is required"),
  unit: z.string().trim().min(1).max(40),
  reasonCode: z.enum(["breakage","wastage","loss","expiry","correction","disposal","other"]),
  reason: z.string().trim().min(10).max(2000),
  expectedVersion: z.number().int().min(1).optional(),
});

export const inventoryAdjustmentDecisionSchema = z.object({
  decision: z.enum(["approve","reject"]),
  reason: z.string().trim().min(10).max(2000),
  expectedVersion: z.number().int().min(1),
});

export const inventoryRecallSchema = z.object({
  itemId: uuidSchema,
  lotId: uuidSchema.optional().nullable(),
  reason: z.string().trim().min(10).max(4000),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const inventoryAssetSchema = z.object({
  itemId: uuidSchema.optional().nullable(),
  assetTag: z.string().trim().min(2).max(80),
  name: z.string().trim().min(2).max(300),
  manufacturer: z.string().trim().max(200).optional().or(z.literal("")),
  model: z.string().trim().max(200).optional().or(z.literal("")),
  serialNumber: z.string().trim().max(200).optional().or(z.literal("")),
  locationId: uuidSchema.optional().nullable(),
  departmentId: uuidSchema.optional().nullable(),
  custodianUserId: uuidSchema.optional().nullable(),
  acquisitionDate: z.string().date().optional().nullable(),
  acquisitionCost: z.number().min(0).max(100000000000).optional().nullable(),
  currency: z.string().trim().length(3).regex(/^[A-Z]{3}$/).default("UGX"),
  warrantyEndsOn: z.string().date().optional().nullable(),
  serviceAgreement: z.string().trim().max(2000).optional().or(z.literal("")),
  maintenanceIntervalDays: z.number().int().min(1).max(3650).optional().nullable(),
  nextMaintenanceOn: z.string().date().optional().nullable(),
  nextCalibrationOn: z.string().date().optional().nullable(),
  notes: z.string().trim().max(4000).optional().or(z.literal("")),
});

export const inventoryAssetEventSchema = z.object({
  eventType: z.enum(["commission","assignment","transfer","loan","maintenance","calibration","fault","service-release","retirement"]),
  note: z.string().trim().min(5).max(4000),
  toStatus: z.enum(["pending-commissioning","in-service","reserved","under-maintenance","out-of-service","retired"]),
  toCustody: z.enum(["in-store","assigned","in-use","in-transit","maintenance","retired"]).optional(),
  custodianUserId: uuidSchema.optional().nullable(),
  locationId: uuidSchema.optional().nullable(),
  nextMaintenanceOn: z.string().date().optional().nullable(),
  nextCalibrationOn: z.string().date().optional().nullable(),
  expectedVersion: z.number().int().min(1),
});

// Public provider directory, discovery and claims.
export const facilityTypeSchema = z.enum([
  "hospital","clinic","health-centre","diagnostic-centre","pharmacy",
  "dental","eye","mental-health","rehabilitation","maternity","other",
]);
export const directoryBranchSchema = z.object({
  name: z.string().trim().min(2).max(200),
  isPrimary: z.boolean().default(false),
  addressLine1: z.string().trim().max(300).optional().or(z.literal("")),
  addressLine2: z.string().trim().max(300).optional().or(z.literal("")),
  city: z.string().trim().max(160).optional().or(z.literal("")),
  region: z.string().trim().max(160).optional().or(z.literal("")),
  district: z.string().trim().max(160).optional().or(z.literal("")),
  locality: z.string().trim().max(160).optional().or(z.literal("")),
  country: z.string().trim().min(2).max(120),
  latitude: z.number().min(-90).max(90).optional().nullable(),
  longitude: z.number().min(-180).max(180).optional().nullable(),
  coordinateSource: z.enum(["unknown","facility-supplied","authorized-correction","third-party-derived","map-pin"]).default("unknown"),
  locationStatus: z.enum(["unconfirmed","confirmed","disputed"]).default("unconfirmed"),
  publicPhone: z.string().trim().max(60).optional().or(z.literal("")),
  publicEmail: z.string().email().max(320).optional().or(z.literal("")),
  website: z.string().url().max(2000).optional().or(z.literal("")),
  openingHours: z.record(z.string(), z.string()).default({}),
  openingExceptions: z.array(z.object({ date: z.string().date(), note: z.string().trim().max(500) })).max(100).default([]),
  accessibility: z.record(z.string(), z.union([z.boolean(), z.string().max(500)])).default({}),
  status: z.enum(["active","closed","relocated"]).default("active"),
});

export const directoryFacilityCreateSchema = z.object({
  name: z.string().trim().min(2).max(300),
  slug: z.string().trim().min(2).max(160).regex(/^[a-z0-9][a-z0-9-]+$/).optional(),
  facilityType: facilityTypeSchema,
  description: z.string().trim().max(4000).optional().or(z.literal("")),
  country: z.string().trim().min(2).max(120),
  region: z.string().trim().max(160).optional().or(z.literal("")),
  district: z.string().trim().max(160).optional().or(z.literal("")),
  locality: z.string().trim().max(160).optional().or(z.literal("")),
  publicPhone: z.string().trim().max(60).optional().or(z.literal("")),
  publicEmail: z.string().email().max(320).optional().or(z.literal("")),
  website: z.string().url().max(2000).optional().or(z.literal("")),
  medverisParticipation: z.enum(["none","direct","connected"]).default("none"),
  sourceKind: z.enum(["authoritative-import","facility-submitted","claim","medveris-registered"]).default("facility-submitted"),
  sourceName: z.string().trim().max(300).optional().or(z.literal("")),
  sourceUrl: z.string().url().max(2000).optional().or(z.literal("")),
  sourceLicense: z.string().trim().max(1000).optional().or(z.literal("")),
  sourceRetrievedOn: z.string().date().optional().nullable(),
  nextConfirmationOn: z.string().date().optional().nullable(),
  branches: z.array(directoryBranchSchema).max(50).default([]),
  services: z.array(z.object({
    code: z.string().trim().min(2).max(80),
    name: z.string().trim().min(2).max(300),
    category: z.enum(["outpatient","inpatient","emergency","maternal","child-health","diagnostics","pharmacy","dental","eye","mental-health","rehabilitation","surgery","other"]),
    description: z.string().trim().max(2000).optional().or(z.literal("")),
    availabilityNote: z.string().trim().max(500).optional().or(z.literal("")),
    publicContact: z.string().trim().max(200).optional().or(z.literal("")),
  })).max(100).default([]),
  capabilities: z.array(z.object({
    code: z.string().trim().min(2).max(80),
    name: z.string().trim().min(2).max(300),
    status: z.enum(["declared","documented","verified","suspended"]).default("declared"),
    evidenceSource: z.string().trim().max(1000).optional().or(z.literal("")),
  })).max(100).default([]),
});

export const directoryFacilityUpdateSchema = z.object({
  name: z.string().trim().min(2).max(300).optional(),
  description: z.string().trim().max(4000).optional().or(z.literal("")),
  publicPhone: z.string().trim().max(60).optional().or(z.literal("")),
  publicEmail: z.string().email().max(320).optional().or(z.literal("")),
  website: z.string().url().max(2000).optional().or(z.literal("")),
  version: z.number().int().min(1),
});

export const directoryServiceSchema = z.object({
  code: z.string().trim().min(2).max(80),
  name: z.string().trim().min(2).max(300),
  category: z.enum(["outpatient","inpatient","emergency","maternal","child-health","diagnostics","pharmacy","dental","eye","mental-health","rehabilitation","surgery","other"]),
  description: z.string().trim().max(2000).optional().or(z.literal("")),
  availabilityNote: z.string().trim().max(500).optional().or(z.literal("")),
  publicContact: z.string().trim().max(200).optional().or(z.literal("")),
  branchId: uuidSchema.optional().nullable(),
});

export const directoryCapabilitySchema = z.object({
  code: z.string().trim().min(2).max(80),
  name: z.string().trim().min(2).max(300),
  status: z.enum(["declared","documented","verified","suspended"]).default("declared"),
  evidenceSource: z.string().trim().max(1000).optional().or(z.literal("")),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const directoryClaimSchema = z.object({
  representativeName: z.string().trim().min(2).max(200),
  roleTitle: z.string().trim().min(2).max(160),
  email: z.string().email().max(320),
  phone: z.string().trim().max(60).optional().or(z.literal("")),
  authorityBasis: z.string().trim().min(10).max(2000),
  evidence: z.string().trim().max(4000).optional().or(z.literal("")),
});

export const directoryClaimDecisionSchema = z.object({
  decision: z.enum(["verify","reject","withdraw"]),
  reason: z.string().trim().min(5).max(2000),
});

export const directoryModerationSchema = z.object({
  decision: z.enum(["publish","suspend","archive","approve-profile"]),
  note: z.string().trim().min(5).max(2000),
});

export const directoryDuplicateReviewSchema = z.object({
  decision: z.enum(["merge","reject"]),
  note: z.string().trim().min(5).max(2000),
});

export const directoryReportSchema = z.object({
  reportType: z.enum(["abuse","closed","relocated","location","other"]),
  detail: z.string().trim().min(10).max(4000),
  contact: z.string().trim().max(320).optional().or(z.literal("")),
});

export const directoryReportResolutionSchema = z.object({
  decision: z.enum(["resolved","dismissed"]),
  resolution: z.string().trim().min(5).max(2000),
});

export const directoryConfirmationSchema = z.object({
  note: z.string().trim().max(2000).optional().or(z.literal("")),
  nextDueOn: z.string().date().optional().nullable(),
});

export const directoryEditRequestSchema = z.object({
  payload: z.record(z.string(), z.unknown()),
  note: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const directoryEditDecisionSchema = z.object({
  decision: z.enum(["approve","reject"]),
  reason: z.string().trim().min(5).max(2000),
});

// Sponsored placement and configurable packages.
export const sponsoredPlacementSurfaceSchema = z.enum(["search","featured-card","map","category"]);
export const sponsoredPackageSchema = z.object({
  code: z.string().trim().min(2).max(80).regex(/^[A-Za-z0-9][A-Za-z0-9._-]+$/),
  name: z.string().trim().min(2).max(200),
  description: z.string().trim().max(2000).optional().or(z.literal("")),
  price: z.number().min(0).max(100000000),
  currency: z.string().trim().length(3).regex(/^[A-Z]{3}$/),
  durationDays: z.number().int().min(1).max(366),
  eligibleCountries: z.array(z.string().trim().min(2).max(120)).max(50).default([]),
  eligibleFacilityTypes: z.array(facilityTypeSchema).max(30).default([]),
  eligibleServiceCategories: z.array(z.string().trim().min(2).max(80)).max(50).default([]),
  placementSurface: sponsoredPlacementSurfaceSchema,
  sponsoredSlots: z.number().int().min(1).max(20).default(1),
  maxActivePerFacility: z.number().int().min(1).max(20).default(1),
  requirements: z.string().trim().max(2000).optional().or(z.literal("")),
  cancellationPolicy: z.string().trim().max(2000).optional().or(z.literal("")),
  startsOn: z.string().date().optional().nullable(),
  endsOn: z.string().date().optional().nullable(),
  active: z.boolean().default(true),
});

export const sponsoredCampaignSchema = z.object({
  packageId: uuidSchema,
  facilityId: uuidSchema,
  branchId: uuidSchema.optional().nullable(),
  scopeCountry: z.string().trim().max(120).optional().or(z.literal("")),
  scopeRegion: z.string().trim().max(160).optional().or(z.literal("")),
  scopeDistrict: z.string().trim().max(160).optional().or(z.literal("")),
  scopeLocality: z.string().trim().max(160).optional().or(z.literal("")),
  serviceCategories: z.array(z.string().trim().min(2).max(80)).max(50).default([]),
  startsOn: z.string().date(),
  endsOn: z.string().date(),
});

export const sponsorshipDecisionSchema = z.object({
  decision: z.enum(["approve","reject"]),
  note: z.string().trim().min(5).max(2000),
});

export const promotionPaymentConfirmSchema = z.object({
  providerReference: z.string().trim().min(2).max(300),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const promotionPaymentInitiateSchema = z.object({
  method: z.enum(["manual","bank-transfer","mobile-money","card"]).default("manual"),
  provider: z.string().trim().max(120).optional().or(z.literal("")),
  providerReference: z.string().trim().max(300).optional().or(z.literal("")),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const directoryEventSchema = z.object({
  eventType: z.enum(["impression","detail-open","pin-interaction","contact-click","directions-click","booking-initiation"]),
  facilityPublicId: z.string().trim().min(2).max(80),
  campaignId: uuidSchema.optional().nullable(),
  surface: z.enum(["search","featured-card","map","category","detail"]).default("search"),
});

// Hospital integration clients and API products.
export const apiProductSchema = z.object({
  code: z.string().trim().min(2).max(80).regex(/^[a-z0-9][a-z0-9._-]+$/),
  name: z.string().trim().min(2).max(200),
  description: z.string().trim().max(2000).optional().or(z.literal("")),
  serviceFamily: z.string().trim().min(2).max(120),
  dataClassification: z.enum(["none","aggregate","directory","clinical"]),
  requiredScopes: z.array(z.string().trim().min(2).max(160)).max(30).default([]),
  rateLimitPerMinute: z.number().int().min(1).max(10000).default(60),
  dailyQuota: z.number().int().min(1).max(10000000).default(10000),
  supportLevel: z.string().trim().max(120).default("standard"),
  sandboxAvailable: z.boolean().default(true),
  commercialStatus: z.enum(["included","undecided","paid"]).default("undecided"),
  enabled: z.boolean().default(true),
});

export const integrationApplicationSchema = z.object({
  name: z.string().trim().min(2).max(200),
  organization: z.string().trim().min(2).max(300),
  tenantId: uuidSchema.optional().nullable(),
  callbackUrl: z.string().url().max(2000).optional().or(z.literal("")),
  technicalContact: z.string().trim().min(3).max(320),
  privacyContact: z.string().trim().max(320).optional().or(z.literal("")),
  incidentContact: z.string().trim().max(320).optional().or(z.literal("")),
  existingVendor: z.string().trim().max(200).optional().or(z.literal("")),
  intendedUse: z.string().trim().min(10).max(4000),
  patientPopulations: z.array(z.string().trim().min(2).max(200)).max(20).default([]),
  processingLocations: z.array(z.string().trim().min(2).max(200)).max(20).default([]),
  supportedStandards: z.array(z.string().trim().min(2).max(120)).max(20).default([]),
  legalBasis: z.string().trim().max(2000).optional().or(z.literal("")),
  dataSharingNotes: z.string().trim().max(4000).optional().or(z.literal("")),
  products: z.array(z.string().trim().min(2).max(80)).min(1).max(20),
});

export const integrationClientDecisionSchema = z.object({
  decision: z.enum(["activate","reject","suspend","revoke"]),
  reason: z.string().trim().min(5).max(2000),
});

export const integrationTokenSchema = z.object({
  grant_type: z.literal("client_credentials"),
  client_id: z.string().trim().min(4).max(200),
  client_secret: z.string().trim().min(8).max(500),
  scope: z.string().trim().max(2000).optional(),
});

export const partnerPatientMatchSchema = z.object({
  givenName: z.string().trim().min(1).max(160),
  familyName: z.string().trim().min(1).max(160),
  dateOfBirth: z.string().date(),
  sex: z.string().trim().max(30).optional().or(z.literal("")),
  publicId: z.string().trim().max(80).optional().or(z.literal("")),
  externalSystem: z.string().trim().max(120).optional().or(z.literal("")),
  externalIdentifier: z.string().trim().max(200).optional().or(z.literal("")),
});

export const partnerPatientLinkSchema = z.object({
  patientId: uuidSchema,
  externalSystem: z.string().trim().min(2).max(120),
  externalIdentifier: z.string().trim().min(1).max(200),
  sourceVersion: z.string().trim().max(120).optional().or(z.literal("")),
});

export const partnerPatientUnlinkSchema = z.object({
  reason: z.string().trim().min(5).max(2000),
});

const radiologyUrgency = z.enum(["routine", "urgent", "critical"]);
const attestation = z.literal(true, { message: "Sign-off requires an explicit attestation" });

export const radiologyContentSchema = z.object({
  fields: z.record(z.string().max(60), z.string().max(20000)).default({}),
  measurements: z.array(z.object({
    label: z.string().trim().min(1).max(200),
    value: z.number().finite().nonnegative(),
    unit: z.string().trim().min(1).max(20),
  })).max(100).default([]),
});

export const radiologyTemplateApprovalSchema = z.object({
  code: z.string().trim().min(1).max(60),
  approvalNote: z.string().trim().min(10).max(2000),
  requiredFields: z.array(z.string().max(60)).max(60).optional(),
});

export const radiologyStudySchema = z.object({
  orderItemId: uuidSchema,
  modality: z.string().trim().min(1).max(20),
  bodySite: z.string().trim().min(1).max(200),
  scheduledAt: z.string().datetime().optional(),
  protocol: z.string().trim().max(2000).optional().or(z.literal("")),
  preparationNotes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const radiologyAcquisitionSchema = z.object({
  status: z.enum(["registered", "acquired", "incomplete", "cancelled"]),
  expectedVersion: z.number().int().min(1),
  note: z.string().trim().max(2000).optional().or(z.literal("")),
});

const dicomUidSchema = z.string().trim().max(64).regex(/^(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*))+$/, "Must be a DICOM UID");
const dicomMatchSchema = z.string().trim().min(1).max(64).regex(/^[^*?\\]+$/, "Wildcards are not allowed");
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

/** With no criteria, the PACS is searched for the study's Medveris accession number. */
export const pacsStudySearchSchema = z.object({
  accession: dicomMatchSchema.optional(),
  patientId: dicomMatchSchema.optional(),
  fromDate: isoDateSchema.optional(),
  toDate: isoDateSchema.optional(),
  modality: z.string().trim().regex(/^[A-Z]{2,4}$/, "Use a DICOM modality code such as CT").optional(),
});

export const pacsLinkSchema = z.object({
  studyInstanceUid: dicomUidSchema,
  expectedVersion: z.number().int().min(1),
  /** Required when the PACS family name or date of birth does not match the Medveris patient. */
  identityOverrideReason: z.string().trim().min(10).max(1000).optional(),
});

export const pacsUnlinkSchema = z.object({
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(10).max(1000),
});

export const pacsFrameQuerySchema = z.object({
  size: z.enum(["thumb", "full"]).default("full"),
  windowCenter: z.coerce.number().min(-100_000).max(100_000).optional(),
  windowWidth: z.coerce.number().min(1).max(200_000).optional(),
}).refine((value) => (value.windowCenter === undefined) === (value.windowWidth === undefined), "Give both window centre and width, or neither");

export const dicomwebVerifySchema = z.object({
  sampleStudyInstanceUid: dicomUidSchema.optional(),
});

export const radiologyReportCreateSchema = z.object({
  studyId: uuidSchema,
  templateId: uuidSchema,
});

export const radiologyDraftSchema = z.object({
  content: radiologyContentSchema,
  urgency: radiologyUrgency,
  expectedVersion: z.number().int().min(1),
});

export const radiologySignSchema = z.object({
  kind: z.enum(["preliminary", "final"]),
  expectedVersion: z.number().int().min(1),
  attest: attestation,
});

export const radiologyCorrectionSchema = z.object({
  content: radiologyContentSchema,
  urgency: radiologyUrgency,
  reason: z.string().trim().min(10).max(2000),
  expectedSignedVersion: z.number().int().min(1),
  attest: attestation,
});

export const radiologyAddendumSchema = z.object({
  text: z.string().trim().min(2).max(10000),
  reason: z.string().trim().min(5).max(2000),
  attest: attestation,
});

export const radiologyReleaseSchema = z.object({
  releaseNote: z.string().trim().min(2).max(2000),
});

export const radiologyCriticalSchema = z.object({
  recipientUserId: uuidSchema,
  method: z.enum(["phone", "in-person", "secure-message"]),
  findingSummary: z.string().trim().min(5).max(2000),
});

export const radiologyAcknowledgeSchema = z.object({
  note: z.string().trim().min(2).max(2000),
});

export const radiologyEscalateSchema = z.object({
  toUserId: uuidSchema,
  note: z.string().trim().min(5).max(2000),
});

export const radiologyWorklistSchema = z.object({
  status: z.enum(["all", "awaiting-study", "awaiting-acquisition", "awaiting-report", "draft", "preliminary", "signed", "released"]).default("all"),
  modality: z.string().trim().max(20).optional(),
  priority: z.enum(["routine", "urgent", "emergency"]).optional(),
  radiologistId: uuidSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});

export const patientMergeRequestSchema = z.object({
  sourcePatientId: uuidSchema,
  survivorPatientId: uuidSchema,
  duplicateCandidateId: uuidSchema.optional(),
  reason: z.string().trim().min(10).max(2000),
  evidence: z.string().trim().min(10).max(2000),
});

export const patientMergeDecisionSchema = z.object({
  note: z.string().trim().min(5).max(2000),
});

export const patientMergeReverseSchema = z.object({
  reason: z.string().trim().min(10).max(2000),
});

export const reportQuerySchema = z.object({
  from: z.string().date(),
  to: z.string().date(),
  timeZone: z.string().trim().min(1).max(64).default("Africa/Kampala"),
  format: z.enum(["json", "csv"]).default("json"),
  expiryWindowDays: z.string().regex(/^\d{1,3}$/).optional(),
  departmentId: uuidSchema.optional(),
});

// ---------------------------------------------------------------- workspaces and organizations

const optionalText = (max: number) => z.string().trim().max(max).optional().or(z.literal(""));
const dhis2UidSchema = z.string().trim().regex(/^[A-Za-z][A-Za-z0-9]{10}$/, "Must be an 11-character DHIS2 UID");

export const levelSelectionSchema = z.object({
  levelStatus: z.enum(LEVEL_STATUSES),
  officialLevel: z.enum(CARE_LEVEL_CODES).nullable().optional(),
  officialLevelSource: z.enum(OFFICIAL_LEVEL_SOURCES).nullable().optional(),
  officialLevelReference: z.string().trim().max(200).nullable().optional(),
  equivalentLevel: z.enum(CARE_LEVEL_CODES).nullable().optional(),
  equivalentJustification: z.string().trim().max(2000).nullable().optional(),
});

/**
 * A regulator or licence record. Every field except the identifier and its kind is optional:
 * a facility can record what it has and add the rest whenever it becomes available.
 */
export const facilityRegistrationSchema = z.object({
  kind: z.enum(REGISTRATION_KINDS.map((kind) => kind.code) as [string, ...string[]]),
  issuer: optionalText(200),
  identifier: z.string().trim().min(1).max(120),
  validFrom: z.string().date().optional().or(z.literal("")),
  validUntil: z.string().date().optional().or(z.literal("")),
  /** A reference or link to the supporting document, when the facility has one. */
  documentReference: optionalText(2000),
});

export const workspaceDetailsSchema = z.object({
  name: z.string().trim().min(2).max(200),
  workspaceKind: z.enum(WORKSPACE_KINDS).default("facility"),
  serviceCategory: serviceCategorySchema,
  serviceSubtype: z.string().trim().regex(/^[a-z][a-z-]{1,39}$/).nullable().optional(),
  ownership: z.enum(OWNERSHIP_TYPES),
  city: optionalText(120),
  district: optionalText(120),
  region: optionalText(120),
  address: optionalText(300),
  country: z.string().trim().max(120).default("Uganda"),
  registrations: z.array(facilityRegistrationSchema).max(10).default([]),
  modules: z.array(z.enum(MODULE_CODES)).max(20).optional(),
}).merge(levelSelectionSchema);

export const workspaceOwnerSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  givenName: z.string().trim().min(1).max(120),
  familyName: z.string().trim().min(1).max(120),
});

export const organizationDetailsSchema = z.object({
  name: z.string().trim().min(2).max(200),
  legalName: optionalText(200),
  kind: z.enum(["hospital", "health-system", "facility-group", "faith-based-network", "other"]),
  ownership: z.enum(OWNERSHIP_TYPES),
  registrationRef: optionalText(120),
  contactEmail: emailSchema.optional().or(z.literal("")),
});

export const joinCodeSchema = z.string().trim().min(12).max(64).regex(/^[A-Za-z0-9_-]+$/);

/** The three onboarding paths: an independent workspace, a new organization with its first site, or joining an organization. */
export const registerWorkspaceSchema = z.discriminatedUnion("path", [
  z.object({ path: z.literal("independent"), owner: workspaceOwnerSchema, workspace: workspaceDetailsSchema, legal: legalAcceptanceSchema.optional(), acceptedLegal: z.literal(true).optional() }),
  z.object({ path: z.literal("organization"), owner: workspaceOwnerSchema, organization: organizationDetailsSchema, workspace: workspaceDetailsSchema, legal: legalAcceptanceSchema.optional(), acceptedLegal: z.literal(true).optional() }),
  z.object({
    path: z.literal("join"), owner: workspaceOwnerSchema, workspace: workspaceDetailsSchema,
    /** A join code from the organization's administrator, or an organization found by name; both need approval. */
    joinCode: joinCodeSchema.optional(),
    organizationId: uuidSchema.optional(),
    historyVisibility: z.enum(["from-link-date", "full-history"]).default("from-link-date"),
    legal: legalAcceptanceSchema.optional(),
    acceptedLegal: z.literal(true).optional(),
  }),
]);

export const organizationLookupSchema = z.object({ q: z.string().trim().min(3).max(120) });

export const joinCodeLookupSchema = z.object({ joinCode: joinCodeSchema });

export const workspaceProfileSchema = z.object({
  name: z.string().trim().min(2).max(200),
  serviceCategory: serviceCategorySchema,
  serviceSubtype: z.string().trim().regex(/^[a-z][a-z-]{1,39}$/).nullable().optional(),
  ownership: z.enum(OWNERSHIP_TYPES),
  city: optionalText(120),
  district: optionalText(120),
  region: optionalText(120),
  address: optionalText(300),
  reason: optionalText(1000),
}).merge(levelSelectionSchema);

export const workspaceModulesSchema = z.object({ modules: z.array(z.enum(MODULE_CODES)).max(20) });

export const registrationStatusSchema = z.object({ status: z.enum(["withdrawn", "expired"]) });

/** A platform reviewer's outcome for a facility's optional licence documentation. */
export const facilityLicenceDecisionSchema = z.object({
  decision: z.enum(["verified", "rejected"]),
  notes: z.string().trim().min(5).max(2000),
});

export const organizationSiteSchema = workspaceDetailsSchema.extend({
  hostTenantId: uuidSchema.nullable().optional(),
});

export const organizationJoinCodeCreateSchema = z.object({
  label: z.string().trim().min(2).max(200),
  maxUses: z.number().int().min(1).max(100).default(1),
  expiresInDays: z.number().int().min(1).max(90).default(14),
});

export const organizationLinkRequestSchema = z.object({
  joinCode: joinCodeSchema,
  historyVisibility: z.enum(["from-link-date", "full-history"]).default("from-link-date"),
});

export const organizationLinkDecisionSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  note: z.string().trim().min(3).max(2000),
  /** Required to approve when possible duplicate sites were found. */
  duplicateResolution: z.string().trim().min(10).max(2000).optional(),
});

export const organizationHistoryGrantSchema = z.object({ reason: z.string().trim().min(10).max(2000) });

export const inventoryModeProposalSchema = z.object({
  mode: z.enum(["independent", "shared-supply"]),
  note: z.string().trim().min(3).max(2000),
});

export const inventoryModeResponseSchema = z.object({
  accept: z.boolean(),
  note: z.string().trim().min(3).max(2000),
});

export const organizationLinkEndSchema = z.object({ reason: z.string().trim().min(10).max(2000) });

export const organizationInvitationCreateSchema = z.object({
  email: emailSchema,
  role: z.enum(["organization_admin", "organization_reporting"]),
});

export const organizationInvitationAcceptSchema = z.object({ token: z.string().trim().min(20).max(200) });

export const organizationReportQuerySchema = z.object({
  from: z.string().date(),
  to: z.string().date(),
  timeZone: z.string().trim().min(1).max(64).default("Africa/Kampala"),
  format: z.enum(["json", "csv"]).default("json"),
  /** Comma-separated site (tenant) IDs; empty means every active site. */
  sites: z.string().trim().max(4000).optional(),
});

// ---------------------------------------------------------------- procurement and inter-site supply

export const supplierSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{1,39}$/),
  name: z.string().trim().min(2).max(200),
  contactName: optionalText(160),
  phone: optionalText(40),
  email: emailSchema.optional().or(z.literal("")),
  address: optionalText(300),
  taxId: optionalText(60),
  licenceReference: optionalText(120),
  notes: optionalText(2000),
});

export const supplierStatusSchema = z.object({ status: z.enum(["active", "inactive"]) });

export const purchaseOrderSchema = z.object({
  supplierId: uuidSchema,
  destinationLocationId: uuidSchema,
  departmentId: uuidSchema.nullable().optional(),
  unitId: uuidSchema.nullable().optional(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).default("UGX"),
  expectedOn: z.string().date().optional().or(z.literal("")),
  notes: optionalText(2000),
  lines: z.array(z.object({
    itemId: uuidSchema,
    unit: z.string().trim().min(1).max(40),
    quantity: z.number().positive().max(10_000_000),
    unitPrice: z.number().min(0).max(1_000_000_000).default(0),
  })).min(1).max(200),
});

export const purchaseOrderActionSchema = z.object({
  action: z.enum(["submit", "approve", "cancel"]),
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(3).max(2000).optional(),
});

export const purchaseOrderReceiveSchema = z.object({
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(3).max(500).default("Purchase order receipt"),
  supplierInvoiceNumber: z.string().trim().max(80).optional().or(z.literal("")),
  lines: z.array(z.object({
    lineId: uuidSchema,
    quantity: z.number().positive().max(10_000_000),
    lotNumber: z.string().trim().max(80).optional().or(z.literal("")),
    expiresOn: z.string().date().optional().or(z.literal("")),
    manufactureOn: z.string().date().optional().or(z.literal("")),
  })).min(1).max(200),
});

export const interSiteTransferSchema = z.object({
  destinationTenantId: uuidSchema,
  sourceLocationId: uuidSchema,
  itemId: uuidSchema,
  lotId: uuidSchema.nullable().optional(),
  quantity: z.number().positive().max(10_000_000),
  unit: z.string().trim().min(1).max(40),
  reason: z.string().trim().min(3).max(500),
});

export const interSiteReceiveSchema = z.object({
  destinationLocationId: uuidSchema,
  destinationItemId: uuidSchema,
  receivedQuantity: z.number().positive().max(10_000_000),
  discrepancyNote: optionalText(1000),
});

// ---------------------------------------------------------------- eHMIS / DHIS2

export const hmisSettingsSchema = z.object({
  nhfrId: z.string().trim().min(2).max(64).nullable().optional(),
  dhis2BaseUrl: z.string().trim().url().max(300).nullable().optional(),
  dhis2OrgUnitUid: dhis2UidSchema.nullable().optional(),
});

export const hmisEligibilityRequestSchema = z.object({
  authorizationReference: z.string().trim().min(3).max(200),
  authorizationIssuer: z.string().trim().min(3).max(200),
  authorizationValidUntil: z.string().date().optional().or(z.literal("")),
  /** Only routine aggregate HMIS reporting is supported. */
  scope: z.literal("aggregate").default("aggregate"),
});

export const hmisEligibilityDecisionSchema = z.object({
  decision: z.enum(["verified", "rejected", "suspended"]),
  note: z.string().trim().min(10).max(2000),
});

export const hmisCredentialsSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("basic"), username: z.string().trim().min(1).max(120), password: z.string().min(1).max(500) }),
  z.object({ kind: z.literal("personal-access-token"), token: z.string().trim().min(10).max(500) }),
]);

const hmisMetricCodes = HMIS_METRICS.map((metric) => metric.code) as [string, ...string[]];

export const hmisMappingSchema = z.object({
  datasetCode: z.string().trim().min(2).max(60),
  datasetName: z.string().trim().min(2).max(200),
  dhis2DataSetUid: dhis2UidSchema,
  periodType: z.enum(["Weekly", "Monthly", "Quarterly"]),
  attributeOptionComboUid: dhis2UidSchema.nullable().optional(),
  elements: z.array(z.object({
    metric: z.enum(hmisMetricCodes),
    sex: z.enum(["all", "female", "male", "other", "unknown"]).default("all"),
    ageBand: z.enum(["all", ...HMIS_AGE_BANDS]).default("all"),
    dataElementUid: dhis2UidSchema,
    categoryOptionComboUid: dhis2UidSchema,
    label: optionalText(200),
  })).min(1).max(500),
});

export const hmisMappingApproveSchema = z.object({
  approvalReference: z.string().trim().min(3).max(300),
  expectedVersion: z.number().int().min(1),
});

export const hmisPeriodGenerateSchema = z.object({
  mappingId: uuidSchema,
  period: z.string().trim().regex(/^[0-9]{4}([0-9]{2}|W[0-9]{1,2}|Q[1-4])$/),
});

export const hmisPeriodApproveSchema = z.object({
  expectedVersion: z.number().int().min(1),
  note: optionalText(1000),
});

export const hmisManualSubmissionSchema = z.object({
  expectedVersion: z.number().int().min(1),
  reference: z.string().trim().min(3).max(300),
});

export const hmisPeriodReopenSchema = z.object({
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(10).max(2000),
});

export const hmisLiveSubmissionSchema = z.object({ enabled: z.boolean() });

// ---------------------------------------------------------------- self-service subscription checkout

export const billingIntervalSchema = z.enum(["daily", "weekly", "monthly", "quarterly", "annually"]);

export const mobileNetworkSchema = z.enum(["mtn", "airtel"]);

export const subscriptionPlanCodeSchema = z.enum(["basic", "standard", "advanced", "professional"]);

/**
 * How many intervals to pay for (spec §8: N days, weeks, months or years). Optional so existing
 * clients keep paying for one interval; the per-interval maximum is enforced in the domain.
 */
export const billingIntervalCountSchema = z.coerce.number().int().min(1).max(366).default(1);

export const subscriptionCheckoutQuoteSchema = z.object({
  interval: billingIntervalSchema,
  count: billingIntervalCountSchema,
  /** The commercial package chosen by the customer. Omitted requests are refused server-side. */
  planCode: subscriptionPlanCodeSchema.optional(),
}).strict();

export const subscriptionCheckoutSchema = z.object({
  interval: billingIntervalSchema,
  count: billingIntervalCountSchema,
  msisdn: z.string().trim().min(9).max(24),
  /** The network the payer selected; the number must belong to it. */
  network: mobileNetworkSchema.optional(),
  planCode: subscriptionPlanCodeSchema.optional(),
  /** The customer read the amount, period and manual-renewal terms beside the payment action. */
  consent: z.literal(true),
}).strict();

export const subscriptionCheckoutCancelSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

/** LivePay webhook body (docs.livepay.me/webhooks). Unknown fields are ignored, never trusted. */
export const livepayWebhookSchema = z.object({
  status: z.string().trim().min(1).max(40),
  message: z.string().max(500).nullish(),
  customer_reference: z.string().trim().min(1).max(120),
  internal_reference: z.string().trim().max(120).nullish(),
  provider_transaction_id: z.string().trim().max(120).nullish(),
  msisdn: z.string().trim().max(40).nullish(),
  amount: z.number().finite().nonnegative().nullish(),
  currency: z.string().trim().length(3).nullish(),
  provider: z.string().trim().max(40).nullish(),
  charge: z.number().finite().nonnegative().nullish(),
  completed_at: z.string().trim().max(60).nullish(),
});

export const hmisReportingRuleSchema = z.object({
  periodType: z.enum(["Weekly", "Monthly", "Quarterly"]),
  submissionDueDay: z.number().int().min(1).max(28),
  validationStartDay: z.number().int().min(1).max(28),
  validationEndDay: z.number().int().min(1).max(28),
  lockAfterDay: z.number().int().min(1).max(28),
  source: z.string().trim().min(5).max(500),
}).refine((rule) => rule.validationStartDay <= rule.validationEndDay && rule.validationEndDay <= rule.lockAfterDay,
  "Validation must start before it ends, and end on or before the lock day");

// Inpatient extensions: fluid balance, nursing task assignment/escalation,
// admission transfer history and eMAR omission capture.
export const fluidBalanceSchema = z.object({
  occurredAt: z.string().datetime(),
  intakeMl: z.number().min(0).max(50000).optional().nullable(),
  outputMl: z.number().min(0).max(50000).optional().nullable(),
  source: z.enum(["oral", "intravenous", "urine", "drain", "vomit", "stool", "other"]),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const fluidBalanceSummarySchema = z.object({
  totalIntakeMl: z.number().min(0),
  totalOutputMl: z.number().min(0),
  netBalanceMl: z.number(),
  periodStart: z.string().datetime(),
  periodEnd: z.string().datetime(),
});

export const nursingTaskAssignSchema = z.object({
  assignedToUserId: uuidSchema,
  taskType: z.enum(["general", "vital-signs", "medication", "assessment", "wound-care", "feeding", "mobilisation", "catheter", "iv-care", "specimen", "turning", "isolation", "other"]).optional(),
});

export const nursingTaskEscalateSchema = z.object({
  escalatedToUserId: uuidSchema,
  reason: z.string().trim().min(5).max(2000),
});

export const nursingTaskOmitSchema = z.object({
  note: z.string().trim().min(5).max(2000),
});

export const admissionTransferHistorySchema = z.object({
  admissionId: uuidSchema,
  bedId: uuidSchema.optional().nullable(),
  expectedVersion: z.number().int().min(1).optional(),
});

export const administrationOmissionSchema = z.object({
  reason: z.string().trim().min(5).max(2000),
});

export const medicationScheduleSchema = z.object({
  medicineId: uuidSchema,
  doseText: z.string().trim().min(1).max(300),
  route: z.string().trim().min(1).max(100),
  frequency: z.string().trim().min(1).max(200),
  scheduledFrom: z.string().datetime(),
  scheduledTo: z.string().datetime().nullable().optional(),
  durationDays: z.number().int().min(1).max(365).optional().nullable(),
  site: z.string().trim().max(200).optional().or(z.literal("")),
  /** Required only when the medicine conflicts with a recorded allergy: why it is still prescribed. */
  allergyOverrideReason: z.string().trim().max(2000).optional().nullable(),
});

export const medicationAdministrationSchema = administrationSchema.extend({
  status: z.enum(["administered", "refused", "held", "omitted"]).default("administered"),
  /** Why a dose was not given; required unless it was administered. */
  reason: z.string().trim().max(2000).optional().or(z.literal("")),
}).refine((dose) => dose.status === "administered" || (dose.reason ?? "").trim().length >= 3, {
  message: "Give a reason when a dose is refused, held or omitted",
  path: ["reason"],
});

// Ward operations: cleaning and porter tasks.
export const bedReadinessSchema = z.object({
  status: z.enum(["available","occupied","vacated","awaiting-cleaning","cleaning-in-progress","cleaning","ready","out-of-service","unavailable"]),
  reason: z.string().trim().max(1000).optional(),
  cleaningTaskId: uuidSchema.optional().nullable(),
  expectedVersion: z.number().int().min(1).optional(),
});

export const cleaningTaskSchema = z.object({
  bedId: uuidSchema.optional().nullable(),
  locationId: uuidSchema.optional().nullable(),
  zone: z.string().trim().min(1).max(160),
  taskType: z.enum(["routine","terminal","discharge","isolation","spill","inspection","other"]),
  riskLevel: z.enum(["low","medium","high"]).default("low"),
  assignedToUserId: uuidSchema.optional().nullable(),
  instructions: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const cleaningTransitionSchema = z.object({
  status: z.enum(["in-progress","completed","verified","cancelled"]),
  note: z.string().trim().max(2000).optional().or(z.literal("")),
  expectedVersion: z.number().int().min(1).optional(),
});

export const porterTaskSchema = z.object({
  requestType: z.enum(["patient-transfer","specimen","equipment","document","other"]),
  patientId: uuidSchema.optional().nullable(),
  encounterId: uuidSchema.optional().nullable(),
  fromLocation: z.string().trim().min(1).max(200),
  toLocation: z.string().trim().min(1).max(200),
  assignedToUserId: uuidSchema.optional().nullable(),
  specimenCustody: z.boolean().default(false),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const porterTransitionSchema = z.object({
  status: z.enum(["accepted","in-progress","completed","cancelled"]),
  identityChecked: z.boolean().optional(),
  delayReason: z.string().trim().max(1000).optional().or(z.literal("")),
  note: z.string().trim().max(2000).optional().or(z.literal("")),
  expectedVersion: z.number().int().min(1).optional(),
});

// Maternity decision support and newborn follow-up.
export const labourAlertSchema = z.object({
  alert: z.string().trim().min(2).max(2000),
  severity: z.enum(["info","warning","critical"]),
  source: z.enum(["manual","partograph"]).default("manual"),
  note: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const newbornStatusUpdateSchema = z.object({
  status: z.enum(["observed","admitted","transferred","discharged","deceased"]),
  expectedVersion: z.number().int().min(1),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const newbornPatientCreateSchema = z.object({
  episodeId: uuidSchema,
  givenName: z.string().trim().min(1).max(120).default("Baby"),
  familyName: z.string().trim().min(1).max(120),
  sex: z.enum(["female","male","other","unknown"]).default("unknown"),
  dateOfBirth: z.string().date(),
  bornAt: z.string().datetime().optional().nullable(),
  weightG: z.number().int().min(200).max(10000).optional().nullable(),
  apgar1: z.number().int().min(0).max(10).optional().nullable(),
  apgar5: z.number().int().min(0).max(10).optional().nullable(),
  feeding: z.string().trim().max(500).optional().or(z.literal("")),
  notes: z.string().trim().max(5000).optional().or(z.literal("")),
  identityConfidence: z.enum(["confirmed-document","confirmed-verbal","temporary","uncertain"]).default("confirmed-verbal"),
});

// Antenatal, child health and immunisation records.
export const antenatalVisitSchema = z.object({
  episodeId: uuidSchema,
  occurredAt: z.string().datetime(),
  gestationalAgeWeeks: z.number().int().min(0).max(50).optional().nullable(),
  lmpDate: z.string().date().optional().nullable(),
  edd: z.string().date().optional().nullable(),
  datingBasis: z.enum(["lmp","ultrasound","clinical","unknown"]).optional().nullable(),
  riskLevel: z.enum(["not-assessed","low","moderate","high"]).optional().nullable(),
  bloodPressureSystolic: z.number().int().min(50).max(250).optional().nullable(),
  bloodPressureDiastolic: z.number().int().min(30).max(150).optional().nullable(),
  pulse: z.number().int().min(30).max(220).optional().nullable(),
  temperatureC: z.number().min(30).max(43).optional().nullable(),
  respiratoryRate: z.number().int().min(8).max(60).optional().nullable(),
  oxygenSaturation: z.number().int().min(50).max(100).optional().nullable(),
  weightKg: z.number().min(20).max(300).optional().nullable(),
  heightCm: z.number().min(100).max(250).optional().nullable(),
  bmi: z.number().min(10).max(60).optional().nullable(),
  fundalHeightCm: z.number().int().min(0).max(50).optional().nullable(),
  fetalHeartRate: z.number().int().min(60).max(200).optional().nullable(),
  fetalPosition: z.string().trim().max(120).optional().nullable(),
  fetalLie: z.string().trim().max(120).optional().nullable(),
  presentation: z.string().trim().max(120).optional().nullable(),
  contractionsPer10Min: z.number().int().min(0).max(10).optional().nullable(),
  amnioticFluid: z.string().trim().max(120).optional().nullable(),
  cervixDilatationCm: z.number().int().min(0).max(15).optional().nullable(),
  cervixEffacementPercent: z.number().int().min(0).max(100).optional().nullable(),
  station: z.string().trim().max(60).optional().nullable(),
  urineProtein: z.string().trim().max(120).optional().nullable(),
  urineSugar: z.string().trim().max(120).optional().nullable(),
  hemoglobinGdl: z.number().min(2).max(25).optional().nullable(),
  bloodGroup: z.string().trim().max(20).optional().nullable(),
  rhesus: z.string().trim().max(20).optional().nullable(),
  hivStatus: z.string().trim().max(120).optional().nullable(),
  syphilisStatus: z.string().trim().max(120).optional().nullable(),
  malariaStatus: z.string().trim().max(120).optional().nullable(),
  fetalMovements: z.enum(["present", "reduced", "not_yet"]).optional().nullable(),
  dangerSigns: z.string().trim().max(500).optional().or(z.literal("")),
  receivedTetanusImmunization: z.boolean().optional().nullable(),
  receivedIronFolicAcid: z.boolean().optional().nullable(),
  receivedIntermittentPreventiveTreatment: z.boolean().optional().nullable(),
  birthPreparednessCounselling: z.boolean().optional().nullable(),
  dangerSignCounselling: z.boolean().optional().nullable(),
  breastfeedingCounselling: z.boolean().optional().nullable(),
  postnatalPlan: z.string().trim().max(2000).optional().or(z.literal("")),
  notes: z.string().trim().max(5000).optional().or(z.literal("")),
  recordedByName: z.string().trim().max(200).optional().or(z.literal("")),
});

export const antenatalVisitSummarySchema = z.object({
  visitCount: z.number().int().min(0),
  lastVisitAt: z.string().datetime().nullable(),
  riskLevel: z.enum(["not-assessed","low","moderate","high"]),
  estimatedDueDate: z.string().date().nullable(),
});

export const childHealthEventSchema = z.object({
  patientId: uuidSchema,
  episodeId: uuidSchema.optional().nullable(),
  eventDate: z.string().date(),
  eventPoint: z.enum(["well-child","sick-child","immunization","growth-monitoring","developmental-review","nutrition-assESSMENT","vitamin-a","deworming","other"]),
  weightKg: z.number().min(0.5).max(200).optional().nullable(),
  heightCm: z.number().min(30).max(250).optional().nullable(),
  headCircumferenceCm: z.number().min(20).max(70).optional().nullable(),
  weightForAgeZ: z.number().min(-5).max(5).optional().nullable(),
  heightForAgeZ: z.number().min(-5).max(5).optional().nullable(),
  weightForHeightZ: z.number().min(-5).max(5).optional().nullable(),
  muacCm: z.number().min(8).max(50).optional().nullable(),
  developmentalMilestones: z.record(z.string(), z.boolean()).optional().nullable(),
  nutritionStatus: z.string().trim().max(120).optional().nullable(),
  feedingPractice: z.string().trim().max(200).optional().or(z.literal("")),
  wheelchairs: z.array(z.string().trim().max(200)).max(20).optional().nullable(),
  notes: z.string().trim().max(5000).optional().or(z.literal("")),
  recordedByName: z.string().trim().max(200).optional().or(z.literal("")),
});

export const immunizationSchema = z.object({
  patientId: uuidSchema,
  childHealthEventId: uuidSchema.optional().nullable(),
  vaccineCode: z.string().trim().min(1).max(120),
  vaccineName: z.string().trim().min(2).max(300),
  doseNumber: z.number().int().min(1).max(20).optional().nullable(),
  totalDoses: z.number().int().min(1).max(20).optional().nullable(),
  scheduleDate: z.string().date().optional().nullable(),
  administeredAt: z.string().datetime().nullable(),
  route: z.string().trim().max(100).optional().or(z.literal("")),
  site: z.string().trim().max(200).optional().or(z.literal("")),
  lotNumber: z.string().trim().max(100).optional().or(z.literal("")),
  batchExpiryDate: z.string().date().optional().nullable(),
  manufacturer: z.string().trim().max(200).optional().or(z.literal("")),
  coldChainObserved: z.boolean().optional().nullable(),
  healthcareWorkerId: uuidSchema.optional().nullable(),
  healthcareWorkerName: z.string().trim().max(200).optional().or(z.literal("")),
  anaphylaxisObserved: z.boolean().optional().nullable(),
  aefiNote: z.string().trim().max(2000).optional().or(z.literal("")),
  missedDoseReason: z.string().trim().max(2000).optional().or(z.literal("")),
  nextDoseDueDate: z.string().date().optional().nullable(),
  notes: z.string().trim().max(5000).optional().or(z.literal("")),
  recordedByName: z.string().trim().max(200).optional().or(z.literal("")),
});

export const immunizationScheduleSchema = z.object({
  vaccineCode: z.string().trim().min(1).max(120),
  vaccineName: z.string().trim().min(2).max(300),
  recommendedAtMonths: z.array(z.number().int().min(0).max(240)).min(1).max(20),
  doseNumber: z.number().int().min(1).max(20),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const immunizationCatchUpSchema = z.object({
  patientId: uuidSchema,
  fromDate: z.string().date(),
  maxAgeMonths: z.number().int().min(1).max(240).optional().nullable(),
});

export const immunizationDueSummarySchema = z.object({
  patientId: uuidSchema,
  dueVaccines: z.array(z.object({
    vaccineCode: z.string().trim().min(1).max(120),
    vaccineName: z.string().trim().min(2).max(300),
    lastDoseDate: z.string().date().nullable(),
    recommendedNextDate: z.string().date().nullable(),
    dueDays: z.number().int().nullable(),
  })),
  overdueVaccines: z.array(z.object({
    vaccineCode: z.string().trim().min(1).max(120),
    vaccineName: z.string().trim().min(2).max(300),
    lastDoseDate: z.string().date().nullable(),
    recommendedNextDate: z.string().date().nullable(),
    overdueDays: z.number().int().nullable(),
  })),
});

export const supportTicketCategory = z.enum(["availability", "integrity", "confidentiality", "clinical-sync", "auth", "infrastructure", "other"]);
export const supportTicketSeverity = z.enum(["sev1", "sev2", "sev3", "sev4"]);
export const supportTicketStatus = z.enum(["open", "in_progress", "resolved", "closed"]);

export const supportTicketCreateSchema = z.object({
  title: z.string().trim().min(8).max(200),
  summary: z.string().trim().min(20).max(4000),
  category: supportTicketCategory,
  severity: supportTicketSeverity,
  source: z.enum(["manual", "alert", "anomaly", "dead-letter"]).default("manual"),
  externalRef: z.string().trim().max(200).optional(),
});

export const supportTicketNoteSchema = z.object({
  note: z.string().trim().min(2).max(4000),
});

export const supportTicketAssignSchema = z.object({
  assigneeUserId: uuidSchema,
});

export const supportTicketSeveritySchema = z.object({
  severity: supportTicketSeverity,
  note: z.string().trim().min(2).max(2000).optional(),
});

export const supportTicketResolveSchema = z.object({
  resolution: z.string().trim().min(5).max(4000),
});

export const supportTicketCloseSchema = z.object({
  note: z.string().trim().min(2).max(2000).optional(),
});

// ---------------------------------------------------------------- clinical consent (WS7)
const consentTriggerSchema = z.enum(["admission", "procedure", "transfusion", "photography", "research", "disclosure"]);
const consentDepartmentSchema = z.enum(["inpatient", "outpatient", "emergency", "maternity", "theatre"]);
const procedureCodeSchema = z.string().trim().regex(/^[A-Z]{2,5}-[A-Z0-9]{1,10}$/, "Use a procedure code such as MED-LP");

export const consentDocumentSchema = z.object({
  code: z.string().trim().regex(/^[A-Z][A-Z0-9-]{1,30}$/, "Use capital letters, digits and hyphens"),
  categoryCode: z.string().trim().min(3).max(40),
  title: z.string().trim().min(5).max(200),
  language: z.enum(["en", "lg"]).default("en"),
  sections: z.array(z.object({ key: z.string().trim().max(40).optional(), heading: z.string().trim().min(1).max(200), text: z.string().trim().min(10).max(8000) })).min(1).max(30),
});

export const consentDocumentActionSchema = z.object({
  action: z.enum(["submit", "approve", "reject", "retire"]),
  note: z.string().trim().max(2000).optional().or(z.literal("")),
});

export const consentRequirementSchema = z.object({
  department: consentDepartmentSchema,
  trigger: consentTriggerSchema,
  procedureCode: procedureCodeSchema.optional().nullable(),
  categoryCode: z.string().trim().min(3).max(40),
  mode: z.enum(["enforce", "warn", "off"]),
  emergencyException: z.boolean(),
  graceHours: z.number().int().min(0).max(168).default(0),
  note: z.string().trim().max(1000).optional().or(z.literal("")),
});

export const consentRepresentativeSchema = z.object({
  name: z.string().trim().min(3).max(120),
  relationship: z.string().trim().min(3).max(60),
  authorityBasis: z.enum(["parent_of_minor", "legal_guardian", "court_order", "power_of_attorney", "clinical_next_of_kin"]),
  verificationMethod: z.string().trim().min(3).max(200),
  idNumber: z.string().trim().max(60).optional().or(z.literal("")),
  phone: z.string().trim().max(30).optional().or(z.literal("")),
  documentId: uuidSchema.optional().nullable(),
  effectiveFrom: z.string().datetime().optional().nullable(),
  expiresAt: z.string().datetime().optional().nullable(),
}).refine((value) => !["court_order", "power_of_attorney", "legal_guardian"].includes(value.authorityBasis) || Boolean(value.documentId), {
  message: "Attach the court order, power of attorney or guardianship document", path: ["documentId"],
});

export const consentReasonSchema = z.object({ reason: z.string().trim().min(5).max(1000) });

export const consentPresentSchema = z.object({
  categoryCode: z.string().trim().min(3).max(40),
  documentVersionId: uuidSchema.optional().nullable(),
  procedureCode: procedureCodeSchema.optional().nullable(),
  procedureId: uuidSchema.optional().nullable(),
  admissionId: uuidSchema.optional().nullable(),
}).refine((value) => value.categoryCode !== "procedure" || Boolean(value.procedureCode || value.procedureId), {
  message: "Choose the procedure the consent covers", path: ["procedureCode"],
});

export const consentDecisionSchema = z.object({
  decision: z.enum(["agree", "decline", "defer"]),
  signerType: z.enum(["patient", "representative"]),
  signerName: z.string().trim().max(120).optional().or(z.literal("")),
  representativeId: uuidSchema.optional().nullable(),
  capacity: z.enum(["has_capacity", "lacks_capacity", "minor", "not_assessed"]),
  method: z.enum(["digital", "physical", "verbal"]),
  signature: z.string().max(300_000).optional().nullable(),
  scanDocumentId: uuidSchema.optional().nullable(),
  witnessName: z.string().trim().max(120).optional().or(z.literal("")),
  witnessSignature: z.string().max(300_000).optional().nullable(),
  interpreter: z.string().trim().max(120).optional().or(z.literal("")),
  risksExplained: z.string().trim().max(2000).optional().or(z.literal("")),
  benefitsExplained: z.string().trim().max(2000).optional().or(z.literal("")),
  alternativesExplained: z.string().trim().max(2000).optional().or(z.literal("")),
  questions: z.string().trim().max(2000).optional().or(z.literal("")),
  decisionNote: z.string().trim().max(1000).optional().or(z.literal("")),
  validDays: z.number().int().min(1).max(3650).optional().nullable(),
  clinicianAttests: z.boolean(),
  expectedVersion: z.number().int().min(1),
});

export const consentWithdrawalSchema = z.object({
  scope: z.enum(["full", "partial"]).default("full"),
  scopeText: z.string().trim().max(1000).optional().or(z.literal("")),
  requestedBy: z.enum(["patient", "representative"]),
  requesterName: z.string().trim().min(2).max(120),
  verificationMethod: z.string().trim().min(3).max(200),
  reason: z.string().trim().max(1000).optional().or(z.literal("")),
});

export const consentExceptionSchema = z.object({
  department: consentDepartmentSchema.default("inpatient"),
  trigger: consentTriggerSchema,
  procedureCode: procedureCodeSchema.optional().nullable(),
  admissionId: uuidSchema.optional().nullable(),
  emergency: z.string().trim().min(10).max(1000),
  intervention: z.string().trim().min(5).max(500),
  reasonNoConsent: z.string().trim().min(10).max(1000),
  justification: z.string().trim().min(10).max(1000),
  hours: z.number().int().min(1).max(24).default(12),
});

export const consentExceptionReviewSchema = z.object({
  outcome: z.enum(["appropriate", "concerns"]),
  note: z.string().trim().min(5).max(2000),
});
// ---------------------------------------------------------------- procedures (WS6)
const procedureRoleSchema = z.enum(["nurse", "midwife", "clinician", "specialist_clinician", "medical_director"]);
const procedureFormFieldSchema = z.object({
  key: z.string().trim().max(40).optional(), label: z.string().trim().min(1).max(120),
  type: z.enum(["text", "textarea", "number", "select", "boolean", "datetime"]).default("text"),
  required: z.boolean().optional(), options: z.array(z.string().trim().min(1).max(80)).max(40).optional(),
  unit: z.string().trim().max(20).optional(), min: z.number().optional(), max: z.number().optional(),
});

export const procedureCatalogUpdateSchema = z.object({
  name: z.string().trim().min(3).max(160).optional(),
  eligibleRoles: z.array(procedureRoleSchema).min(1).max(5).optional(),
  requiresApproval: z.boolean().optional(),
  requiresOrder: z.boolean().optional(),
  requiresConsent: z.boolean().optional(),
  supervision: z.enum(["none", "indirect", "direct"]).optional(),
  riskClass: z.enum(["low", "moderate", "high"]).optional(),
  privilegeCode: z.string().trim().min(2).max(60).optional().nullable(),
  form: z.object({ checks: z.array(z.object({ key: z.string().trim().max(40).optional(), label: z.string().trim().min(1).max(200) })).max(20), fields: z.array(procedureFormFieldSchema).max(60) }).optional(),
  reason: z.string().trim().min(5).max(1000),
  expectedVersion: z.number().int().min(1),
});

export const procedureReasonSchema = z.object({ reason: z.string().trim().min(5).max(1000) });

export const procedureRequestSchema = z.object({
  code: z.string().trim().regex(/^[A-Z]{2,5}-[A-Z0-9]{1,10}$/),
  indication: z.string().trim().min(3).max(2000),
  admissionId: uuidSchema.optional().nullable(),
  encounterId: uuidSchema.optional().nullable(),
  scheduledFor: z.string().datetime().optional().nullable(),
});

export const procedureTransitionSchema = z.object({
  to: z.enum(["approved", "scheduled", "in_progress", "cancelled", "deferred"]),
  reason: z.string().trim().max(1000).optional().or(z.literal("")),
  supervisorId: uuidSchema.optional().nullable(),
  scheduledFor: z.string().datetime().optional().nullable(),
  expectedVersion: z.number().int().min(1),
});

export const procedureDocumentationSchema = z.object({
  mode: z.enum(["draft", "final"]),
  checks: z.record(z.string(), z.boolean()).default({}),
  values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).default({}),
  expectedVersion: z.number().int().min(1),
});


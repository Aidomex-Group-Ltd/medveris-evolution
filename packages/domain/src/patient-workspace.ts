/**
 * Patient workspace and discovery rules (ENHANCEMENTS Phase 3, DEC-04 C / DEC-08 A).
 *
 * The workspace is keyed on the existing identifiers only: the immutable `public_id` (a resolvable
 * legacy/system alias under DEC-08 A) or the internal UUID. DEC-07 is deferred, so nothing here
 * allocates, parses or depends on a new identifier format.
 *
 * Discovery is purpose-bound: a caller states why they are looking for a patient, the purpose must be
 * one their roles may use, and the purpose decides which fields come back. The workspace composes
 * sections by role; a section a role may not see is omitted, never returned empty, so absence cannot
 * be mistaken for "no data".
 */

export const DISCOVERY_PURPOSES = ["registration", "care", "billing", "records", "department-request"] as const;
export type DiscoveryPurpose = (typeof DISCOVERY_PURPOSES)[number];

export const WORKSPACE_SECTIONS = [
  "demographics",
  "identity",
  "encounters",
  "departmentRequests",
  "invoices",
  "consents",
] as const;
export type WorkspaceSection = (typeof WORKSPACE_SECTIONS)[number];

const FRONT_DESK = ["receptionist", "records", "facility_admin", "owner"] as const;
const CLINICAL = [
  "nurse", "midwife", "clinician", "specialist_clinician", "diagnostic_practitioner", "ward_manager", "medical_director",
  "department_lead", "pharmacist", "laboratory", "lab_validator", "radiology", "radiographer", "radiologist", "theatre",
] as const;
const FINANCE = ["finance", "billing_officer", "facility_finance_manager", "facility_admin", "owner"] as const;

const PURPOSE_ROLES: Record<DiscoveryPurpose, readonly string[]> = {
  registration: FRONT_DESK,
  records: ["records", "facility_admin", "owner", "privacy_officer"],
  care: [...CLINICAL, "facility_admin"],
  billing: [...FINANCE, "receptionist", "pharmacist"],
  "department-request": [...CLINICAL, ...FRONT_DESK],
};

/** Fields a discovery purpose may return. Identification fields are always present so staff can read back. */
const PURPOSE_FIELDS: Record<DiscoveryPurpose, readonly DiscoveryField[]> = {
  registration: ["dateOfBirth", "sex", "localMrn", "identityConfidence"],
  records: ["dateOfBirth", "sex", "localMrn", "identityConfidence"],
  care: ["dateOfBirth", "sex", "localMrn"],
  billing: ["dateOfBirth"],
  "department-request": ["dateOfBirth", "sex"],
};

export type DiscoveryField = "dateOfBirth" | "sex" | "localMrn" | "identityConfidence";

const SECTION_ROLES: Record<WorkspaceSection, readonly string[]> = {
  demographics: [...FRONT_DESK, ...CLINICAL, ...FINANCE, "privacy_officer"],
  identity: [...FRONT_DESK, "nurse", "clinician", "privacy_officer"],
  encounters: [...FRONT_DESK, ...CLINICAL],
  departmentRequests: [...FRONT_DESK, ...CLINICAL],
  invoices: [...FINANCE, "receptionist"],
  consents: ["clinician", "specialist_clinician", "nurse", "midwife", "records", "privacy_officer", "facility_admin"],
};

export function isDiscoveryPurpose(value: unknown): value is DiscoveryPurpose {
  return typeof value === "string" && (DISCOVERY_PURPOSES as readonly string[]).includes(value);
}

export function discoveryPurposesFor(roles: readonly string[]): DiscoveryPurpose[] {
  return DISCOVERY_PURPOSES.filter((purpose) => PURPOSE_ROLES[purpose].some((role) => roles.includes(role)));
}

export function discoveryPurposeAllowed(roles: readonly string[], purpose: DiscoveryPurpose): boolean {
  return PURPOSE_ROLES[purpose].some((role) => roles.includes(role));
}

export function discoveryFields(purpose: DiscoveryPurpose): readonly DiscoveryField[] {
  return PURPOSE_FIELDS[purpose];
}

export interface DiscoveryRow {
  id: string;
  publicId: string;
  patientNumber: string | null;
  givenName: string;
  familyName: string;
  dateOfBirth?: string | null;
  sex?: string | null;
  localMrn?: string | null;
  identityConfidence?: string | null;
  /**
   * The patient's open visit in this facility, if any: ID, state and opening time only, so a
   * department can pick up the right encounter. The visit reason and clinical content are never included.
   */
  activeEncounter?: { id: string; state: string; openedAt: string } | null;
}

/** Projects a full row down to the fields the purpose allows. */
export function projectDiscoveryRow(row: DiscoveryRow, purpose: DiscoveryPurpose): DiscoveryRow {
  const allowed = new Set(PURPOSE_FIELDS[purpose]);
  const out: DiscoveryRow = {
    id: row.id,
    publicId: row.publicId,
    patientNumber: row.patientNumber,
    givenName: row.givenName,
    familyName: row.familyName,
  };
  if (allowed.has("dateOfBirth")) out.dateOfBirth = row.dateOfBirth ?? null;
  if (allowed.has("sex")) out.sex = row.sex ?? null;
  if (allowed.has("localMrn")) out.localMrn = row.localMrn ?? null;
  if (allowed.has("identityConfidence")) out.identityConfidence = row.identityConfidence ?? null;
  // Every discovery purpose works on a visit (care, requests, billing, registration check-in, records).
  out.activeEncounter = row.activeEncounter ? { id: row.activeEncounter.id, state: row.activeEncounter.state, openedAt: row.activeEncounter.openedAt } : null;
  return out;
}

export function workspaceSectionsFor(roles: readonly string[]): WorkspaceSection[] {
  return WORKSPACE_SECTIONS.filter((section) => SECTION_ROLES[section].some((role) => roles.includes(role)));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Reads a discovery search term as a telephone number when it is one: digits with the usual
 * separators and an optional leading `+`, at least seven digits. Returns the digits, or null.
 */
export function discoveryPhoneDigits(term: string): string | null {
  const value = term.trim();
  if (!/^\+?[0-9][0-9 ()-]{5,}$/.test(value)) return null;
  const digits = value.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15 ? digits : null;
}

/**
 * Number of trailing digits compared when a phone search term is long enough: enough to identify a
 * subscriber number while ignoring a country code or trunk prefix (`+256 772…` versus `0772…`).
 */
export const PHONE_MATCH_SUFFIX_DIGITS = 9;

/** An encounter ID typed into discovery: a UUID, compared exactly. */
export function discoveryEncounterKey(term: string): string | null {
  const value = term.trim();
  return UUID.test(value) ? value.toLowerCase() : null;
}

/**
 * Classifies a workspace key. Only the internal UUID and the immutable `public_id` are accepted
 * (DEC-04 C / DEC-08 A); a patient number is deliberately not a workspace key while DEC-07 is deferred.
 */
export function patientWorkspaceKey(raw: string): { kind: "uuid" | "public-id"; value: string } | null {
  const value = raw.trim();
  if (!value || value.length > 64) return null;
  if (UUID.test(value)) return { kind: "uuid", value: value.toLowerCase() };
  if (/^[A-Za-z0-9][A-Za-z0-9-]{2,63}$/.test(value)) return { kind: "public-id", value };
  return null;
}

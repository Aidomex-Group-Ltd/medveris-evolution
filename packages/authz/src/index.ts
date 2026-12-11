import { ROLE_PERMISSIONS, permissionsForRoles, type Permission } from "./permissions.js";

export const ROLES = [
  "patient",
  "proxy",
  "receptionist",
  "nurse",
  "midwife",
  "clinician",
  "specialist_clinician",
  "medical_director",
  "diagnostic_practitioner",
  "department_lead",
  "facility_admin",
  "finance",
  "auditor",
  "credential_reviewer",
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
  "global_system_administrator",
  "global_price_manager",
  "country_price_administrator",
  "facility_view_only",
  "facility_finance_manager",
  "billing_officer",
] as const;

export type Role = (typeof ROLES)[number];

/**
 * Specialised roles inherit the working access of the department role they belong to, so existing
 * route checks and database policies apply to them. Implication never confers signing: radiology
 * sign-off is the `radiology.report.sign` permission, which only `radiologist` holds.
 */
export const IMPLIED_ROLES: Readonly<Partial<Record<Role, readonly Role[]>>> = Object.freeze({
  radiographer: ["radiology"],
  radiologist: ["radiology"],
  lab_validator: ["laboratory"],
  ward_manager: ["nurse"],
  // Midwifery applies the nursing role to maternity care; the midwife's own role adds note signing.
  midwife: ["nurse"],
  // The medical director is a senior clinician; clinical governance permissions are added on top.
  medical_director: ["clinician"],
  // The primary owner of a workspace administers it; ownership adds protection against removal.
  owner: ["facility_admin"],
  // A facility finance manager runs the facility's finance desk: billing, payments, refunds and
  // reversals under the same separation-of-duties checks as the finance role.
  facility_finance_manager: ["finance"],
});

/** Roles whose authority is limited to the department or unit recorded on their membership. */
export const SCOPED_ROLES: readonly Role[] = ["department_admin", "unit_lead"];

/**
 * True when the actor's membership is not limited to a department or unit. `department_admin` and
 * `unit_lead` are the only roles that carry a scope; every other role keeps workspace-wide authority.
 * This is the same rule `apps/api/src/lib/scope.ts` applies against the database.
 */
export function hasWorkspaceWideScope(actor: ActorContext): boolean {
  return actor.tenantId !== null && !actor.roles.some((role) => SCOPED_ROLES.includes(role));
}

export function withImpliedRoles(roles: readonly Role[]): Role[] {
  const out = new Set<Role>(roles);
  for (const role of roles) for (const implied of IMPLIED_ROLES[role] ?? []) out.add(implied);
  return [...out];

}

export interface LegacyResponsibilitySnapshot {
  key: `legacy-role:${Role}`;
  legacyRole: Role;
  permissions: readonly Permission[];
  shadowOnly: true;
}

/**
 * Compatibility-only projection for parity analysis. It must not be used to authorize requests.
 */
export function legacyResponsibilitySnapshotsForRoles(roles: readonly Role[]): LegacyResponsibilitySnapshot[] {
  return withImpliedRoles(roles).map((legacyRole) => ({
    key: `legacy-role:${legacyRole}`,
    legacyRole,
    permissions: [...new Set(ROLE_PERMISSIONS[legacyRole] ?? [])],
    shadowOnly: true,
  }));
}

export interface PermissionBundleParity {
  matches: boolean;
  missingPermissions: string[];
  additionalPermissions: string[];
}

/**
 * Compares permission bundles only; this does not establish contextual or route-level parity.
 */
export function compareLegacyPermissionBundle(
  roles: readonly Role[],
  shadowPermissions: readonly string[],
): PermissionBundleParity {
  const legacyPermissions = new Set<string>(permissionsForRoles(withImpliedRoles(roles)));
  const shadowPermissionSet = new Set(shadowPermissions);
  const missingPermissions = [...legacyPermissions].filter((permission) => !shadowPermissionSet.has(permission)).sort();
  const additionalPermissions = [...shadowPermissionSet].filter((permission) => !legacyPermissions.has(permission)).sort();

  return {
    matches: missingPermissions.length === 0 && additionalPermissions.length === 0,
    missingPermissions,
    additionalPermissions,
  };
}

export interface ActorContext {
  userId: string;
  roles: Role[];
  tenantId: string | null;
  patientId: string | null;
  /** Unit id recorded on the actor's membership; null/absent means no unit scope. */
  unitId?: string | null;
  /** Department id recorded on the actor's membership; null/absent means no department scope. */
  departmentId?: string | null;
  mfaVerified: boolean;
  mfaEnrolled: boolean;
  platformRoles?: string[];
}

const clinicalRoles: Role[] = ["clinician", "nurse"];
const signRoles: Role[] = ["clinician"];
const adminRoles: Role[] = ["facility_admin"];
const wardRoles: Role[] = ["clinician", "nurse", "ward_manager"];
const diagnosticsRoles: Role[] = ["clinician", "nurse", "laboratory", "lab_validator", "radiology", "radiographer", "radiologist"];
const financeRoles: Role[] = ["finance", "facility_admin"];
const programmeRoles: Role[] = ["clinician", "nurse"];
const workforceRoles: Role[] = ["hr", "facility_admin"];
const clinicalReviewRoles: Role[] = ["clinician", "facility_admin"];
const recordsRoles: Role[] = ["records", "receptionist", "facility_admin"];
const housekeepingRoles: Role[] = ["housekeeping", "facility_admin"];
const porterRoles: Role[] = ["porter", "nurse", "facility_admin"];
const mortuaryRoles: Role[] = ["mortuary", "facility_admin"];
const technicalRoles: Role[] = ["cssd", "biomedical", "facility_admin"];

export function hasRole(actor: ActorContext, ...roles: Role[]): boolean {
  return roles.some((r) => actor.roles.includes(r));
}

/**
 * Membership-level boundary check. Workspace-wide roles pass; a scoped role must carry the exact
 * unit id. The authoritative check remains the database-backed actor scope, which also resolves a
 * unit to its parent department; this helper is for code paths that already hold a unit id.
 */
export function hasUnitAccess(actor: ActorContext, unitId: string): boolean {
  if (actor.tenantId === null) return false;
  if (hasWorkspaceWideScope(actor)) return true;
  return actor.unitId != null && actor.unitId === unitId;
}

export function hasDepartmentAccess(actor: ActorContext, departmentId: string): boolean {
  if (actor.tenantId === null) return false;
  if (hasWorkspaceWideScope(actor)) return true;
  return actor.departmentId != null && actor.departmentId === departmentId;
}

export function canReadClinical(actor: ActorContext): boolean {
  return hasRole(actor, ...clinicalRoles);
}

export function canWriteClinical(actor: ActorContext): boolean {
  return hasRole(actor, ...clinicalRoles);
}

export function canSignClinical(actor: ActorContext): boolean {
  return hasRole(actor, ...signRoles);
}

export function canManageTenant(actor: ActorContext): boolean {
  return hasRole(actor, ...adminRoles);
}

export function canReviewCredentials(actor: ActorContext): boolean {
  return actor.platformRoles?.includes("credential_reviewer") || hasRole(actor, "credential_reviewer");
}

export function assertUnitAccess(actor: ActorContext, unitId: string): void {
  if (!hasUnitAccess(actor, unitId)) throw new AuthzError("Unit access is not permitted for this role and tenant");
}

export function assertDepartmentAccess(actor: ActorContext, departmentId: string): void {
  if (!hasDepartmentAccess(actor, departmentId)) throw new AuthzError("Department access is not permitted for this role and tenant");
}

export function canAudit(actor: ActorContext): boolean {
  return hasRole(actor, "auditor", "facility_admin");
}

export function canManageWardCare(actor: ActorContext): boolean {
  return hasRole(actor, ...wardRoles);
}

export function canManageEmergencyCare(actor: ActorContext): boolean {
  return hasRole(actor, ...wardRoles);
}

export function canViewWardOperations(actor: ActorContext): boolean {
  return hasRole(actor, "clinician", "nurse", "facility_admin");
}

export function canManageDiagnostics(actor: ActorContext): boolean {
  return hasRole(actor, ...diagnosticsRoles);
}

export function canDispenseMedication(actor: ActorContext): boolean {
  return hasRole(actor, "pharmacist");
}

export function canAdministerMedication(actor: ActorContext): boolean {
  return hasRole(actor, "nurse", "clinician");
}

export function canManageFinance(actor: ActorContext): boolean {
  return hasRole(actor, ...financeRoles);
}

export function canManageProgrammes(actor: ActorContext): boolean {
  return hasRole(actor, ...programmeRoles);
}

export function canManagePublicHealth(actor: ActorContext): boolean {
  return hasRole(actor, "public_health", "facility_admin");
}

export function canManageWorkforce(actor: ActorContext): boolean {
  return hasRole(actor, ...workforceRoles);
}

export function canReviewPrivileges(actor: ActorContext): boolean {
  return hasRole(actor, ...clinicalReviewRoles);
}

export function canManageRecords(actor: ActorContext): boolean {
  return hasRole(actor, ...recordsRoles);
}

export function canManageHousekeeping(actor: ActorContext): boolean {
  return hasRole(actor, ...housekeepingRoles);
}

export function canManagePorters(actor: ActorContext): boolean {
  return hasRole(actor, ...porterRoles);
}

export function canManageMortuary(actor: ActorContext): boolean {
  return hasRole(actor, ...mortuaryRoles);
}

export function canManageTechnicalServices(actor: ActorContext): boolean {
  return hasRole(actor, ...technicalRoles);
}

export function canViewOperationalReports(actor: ActorContext): boolean {
  return hasRole(actor, "facility_admin", "finance", "quality", "auditor", "hr", "public_health");
}

export function canUseEmergencyOverride(actor: ActorContext): boolean {
  return hasRole(actor, "clinician", "nurse") && actor.mfaVerified && actor.mfaEnrolled;
}

export function assertClinicalRead(actor: ActorContext): void {
  if (!canReadClinical(actor)) throw new AuthzError("Clinical access is not permitted for this role");
}

export function assertClinicalWrite(actor: ActorContext): void {
  if (!canWriteClinical(actor)) throw new AuthzError("Clinical writing is not permitted for this role");
}

export function assertSign(actor: ActorContext): void {
  if (!canSignClinical(actor)) throw new AuthzError("Only clinicians may sign clinical notes");
}

export function assertMembershipAdmin(actor: ActorContext): void {
  if (!canManageTenant(actor)) throw new AuthzError("Facility administrator permission is required");
}

export function assertCredentialReviewer(actor: ActorContext): void {
  if (!canReviewCredentials(actor)) throw new AuthzError("Independent credential reviewer permission is required");
}

export function assertWardAccess(actor: ActorContext): void {
  if (!canManageWardCare(actor)) throw new AuthzError("Ward access is not permitted for this role");
}

export function assertEmergencyAccess(actor: ActorContext): void {
  if (!canManageEmergencyCare(actor)) throw new AuthzError("Emergency care access requires a clinical or nursing role");
}

export function assertWardView(actor: ActorContext): void {
  if (!canViewWardOperations(actor)) throw new AuthzError("Ward access is not permitted for this role");
}

export function assertDiagnostics(actor: ActorContext): void {
  if (!canManageDiagnostics(actor)) throw new AuthzError("Diagnostics access is not permitted for this role");
}

export function assertFinance(actor: ActorContext): void {
  if (!canManageFinance(actor)) throw new AuthzError("Finance access is not permitted for this role");
}

export function assertProgrammeAccess(actor: ActorContext): void {
  if (!canManageProgrammes(actor)) throw new AuthzError("Programme access is not permitted for this role");
}

export function assertPublicHealth(actor: ActorContext): void {
  if (!canManagePublicHealth(actor)) throw new AuthzError("Public-health reporting access is not permitted for this role");
}

export function assertWorkforceAccess(actor: ActorContext): void {
  if (!canManageWorkforce(actor)) throw new AuthzError("Workforce management permission is required");
}

export function assertPrivilegeReview(actor: ActorContext): void {
  if (!canReviewPrivileges(actor)) throw new AuthzError("Clinical privilege review permission is required");
}

export function assertRecordsAccess(actor: ActorContext): void {
  if (!canManageRecords(actor) && !canReadClinical(actor)) throw new AuthzError("Health-records access is not permitted for this role");
}

export function assertHousekeepingAccess(actor: ActorContext): void {
  if (!canManageHousekeeping(actor)) throw new AuthzError("Housekeeping permission is required");
}

export function assertPorterAccess(actor: ActorContext): void {
  if (!canManagePorters(actor)) throw new AuthzError("Portering permission is required");
}

export function assertMortuaryAccess(actor: ActorContext): void {
  if (!canManageMortuary(actor)) throw new AuthzError("Mortuary permission is required");
}

export function assertTechnicalServices(actor: ActorContext): void {
  if (!canManageTechnicalServices(actor)) throw new AuthzError("Technical-services permission is required");
}

export function assertOperationalReports(actor: ActorContext): void {
  if (!canViewOperationalReports(actor)) throw new AuthzError("Operational reporting access is not permitted for this role");
}

export function assertAuditAccess(actor: ActorContext): void {
  if (!canAudit(actor)) throw new AuthzError("Audit access is restricted");
}

export function canReceiveExchange(actor: ActorContext, recipientTenantId: string): boolean {
  return canReadClinical(actor) && actor.tenantId === recipientTenantId && actor.mfaVerified;
}

// ---------------------------------------------------------------- patient workflow and point of sale

/** Clinicians who may recommend services or procedures from a consultation. */
export const RECOMMENDING_ROLES: readonly Role[] = ["clinician", "specialist_clinician"];

/** Staff who work each department's queue: accept, start, complete or decline requests and record supplies. */
export const DEPARTMENT_QUEUE_ROLES: Readonly<Record<"laboratory" | "imaging" | "theatre" | "pharmacy" | "procedure" | "other", readonly Role[]>> = Object.freeze({
  laboratory: ["laboratory"],
  imaging: ["radiology"],
  theatre: ["theatre", "nurse"],
  pharmacy: ["pharmacist"],
  procedure: ["nurse", "clinician"],
  other: ["nurse", "clinician"],
});

/** Front desk: registers patients and visits and follows each visit's progress, without clinical detail. */
export const RECEPTION_ROLES: readonly Role[] = ["receptionist", "facility_admin"];

/** Cashiers: build bills from a visit, take cash and mobile money, issue receipts. */
export const CASHIER_ROLES: readonly Role[] = ["finance", "facility_admin"];

/** Price-list maintenance (write) roles. Read-only and billing roles are deliberately absent. */
export const PRICE_LIST_ROLES: readonly Role[] = [
  "finance",
  "facility_admin",
  "global_system_administrator",
  "global_price_manager",
  "country_price_administrator",
  "facility_finance_manager",
];

/** Roles that may read price lists and published tariffs but never change them. */
export const PRICE_LIST_READ_ROLES: readonly Role[] = [
  ...PRICE_LIST_ROLES,
  "billing_officer",
  "facility_view_only",
  "auditor",
];

export type QueueDepartment = keyof typeof DEPARTMENT_QUEUE_ROLES;

export function canRecommend(actor: ActorContext): boolean {
  return hasRole(actor, ...RECOMMENDING_ROLES);
}

export function canWorkQueue(actor: ActorContext, department: QueueDepartment): boolean {
  return hasRole(actor, ...DEPARTMENT_QUEUE_ROLES[department]);
}

/** Departments whose queue this actor works. */
export function queueDepartmentsFor(actor: ActorContext): QueueDepartment[] {
  return (Object.keys(DEPARTMENT_QUEUE_ROLES) as QueueDepartment[]).filter((department) => canWorkQueue(actor, department));
}

/** Clinical instructions on a request are shown to clinicians and to the department doing the work. */
export function canReadRequestInstructions(actor: ActorContext, department: QueueDepartment): boolean {
  return canRecommend(actor) || canReadClinical(actor) || canWorkQueue(actor, department);
}

export function canTakePayments(actor: ActorContext): boolean {
  return hasRole(actor, ...CASHIER_ROLES);
}

export function assertCashier(actor: ActorContext): void {
  if (!canTakePayments(actor)) throw new AuthzError("The finance (cashier) role is required to bill or take payments");
}

export function assertPriceListManager(actor: ActorContext): void {
  if (!hasRole(actor, ...PRICE_LIST_ROLES)) throw new AuthzError("Price list management requires a finance, facility administration or price administration role");
}

export class AuthzError extends Error {
  readonly status = 403;
  readonly code = "forbidden";
}

export * from "./permissions.js";
export * from "./responsibilities.js";
export * from "./legacy-role-responsibilities.js";
export * from "./responsibility-shadow.js";
export { authorize, assertAuthorized, POLICY_VERSION, PolicyDeniedError } from "./policy.js";
export type {
  PolicyActor,
  ResourceContext,
  ResourceKind,
  PolicyDecision,
  PolicyReason,
} from "./policy.js";

export {
  AUTHZ_CONTRACT_VERSION,
  ADMINISTRATIVE_DELEGATION_BOUNDARIES,
  LEGACY_CHECK_MAPPINGS,
  isKnownPermission,
  normalizeRolesForCompatibility,
} from "./contract.js";
export type { ActionDefinition, ActionVerb, DelegationBoundary, LegacyRoleCheckMapping, ResourceDomain } from "./contract.js";

export {
  AUTHORIZATION_MATRIX,
  AUTHORIZATION_MATRIX_VERSION,
  NON_PERMISSION_ENDPOINTS,
  MatrixDeniedError,
  assertMatrixAuthorized,
  decideAction,
  getMatrixEntry,
  isKnownMatrixAction,
  isKnownMatrixPermission,
  matrixDualAuthorizationCandidates,
  matrixEntriesForDomain,
  matrixEntriesForPermission,
  matrixEntriesForRouteFile,
  matrixUnresolvedActions,
  resolveRouteBinding,
  canonicalRoutePath,
} from "./matrix.js";
export type {
  AuthorizationScope,
  MatrixDecision,
  MatrixEnforcement,
  MatrixEntry,
  MatrixRequirement,
  MatrixStatus,
  NonPermissionEndpoint,
  RouteBinding,
} from "./matrix.js";
export * from "./command.js";

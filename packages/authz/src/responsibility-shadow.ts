import { permissionsForRoles, type Permission } from "./permissions.js";
import { isKnownPermission } from "./contract.js";
import { LEGACY_ROLE_RESPONSIBILITY_MAP } from "./legacy-role-responsibilities.js";
import { RESPONSIBILITY_CODES, type ResponsibilityCode } from "./responsibilities.js";
import { ROLES, withImpliedRoles, type Role } from "./index.js";

export const RESPONSIBILITY_SHADOW_VERSION = 1 as const;

export interface ResponsibilityShadowSnapshot {
  roles: Role[];
  responsibilityCodes: ResponsibilityCode[];
  responsibilityPermissions: Permission[];
  compatibilityPermissions: Permission[];
  permissions: Permission[];
  missingPermissions: Permission[];
  additionalPermissions: Permission[];
  matchesLegacyBundle: boolean;
  shadowOnly: true;
}

function sortedPermissions(values: Iterable<Permission>): Permission[] {
  return [...new Set(values)].sort();
}

/**
 * A candidate responsibility receives only permissions common to every legacy role
 * currently mapped to it. Role-specific permissions remain in the compatibility set.
 * This is a conservative parity projection, not an approved permission taxonomy.
 */
export function responsibilityPermissionCandidates(): Readonly<Record<ResponsibilityCode, readonly Permission[]>> {
  const candidates = {} as Record<ResponsibilityCode, readonly Permission[]>;
  for (const code of RESPONSIBILITY_CODES) {
    const mappedRoles = ROLES.filter((role) => {
      const entry = LEGACY_ROLE_RESPONSIBILITY_MAP[role];
      return entry.kind === "candidate" && entry.responsibilityCodes.includes(code);
    });
    const [firstRole, ...remainingRoles] = mappedRoles;
    const shared = new Set(firstRole ? permissionsForRoles(effectiveRoles([firstRole])) : []);

    for (const role of remainingRoles) {
      const rolePermissions = permissionsForRoles(effectiveRoles([role]));
      for (const permission of shared) {
        if (!rolePermissions.has(permission)) shared.delete(permission);
      }
    }

    candidates[code] = sortedPermissions(shared);
  }
  return Object.freeze(candidates);
}

export function responsibilityShadowForRoles(roles: readonly Role[]): ResponsibilityShadowSnapshot {
  const resolvedRoles = effectiveRoles(roles);
  const responsibilityCodes = [...new Set(resolvedRoles.flatMap((role) => {
    const entry = LEGACY_ROLE_RESPONSIBILITY_MAP[role];
    return entry.kind === "candidate" ? [...entry.responsibilityCodes] : [];
  }))].sort();
  const legacyPermissions = permissionsForRoles(resolvedRoles);
  const permissionCandidates = responsibilityPermissionCandidates();
  const responsibilityPermissions = new Set<Permission>(
    responsibilityCodes.flatMap((code) => [...permissionCandidates[code]]),
  );
  const compatibilityPermissions = new Set<Permission>(
    [...legacyPermissions].filter((permission) => !responsibilityPermissions.has(permission)),
  );
  const composed = new Set<Permission>([...responsibilityPermissions, ...compatibilityPermissions]);
  const missingPermissions = sortedPermissions([...legacyPermissions].filter((permission) => !composed.has(permission)));
  const additionalPermissions = sortedPermissions([...composed].filter((permission) => !legacyPermissions.has(permission)));

  return {
    roles: resolvedRoles,
    responsibilityCodes,
    responsibilityPermissions: sortedPermissions(responsibilityPermissions),
    compatibilityPermissions: sortedPermissions(compatibilityPermissions),
    permissions: sortedPermissions(composed),
    missingPermissions,
    additionalPermissions,
    matchesLegacyBundle: missingPermissions.length === 0 && additionalPermissions.length === 0,
    shadowOnly: true,
  };
}

export interface PermissionGrantComposition {
  baseline: readonly string[];
  allows?: readonly string[];
  denies?: readonly string[];
  ceiling: readonly string[];
}

export interface PermissionGrantCompositionResult {
  permissions: string[];
  ignoredUnknown: string[];
  denied: string[];
  exceedsCeiling: string[];
}

export interface PersistedResponsibilityCandidate {
  responsibilityCode: string;
  status: string;
  sourceKind: string;
  scopeDepartmentId?: string | null;
  scopeUnitId?: string | null;
  startsAt: Date | string;
  expiresAt: Date | string | null;
}

export interface PersistedPermissionGrantCandidate {
  permissionCode: string;
  effect: string;
  status: string;
  scopeDepartmentId?: string | null;
  scopeUnitId?: string | null;
  startsAt: Date | string;
  expiresAt: Date | string | null;
}

export interface ShadowScopeViolation {
  source: "responsibility" | "permission_grant";
  code: string;
  scopeDepartmentId: string | null;
  scopeUnitId: string | null;
}

/**
 * The department/unit context a request is evaluated in. `null` everywhere means "no resource
 * context": only unscoped assignments and grants apply, so a scoped responsibility can never
 * silently widen an actor's capabilities outside the department or unit it was posted for.
 */
export interface ResponsibilityEvaluationContext {
  departmentId: string | null;
  unitId: string | null;
}

export const GLOBAL_RESPONSIBILITY_CONTEXT: ResponsibilityEvaluationContext = Object.freeze({
  departmentId: null,
  unitId: null,
});

export interface PersistedResponsibilityShadowResult {
  shadowOnly: true;
  legacyPermissions: Permission[];
  permissions: string[];
  expectedResponsibilities: ResponsibilityCode[];
  persistedLegacyResponsibilities: ResponsibilityCode[];
  missingResponsibilities: ResponsibilityCode[];
  additionalResponsibilities: ResponsibilityCode[];
  missingPermissions: Permission[];
  additionalPermissions: string[];
  ignoredUnknown: string[];
  denied: string[];
  exceedsCeiling: string[];
  scopedGrantEffects: Array<{
    permissionCode: string;
    effect: "allow" | "deny";
    scopeDepartmentId: string | null;
    scopeUnitId: string | null;
    appliesToContext: boolean;
  }>;
  /** Active assignments whose department/unit scope does not cover the evaluation context. */
  contextExcludedResponsibilities: ShadowScopeViolation[];
  /** The context this projection was evaluated in. */
  context: ResponsibilityEvaluationContext;
  scopeViolations: ShadowScopeViolation[];
  matchesLegacyBundle: boolean;
}

/**
 * Composes shadow grants with deny precedence and an explicit allow ceiling.
 * Unknown grant strings and allows outside the ceiling are excluded.
 */
export function composeShadowPermissionGrants(input: PermissionGrantComposition): PermissionGrantCompositionResult {
  const ceiling = new Set(input.ceiling);
  const denied = new Set(input.denies ?? []);
  const unknown = new Set<string>();
  const exceedsCeiling = new Set<string>();
  const permissions = new Set<string>();

  for (const permission of input.baseline) {
    if (isKnownPermission(permission)) permissions.add(permission);
    else unknown.add(permission);
  }
  for (const permission of input.allows ?? []) {
    if (!isKnownPermission(permission)) {
      unknown.add(permission);
    } else if (!ceiling.has(permission)) {
      exceedsCeiling.add(permission);
    } else {
      permissions.add(permission);
    }
  }
  for (const permission of input.denies ?? []) {
    if (!isKnownPermission(permission)) unknown.add(permission);
    permissions.delete(permission);
  }

  return {
    permissions: [...permissions].sort(),
    ignoredUnknown: [...unknown].sort(),
    denied: [...denied].filter(isKnownPermission).sort(),
    exceedsCeiling: [...exceedsCeiling].sort(),
  };
}

export function composePersistedResponsibilityShadow(
  roles: readonly Role[],
  assignments: readonly PersistedResponsibilityCandidate[],
  grants: readonly PersistedPermissionGrantCandidate[],
  now = new Date(),
  membershipScope: { departmentId: string | null; unitId: string | null } = { departmentId: null, unitId: null },
  context: ResponsibilityEvaluationContext = GLOBAL_RESPONSIBILITY_CONTEXT,
): PersistedResponsibilityShadowResult {
  const projection = responsibilityShadowForRoles(roles);
  const activeAssignments = assignments.filter((assignment) =>
    (assignment.status === "shadow" || assignment.status === "approved")
    && isActiveAt(assignment.startsAt, assignment.expiresAt, now));
  const activeGrants = grants.filter((grant) =>
    grant.status === "approved" && isActiveAt(grant.startsAt, grant.expiresAt, now));
  const scopeViolations: ShadowScopeViolation[] = [
    ...activeAssignments
      .filter((assignment) => assignment.sourceKind === "manual" && !isWithinMembershipScope(membershipScope, assignment))
      .map((assignment) => ({
        source: "responsibility" as const,
        code: assignment.responsibilityCode,
        scopeDepartmentId: assignment.scopeDepartmentId ?? null,
        scopeUnitId: assignment.scopeUnitId ?? null,
      })),
    ...activeGrants
      .filter((grant) => !isWithinMembershipScope(membershipScope, grant))
      .map((grant) => ({
        source: "permission_grant" as const,
        code: grant.permissionCode,
        scopeDepartmentId: grant.scopeDepartmentId ?? null,
        scopeUnitId: grant.scopeUnitId ?? null,
      })),
  ];
  const violationKeys = new Set(scopeViolations.map(scopeViolationKey));
  const persistedLegacyResponsibilities = uniqueResponsibilityCodes(activeAssignments
    .filter((assignment) => assignment.sourceKind === "legacy_membership" || assignment.sourceKind === "legacy_role_grant")
    .map((assignment) => assignment.responsibilityCode));
  const expectedResponsibilities = projection.responsibilityCodes;
  const expected = new Set(expectedResponsibilities);
  const persisted = new Set(persistedLegacyResponsibilities);
  const missingResponsibilities = expectedResponsibilities.filter((code) => !persisted.has(code));
  const additionalResponsibilities = persistedLegacyResponsibilities.filter((code) => !expected.has(code));
  const permissionCandidates = responsibilityPermissionCandidates();
  const applicableAssignments: PersistedResponsibilityCandidate[] = [];
  const contextExcludedResponsibilities: ShadowScopeViolation[] = [];
  for (const assignment of activeAssignments) {
    const violation = {
      source: "responsibility" as const,
      code: assignment.responsibilityCode,
      scopeDepartmentId: assignment.scopeDepartmentId ?? null,
      scopeUnitId: assignment.scopeUnitId ?? null,
    };
    if (assignment.sourceKind === "manual" && violationKeys.has(scopeViolationKey(violation))) continue;
    if (!scopeCoversContext(violation, context)) {
      contextExcludedResponsibilities.push(violation);
      continue;
    }
    applicableAssignments.push(assignment);
  }
  const responsibilityPermissions = applicableAssignments.flatMap((assignment) => {
    const code = RESPONSIBILITY_CODES.find((candidate) => candidate === assignment.responsibilityCode);
    return code ? [...permissionCandidates[code]] : [];
  });
  const grantApplies = (grant: PersistedPermissionGrantCandidate): boolean => scopeCoversContext({
    scopeDepartmentId: grant.scopeDepartmentId ?? null,
    scopeUnitId: grant.scopeUnitId ?? null,
  }, context);
  const inScopeGrants = activeGrants.filter((grant) => !violationKeys.has(scopeViolationKey({
    source: "permission_grant",
    code: grant.permissionCode,
    scopeDepartmentId: grant.scopeDepartmentId ?? null,
    scopeUnitId: grant.scopeUnitId ?? null,
  })));
  const applicableGrants = inScopeGrants.filter(grantApplies);
  const composition = composeShadowPermissionGrants({
    baseline: projection.compatibilityPermissions,
    allows: [
      ...responsibilityPermissions,
      ...applicableGrants.filter((grant) => grant.effect === "allow").map((grant) => grant.permissionCode),
    ],
    denies: applicableGrants.filter((grant) => grant.effect === "deny").map((grant) => grant.permissionCode),
    ceiling: projection.permissions,
  });
  const legacy = new Set<string>(projection.permissions);
  const composed = new Set(composition.permissions);
  const missingPermissions = projection.permissions.filter((permission) => !composed.has(permission));
  const additionalPermissions = composition.permissions.filter((permission) => !legacy.has(permission));

  return {
    shadowOnly: true,
    legacyPermissions: projection.permissions,
    permissions: composition.permissions,
    expectedResponsibilities,
    persistedLegacyResponsibilities,
    missingResponsibilities,
    additionalResponsibilities,
    missingPermissions,
    additionalPermissions,
    ignoredUnknown: composition.ignoredUnknown,
    denied: composition.denied,
    exceedsCeiling: composition.exceedsCeiling,
    scopedGrantEffects: inScopeGrants
      .filter((grant) => grant.scopeDepartmentId || grant.scopeUnitId)
      .map((grant) => ({
        permissionCode: grant.permissionCode,
        effect: grant.effect === "deny" ? "deny" as const : "allow" as const,
        scopeDepartmentId: grant.scopeDepartmentId ?? null,
        scopeUnitId: grant.scopeUnitId ?? null,
        appliesToContext: grantApplies(grant),
      })),
    contextExcludedResponsibilities,
    context,
    scopeViolations,
    matchesLegacyBundle: missingPermissions.length === 0 && additionalPermissions.length === 0,
  };
}

/**
 * A scoped responsibility or grant only applies while the actor acts inside that department/unit.
 * Unscoped records apply everywhere. A unit-scoped record needs an explicit unit context, so
 * department-wide work never inherits unit-specific capability.
 */
function scopeCoversContext(
  record: { scopeDepartmentId: string | null; scopeUnitId: string | null },
  context: ResponsibilityEvaluationContext,
): boolean {
  if (!record.scopeDepartmentId && !record.scopeUnitId) return true;
  if (record.scopeUnitId) {
    return context.unitId === record.scopeUnitId
      && (!record.scopeDepartmentId || context.departmentId === record.scopeDepartmentId);
  }
  return context.departmentId === record.scopeDepartmentId;
}

function scopeViolationKey(violation: ShadowScopeViolation): string {
  return `${violation.source}:${violation.code}:${violation.scopeDepartmentId ?? ""}:${violation.scopeUnitId ?? ""}`;
}

function isWithinMembershipScope(
  membership: { departmentId: string | null; unitId: string | null },
  grant: { scopeDepartmentId?: string | null; scopeUnitId?: string | null },
): boolean {
  if (!membership.departmentId && !membership.unitId) return true;
  const grantDepartmentId = grant.scopeDepartmentId ?? null;
  const grantUnitId = grant.scopeUnitId ?? null;
  if (!grantDepartmentId && !grantUnitId) return false;
  if (membership.unitId) {
    return grantUnitId === membership.unitId
      && (!grantDepartmentId || grantDepartmentId === membership.departmentId);
  }
  return grantDepartmentId === membership.departmentId;
}

function uniqueResponsibilityCodes(values: readonly string[]): ResponsibilityCode[] {
  return [...new Set(values)]
    .filter((value): value is ResponsibilityCode =>
      RESPONSIBILITY_CODES.some((candidate) => candidate === value))
    .sort();
}

function isActiveAt(startsAt: Date | string, expiresAt: Date | string | null, now: Date): boolean {
  const starts = startsAt instanceof Date ? startsAt.getTime() : Date.parse(startsAt);
  const expires = expiresAt === null ? null : expiresAt instanceof Date ? expiresAt.getTime() : Date.parse(expiresAt);
  return Number.isFinite(starts)
    && starts <= now.getTime()
    && (expires === null || (Number.isFinite(expires) && expires > now.getTime()));
}

function effectiveRoles(roles: readonly Role[]): Role[] {
  return withImpliedRoles(roles);
}

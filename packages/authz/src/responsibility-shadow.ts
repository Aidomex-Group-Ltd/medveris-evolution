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

function effectiveRoles(roles: readonly Role[]): Role[] {
  return withImpliedRoles(roles);
}

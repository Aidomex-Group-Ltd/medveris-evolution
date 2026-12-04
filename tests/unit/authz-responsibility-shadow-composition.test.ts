import { describe, expect, it } from "vitest";
import {
  ROLES,
  compareLegacyPermissionBundle,
  composePersistedResponsibilityShadow,
  composeShadowPermissionGrants,
  responsibilityShadowForRoles,
} from "@medveris/authz";

describe("responsibility shadow composition", () => {
  it("preserves every legacy role bundle without adding permissions", () => {
    for (const role of ROLES) {
      const snapshot = responsibilityShadowForRoles([role]);
      expect(snapshot.shadowOnly, role).toBe(true);
      expect(snapshot.matchesLegacyBundle, role).toBe(true);
      expect(snapshot.missingPermissions, role).toEqual([]);
      expect(snapshot.additionalPermissions, role).toEqual([]);
      expect(compareLegacyPermissionBundle([role], snapshot.permissions).matches, role).toBe(true);
    }
  });

  it("preserves the union of multi-role bundles and inherited roles", () => {
    for (const roles of [["nurse", "radiologist"], ["owner", "finance"], ["radiographer", "radiology"]] as const) {
      const snapshot = responsibilityShadowForRoles(roles);
      expect(snapshot.matchesLegacyBundle, roles.join(",")).toBe(true);
      expect(snapshot.missingPermissions, roles.join(",")).toEqual([]);
      expect(snapshot.additionalPermissions, roles.join(",")).toEqual([]);
    }
  });

  it("keeps unmapped legacy permission bundles in the compatibility set", () => {
    const finance = responsibilityShadowForRoles(["finance"]);
    expect(finance.responsibilityCodes).toEqual([]);
    expect(finance.responsibilityPermissions).toEqual([]);
    expect(finance.compatibilityPermissions.length).toBeGreaterThan(0);
    expect(finance.permissions).toEqual(finance.compatibilityPermissions);
  });

  it("applies deny precedence and rejects unknown or over-ceiling grants", () => {
    const result = composeShadowPermissionGrants({
      baseline: ["patient.lookup.exact"],
      allows: ["patient.register", "clinical.note.sign", "unknown.permission"],
      denies: ["patient.lookup.exact"],
      ceiling: ["patient.register"],
    });

    expect(result).toEqual({
      permissions: ["patient.register"],
      ignoredUnknown: ["unknown.permission"],
      denied: ["patient.lookup.exact"],
      exceedsCeiling: ["clinical.note.sign"],
    });
  });

  it("reconciles persisted legacy assignments and preserves exact permission parity", () => {
    const now = new Date("2026-03-01T00:00:00.000Z");
    for (const role of ROLES) {
      const expectedCodes = responsibilityShadowForRoles([role]).responsibilityCodes;
      const assignments = expectedCodes.map((responsibilityCode) => ({
        responsibilityCode,
        status: "shadow",
        sourceKind: "legacy_membership",
        startsAt: "2026-02-01T00:00:00.000Z",
        expiresAt: null,
      }));
      const roleResult = composePersistedResponsibilityShadow([role], assignments, [], now);
      expect(roleResult.matchesLegacyBundle, role).toBe(true);
      expect(roleResult.missingResponsibilities, role).toEqual([]);
      expect(roleResult.missingPermissions, role).toEqual([]);
    }

    const result = composePersistedResponsibilityShadow(
      ["nurse"],
      [{
        responsibilityCode: "nursing",
        status: "shadow",
        sourceKind: "legacy_membership",
        startsAt: "2026-02-01T00:00:00.000Z",
        expiresAt: null,
      }],
      [],
      now,
    );

    expect(result.shadowOnly).toBe(true);
    expect(result.matchesLegacyBundle).toBe(true);
    expect(result.permissions).toEqual(result.legacyPermissions);
    expect(result.missingResponsibilities).toEqual([]);
    expect(result.missingPermissions).toEqual([]);
  });

  it("reports missing or expired assignments and applies approved denies without changing legacy authority", () => {
    const now = new Date("2026-03-01T00:00:00.000Z");
    const result = composePersistedResponsibilityShadow(
      ["nurse"],
      [{
        responsibilityCode: "nursing",
        status: "expired",
        sourceKind: "legacy_membership",
        startsAt: "2026-02-01T00:00:00.000Z",
        expiresAt: "2026-02-28T00:00:00.000Z",
      }],
      [{
        permissionCode: "clinical.record.read_authorized",
        effect: "deny",
        status: "approved",
        startsAt: "2026-02-01T00:00:00.000Z",
        expiresAt: null,
      }],
      now,
    );

    expect(result.missingResponsibilities).toEqual(["nursing"]);
    expect(result.denied).toEqual(["clinical.record.read_authorized"]);
    expect(result.permissions).not.toContain("clinical.record.read_authorized");
    expect(result.legacyPermissions).toContain("clinical.record.read_authorized");
    expect(result.matchesLegacyBundle).toBe(false);
  });

  it("ignores future grants and keeps responsibility additions inside the legacy permission ceiling", () => {
    const now = new Date("2026-03-01T00:00:00.000Z");
    const result = composePersistedResponsibilityShadow(
      ["nurse"],
      [{
        responsibilityCode: "radiology_reporting",
        status: "approved",
        sourceKind: "manual",
        startsAt: "2026-02-01T00:00:00.000Z",
        expiresAt: null,
      }],
      [{
        permissionCode: "clinical.note.sign",
        effect: "allow",
        status: "approved",
        startsAt: "2026-04-01T00:00:00.000Z",
        expiresAt: null,
      }],
      now,
    );

    expect(result.exceedsCeiling).toEqual(expect.arrayContaining(["radiology.report.sign"]));
    expect(result.permissions.every((permission) => new Set<string>(result.legacyPermissions).has(permission))).toBe(true);
    expect(result.permissions).not.toContain("clinical.note.sign");
  });

  it("keeps scoped effects separate and excludes grants outside the membership scope", () => {
    const now = new Date("2026-03-01T00:00:00.000Z");
    const result = composePersistedResponsibilityShadow(
      ["nurse"],
      [
        {
          responsibilityCode: "nursing",
          status: "shadow",
          sourceKind: "legacy_membership",
          startsAt: "2026-02-01T00:00:00.000Z",
          expiresAt: null,
        },
        {
          responsibilityCode: "radiology_reporting",
          status: "approved",
          sourceKind: "manual",
          scopeDepartmentId: "department-b",
          scopeUnitId: null,
          startsAt: "2026-02-01T00:00:00.000Z",
          expiresAt: null,
        },
      ],
      [
        {
          permissionCode: "clinical.record.read_authorized",
          effect: "deny",
          status: "approved",
          scopeDepartmentId: "department-a",
          scopeUnitId: null,
          startsAt: "2026-02-01T00:00:00.000Z",
          expiresAt: null,
        },
        {
          permissionCode: "clinical.record.read_authorized",
          effect: "deny",
          status: "approved",
          scopeDepartmentId: "department-b",
          scopeUnitId: null,
          startsAt: "2026-02-01T00:00:00.000Z",
          expiresAt: null,
        },
      ],
      now,
      { departmentId: "department-a", unitId: null },
      { departmentId: "department-a", unitId: null },
    );

    expect(result.scopeViolations).toEqual([
      {
        source: "responsibility",
        code: "radiology_reporting",
        scopeDepartmentId: "department-b",
        scopeUnitId: null,
      },
      {
        source: "permission_grant",
        code: "clinical.record.read_authorized",
        scopeDepartmentId: "department-b",
        scopeUnitId: null,
      },
    ]);
    expect(result.scopedGrantEffects).toEqual([{
      permissionCode: "clinical.record.read_authorized",
      effect: "deny",
      scopeDepartmentId: "department-a",
      scopeUnitId: null,
      appliesToContext: true,
    }]);
    expect(result.denied).toEqual(["clinical.record.read_authorized"]);
    expect(result.permissions).not.toContain("clinical.record.read_authorized");
    expect(result.matchesLegacyBundle).toBe(false);
  });
});

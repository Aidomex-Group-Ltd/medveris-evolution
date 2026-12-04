import { describe, expect, it } from "vitest";
import {
  composePersistedResponsibilityShadow,
  responsibilityShadowForRoles,
  type PersistedPermissionGrantCandidate,
  type PersistedResponsibilityCandidate,
  type ResponsibilityEvaluationContext,
} from "@medveris/authz";

/**
 * RBAC-REV-03 contextual actor/resource parity.
 *
 * The legacy role bundle is the authoritative baseline. A shadow responsibility or permission
 * grant contributes only while the actor is working inside the department or unit the record was
 * scoped to; an unscoped record applies everywhere. These are hand-written expectations, so a
 * change in the composition semantics fails this matrix instead of silently redefining parity.
 */

const NOW = new Date("2026-12-04T00:00:00.000Z");
const DEPARTMENT_A = "department-a";
const DEPARTMENT_B = "department-b";
const UNIT_A1 = "unit-a1";
const MEMBERSHIP_SCOPE = { departmentId: DEPARTMENT_A, unitId: null };

const ASSIGNMENTS: PersistedResponsibilityCandidate[] = [
  {
    responsibilityCode: "nursing",
    status: "shadow",
    sourceKind: "legacy_membership",
    startsAt: "2026-11-01T00:00:00.000Z",
    expiresAt: null,
  },
  {
    responsibilityCode: "facility_operations",
    status: "approved",
    sourceKind: "manual",
    scopeDepartmentId: DEPARTMENT_A,
    scopeUnitId: null,
    startsAt: "2026-11-01T00:00:00.000Z",
    expiresAt: null,
  },
  {
    responsibilityCode: "privacy_review",
    status: "approved",
    sourceKind: "manual",
    scopeDepartmentId: DEPARTMENT_A,
    scopeUnitId: UNIT_A1,
    startsAt: "2026-11-01T00:00:00.000Z",
    expiresAt: null,
  },
];

const GRANTS: PersistedPermissionGrantCandidate[] = [
  {
    permissionCode: "clinical.record.read_authorized",
    effect: "deny",
    status: "approved",
    scopeDepartmentId: DEPARTMENT_A,
    scopeUnitId: null,
    startsAt: "2026-11-01T00:00:00.000Z",
    expiresAt: null,
  },
];

function evaluate(context: ResponsibilityEvaluationContext) {
  return composePersistedResponsibilityShadow(["nurse"], ASSIGNMENTS, GRANTS, NOW, MEMBERSHIP_SCOPE, context);
}

describe("contextual actor/resource parity", () => {
  it("never changes the authoritative legacy bundle and explains every difference", () => {
    const legacy = responsibilityShadowForRoles(["nurse"]);

    const noContext = evaluate({ departmentId: null, unitId: null });
    expect(noContext.legacyPermissions).toEqual(legacy.permissions);
    expect(noContext.permissions).toEqual(legacy.permissions);
    expect(noContext.denied).toEqual([]);
    // Department- and unit-scoped records are reported, not applied, outside their scope.
    expect(noContext.contextExcludedResponsibilities.map((row) => row.code).sort()).toEqual([
      "facility_operations",
      "privacy_review",
    ]);
    expect(noContext.contextExcludedResponsibilities.map((row) => row.scopeDepartmentId))
      .toEqual([DEPARTMENT_A, DEPARTMENT_A]);

    const otherDepartment = evaluate({ departmentId: DEPARTMENT_B, unitId: null });
    expect(otherDepartment.denied).toEqual([]);
    expect(otherDepartment.permissions).toEqual(legacy.permissions);
    expect(otherDepartment.contextExcludedResponsibilities).toHaveLength(2);

    const ownDepartment = evaluate({ departmentId: DEPARTMENT_A, unitId: null });
    // The department-scoped deny applies, the unit-scoped records stay out of department-wide work.
    expect(ownDepartment.denied).toEqual(["clinical.record.read_authorized"]);
    expect(ownDepartment.permissions).not.toContain("clinical.record.read_authorized");
    expect(ownDepartment.contextExcludedResponsibilities).toEqual([{
      source: "responsibility",
      code: "privacy_review",
      scopeDepartmentId: DEPARTMENT_A,
      scopeUnitId: UNIT_A1,
    }]);

    const ownUnit = evaluate({ departmentId: DEPARTMENT_A, unitId: UNIT_A1 });
    expect(ownUnit.denied).toEqual(["clinical.record.read_authorized"]);
    expect(ownUnit.contextExcludedResponsibilities).toEqual([]);
  });

  it("keeps every in-scope difference inside the documented responsibility or grant that caused it", () => {
    const legacy = responsibilityShadowForRoles(["nurse"]);
    const contexts: Array<[string, ResponsibilityEvaluationContext]> = [
      ["global", { departmentId: null, unitId: null }],
      ["own-department", { departmentId: DEPARTMENT_A, unitId: null }],
      ["own-unit", { departmentId: DEPARTMENT_A, unitId: UNIT_A1 }],
      ["foreign-department", { departmentId: DEPARTMENT_B, unitId: null }],
    ];

    for (const [label, context] of contexts) {
      const result = evaluate(context);
      // Every permission the composition drops must be explained by a deny that applies here…
      for (const permission of result.missingPermissions) {
        expect(result.denied, `${label}:${permission}`).toContain(permission);
      }
      // …and every permission it adds must be explained by a responsibility clipped to the ceiling.
      for (const permission of result.additionalPermissions) {
        expect(result.exceedsCeiling, `${label}:${permission}`).toContain(permission);
      }
      for (const permission of result.permissions) {
        expect(
          legacy.permissions.includes(permission as never) || result.additionalPermissions.includes(permission as never),
          `${label}:${permission}`,
        ).toBe(true);
      }
      expect(result.scopeViolations, label).toEqual([]);
    }
  });

  it("keeps records outside the actor's membership scope out of every context", () => {
    const foreignResponsibility: PersistedResponsibilityCandidate = {
      responsibilityCode: "facility_governance",
      status: "approved",
      sourceKind: "manual",
      scopeDepartmentId: DEPARTMENT_B,
      scopeUnitId: null,
      startsAt: "2026-11-01T00:00:00.000Z",
      expiresAt: null,
    };
    const result = composePersistedResponsibilityShadow(
      ["nurse"],
      [...ASSIGNMENTS, foreignResponsibility],
      GRANTS,
      NOW,
      MEMBERSHIP_SCOPE,
      { departmentId: DEPARTMENT_B, unitId: null },
    );

    expect(result.scopeViolations).toContainEqual({
      source: "responsibility",
      code: "facility_governance",
      scopeDepartmentId: DEPARTMENT_B,
      scopeUnitId: null,
    });
    expect(result.contextExcludedResponsibilities.map((row) => row.code)).not.toContain("facility_governance");
    expect(result.denied).toEqual([]);
  });
});

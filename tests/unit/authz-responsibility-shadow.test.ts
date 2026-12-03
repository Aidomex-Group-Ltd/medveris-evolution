import { describe, expect, it } from "vitest";
import {
  ROLES,
  compareLegacyPermissionBundle,
  legacyResponsibilitySnapshotsForRoles,
  permissionsForRoles,
  withImpliedRoles,
} from "@medveris/authz";

describe("legacy responsibility shadow projection", () => {
  it("maps every existing role without changing its effective permission bundle", () => {
    const snapshots = legacyResponsibilitySnapshotsForRoles(ROLES);

    expect(snapshots.map((snapshot) => snapshot.legacyRole)).toEqual([...ROLES]);
    expect(new Set(snapshots.map((snapshot) => snapshot.key)).size).toBe(ROLES.length);
    expect(snapshots.every((snapshot) => snapshot.shadowOnly)).toBe(true);

    for (const role of ROLES) {
      const projectedPermissions = new Set(
        legacyResponsibilitySnapshotsForRoles([role]).flatMap((snapshot) => snapshot.permissions),
      );
      const currentPermissions = permissionsForRoles(withImpliedRoles([role]));

      expect([...projectedPermissions].sort(), role).toEqual([...currentPermissions].sort());
    }
  });

  it("deduplicates explicit and implied roles in a stable snapshot", () => {
    const snapshots = legacyResponsibilitySnapshotsForRoles(["radiologist", "radiology", "radiologist"]);

    expect(snapshots.map((snapshot) => snapshot.legacyRole)).toEqual(["radiologist", "radiology"]);
  });

  it("reports parity when shadow permissions exactly match legacy bundles", () => {
    const roles = ["owner"] as const;
    const shadowPermissions = legacyResponsibilitySnapshotsForRoles(roles)
      .flatMap((snapshot) => snapshot.permissions);

    expect(compareLegacyPermissionBundle(roles, shadowPermissions)).toEqual({
      matches: true,
      missingPermissions: [],
      additionalPermissions: [],
    });
  });

  it("reports missing and additional permissions without treating unknown permissions as valid", () => {
    const roles = ["receptionist"] as const;
    const legacyPermissions = [...permissionsForRoles(withImpliedRoles(roles))];
    const missingPermission = legacyPermissions[0]!;
    const report = compareLegacyPermissionBundle(
      roles,
      [...legacyPermissions.filter((permission) => permission !== missingPermission), "not.a.permission"],
    );

    expect(report.matches).toBe(false);
    expect(report.missingPermissions).toEqual([missingPermission]);
    expect(report.additionalPermissions).toEqual(["not.a.permission"]);
  });
});

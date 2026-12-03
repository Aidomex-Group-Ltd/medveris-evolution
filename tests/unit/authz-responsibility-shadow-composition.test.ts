import { describe, expect, it } from "vitest";
import {
  ROLES,
  compareLegacyPermissionBundle,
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
});

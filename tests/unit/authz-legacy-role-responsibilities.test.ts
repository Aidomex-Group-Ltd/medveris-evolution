import { describe, expect, it } from "vitest";
import {
  LEGACY_ROLE_RESPONSIBILITY_MAP,
  ROLES,
  assertLegacyRoleResponsibilityCoverage,
  isResponsibilityCode,
} from "@medveris/authz";

describe("legacy role responsibility candidates", () => {
  it("accounts for every legacy role with candidate metadata or a documented exception", () => {
    expect(Object.keys(LEGACY_ROLE_RESPONSIBILITY_MAP).sort()).toEqual([...ROLES].sort());
    expect(() => assertLegacyRoleResponsibilityCoverage()).not.toThrow();

    for (const entry of Object.values(LEGACY_ROLE_RESPONSIBILITY_MAP)) {
      if (entry.kind === "candidate") {
        expect(entry.responsibilityCodes.length).toBeGreaterThan(0);
        expect(entry.responsibilityCodes.every(isResponsibilityCode)).toBe(true);
      } else {
        expect(entry.reason.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it("keeps roles with mixed or unmodeled authority as explicit compatibility exceptions", () => {
    expect(LEGACY_ROLE_RESPONSIBILITY_MAP.finance.kind).toBe("compatibility_exception");
    expect(LEGACY_ROLE_RESPONSIBILITY_MAP.pharmacist.kind).toBe("compatibility_exception");
    expect(LEGACY_ROLE_RESPONSIBILITY_MAP.public_health.kind).toBe("compatibility_exception");
    expect(LEGACY_ROLE_RESPONSIBILITY_MAP.department_admin.kind).toBe("compatibility_exception");
  });
});

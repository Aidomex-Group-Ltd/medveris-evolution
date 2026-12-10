import { describe, expect, it } from "vitest";
import { isEntitlementGatedRoute } from "../../apps/api/src/lib/package-entitlements.js";

describe("package entitlement route guard", () => {
  it("maps advanced modules to their entitlement for mutating requests", () => {
    expect(isEntitlementGatedRoute("POST", "/api/v1/radiology/studies")?.entitlement).toBe("advanced-diagnostics");
    expect(isEntitlementGatedRoute("POST", "/api/v1/department-requests")?.entitlement).toBe("units-configurable");
    expect(isEntitlementGatedRoute("PATCH", "/api/v1/finance-clearance/plans/abc")?.entitlement).toBe("finance-expanded");
    expect(isEntitlementGatedRoute("POST", "/api/v1/operations/beds/abc/readiness")?.entitlement).toBe("hospital-workflows");
  });

  it("never restricts read access or core clinical and billing routes", () => {
    expect(isEntitlementGatedRoute("GET", "/api/v1/radiology/studies")).toBeNull();
    for (const path of [
      "/api/v1/clinical/orders",
      "/api/v1/emergency/cases",
      "/api/v1/care/encounters",
      "/api/v1/patients",
      "/api/v1/reports/any-report",
      "/api/v1/diagnostics",
    ]) {
      expect(isEntitlementGatedRoute("POST", path)).toBeNull();
    }
  });
});

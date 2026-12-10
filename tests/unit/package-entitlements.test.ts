import { describe, expect, it } from "vitest";
import { isEntitlementGatedRoute } from "../../apps/api/src/lib/package-entitlements.js";

describe("package entitlement route guard", () => {
  it("maps advanced modules to their entitlement for mutating requests", () => {
    expect(isEntitlementGatedRoute("POST", "/api/v1/radiology/studies")?.entitlement).toBe("advanced-diagnostics");
    expect(isEntitlementGatedRoute("POST", "/api/v1/department-requests")?.entitlement).toBe("units-configurable");
    expect(isEntitlementGatedRoute("POST", "/api/v1/patients/abc/payment-plans")?.entitlement).toBe("finance-expanded");
    expect(isEntitlementGatedRoute("POST", "/api/v1/payment-plans/abc/cancel")?.entitlement).toBe("finance-expanded");
    expect(isEntitlementGatedRoute("POST", "/api/v1/patients/abc/insurance-authorizations")?.entitlement).toBe("finance-expanded");
    expect(isEntitlementGatedRoute("POST", "/api/v1/insurance-authorizations/abc/decision")?.entitlement).toBe("finance-expanded");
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
      // Emergency financial exceptions keep care moving on every package.
      "/api/v1/patients/abc/financial-exceptions",
      "/api/v1/financial-exceptions/abc/revoke",
      // Clinical modules added on master after the package design (WS1–WS11) are care, not add-ons.
      "/api/v1/procedures",
      "/api/v1/clinical-consent/records",
      "/api/v1/offline/sync",
      "/api/v1/telehealth/sessions/abc/join",
    ]) {
      expect(isEntitlementGatedRoute("POST", path)).toBeNull();
    }
  });
});

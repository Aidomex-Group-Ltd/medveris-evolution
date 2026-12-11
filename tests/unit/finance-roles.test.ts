import { describe, expect, it } from "vitest";
import { canManageFinance, canTakePayments, withImpliedRoles, type ActorContext, type Role } from "@medveris/authz";

function actor(...roles: Role[]): ActorContext {
  return { userId: "u", tenantId: "t", patientId: null, mfaVerified: true, mfaEnrolled: true, roles: withImpliedRoles(roles) };
}

describe("facility finance roles", () => {
  it("lets a facility finance manager run the finance desk through the finance role", () => {
    expect(withImpliedRoles(["facility_finance_manager"])).toContain("finance");
    expect(canManageFinance(actor("facility_finance_manager"))).toBe(true);
    expect(canTakePayments(actor("facility_finance_manager"))).toBe(true);
  });

  it("keeps billing officers and auditors read-only", () => {
    for (const role of ["billing_officer", "auditor"] as Role[]) {
      expect(withImpliedRoles([role])).not.toContain("finance");
      expect(canManageFinance(actor(role))).toBe(false);
      expect(canTakePayments(actor(role))).toBe(false);
    }
  });
});

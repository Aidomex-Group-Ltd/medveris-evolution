import { describe, expect, it } from "vitest";
import {
  AUTHORIZATION_MATRIX,
  CASHIER_ROLES,
  ROLES,
  canManageProgrammes,
  permissionsForRoles,
  withImpliedRoles,
  type ActorContext,
  type Role,
} from "@medveris/authz";

/**
 * Facility ownership (spec §3): the owner runs the facility but ownership is never a clinical
 * qualification. Live routes enforce this with role predicates; the canonical permission matrix must
 * agree, or promoting AUTHZ_ENFORCEMENT would hand the owner clinical authority.
 */

const ADMIN_ROLES: Role[][] = [["owner"], ["facility_admin"]];

/** Operational permissions the owner holds today and the route each one is bound to. */
const OPERATIONAL: Record<string, string> = {
  "patient.resource.manage": "POST /encounters",
  "finance.resource.manage": "POST /invoices",
  "role_grant.request": "POST /admin/responsibilities",
  "clinical.care_team.manage": "POST /admin/care-team",
};

/** Acts that need a professional qualification. None may come from ownership or administration. */
const CLINICAL_AUTHORITY = [
  "patient.triage.manage",
  "patient.triage.complete.manage",
  "patient.transition.manage",
  "programme.advance_care.manage",
  "programme.event.manage",
  "clinical.transition.manage",
  "clinical.note.create",
  "clinical.note.sign",
  "clinical.note.amend",
  "clinical.order.create",
  "clinical.result.review",
  "diagnostic.report.create",
  "diagnostic.report.sign",
  "diagnostic.result.validate",
  "radiology.report.draft",
  "radiology.report.sign",
  "medication.dispense",
  "medication.administration.record",
] as const;

function permissions(roles: Role[]): Set<string> {
  return permissionsForRoles(withImpliedRoles(roles)) as Set<string>;
}

function actor(roles: Role[]): ActorContext {
  return { userId: "u-owner", roles: withImpliedRoles(roles), tenantId: "t-1", patientId: null, mfaVerified: true, mfaEnrolled: true } as ActorContext;
}

describe("facility owner capabilities", () => {
  it("ownership implies facility administration", () => {
    expect(withImpliedRoles(["owner"])).toContain("facility_admin");
  });

  it.each(ADMIN_ROLES)("%s keeps its operational permissions", (role) => {
    const held = permissions([role]);
    expect(Object.keys(OPERATIONAL).filter((permission) => !held.has(permission))).toEqual([]);
  });

  it.each(ADMIN_ROLES)("%s holds no clinical authority", (role) => {
    const held = permissions([role]);
    expect(CLINICAL_AUTHORITY.filter((permission) => held.has(permission))).toEqual([]);
  });

  it("the matrix binds each operational permission to the route it names", () => {
    for (const [permission, route] of Object.entries(OPERATIONAL)) {
      if (permission === "clinical.care_team.manage") continue; // content.ts checks it directly, see below
      const bound = AUTHORIZATION_MATRIX.some((entry) => entry.permission === permission && entry.routePatterns?.includes(route));
      expect(bound, `${permission} -> ${route}`).toBe(true);
    }
  });

  it("no route bound to a clinical-authority permission is reachable by an owner", () => {
    const held = permissions(["owner"]);
    const reachable = AUTHORIZATION_MATRIX
      .filter((entry) => entry.permission !== null && (CLINICAL_AUTHORITY as readonly string[]).includes(entry.permission) && held.has(entry.permission))
      .flatMap((entry) => entry.routePatterns ?? []);
    expect(reachable).toEqual([]);
  });

  it("live predicates agree: owners take payments but do not run clinical programmes", () => {
    const owner = actor(["owner"]);
    expect(owner.roles.some((role) => (CASHIER_ROLES as readonly string[]).includes(role))).toBe(true);
    expect(canManageProgrammes(owner)).toBe(false);
  });

  it("an owner who is also a qualified clinician gains clinical authority from the clinical role", () => {
    const held = permissions(["owner", "clinician"]);
    expect(held.has("clinical.note.sign")).toBe(true);
    expect(held.has("patient.triage.manage")).toBe(true);
    expect(held.has("finance.resource.manage")).toBe(true);
    expect(canManageProgrammes(actor(["owner", "clinician"]))).toBe(true);
  });

  it.each(["patient.triage.manage", "patient.triage.complete.manage", "patient.transition.manage"])(
    "%s is held exactly by the roles the live route admits (nurse or clinician, directly or implied)",
    (permission) => {
      const holders = ROLES.filter((role) => permissions([role]).has(permission));
      const live = ROLES.filter((role) => withImpliedRoles([role]).some((r) => r === "nurse" || r === "clinician"));
      expect([...holders].sort()).toEqual([...live].sort());
    },
  );

  it("programme events and advance-care records stay with clinical roles", () => {
    for (const permission of ["programme.event.manage", "programme.advance_care.manage"]) {
      expect(permissions(["nurse"]).has(permission)).toBe(true);
      expect(permissions(["clinician"]).has(permission)).toBe(true);
    }
  });

  // Known gaps before canonical enforcement can be promoted for these routes (live predicates are correct):
  // - reception/cashier: the live routes admit facility_admin/owner, but patient.register, patient.lookup.exact and
  //   finance.payment.record also gate bulk import/export in data-exchange.ts, which deliberately excludes administration.
  it.todo("owner may register, look up and take payments under canonical enforcement (split data-exchange permissions)");
  // - department requests are bound to the shared clinical.transition.manage (also admissions/recommendations).
  it.todo("owner may create administrative department requests under canonical enforcement");
  // - programme care-plan routes (clinician/nurse live) are bound to clinical.care_team.manage, which administration
  //   needs for POST /admin/care-team.
  it.todo("programme care-plan routes bound to a clinical-only permission");
});

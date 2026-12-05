import type { MiddlewareHandler } from "hono";
import { decideAction, resolveRouteBinding, type MatrixDecision, type PolicyActor } from "@medveris/authz";
import { logEvent, metric } from "@medveris/platform";
import { ForbiddenError } from "../lib/errors.js";
import type { AppEnv, AuthContext } from "../types.js";

/**
 * Canonical authorization decision point (ENHANCEMENTS Phase 6).
 *
 * Every API request resolves to one matrix action or a documented exemption. The mode comes from
 * AUTHZ_ENFORCEMENT and defaults to `off` (DEC-01 C: legacy role checks stay authoritative until a
 * recorded cut-over):
 * - `off`: nothing runs; behaviour is identical to before.
 * - `shadow`: the canonical decision is computed and compared with the route's real outcome; a
 *   disagreement is logged and counted (`authz.shadow_divergence`) but never changes the response.
 * - `enforce`: a canonical denial on a `canonical` matrix entry returns 403 before the route runs.
 *   `legacy` and `unresolved` entries keep their route predicates until each is promoted.
 * Unmapped routes are reported in shadow and denied in enforce, so nothing new escapes the matrix.
 */
export type AuthzEnforcementMode = "off" | "shadow" | "enforce";

export function parseAuthzEnforcement(value: string | undefined): AuthzEnforcementMode {
  return value === "shadow" || value === "enforce" ? value : "off";
}

export function policyActorFrom(auth: AuthContext | null): PolicyActor {
  if (!auth) return { userId: null, roles: [], tenantId: null, patientId: null, mfaVerified: false, mfaEnrolled: false };
  return {
    userId: auth.user.id,
    roles: auth.activeTenant?.roles ?? (auth.patientId ? ["patient"] : []),
    tenantId: auth.activeTenant?.id ?? null,
    patientId: auth.patientId,
    mfaVerified: auth.mfaVerified,
    mfaEnrolled: Boolean(auth.user.mfaEnrolledAt),
    platformRoles: auth.platformRoles,
    membershipActive: auth.activeTenant ? auth.memberships.some((m) => m.tenantId === auth.activeTenant?.id) : undefined,
    unitId: auth.activeTenant?.scope?.unitId ?? null,
    departmentIds: auth.activeTenant?.scope?.departmentId ? [auth.activeTenant.scope.departmentId] : [],
  };
}

export type CanonicalOutcome =
  | { kind: "exempt"; pattern: string }
  | { kind: "unmapped" }
  | { kind: "decided"; pattern: string; status: string; decision: MatrixDecision };

export function canonicalDecision(method: string, path: string, auth: AuthContext | null): CanonicalOutcome {
  const binding = resolveRouteBinding(method, path);
  if (binding.kind === "unmapped") return { kind: "unmapped" };
  if (binding.kind === "exempt") return { kind: "exempt", pattern: binding.pattern };
  const actor = policyActorFrom(auth);
  const decision = decideAction(actor, binding.entry, { kind: "dashboard", tenantId: actor.tenantId });
  return { kind: "decided", pattern: binding.pattern, status: binding.entry.status, decision };
}

/** Classifies a shadow comparison; exported for tests and the access-review report. */
export function shadowDivergence(outcome: CanonicalOutcome, responseStatus: number): "none" | "unmapped" | "canonical-stricter" | "canonical-looser" {
  if (outcome.kind === "unmapped") return "unmapped";
  if (outcome.kind === "exempt") return "none";
  const routeDenied = responseStatus === 401 || responseStatus === 403;
  const routeSucceeded = responseStatus < 400;
  if (outcome.decision.allowed && routeDenied) return "canonical-looser";
  if (!outcome.decision.allowed && routeSucceeded) return "canonical-stricter";
  return "none";
}

export function canonicalAuthorization(mode: AuthzEnforcementMode): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (mode === "off") return next();
    const path = c.req.path;
    if (!path.startsWith("/api/v1/") && !path.startsWith("/fhir/") && !path.startsWith("/terminology/")) return next();
    const auth = c.get("auth") ?? null;
    const outcome = canonicalDecision(c.req.method, path, auth);
    if (mode === "enforce") {
      if (outcome.kind === "unmapped") throw new ForbiddenError("This action is not registered for authorization");
      if (outcome.kind === "decided" && outcome.status === "canonical" && !outcome.decision.allowed && auth) {
        throw new ForbiddenError(`Not permitted (${outcome.decision.reason})`);
      }
      return next();
    }
    await next();
    const divergence = shadowDivergence(outcome, c.res.status);
    if (divergence === "none") return;
    const fields = {
      method: c.req.method,
      pattern: outcome.kind === "unmapped" ? null : outcome.pattern,
      action: outcome.kind === "decided" ? outcome.decision.actionKey : null,
      reason: outcome.kind === "decided" ? outcome.decision.reason : "unmapped",
      status: c.res.status,
      divergence,
    };
    metric("authz.shadow_divergence", 1, fields);
    logEvent("warn", "authz_shadow_divergence", fields);
  };
}

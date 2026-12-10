import type { MiddlewareHandler } from "hono";
import { minimumPackageFor, type PackageEntitlement } from "@medveris/domain";
import { workspacePackage } from "../services/capacity.js";
import { AppError } from "./errors.js";
import type { AppEnv } from "../types.js";

/**
 * Server-side package entitlements.
 *
 * The package catalogue (packages/domain/src/packages.ts) defines which capabilities each package
 * includes. These routes are the non-core modules whose availability genuinely differs between Lite,
 * Standard and Pro. Only mutating requests are gated: read access to a workspace's own records is
 * never removed by a package change, and patient care, emergency, clinical and billing continuity
 * routes are deliberately absent from this table.
 *
 * Enforcement follows the platform billing posture: it applies when BILLING_ENFORCEMENT=enforce,
 * matching subscriptionGuard, and is a no-op in notify/shadow deployments.
 */
const READ_ONLY_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

interface EntitlementRoute {
  entitlement: PackageEntitlement;
  label: string;
  pattern: RegExp;
}

const ENTITLEMENT_ROUTES: readonly EntitlementRoute[] = [
  { entitlement: "advanced-diagnostics", label: "Radiology and imaging reporting", pattern: /^\/api\/v1\/radiology(?:\/|$)/ },
  { entitlement: "units-configurable", label: "Departmental request workflows", pattern: /^\/api\/v1\/department-requests(?:\/|$)/ },
  // Payment plans and insurer pre-authorizations (WS4 finance-clearance.ts). Emergency financial exceptions
  // (/patients/:id/financial-exceptions, /financial-exceptions/:id/revoke) are care continuity and stay ungated.
  { entitlement: "finance-expanded", label: "Payment plans and insurance authorizations", pattern: /^\/api\/v1\/(?:patients\/[^/]+\/)?(?:payment-plans|insurance-authorizations)(?:\/|$)/ },
  { entitlement: "hospital-workflows", label: "Hospital operations management", pattern: /^\/api\/v1\/operations(?:\/|$)/ },
];

/** Exported for the package-entitlement unit tests; not part of the public API. */
export const PACKAGE_ENTITLEMENT_ROUTES = ENTITLEMENT_ROUTES;

export function isEntitlementGatedRoute(method: string, path: string): EntitlementRoute | null {
  if (READ_ONLY_METHODS.has(method)) return null;
  return ENTITLEMENT_ROUTES.find((route) => route.pattern.test(path)) ?? null;
}

export function packageEntitlementGuard(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const deps = c.get("deps");
    const auth = c.get("auth");
    if (deps?.config.billing.enforcement !== "enforce" || !auth?.activeTenant) return next();
    const route = isEntitlementGatedRoute(c.req.method, c.req.path);
    if (!route) return next();
    const pkg = await workspacePackage(deps.sql, auth.activeTenant.id);
    if (!pkg || pkg.entitlements.includes(route.entitlement)) return next();
    const required = minimumPackageFor(route.entitlement);
    throw new AppError(
      403,
      "package_entitlement_required",
      `${route.label} is included in ${required?.name ?? "a higher package"}, not ${pkg.planName}. Your existing records stay available; upgrade the subscription to use this module.`,
      {
        entitlement: route.entitlement,
        currentPlan: pkg.planCode,
        requiredPlan: required?.code ?? null,
        requiredPlanName: required?.name ?? null,
      },
    );
  };
}

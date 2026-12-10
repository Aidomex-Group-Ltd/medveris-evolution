import type { PlanCode } from "./billing.js";
import { DomainError } from "./errors.js";

/**
 * The three commercial Medveris packages. This is the single source of truth for the package names,
 * published UGX prices, staff-account limits and the capabilities each package unlocks.
 *
 * Internal plan codes are unchanged (`basic`, `standard`, `advanced`) so existing subscriptions,
 * invoices, events and consents keep their references. Only the commercial presentation changed:
 * Basic is sold as Medveris Lite, Standard as Medveris Standard and Advanced/Professional as
 * Medveris Pro. The free trial uses the Lite capability set.
 */
export type PackageCode = "basic" | "standard" | "advanced";

export type PackageEntitlement =
  // Included by every package.
  | "patients"
  | "clinical"
  | "pos"
  | "billing"
  | "pharmacy-basic"
  | "inventory-basic"
  | "laboratory-essential"
  | "reports-basic"
  | "units-essential"
  // Standard and Pro.
  | "laboratory-advanced"
  | "dental"
  | "pharmacy-advanced"
  | "inventory-advanced"
  | "finance-expanded"
  | "reports-advanced"
  | "units-configurable"
  | "access-controls-expanded"
  | "audit-expanded"
  | "advanced-diagnostics"
  // Pro only.
  | "management-dashboards"
  | "finance-advanced"
  | "reports-comprehensive"
  | "access-controls-advanced"
  | "audit-advanced"
  | "units-multiple"
  | "hospital-workflows"
  | "priority-support";

export interface PackageDefinition {
  /** Internal, stable plan code. */
  code: PackageCode;
  /** Commercial package name shown to customers. */
  name: string;
  targetMarket: string;
  description: string;
  /** Fixed monthly price in whole Uganda shillings. */
  monthlyPriceUgx: number;
  /** Maximum active staff accounts for the package. */
  seatLimit: number;
  storageGb: number;
  /** Everything the package includes, in customer-facing wording. */
  features: readonly string[];
  /** Machine-checked capabilities. Higher packages include every lower-package entitlement. */
  entitlements: readonly PackageEntitlement[];
}

const LITE_ENTITLEMENTS: readonly PackageEntitlement[] = [
  "patients", "clinical", "pos", "billing", "pharmacy-basic", "inventory-basic",
  "laboratory-essential", "reports-basic", "units-essential",
];

const STANDARD_ENTITLEMENTS: readonly PackageEntitlement[] = [
  ...LITE_ENTITLEMENTS,
  "laboratory-advanced", "dental", "pharmacy-advanced", "inventory-advanced", "finance-expanded",
  "reports-advanced", "units-configurable", "access-controls-expanded", "audit-expanded", "advanced-diagnostics",
];

const PRO_ENTITLEMENTS: readonly PackageEntitlement[] = [
  ...STANDARD_ENTITLEMENTS,
  "management-dashboards", "finance-advanced", "reports-comprehensive", "access-controls-advanced",
  "audit-advanced", "units-multiple", "hospital-workflows", "priority-support",
];

export const PACKAGES: readonly PackageDefinition[] = Object.freeze([
  {
    code: "basic",
    name: "Medveris Lite",
    targetMarket: "Small clinics, medical centres and independent healthcare facilities",
    description: "Essential healthcare management for small facilities, priced for accessibility.",
    monthlyPriceUgx: 20_000,
    seatLimit: 4,
    storageGb: 10,
    features: [
      "Essential patient registration and management",
      "Basic clinical management",
      "POS and cashier functionality",
      "Billing and receipts",
      "Basic pharmacy management",
      "Essential inventory management",
      "Essential laboratory workflow",
      "Basic reports and analytics",
      "Configurable essential operating units",
      "4 user accounts",
    ],
    entitlements: LITE_ENTITLEMENTS,
  },
  {
    code: "standard",
    name: "Medveris Standard",
    targetMarket: "Growing clinics and health centres",
    description: "Expanded clinical, departmental and financial management for growing facilities.",
    monthlyPriceUgx: 50_000,
    seatLimit: 10,
    storageGb: 50,
    features: [
      "Expanded patient and clinical management",
      "Advanced pharmacy management",
      "Advanced inventory management",
      "Laboratory management",
      "Dental management",
      "Configurable departmental units",
      "Expanded financial management",
      "Advanced reports and analytics",
      "10 user accounts",
    ],
    entitlements: STANDARD_ENTITLEMENTS,
  },
  {
    code: "advanced",
    name: "Medveris Pro",
    targetMarket: "Larger healthcare facilities and hospitals",
    description: "Comprehensive hospital management, dashboards and accountability features.",
    monthlyPriceUgx: 100_000,
    seatLimit: 30,
    storageGb: 200,
    features: [
      "Comprehensive hospital management workflows",
      "Multiple departmental units",
      "Advanced financial management",
      "Comprehensive reporting and analytics",
      "Management dashboards",
      "Advanced access controls",
      "Audit and accountability features",
      "Priority support",
      "30 user accounts",
    ],
    entitlements: PRO_ENTITLEMENTS,
  },
]);

export const PACKAGE_BY_CODE: Readonly<Record<PackageCode, PackageDefinition>> = Object.freeze(
  Object.fromEntries(PACKAGES.map((entry) => [entry.code, entry])) as Record<PackageCode, PackageDefinition>,
);

/** The three codes that identify a commercial Medveris package. */
export const COMMERCIAL_PACKAGE_CODES = ["basic", "standard", "advanced"] as const;
export type CommercialPackageCode = (typeof COMMERCIAL_PACKAGE_CODES)[number];

export function isCommercialPackageCode(code: string | null | undefined): code is CommercialPackageCode {
  return code === "basic" || code === "standard" || code === "advanced";
}

/**
 * Resolves any accepted spelling of a commercial package to its canonical definition. `professional`
 * is retained as an input alias for the former display name of the Pro package; `trial`, `enterprise`
 * and unknown codes are not commercial packages and resolve to null.
 */
export function canonicalPackage(code: string | null | undefined): PackageDefinition | null {
  if (!code) return null;
  if (code === "professional") return PACKAGE_BY_CODE.advanced;
  return isCommercialPackageCode(code) ? PACKAGE_BY_CODE[code] : null;
}

/** The fixed monthly UGX price of a commercial package. Unknown codes fail closed. */
export function publishedPackagePriceUgx(code: string | null | undefined): number {
  const pkg = canonicalPackage(code);
  if (!pkg) throw new DomainError(`${code ?? "This plan"} is not a Medveris commercial package`);
  return pkg.monthlyPriceUgx;
}

/** A stored plan row as far as the commercial catalogue is concerned. */
export interface PersistedPackageRow {
  code: string;
  name?: string | null;
  monthlyPriceUgx: number | null;
}

/**
 * Differences between the canonical catalogue and the persisted approved plan rows. Checkout, plan
 * changes and renewals use this to fail safely instead of charging from a stale or missing price.
 * Every commercial package must have exactly one approved row carrying its canonical price and name.
 */
export function packageCatalogueIssues(rows: readonly PersistedPackageRow[]): string[] {
  const issues: string[] = [];
  for (const pkg of PACKAGES) {
    const matches = rows.filter((row) => canonicalPackage(row.code)?.code === pkg.code);
    if (matches.length === 0) {
      issues.push(`${pkg.name} (${pkg.code}) has no approved plan row`);
      continue;
    }
    if (matches.length > 1) {
      issues.push(`${pkg.name} (${pkg.code}) has ${matches.length} approved plan rows`);
    }
    for (const row of matches) {
      if (row.monthlyPriceUgx !== pkg.monthlyPriceUgx) {
        issues.push(`${pkg.name} (${pkg.code}) stores ${row.monthlyPriceUgx ?? "no price"} but the catalogue price is ${pkg.monthlyPriceUgx} UGX`);
      }
      if (row.name != null && row.name !== pkg.name) {
        issues.push(`${pkg.name} (${pkg.code}) is published as "${row.name}"`);
      }
    }
  }
  return issues;
}

/** Public display names for every stored plan code, including the free trial. */
export const PLAN_DISPLAY_NAMES: Readonly<Record<PlanCode, string>> = Object.freeze({
  trial: "Free trial",
  basic: "Medveris Lite",
  standard: "Medveris Standard",
  advanced: "Medveris Pro",
  enterprise: "Enterprise",
});

/** The package a stored plan code belongs to; the free trial runs on Lite capabilities. */
export function packageForPlanCode(code: string): PackageDefinition | null {
  if (code === "trial") return PACKAGE_BY_CODE.basic;
  if (code === "basic" || code === "standard" || code === "advanced") return PACKAGE_BY_CODE[code];
  return null;
}

/** Machine-checked capabilities for a stored plan code. */
export function planEntitlements(code: string | null | undefined): readonly PackageEntitlement[] {
  return code ? packageForPlanCode(code)?.entitlements ?? [] : [];
}

export function hasPackageEntitlement(code: string | null | undefined, entitlement: PackageEntitlement): boolean {
  return planEntitlements(code).includes(entitlement);
}

/** The cheapest package that unlocks a capability, or null when every package includes it. */
export function minimumPackageFor(entitlement: PackageEntitlement): PackageDefinition | null {
  return PACKAGES.find((entry) => entry.entitlements.includes(entitlement)) ?? null;
}

/** Whole-shilling display, e.g. `UGX 20,000`. */
export function formatUgx(amount: number): string {
  return `UGX ${Math.round(amount).toLocaleString("en-UG")}`;
}

/** The account limit a package enforces, in customer-facing wording. */
export function seatLimitLabel(seatLimit: number): string {
  return `${seatLimit} user account${seatLimit === 1 ? "" : "s"}`;
}

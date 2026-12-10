import type { NavAreaId } from "./nav";

/**
 * Legacy route matrix for the six-area migration (Phase 5, DEC-06 A).
 *
 * Every route inside the application shell is listed with the area it belongs to and its disposition:
 * - `kept`: the URL is unchanged and reachable from that area (step 1 keeps every existing URL);
 * - `redirect`: the URL forwards to `to` (aliases only; no route is retired in step 1);
 * - `platform`: platform-operator pages, outside facility navigation;
 * - `drugshop`: the drug-shop experience, which keeps its own shop navigation.
 * `tests/unit/nav-six-area-parity.test.ts` fails when App.tsx and this matrix drift apart.
 */
export type RouteDisposition = "kept" | "redirect" | "platform" | "drugshop";

export interface RouteMatrixEntry {
  path: string;
  area: NavAreaId | null;
  disposition: RouteDisposition;
  to?: string;
}

const kept = (path: string, area: NavAreaId): RouteMatrixEntry => ({ path, area, disposition: "kept" });

export const ROUTE_MATRIX: readonly RouteMatrixEntry[] = Object.freeze([
  kept("dashboard", "home"),
  { path: "home", area: "home", disposition: "redirect", to: "/dashboard" },
  kept("areas/:area", "home"),
  kept("reports", "home"), kept("content", "home"), kept("ai", "home"), kept("ai/chat", "home"),
  kept("portal", "home"), kept("portal/consents", "home"), kept("portal/access", "home"), kept("portal/assistant", "home"), kept("caregivers", "home"),
  kept("patients", "patients"), kept("patients/discover", "patients"), kept("patients/:key/workspace", "patients"),
  kept("queues", "patients"), kept("appointments", "patients"), kept("visits", "patients"), kept("exchange", "patients"),
  kept("patient-merges", "patients"), kept("caregiver-requests", "patients"),
  kept("worklist", "care"), kept("care", "care"), kept("encounters/:id", "care"), kept("emergency", "care"), kept("emergency/:id", "care"),
  kept("wards", "care"), kept("nursing", "care"), kept("wards/admissions/:id", "care"), kept("maternity", "care"), kept("theatre", "care"), kept("theatre/:id", "care"),
  kept("programmes", "care"), kept("public-health", "care"), kept("ehmis", "care"), kept("telehealth", "care"), kept("devices", "care"),
  kept("work-queues/:department", "departments"), kept("diagnostics", "departments"), kept("diagnostics/orders/:id", "departments"),
  kept("radiology", "departments"), kept("radiology/reports/:id", "departments"), kept("pharmacy", "departments"), kept("pharmacy-pos", "departments"),
  kept("operations", "departments"), kept("inventory", "departments"), kept("procurement", "departments"),
  kept("finance", "finance"), kept("finance/invoices/:id", "finance"), kept("finance/receipts/:paymentId", "finance"), kept("pos", "finance"),
  kept("price-list", "finance"), kept("price-lists", "finance"), kept("payroll", "finance"),
  kept("workspace", "administration"), kept("organizations", "administration"), kept("credentials", "administration"),
  kept("documents", "administration"), kept("workforce", "administration"), kept("clinical-governance", "administration"), kept("clinical-consent", "care"), kept("procedures", "care"),
  kept("emergency-access-review", "administration"), kept("onboarding", "administration"), kept("onboarding-workflow", "administration"),
  kept("catalogue-editor", "administration"), kept("admin", "administration"), kept("provider-directory", "administration"),
  kept("promotions", "administration"), kept("subscription", "administration"), kept("security", "administration"), kept("offline", "administration"),
  kept("notifications", "administration"),
  { path: "drugshop", area: null, disposition: "drugshop" },
  { path: "drugshop/price-lists", area: null, disposition: "drugshop" },
  { path: "platform-billing", area: null, disposition: "platform" },
  { path: "platform-observability", area: null, disposition: "platform" },
  { path: "support-center", area: null, disposition: "platform" },
  { path: "global-catalogue", area: null, disposition: "platform" },
  { path: "directory-governance", area: null, disposition: "platform" },
  { path: "platform-integrations", area: null, disposition: "platform" },
  { path: "reviewer", area: null, disposition: "platform" },
]);

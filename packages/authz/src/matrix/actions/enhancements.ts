import type { MatrixEntry } from "../types/index.js";

/**
 * Route bindings closing the Phase 6 coverage gap (ENHANCEMENTS Phase 6, 2026-12-05).
 *
 * Every entry is `legacy` / `role-predicate`: the route's own role predicates and RLS stay
 * authoritative (DEC-01 C keeps legacy authority until a recorded cut-over), and the permission named
 * here is the canonical target the shadow decision compares against. Promoting an entry to
 * `canonical` is a separate, reviewed change.
 */
const base = { tenantBound: true, rls: true, enforcement: "role-predicate", status: "legacy" } as const;
const staff = ["tenant", "membership", "mfa"] as const;

export const ENHANCEMENT_ACTIONS: readonly MatrixEntry[] = [
  // Phase 2 departmental requests ------------------------------------------------------------------
  {
    ...base, key: "department.request.read", domain: "clinical", resource: "department-request", verb: "read",
    description: "Read departmental requests and authoritative department queues.", scope: "department",
    permission: "clinical.resource.read", routeFile: "department-requests.ts",
    routePatterns: ["GET /department-requests", "GET /department-requests/:id", "GET /department-queues", "GET /department-queues/:departmentId"],
    requirements: [...staff, "department-scope"],
  },
  {
    ...base, key: "department.request.manage", domain: "clinical", resource: "department-request", verb: "manage",
    description: "Create, update, assign and transition departmental requests.", scope: "department",
    permission: "clinical.transition.manage", routeFile: "department-requests.ts",
    routePatterns: ["POST /department-requests", "PATCH /department-requests/:id", "POST /department-requests/:id/transitions", "POST /department-requests/:id/assign", "POST /department-requests/:id/stage"],
    requirements: [...staff, "department-scope", "separation-of-duties"],
  },
  {
    ...base, key: "department.request.invoice.link", domain: "finance", resource: "department-request", verb: "manage",
    description: "Link the patient's invoice that pays for a departmental request.", scope: "tenant",
    permission: "finance.payment.record", routeFile: "department-requests.ts",
    routePatterns: ["POST /department-requests/:id/invoice"],
    requirements: [...staff],
    notes: "Finance, front desk and facility administrators; the invoice must belong to the same patient and facility.",
  },
  {
    ...base, key: "department.request.payment.override", domain: "finance", resource: "department-request", verb: "manage",
    description: "Override pay-before-service for one routine departmental request, with an audited reason.", scope: "tenant",
    permission: "finance.resource.manage", routeFile: "department-requests.ts",
    routePatterns: ["POST /department-requests/:id/payment-override"],
    requirements: [...staff],
    notes: "Owner decision 2026-12-06: finance and facility administrators (owners imply administrator).",
  },
  // Phase 3 patient workspace and discovery -------------------------------------------------------
  {
    ...base, key: "patient.discover", domain: "patient", resource: "patient", verb: "read",
    description: "Purpose-bound patient discovery within the active facility.", scope: "tenant",
    permission: "patient.lookup.exact", routeFile: "patient-workspace.ts",
    routePatterns: ["GET /patients/discover", "GET /patients/discover/purposes"],
    requirements: [...staff],
    notes: "Purpose is role-checked and audited; results are projected per purpose.",
  },
  {
    ...base, key: "patient.workspace.read", domain: "patient", resource: "patient-workspace", verb: "read",
    description: "Resolve a patient key and read the role-composed patient workspace.", scope: "tenant",
    permission: "patient.resource.read", routeFile: "patient-workspace.ts",
    routePatterns: ["GET /patients/:key/resolve", "GET /patients/:key/workspace", "GET /patients/:key/encounters"],
    requirements: [...staff],
    notes: "Sections follow the server-side visibility matrix; merged keys redirect to the survivor.",
  },
  // Phase 4 universal care billing ----------------------------------------------------------------
  {
    ...base, key: "finance.reports.read", domain: "finance", resource: "finance-report", verb: "read",
    description: "Ageing, patient statement, reconciliation, billing policy, invoice terms and agreements.", scope: "tenant",
    permission: "finance.dashboard.read", routeFile: "care-billing.ts",
    routePatterns: ["GET /finance/ageing", "GET /finance/patients/:patientId/statement", "GET /finance/reconciliation", "GET /finance/billing-policy", "GET /invoices/:id/terms", "GET /care-billing-agreements"],
    requirements: [...staff],
  },
  {
    ...base, key: "finance.policy.manage", domain: "finance", resource: "billing-policy", verb: "manage",
    description: "Change facility payment terms, deposit and reminder policy; manage recurring-care agreements; run care billing.", scope: "tenant",
    permission: "finance.resource.manage", routeFile: "care-billing.ts",
    routePatterns: ["PUT /finance/billing-policy", "POST /care-billing-agreements", "POST /care-billing-agreements/:id/status", "POST /finance/care-billing/run"],
    requirements: [...staff],
  },
  {
    ...base, key: "finance.document.manage", domain: "finance", resource: "billing-document", verb: "manage",
    description: "Read receipt snapshots, version invoice snapshots and issue or revoke expiring share links.", scope: "tenant",
    permission: "finance.receipt.read", routeFile: "care-billing.ts",
    routePatterns: ["GET /payments/:id/receipt-snapshot", "POST /invoices/:id/snapshots", "POST /billing-snapshots/:id/share-links", "POST /share-links/:id/revoke"],
    requirements: [...staff],
  },
  // Phase 1 responsibility lifecycle and capability reporting --------------------------------------
  {
    ...base, key: "rbac.responsibility.request", domain: "organization", resource: "responsibility-assignment", verb: "create",
    description: "Request shadow responsibility assignments and permission grants.", scope: "tenant",
    permission: "role_grant.request", routeFile: "admin.ts",
    routePatterns: ["POST /admin/responsibilities", "POST /admin/permission-grants"],
    requirements: [...staff],
  },
  {
    ...base, key: "rbac.responsibility.decide", domain: "organization", resource: "responsibility-assignment", verb: "approve",
    description: "Independently approve, reject or revoke shadow responsibility assignments and grants.", scope: "tenant",
    permission: "role_grant.approve", routeFile: "admin.ts",
    routePatterns: ["POST /admin/responsibilities/:id/decision", "POST /admin/permission-grants/:id/decision"],
    requirements: [...staff, "separation-of-duties"],
  },
  // Platform pricing, catalogue and licences --------------------------------------------------------
  {
    ...base, tenantBound: false, key: "platform.pricing.manage", domain: "platform", resource: "platform-pricing", verb: "manage",
    description: "Read and manage platform pricing settings, FX rates and local plan prices.", scope: "platform",
    permission: "platform.operations.manage", routeFile: "billing.ts",
    routePatterns: ["GET /platform/billing/pricing", "POST /platform/billing/pricing/settings", "POST /platform/billing/pricing/fx/manual-rate", "POST /platform/billing/plans/:id/local-price", "POST /platform/billing/plans/:id/local-price/:priceId/deactivate"],
    requirements: ["platform-role", "mfa"], enforcement: "platform-operator",
  },
  {
    ...base, key: "billing.receipts.read", domain: "billing", resource: "subscription-receipt", verb: "read",
    description: "Read the facility's subscription receipts and checkout status.", scope: "tenant",
    permission: "billing.invoice.read", routeFile: "billing.ts",
    routePatterns: ["GET /billing/receipts", "GET /billing/subscription-checkout/:id/status"],
    requirements: [...staff],
  },
  {
    ...base, tenantBound: false, key: "global.catalogue.read", domain: "platform", resource: "global-catalogue", verb: "read",
    description: "Search and read the global price catalogue and medicines reference.", scope: "global",
    permission: "facility_prices.read", routeFile: "global-catalogue.ts",
    routePatterns: ["GET /global-catalogue", "GET /global-catalogue/search", "GET /global-catalogue/items", "GET /global-catalogue/items/:id", "GET /global-catalogue/categories", "GET /global-catalogue/prices", "GET /global-catalogue/lists", "GET /global-catalogue/lists/:id", "GET /global-catalogue/lists/:id/history", "GET /global-medicines", "GET /global-medicines/search", "GET /global-medicines/categories", "GET /global-medicines/code/:code", "GET /global-medicines/category/:category"],
    requirements: ["mfa"],
  },
  {
    ...base, tenantBound: false, key: "global.catalogue.manage", domain: "platform", resource: "global-catalogue", verb: "manage",
    description: "Maintain the global default catalogue (master prices). Tenants cannot change global rows.", scope: "platform",
    permission: "platform.operations.manage", routeFile: "global-catalogue.ts",
    routePatterns: ["POST /global-catalogue/items", "PATCH /global-catalogue/items/:id"],
    requirements: ["platform-role", "mfa"], enforcement: "platform-operator",
  },
  {
    ...base, key: "facility.prices.manage", domain: "billing", resource: "facility-price", verb: "manage",
    description: "Maintain this facility's own prices over the global default: price lists, their lifecycle, and per-item catalogue prices. Facility admin and finance only; RLS limits writes to the facility's own rows.", scope: "tenant",
    permission: "facility_prices.update", routeFile: "global-catalogue.ts",
    routePatterns: ["POST /global-catalogue/lists", "POST /global-catalogue/lists/:id", "POST /global-catalogue/lists/:id/duplicate", "POST /global-catalogue/lists/:id/items", "PATCH /global-catalogue/lists/:id/items/:itemId", "DELETE /global-catalogue/lists/:id/items/:itemId", "POST /global-catalogue/lists/:id/transition", "PUT /global-catalogue/items/:code/facility-price", "DELETE /global-catalogue/items/:code/facility-price"],
    requirements: [...staff],
  },
  {
    ...base, key: "facility.prices.import", domain: "billing", resource: "facility-price", verb: "manage",
    description: "Import a spreadsheet into this facility's price lists: chunked rows, preview, commit into a DRAFT list, import history and error reports. Facility admin and finance only; RLS limits batches to the facility's own rows.", scope: "tenant",
    permission: "facility_prices.update", routeFile: "price-list-imports.ts",
    routePatterns: ["GET /global-catalogue/imports", "POST /global-catalogue/imports", "GET /global-catalogue/imports/:id", "POST /global-catalogue/imports/:id/rows", "GET /global-catalogue/imports/:id/rows", "POST /global-catalogue/imports/:id/validate", "POST /global-catalogue/imports/:id/commit", "POST /global-catalogue/imports/:id/cancel", "GET /global-catalogue/imports/:id/report"],
    requirements: [...staff],
  },
  {
    ...base, tenantBound: false, key: "facility.licence.review", domain: "platform", resource: "facility-licence", verb: "approve",
    description: "Review the facility licence queue and record licence decisions.", scope: "platform",
    permission: "credential.review", routeFile: "facility-licences.ts",
    routePatterns: ["GET /facility-licences/queue", "POST /facility-licences/:id/decision"],
    requirements: ["platform-role", "mfa", "separation-of-duties"], enforcement: "platform-operator",
  },
  {
    ...base, key: "facility.experience.read", domain: "tenant", resource: "facility-experience", verb: "read",
    description: "Read the active facility's experience profile and drug-shop overview.", scope: "tenant",
    permission: "workspace.resource.read", routeFile: "facility-experience.ts",
    routePatterns: ["GET /facility/experience", "GET /drugshop/overview"],
    requirements: [...staff],
  },
  {
    ...base, key: "workspace.registration.update", domain: "tenant", resource: "registration", verb: "update",
    description: "Update a pending workspace registration.", scope: "tenant",
    permission: "workspace.registration.manage", routeFile: "workspace.ts",
    routePatterns: ["PUT /workspace/registrations/:id"],
    requirements: [...staff],
  },
  {
    ...base, key: "ai.chat", domain: "clinical", resource: "ai-conversation", verb: "execute",
    description: "Role-aware assistive AI conversation turn (decision support only).", scope: "tenant",
    permission: "ai.job.read", routeFile: "ai.ts",
    routePatterns: ["POST /ai/chat"],
    requirements: ["mfa"],
    notes: "Rate limited; content is never logged.",
  },
];

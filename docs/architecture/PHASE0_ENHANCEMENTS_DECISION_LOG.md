# Phase 0 — Enhancement decision register

**Specification:** [`ENHANCEMENTS.md`](../../ENHANCEMENTS.md)
**Status date:** 2026-12-03
**Current status:** DEC-01, DEC-02 and DEC-04–DEC-10 remain pending; DEC-07 is deferred. DEC-03 is selected by user direction recorded 2026-12-04 with named Clinical/Operations/Security sign-off still pending. The prior log named Tom Developer based on user-reported delegation; that authority is unverified.
**Scope:** Local enhancement planning only. This log does not authorize implementation of decision-dependent work, hosted migrations/backfills, staging, production, deployment, release, or merge.

## Status reconciliation

The latest explicit user response selected **pending** for DEC-01–DEC-10 and **defer** for DEC-07. It supersedes the earlier version of this log, which stated that choices were approved per user direction and named Tom Developer as a delegated approver based on earlier user-reported delegation. That earlier statement is retained here only as a historical claim; it is not current approval evidence. No owner decision artifact is currently recorded, and the delegation claim is unverified.

The user's earlier preference for the MVS format is a proposed product preference, not authorization to retain or extend the existing architecture. Migration `161_patient_identification.sql` already implements MVS behavior on the current baseline. Its existence and local synthetic-database test evidence do not resolve DEC-07.

## Current decision register

| ID | Exact decision and available options | Existing implementation affected | Consequences and implementation block | Required approver(s) | Required evidence | Dependencies | Current status |
|---|---|---|---|---|---|---|---|
| DEC-01 | Choose the authority model: retain legacy role bundles as authoritative; transition to responsibility-based permission assignments; or use a defined hybrid bridge and sunset plan. | Existing 47-role permission bundles; shadow responsibility catalog, mapping and composition in migrations 162–170 and RBAC implementation commits. | Determines source of truth, permission partitioning and parity. Blocks further Phase 1 authority-model changes and formal acceptance; does not retroactively invalidate committed shadow-only work. | Product, Security, Clinical | Named owner decision; reviewed catalog, role mapping, compatibility exceptions and permission parity evidence. | None | Pending |
| DEC-02 | Choose responsibility assignment and scope: membership-only; temporary/exception `permission_grants`; or an explicitly bounded combination with tenant, department/unit and time scopes. | Existing memberships and role grants; shadow assignment/grant tables and lifecycle APIs in migrations 162–170. | Determines posting authority, separation of duties and how scopes compose. Blocks further Phase 1 authority-model changes and acceptance. | Product, Security, Clinical | Named owner decision; lifecycle, scope, expiry and negative authorization evidence. | DEC-01 | Pending |
| DEC-03 | Choose department routing: legacy routing enum; authoritative `department_id`; or a compatibility mapping between both with an explicit deprecation policy. | Existing `care_recommendations.target_department`; migration 171 request model with routing code and tenant-scoped department/unit references. | Determines canonical queue routing and migration compatibility. | Clinical, Operations, Security | Approved department catalog and routing contract; compatibility and tenant-isolation tests. | DEC-01/02 | **Selected 2026-12-04: compatibility mapping with authoritative `department_id`** — named Clinical/Operations/Security sign-off pending |
| DEC-04 | Choose patient workspace route/key: `/patients/:publicId`; another stable key; or a compatibility strategy with redirects and preserved encounter deep links. | Existing patient routes, legacy `public_id`, MVS patient-number display and FHIR mapping. | Affects route stability, alias resolution and merge redirects. Blocks Phase 3 workspace and Phase 5 route migration. | Product, Clinical, Privacy | Named route/identity decision; route, deep-link and merge compatibility tests. | DEC-07/08 | Pending |
| DEC-05 | Choose care billing terms: facility-care invoice terms/service periods and recurring-care agreements; per-service billing; or another approved model. Keep SaaS subscriptions separate unless explicitly decided otherwise. | Existing invoices, payments, refunds, claims, registration billing and separate SaaS subscription services. | Determines invoice lifecycle, service agreements, receivables and accounting behavior. Blocks Phase 4 schema and workflows. | Finance, Product, Legal | Approved accounting examples, terms, service-period and agreement lifecycle policy. | None | Pending |
| DEC-06 | Choose primary navigation: six areas (Home, Patients, Care, Departments, Finance, Administration); retain the current 14-section model; or another approved information architecture. | Current 14 desktop sections, 5 mobile tabs, routes and role/module filtering. | Determines navigation migration, home/workspace composition and redirects. Blocks Phase 5 consolidation. | Product, UX, Clinical/Operations | Approved information architecture, route inventory, parity and accessibility plan. | DEC-04 | Pending |
| DEC-07 | Choose the patient identifier and namespace: Option A MVS facility-sequential; Option B platform-wide MV; Option C an approved hybrid; or defer pending evidence. | Migration 161 already implements MVS-style tenant sequence allocation, prefix protection, backfill, duplicate prevention, UI display and FHIR identifier mapping; legacy UUID and `public_id` also exist. | Controls identifier privacy, allocation, interoperability and migration compatibility. Blocks any new identifier schema/generator, backfill, alias migration, replacement, and identifier-dependent Phase 3 feature. Do not modify migration 161 or perform backfill while unresolved. | Product Owner, Clinical Safety, Security/Privacy, MPI/Interop | Explicit recorded owner decision plus privacy, migration, compatibility, usability and interoperability assessment. | DEC-08 | Deferred; no option approved |
| DEC-08 | Choose alias policy: keep immutable `patients.public_id` as a resolvable legacy/system alias; replace it; or adopt another versioned alias policy. | Existing UUID/public ID lookup, FHIR identifier exposure, merge behavior and migration 161. | Determines old-card/link resolution, FHIR compatibility and patient merge redirects. Blocks Phase 3 alias, route and merge work. | Product, MPI/Interop, Privacy | Named alias policy; resolution, collision, FHIR and merge tests. | DEC-07 | Pending |
| DEC-09 | Choose financial account scope: patient, corporate and insurer accounts; patient-only accounts; or another explicitly bounded customer/payer model. | Existing invoices, claims, payments and mobile-money handling; no canonical cross-payer account model is established. | Determines account ownership, payer liability and reconciliation. Blocks Phase 4 financial-account schema and workflows. | Finance, Product, Legal | Approved account ownership and payer rules; reconciled accounting examples. | DEC-05 | Pending |
| DEC-10 | Choose anonymous pharmacy sale policy: require a canonical invoice for every sale; permit a facility-policy exception with a traceable sale document; or adopt another legally approved model. | Existing pharmacy POS sales and current invoice/payment foundations. | Determines patient attribution, receipt obligations, audit records and POS integration. Blocks Phase 4 pharmacy billing policy and related workflow. | Finance, Legal/Compliance, Clinical | Approved facility policy, sale-document, receipt and audit requirements; test cases. | DEC-09 | Pending |

### DEC-07 options

#### Option A — `MVS-{FACILITY_INITIALS}-{SEQUENCE}`

Examples: `MVS-FMC-001`, `MVS-FMC-002`, `MVS-KMC-001`.

- Facility-specific sequential numbering.
- The first registering facility determines the permanent visible identifier.
- Sequence begins at `001` independently for each tenant.
- The patient retains the original identifier when visiting another facility.
- This is the current migration 161 behavior, not an approved product choice.

#### Option B — `MV-XXXX-XXXX`

- Platform-wide identifier.
- Random or collision-resistant allocation.
- Does not reveal the registering facility.
- Independent of tenant numbering.
- Would require an explicitly designed migration and compatibility strategy; it is not implemented by migration 161.

#### Option C — Hybrid

A hybrid may combine a human-friendly public identifier with an internal or facility namespace only if stakeholders explicitly approve a single canonical architecture, resolution rules and migration strategy. It must not create two competing public standards.

#### Migration 161 governance

Migration 161 is part of the current code baseline and implements Option A behavior, including allocation/backfill logic. Do not modify it, add another identifier schema or generator, run a backfill, create an alias migration, or implement dependent identity features while DEC-07 remains deferred. If stakeholders choose to retain or replace MVS, first record the choice and assess existing identifiers, references, FHIR mapping, merge behavior, uniqueness and rollback implications. Any hosted migration/backfill requires separate environment authorization.

## DEC-03 — Department routing authority

**Selected by user direction recorded 2026-12-04.** The selection is the option already exercised
by the Phase 2 implementation, so no schema rework is implied:

- **Authoritative routing key:** `department_requests.department_id`, tenant-scoped and validated
  against an enabled department in the same facility; `unit_id` is optional and must belong to that
  department.
- **Compatibility key:** `routing_code` (`nursing`, `maternity`, `laboratory`, `imaging`,
  `pharmacy`, `theatre`, `procedure`, `finance`, `records`, `other`) remains the queue-facing
  compatibility mapping for legacy `/work-queues/:department` links and for routing that has no
  department row yet. `/work-queues/:department` keeps returning its existing `items` and
  additionally returns the matching `requests`.
- **Deprecation policy:** the routing code is derived from, and must agree with, the department
  catalogue for new requests; removing or renaming a routing code requires a migration that
  backfills affected requests and updates the compatibility map. No request is routed by enum
  alone when a department row exists.
- **Queue contract:** `GET /department-queues` and `GET /department-queues/:departmentId` are the
  authoritative queues; the legacy path is a compatibility surface, not a second source of truth.

**Evidence:** migration `171_department_requests.sql`; `apps/api/src/routes/department-requests.ts`;
`apps/api/src/routes/workflow.ts`; `tests/integration/department-requests-api.test.ts`
(cross-tenant isolation, wrong-department denial, compatibility queue) and
`tests/e2e/department-requests.spec.ts` (cross-department journey).

**Still required:** the named Clinical, Operations and Security sign-off with an approved department
catalogue for the production facility set. Until it is recorded, this selection authorizes the
implemented engineering contract only — not a production routing migration, department backfill or
hosted deployment.

## Phase 1 disposition — designation workflow deferral

The `staff_designations` manual/credential-synchronized write and verification workflow is
**accepted as deferred for Phase 1 scope** by user direction recorded 2026-12-04, completing the
2026-12-03 deferral. Designation rows remain non-authoritative, no write or verification endpoint is
added, and any future workflow needs a separately approved clinical credential mapping. The review
row RBAC-REV-07 and the conditions of acceptance are recorded in
[`docs/security/PHASE1_RBAC_ACCEPTANCE_REVIEW.md`](../security/PHASE1_RBAC_ACCEPTANCE_REVIEW.md#designation-deferral-acceptance-rbac-rev-07).
Named clinical sign-off of the disposition is still outstanding.

## Supplemental audit follow-ups

These are questions from `docs/architecture/medveris-platform-enhancement-audit.md`, not new DEC approvals. The audit's production incident timestamp is 2026-11-07; its report date is not stated. Audit findings are historical until verified. Current-code references below establish repository surfaces only, not hosted behavior, external provider readiness, or stakeholder acceptance. No production/staging checks or live transactions were performed.

| ID | Audit-reported question | Current repository evidence | Current status and safe next step |
|---|---|---|---|
| AUD-01 | Production database authentication failure and authorized credential-recovery procedure. | The audit reports a Neon authentication failure after a compute restart. This repository inspection did not contact or query production. | Historical/unverified; production operation remains out of scope. An authorized operator must verify current status and use the approved recovery procedure. |
| AUD-02 | Whether the organization `owner` role has excessive facility-wide authority. | `packages/authz/src/index.ts` maps `owner` to `facility_admin`; the existing role bundle remains authoritative while Phase 1 is shadow-only. | Review with DEC-01/02 owners and the independent Phase 1 reviewers. Do not alter the legacy implication or enable enforcement without approval. |
| AUD-03 | LivePay API access, endpoint behavior and credential readiness. | LivePay adapter, integration registry and integration tests exist in the current branch. No provider credential or external endpoint was checked. | Repository support exists; operational readiness remains unverified. Use mocks or an explicitly verified non-transactional test method; no live charge or credential change. |
| AUD-04 | Whether and when Yo! Payments should be enabled as fallback. | Yo! adapter, configuration and tests exist; code describes production access as requiring separate verification. | No activation decision or external readiness evidence is recorded here. Keep changes and real collections disabled absent separate approval. |
| AUD-05 | Whether facility-wide administration should be split into unit-level administrative boundaries. | Scoped membership/role infrastructure exists, but `facility_admin` is a broad legacy role and shadow responsibility data is not authoritative. | Overlaps DEC-01/02 and Phase 1 contextual-scope review. Owner disposition and negative scope evidence are required before changing role behavior. |
| AUD-06 | Sensitive-data exclusions and approval thresholds for import/export. | Data-exchange routes, migrations 109/113 and integration tests exist in the current branch. | The audit's assertion that this capability was absent is not current; specific field exclusions, approval thresholds and complete unit/tenant coverage remain unverified. Review with Privacy/Security and add explicit acceptance criteria before any expansion. |
| AUD-07 | Whether Turnstile applies to login, registration, both or neither. | No Turnstile implementation was found in the inspected application code; references were limited to the audit report. | Scope and owner decision are unresolved. Keep out of implementation until an owner confirms need and accessibility/abuse requirements. |
| AUD-08 | Whether LivePay supports recurring/tokenized charges and how renewals should work if it does not. | Subscription checkout/services and provider integration tests exist. No external provider capability was independently verified. | External capability and finance policy remain unverified. Do not implement automatic recurring charges or issue real transactions without explicit approval. |
| AUD-09 | When a policy change is material and which users must re-accept. | Migration 108, legal acceptance APIs, re-acceptance UI and tests implement versioned append-only acceptance. | The audit's claim that re-acceptance was absent is stale for this branch. Legal/product criteria for material changes and re-acceptance remain an owner decision. |
| AUD-10 | The authorized model for cross-organization patient linking, consent and record exchange. | `canReceiveExchange` enforces clinical-read permission, matching tenant ID and MFA; data-exchange schema/routes/tests exist. This does not establish a cross-organization patient-linking or consent policy. | Policy and end-to-end authorization remain unverified. Resolve with Clinical/Privacy/Interop owners before changing sharing or identity-linking behavior. |

This register is a provenance and gap crosswalk only. It does not expand the approved implementation scope, add DEC-11–DEC-20, resolve any question, or authorize production/staging access.

## Assumption references

ASM-01, ASM-09, ASM-10 and ASM-11 were not found in the inspected tracked roadmap, decision register or available audit material. Their source text and owner must be identified before assigning an option, status, consequence or implementation dependency. Do not infer or approve assumptions from identifier labels alone.

## Historical record (superseded)

The previous version of this document recorded DEC-01–DEC-10 as approved per user direction, said the user identified Tom Developer as a delegated approver, and treated MVS as the selected DEC-07 option. The user later explicitly selected pending status for all ten decisions and deferred DEC-07. The previous statement is preserved here for audit history only and must not be used as approval evidence.

No staging or production operations, hosted migrations, backfills, deployment, release or merge are authorized by this decision register.

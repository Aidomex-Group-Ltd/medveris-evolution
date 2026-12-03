# Medveris Enhancement Roadmap

- **Document owner:** Medveris Product and Engineering
- **Status:** Working implementation roadmap; not blanket implementation authorization
- **Last updated:** 2026-12-03
- **Revision:** 10
- **Current implementation branch:** `feat/enhancements-implementation`, based on `origin/master` at `555808f097bf3010665bcff744b9060b947db02e`
- **Implementation baseline inspected:** `origin/master` at `555808f097bf3010665bcff744b9060b947db02e`
- **Controlled implementation briefing reconciled:** 2026-12-03

## Document governance

This is the authoritative working roadmap for remaining Medveris enhancements.

- A decision is approved only after the named owner records a choice and required evidence in an approved decision log.
- A migration, implementation branch, audit recommendation or roadmap statement is not product approval.
- Existing migrations cannot silently substitute for a patient identifier, billing or governance decision.
- Implementation findings must be reconciled with the current branch and migrations. Dated audit findings are historical until corroborated.
- A phase is complete only when every exit criterion is evidenced against a named commit and test run.
- Feature work may proceed only within an explicit phase authorization.
- Staging and production operations require separate authorization. This document authorizes neither.
- The controlled implementation briefing supplied 2026-12-03 is process guidance, not a source of technical or stakeholder approval.
- The latest user decision keeps DEC-01–DEC-10 pending and explicitly defers DEC-07; no product option is approved.
- Implementation progress, when formally authorized, must be recorded in `docs/implementation/ENHANCEMENTS_IMPLEMENTATION_LOG.md` and committed one verified step at a time.

### Phase 0 decision record

The current decision register in [`docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md`](docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md) records DEC-01 through DEC-10 as pending. The user explicitly deferred DEC-07. A prior log entry asserting approval is retained as historical but is superseded by this later instruction. That entry names Tom Developer based on earlier user-reported delegation; the authority is unverified and is not approval evidence. These decisions do not authorize staging or production operations.

### Evidence labels

| Label | Meaning |
|---|---|
| **Verified** | Confirmed from the named source, migration, test or commit. |
| **Audit reported** | Reported in a dated audit; treated as historical until confirmed against repository state. |
| **Partially implemented** | Some components exist, but required scope or enforcement is absent. |
| **Missing** | Required functionality is not present in the inspected repository state. |
| **Unverified** | Environment or hosted-system evidence is insufficient. |
| **Decision required** | Requires an accountable owner decision before implementation. |

---

# A. Executive summary

## Purpose

The programme is intended to consolidate Medveris authorization, departmental work, patient identity and discovery, universal billing, navigation and release controls while preserving the existing Master Patient Index (MPI), clinical record, audit/outbox, FHIR facade, DICOMweb/PACS, billing and tenant-isolation foundations.

## Overall status

**The platform is not enhancement-release ready.**

- Core clinical, MPI, finance, RLS, audit, FHIR and DICOM surfaces exist.
- Phase 0 decisions DEC-01–DEC-10 are pending. The latest user response explicitly selected pending status and deferred DEC-07; a prior approval claim is superseded and is not approval evidence.
- Phase 1 shadow-mode core engineering is implemented through responsibility/grant lifecycle, scope-aware persisted composition, capability reporting and expiry processing. The `staff_designations` write/verification workflow is explicitly deferred by the user; independent Security/Product/Clinical review and formal acceptance remain pending. Enforcement is disabled.
- Phase 2 now has a persistence foundation plus request/queue API, lifecycle, negative authorization tests and department-queue UI. DEC-03 routing authority remains pending, so the routing model is implemented engineering, not an approved product decision; department-queue E2E and escalation-runner evidence remain outstanding.
- Migration 161 implements MVS patient identifiers on the current implementation baseline; draft enhancement-branch migrations that also use 161 are not compatible with this base and must not be copied as-is.
- Patient workspace/discovery, universal billing, six-area navigation and canonical route enforcement are incomplete.
- Staging and production release evidence for the enhancement scope does not exist.

## Major achievements

1. Global patient MPI, facility/tenant links and legacy public-ID resolution.
2. Duplicate candidate review and explicit merge workflow.
3. Session/MFA/CSRF, forced tenant RLS and transaction-local actor context.
4. Encounter, queue, diagnosis, maternity, theatre, pharmacy, laboratory, imaging and finance foundations.
5. Invoice, payment, refund, mobile-money and pharmacy POS foundations.
6. FHIR R4 read facade and DICOMweb/PACS integration surfaces.
7. Hash-chained audit/outbox and append-only clinical versioning foundations.
8. A role/permission matrix and test suite for existing authorization behavior.

## Governance status

The latest user response keeps DEC-01 through DEC-10 pending and defers DEC-07. A previous decision-log entry asserted approval and named Tom Developer as delegated approver based on earlier user-reported delegation; that assertion is superseded as current approval status and is not independently authenticated. Migration 161 already implements an MVS facility-sequential identifier, but its existence is not authorization to retain, replace, extend, backfill, or build dependent features on that architecture.

## Next recommended action

1. Review the Phase 1 shadow lifecycle, scope controls and parity evidence with Security, Product and Clinical owners.
2. Record formal Phase 1 acceptance only after the remaining contextual parity review is complete.
3. Keep responsibility enforcement disabled until the review is recorded; no hosted deployment or migration is authorized.

# B. Current implementation baseline

## B.1 Database schema and migrations

**Verified**

- PostgreSQL with migration-led schema in `packages/db/migrations/`.
- The implementation base used for the initial roadmap ends at migration `161_patient_identification.sql`; this implementation branch now contains migrations 162–170 for shadow-only RBAC.
- Critical tables use forced RLS and transaction-local actor context.
- Migration `001_foundation.sql` establishes global `patients`, tenant links and the clinical foundation.
- Migration `025_patient_merge.sql` establishes duplicate and merge behavior.
- Migration `034_workflow_billing_mobile_money.sql` establishes encounter requests and invoice foundations.
- Migration `040_pharmacy_pos.sql` establishes pharmacy POS foundations.
- Migration `160` reasserts RLS on master pricing tables.
- Migration `161` implements MVS patient identification.
- Implementation migrations `162`–`166` add responsibility metadata, staff designations, shadow responsibility assignments, permission-grant records, access-review events, scoped review policies, and security-definer synchronization/reconciliation for legacy memberships and approved role grants. They have been applied only to the local synthetic `medveris_test` database.
- Implementation migrations `167`–`170` add controlled manual lifecycle metadata and transition guards, a restricted expiry-job function, membership/scope guards, and compatibility for exchange-owned legacy synchronization. They have been applied only to the local synthetic `medveris_test` database.

**Partially implemented**

- Migration `161_patient_identification.sql` is present on the implementation baseline and implements an MVS identifier slice; DEC-07 is pending, so this code is not an approved product decision.
- Migrations `162`–`170` persist and maintain shadow-only responsibility/grant records, enforce manual lifecycle transitions and request scopes, and provide expiry processing. Runtime authorization does not consume these records, and hosted migration state is unverified.
- Migrations `171` (persistence), plus the Phase 2 API, domain transitions and department-queue UI in `apps/api/src/routes/department-requests.ts`, `packages/domain/src/workflow.ts`, `packages/contracts/src/index.ts` and `apps/web/src/pages/WorkQueuePage.tsx`. Applied/tested only against local synthetic `medveris_test`.
- The separate earlier enhancement worktree contained draft migrations numbered `161_flexible_rbac.sql`, `162_departmental_requests.sql` and `163_patient_number_and_aliases.sql`; these were not part of this baseline and were not copied. Any new migration must follow the actual baseline, where 161 is already used.

**Missing**

- No additional Phase 1 lifecycle schema is identified as missing from the current implementation branch; hosted migration state and production/staging use remain unverified and unauthorized.
- Department request API, lifecycle, route authorization, queues, UI and due/escalation processing.
- Approved patient workspace/discovery and alias tables.
- Universal customer/payer, invoice terms, receipt snapshot and document-number migrations.

Relevant references:

- `packages/db/migrations/001_foundation.sql`
- `packages/db/migrations/025_patient_merge.sql`
- `packages/db/migrations/034_workflow_billing_mobile_money.sql`
- `packages/db/migrations/040_pharmacy_pos.sql`
- `packages/db/migrations/142_global_patient_link_scope.sql`
- `packages/db/migrations/160_reenable_price_catalogue_rls.sql`
- `packages/db/migrations/171_department_requests.sql`
- `packages/db/migrations/162_rbac_responsibility_shadow.sql`–`170_rbac_sync_lifecycle_compat.sql`
- MVS migration: `packages/db/migrations/161_patient_identification.sql` (introduced by `0b3bc72`, present in baseline `555808f`)

## B.2 Patient identity and MVS

**Verified on implementation baseline `555808f`**

The branch implementation includes:

- A patient-number format constrained to `MVS-[A-Z]{3}-[0-9]{3,}`.
- A per-tenant prefix and sequence table.
- Transactional sequence allocation.
- Concurrency-safe insert allocation.
- Prefix uniqueness and permanent-prefix protection.
- Duplicate prevention through a unique patient-number index.
- Backfill from the first facility registration/link.
- Retention of UUID and legacy `public_id`.
- FHIR Patient identifier exposure for MVS and legacy public ID.
- UI identifier display/copy behavior.
- Merge preservation behavior.

**Not verified**

- Migration application to any hosted database.
- Production or staging backfill results.
- Whether any implementation commit has an end-to-end merge test.
- Whether a later identity decision replaced this branch's MVS architecture.

**Missing enhancement scope**

- Alias resolution strategy.
- Shared discovery UI/API.
- Capability and context-based search.
- Workspace route and merge redirects.
- Visibility matrix, consent/proxy/break-glass integration.
- Discovery rate limiting and audit.

## B.3 Authorization and RBAC

**Verified**

- 47 roles and existing permission bundles in `packages/authz/src/index.ts`.
- Implied roles, scoped memberships and role grants.
- Session, CSRF and MFA controls.
- Forced RLS and transaction actor context.
- Existing canonical authorization matrix and unit tests.
- Platform operator and break-glass flows.

**Partially implemented**

- Department/unit scope exists in memberships and some route logic.
- Role grants support expiry and approval but effective grant scope is incomplete.
- The implementation branch contains `legacyResponsibilitySnapshotsForRoles`, `compareLegacyPermissionBundle` and `responsibilityShadowForRoles`; all are **shadow analysis only** and do not authorize any request.
- A versioned catalog, candidate/compatibility-exception role map, tenant-RLS shadow assignment schema and audit triggers exist. Migration-only reconciliation and source-change synchronization are idempotent for mapped candidates; user-managed assignment APIs now support request, independent decision, revocation and expiry as shadow records.
- `staff_designations` has tenant-filtered persistence and audit triggers but no manual write/verification API or sync from credentials. The user explicitly deferred that workflow on 2026-12-03; designation records do not grant authorization.
- Migrations `167`–`170` and four lifecycle endpoints implement requested/approved/rejected/revoked/expired responsibility and permission-grant shadow records, independent review, active-membership checks, scope validation, duplicate prevention, audit writes and scheduled expiry.
- `GET /me/capabilities` reports the current legacy permission bundle, candidate responsibility projection, stored assignments, grants, scopes and shadow composition. The request-scoped shadow context is loaded only for this GET route. The existing read-only `/admin/access-review` API and Content governance UI include responsibility, permission-grant and access-review audit records.
- `composePersistedResponsibilityShadow` compares stored active assignments and approved grants with the legacy permission ceiling, reports scope violations and drift, and applies deny precedence in a non-enforcing projection.
- Focused Phase 1 tests, typecheck, targeted ESLint and the web build pass on the current implementation tree; the exact tested implementation commit and results are recorded in the implementation log.
- Separate enhancement-worktree drafts contain permission-bearing catalog definitions, assignment tables and composition; these have not passed this branch's validation and must not be copied wholesale.

**Missing**

- Independent Security/Product/Clinical review of responsibility permission partitioning and contextual actor/resource parity.
- Designation write/verification workflow is deferred by user direction; any future workflow requires a separate clinical governance decision and credential-source mapping.
- Canonical protected-route decision point.
- `app.has_permission` and `app.in_scope` enforcement across routes/RLS.
- Enforcement conversion of protected routes and ongoing parity monitoring; these are Phase 6 scope, not prerequisites for reporting Phase 1 shadow state.

Enforcement must remain disabled until shadow parity is demonstrated and approved.

## B.4 Department workflows

**Verified**

- Encounter and queue foundations.
- `care_recommendations` with target department enum: laboratory, imaging, theatre, pharmacy, procedure and other.
- `department_id` exists in some workflow data.
- Clinical orders, prescriptions, pharmacy dispensing and finance routes exist.
- Existing `/work-queues`/department routes may exist at compatibility level.

**Missing or partial**

- Migration 171 provides the request-kind persistence model, but no API currently creates, lists, transitions or assigns those requests.
- `care_recommendations.encounter_id` is `NOT NULL`; standalone requests cannot use this model safely.
- Nursing, maternity, finance and records queues are not represented as complete request queues.
- Assignment/ownership, due dates and escalation are incomplete.
- Prescription/referral/order references are not standardized into one routing envelope.
- Department queue API/UI and `/work-queues/:department` compatibility require explicit implementation and tests.

## B.5 Billing and finance

**Verified**

- Service catalogue and price lists.
- Invoices, invoice items, payments and refund foundations.
- Registration billing, claims and mobile-money request handling.
- Pharmacy POS route and sales model.
- Subscription and SaaS billing remain separate in migrations and services.

**Partially implemented**

- Invoice payment/reversal behavior.
- Standalone invoice support.
- Pharmacy POS can create sales but not a complete canonical invoice/receipt snapshot.
- Diagnostics/radiology can be billed through encounter and invoice paths.

**Missing**

- Due dates, service periods and payment terms.
- Financial customer/payer accounts.
- Patient, corporate and insurer account scope.
- POS-to-canonical-invoice integration.
- Standalone diagnostics invoice integration.
- Receipt snapshots, PDFs and expiring share links.
- Concurrency-safe document numbering.
- Facility deposit, instalment, proration and rounding policies.
- Ageing, reminders, renewal, reconciliation and universal states.
- BILL-EX-01 through BILL-EX-15 normative examples.

## B.6 UI and navigation

**Verified**

- React SPA with `@medveris/ui`.
- One current navigation model in `apps/web/src/lib/nav.ts`.
- 14 desktop sections and 5 mobile tabs.
- Role/module filtering and legacy route inventory.

**Missing**

- Six-area navigation: Home, Patients, Care, Departments, Finance and Administration.
- Composed role-aware home contract.
- Patient, department, finance and administration workspaces.
- Legacy URL redirect matrix.
- Navigation parity tests.
- Formal accessibility/responsive/keyboard acceptance.

The 14-section navigation is the current intended model and must be deliberately migrated, not treated as an accidental defect.

## B.7 Interoperability

**Verified**

- FHIR R4 read facade and API routes.
- Patient identifier and legacy public-ID mapping where implemented.
- DICOMweb/PACS integration adapter and verification tooling.
- Terminology facade.
- Existing authorization middleware and RLS.

**Missing or incomplete**

- Responsibility/permission conversion for FHIR and DICOMweb.
- Canonical authorization decision point.
- Terminology mapping acceptance evidence.
- Tenant and purpose-based patient discovery controls.
- Interoperability access-review policy.
- Conformance and partner acceptance evidence.

## B.8 Testing

**Verified latest baseline**

The recorded Phase 0 suite baseline is commit `38841f9d4f71b1f0b4a30bd0ea1d9a1365eaf4b6`.

| Check | Result |
|---|---|
| `npm run typecheck` | Passed |
| `npm run lint` | Passed |
| Vitest unit | 67 files, 624 tests passed |
| Vitest integration | 54 files; 471 passed, 1 failed |
| Full configured Vitest | 1,095 passed, 1 failed |

The integration baseline used disposable PostgreSQL 16.6 and synthetic `medveris_test`; no hosted database or production secret was used. The reproducible failing test is `tests/integration/subscription-checkout.test.ts`: expected plan name `Advanced`, received plan name `Professional` for plan code `advanced`.

This is the Phase 0 full-suite baseline; it is not a claim that every later suite or branch is green. MVS-specific test evidence for baseline `555808f` is separately recorded in `docs/operations/MVS_PATIENT_IDENTIFICATION.md`.

**Latest focused Phase 2 verification**

Verified against commit `c0e65ef` (`feat(phase-2): add departmental request persistence`), after migration 171 was applied only to local synthetic `medveris_test`.

| Check | Result |
|---|---|
| `tests/integration/department-requests.test.ts` | 1 file, 3 tests passed |
| `npm run typecheck` | Passed |
| Targeted ESLint on the integration test | Passed |
| `git diff --check` | Passed |

This was the persistence-schema baseline. The Phase 2 API, lifecycle, queues and UI are verified separately below.

**Latest focused Phase 2 API verification**

Verified locally with migration 171 present and the synthetic `medveris_test` database; `npm ci` was installed in the enhancement worktree.

| Check | Result |
|---|---|
| `tests/integration/department-requests-api.test.ts` | 1 file, 10 tests passed |
| `tests/integration/workflow-payments.test.ts` | 1 file, 13 tests passed (`/work-queues` compatibility) |
| `tests/integration/department-requests.test.ts` | 1 file, 3 tests passed |
| `npm run typecheck` | Passed |
| Targeted ESLint on changed files | Passed |

The new suite covers standalone request creation without an encounter, idempotent replay, clinical-request canonical-record validation, wrong-department read/transition denial, assignment, accept/start/complete with stale-version conflicts, terminal-request protection, queue overview/detail, `/work-queues/:department` compatibility and cross-tenant isolation. The UI was typechecked and linted but not rendered in a browser. The full repository/release suite was not run.

**Existing test infrastructure**

- Unit: `tests/unit/`
- PostgreSQL integration: `tests/integration/`
- Playwright E2E: `tests/e2e/`
- Migrations/gates/smoke scripts in `scripts/`

**Missing tests**

- Responsibility catalog and assignment lifecycle.
- Shadow parity and effective actor composition.
- Department request E2E journeys across departments and the escalation runner.
- Patient workspace, visibility and discovery.
- Universal billing calculation/idempotency/snapshots/numbering.
- Workflows A-G.
- Department queue and finance E2E.
- Accessibility and formal WCAG checks.

# C. Phase status dashboard

| Phase | Name | Status | Primary dependency | Exit criterion |
|---|---|---|---|---|
| 0 | Governance, approvals and baseline | **DEC-01–10 pending; DEC-07 deferred; not approved** | Owner decisions and evidence | Each decision has an accountable owner, recorded disposition and required evidence; baseline and known test finding documented |
| 1 | RBAC and responsibility foundation | **Shadow-mode core implemented; designation workflow deferred by user; independent review and formal acceptance pending; enforcement off** | DEC-01/02 pending; no further authority-model changes or acceptance until resolved | Lifecycle, persistence, scope, expiry, `/me`, access-review and shadow tests pass; designation deferral and Security/Product/Clinical review of mapping/contextual parity are recorded; enforcement remains off |
| 2 | Departmental requests and workflows | **API, lifecycle, queues and UI implemented; DEC-03 pending, escalation runner and queue E2E outstanding** | Phase 1 shadow completion; DEC-03 | Request kinds/transitions, standalone support, queues and negative authorization tests pass |
| 3 | Patient identity, discovery and workspace | **Existing MVS identifier slice; DEC-07 deferred and remaining scope incomplete** | DEC-07/08 pending; Phase 2 | Authorized identifier/alias architecture is recorded; workspace/discovery/visibility/consent/merge tests pass |
| 4 | Universal billing | **Legacy billing exists; enhancement scope incomplete** | DEC-05/09/10 pending and finance approval | Single invoice engine, policy, documents, terms and reconciliation pass |
| 5 | UI consolidation | **Not started** | DEC-06 and Phases 2-4 | Six-area navigation, workspaces, redirects, parity and accessibility pass |
| 6 | Authorization enforcement and interoperability | **Not started** | Shadow parity and Phase 5 | 100% protected-route/RLS coverage; FHIR/DICOM/terminology tests pass |
| 7 | Staging and release readiness | **Not started** | Phases 1-6 gates | Synthetic staging, E2E, rollback/restore/monitoring evidence; separate production authorization |

# D. Phase 0 — Governance and decisions

DEC-01 through DEC-10 are tracked below. **Current status: every decision is pending; DEC-07 is deferred.** The latest explicit user response supersedes the earlier log's approval assertion. The prior log names Tom Developer based on user-reported delegation; that authority remains unverified.

| ID | Description | Why it matters | Current status | Required approver | Required evidence | Dependencies | Blocks implementation |
|---|---|---|---|---|---|---|---|
| DEC-01 | Unit of authority: role bundles as a migration bridge, responsibility-based permission assignments, or a hybrid; define which source is authoritative during and after migration | Prevents job title from becoming an overbroad or unreviewed capability | **Pending** | Product, Security, Clinical | Signed decision plus permission catalog, role mapping and parity evidence | None | Further Phase 1 authority-model changes and acceptance |
| DEC-02 | Assignment and scope model: membership-only, temporary/exception `permission_grants`, or a defined combination with department/unit and time bounds | Separates designation, posting and exceptional access | **Pending** | Product, Security, Clinical | Approved responsibility/grant lifecycle and scope rules; negative tests | DEC-01 | Further Phase 1 authority-model changes and acceptance |
| DEC-03 | Department queue identity: legacy routing enum, authoritative `department_id`, or a compatibility mapping between both | Ensures requests route to real departments and remain auditable | **Pending** | Clinical, Operations, Security | Approved department catalog, routing contract and migration compatibility evidence | DEC-01/02 | Phase 2 API, routing and queue work |
| DEC-04 | Patient workspace route and identity key: `/patients/:publicId`, another stable key, or a compatibility route strategy; preserve encounter deep links | Creates one canonical patient context without breaking existing references | **Pending** | Product, Clinical, Privacy | Route/alias decision, deep-link and merge tests | DEC-07/08 | Phase 3/5 patient workspace and route work |
| DEC-05 | Care billing terms: facility-care invoice terms/service periods and recurring-care agreements, per-service billing, or another approved model; keep SaaS billing separate unless explicitly decided | Separates care billing from platform subscriptions | **Pending** | Finance, Product, Legal | Approved accounting examples, terms and lifecycle policy | None | Phase 4 finance schema and workflows |
| DEC-06 | Primary navigation: six areas (Home, Patients, Care, Departments, Finance, Administration), retain the current 14-section model, or another approved information architecture | Defines the UI migration and composed workspaces | **Pending** | Product, UX, Clinical/Operations | Approved information architecture, route inventory and parity plan | DEC-04 | Phase 5 navigation migration |
| DEC-07 | Patient identifier format and namespace: Option A MVS facility-sequential, Option B platform-wide MV, Option C an approved hybrid, or defer pending evidence | Determines allocation, usability, privacy, interoperability and migration safety | **Deferred — no option approved** | Product Owner, Clinical Safety, Security/Privacy, MPI/Interop | Explicit owner decision; compatibility, migration, privacy and interoperability assessment | DEC-08 | All new identifier schema/generator/backfill and identifier-dependent Phase 3 work |
| DEC-08 | Patient identity aliases: keep immutable `public_id` as a resolvable legacy/system alias, replace it, or define another versioned alias policy | Preserves old cards, links and FHIR identifiers | **Pending** | Product, MPI/Interop, Privacy | Alias resolution and merge policy plus compatibility tests | DEC-07 | Phase 3 alias, route and merge work |
| DEC-09 | Customer/payer account scope: patient, corporate and insurer accounts, patient-only scope, or another explicitly bounded account model | Separates patient, payer and account scope | **Pending** | Finance, Product, Legal | Approved account ownership, payer and reconciliation examples | DEC-05 | Phase 4 financial-account schema and workflows |
| DEC-10 | Anonymous pharmacy sale policy: require canonical invoice for all sales, permit a facility-policy exception with a traceable sale document, or another legally approved model | Determines whether a traceable invoice/receipt is mandatory | **Pending** | Finance, Legal/Compliance, Clinical | Approved facility policy, document and audit requirements | DEC-09 | Phase 4 pharmacy POS billing policy |

## DEC-07 — Patient identifier format and namespace

DEC-07 is **deferred**. The latest user response explicitly selected this status; no identifier option is approved.

### Option A — MVS facility-sequential

`MVS-{FACILITY_INITIALS}-{SEQUENCE}`, for example `MVS-FMC-001`, `MVS-KMC-001`.

- Facility-specific sequential numbering.
- First registering facility determines the visible permanent identifier.
- Sequence starts independently per tenant.
- The patient retains the original identifier when visiting another facility.
- The user's earlier preference for this option is a proposed product preference only, not formal authorization.

Migration `161_patient_identification.sql` already implements this architecture in the current baseline. It derives prefixes, protects them against change and backfills existing patients. Its presence and historical local-test evidence do not authorize retaining, replacing, extending, or backfilling the architecture.

### Option B — platform-wide MV identifier

`MV-XXXX-XXXX`.

- Platform-wide, random or collision-resistant allocation.
- Does not reveal the registering facility.
- Independent of tenant numbering.
- Requires an explicit generation, collision, namespace and alias strategy.

### Option C — Hybrid architecture

A hybrid may use a public memorable identifier plus a hidden/facility namespace or alias, but only after stakeholder approval. It must not be implemented as two competing simultaneous standards.

### DEC-07 consequences

- Migration 161 is the existing implementation baseline, not an approved product standard. Preserve it without alteration while DEC-07 is pending.
- Do not add any identifier schema, generator, backfill, alias migration, replacement format, or dependent identity feature until the authorized decision is recorded. Do not run hosted operations without separate environment authorization.
- Ignore incompatible draft migration 161 files from the separate enhancement worktree; new migrations must continue from this baseline.
- DEC-08 is also pending; do not assume a final alias policy from existing `public_id` behavior.

# E. Phase 1 — RBAC and responsibility foundation

## Proposed target architecture (DEC-01/02 pending)

The following responsibility-based model remains a proposal until DEC-01 and DEC-02 are resolved. Existing shadow-only work does not make the target authoritative.

The target separates:

1. Professional designation.
2. Operational responsibility.
3. Primary membership posting.
4. Department/unit scope.
5. Temporary or exceptional permission grants.
6. Effective composed permissions.

Required concepts:

- `responsibilities`
- `staff_responsibilities`
- `staff_designations`
- `permission_grants`
- optional `access_review_events`
- Tenant RLS and audit triggers
- Scope constraints
- Role-to-responsibility mapping
- Idempotent legacy backfill
- Shadow comparison
- Effective actor composition
- `/me` capabilities and scopes
- Read-only access-review API/UI

`staff_designations` currently has tenant-filtered persistence and audit triggers only. A manual write/verification lifecycle or sync from credentials is not implemented; the user explicitly deferred this workflow on 2026-12-03. It remains non-authoritative and must not be added without a separately approved clinical credential mapping.

## Shadow-only status

The branch contains a versioned descriptive responsibility catalog (RBAC-002), shadow-only legacy-role mapping (RBAC-003), a conservative permission projection (RBAC-004), tenant-scoped persistence/reconciliation (RBAC-005), read-only capability/access-review reporting (RBAC-006), persisted shadow composition/drift reporting (RBAC-007), and controlled lifecycle/scope/expiry/session reporting (RBAC-008). Candidate responsibility bundles contain only permissions shared by every mapped legacy role; remaining permissions stay in a per-role compatibility set. Existing role permission bundles remain authoritative. Migrations 162–170 persist and maintain non-authoritative shadow data; the expiry job can only invoke the narrowly scoped database function. `staff_designations` is tenant-filtered and audited, but remains table-only: the user explicitly deferred its write/verification workflow pending a separately approved clinical credential mapping. `legacyResponsibilitySnapshotsForRoles` in commit `7bc10d6` is only a shadow projection and does not constitute authorization enforcement.

The lifecycle APIs are `POST /admin/responsibilities`, `/admin/responsibilities/:id/decision`, `/admin/permission-grants`, and `/admin/permission-grants/:id/decision`. Requesters require `role_grant.request`; reviewers require `role_grant.approve`. The database enforces legal transitions, immutable request details, independent approval/rejection, active requester/target membership, scoped-record requirements and deduplication. API scope validation constrains requested scope to the active facility, requester and target membership. Approved allow grants cannot exceed the target membership's legacy permission ceiling. The jobs runner expires due records every five minutes through `app.expire_rbac_shadow_records()`.

The scope-aware composition is attached to request context only for `GET /me/capabilities`. No route authorization, role resolution or RLS decision consumes it. Automated Phase 1 verification passes on the implementation commit recorded in `docs/implementation/ENHANCEMENTS_IMPLEMENTATION_LOG.md`; independent review of permission partitioning and contextual parity remains outstanding. This engineering completion is not formal Phase 1 acceptance.

Enforcement, privilege escalation and migration of route policy must remain disabled until:

- catalog and role mapping are reviewed;
- shadow parity has no unexplained differences;
- negative scope and tenant tests pass;
- Security/Product/Clinical reviewers approve the evidence.

## Exit criteria

- Every current role maps to a reviewed responsibility bundle or a documented compatibility exception.
- Assignment/approval/revoke/expiry lifecycle passes lifecycle tests.
- Backfill is idempotent and reconciles counts.
- Deny overrides and allow ceilings pass unit tests; API and database scope containment, including target-membership scope and direct-write negatives, must be independently verified.
- `/me/capabilities` and access review expose the legacy baseline, candidate projection, persisted rows and audit evidence read-only.
- Permission-bundle shadow parity report is attached to a named commit; it is not contextual or route-level parity.
- The deferred `staff_designations` workflow has an explicit product/clinical disposition and cannot be used to infer authorization.
- Security/Product/Clinical review of the catalog, mapping, scope behavior, lifecycle evidence and contextual parity is recorded.
- No request authorization or RLS decision consumes shadow state. Phase 1 introduces no RBAC enforcement flag; any future enforcement must default off and receive separate approval.

## Phase 1 acceptance review checklist

This checklist is the evidence handoff for the independent review required before further Phase 2 API, lifecycle or queue work. Test results are evidence, not reviewer approval. Review against implementation commit `7ceaf17512e52c8c83ec518f19edc97b33a200fc`; record reviewer name, role, date, outcome (`Approve`, `Reject` or `Defer`), evidence reference and findings for each row.

| ID | Review gate | Required reviewer(s) | Evidence to inspect | Current evidence and remaining work | Review record |
|---|---|---|---|---|---|
| RBAC-REV-01 | Catalog and legacy-role mapping | Product, Security, Clinical | `packages/authz/src/responsibilities.ts`, `legacy-role-responsibilities.ts`, `responsibility-shadow.ts`; authorization unit results | 47-role catalog/mapping and compatibility exceptions are implemented; confirm responsibility definitions, permission partitioning and clinical semantics | Reviewer/date/outcome/findings pending |
| RBAC-REV-02 | Permission-bundle parity | Security, Product, Engineering | `tests/unit/authz-responsibility-shadow-composition.test.ts`; 130-test focused suite | Automated parity against current legacy role bundles passes; produce and review a named parity report. This is not actor/resource/route parity | Reviewer/date/outcome/report link pending |
| RBAC-REV-03 | Contextual actor/resource parity | Security, Clinical, Engineering | Session composition, actor context and route/RLS decision paths | Not demonstrated across actor, department, unit and resource contexts. `matchesLegacyBundle` is role-bundle equality, not resource-scope parity; scope-qualified responsibility candidates currently participate in the aggregate shadow composition, while only permission-grant effects are reported separately. Confirm the intended reporting semantics, then record expected-vs-observed results for representative contexts and resolve unexplained differences | Evidence and reviewer decision pending |
| RBAC-REV-04 | Lifecycle and separation of duties | Security, Clinical, Product | Lifecycle API routes, migrations 167–170, `content.test.ts`, expiry-job boundary | Request/approve/reject/revoke, self-review denial, duplicate prevention, allow ceiling and expiry tests pass; review approval/revocation transitions and audit evidence | Reviewer/date/outcome/findings pending |
| RBAC-REV-05 | Tenant and scope boundaries | Security, Engineering | Migration 169, `normalizeRbacScope`, `assertRbacScopeWithinMembership`, `responsibility-shadow-rls.test.ts` | Cross-tenant RLS denial and tenant-filtered reads are tested. API handlers check target membership scope on request/approval; review and test residual department/unit combinations | Reviewer/date/outcome/findings pending |
| RBAC-REV-06 | Capability and access-review isolation | Security, Privacy | `apps/api/src/auth/middleware.ts`, `apps/api/src/routes/me.ts`, `/admin/access-review`, `content.test.ts` | Shadow context is loaded only for `GET /me/capabilities`; tests pass. Confirm no request authorization or RLS decision consumes the shadow composition and that review data is appropriately scoped | Reviewer/date/outcome/findings pending |
| RBAC-REV-07 | Designation scope disposition | Clinical, Product | `staff_designations` schema/RLS/audit and the recorded 2026-12-03 user deferral | Manual/credential-synchronized designation workflow is deferred and non-authoritative. Confirm this deferral is acceptable for Phase 1; do not infer clinical authority from the table | Reviewer/date/outcome/findings pending |
| RBAC-REV-08 | Migration, job and enforcement boundary | Security, Operations, Engineering | Migrations 167–170, `apps/jobs/src/rbac.ts`, route/RLS decision paths and migration ledger | Local synthetic test migrations only; jobs role has a narrow expiry-function grant; no RBAC enforcement flag or shadow-based authorization path exists. Confirm no hosted migration/deployment is implied | Reviewer/date/outcome/findings pending |
| RBAC-REV-09 | Database enforcement of target-membership scope | Security, Engineering | Migration 169 trigger and migration 167 RLS policies; responsibility/grant request and decision handlers | Engineering pre-review found that API handlers compare requested scope with the target membership, while the database trigger checks active membership and scope shape but does not independently enforce that containment. RLS checks the requester's scope. Records remain shadow-only; verify the writer boundary or add a DB-level guard and direct-write negative test before any future enforcement | Reviewer/date/outcome/findings pending |

The engineering pre-review is not independent Security/Product/Clinical acceptance. Phase 2 API authorization, lifecycle and queue implementation remain gated until the required Phase 1 reviews are recorded, contextual parity and database scope containment have no unexplained differences, designation deferral is accepted for this scope, and any review-required tests pass on a named commit. The user explicitly directed a schema-only Phase 2 foundation to begin before that review is complete; this does not waive the gate for request authorization or permit shadow-based enforcement. A review rejection or newly discovered gap returns the relevant item to implementation.

# F. Phase 2 — Departmental requests

The canonical routing and queue model is a proposal pending DEC-03. Migration 171 is an existing persistence slice; it does not authorize further API, lifecycle, routing or queue work.

## Required request model

Requests must distinguish:

- Standalone administrative request.
- Clinician-authorised order.
- Prescription.
- Referral.
- Clinical service result follow-up.

Each request requires or may reference:

- Patient and canonical encounter where clinically applicable.
- Request kind and routing code.
- Authorising clinician and authorisation/basis.
- Prescription, referral or order reference.
- Assignee/owner and department/unit.
- Priority, due date and escalation policy.
- Source and idempotency key.
- Audit history and terminal result.

Existing `care_recommendations.encounter_id` is `NOT NULL`; it cannot represent standalone requests without an inconsistent/contrived clinical relationship. Migration 171 adds a separate model with an optional encounter. The remaining work is to integrate the API and queues with that model without fabricating clinical records or replacing canonical orders, prescriptions, referrals or follow-ups.

## Implementation status

Migration `171_department_requests.sql` adds the persistence foundation in `department_requests` and `department_request_events`. It supports patient-level requests with a nullable encounter, authoritative tenant-scoped department/unit references, routing codes, all five request kinds, authorisation basis and clinician, typed references to canonical orders/prescriptions/referrals/follow-ups, assignment, priority, due/escalation fields, idempotency, versioning and an append-only event trail. Database guards verify tenant/patient/department/unit consistency and preserve canonical-record identity. Clinical request kinds require an authorisation basis and a matching canonical record; no clinical record is duplicated.

The API slice is now implemented in `apps/api/src/routes/department-requests.ts`:

- `POST /department-requests` creates standalone or encounter-linked requests, validates department/patient/assignee scope, requires exactly one canonical record for clinical kinds, defaults the authorising clinician, supports `Idempotency-Key` replay and writes audit/outbox/event rows.
- `GET /department-requests` and `GET /department-requests/:id` read by role, routing code, patient, department, assignee, priority, status and overdue filter; events are append-only.
- `PATCH /department-requests/:id` changes priority, due date, instructions and escalation policy under optimistic version checks.
- `POST /department-requests/:id/transitions` enforces domain transitions, department/requester separation of duties, mandatory decline/cancel reasons and terminal immutability.
- `POST /department-requests/:id/assign` assigns or clears an active staff member and records assigned/reassigned events.
- `GET /department-queues` and `GET /department-queues/:departmentId` expose authoritative `department_id` queues; `/work-queues/:department` now also returns `requests` for laboratory, imaging, theatre, pharmacy, procedure/nursing/maternity and other routing codes without changing its existing `items`.

Due and escalation flags are computed deterministically from `due_at` and status (`departmentRequestIsOverdue`, `departmentRequestNeedsEscalation`) rather than stored, so queue, detail and future reports cannot disagree. The department work-queue page renders and transitions these requests. No escalation background runner or cross-department E2E journey exists yet.

DEC-03 remains pending: the routing authority and compatibility/deprecation policy is engineering-implemented but not an approved product decision. Formal Phase 1 acceptance is still pending; this work does not authorize responsibility-based enforcement or replace legacy role authorization. Migration 171 was applied only to the local synthetic `medveris_test` database.

## Queues

Implement routing and queues for:

- Nursing
- Maternity
- Laboratory
- Imaging/radiology
- Pharmacy
- Theatre/procedure
- Finance
- Records
- Other approved departments

Preserve `/work-queues/:department` compatibility and add department routing by authoritative `department_id`.

## Exit criteria

- State transitions and reassignment are authorized and audited.
- Standalone requests do not fabricate encounters.
- Canonical clinical records, prescriptions, referrals and orders are preserved.
- Negative authorization tests cover cross-tenant, wrong department and insufficient responsibility.
- Department queue E2E passes.
- Due/overdue/escalation behavior is deterministic.

# G. Phase 3 — Patient identity, discovery and workspace

## Verified existing achievements

- Transactional allocation and concurrency safety on `feat/mvs-patient-id`.
- Duplicate prevention and merge preservation.
- Legacy `public_id` resolution.
- FHIR identifier mapping for the MVS slice.
- UI identifier display and copy behavior.
- Global MPI and tenant links.

The MVS slice is integrated in the implementation baseline, but DEC-07 is deferred and no format is approved. Migration 161 was applied to a disposable local test database according to `docs/operations/MVS_PATIENT_IDENTIFICATION.md`; this proves neither stakeholder approval nor application to staging or production. Preserve the existing implementation without modification while the decision is pending.

## Missing work

- DEC-07 and DEC-08 decisions. No identifier-dependent change may proceed while they remain unresolved.
- Alias resolution and collision policy.
- Patient workspace.
- `/patients/:publicId/workspace`.
- `/patients/discover`.
- Purpose/context-based search.
- Rate limiting and audit.
- Capability-based discovery.
- Shared clinical relationship guard.
- Consent, proxy and break-glass integration.
- Patient visibility matrix.
- Merge redirects across encounters, work queues, invoices and bookmarks.
- Usability and low-error-readback testing.

MVS facility-sequential, MV platform-wide and hybrid formats are alternatives only; none is currently approved.

## Exit criteria

- One approved identifier architecture is implemented or the existing public-ID-only architecture remains formally approved.
- Legacy public-ID resolution remains working.
- Search returns no cross-tenant or cross-purpose unauthorized records.
- All merge references redirect safely.
- Workspace and discovery pass negative visibility tests.
- Usability evidence is recorded before broad identifier display.

# H. Phase 4 — Universal billing

## Existing foundation

- Service catalog and price lists.
- Invoices and invoice items.
- Payments, refunds and manual/mobile-money records.
- Pharmacy POS sales.
- Claims and registration billing.
- Platform SaaS subscriptions as a separate subsystem.

## Outstanding finance scope

- Invoice terms and service periods.
- Due dates and payment terms.
- Deposits and instalments.
- Financial accounts.
- Customer and payer distinctions.
- Patient, corporate and insurer account scope.
- Pharmacy POS invoice/payment integration.
- Standalone diagnostics invoicing.
- Receipt snapshots.
- PDF documents.
- Expiring share links.
- Concurrency-safe document numbering.
- Facility payment policies.
- Proration and rounding.
- Ageing reports.
- Reminders.
- Renewal and reconciliation.
- BILL-EX-01 through BILL-EX-15 examples.

## Canonical engine

The single-engine architecture is the proposed target; finance decisions DEC-05/09/10 remain pending and block new schema or workflow work.

Patient care, POS, diagnostics and other supported billable transactions must use one canonical invoice/payment/receipt engine. Separate POS and diagnostics billing implementations are prohibited unless a compatibility adapter is temporary and produces the same canonical records.

## Finance decisions before schema

DEC-05, DEC-09 and DEC-10 are pending and block finance schema and workflow design. The design must define:

- invoice-versus-platform-subscription boundaries;
- customer versus payer;
- account ownership and scope;
- mandatory anonymous-sale policy;
- deposit/minimum payment/grace rules;
- rounding and proration;
- void/refund/reversal/reconciliation states;
- numbering authority and uniqueness.

## Exit criteria

- One invoice engine, idempotent payment and document numbering.
- Billing examples and BILL-EX-01–15 reconcile.
- Receipt snapshots preserve issued totals and policy.
- POS and diagnostics produce canonical invoices.
- Reversal/refund states are auditable and nonduplicating.
- Finance/accounting and security sign-offs are attached.

# I. Phase 5 — UI consolidation

The six-area model is the proposed target pending DEC-06. If approved, migrate the current 14-section model deliberately to these primary areas:

1. Home
2. Patients
3. Care
4. Departments
5. Finance
6. Administration

## Required surfaces

- Composed role-aware home.
- Patient workspace.
- Department workspace.
- Finance workspace.
- Administration workspace.
- Legacy URL redirect matrix.
- Navigation parity tests.
- Responsive, keyboard and accessibility support.

The existing 14 sections and 5 mobile tabs must remain documented and redirected until parity is demonstrated.

## Exit criteria

- Every prior route inventory item resolves, redirects or is deliberately retired.
- Role/capability visibility parity passes.
- Core tasks work at 360 px, 768 px and 1280 px.
- Automated accessibility checks and manual keyboard/screen-reader review pass.
- No critical or serious accessibility issue remains.

# J. Phase 6 — Authorization enforcement and interoperability

## Canonical authorization

Introduce one canonical authorization decision point for protected API routes. Route code must evaluate permission plus scope and tenant context. Existing role arrays are compatibility inputs only, not the new enforcement authority.

## Required work

- Route enforcement coverage.
- RLS helper conversion.
- `app.has_permission`.
- `app.in_scope`.
- Protected-route coverage.
- FHIR and DICOMweb authorization.
- Terminology mappings.
- Tenant isolation.
- Access-review reporting.

## FHIR/DICOM requirements

- Identifier exposure follows the approved DEC-07/08 architecture.
- Patient discovery cannot bypass relationship/consent/capability guards.
- DICOMweb and PACS operations evaluate the same tenant/resource/purpose decisions.
- Terminology mappings have steward-approved equivalence and scope.

## Exit criteria

- Shadow parity is reviewed and zero unexplained permission differences remain.
- Every protected mutating route has a canonical decision test.
- RLS isolation and direct-SQL negative tests pass.
- FHIR, DICOMweb and terminology suites pass.
- Access review identifies no unresolved critical grant or scope leak.

# K. Phase 7 — Staging and release readiness

This phase authorizes no production change.

Required work:

- Staging deployment of the accepted branch.
- Feature flags disabled initially.
- Progressive enablement with owner approval.
- Smoke and E2E verification.
- Rollback rehearsal.
- Backup and restore rehearsal.
- Monitoring and alerting.
- Release record.
- Production authorization as a separate decision.

## Exit criteria

- Synthetic staging environment is healthy.
- Required test suites pass on the release commit.
- Rollback and restore are rehearsed and measured.
- Feature flags default off and are explicitly enabled per phase.
- Security, clinical, finance and operations review records are complete.
- A production owner issues separate production authorization.

# L. Testing and acceptance criteria

## Existing tests

- Unit tests in `tests/unit/`.
- PostgreSQL integration tests in `tests/integration/`.
- Playwright tests in `tests/e2e/`.
- Migration, smoke and release gates in `scripts/`.

## Latest Phase 1 verification

The following focused evidence was rerun on implementation commit `7ceaf17512e52c8c83ec518f19edc97b33a200fc` on 2026-12-03 and is recorded in `docs/implementation/ENHANCEMENTS_IMPLEMENTATION_LOG.md`:

- Authorization and responsibility unit suites: 8 files, 130 tests passed.
- `responsibility-shadow-rls.test.ts`: 2 integration tests passed.
- `content.test.ts`: 7 integration tests passed, including lifecycle, capability reporting and access-review coverage.
- `npm run typecheck`, targeted ESLint, `npm run build:web` and `git diff --check` passed.

These are focused Phase 1 checks, not a full repository/release verification.

## Remaining test and review gaps

| Area | Required test evidence |
|---|---|
| RBAC responsibility catalog | Independent review of catalog, role mapping and compatibility exceptions |
| Assignment lifecycle | API-level negative cases for every scope combination and concurrent approval/revocation |
| Shadow parity | Contextual effective-actor comparison for actors, departments and resources |
| Department request transitions | Request, accept, progress, complete/cancel and invalid transitions |
| Patient workspace | Read, edit, route, merge, bookmark and encounter context |
| Patient visibility | Cross-tenant, relationship, consent, proxy and break-glass negatives |
| Patient discovery | Purpose, rate limit, audit, capability and alias resolution |
| Billing calculations | Terms, proration, rounding and renewal determinism |
| Billing idempotency | Replay protection for invoice, payment and receipt operations |
| Invoice snapshots | Issued totals/items/policy/customer/payer immutability |
| Document numbering | Concurrency, uniqueness and rollback/retry behavior |
| Workflows A-G | Cross-department clinical/finance patient journeys |
| Department queue E2E | Queue visibility, ownership, due date and escalation |
| Finance E2E | Invoice, partial payment, refund, reversal and reconciliation |
| Accessibility | WCAG automated checks and manual keyboard/screen reader |

## Historical baseline failure (not a current Phase 1 result)

An earlier Phase 0 baseline run at commit `38841f9` recorded one failing integration test:

`tests/integration/subscription-checkout.test.ts` — expected name `Advanced`, received `Professional` for plan code `advanced`.

The test has not been rerun as part of this Phase 1 slice. It is not counted as either passing or failing on the current implementation commit.

## Tests not yet executed

- Full repository test suite on the current implementation commit.
- MVS migration and end-to-end tests on a hosted database.
- Contextual shadow parity review across actor/resource/department combinations.
- Department queue E2E.
- Universal billing suite.
- Six-area navigation suite.
- Full Chromium accessibility suite.
- Staging/rollback/restore enhancement rehearsal.

# M. Implementation dependency and execution order

## 1. Consolidate specification and decisions

Prerequisites: current audit/spec branches reconciled; decision register available.
Exit: one roadmap, source-commit baseline and named evidence.

## 2. Resolve Phase 0 governance decisions

Prerequisites: DEC-01–10 owners named.
Exit: All ten decisions have an accountable owner, explicit disposition, required evidence and current status in the decision log. Current state: **blocked** — DEC-01–10 are pending and DEC-07 is deferred. The prior approver-delegation claim remains user-reported and unverified. No hosted operation is authorized.

## 3. Complete Phase 1 shadow-mode RBAC

Prerequisites: Stage 2; DEC-01/02 decisions and required Phase 1 independent review.
Exit: catalog, lifecycle, backfill, composition, `/me`, access review and automated shadow checks pass; Security/Product/Clinical review of mapping and contextual parity is recorded. Enforcement stays off.

## 4. Implement Phase 2 departmental requests

Prerequisites: DEC-03 decision and Phase 1 shadow review for API authorization, lifecycle and queue work. A schema-only persistence foundation was started under explicit user direction while the independent Phase 1 review remains pending; no further dependent work is authorized while the governance decisions remain pending.
Exit: request model, standalone support, queues and negative tests pass.

## 5. Implement Phase 3 patient identity and workspace

Prerequisites: DEC-07/08 approval and Phase 2 stable. Identifier-dependent work is blocked while DEC-07 is deferred.
Exit: approved identifier architecture, workspace/discovery/visibility/merge tests pass.

## 6. Implement Phase 4 universal billing

Prerequisites: DEC-05/09/10 decisions and finance approval.
Exit: canonical engine, terms, documents and reconciliation pass.

## 7. Implement Phase 5 UI consolidation

Prerequisites: DEC-06 and Phases 2-4 stable.
Exit: six-area navigation, workspaces and accessibility parity pass.

## 8. Implement Phase 6 enforcement and interoperability

Prerequisites: shadow parity and Phases 2-5.
Exit: canonical route/RLS enforcement and interoperability access tests pass.

## 9. Complete Phase 7 staging and release readiness

Prerequisites: Phases 1-6 exit evidence.
Exit: flags-off staging, smoke/E2E, rollback/restore/monitoring and release record; production authorization separate.

# N. Enhancement ticket register

| ID | Title | Description | Priority | Dependencies | Acceptance criteria | Phase | Status | Approval requirement |
|---|---|---|---|---|---|---|---|---|
| ENH-001 | Resolve Phase 0 governance decisions | Record each DEC-01–10 question, options, existing implementation, consequences, blockers, owner, evidence and approval/deferment. | P0 | None | Decision log has explicit owner dispositions and evidence; baseline and known test finding recorded. | 0 | **Pending: DEC-01–10; DEC-07 deferred** | Product, Clinical, Security, Finance and authorized owner |
| ENH-002 | Define responsibility catalog and role mapping | Specify responsibilities, role mappings, designations and permission ceilings. | P1 | ENH-001; DEC-01/02 | Every role mapped; unknown permissions denied; clinical authority not inferred from title. | 1 | Mapping implemented; designation workflow deferred by user; independent review pending | Product, Security, Clinical |
| ENH-003 | Implement scoped assignment lifecycle | Add responsibility/grant lifecycle, scope, audit, RLS and idempotent backfill; retain designations as non-authoritative records pending an approved workflow. | P1 | ENH-002 | Lifecycle and revocation tests pass; cross-tenant scope rejected; backfill reconciles; designation workflow disposition is recorded. | 1 | Responsibility/grant implementation complete; designation workflow deferred; formal acceptance pending | Security, Clinical, Product |
| ENH-004 | Prove shadow parity and access review | Implement effective composition, `/me`, shadow comparison and read-only access review. | P0 | ENH-003 | Zero unexplained parity differences; report reviewed; enforcement remains off. | 1 | Reporting implemented; contextual parity review pending | Security, Product, Clinical |
| ENH-005 | Design departmental request model | Define kinds, authorizers, references, transitions and standalone encounter policy. | P1 | ENH-004; DEC-03 | Standalone requests exist without fabricated encounters; negatives pass. | 2 | Persistence, API and lifecycle implemented with standalone and negative tests; DEC-03 and authorization review remain | Clinical, Operations, Security |
| ENH-006 | Deliver department queues | Add routing, ownership, due dates, escalation, queue API/UI and legacy compatibility. | P1 | ENH-005 | Queue API/E2E pass; canonical records are preserved. | 2 | API/UI implemented; escalation runner and E2E pending | Clinical, Operations, Product |
| ENH-007 | Resolve DEC-07 and protect the existing identifier implementation | Compare MVS, MV and hybrid options; document compatibility and migration consequences; preserve migration 161 unchanged pending an owner decision. | P0 | ENH-001; DEC-07/08 | Explicit owner decision and compatibility plan; no new schema, generator, backfill, alias migration or dependent feature before approval. | 3 | **Deferred: DEC-07; existing migration 161 is not approval** | Product, Clinical, Security/Privacy, MPI/Interop |
| ENH-008 | Build patient workspace and discovery | Implement workspace, discovery, visibility, audit, consent/proxy/break-glass and merge redirects. | P1 | ENH-004/006/007 | Visibility/discovery/merge tests pass; usability evidence recorded. | 3 | Not started | Clinical, Privacy/Security, Product |
| ENH-009 | Approve finance account and payment policy | Resolve recurrence, account scope, payer rules, anonymous sales and terms. | P0 | ENH-001; DEC-05/09/10 | Finance-approved policy and reconciliation examples pass. | 4 | Not started | Finance, Product, Legal |
| ENH-010 | Unify invoice and receipt documents | Use one canonical engine for care, POS and diagnostics. | P1 | ENH-005/006/009 | No duplicate documents; snapshots and negative permissions pass. | 4 | Not started | Finance, Security, Operations |
| ENH-011 | Implement billing terms and reconciliation | Add terms, proration, rounding, ageing, renewal and reconciliation. | P1 | ENH-009/010 | BILL-EX-01–15 and idempotency/concurrency tests pass. | 4 | Not started | Finance, Product, Legal |
| ENH-012 | Consolidate navigation and workspaces | Migrate 14 sections to six areas and add workspace surfaces/redirects. | P2 | DEC-06; ENH-006/008/010/011 | Route inventory, parity and no-dead-end tests pass. | 5 | Not started | Product, UX, Clinical/Operations |
| ENH-013 | Verify accessibility and responsive workflows | Add automated and manual keyboard, screen-reader and responsive checks. | P1 | ENH-012 | No critical/serious issue; 360/768/1280 checks pass. | 5 | Not started | UX/Accessibility, Clinical |
| ENH-014 | Enforce canonical authorization | Convert protected routes/RLS to canonical permission and scope decisions. | P0 | ENH-004/005/006/008/012/013 | 100% coverage, negative tests and shadow parity pass. | 6 | Not started; enforcement explicitly disabled | Security, Clinical, Engineering |
| ENH-015 | Validate interoperability and access review | Preserve FHIR/DICOM/terminology and review integration access. | P1 | ENH-014 | FHIR/DICOM/terminology suites pass; identifier policy enforced. | 6 | Not started | Interoperability owner, Security, Clinical |
| ENH-016 | Complete enhancement acceptance tests | Add all missing RBAC, request, patient, billing, queue and finance tests. | P0 | ENH-002–015 | Required tests run on named commit; counts and failures recorded. | 1-7 | Phase 1 focused tests recorded; remaining suites not started | Engineering, Security, Clinical, Finance |
| ENH-017 | Complete staging and release readiness | Add flags-off staging, smoke/E2E, rollback/restore/monitoring and release record. | P0 | ENH-014/015/016 | Staging evidence and separate production authorization. | 7 | Not started; no staging/production authorization | Release owner, Security, Operations |

# O. Conflict and unresolved records

| Item | Conflict or uncertainty | Required resolution |
|---|---|---|
| Migration 161 collision | Current implementation base uses `161_patient_identification.sql`; a separate enhancement worktree contains draft migration `161_flexible_rbac.sql` | Do not copy the conflicting draft; allocate any new migration after the actual current baseline |
| DEC-07 | **Deferred; no identifier option approved.** Migration 161 implements MVS as existing baseline behavior only. | Preserve migration 161; no new identifier design, generator, backfill, alias migration or dependent feature until explicit owner approval |
| Staff designation lifecycle | `staff_designations` exists with tenant RLS/audit but has no write/verification lifecycle or credential sync; user deferred this on 2026-12-03 | Keep designation records non-authoritative; require separate clinical credential mapping approval before adding a workflow |
| Phase 0 approval | Latest user response keeps DEC-01–DEC-10 pending and defers DEC-07; a prior approval claim named Tom Developer based on user-reported delegation | Latest response supersedes the approval status; the delegation claim is unverified and is not approval evidence |
| Phase 0 decision log | The decision log preserves the prior approval claim as historical and records the latest pending status and per-decision questions/options | Treat only the current status section as authoritative; do not infer any product or environment authorization |
| Assumptions ASM-01/09/10/11 | These identifiers are not present in the inspected tracked roadmap, decision register or available audit material | Obtain the exact source passage and owner before assigning options, status or implementation dependencies |
| Supplemental platform-audit questions | The platform audit raises ten additional questions; several findings are historical or now have code-level implementations, while external readiness and owner decisions remain unverified | See the AUD-01–AUD-10 provenance crosswalk in `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md`; it adds no approvals or implementation authorization |
| MVS implementation | Migration 161 and MVS slice are present on implementation base `555808f` | Preserve existing implementation; no duplicate schema/generator or hosted backfill |
| Implementation process | Controlled briefing calls for independently tested, committed slices | Follow dependencies; staging/production and merge remain separately authorized |
| Hosted patient migration | MVS migration application to hosted environments is unverified | Inspect the authorized environment migration ledger only after separate authorization |
| Historical Phase 0 test finding | Commit `38841f9` had a failing `subscription-checkout.test.ts`; it was not rerun in this Phase 1 slice | Rerun and classify on the full release baseline before release readiness |
| Production status | Historical incidents and deployments do not prove current readiness | Separate environment verification |

# P. Document validation record

## Internal references

- DEC-01 through DEC-10 are represented with current status, decision questions, alternatives, affected implementation, consequences, blockers, approvers and evidence requirements.
- All eight phases are represented with status, dependencies and exit criteria.
- DEC-01–DEC-10 are pending and DEC-07 is deferred; the MVS implementation is explicitly distinguished from product approval.
- ASM-01/09/10/11 were not found in the repository's tracked roadmap/decision/audit files; their source text is required before they can be resolved.
- The supplemental AUD-01–AUD-10 crosswalk distinguishes historical audit claims from current repository evidence and leaves owner decisions and external/hosted state unverified.
- Phase 1 implementation evidence and the user's designation-workflow deferral are recorded; review and enforcement gates remain explicit.
- Production restrictions are explicit throughout.
- No application source, migration or deployment instruction is included as authorization.

## Verification performed

- Internal decision-log and implementation-log links resolve; migration files 161–171 exist on this branch.
- The repository has no configured Markdown lint script; formatting was checked with `git diff --check`.
- Focused implementation evidence is recorded against commit `7ceaf17512e52c8c83ec518f19edc97b33a200fc`; no full repository/release suite is claimed.
- Phase 2 migration `171_department_requests.sql` and `tests/integration/department-requests.test.ts` were verified against commit `c0e65ef`; the targeted integration file passed 3 tests, typecheck and targeted ESLint passed. The full suite was not run.
- Migration 171 was applied only to the local synthetic `medveris_test` database. No staging/production deployment, migration, backfill, or application route/authentication change was made.

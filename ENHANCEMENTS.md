# Medveris Enhancement Roadmap

- **Document owner:** Medveris Product and Engineering
- **Status:** Working implementation roadmap; not blanket implementation authorization
- **Last updated:** 2026-12-03
- **Revision:** 5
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
- The implementation briefing did not itself approve DEC-07; the later user decision is recorded separately below.
- Implementation progress, when formally authorized, must be recorded in `docs/implementation/ENHANCEMENTS_IMPLEMENTATION_LOG.md` and committed one verified step at a time.

### Phase 0 decision record

DEC-01 through DEC-10 are recorded as approved per user direction in [`docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md`](docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md), dated 2026-12-03. The user identified Tom Developer as delegated approver across the required domains; this authority is user-reported and not independently verified. These product/technical decisions do not authorize staging or production operations.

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
- Phase 0 decisions DEC-01–DEC-10 are recorded as approved per user direction; approver delegation is user-reported and not independently verified.
- Phase 1 now has a compatibility-only shadow projection/comparator and a descriptive versioned catalog; role mappings, assignments and runtime composition remain incomplete.
- Phase 2 is not implemented.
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

The user explicitly approved DEC-01 through DEC-10 and selected MVS for DEC-07. The decision record names Tom Developer as delegated approver across the required domains, based on the user's assertion; this authority is not independently authenticated. The MVS decision confirms the existing migration direction and does not authorize applying migrations or backfills to hosted environments.

## Next recommended action

1. Reconcile and adopt the existing MVS implementation as the approved baseline; do not repeat its schema or backfill.
2. Implement Phase 1 responsibility catalog/composition in shadow mode on the current base.
3. Demonstrate shadow parity and obtain a security/product/clinical review.
4. Keep responsibility enforcement disabled until parity evidence is reviewed; no hosted deployment or migration is authorized.

# B. Current implementation baseline

## B.1 Database schema and migrations

**Verified**

- PostgreSQL with migration-led schema in `packages/db/migrations/`.
- The implementation baseline ends at migration `161_patient_identification.sql`.
- Critical tables use forced RLS and transaction-local actor context.
- Migration `001_foundation.sql` establishes global `patients`, tenant links and the clinical foundation.
- Migration `025_patient_merge.sql` establishes duplicate and merge behavior.
- Migration `034_workflow_billing_mobile_money.sql` establishes encounter requests and invoice foundations.
- Migration `040_pharmacy_pos.sql` establishes pharmacy POS foundations.
- Migration `160` reasserts RLS on master pricing tables.
- Migration `161` implements MVS patient identification.
- Implementation migrations `162`–`166` add responsibility metadata, staff designations, shadow responsibility assignments, permission-grant records, access-review events, scoped review policies, and security-definer synchronization/reconciliation for legacy memberships and approved role grants. They have been applied only to the local synthetic `medveris_test` database.

**Partially implemented**

- Migration `161_patient_identification.sql` is present on the implementation baseline and implements the approved MVS identifier slice.
- Migrations `162`–`166` persist shadow-only responsibility metadata and keep mapped assignments synchronized with membership roles/status and approved role grants; a migration-only backfill reports expected/actual counts. Runtime authorization does not consume these records, and hosted migration state is unverified.
- The separate enhancement worktree contains draft migrations numbered `161_flexible_rbac.sql`, `162_departmental_requests.sql` and `163_patient_number_and_aliases.sql`; these are not part of this branch and must not be copied as-is. Any new migration must follow the actual baseline, where 161 is already used.

**Missing**

- Approved responsibility and permission-grant migrations.
- A canonical departmental request entity.
- Approved patient workspace/discovery and alias tables.
- Universal customer/payer, invoice terms, receipt snapshot and document-number migrations.

Relevant references:

- `packages/db/migrations/001_foundation.sql`
- `packages/db/migrations/025_patient_merge.sql`
- `packages/db/migrations/034_workflow_billing_mobile_money.sql`
- `packages/db/migrations/040_pharmacy_pos.sql`
- `packages/db/migrations/142_global_patient_link_scope.sql`
- `packages/db/migrations/160_reenable_price_catalogue_rls.sql`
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
- A versioned catalog, candidate/compatibility-exception role map, tenant-RLS shadow assignment schema and audit triggers exist. Migration-only reconciliation and source-change synchronization are idempotent for mapped candidates; user-managed assignment lifecycle APIs are not implemented.
- `GET /me/capabilities` reports the current legacy permission bundle, candidate responsibility projection, stored assignments and grants as shadow-only. The existing read-only `/admin/access-review` API and Content governance UI now include responsibility, permission-grant and access-review audit records.
- `composePersistedResponsibilityShadow` compares stored active assignments and approved grants with the legacy permission ceiling, reports drift, and applies deny precedence in a non-enforcing projection.
- Separate enhancement-worktree drafts contain permission-bearing catalog definitions, assignment tables and composition; these have not passed this branch's validation and must not be copied wholesale.

**Missing**

- Effective composed responsibility capabilities and scopes in authorization/runtime session state; current composition is shadow-only and cannot authorize requests.
- Canonical protected-route decision point.
- `app.has_permission` and `app.in_scope` enforcement across routes/RLS.
- Assignment request/approval/revoke/expiry APIs and lifecycle enforcement.
- Approval/revocation lifecycle tests and ongoing legacy-role reconciliation.

Enforcement must remain disabled until shadow parity is demonstrated and approved.

## B.4 Department workflows

**Verified**

- Encounter and queue foundations.
- `care_recommendations` with target department enum: laboratory, imaging, theatre, pharmacy, procedure and other.
- `department_id` exists in some workflow data.
- Clinical orders, prescriptions, pharmacy dispensing and finance routes exist.
- Existing `/work-queues`/department routes may exist at compatibility level.

**Missing or partial**

- No Phase 2 request-kind model.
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

**Existing test infrastructure**

- Unit: `tests/unit/`
- PostgreSQL integration: `tests/integration/`
- Playwright E2E: `tests/e2e/`
- Migrations/gates/smoke scripts in `scripts/`

**Missing tests**

- Responsibility catalog and assignment lifecycle.
- Shadow parity and effective actor composition.
- Department request transitions and standalone requests.
- Patient workspace, visibility and discovery.
- Universal billing calculation/idempotency/snapshots/numbering.
- Workflows A-G.
- Department queue and finance E2E.
- Accessibility and formal WCAG checks.

# C. Phase status dashboard

| Phase | Name | Status | Primary dependency | Exit criterion |
|---|---|---|---|---|
| 0 | Governance, approvals and baseline | **Decision choices approved and recorded; approver authority user-reported** | Decision log recorded; no environment authorization | DEC-01–10 recorded; baseline and known test failure documented |
| 1 | RBAC and responsibility foundation | **Started, non-enforcing catalog and shadow analysis only** | DEC-01/02/03 approved | Role mapping, assignment lifecycle, backfill, `/me`, access review and contextual shadow parity pass; enforcement remains off |
| 2 | Departmental requests and workflows | **Not started** | Phase 1 shadow completion; DEC-03 | Request kinds/transitions, standalone support, queues and negative authorization tests pass |
| 3 | Patient identity, discovery and workspace | **MVS identifier slice implemented; remaining scope incomplete** | DEC-07/08 approved; Phase 2 | Workspace/discovery/visibility/consent/merge tests pass using one MVS format |
| 4 | Universal billing | **Legacy billing exists; enhancement scope incomplete** | DEC-05/09/10 and finance approval | Single invoice engine, policy, documents, terms and reconciliation pass |
| 5 | UI consolidation | **Not started** | DEC-06 and Phases 2-4 | Six-area navigation, workspaces, redirects, parity and accessibility pass |
| 6 | Authorization enforcement and interoperability | **Not started** | Shadow parity and Phase 5 | 100% protected-route/RLS coverage; FHIR/DICOM/terminology tests pass |
| 7 | Staging and release readiness | **Not started** | Phases 1-6 gates | Synthetic staging, E2E, rollback/restore/monitoring evidence; separate production authorization |

# D. Phase 0 — Governance and decisions

DEC-01 through DEC-10 are tracked below. The user explicitly approved the selected choices and asserted delegated authority for all required domains. The identity and delegation are not independently verified.

| ID | Description | Why it matters | Current status | Required approver | Required evidence | Dependencies | Blocks implementation |
|---|---|---|---|---|---|---|---|
| DEC-01 | Unit of authority: role bundles plus permission overrides as migration bridge; target responsibilities as pure permission assignments | Prevents job title from becoming an overbroad or unreviewed capability | Approved per user direction | Product, Security, Clinical | Decision log; catalog and role mapping remain implementation evidence | None | Phase 1 implementation |
| DEC-02 | Responsibility scope: membership for primary posting; `permission_grants` for temporary/exception authority | Separates designation, posting and exceptional access | Approved per user direction | Product, Security, Clinical | Decision log; lifecycle and grant controls remain implementation evidence | DEC-01 | Phase 1 implementation |
| DEC-03 | Department queue identity: retain routing enum compatibility and add authoritative `department_id` FK | Ensures requests route to real departments and remain auditable | Approved per user direction | Clinical, Operations, Security | Decision log; department catalog/FK design remains | DEC-01/02 | Phase 2 implementation |
| DEC-04 | Patient workspace route `/patients/:publicId`; preserve encounter deep links | Creates one canonical patient context | Approved per user direction | Product, Clinical, Privacy | Decision log; route and merge tests remain | DEC-07/08 | Phase 3/5 implementation |
| DEC-05 | Facility invoice terms and service periods; patient service agreements only for repeated care; do not reuse SaaS billing | Separates care billing from platform subscriptions | Approved per user direction | Finance, Product, Legal | Decision log; accounting examples remain | None | Phase 4 implementation |
| DEC-06 | Six primary areas: Home, Patients, Care, Departments, Finance, Administration | Defines the UI migration and composed workspaces | Approved per user direction | Product, UX, Clinical/Operations | Decision log; navigation parity remains | DEC-04 | Phase 5 implementation |
| DEC-07 | Patient identifier format and namespace | Determines allocation, usability, privacy, interop and migration safety | **Approved: MVS facility-sequential** | Product Owner, Clinical Safety, Security/Privacy, MPI/Interop | Decision log; migration 161 and targeted local-test evidence | DEC-08 | No longer blocks identifier-dependent implementation |
| DEC-08 | Keep immutable `public_id` as legacy/system alias | Preserves old cards, links and FHIR identifiers | Approved per user direction | Product, MPI/Interop, Privacy | Decision log; resolution and merge tests remain | DEC-07 | Phase 3 implementation |
| DEC-09 | Customer/payer account types: patient, corporate and insurer | Separates patient, payer and account scope | Approved per user direction | Finance, Product, Legal | Decision log; accounting examples remain | DEC-05 | Phase 4 implementation |
| DEC-10 | Anonymous pharmacy sale policy | Determines whether a traceable invoice/receipt is mandatory | Approved: facility-policy exception | Finance, Legal/Compliance, Clinical | Decision log; facility policy and receipt coverage remain | DEC-09 | Phase 4 implementation |

## DEC-07 — Patient identifier format and namespace

DEC-07 approves Option A per the recorded decision log.

### Option A — MVS facility-sequential

`MVS-{FACILITY_INITIALS}-{SEQUENCE}`, for example `MVS-FMC-001`, `MVS-KMC-001`.

- Facility-specific sequential numbering.
- First registering facility determines the visible permanent identifier.
- Sequence starts independently per tenant.
- The patient retains the original identifier when visiting another facility.
- This option was approved per the user decision record; the earlier preference alone was not authorization.

Migration `161_patient_identification.sql` implements this architecture in the current baseline. It derives prefixes, protects them against change and backfills existing patients. The migration did not constitute approval; the approval is recorded separately.

### Option B — platform-wide MV identifier

`MV-XXXX-XXXX`.

- Platform-wide, random or collision-resistant allocation.
- Does not reveal the registering facility.
- Independent of tenant numbering.
- Requires an explicit generation, collision, namespace and alias strategy.

### Option C — Hybrid architecture

A hybrid may use a public memorable identifier plus a hidden/facility namespace or alias, but only after stakeholder approval. It must not be implemented as two competing simultaneous standards.

### DEC-07 consequences

- MVS is the one approved human-readable patient identifier standard; do not introduce platform-wide MV or hybrid as a competing standard.
- Migration 161 is already present; do not add another identifier schema/generator or repeat a hosted backfill without separate environment authorization.
- Ignore incompatible draft migration 161 files from the separate enhancement worktree; new migrations must continue from this baseline.
- `public_id` remains resolvable and immutable under approved DEC-08.

# E. Phase 1 — RBAC and responsibility foundation

## Target architecture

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

## Shadow-only status

The branch contains a versioned descriptive responsibility catalog (RBAC-002), shadow-only legacy-role mapping (RBAC-003), a conservative permission projection (RBAC-004), tenant-scoped persistence/reconciliation (RBAC-005), read-only capability/access-review reporting (RBAC-006), and persisted shadow composition/drift reporting (RBAC-007). Candidate responsibility bundles contain only permissions shared by every mapped legacy role; remaining permissions stay in a per-role compatibility set. The projection preserves exact legacy permission bundles without adding authority, but its conceptual partition still requires review. Migrations 162–166 synchronize persisted legacy candidate rows as `shadow` only; they are not an authorization source. Migration 165 exposes the reconciliation function to the migrator role only. `legacyResponsibilitySnapshotsForRoles` in commit `a875a6c` remains a snapshot helper. None of this work changes request authorization or completes Phase 1.

Enforcement, privilege escalation and migration of route policy must remain disabled until:

- catalog and role mapping are reviewed;
- shadow parity has no unexplained differences;
- negative scope and tenant tests pass;
- Security/Product/Clinical reviewers approve the evidence.

## Exit criteria

- Every current role maps to a reviewed responsibility bundle or a documented compatibility exception.
- Assignment/approval/revoke/expiry lifecycle passes lifecycle tests.
- Backfill is idempotent and reconciles counts.
- Deny overrides, allow ceilings and scope rules pass unit tests.
- `/me/capabilities` and access review expose the legacy baseline, candidate projection, persisted rows and audit evidence read-only.
- Permission-bundle shadow parity report is attached to a named commit; it is not contextual or route-level parity.
- `FEATURE_RBAC_ENFORCE=false` by default.

# F. Phase 2 — Departmental requests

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

Existing `care_recommendations.encounter_id` is `NOT NULL`. It cannot represent standalone requests without adding an encounter or creating an inconsistent/contrived clinical relationship. Phase 2 must add or adapt a request model that supports both encounter-linked and patient-level standalone requests.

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

The MVS slice is integrated in the implementation baseline, and DEC-07 now approves this format. The migration was applied to a disposable local test database according to `docs/operations/MVS_PATIENT_IDENTIFICATION.md`; this does not establish that it has been applied to staging or production.

## Missing work

- DEC-07 and DEC-08 approval.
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

MVS facility-sequential and MV platform-wide formats must not be planned as simultaneously approved standards.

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

Patient care, POS, diagnostics and other supported billable transactions must use one canonical invoice/payment/receipt engine. Separate POS and diagnostics billing implementations are prohibited unless a compatibility adapter is temporary and produces the same canonical records.

## Finance decisions before schema

DEC-05, DEC-09 and DEC-10 must be approved. The design must define:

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

Migrate the current 14-section model deliberately to six primary areas:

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

## Missing tests

| Area | Required test evidence |
|---|---|
| RBAC responsibility catalog | Catalog completeness and role mapping parity |
| Assignment lifecycle | Request/approve/reject/revoke/expire and independent approver |
| Shadow parity | Effective actor comparison for actors, departments and resources |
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

## Currently failing

The exact Phase 0 baseline has one reproducible failing integration test:

`tests/integration/subscription-checkout.test.ts` — expected name `Advanced`, received `Professional` for plan code `advanced`.

No assertion was changed to obtain the baseline, and this is not recorded as fixed.

## Tests not yet executed

- Enhancement branch responsibility and department migrations.
- MVS migration and end-to-end tests on a hosted database.
- Full shadow parity suite.
- Department queue E2E.
- Universal billing suite.
- Six-area navigation suite.
- Full Chromium accessibility suite.
- Staging/rollback/restore enhancement rehearsal.

# M. Implementation dependency and execution order

## 1. Consolidate specification and decisions

Prerequisites: current audit/spec branches reconciled; decision register available.
Exit: one roadmap, source-commit baseline and named evidence.

## 2. Close Phase 0 governance decisions

Prerequisites: DEC-01–10 owners named.
Exit: **Complete for product/technical choices** — all ten decisions are recorded in the Phase 0 decision log as approved per user direction; approver delegation is user-reported, not independently verified. No hosted operation is authorized.

## 3. Complete Phase 1 shadow-mode RBAC

Prerequisites: Stage 2; DEC-01/02.
Exit: catalog, lifecycle, backfill, composition, `/me`, access review and shadow parity pass. Enforcement stays off.

## 4. Implement Phase 2 departmental requests

Prerequisites: approved DEC-03 and Phase 1 shadow review.
Exit: request model, standalone support, queues and negative tests pass.

## 5. Implement Phase 3 patient identity and workspace

Prerequisites: DEC-07/08 approval and Phase 2 stable.
Exit: approved identifier architecture, workspace/discovery/visibility/merge tests pass.

## 6. Implement Phase 4 universal billing

Prerequisites: DEC-05/09/10 and finance approval.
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

| ID | Title | Description | Priority | Dependencies | Acceptance criteria | Phase | Approval requirement |
|---|---|---|---|---|---|---|---|
| ENH-001 | Close Phase 0 governance decisions | Record DEC-01–10 by owner, evidence and approval/deferment. | P0 | None | Decision log records selected choices, user-reported delegated authority and limits; baseline commit and known test finding recorded. | 0 | Product, Clinical, Security, Finance and authorized owner |
| ENH-002 | Define responsibility catalog and role mapping | Specify responsibilities, role mappings, designations and permission ceilings. | P1 | ENH-001; DEC-01/02 | Every role mapped; unknown permissions denied; clinical authority not inferred from title. | 1 | Product, Security, Clinical |
| ENH-003 | Implement scoped assignment lifecycle | Add assignments, designations, grants, scope, audit, RLS and idempotent backfill. | P1 | ENH-002 | Lifecycle and revocation tests pass; cross-tenant scope rejected; backfill reconciles. | 1 | Security, Clinical, Product |
| ENH-004 | Prove shadow parity and access review | Implement effective composition, `/me`, shadow comparison and read-only access review. | P0 | ENH-003 | Zero unexplained parity differences; report reviewed; enforcement remains off. | 1 | Security, Product, Clinical |
| ENH-005 | Design departmental request model | Define kinds, authorizers, references, transitions and standalone encounter policy. | P1 | ENH-004; DEC-03 | Standalone requests exist without fabricated encounters; negatives pass. | 2 | Clinical, Operations, Security |
| ENH-006 | Deliver department queues | Add routing, ownership, due dates, escalation, queue API/UI and legacy compatibility. | P1 | ENH-005 | Queue API/E2E pass; canonical records are preserved. | 2 | Clinical, Operations, Product |
| ENH-007 | Record and preserve approved MVS identifier decision | Keep migration 161 as the single MVS schema/generator; reconcile incompatible draft migrations without applying hosted changes. | P0 | ENH-001; DEC-08 | Decision log records MVS; current base has one migration 161; no duplicate identifier implementation or unauthorized backfill. | 3 | Product, Clinical, Security/Privacy, MPI/Interop |
| ENH-008 | Build patient workspace and discovery | Implement workspace, discovery, visibility, audit, consent/proxy/break-glass and merge redirects. | P1 | ENH-004/006/007 | Visibility/discovery/merge tests pass; usability evidence recorded. | 3 | Clinical, Privacy/Security, Product |
| ENH-009 | Approve finance account and payment policy | Resolve recurrence, account scope, payer rules, anonymous sales and terms. | P0 | ENH-001; DEC-05/09/10 | Finance-approved policy and reconciliation examples pass. | 4 | Finance, Product, Legal |
| ENH-010 | Unify invoice and receipt documents | Use one canonical engine for care, POS and diagnostics. | P1 | ENH-005/006/009 | No duplicate documents; snapshots and negative permissions pass. | 4 | Finance, Security, Operations |
| ENH-011 | Implement billing terms and reconciliation | Add terms, proration, rounding, ageing, renewal and reconciliation. | P1 | ENH-009/010 | BILL-EX-01–15 and idempotency/concurrency tests pass. | 4 | Finance, Product, Legal |
| ENH-012 | Consolidate navigation and workspaces | Migrate 14 sections to six areas and add workspace surfaces/redirects. | P2 | DEC-06; ENH-006/008/010/011 | Route inventory, parity and no-dead-end tests pass. | 5 | Product, UX, Clinical/Operations |
| ENH-013 | Verify accessibility and responsive workflows | Add automated and manual keyboard, screen-reader and responsive checks. | P1 | ENH-012 | No critical/serious issue; 360/768/1280 checks pass. | 5 | UX/Accessibility, Clinical |
| ENH-014 | Enforce canonical authorization | Convert protected routes/RLS to canonical permission and scope decisions. | P0 | ENH-004/005/006/008/012/013 | 100% coverage, negative tests and shadow parity pass. | 6 | Security, Clinical, Engineering |
| ENH-015 | Validate interoperability and access review | Preserve FHIR/DICOM/terminology and review integration access. | P1 | ENH-014 | FHIR/DICOM/terminology suites pass; identifier policy enforced. | 6 | Interoperability owner, Security, Clinical |
| ENH-016 | Complete enhancement acceptance tests | Add all missing RBAC, request, patient, billing, queue and finance tests. | P0 | ENH-002–015 | Required tests run on named commit; counts and failures recorded. | 1-7 | Engineering, Security, Clinical, Finance |
| ENH-017 | Complete staging and release readiness | Add flags-off staging, smoke/E2E, rollback/restore/monitoring and release record. | P0 | ENH-014/015/016 | Staging evidence and separate production authorization. | 7 | Release owner, Security, Operations |

# O. Conflict and unresolved records

| Item | Conflict or uncertainty | Required resolution |
|---|---|---|
| Migration 161 collision | Current implementation base uses `161_patient_identification.sql`; a separate enhancement worktree contains draft migration `161_flexible_rbac.sql` | Do not copy the conflicting draft; allocate any new migration after the actual current baseline |
| DEC-07 | MVS facility-sequential identifier selected | Decision recorded in `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md`; hosted operations remain unauthorized |
| Phase 0 approval | DEC-01–DEC-10 choices approved per user direction; Tom Developer's delegated authority is user-reported | Approval recorded; identity/delegation not independently verified |
| Phase 0 decision log location | The controlled implementation briefing references Phase 0 decisions, but no approved Phase 0 decision log exists in the current checkout | Use `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md` only after it is created or reconciled on the implementation branch |
| MVS implementation | Migration 161 and MVS slice are present on implementation base `555808f` | Preserve existing implementation; no duplicate schema/generator or hosted backfill |
| Implementation process | Controlled briefing calls for independently tested, committed slices | Follow dependencies; staging/production and merge remain separately authorized |
| Hosted patient migration | MVS migration application to hosted environments is unverified | Inspect the authorized environment migration ledger only after separate authorization |
| Latest test baseline | Exact baseline is commit 38841f9 with one failing test | Obtain green baseline or accepted documented failure before enforcement |
| Production status | Historical incidents and deployments do not prove current readiness | Separate environment verification |

# P. Document validation record

## Internal references

- DEC-01 through DEC-10 are represented.
- All eight phases are represented with status, dependencies and exit criteria.
- MVS is the approved format; MV and hybrid remain rejected alternatives, not parallel standards.
- Production restrictions are explicit throughout.
- No application source, migration or deployment instruction is included as authorization.

## Verification to perform

- Inspect complete rendered Markdown.
- Run applicable Markdown lint if present.
- Run `git diff --check`.
- Confirm final changed-file list.

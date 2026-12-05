# Phase 1 — RBAC acceptance review record

- **Specification:** [`ENHANCEMENTS.md`](../../ENHANCEMENTS.md#e-phase-1--rbac-and-responsibility-foundation)
- **Decision register:** [`PHASE0_ENHANCEMENTS_DECISION_LOG.md`](../architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md)
- **Evidence commits:** `7ceaf17512e52c8c83ec518f19edc97b33a200fc` (lifecycle), `3f698cf` (contextual parity and database containment)
- **Date opened:** 2026-12-04
- **Status:** Engineering evidence complete for RBAC-REV-01–09. **Independent Security/Product/Clinical sign-off is not recorded.** No reviewer name, role or outcome is claimed below.
- **Enforcement:** Disabled. No route authorization or RLS decision consumes shadow state.

## How to read this record

The implementing engineer prepared the evidence in the checklist below, including two gaps found
during pre-review that were fixed in `3f698cf`:

- **RBAC-REV-03 (contextual parity):** scoped responsibilities and grants previously contributed to
  the aggregate shadow composition without regard to the department/unit being worked in, while
  only permission-grant effects were reported separately.
- **RBAC-REV-09 (database containment):** the API compared a requested scope with the target
  membership, but the database trigger did not re-check that containment, so a direct writer could
  have exceeded it.

Preparing evidence is not independent review. The review gates stay open until a Security, Product
and Clinical reviewer records name, role, date, outcome and findings for each row. A rejection or a
newly discovered gap returns the affected row to implementation.

## Review checklist

| ID | Gate | Evidence inspected | Engineering result | Reviewer / date / outcome / findings |
|---|---|---|---|---|
| RBAC-REV-01 | Catalog and legacy-role mapping | `packages/authz/src/responsibilities.ts`, `legacy-role-responsibilities.ts`, `responsibility-shadow.ts`; `authz-responsibility-catalog.test.ts`, `authz-legacy-role-responsibilities.test.ts` | 47 legacy roles map to candidate responsibilities or a documented compatibility exception; candidate bundles contain only permissions shared by every mapped role. Passed. | Pending |
| RBAC-REV-02 | Permission-bundle parity | `authz-responsibility-shadow.test.ts`, `authz-responsibility-shadow-composition.test.ts` | Every role and representative multi-role union reproduces its legacy bundle with no added or missing permission in the role-level projection. Passed. This is bundle parity, not route/resource parity. | Pending |
| RBAC-REV-03 | Contextual actor/resource parity | `packages/authz/src/responsibility-shadow.ts`, `tests/unit/authz-contextual-parity.test.ts` | **Gap fixed in `3f698cf`.** Composition now takes an explicit evaluation context; a scoped responsibility or grant applies only inside its department/unit, unit-scoped records never apply to department-wide context, and context-excluded records are reported instead of applied. Matrix below. Passed. | Pending |
| RBAC-REV-04 | Lifecycle and separation of duties | `apps/api/src/routes/content.ts`, migrations `167`–`170`, `content.test.ts`, `apps/jobs/src/rbac.ts` | Request/approve/reject/revoke, self-review denial, duplicate prevention, allow ceiling and expiry behavior pass. Audit rows are written through the same hash-chained path as other staff writes. | Pending |
| RBAC-REV-05 | Tenant and scope boundaries | Migration `169`, `normalizeRbacScope`, `assertRbacScopeWithinMembership`, `responsibility-shadow-rls.test.ts` | Cross-tenant writes are denied by RLS; tenant-filtered reads return only the active tenant; department/unit scope functions deny cross-scope checks. | Pending |
| RBAC-REV-06 | Capability and access-review isolation | `apps/api/src/auth/session.ts`, `apps/api/src/routes/me.ts`, `/admin/access-review`, `content.test.ts` | Shadow context is loaded only for `GET /me/capabilities`; the default projection passes no resource context, so only unscoped records are composed there. No route guard or RLS policy reads the composition. | Pending |
| RBAC-REV-07 | Designation scope disposition | `staff_designations` schema/RLS/audit; recorded deferral | Disposition now recorded below: deferral accepted for Phase 1 scope. The table grants no authorization. | Pending |
| RBAC-REV-08 | Migration, job and enforcement boundary | Migrations `167`–`173`, `apps/jobs/src/rbac.ts`, `apps/jobs/src/department-escalation.ts`, migration ledger | Local synthetic `medveris_test` only. The jobs role holds execute on `app.expire_rbac_shadow_records()` and read/append rights on departmental requests; no RBAC enforcement flag or shadow-based authorization path exists. | Pending |
| RBAC-REV-09 | Database enforcement of target-membership scope | Migration `172`, `tests/integration/rbac-scope-containment.test.ts` | **Gap fixed in `3f698cf`.** The lifecycle trigger now rejects a manual record whose scope differs from the target membership's department/unit, on insert and again at approval. Direct-write negatives pass, including unscoped and sibling-unit attempts and a membership scope narrowed while a request awaited review. | Pending |

## Contextual parity matrix (RBAC-REV-03)

Fixture: legacy `nurse` role (authoritative baseline), membership scope department A, one
department-scoped manual responsibility, one unit-scoped manual responsibility, one
department-scoped deny grant. Expected values are written by hand in
`tests/unit/authz-contextual-parity.test.ts`; the test compares the composition against them.

| Evaluation context | Applied responsibilities | Applied grants | Result vs legacy bundle |
|---|---|---|---|
| No context (global) | legacy unscoped only | none | Identical; the two scoped responsibilities are reported as context-excluded |
| Department A (own) | legacy + department-scoped | department-scoped deny | Deny removes `clinical.record.read_authorized`; unit-scoped responsibility reported as excluded |
| Department A / unit A1 (own) | legacy + department-scoped + unit-scoped | department-scoped deny | Full in-context composition; nothing excluded |
| Department B (foreign) | legacy unscoped only | none | Identical; scoped records excluded, no violation because they remain inside the membership scope |

Every in-scope difference is attributable to a named deny or to a responsibility clipped by the
legacy permission ceiling; the test fails if a difference is unexplained. Records outside the
actor's membership scope are reported as `scopeViolations` and are never applied in any context.

## Designation deferral acceptance (RBAC-REV-07)

- **Disposition:** the manual and credential-synchronized `staff_designations` write/verification
  workflow is **accepted as deferred for Phase 1 scope**.
- **Direction:** user instruction recorded 2026-12-04, completing the earlier 2026-12-03 deferral.
- **Conditions of acceptance:**
  - designation records remain non-authoritative and cannot be used to infer clinical authority;
  - no designation write or verification endpoint is added under Phase 1;
  - any future designation workflow requires a separately approved clinical credential mapping and
    its own security/clinical review;
  - Phase 1 exit evidence does not depend on designation data.
- **Named clinical sign-off:** still required in the reviewer column above; this row records the
  engineering and product-scope disposition, not a clinical endorsement.

## Verification (local synthetic `medveris_test`)

Re-run on 2026-12-04 against commit `141ccd5` (supersedes the 69-test figure recorded at `3f698cf`):

| Check | Result |
|---|---|
| 8 authorization/responsibility unit files, including the contextual parity matrix | 8 files, 77 tests passed |
| `tests/integration/responsibility-shadow-rls.test.ts` | 2 passed |
| `tests/integration/rbac-scope-containment.test.ts` | 3 passed |
| `tests/integration/content.test.ts` | 7 passed |
| `npm run typecheck` | Passed |
| Targeted ESLint on changed files | Passed |
| `git diff --check` | Passed |

Migration `172` was applied only to the local synthetic `medveris_test` database. No hosted,
staging or production database was read or written.

## Reviewer-ready evidence package (RBAC-REV-01 – RBAC-REV-09)

Every row below is prepared for an independent reviewer. `Reviewer name`, `Review date` and `Findings`
are deliberately blank and `Outcome` is `Pending`; nothing in this document records an approval.
Reviewer evidence must be added by the named role after inspecting the cited files and test results.

Template: each row states the criterion, the implemented behaviour, source files, migrations, tests,
existing local results, known limitations and the exact question that needs reviewer confirmation.

### RBAC-REV-01 — Catalog and legacy-role mapping

- **Review criterion:** every legacy role maps to candidate responsibilities or to a documented compatibility exception, and no candidate bundle carries a permission its mapped roles do not all hold.
- **Implemented behaviour:** 47 legacy roles map to candidate responsibilities or a documented compatibility exception; candidate bundles contain only the intersection of their mapped roles' permissions.
- **Source files:** `packages/authz/src/responsibilities.ts`, `packages/authz/src/legacy-role-responsibilities.ts`, `packages/authz/src/responsibility-shadow.ts`.
- **Migrations:** `162_rbac_responsibility_shadow.sql`, `163_rbac_responsibility_shadow_backfill.sql`.
- **Tests:** `tests/unit/authz-responsibility-catalog.test.ts`, `tests/unit/authz-legacy-role-responsibilities.test.ts`, `tests/unit/authz-matrix.test.ts`.
- **Existing results (local synthetic):** 2 + 2 + 30 tests passed; `npm run typecheck` and targeted ESLint passed.
- **Known limitations:** the mapping is shadow-only and no route or RLS decision consumes it; the catalog is not approved by Product/Security/Clinical.
- **Question for confirmation:** is a candidate responsibility bundle that only carries the shared permission ceiling of its mapped roles acceptable as the Phase 1 catalog, or must any role split into narrower responsibilities before acceptance?
- **Reviewer role required:** Security
- **Reviewer name:**
- **Review date:**
- **Outcome:** Pending
- **Findings:**

### RBAC-REV-02 — Permission-bundle parity

- **Review criterion:** every role and representative multi-role union reproduces its legacy permission bundle with no added or missing permission at role level.
- **Implemented behaviour:** the shadow projection reproduces the legacy bundle for each role and for multi-role unions; differences are limited to scope context.
- **Source files:** `packages/authz/src/responsibility-shadow.ts`, `apps/api/src/auth/session.ts`, `apps/api/src/routes/me.ts`, `apps/api/src/routes/content.ts`.
- **Migrations:** `162_rbac_responsibility_shadow.sql`.
- **Tests:** `tests/unit/authz-responsibility-shadow.test.ts`, `tests/unit/authz-responsibility-shadow-composition.test.ts`.
- **Existing results (local synthetic):** 4 + 8 tests passed.
- **Known limitations:** this is bundle parity only; route- and resource-level parity is RBAC-REV-03/05 and route enforcement remains off.
- **Question for confirmation:** does role-level bundle parity suffice as Phase 1 evidence, given that route-level and resource-level parity are reviewed separately in RBAC-REV-03 and RBAC-REV-06?
- **Reviewer role required:** Security
- **Reviewer name:**
- **Review date:**
- **Outcome:** Pending
- **Findings:**

### RBAC-REV-03 — Contextual actor/resource parity

- **Review criterion:** composition honours an explicit department/unit context; scoped records apply only inside their scope; context-excluded records are reported and never applied.
- **Implemented behaviour:** composition takes an evaluation context; a department-scoped record does not apply to another department; a unit-scoped record applies only to the exact unit; out-of-scope records surface as `scopeViolations` and are never applied.
- **Source files:** `packages/authz/src/responsibility-shadow.ts`, `apps/api/src/routes/me.ts`.
- **Migrations:** `162_rbac_responsibility_shadow.sql`, `164_rbac_scoped_access_review.sql`.
- **Tests:** `tests/unit/authz-contextual-parity.test.ts` (matrix in this document), `tests/unit/authz-responsibility-shadow-composition.test.ts`.
- **Existing results (local synthetic):** 3 + 8 tests passed; the four-row matrix passes with no unexplained difference.
- **Known limitations:** only `GET /me/capabilities` passes a context; other projections use the unscoped default; no route guard reads the composition.
- **Question for confirmation:** should a department-scoped assignment also apply to unit-level context inside that department (the implemented answer is yes), or must unit context require a unit-scoped record exactly?
- **Reviewer role required:** Security and Clinical
- **Reviewer name:**
- **Review date:**
- **Outcome:** Pending
- **Findings:**

### RBAC-REV-04 — Lifecycle and separation of duties

- **Review criterion:** request/approve/reject/revoke, self-review denial, duplicate prevention, permission ceiling and expiry behave as specified and are audited.
- **Implemented behaviour:** the lifecycle forbids self-approval, duplicate active requests, elevation above the approver's ceiling, and use after expiry; every write is audited through the hash-chained path.
- **Source files:** `apps/api/src/routes/content.ts`, `apps/jobs/src/rbac.ts`, `packages/authz/src/responsibilities.ts`.
- **Migrations:** `167_rbac_shadow_lifecycle.sql`, `168_rbac_expiry_job_boundary.sql`, `169_rbac_scope_guards.sql`, `170_rbac_sync_lifecycle_compat.sql`.
- **Tests:** `tests/integration/content.test.ts`, `tests/unit/authz-phase1a.test.ts`, `tests/unit/authz.test.ts`.
- **Existing results (local synthetic):** `content.test.ts` 7 passed; 16 + 12 unit tests passed.
- **Known limitations:** approvals are shadow records only and grant no authority; concurrent approval/revocation races are covered by tests but not subjected to load testing.
- **Question for confirmation:** is an approver permission ceiling enforced by comparison against the approver's own legacy bundle sufficient, or must a separate approved ceiling policy exist before Phase 1 acceptance?
- **Reviewer role required:** Product and Security
- **Reviewer name:**
- **Review date:**
- **Outcome:** Pending
- **Findings:**

### RBAC-REV-05 — Tenant and scope boundaries

- **Review criterion:** cross-tenant reads and writes are denied by RLS, and department/unit scope checks deny cross-scope access.
- **Implemented behaviour:** tenant RLS filters every shadow read and blocks cross-tenant writes; scope normalisation rejects a scope outside the actor's membership.
- **Source files:** `packages/authz/src/responsibility-shadow.ts`, `apps/api/src/routes/content.ts`; RLS policies in `packages/db/migrations/162_rbac_responsibility_shadow.sql`, `169_rbac_scope_guards.sql`, `172_rbac_scope_containment.sql`.
- **Migrations:** `162_rbac_responsibility_shadow.sql`, `169_rbac_scope_guards.sql`, `172_rbac_scope_containment.sql`.
- **Tests:** `tests/integration/responsibility-shadow-rls.test.ts`, `tests/integration/rbac-scope-containment.test.ts`, `tests/unit/authz-contextual-parity.test.ts`.
- **Existing results (local synthetic):** 2 + 3 integration tests passed; contextual parity 3 passed.
- **Known limitations:** enforcement covers the shadow tables and the new scope guard only; no production data was touched and no hosted database was read.
- **Question for confirmation:** are shadow-table RLS and the lifecycle scope guard sufficient Phase 1 containment evidence while route enforcement stays off?
- **Reviewer role required:** Security
- **Reviewer name:**
- **Review date:**
- **Outcome:** Pending
- **Findings:**

### RBAC-REV-06 — Capability and access-review isolation

- **Review criterion:** the shadow context is exposed only where intended, the default projection is unscoped, and no route guard or RLS policy reads the composition.
- **Implemented behaviour:** the context is loaded only for `GET /me/capabilities`; `/admin/access-review` is read-only; no route guard or RLS policy imports the composition.
- **Source files:** `apps/api/src/auth/session.ts`, `apps/api/src/routes/me.ts`, `apps/api/src/routes/content.ts`.
- **Migrations:** `164_rbac_scoped_access_review.sql`, `165_rbac_shadow_reconciliation.sql`, `166_rbac_shadow_sync_refresh.sql`.
- **Tests:** `tests/integration/content.test.ts`, `tests/unit/authz-responsibility-shadow-composition.test.ts`, `tests/unit/route-authz-coverage.test.ts`.
- **Existing results (local synthetic):** `content.test.ts` 7 passed, including the shadow-only capability projection and scoped access-review evidence.
- **Known limitations:** `route-authz-coverage.test.ts` measures matrix description coverage, not runtime enforcement; enforcement conversion is Phase 6 work and remains off.
- **Question for confirmation:** is a read-only access review with no enforcement path acceptable for Phase 1, given that enforcement is deferred to Phase 6 behind an explicit approval?
- **Reviewer role required:** Security and Product
- **Reviewer name:**
- **Review date:**
- **Outcome:** Pending
- **Findings:**

### RBAC-REV-07 — Designation scope disposition

- **Review criterion:** the `staff_designations` disposition is acceptable for Phase 1 scope and grants no authority.
- **Implemented behaviour:** the designation table keeps tenant RLS and audit but has no write or verification lifecycle and cannot be used to infer clinical authority; the deferral is recorded above.
- **Source files:** `packages/db/migrations/162_rbac_responsibility_shadow.sql`, `packages/authz/src/responsibilities.ts` (designation mapping), `apps/api/src/routes/me.ts`.
- **Migrations:** `162_rbac_responsibility_shadow.sql`.
- **Tests:** `tests/unit/authz-responsibility-catalog.test.ts`, `tests/unit/authz-contextual-parity.test.ts`.
- **Existing results (local synthetic):** 2 + 3 tests passed; no designation record contributes to any composition.
- **Known limitations:** the designation workflow is deferred, so credential-synchronised designations cannot be verified or written under Phase 1; any future workflow needs a separately approved clinical credential mapping.
- **Question for confirmation:** is deferring the designation write/verification workflow — with designations remaining non-authoritative — acceptable for Phase 1 exit?
- **Reviewer role required:** Clinical and Product
- **Reviewer name:**
- **Review date:**
- **Outcome:** Pending
- **Findings:**

### RBAC-REV-08 — Migration, job and enforcement boundary

- **Review criterion:** migrations touch only the local synthetic test database, the jobs role holds only the narrow access it needs, and no enforcement flag or shadow-based authorization path exists.
- **Implemented behaviour:** every RBAC migration was applied only to the local synthetic `medveris_test`; the jobs role holds `EXECUTE` on `app.expire_rbac_shadow_records()` plus read/append on departmental requests; no enforcement flag exists.
- **Source files:** `apps/jobs/src/rbac.ts`, `apps/jobs/src/department-escalation.ts`, `apps/jobs/src/dispatch.ts`, `packages/db/migrations/173_department_escalation_jobs.sql`.
- **Migrations:** `162`–`174` (RBAC slices `162`–`170`, `172`; departmental request slices `171`, `173`, `174`).
- **Tests:** `tests/integration/responsibility-shadow-rls.test.ts`, `tests/integration/rbac-scope-containment.test.ts`, `tests/integration/department-escalation.test.ts`.
- **Existing results (local synthetic):** 2 + 3 integration tests passed; escalation sweep 1 test passed.
- **Known limitations:** no hosted migration ledger was inspected; staging and production remain unverified and require separate authorization.
- **Question for confirmation:** is a local-synthetic-only migration record, with no hosted ledger inspection, acceptable Phase 1 evidence pending a separately authorised staging verification?
- **Reviewer role required:** Security and Operations
- **Reviewer name:**
- **Review date:**
- **Outcome:** Pending
- **Findings:**

### RBAC-REV-09 — Database enforcement of target-membership scope

- **Review criterion:** the database rejects a record whose scope differs from the target membership's department/unit, on insert and again at approval.
- **Implemented behaviour:** `app.validate_rbac_lifecycle_scope()` rejects a manual responsibility or grant whose scope differs from the target membership's scope at insert and re-checks at approval; a membership narrowed while a request awaited review invalidation.
- **Source files:** `packages/db/migrations/172_rbac_scope_containment.sql`, `apps/api/src/routes/content.ts`, `packages/authz/src/responsibilities.ts`.
- **Migrations:** `172_rbac_scope_containment.sql` (pairs with `169_rbac_scope_guards.sql`).
- **Tests:** `tests/integration/rbac-scope-containment.test.ts` (direct-write negatives: unscoped, sibling unit, narrowed membership).
- **Existing results (local synthetic):** 3 tests passed.
- **Known limitations:** the guard covers `staff_responsibilities` and `permission_grants`; it is not a general RLS policy and does not enforce route authorization.
- **Question for confirmation:** does a trigger-level scope guard on the two lifecycle tables satisfy Phase 1 database containment, or is a policy-level check also required before acceptance?
- **Reviewer role required:** Security
- **Reviewer name:**
- **Review date:**
- **Outcome:** Pending
- **Findings:**

## Sign-off block (blank until an independent reviewer records it)

| Role | Name | Date | Scope reviewed | Outcome | Findings |
|---|---|---|---|---|---|
| Security reviewer | | | RBAC-REV-01, 02, 03, 05, 06, 08, 09 | Pending | |
| Product reviewer | | | RBAC-REV-04, 06, 07 | Pending | |
| Clinical reviewer | | | RBAC-REV-03, 07 | Pending | |
| Operations reviewer | | | RBAC-REV-08 | Pending | |

No approval, signature or endorsement is implied by this table. Enforcement stays disabled and no
shadow record authorizes or denies a real clinical route.

## Reviewer decision tracking (added 2026-12-05)

The four independent review packages, the reviewer response template, the approval
tracker and the reviewer invitations are prepared under `docs/governance/`:

- docs/governance/PHASE1_SECURITY_APPROVAL.md (RBAC-REV-01, 02, 03, 05, 06, 08, 09)
- docs/governance/PHASE1_PRODUCT_APPROVAL.md (RBAC-REV-04, 06, 07)
- docs/governance/PHASE1_CLINICAL_APPROVAL.md (RBAC-REV-03, 07)
- docs/governance/PHASE1_OPERATIONS_APPROVAL.md (RBAC-REV-08)
- docs/governance/PHASE1_REVIEWER_RESPONSE_TEMPLATE.md
- docs/governance/PHASE1_APPROVAL_TRACKER.md
- docs/governance/reviewer-invitations/{security,product,clinical,operations}.md

No reviewer identity, date or decision has been recorded. Every RBAC-REV row retains
its `Pending` outcome until a documented reviewer response is received and transcribed
into the table above and into the corresponding governance package. The four-role
sign-off table remains blank until then.

## Remaining gaps before formal Phase 1 acceptance

1. Independent reviewer names, roles, dates, outcomes and findings for RBAC-REV-01–09.
2. Reviewer confirmation of the contextual parity semantics above, including whether a
   department-scoped assignment should apply to unit-level context within that department (the
   implemented answer is yes; unit-scoped records require the exact unit).
3. Reviewer confirmation that the designation deferral is acceptable for Phase 1 scope.
4. No enforcement conversion; that remains Phase 6 work and must default off.

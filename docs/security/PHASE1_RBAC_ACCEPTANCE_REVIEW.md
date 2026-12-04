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

| Check | Result |
|---|---|
| 7 authorization/responsibility unit files, including the new contextual parity matrix | 69 tests passed |
| `tests/integration/responsibility-shadow-rls.test.ts` | 2 passed |
| `tests/integration/rbac-scope-containment.test.ts` (new) | 3 passed |
| `npm run typecheck` | Passed |
| Targeted ESLint on changed files | Passed |
| `git diff --check` | Passed |

Migration `172` was applied only to the local synthetic `medveris_test` database. No hosted,
staging or production database was read or written.

## Remaining gaps before formal Phase 1 acceptance

1. Independent reviewer names, roles, dates, outcomes and findings for RBAC-REV-01–09.
2. Reviewer confirmation of the contextual parity semantics above, including whether a
   department-scoped assignment should apply to unit-level context within that department (the
   implemented answer is yes; unit-scoped records require the exact unit).
3. Reviewer confirmation that the designation deferral is acceptable for Phase 1 scope.
4. No enforcement conversion; that remains Phase 6 work and must default off.

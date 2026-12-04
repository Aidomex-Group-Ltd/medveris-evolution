# Canonical plan for migrations 161-163 (and related MVS migrations)

- **Branch:** `fix/ci-plan-name-test`
- **Reviewed HEAD:** `75fc4d66c38e45ee0ba1b47d0ac74849203712bb`
- **Report date:** 2026-12-04
- **Status:** Planning only. No migration edited, applied, renumbered, or marked applied.

## Competing migration sets

| Set | Files | Source | Status |
|---|---|---|---|
| Flexible RBAC | `161_flexible_rbac.sql`, `162_departmental_requests.sql`, `163_patient_number_and_aliases.sql` | `.worktree/enhancements` (untracked) | unapplied, branch-only |
| MVS patient identification + shadow RBAC | `161_patient_identification.sql` ... `174_department_escalation_notifications.sql` | `.worktree/enhancements-implementation` (committed) and `feat/mvs-patient-id` | applied in local test DB; branch-only in git |

## Comparison matrix

| Capability | Flexible RBAC set | MVS/shadow set | Existing schema already supports? | Recommendation |
|---|---|---|---|---|
| RBAC responsibilities | new `responsibilities`, `staff_responsibilities`, `staff_designations`, `permission_grants` | related `responsibilities`, `staff_designations`, `staff_responsibilities`, `permission_grants`, `access_review_events` | yes: 47 roles, memberships, role grants, facility scoping, temporary grants, revocation, audit | reuse existing authorization; implement responsibilities as reviewed catalog/shadow only |
| Department requests | extends `care_recommendations` with request kind, authorisation, references, assignment, due/escalation | `171_department_requests.sql` departmental request persistence | partial: `care_recommendations` with department routing, encounter linkage NOT NULL | decide canonical request entity; make encounter linkage nullable or separate table |
| Patient identifiers | `patient_number` + aliases | `patient_number*`, tenant prefixes/sequences, trigger allocation | yes: UUID, `public_id`, `local_mrn`, tenant links, merge/survivor | do not add competing identifier without DEC-07; MVS may be derived alias only |
| Shadow parity/evidence | none | `162`-`170` shadow/reconciliation/lifecycle/scope guards | no runtime enforcement yet | keep shadow-only until parity evidence |

## Duplicate structures to avoid

- Do not apply both `responsibilities` table variants; shapes and status values differ (user-scoped vs membership-scoped).
- Do not create a second patient identity system; `public_id` + `local_mrn` already separate system vs facility identity.
- Do not create a second department request entity without deciding whether `care_recommendations` is canonical.
- Do not seed responsibility rows with empty permissions without reviewed mapping.

## Canonical implementation path (recommended)

1. Keep existing roles, memberships and role grants as the migration bridge.
2. Implement responsibilities as a reviewed catalog, not a second authorization engine.
3. Keep shadow status only until parity evidence exists.
4. Keep `FEATURE_RBAC_ENFORCE=false`.
5. Reconcile the two migration sets into one numbered, reviewed forward-only series before any application.
6. If a new migration is genuinely necessary, prepare proposed SQL for review only; do not execute it.

## If a new migration is genuinely necessary

Prepare a proposed migration design and SQL for review only. Do not execute it, add it to an applied migration sequence, or alter a migration ledger. Required contents:
- intended business capability;
- tables, columns, indexes, constraints, policies affected;
- overlap with existing migrations and application code;
- tenant isolation and RLS implications;
- compatibility with existing data;
- rollback/recovery implications;
- whether the capability can be implemented without a new migration.

## Numbering rule

- Never edit an applied migration.
- Preserve forward-only history.
- Resolve the `161` collision before either set is applied.
- Renumbering is allowed only on unapplied branch artifacts and only in a single authorized integration branch.

## Outstanding blockers

- DEC-07 unresolved.
- No staging/production ledger inspection.
- No Phase 1 shadow parity evidence.
- No implementation authorization for patient identifiers or RBAC enforcement.

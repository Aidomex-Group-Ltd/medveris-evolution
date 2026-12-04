# Medveris migration reconciliation checklist (161-174 and related)

- **Branch:** `fix/ci-plan-name-test`
- **Reviewed HEAD:** `0bc85f8ddbc71dae898bea24a3289a3bcc15b6c1`
- **Document date:** 2026-12-04
- **Status:** Planning/read-only only. No migration edited, applied, renumbered or marked applied. No ledger changed.
- **Companion documents:** `docs/architecture/MIGRATION_161_163_CANONICAL_PLAN.md`, `docs/architecture/MIGRATION_161_RECONCILIATION.md`, `docs/implementation/MEDVERIS_PHASE2_RECONCILIATION_REPORT.md`, `docs/implementation/PATIENT_IDENTITY_COMPATIBILITY_MATRIX.md`.

## 1. Known migration sets

| Set | Files | Source | Commit status | Applied where |
|---|---|---|---|---|
| Flexible RBAC | `161_flexible_rbac.sql`, `162_departmental_requests.sql`, `163_patient_number_and_aliases.sql` | `.worktree/enhancements` (untracked) | uncommitted, branch-only | nowhere (unapplied) |
| MVS patient identification + shadow RBAC | `161_patient_identification.sql` ... `174_department_escalation_notifications.sql` | `.worktree/enhancements-implementation` (committed) and `feat/mvs-patient-id` | committed on implementation branch; branch-only | applied in local test DB `medveris_test` |
| Active checkout | `001` ... `160_reenable_price_catalogue_rls.sql` | `fix/ci-plan-name-test` | committed | unknown for hosted; local test DB has 161+ |

## 2. Duplicate migration numbers

| Number | File A | File B | Conflict type |
|---|---|---|---|
| 161 | `161_flexible_rbac.sql` (RBAC/responsibilities/departments/patient aliases) | `161_patient_identification.sql` (MVS facility-sequential IDs) | Same number, incompatible intent and schema |
| 162 | `162_departmental_requests.sql` (extends `care_recommendations`) | `162_rbac_responsibility_shadow.sql` (shadow RBAC) | Same number, different capability |
| 163 | `163_patient_number_and_aliases.sql` (patient_number + aliases) | `163_rbac_responsibility_shadow_backfill.sql` (shadow backfill) | Same number, different capability |

Numbers 164-174 exist only in the MVS/shadow set. No duplicate numbers beyond 161-163 are known.

## 3. Dependencies

- `161_patient_identification.sql` depends on existing `patients`, `tenants`, `tenant_patient_links`, and creates `tenant_patient_sequences`, prefix functions/triggers, and modifies `app.patient_enrollment_lookup`.
- Flexible RBAC `161` depends on existing `tenants`, `users`, `departments`, `units`, `memberships`, roles and RLS helper functions.
- `162_departmental_requests.sql` depends on `care_recommendations`, `departments`, `users` and on `department_id` existing.
- MVS shadow chain 162-174 depends on 161 MVS and on RBAC shadow tables.
- Both 161s depend on migration 160 being applied (RLS on price catalogue) only indirectly; both assume core schema through 160.

## 4. Schema overlap

| Capability | Flexible RBAC set | MVS/shadow set | Existing schema already supports? | Overlap risk |
|---|---|---|---|---|
| RBAC responsibilities | `responsibilities`, `staff_responsibilities`, `staff_designations`, `permission_grants` | related `responsibilities`, `staff_designations`, `staff_responsibilities`, `permission_grants`, `access_review_events` | yes: 47 roles, memberships, role grants, facility scoping, temporary grants, revocation, audit | Two incompatible table shapes (user-scoped vs membership-scoped); status values differ |
| Department requests | extends `care_recommendations` (request_kind, authorised_by, references, assignment, due/escalation) | `171_department_requests.sql` separate persistence | partial: `care_recommendations` with department routing, `encounter_id NOT NULL` | Two candidate request entities; need one canonical |
| Patient identifiers | `patient_number` + aliases | `patient_number*`, tenant prefixes/sequences, trigger allocation | yes: UUID, `public_id`, `local_mrn`, tenant links, merge/survivor | Competing identifier architecture; DEC-07 unresolved |
| Shadow parity/evidence | none | 162-170 shadow/reconciliation/lifecycle/scope guards | no runtime enforcement yet | Shadow tables only; no enforcement |

## 5. Data transformation overlap

- Both sets touch `patients` (`patient_number` columns) and `tenants` (`patient_id_prefix`), with different constraints and triggers.
- MVS 161 backfills `patient_number` from `created_tenant_id`/first link; flexible 163 only adds column/index without backfill.
- MVS 161 adds `tenant_patient_sequences` and triggers; flexible set has no sequence table.
- MVS `patient_enrollment_lookup` is recreated to accept MVS number; flexible set does not modify it.
- Both affect RLS policies on new tables.

## 6. Potential destructive changes

- `DROP FUNCTION IF EXISTS app.patient_enrollment_lookup(...)` in MVS 161 replaces an existing function signature; rollback requires restoring prior definition.
- `ALTER TABLE ... DROP CONSTRAINT IF EXISTS` statements in both sets remove constraints before re-adding; if interrupted, constraints may be missing.
- `DROP TRIGGER IF EXISTS` statements remove triggers before recreating; partial failure could leave no trigger.
- Unique indexes on `patient_number`/prefix could fail if duplicate data exists in hosted DBs (not present in test DB but unverified elsewhere).
- `VALIDATE CONSTRAINT` in flexible 162 could fail on existing rows if `authorised_by`/`authorisation_basis` missing.
- Renumbering or editing applied migrations is prohibited and would corrupt ledger history.

## 7. Canonical forward-only migration strategy (recommended, not authorized)

1. Treat both 161 files and all 161-174 artifacts as branch artifacts until a single authorized integration branch exists.
2. Never edit an applied migration; preserve forward-only history.
3. Resolve the 161 collision before either set is applied or integrated.
4. Reuse existing schema where possible:
   - Keep UUID + `public_id` + `local_mrn` + tenant links + merge/survivor as canonical identity.
   - Keep 47 roles/memberships/role grants as migration bridge; responsibilities as reviewed catalog/shadow only.
   - Decide one canonical department request entity (`care_recommendations` vs separate table) before adding request kinds.
5. Keep RBAC shadow-only; `FEATURE_RBAC_ENFORCE=false`.
6. Renumber unapplied branch artifacts only on a single authorized integration branch, after confirming target ledger.
7. Prepare proposed SQL for review only; do not execute. Each proposed migration must document: business capability, affected tables/columns/indexes/constraints/policies, overlap, tenant/RLS implications, data compatibility, rollback/recovery, and whether it can be avoided.
8. Validate in an isolated test DB only; never staging/production.

## 8. Pre-integration checklist

- [ ] Confirm active branch and HEAD; working tree clean.
- [ ] Confirm target integration branch authorized by repository owner.
- [ ] Inspect local test ledger (done: through 174, MVS 161 applied, flexible 161 not).
- [ ] Inspect staging ledger (not done; requires authorization).
- [ ] Inspect production ledger (not done; requires authorization).
- [ ] Record all three ledger states in a reconciliation note.
- [ ] Resolve DEC-07 (identifier) and DEC-01/02/03 (RBAC/departments) before any migration authorization.
- [ ] Decide canonical department request entity.
- [ ] Decide responsibilities table shape and status values.
- [ ] Decide whether MVS columns remain derived alias or are dropped from plan.
- [ ] Prepare renumbering proposal on unapplied artifacts only.
- [ ] Review proposed SQL with Security/Clinical/Finance as applicable.
- [ ] Validate in isolated test DB with rollback rehearsal.
- [ ] Attach parity/evidence to named commit.

## 9. Read-only verification queries (for authorized environments only)

Local test (already performed, read-only):
- Highest applied migration: `SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1;` (or equivalent ledger table) → 174.
- MVS columns present: `SELECT column_name FROM information_schema.columns WHERE table_name='patients' AND column_name IN ('patient_number','patient_number_tenant_id','patient_number_assigned_at');`
- Flexible RBAC tables present: `SELECT to_regclass('public.responsibilities'), to_regclass('public.staff_responsibilities');` → null on test DB (MVS path).
- Counts: `SELECT count(*) FROM patients; SELECT count(*) FILTER (WHERE patient_number IS NOT NULL) FROM patients; SELECT count(*) FROM tenant_patient_links; SELECT count(*) FILTER (WHERE local_mrn IS NOT NULL) FROM tenant_patient_links;`

Staging/production (to be run read-only with authorization; do not connect now):
- Migration ledger highest version and list of 161-174.
- Presence/absence of `patients.patient_number*`, `tenants.patient_id_prefix`, `tenant_patient_sequences`.
- Presence/absence of `responsibilities`, `staff_responsibilities`, `staff_designations`, `permission_grants`, `patient_identifier_aliases`, `department_requests`.
- Counts of patients, links, null identifiers.
- Any failed/partial migration records.

## 10. Safety assessment

- Current migration state is not release-ready: duplicate 161 unresolved, DEC-07 unresolved, no hosted ledger verification, no parity evidence.
- No destructive change should be authorized until DEC decisions and ledger reconciliation are complete.
- Existing applied local test migrations must not be edited or re-run against hosted databases.

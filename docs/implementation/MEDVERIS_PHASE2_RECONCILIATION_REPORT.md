# Medveris Phase 2 reconciliation report

- **Branch:** `fix/ci-plan-name-test`
- **Reviewed HEAD:** `75fc4d66c38e45ee0ba1b47d0ac74849203712bb`
- **Report date:** 2026-12-04
- **Scope:** repository/migration reconciliation, patient identity compatibility, registration-path verification
- **Production or staging data modified:** none
- **Migrations applied by this work:** none (existing local test database inspected only)

## 1. Confirmed repository and branch state

- Repository root: `/home/aidomex/medveris`
- Current branch: `fix/ci-plan-name-test`
- HEAD: `75fc4d66c38e45ee0ba1b47d0ac74849203712bb`
- Working tree before this pass: clean
- Commits reviewed:
  - `b17ef70` — emergency and maternity patient identity/link corrections
  - `75fc4d6` — remediation report
- Both commits are present in the current branch and ancestry.

Repository-state table:

| Worktree | Branch | HEAD | Migration files | Status |
|---|---|---|---|---|
| `/home/aidomex/medveris` | `fix/ci-plan-name-test` | `75fc4d6` | through `160` only | active checkout; clean |
| `/home/aidomex/medveris/.worktree/enhancements` | `feat/flexible-rbac-departmental-workflows` | `38841f9` | untracked `161_flexible_rbac.sql`, `162_departmental_requests.sql`, `163_patient_number_and_aliases.sql` | branch-only, uncommitted |
| `/home/aidomex/medveris/.worktree/enhancements-implementation` | `feat/enhancements-implementation` | `92c05f4` | committed `161_patient_identification.sql` ... `174_department_escalation_notifications.sql` | branch-only, committed |
| `feat/mvs-patient-id` | `feat/mvs-patient-id` | (not checked out) | `161_patient_identification.sql` | branch-only |
| local test DB `medveris_test` | n/a | n/a | ledger through `174` incl. `161_patient_identification.sql` | applied (test only) |

## 2. Migration comparison and conflict matrix

| Migration | Source | Intent | Overlap | Status |
|---|---|---|---|---|
| `161_flexible_rbac.sql` | enhancements (untracked) | RBAC/responsibility foundation | duplicates existing 47 roles/memberships/role grants; also collides with MVS 161 | unapplied, branch-only |
| `162_departmental_requests.sql` | enhancements (untracked) | extend `care_recommendations` | overlaps existing department routing/queues | unapplied, branch-only |
| `163_patient_number_and_aliases.sql` | enhancements (untracked) | patient number + aliases | duplicates `public_id`/`local_mrn` purposes | unapplied, branch-only |
| `161_patient_identification.sql` | MVS / enhancements-implementation | MVS facility-sequential IDs | competes with flexible 161; adds `patient_number*` | applied in local test DB; branch-only in git |
| `162_rbac_responsibility_shadow.sql` ... `174_...` | enhancements-implementation | shadow RBAC/department requests | parallel model; not on active branch | applied in local test DB; branch-only in git |

Key finding: the number `161` is used by two incompatible migrations. The local test database has already applied the MVS set (`161_patient_identification.sql`) and the shadow/department chain through `174`. The active branch has neither. No migration was executed or renumbered by this work.

## 3. Canonical patient identity design

Baseline (preserved, not replaced):

- `patients.id`: internal UUID, canonical database identity.
- `patients.public_id`: stable system-wide identity (`MV-XXXX-XXXX-XXXX-XXXX`), immutable, FHIR-facing.
- `tenant_patient_links.local_mrn`: facility-specific human-readable identifier.
- `tenant_patient_links`: association between patient and facility.
- `patients.merged_into`: merge/survivor resolution.
- `created_tenant_id`: origin facility.

MVS `patient_number` / `patient_number_tenant_id` / `patient_number_assigned_at`, tenant prefixes and sequences exist in the test database and MVS migration, but DEC-07 (identifier format/namespace) is unresolved. This is a competing identifier architecture that must not be adopted as canonical without explicit approval. It may remain as a derived compatibility alias if approved, but `public_id` and UUID remain canonical.

## 4. Registration-path coverage

| Path | public_id | tenant link | local_mrn | patient_number (DB trigger) | Notes |
|---|---|---|---|---|---|
| Reception assisted registration | yes | yes | yes | yes (created_tenant_id set) | canonical; idempotency key supported |
| Patient enrollment | N/A (existing patient) | yes if missing | yes | unchanged | links existing patient; advisory lock |
| Emergency temporary registration | yes | yes | yes (fixed) | yes (created_tenant_id set) | fixed in b17ef70 |
| Data exchange import | yes | yes | yes | yes (created_tenant_id set) | uses shared domain functions |
| Auth self-registration | yes | no | no | no (created_tenant_id null) | patient-account path; no facility context; DEC needed |
| Maternity newborn patient creation | yes (fixed) | yes (fixed) | yes (fixed) | yes (created_tenant_id set) | fixed in b17ef70 |

## 5. DEC-01 through DEC-10 status

See `docs/implementation/MEDVERIS_DECISION_RESOLUTION_REGISTER.md`. All remain unapproved. No decision was marked approved by this work.

## 6. Tests executed

| Command | Exit code | Result |
|---|---|---|
| `npm run typecheck` | 0 | passed |
| `npx vitest run tests/unit/domain.test.ts` | 0 | 16 tests passed |
| `npx vitest run tests/integration/emergency.test.ts` | 0 | 3 tests passed |
| `npx vitest run tests/integration/clinical-ai-and-maternity.test.ts` | 0 | 2 tests passed |
| `npx vitest run tests/integration/patients.test.ts tests/integration/patient-merge.test.ts tests/integration/fhir.test.ts` | 0 | 19 tests passed |

## 7. Database verification status

- An authorized isolated local test database was available: `medveris_test` on localhost.
- Connection used the local postgres superuser for inspection only; no production/staging connection was made.
- Highest applied migration in `medveris_test`: `174_department_escalation_notifications.sql`.
- `161_patient_identification.sql` is applied in `medveris_test`; flexible RBAC `161_*` is not.
- 202 patients / 198 with `patient_number`; 194 links / 180 with `local_mrn` in the test database.
- No migration was applied, renumbered, or marked applied by this work.
- Production and staging migration ledgers were not inspected.

## 8. Recommended implementation sequence

1. Record owners and decisions for DEC-01..DEC-10 (human approvals).
2. Reconcile the two 161-163 migration sets into one reviewed forward-only series.
3. Inspect staging/production migration ledgers with approved access.
4. Keep RBAC enforcement disabled; implement responsibility catalog as shadow-only.
5. Add transactional department request tests.
6. Add registration-path integration and concurrency tests.
7. Keep all enhancement feature flags off until staging evidence exists.

## 9. Outstanding risks and blockers

- DEC-07 unresolved; MVS columns already present in test DB but not approved.
- Migration numbering collision unresolved.
- No production/staging ledger verification.
- Auth self-registration has no facility context; policy decision needed.
- MRN double-hyphen format remains for slugs ending in `-`; existing identifiers must be preserved.

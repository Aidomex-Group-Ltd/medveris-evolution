# Migration 161 reconciliation note

- **Status:** Planning only; no migration has been edited, applied, or backfilled.
- **Branch:** `fix/ci-plan-name-test`
- **Date:** 2026-12-04

## Collision

| Branch | File | Purpose |
|---|---|---|
| `feat/mvs-patient-id` | `packages/db/migrations/161_patient_identification.sql` | MVS facility-sequential patient identifiers |
| enhancement branch | `packages/db/migrations/161_flexible_rbac.sql` | Flexible RBAC/responsibility foundation |
| enhancement branch | `packages/db/migrations/162_departmental_requests.sql` | Departmental requests |
| enhancement branch | `packages/db/migrations/163_patient_number_and_aliases.sql` | Patient number and aliases |

## Reconciliation plan

1. Treat both `161_*` files as branch artifacts until a single integration branch is authorized.
2. Do not renumber or merge migrations until the active branch and target migration ledger are confirmed.
3. Preserve migration history as forward-only; never edit an applied migration.
4. Reconcile the duplicate number before any patient-identifier or RBAC migration is authorized.
5. Record the final numbering decision in this file and in the Phase 0 decision log.

## Blockers

- DEC-07 is unresolved.
- No hosted migration ledger inspection has been performed.
- No Phase 1 shadow parity evidence exists.
- No implementation authorization exists for patient identifiers or RBAC enforcement.

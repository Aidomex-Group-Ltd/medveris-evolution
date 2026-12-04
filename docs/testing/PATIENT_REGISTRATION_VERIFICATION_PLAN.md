# Patient registration verification plan

- **Branch:** `fix/ci-plan-name-test`
- **Reviewed HEAD:** `75fc4d66c38e45ee0ba1b47d0ac74849203712bb`
- **Report date:** 2026-12-04

## Scope

Verify emergency, maternity newborn, reception, enrollment, data import and auth self-registration paths for:
- valid patient identity generation;
- correct patient insert;
- facility association where required;
- consistent facility MRN;
- uniqueness and tenant isolation;
- safe retries/duplicate submissions;
- existing patient/MRN resolution;
- merge identity preservation;
- unauthorized tenant rejection.

## Unit tests

- `tests/unit/domain.test.ts` (16 tests): random public ID alphabet/uniqueness, invalid ID rejection, MRN derivation, encounter transitions.
- Recommended additions: MRN double-hyphen characterization test (current behavior), public ID collision retry logic (pure function not currently exported; route-level only).

## Integration tests (existing, passed)

- `tests/integration/emergency.test.ts`: 3 tests passed.
- `tests/integration/clinical-ai-and-maternity.test.ts`: 2 tests passed.
- `tests/integration/patients.test.ts`: 9 tests passed.
- `tests/integration/patient-merge.test.ts`: passed (part of 19).
- `tests/integration/fhir.test.ts`: passed (part of 19).

## Recommended new integration tests

1. Emergency registration creates tenant link with non-null `local_mrn` and resolvable `public_id`.
2. Maternity newborn patient endpoint creates `public_id`, tenant link and `local_mrn`; repeated call rejected (`patient identity already linked`).
3. Two facilities receive distinct `local_mrn` for the same patient via enrollment.
4. Facility-scoped MRN uniqueness rejects duplicate `(tenant_id, local_mrn)`.
5. Cross-tenant access to a patient link is rejected by RLS.
6. Patient search resolves newly created emergency/maternity patients.
7. Merge preserves `public_id` references and redirects enrollment lookup.
8. FHIR read uses stable `public_id` after merge.
9. Unauthorized tenant receives 403/404 for patient resources.

## Concurrency tests

- Public ID allocation retry (5 attempts) under concurrent inserts.
- MRN uniqueness under concurrent registration in one facility.
- Enrollment advisory lock prevents duplicate links.

## Database verification (isolated local test DB)

- Database: `medveris_test` on localhost (test only).
- Highest applied migration: `174_department_escalation_notifications.sql`.
- `161_patient_identification.sql` applied; flexible RBAC `161_*` not applied.
- Counts: 202 patients (198 with `patient_number`); 194 links (180 with `local_mrn`).
- No production/staging verification performed.

## Safe setup steps for isolated DB (if unavailable)

1. Install PostgreSQL locally (not production).
2. Create `medveris_test` database and roles `medveris_migrator`, `medveris_runtime`, `medveris_jobs`.
3. Set passwords and update `.env.test` (gitignored) with local URLs ending in `_test`.
4. Run `npm run db:migrate` against `MIGRATION_DATABASE_URL`.
5. Run `npm run db:seed`.
6. Verify `assertTestDatabase` passes and no other test sessions are active.
7. Never use production/staging URLs or credentials.

## Execution commands (recorded)

- `npm run typecheck` -> exit 0.
- `npx vitest run tests/unit/domain.test.ts` -> exit 0, 16 tests.
- `npx vitest run tests/integration/emergency.test.ts` -> exit 0, 3 tests.
- `npx vitest run tests/integration/clinical-ai-and-maternity.test.ts` -> exit 0, 2 tests.
- `npx vitest run tests/integration/patients.test.ts tests/integration/patient-merge.test.ts tests/integration/fhir.test.ts` -> exit 0, 19 tests.

## Evidence limitations

- No production or staging database was inspected.
- No migration was applied or renumbered.
- New integration tests listed above are recommended, not yet implemented, except existing ones.
- MRN format change not implemented; existing identifiers preserved.

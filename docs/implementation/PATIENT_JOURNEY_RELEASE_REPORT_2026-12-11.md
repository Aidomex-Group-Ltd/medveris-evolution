# Patient journey: release report (2026-12-11)

**Branch:** `feat/patient-journey-e2e`, based on `origin/master` `05dd55c`.
**Audit and checklist:** [`PATIENT_JOURNEY_AUDIT_2026-12-11.md`](PATIENT_JOURNEY_AUDIT_2026-12-11.md).
**Release status:** **not released.** This branch is a pull request. Merging, the staging and production migrations and deploys of 204, and the production smoke test have not been done; each needs the owner's explicit, specific approval.

## What changed

| Area | Change |
|---|---|
| Journey events | 12 canonical events added to the transactional outbox next to the existing names: `patient.registered`, `encounter.checked_in`, `triage.completed`, `consultation.started`, `consultation.completed`, `lab.order.created`, `lab.result.verified`, `radiology.order.created`, `radiology.report.verified`, `prescription.created`, `prescription.dispensed`, `encounter.discharged`. `encounter.created`, `invoice.created` and `payment.received` already existed with these names and are unchanged. Payloads hold UUIDs and short tokens only. Each event has a deterministic idempotency key, so a retried request writes nothing twice. Retry, leasing, dead-lettering and consumer de-duplication are the existing outbox machinery. |
| Registry search | `/patients/discover` also matches a telephone number (the last 9 digits, so `+256 7…` and `07…` both match) and an exact encounter ID, both scoped to the facility. Results include the open visit's ID, state and opening time. The phone number and the visit reason are never returned. The search is audited with a match kind only (`identity`, `phone` or `encounter`); the search term itself is not stored. |
| Migration 204 | `encounters` state guard: completed, cancelled and entered-in-error stay closed, nothing goes back to planned or arrived, and a closing state sets `closed_at`. Encounter registry guard: the patient must be linked to the encounter's tenant. Partial index for active encounters per patient. No data is written; triggers only fire on new writes. Rollback: `packages/db/rollbacks/204_encounter_lifecycle_integrity_rollback.sql`. |
| Frontend | `QueuesPage` uses the shared `PatientPicker` instead of the recent-patients list. The picker shows the open visit state and names phone and encounter ID as search keys. |
| Logging | `bmi.screened` no longer logs the patient ID or the BMI value. |
| Tests | `tests/integration/patient-journey.test.ts` (20 tests), `tests/unit/journey-events.test.ts` (7 tests), and a `patientLabel` component test. Four fixtures in `catalog-billing-link` and `global-catalog` opened encounters for patients not linked to the tenant; they now link the patient first. |

Not changed, on purpose:
- DEC-07: the identifier schema and allocation (`patient_number`, migration 161) are untouched.
- Roles: no new role. Cashier work stays with `finance` and `billing_officer` (DEC-01 C: legacy bundles remain authoritative).
- Switches: `FEATURE_UNIVERSAL_BILLING`, `FEATURE_SIX_AREA_NAVIGATION` and `AUTHZ_ENFORCEMENT` are untouched.

## Tests actually run

All runs used a private, freshly rebuilt Postgres 14 test database (`medveris-journey-test` container on 127.0.0.1:55441, `db:setup` + `db:migrate` + `db:seed`), so no other session's test database was touched.

| Suite | Command | Result |
|---|---|---|
| Baseline before changes | `vitest … tests/integration/patients.test.ts tests/integration/patient-workspace.test.ts` | 28/28 passed |
| Journey unit tests | `vitest … tests/unit/journey-events.test.ts` | 7/7 passed |
| Journey integration | `vitest … tests/integration/patient-journey.test.ts` | 20/20 passed |
| Related integration suites (28 files: patients, workspace, merge, departments, radiology, emergency, wards, clinical, department requests, workflow payments, POS, jobs queue, FHIR, terminology, catalogue billing) | `vitest …` | 221/225 on the first run. The 4 failures were fixtures opening encounters for unlinked patients (the 204 guard working); after fixing them, `catalog-billing-link` passed. `global-catalog` needs a fresh DB (its fixed catalogue codes are not re-runnable), so it is covered by the full run below. |
| Web component tests | `(cd apps/web && npx vitest run src/components/__tests__/Pickers.test.tsx src/pages)` | 15/15 passed |
| Typecheck | `npm run typecheck` | passed |
| Lint | `npm run lint` | passed (0 warnings) |
| Full vitest suite | `npm test` on a fresh DB | 1726 passed, 2 failed, 3 todo (192 files). Both failures were mine: `patient-workspace-domain` expected the old projection without `activeEncounter`, and `migration-177-exchange-acls` caught 204 revoking privileges on an exchange-owned function without acting as the owner (a hosted-only defect). Both fixed; the two files plus the journey suites re-run 42/42. |
| 204 rollback and re-apply under hosted role limits | rollback SQL, ledger row removed, `db:migrate` with `medveris_migrator` NOINHERIT | Rollback dropped both triggers; re-migration recreated them; the link guard is owned by `medveris_exchange`, and neither guard function grants EXECUTE to PUBLIC |
| E2E (Playwright) | `npm run test:e2e` | Not run locally (shared local ports with other sessions); passed in CI on `2c9cc77` |
| CI | `ci.yml` on PR #55 | First push: `verify` failed on the same two tests as the local full run (secret scan passed). On fix commit `2c9cc77`, both `verify` jobs passed (lint, typecheck, full `npm test`, worker smoke, Playwright e2e and build in about 14 minutes), and both secret scans passed. |
| Migration 204 under hosted role limits | `db:migrate` with `medveris_migrator` set to `NOINHERIT` | Applied (first version, then the owner-role version above). A re-seed failed under NOINHERIT for an unrelated pre-existing reason: the seeder calls `suggest_facility_prefix`, which needs exchange inheritance. The seeder never runs on hosted DBs. |

## Release plan (needs approval, step by step)

Following the documented release route. 204 writes no data and touches no FORCE-RLS seed table, so no FORCE lift is needed.

1. **Merge** the PR into `master` after CI passes. Coordinate with the 202 PR (#52) queue: 204 does not depend on 202. `scripts/db-migrate.ts` applies every file missing from `schema_migrations` in numeric order and has no ordering guard, so 202 and 204 can land in either order.
2. **Staging:** pg_dump backup of `medveris_staging`, migrate, `verify:staging:db`, then `deploy:staging`. Coordinate with session medveris-93, which currently holds staging and production.
3. **Production:** pg_dump of `medveris-prod`, a pgBackRest **diff** backup (never a full backup), `deploy:production:check`, migrate with `--confirm-database=medveris-prod`, then `deploy:production` immediately afterwards.
4. **Production smoke test**, only on a designated test tenant and test patients: register a synthetic patient, find them by phone and patient number from a clinical role, open, triage and complete an encounter, then check that the journey events are in the outbox. No real patient record is touched.

## Rollback readiness

| Layer | Rollback |
|---|---|
| Code | Workers keep the previous version: staging rollback target `4a468d35`, production `c46f60bf` (2026-12-11 release record). `wrangler rollback` to the version before this deploy. Old code is compatible with 204, because the guards only refuse writes the code never makes. |
| Database | `204_encounter_lifecycle_integrity_rollback.sql` (rehearsed locally under NOINHERIT) drops the two triggers, two functions and the index. 204 wrote no rows, so the rollback loses no data. Journey events already in the outbox are inert rows, processed like any other event. |
| Backups | The pre-release pg_dump (both DBs) and the production pgBackRest diff. |

## Outstanding issues

| Severity | Issue |
|---|---|
| High | **Not released.** Staging and production run `5100d90`. 203 (#54) and this branch's 204 are not applied to either. Release needs the approvals above. |
| Medium | `patient.updated` has no source action: there is no demographic-edit route for staff, so the event is defined but never emitted. A reception contact-update route (phone, address) would supply it and keep phone search accurate. |
| Medium | Realtime fan-out (`REALTIME_EVENT_TYPES`) is not extended to the journey events, so department worklists refresh on poll or reload rather than push. Turning it on is a configuration decision per environment. |
| Medium | No separate `cashier` role. `finance` and `billing_officer` take payments. A distinct cashier bundle (payments without catalogue or reversal rights) is a DEC-01/02 role decision. |
| Low | `DiagnosticsPage` (patient results panel) still requests `/patients/recent` to title the results card. Laboratory and radiology roles get a 403 there, so the card title omits the name; the picker itself works. |
| Low | In `completeTriage` (`apps/api/src/services/clinical.ts`), the per-observation loop updates `clinical_entries` by the encounter ID, so it never matches a row. This is pre-existing and harmless, but it is dead code. |
| Low | The main checkout (`~/medveris`, branch `staging`) holds uncommitted, unowned edits that started a parallel registry search (`/patients/search` widened to all departments, a `patient.registry.search` permission). They are written against the stale `staging` branch and duplicate master's `/patients/discover`. This branch does not use them; whoever owns them should discard them. |
| Low | `global-catalog` integration tests are not re-runnable on the same database (fixed global catalogue codes). This is pre-existing; a fresh DB is needed. |

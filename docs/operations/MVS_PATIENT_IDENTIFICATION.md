# MVS Patient Identification

## Format and architecture

Every patient registered at a facility receives a permanent, human-readable number:

```
MVS-{FACILITY}-{SEQUENCE}
MVS-KCC-001
MVS-KCC-002
MVS-EFH-001
```

- `MVS` identifies the Medveris system.
- `FACILITY` is a unique three-letter code allocated once to the registering tenant.
- `SEQUENCE` starts at `001` for each tenant and grows without truncation (`1000`, `1001`, ...).
- The number is derived only from the facility prefix and its sequence. It contains no timestamp,
  random value, user id or patient data.
- The existing UUID primary key, `patients.public_id` (`MV-XXXX-...`) and MPI/merge graph are
  unchanged. The public id remains the permanent system/FHIR identifier and the legacy alias.
- The MVS number is assigned only when a patient is registered at a facility. A global
  self-registration remains unnumbered until its first facility link; enrolment then assigns the
  number. A patient already numbered elsewhere retains that number when transferred or enrolled at
  another facility.

## Database changes (migration 161)

`packages/db/migrations/161_patient_identification.sql`:

- `tenants.patient_id_prefix` — `^[A-Z]{3}$`, unique partial index, assigned by a trigger for new
  tenants and by collision-avoiding derivation for existing tenants.
- `tenant_patient_sequences(tenant_id, next_value)` — one row per tenant, atomic upsert allocation.
- `patients.patient_number`, `patient_number_tenant_id`, `patient_number_assigned_at` — unique,
  format-checked, paired, with a database trigger that is the final authority against edits.
- A direct-insert trigger numbers seed/import/future-integration patients that do not use the API
  allocator. Upserts skip allocation so repeat seeding does not burn sequence numbers.
- `app.patient_enrollment_lookup` now accepts either a PT ID or a legacy public id and returns the
  survivor's MVS number after a merge.
- Backfill: existing patients are numbered from `created_tenant_id`, or their earliest tenant link,
  ordered by patient creation. Old public ids, UUIDs, links and merge references are untouched.
- Rollback: `packages/db/rollbacks/161_patient_identification_rollback.sql` removes only the new
  derived fields, sequence table, triggers and functions; legacy identifiers remain addressable.

The sequence is allocated in the same transaction as the patient insert. Concurrent registrations
serialise on the tenant sequence row, and a rolled-back registration returns its number.

## Backend and UI integration

- `apps/api/src/services/patient-identity.ts` — atomic allocation, first-link assignment, authorized
  facility-scoped duplicate search, and duplicate override validation.
- Assisted registration runs duplicate detection **before** inserting the patient or allocating a
  number. A matching existing patient returns `409 possible_duplicate_patient` with candidates.
  Staff may proceed only with `confirmDuplicate` and a recorded reason; no merge is automatic.
- Emergency, bulk import and seed/direct paths allocate/auto-assign numbers through the same
  sequence.
- Search and exact lookup accept PT ID, legacy public id, name, phone and facility MRN where the
  existing permission model allows. Cross-tenant search and sequence allocation remain blocked by
  tenant RLS and active-tenant authorization.
- Every patient read model now selects `patient_number`; FHIR exposes it as an MR identifier and
  accepts it for Patient search. Data exports include `patientNumber`.
- The shared `PatientIdentifier` component displays `PT ID: MVS-...`, copies on click, and keeps the
  legacy id in the tooltip. It is used across registration, patient portal, appointments, visits,
  clinical worklists, diagnostics/imaging, pharmacy, billing/receipts, admissions, referrals,
  dashboards and reports.
- Identity creation, enrollment/transfer, and merge audit metadata include the MVS number. Ordinary
  users have no edit path and the database trigger rejects a changed number.

## Migration reconciliation (local synthetic test database)

Applied `161` successfully to the disposable test database:

- tenants: 58, tenants with a prefix: 58, distinct prefixes: 58, collisions: 0
- invalid patient-number formats: 0
- migration exit: 0

The test suites clean up their synthetic patients, so a post-suite row count is not a production
reconciliation. For a real environment, run before/after counts of:

```sql
select count(*) as patients, count(patient_number) as numbered,
       count(distinct patient_number) as distinct_numbers
from patients;

select t.name, t.patient_id_prefix, count(p.id) as patients,
       max(substring(p.patient_number from '([0-9]+)$')::bigint) as highest
from tenants t
left join patients p on p.patient_number_tenant_id = t.id
group by t.id, t.name, t.patient_id_prefix
order by t.name;
```

## Verification

- Unit: `tests/unit/patient-identification.test.ts` — 4/4 passed (001/002, >999, normalization,
  invalid prefixes/sequences).
- Integration: `tests/integration/patients.test.ts` + `tests/integration/patient-merge.test.ts` —
  16/16 passed, covering pre-insert duplicate blocking, override review, concurrent allocation,
  independent facility sequences, PT ID lookup, transfer retention, merge audit and legacy lookup.
- Typecheck: `tsc -p tsconfig.json --noEmit` passed (exit 0).
- Lint: ESLint over every changed TypeScript/TSX file passed with 0 warnings.
- Playwright: `tests/e2e/patient-lookup.spec.ts` passed in Chromium (1/1), covering registration,
  PT ID lookup, legacy typed lookup, miss handling and search. The visual result was exercised by
  this end-to-end test; no separate manual visual review was performed.
- Additional regression: `http.test.ts` + `registration-billing.test.ts` passed 13/13, and the
  legacy typed-ID/PT-ID lookup subset passed 2/2.

## Deployment readiness

- This change was applied only to the disposable local test database. No staging or production
  migration or deployment was performed.
- The migration is expand-only and keeps the legacy identifiers. It does create a unique index and
  backfills rows, so schedule it in a low-write window and take the normal pre-migration backup.
- Deploy the API and web build before exposing registration; the database can accept old clients
  because `patient_number` is nullable until a facility registration occurs.
- Validate the prefix list with facility operations before rollout. Prefixes are permanent once
  assigned; collisions fail rather than silently sharing a code.
- Roll back with `161_patient_identification_rollback.sql` only after confirming no dependent report
  or integration requires the MVS fields; legacy public ids remain usable either way.

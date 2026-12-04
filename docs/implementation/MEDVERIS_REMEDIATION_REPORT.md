# Medveris remediation report

- **Branch:** `fix/ci-plan-name-test`
- **Report date:** 2026-12-04
- **Active HEAD:** see `git rev-parse HEAD`
- **Scope:** migrations 161–163, patient identity, RBAC, department requests, registration consistency
- **Production data modified:** none
- **Migrations applied by this work:** none

## 1. Worktree and branch reconciliation

Active checkout:

- `/home/aidomex/medveris`
- branch: `fix/ci-plan-name-test`
- HEAD: `97f40e3` before this remediation commit series; latest remediation commit `b17ef70`
- status before changes: clean
- remote tracking: `origin/fix/ci-plan-name-test`, 14 commits ahead before remediation; additional remediation commits now ahead

Relevant worktrees:

| Worktree | Branch | HEAD | Migration files |
|---|---|---|---|
| `/home/aidomex/medveris/.worktree/enhancements` | `feat/flexible-rbac-departmental-workflows` | `38841f9` | untracked `161_flexible_rbac.sql`, `162_departmental_requests.sql`, `163_patient_number_and_aliases.sql` |
| `/home/aidomex/medveris/.worktree/enhancements-implementation` | `feat/enhancements-implementation` | `92c05f4` | committed `161_patient_identification.sql`, `162_rbac_responsibility_shadow.sql`, `163_rbac_responsibility_shadow_backfill.sql` |
| `/home/aidomex/medveris/.worktree/base` | detached | `bc62ef0` | through 160 only |

Other worktrees are release, recovery, review, or temporary CI trees and were not used for schema changes.

## 2. Actual status of migrations 161–163

No migration numbered 161, 162, or 163 exists in the active checkout. The active checkout contains migrations through `160_reenable_price_catalogue_rls.sql`.

Two incompatible branch-only migration sets exist:

1. Flexible RBAC / departmental requests / patient number and aliases:
   - `161_flexible_rbac.sql`
   - `162_departmental_requests.sql`
   - `163_patient_number_and_aliases.sql`
   - status in its worktree: untracked/uncommitted

2. MVS patient identification / RBAC responsibility shadow:
   - `161_patient_identification.sql`
   - `162_rbac_responsibility_shadow.sql`
   - `163_rbac_responsibility_shadow_backfill.sql`
   - status in its worktree: committed

These cannot both use numbers 161–163. The collision must be reconciled before either set is applied. No database environment verification was performed in this pass; therefore no migration application status is asserted.

## 3. RBAC compatibility report

The active checkout already has a substantial authorization implementation:

- 47 roles in `packages/authz/src/index.ts`
- permission bundles in `packages/authz/src/permissions.ts`
- memberships, role grants, facility scoping, temporary grants, revocation, and audit controls
- RLS and transaction-local actor context

The untracked flexible RBAC migration proposes new tables:

- `responsibilities`
- `staff_responsibilities`
- `staff_designations`
- `permission_grants`

The committed shadow migration proposes a different but related model:

- `responsibilities`
- `staff_designations`
- `staff_responsibilities`
- `permission_grants`
- `access_review_events`

Both migration sets add a parallel responsibility model. They must not be applied as-is because:

- they duplicate concepts already represented by roles, memberships, and role grants
- they use different table shapes and status values
- one uses user-scoped foreign keys while the other uses membership-scoped foreign keys
- one seeds responsibility rows with empty permissions while the other seeds metadata only
- neither has been reconciled with the active authorization middleware or RLS helpers

Recommended approach:

- retain existing roles and memberships as the migration bridge
- implement responsibilities as a reviewed catalog, not a second authorization engine
- keep shadow status only until parity evidence exists
- keep `FEATURE_RBAC_ENFORCE=false`
- reconcile the two migration sets into one numbered, reviewed migration series before application

## 4. Department request compatibility report

The active checkout already has:

- `care_recommendations` with department routing
- department queue routes
- department identifiers and scoping
- request status concepts in clinical workflows

The untracked migration 162 extends `care_recommendations` with:

- request kind
- authorisation fields
- prescription/referral/order references
- assignment
- due/escalation timestamps
- expanded department routing enum
- department routing codes

This overlaps with existing recommendation and queue behavior. Before implementation:

- confirm whether `care_recommendations` should become the canonical request entity or whether a separate request table is required
- make encounter linkage nullable or explicitly optional for standalone requests, because current `care_recommendations.encounter_id` is `NOT NULL`
- preserve legacy routing enum compatibility
- route by an authoritative facility-scoped department identifier
- add transactional creation, assignment, reassignment, completion, and cross-facility tests

No department request schema change was applied.

## 5. Patient identifier architecture report

Existing architecture:

- `patients.id`: internal UUID, canonical database identity
- `patients.public_id`: globally unique system-wide identifier (`MV-XXXX-XXXX-XXXX-XXXX`)
- `tenant_patient_links.local_mrn`: facility-specific human-readable identifier
- `tenant_local_mrn_unique`: facility-scoped uniqueness protection
- `created_tenant_id`: origin facility
- patient merge and survivor resolution through `merged_into`
- FHIR compatibility through `public_id`

The MVS migration proposes a competing patient number:

- `patients.patient_number`
- `patients.patient_number_tenant_id`
- `patients.patient_number_assigned_at`
- `tenants.patient_id_prefix`
- `tenant_patient_sequences`

The alias migration proposes:

- `patients.patient_number`
- `patient_identifier_aliases`

These duplicate the purpose of `public_id` and `local_mrn` without an approved architectural justification. The existing architecture already separates:

- system identity (`public_id`)
- facility identity (`local_mrn`)

Recommendation:

- do not add a duplicate MRN architecture without an approved DEC-07 decision
- preserve UUID, `public_id`, `local_mrn`, tenant links, merge behavior, and FHIR behavior
- use aliases only as a read/resolution aid if approved, not as a replacement identity
- keep patient identifiers immutable

## 6. MRN generation defect analysis

Function:

```ts
export function localMedicalRecordNumber(facilitySlug: string, publicId: string): string {
  if (!isPatientPublicId(publicId)) throw new Error("A patient public ID is required");
  return `MRN-${facilitySlug.slice(0, 8).toUpperCase()}-${publicId.slice(3).replaceAll("-", "")}`;
}
```

Observed test expectation:

```ts
expect(localMedicalRecordNumber("kampala-clinic", "MV-AAAA-BBBB-CCCC-7XYZ")).toBe("MRN-KAMPALA--AAAABBBBCCCC7XYZ");
```

Cause of double hyphen:

- `facilitySlug.slice(0, 8)` returns `kampala-`
- the template adds another `-`
- result contains `KAMPALA--`

Impact:

- existing MRNs already generated with this function may contain the double hyphen
- lookup uses stored MRNs, so existing data remains resolvable
- no known lookup depends on the exact formatting
- the format is cosmetic, not a uniqueness or security issue

Decision:

- no format change was made in this pass
- correcting the format would create mixed old/new MRN formats without a migration or compatibility strategy
- if a future correction is approved, it must preserve existing MRNs and document legacy/new formats

## 7. Registration-path consistency report

Inspected patient creation paths:

| Path | public_id | tenant link | local_mrn | Notes |
|---|---|---|---|---|
| Reception assisted registration | yes | yes | yes | canonical facility path |
| Patient enrollment | N/A | yes if missing | yes | links existing patient |
| Emergency temporary registration | yes | yes | now yes after fix | local MRN added |
| Data exchange import | yes | yes | yes | uses shared domain function |
| Auth self-registration | yes | no | no | patient-account path; no facility context |
| Maternity newborn patient creation | now yes after fix | now yes after fix | now yes after fix | previously omitted required public_id and tenant link |

Safe changes implemented:

1. Emergency temporary registration now generates `local_mrn` using `localMedicalRecordNumber`.
2. Maternity newborn patient creation now:
   - generates a global `public_id`
   - inserts `public_id`
   - creates a tenant patient link
   - generates `local_mrn`

These changes improve consistency without changing existing identifiers or database schema.

Remaining consistency work:

- Auth self-registration intentionally has no facility context; decide whether patient-account registration should create a default tenant link.
- Add integration tests for emergency, maternity, import, and reception registration consistency.
- Add concurrency tests for public ID allocation and MRN uniqueness.

## 8. Database and environment verification

No database credentials were used. No migration history was inspected in a live database. No destructive SQL was executed. No migration was applied, renumbered, or marked applied.

Required follow-up with approved database access:

- highest applied migration in development and staging
- whether either 161–163 set has been applied
- migration tracking consistency
- partially applied migrations
- forward-only reconciliation if an environment already has a differing migration

## 9. Tests executed

- `npm run typecheck`: passed
- `npx vitest run tests/unit/domain.test.ts`: passed (16 tests)

No full test suite was run because the changes were limited to two registration routes and type-level compatibility.

## 10. Safe changes implemented

- `apps/api/src/routes/emergency.ts`: added facility local MRN to temporary patient tenant link
- `apps/api/src/routes/maternity.ts`: added global public ID generation, public ID insert, and facility tenant link with local MRN for newborn patient creation

No schema, migration, identifier format, authorization enforcement, route, or deployment change was made.

## 11. Outstanding decisions and approvals

- DEC-01 through DEC-10 remain unapproved
- DEC-07 patient identifier format remains unresolved
- migration 161–163 numbering collision remains unresolved
- production and staging authorization remains absent
- RBAC shadow parity is not evidenced
- department request routing is not implemented
- universal billing policy is not approved

## 12. Recommended next implementation steps

1. Obtain named owners and recorded decisions for DEC-01 through DEC-10.
2. Reconcile the two 161–163 migration sets into one reviewed, forward-only series.
3. Inspect migration history in development and staging with approved database access.
4. Implement the responsibility catalog as shadow-only data, not enforcement.
5. Add transactional department request creation and routing tests.
6. Add registration-path integration and concurrency tests.
7. Keep all enhancement feature flags off until staging evidence exists.

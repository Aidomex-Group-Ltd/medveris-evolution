# DEC-07 patient identifier decision note

- **Status:** Unresolved; no option is approved by this note.
- **Branch:** `fix/ci-plan-name-test`
- **Date:** 2026-12-04

## Decision required

Select one patient identifier architecture:

- Option A — MVS facility-sequential: `MVS-{FACILITY_INITIALS}-{SEQUENCE}`
- Option B — platform-wide MV identifier: `MV-XXXX-XXXX`
- Option C — hybrid architecture, only after stakeholder approval

## Required approvers

- Product Owner
- Clinical Safety
- Security/Privacy
- MPI/Interop

## Required evidence before approval

- signed option
- migration and rollback plan
- usability and collision evidence
- alias resolution strategy
- namespace strategy
- FHIR exposure decision
- merge preservation behavior
- low-error-readback testing

## Current repository evidence

- `feat/mvs-patient-id` contains a branch-only MVS implementation and migration `161_patient_identification.sql`.
- The active checkout does not contain migration 161.
- The enhancement branch contains a conflicting `161_flexible_rbac.sql`.
- `public_id` remains the stable legacy/system alias unless DEC-08 changes that.

## Consequences

- No identifier schema, generator, backfill, workspace, discovery, alias, or dependent feature may proceed until DEC-07 is recorded.
- MVS and MV formats must not be planned as simultaneously approved standards.
- Migration history must be reconciled before any identifier migration is authorized.

## Blockers

- DEC-08 is also pending.
- No signed decision exists.
- No hosted migration ledger inspection has been performed.

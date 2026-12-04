# Phase 0 Enhancements Decision Log

- **Status:** Skeleton only; no decision is approved by this file.
- **Branch:** `fix/ci-plan-name-test`
- **Roadmap:** `ENHANCEMENTS.md`
- **Last updated:** 2026-12-04
- **Approval rule:** A decision is approved only after the named owner records a choice and required evidence in this log. Repository owner authorization does not approve any decision.

## Decision register

| ID | Decision | Status | Required approver | Owner recorded | Choice | Evidence | Blocks |
|---|---|---|---|---|---|---|---|
| DEC-01 | Unit of authority: role bundles plus permission overrides as migration bridge; target responsibilities as pure permission assignments | Proposed, pending | Product, Security, Clinical | _unassigned_ | _not recorded_ | _none_ | Phase 1 |
| DEC-02 | Responsibility scope: membership for primary posting; `permission_grants` for temporary/exception authority | Proposed, pending | Product, Security, Clinical | _unassigned_ | _not recorded_ | _none_ | Phase 1 |
| DEC-03 | Department queue identity: retain routing enum compatibility and add authoritative `department_id` FK | Proposed, pending | Clinical, Operations, Security | _unassigned_ | _not recorded_ | _none_ | Phase 2 |
| DEC-04 | Patient workspace route `/patients/:publicId`; preserve encounter deep links | Proposed, pending | Product, Clinical, Privacy | _unassigned_ | _not recorded_ | _none_ | Phase 3/5 |
| DEC-05 | Facility invoice terms and service periods; patient service agreements only for repeated care; do not reuse SaaS billing | Proposed, pending | Finance, Product, Legal | _unassigned_ | _not recorded_ | _none_ | Phase 4 |
| DEC-06 | Six primary areas: Home, Patients, Care, Departments, Finance, Administration | Proposed, pending | Product, UX, Clinical/Operations | _unassigned_ | _not recorded_ | _none_ | Phase 5 |
| DEC-07 | Patient identifier format and namespace | Unresolved / blocks Phase 3 | Product Owner, Clinical Safety, Security/Privacy, MPI/Interop | _unassigned_ | _not recorded_ | _none_ | Patient identity slice/workspace/discovery |
| DEC-08 | Keep immutable `public_id` as legacy/system alias | Proposed, pending | Product, MPI/Interop, Privacy | _unassigned_ | _not recorded_ | _none_ | Phase 3 |
| DEC-09 | Customer/payer account types: patient, corporate and insurer | Open, pending | Finance, Product, Legal | _unassigned_ | _not recorded_ | _none_ | Phase 4 |
| DEC-10 | Anonymous pharmacy sale policy | Open, pending | Finance, Legal/Compliance, Clinical | _unassigned_ | _not recorded_ | _none_ | Pharmacy universal billing |

## DEC-07 options (not approved)

- Option A — MVS facility-sequential: `MVS-{FACILITY_INITIALS}-{SEQUENCE}`.
- Option B — platform-wide MV identifier: `MV-XXXX-XXXX`.
- Option C — hybrid architecture, only after stakeholder approval.

No option is approved until an accountable owner records DEC-07 in this log.

## Evidence requirements

For each decision, record:

- Source commit or document.
- Migration or design artifact.
- Test or review evidence.
- Approver name and date.
- Explicit approval or deferral.

## Current blockers

- DEC-01 through DEC-10 are unassigned and unapproved.
- DEC-07 is unresolved and blocks all patient-identifier work.
- Migration 161 collision remains unreconciled.
- No Phase 1 shadow parity evidence exists.
- No staging or production authorization exists for enhancement scope.

## Change control

- This file authorizes no implementation, migration, deployment, or production change.
- Implementation findings must be reconciled with the current branch and migrations.
- A phase is complete only when every exit criterion is evidenced against a named commit and test run.

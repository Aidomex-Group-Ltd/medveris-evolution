# Phase 0 — Enhancement decisions and approval record

**Specification:** [`ENHANCEMENTS.md`](../../ENHANCEMENTS.md)
**Decision date:** 2026-12-03
**Approver as identified by user:** Tom Developer
**Authority:** The user stated that Tom Developer is delegated authority across all required approval domains. This authority is user-reported and has not been independently verified.
**Scope:** Local enhancement implementation on the dedicated feature branch. This does not authorize staging or production operations, production migrations/backfills, or deployment.

## Recorded decisions

| ID | Approved decision | Status | Implementation boundary |
|---|---|---|---|
| DEC-01 | Retain role bundles as a migration bridge; target pure permission assignments through responsibilities. | Approved per user direction | Preserve existing behavior during migration and shadow comparison. |
| DEC-02 | Use membership for primary responsibility; use `permission_grants` for temporary or exceptional authority. | Approved per user direction | Enforce time, tenant, department/unit scope, audit and separation of duties. |
| DEC-03 | Retain workflow routing enum compatibility and add authoritative `department_id`. | Approved per user direction | Do not remove legacy routing before compatibility tests pass. |
| DEC-04 | Use `/patients/:publicId` as the patient workspace route and preserve encounter deep links. | Approved per user direction | Patient identifier resolution must preserve legacy public-ID lookups. |
| DEC-05 | Extend facility-care invoices for terms and service periods; use patient service agreements only for recurring care; keep SaaS subscriptions separate. | Approved per user direction | Finance calculations must use canonical invoice services and preserve historical records. |
| DEC-06 | Use six primary areas: Home, Patients, Care, Departments, Finance and Administration. | Approved per user direction | Migrate the current navigation deliberately with route parity. |
| DEC-07 | Adopt `MVS-{FACILITY}-{SEQUENCE}` as the human-readable patient identifier; facility-specific sequence, original registering facility determines the permanent visible identifier. | Approved per user direction | Existing migration 161 is the implementation source. Do not introduce a second format, generator, alias migration or re-numbering. Any hosted migration/backfill requires separate environment authorization. |
| DEC-08 | Preserve immutable `patients.public_id` as a resolvable legacy/system alias. | Approved per user direction | Retain UUID/MPI identity, legacy cards/links and FHIR compatibility. |
| DEC-09 | Include patient, corporate and insurer account types in the initial financial-account scope. | Approved per user direction | Customer and payer remain distinct where required; preserve the SaaS billing boundary. |
| DEC-10 | Patient-attributed pharmacy sales require an invoice; receipt-only anonymous sales are allowed only under explicit facility policy and with a traceable sale document. | Approved per user direction | The policy must be explicit, auditable and tenant-scoped. |

## Evidence and limits

- Approval was provided in the user conversation on 2026-12-03, with choices recorded individually before this log was created.
- The user additionally confirmed delegated authority for all required approval domains.
- No stakeholder identity, employment role or delegation artifact was independently verified.
- No clinical, financial or production-system operation was performed to create this record.
- Product and technical approval does not constitute staging or production deployment, database migration, data backfill, payment activation, release or merge authorization.

## Phase 0 exit record

The roadmap decisions are recorded as approved per user direction. The code-level implementation gates remain in force: Phase 1 begins in shadow mode; Phase 6 enforcement remains disabled until parity evidence is reviewed; environment-specific migrations/deployments require separate authorization.

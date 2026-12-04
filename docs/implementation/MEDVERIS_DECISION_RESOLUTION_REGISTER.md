# Medveris decision resolution register (DEC-01 through DEC-10)

- **Branch:** `fix/ci-plan-name-test`
- **Reviewed HEAD:** `75fc4d66c38e45ee0ba1b47d0ac74849203712bb`
- **Report date:** 2026-12-04
- **Status:** No decision approved or closed by this document. Owners remain unassigned.

## Technical vs governance classification

Technical decisions can be resolved by engineering evidence. Governance/business decisions require human approval.

| DEC | Title | Classification | Status |
|---|---|---|---|
| DEC-01 | Unit of authority: role bundles + permission overrides as migration bridge; responsibilities as pure permission assignments | Governance (Security/Clinical/Product) | Proposed, pending |
| DEC-02 | Responsibility scope: membership for primary posting; `permission_grants` for temporary/exception authority | Governance | Proposed, pending |
| DEC-03 | Department queue identity: retain routing enum compatibility and add authoritative `department_id` FK | Governance (Clinical/Operations/Security) | Proposed, pending |
| DEC-04 | Patient workspace route `/patients/:publicId`; preserve encounter deep links | Governance (Product/Clinical/Privacy) | Proposed, pending |
| DEC-05 | Facility invoice terms and service periods; patient service agreements only for repeated care; do not reuse SaaS billing | Governance (Finance/Product/Legal) | Proposed, pending |
| DEC-06 | Six primary areas: Home, Patients, Care, Departments, Finance, Administration | Governance (Product/UX/Clinical-Operations) | Proposed, pending |
| DEC-07 | Patient identifier format and namespace | Governance + technical compatibility | Unresolved / blocks Phase 3 |
| DEC-08 | Keep immutable `public_id` as legacy/system alias | Governance (Product/MPI/Interop/Privacy) | Proposed, pending |
| DEC-09 | Customer/payer account types: patient, corporate, insurer | Governance (Finance/Product/Legal) | Open, pending |
| DEC-10 | Anonymous pharmacy sale policy | Governance (Finance/Legal/Compliance/Clinical) | Open, pending |

## Register entries

### DEC-01 — Unit of authority
- **Blocking capability:** Phase 1 RBAC foundation.
- **Affected code/schema:** `packages/authz/src/index.ts`, `packages/authz/src/permissions.ts`, memberships, role grants; proposed `responsibilities`, `staff_responsibilities`, `staff_designations`, `permission_grants`.
- **Options:** (A) keep 47 roles as authority; (B) introduce responsibilities as pure permission assignments with roles as bridge; (C) hybrid with overrides.
- **Recommended option:** B, with roles retained as migration bridge and shadow parity before enforcement.
- **Risks:** privilege escalation if mapping is wrong; clinical authority inferred from title.
- **Required approver:** Product, Security, Clinical.
- **Acceptance criteria:** reviewed catalog, role mapping, permission ceiling and exceptions; zero unexplained parity differences.
- **Evidence needed:** catalog completeness test, shadow parity report, negative scope tests.

### DEC-02 — Responsibility scope
- **Blocking capability:** Phase 1 assignment lifecycle.
- **Affected code/schema:** memberships, `permission_grants`, assignment lifecycle.
- **Options:** membership-only primary posting; `permission_grants` for temporary/exception authority; combined.
- **Recommended option:** separate designation, posting and exceptional access as stated in roadmap.
- **Risks:** temporary grants not revoked; scope leaks.
- **Required approver:** Product, Security, Clinical.
- **Acceptance criteria:** lifecycle request/approve/reject/revoke/expire tests; independent approver; cross-tenant rejection.
- **Evidence needed:** lifecycle tests, audit triggers, RLS negative tests.

### DEC-03 — Department queue identity
- **Blocking capability:** Phase 2 departmental requests.
- **Affected code/schema:** `care_recommendations`, department queues, `department_id` FK.
- **Options:** retain enum only; add authoritative `department_id` FK with enum compatibility; replace enum.
- **Recommended option:** retain enum compatibility and add `department_id` FK.
- **Risks:** routing to non-existent departments; broken legacy queues.
- **Required approver:** Clinical, Operations, Security.
- **Acceptance criteria:** standalone requests without fabricated encounters; queue routing by `department_id`; negative authorization tests.
- **Evidence needed:** request transition tests, cross-facility tests.

### DEC-04 — Patient workspace route
- **Blocking capability:** Phase 3/5 UI.
- **Affected code/schema:** web routing, patient workspace, encounter deep links.
- **Options:** `/patients/:publicId` canonical; keep encounter deep links; merge redirects.
- **Recommended option:** canonical patient workspace with preserved encounter links.
- **Risks:** broken bookmarks; privacy exposure.
- **Required approver:** Product, Clinical, Privacy.
- **Acceptance criteria:** route contract, legacy redirect matrix, merge redirect tests.
- **Evidence needed:** route parity tests, visibility negative tests.

### DEC-05 — Facility invoice terms and service periods
- **Blocking capability:** Phase 4 billing.
- **Affected code/schema:** invoices, terms, service periods, SaaS billing boundary.
- **Options:** reuse SaaS billing; separate facility terms; patient service agreements only for repeated care.
- **Recommended option:** separate care billing from platform subscriptions.
- **Risks:** accounting misclassification; proration errors.
- **Required approver:** Finance, Product, Legal.
- **Acceptance criteria:** terms catalog, accounting examples, BILL-EX reconciliation.
- **Evidence needed:** billing calculation tests, reconciliation examples.

### DEC-06 — Six primary areas
- **Blocking capability:** Phase 5 UI consolidation.
- **Affected code/schema:** `apps/web/src/lib/nav.ts`, route modules, redirects.
- **Options:** keep 14 sections; migrate to 6 areas; hybrid.
- **Recommended option:** deliberate migration with redirect matrix and parity tests.
- **Risks:** dead ends; role visibility regressions.
- **Required approver:** Product, UX, Clinical/Operations.
- **Acceptance criteria:** route inventory resolves/redirects; parity at 360/768/1280 px; accessibility.
- **Evidence needed:** navigation parity tests, accessibility checks.

### DEC-07 — Patient identifier format and namespace
- **Blocking capability:** Phase 3 patient identity/workspace/discovery.
- **Affected code/schema:** `patients.public_id`, `patients.patient_number*`, `tenant_patient_sequences`, `tenant_patient_links.local_mrn`, FHIR identifiers.
- **Options:**
  - A: MVS facility-sequential `MVS-{FACILITY_INITIALS}-{SEQUENCE}`.
  - B: platform-wide `MV-XXXX-XXXX`.
  - C: hybrid (only after approval).
- **Recommended option:** No approval by this document. Engineering evidence supports retaining existing `public_id` (MV format) and `local_mrn` as canonical; MVS columns may be treated as derived alias only if approved.
- **Risks:** patient safety, MPI collisions, interop breakage, mixed identifiers.
- **Required approver:** Product Owner, Clinical Safety, Security/Privacy, MPI/Interop.
- **Acceptance criteria:** signed option, migration/rollback plan, collision and usability evidence, one unambiguous standard.
- **Evidence needed:** collision tests, usability/readback tests, merge resolution tests, FHIR conformance.

### DEC-08 — Keep immutable public_id as legacy/system alias
- **Blocking capability:** Phase 3.
- **Affected code/schema:** `patients.public_id`, FHIR identifier mapping, enrollment lookup.
- **Options:** keep immutable alias; replace; hybrid.
- **Recommended option:** keep immutable `public_id` as system alias.
- **Risks:** old cards/links break if changed.
- **Required approver:** Product, MPI/Interop, Privacy.
- **Acceptance criteria:** resolution and merge behavior specification.
- **Evidence needed:** enrollment lookup tests, FHIR tests, merge tests.

### DEC-09 — Customer/payer account types
- **Blocking capability:** Phase 4 billing.
- **Affected code/schema:** financial accounts, customer/payer scope.
- **Options:** patient-only; patient/corporate/insurer; other.
- **Recommended option:** patient, corporate and insurer as stated.
- **Risks:** account scope leaks; reconciliation errors.
- **Required approver:** Finance, Product, Legal.
- **Acceptance criteria:** account/customer/payer policy and reconciliation examples.
- **Evidence needed:** billing idempotency, account scope tests.

### DEC-10 — Anonymous pharmacy sale policy
- **Blocking capability:** pharmacy universal billing.
- **Affected code/schema:** pharmacy POS, invoices, receipts.
- **Options:** allow anonymous sale without traceable invoice; require traceable invoice/receipt; facility-configurable.
- **Recommended option:** unresolved; requires facility policy and privacy basis.
- **Risks:** compliance/audit gaps; receipt coverage.
- **Required approver:** Finance, Legal/Compliance, Clinical.
- **Acceptance criteria:** facility policy, privacy basis, receipt coverage.
- **Evidence needed:** POS invoice tests, receipt snapshot tests.

## Dependencies

1. Patient identity and identifier compatibility (DEC-07, DEC-08).
2. RBAC roles, permissions and scope (DEC-01, DEC-02).
3. Departmental request authority and workflows (DEC-03).
4. UI migration requirements (DEC-04, DEC-06).
5. Billing policy and pricing boundaries (DEC-05, DEC-09, DEC-10).
6. Remaining decisions according to their actual dependencies (above).

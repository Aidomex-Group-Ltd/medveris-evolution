# Medveris decision approval matrix (DEC-01 through DEC-10)

- **Branch:** `fix/ci-plan-name-test`
- **Reviewed HEAD:** `0bc85f8ddbc71dae898bea24a3289a3bcc15b6c1`
- **Document date:** 2026-12-04
- **Status:** No decision is approved by this document. All approver names and approval dates remain pending.
- **Companion documents:** `docs/implementation/MEDVERIS_DECISION_RESOLUTION_REGISTER.md`, `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md`, `docs/architecture/DEC07_PATIENT_IDENTIFIER_DECISION_NOTE.md`, `docs/architecture/MIGRATION_161_163_CANONICAL_PLAN.md`, `docs/implementation/PATIENT_IDENTITY_COMPATIBILITY_MATRIX.md`.
- **Rule:** A decision is approved only when the named owner role records a choice, required reviewers sign, and evidence links are attached in `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md`. Repository owner authorization does not approve any decision.

## Matrix columns

| Field | Meaning |
|---|---|
| DEC | Decision identifier |
| Title | Decision name |
| Classification | Technical vs governance |
| Exact existing proposal | Proposal as it exists in repository/evidence |
| Recommended resolution | Evidence-backed recommendation (not approval) |
| Business justification | Why the recommendation is preferred |
| Alternatives and disadvantages | Other options and their costs |
| Named owner role required | Role that must record the choice |
| Required reviewers | Roles that must sign |
| Specific approval question | Exact question for the governance meeting |
| Technical consequences | Schema/code/runtime impact |
| Required implementation evidence | Tests/artifacts needed before implementation |
| Dependencies | Other DEC or artifacts |
| Blocking conditions | What prevents proceeding |

---

## DEC-01 — Unit of authority

- **Classification:** Governance (Security/Clinical/Product); technical compatibility.
- **Exact existing proposal:** Keep 47 roles as authority (Option A); introduce responsibilities as pure permission assignments with roles retained as migration bridge (Option B); hybrid with overrides (Option C). Roadmap recommends B: role bundles plus permission overrides as migration bridge; responsibilities as pure permission assignments.
- **Recommended resolution:** Adopt Option B — responsibilities become the canonical unit of authority, with existing roles/memberships/role grants retained as a migration bridge and shadow parity before any enforcement. Enforcement stays disabled (`FEATURE_RBAC_ENFORCE=false`).
- **Business justification:** Job titles must not become unreviewed capabilities; clinical authority must be explicit, reviewable and scope-bound rather than inferred from a role name. Shadow parity prevents privilege escalation.
- **Alternatives and disadvantages:**
  - A (roles as authority): simpler, but 47 overlapping roles make scope/ceiling reasoning opaque and encourage privilege creep.
  - C (hybrid): flexible but risks two competing authority models and ambiguous audit attribution.
- **Named owner role required:** Product Owner (with Security and Clinical co-ownership).
- **Required reviewers:** Security Lead, Clinical Safety Lead, Product Owner, Engineering Lead.
- **Specific approval question:** "Do we adopt responsibilities as the canonical unit of authority, retaining the 47 roles as a migration bridge, with enforcement disabled until shadow parity evidence is reviewed?"
- **Technical consequences:** New reviewed catalog (`responsibilities`, `staff_responsibilities`, `staff_designations`, `permission_grants`) as shadow tables; no runtime enforcement change; `/me` and access review become read-only exposure later.
- **Required implementation evidence:** Reviewed role-to-responsibility mapping table; catalog completeness test; shadow parity report with zero unexplained differences; negative scope/tenant tests.
- **Dependencies:** None (root decision). Enables DEC-02.
- **Blocking conditions:** No reviewed mapping; no shadow parity evidence; any unexplained parity difference.

## DEC-02 — Responsibility scope

- **Classification:** Governance.
- **Exact existing proposal:** Membership for primary posting; `permission_grants` for temporary/exception authority; separate designation, posting and exceptional access.
- **Recommended resolution:** Separate designation (`staff_designations`), primary posting (`memberships`), and exceptional access (`permission_grants`) with independent approver, expiry, revocation and audit. Temporary grants cannot exceed the permission ceiling.
- **Business justification:** Prevents temporary/exceptional access from becoming permanent; separates HR designation from operational authority; supports audit and compliance.
- **Alternatives and disadvantages:**
  - Membership-only: cannot represent time-boxed exceptions; encourages permanent role inflation.
  - Combined model: simpler data model but blurs accountability and expiry semantics.
- **Named owner role required:** Product Owner.
- **Required reviewers:** Security Lead, Clinical Safety Lead, Product Owner.
- **Specific approval question:** "Do we separate designation, primary posting and exceptional access, with independent approval, expiry and revocation for grants?"
- **Technical consequences:** Assignment lifecycle request/approve/reject/revoke/expire; independent approver constraint (`approved_by <> requested_by`); cross-tenant rejection; audit triggers.
- **Required implementation evidence:** Lifecycle tests; independent-approver tests; expiry/revocation tests; cross-tenant RLS negative tests; audit trigger evidence.
- **Dependencies:** DEC-01.
- **Blocking conditions:** No independent approver policy; no expiry/revocation evidence; grant scope leaks.

## DEC-03 — Department queue identity

- **Classification:** Governance (Clinical/Operations/Security).
- **Exact existing proposal:** Retain routing enum compatibility and add authoritative `department_id` FK.
- **Recommended resolution:** Retain the existing department routing enum for compatibility and add an authoritative `department_id` FK as the routing authority; queues route by `department_id`. Standalone requests must not fabricate encounters.
- **Business justification:** Existing queues and data remain resolvable while routing becomes department-authoritative; avoids breaking legacy department references.
- **Alternatives and disadvantages:**
  - Enum only: cannot represent real departments/facility-specific queues; routing stays coarse.
  - Replace enum: cleaner but breaks legacy rows and existing queue semantics.
- **Named owner role required:** Clinical Operations Lead.
- **Required reviewers:** Clinical Safety Lead, Operations Lead, Security Lead.
- **Specific approval question:** "Do we retain the routing enum for compatibility while adding an authoritative `department_id` FK as routing authority?"
- **Technical consequences:** `care_recommendations` must support nullable `encounter_id` for standalone requests; request kinds (administrative_request, clinician_order, prescription, referral); authorisation basis; assignment/due/escalation columns; department routing code.
- **Required implementation evidence:** Request transition tests; standalone-request (no fabricated encounter) tests; cross-facility routing tests; negative authorization tests.
- **Dependencies:** DEC-01, DEC-02.
- **Blocking conditions:** `encounter_id NOT NULL` unresolved; no department catalog; no queue ownership policy.

## DEC-04 — Patient workspace route

- **Classification:** Governance (Product/Clinical/Privacy).
- **Exact existing proposal:** Canonical `/patients/:publicId` workspace; preserve encounter deep links.
- **Recommended resolution:** Adopt `/patients/:publicId` (using immutable `public_id`) as canonical patient workspace; preserve and redirect encounter deep links; merge redirects to survivor.
- **Business justification:** One canonical patient context reduces navigation fragmentation and preserves bookmarks/audit references without exposing mutable identifiers.
- **Alternatives and disadvantages:**
  - Encounter-only navigation: fragments patient context across encounters.
  - Merge redirects absent: broken bookmarks and audit references.
- **Named owner role required:** Product Owner.
- **Required reviewers:** Product Owner, Clinical Safety Lead, Privacy Officer.
- **Specific approval question:** "Do we adopt `/patients/:publicId` as the canonical patient workspace while preserving encounter deep links and merge redirects?"
- **Technical consequences:** Web routing changes; route contract; legacy redirect matrix; merge redirect tests; no patient data exposure beyond visibility rules.
- **Required implementation evidence:** Route parity tests; legacy redirect matrix; merge redirect tests; visibility negative tests.
- **Dependencies:** DEC-07, DEC-08.
- **Blocking conditions:** DEC-07/08 unresolved; no redirect matrix; no visibility tests.

## DEC-05 — Facility invoice terms and service periods

- **Classification:** Governance (Finance/Product/Legal).
- **Exact existing proposal:** Facility invoice terms and service periods; patient service agreements only for repeated care; do not reuse SaaS billing.
- **Recommended resolution:** Separate facility care billing from platform SaaS subscriptions. Facility invoice terms/service periods govern care invoices; patient service agreements apply only to repeated care; SaaS subscriptions remain a separate subsystem.
- **Business justification:** Prevents accounting misclassification and revenue recognition errors between care revenue and platform subscription revenue.
- **Alternatives and disadvantages:**
  - Reuse SaaS billing: conflates care revenue with platform revenue; breaks accounting.
  - No terms: no due dates/service periods; weak receivables management.
- **Named owner role required:** Finance Lead.
- **Required reviewers:** Finance Lead, Product Owner, Legal/Compliance.
- **Specific approval question:** "Do we separate facility care billing terms/service periods from platform SaaS subscriptions, with patient service agreements only for repeated care?"
- **Technical consequences:** Invoice terms catalog; service period fields; due dates; no changes to subscription tables.
- **Required implementation evidence:** Terms catalog; accounting examples; BILL-EX reconciliation; idempotency tests.
- **Dependencies:** None (root finance decision). Enables DEC-09, DEC-10.
- **Blocking conditions:** No finance-approved terms; no accounting examples; no reconciliation evidence.

## DEC-06 — Six primary areas

- **Classification:** Governance (Product/UX/Clinical-Operations).
- **Exact existing proposal:** Six primary areas: Home, Patients, Care, Departments, Finance, Administration.
- **Recommended resolution:** Deliberate migration from the current 14-section navigation to six primary areas with a redirect matrix and parity tests; keep 14 sections documented/redirected until parity.
- **Business justification:** Reduces cognitive load and aligns navigation with clinical/operational workflows while preserving legacy URLs.
- **Alternatives and disadvantages:**
  - Keep 14 sections: no migration cost but continued fragmentation.
  - Big-bang replace: risk of dead ends and role-visibility regressions.
- **Named owner role required:** Product Owner.
- **Required reviewers:** Product Owner, UX Lead, Clinical/Operations Lead.
- **Specific approval question:** "Do we migrate from 14 sections to six primary areas via a redirect matrix and parity tests?"
- **Technical consequences:** `apps/web/src/lib/nav.ts` changes; route modules; redirect matrix; accessibility/responsive checks.
- **Required implementation evidence:** Route inventory resolution/redirects; parity at 360/768/1280 px; accessibility checks.
- **Dependencies:** DEC-04.
- **Blocking conditions:** No redirect matrix; no parity tests; accessibility failures.

## DEC-07 — Patient identifier format and namespace

- **Classification:** Governance + technical compatibility (principal blocker).
- **Exact existing proposal:** Option A — MVS facility-sequential `MVS-{FACILITY_INITIALS}-{SEQUENCE}`; Option B — platform-wide `MV-XXXX-XXXX` (existing `public_id` format `MV-XXXX-XXXX-XXXX-XXXX`); Option C — hybrid only after approval. Branch `feat/mvs-patient-id` implements Option A via migration `161_patient_identification.sql`.
- **Recommended resolution:** Engineering evidence supports retaining the existing `public_id` (`MV-XXXX-XXXX-XXXX-XXXX`) and `local_mrn` as canonical; MVS columns may be treated as a derived alias only if approved. No option is approved by this document. See discrepancy analysis in `docs/implementation/MEDVERIS_PHASE0_BLOCKER_RESOLUTION_PLAN.md`.
- **Business justification:** Existing `public_id` is immutable, FHIR-facing, merge-survivor-preserving and already wired across routes/FHIR; adopting MVS as canonical would require migration/backfill, alias policy, usability/readback evidence and would risk MPI collisions and interop breakage.
- **Alternatives and disadvantages:**
  - A (MVS canonical): human-readable per facility but creates a second system identifier, facility-revealing, requires backfill/alias policy and migration.
  - B (platform MV canonical): already in production code paths; no facility leakage; random allocation; collision retry exists.
  - C (hybrid): only after explicit approval; must not be two competing standards.
- **Named owner role required:** Product Owner (with Clinical Safety, Security/Privacy, MPI/Interop co-approval).
- **Required reviewers:** Product Owner, Clinical Safety Lead, Security/Privacy Officer, MPI/Interop Lead, Finance (if billing references identifiers).
- **Specific approval question:** "Which single patient identifier architecture is approved as canonical — MVS facility-sequential, platform-wide MV, or an explicitly defined hybrid — and is the other retained as a derived alias only?"
- **Technical consequences:** Determines migration 161+ path; alias resolution; FHIR identifier exposure; merge preservation; usability/readback; collision retry. No schema change until approved.
- **Required implementation evidence:** Signed option; migration/rollback plan; collision and usability/readback tests; alias resolution strategy; namespace strategy; FHIR conformance; merge preservation tests.
- **Dependencies:** DEC-08.
- **Blocking conditions:** Any simultaneous planning of MVS and MV as approved standards; no migration reconciliation; no hosted ledger inspection; no usability evidence.

## DEC-08 — Keep immutable public_id as legacy/system alias

- **Classification:** Governance (Product/MPI/Interop/Privacy).
- **Exact existing proposal:** Keep immutable `public_id` as legacy/system alias; resolve and merge behavior.
- **Recommended resolution:** Keep `public_id` immutable as the system/legacy/FHIR alias even if DEC-07 selects a different human-facing identifier; enrollment lookup resolves to survivor.
- **Business justification:** Preserves old cards/links/FHIR references and merge history; avoids breaking existing identifiers.
- **Alternatives and disadvantages:**
  - Replace public_id: breaks old cards/links and FHIR references.
  - Hybrid: requires explicit alias resolution strategy.
- **Named owner role required:** Product Owner (with MPI/Interop).
- **Required reviewers:** Product Owner, MPI/Interop Lead, Privacy Officer.
- **Specific approval question:** "Do we keep `public_id` immutable as the legacy/system/FHIR alias, with survivor resolution on merge?"
- **Technical consequences:** FHIR Patient identifier remains `https://medveris.example/patient-id` with `public_id`; enrollment lookup resolves survivor; merge redirects.
- **Required implementation evidence:** Enrollment lookup tests; FHIR tests; merge tests; alias resolution spec.
- **Dependencies:** DEC-07.
- **Blocking conditions:** No merge redirect tests; no FHIR conformance evidence.

## DEC-09 — Customer/payer account types

- **Classification:** Governance (Finance/Product/Legal).
- **Exact existing proposal:** Customer/payer account types: patient, corporate, insurer.
- **Recommended resolution:** Support patient, corporate and insurer account types with distinct account ownership and scope; patient is both customer and payer by default; corporate/insurer are payer scopes.
- **Business justification:** Enables facility care billing to corporate/insurer payers without leaking patient data or conflating accounts.
- **Alternatives and disadvantages:**
  - Patient-only: cannot bill corporate/insurer payers.
  - Unrestricted account types: scope leaks and reconciliation errors.
- **Named owner role required:** Finance Lead.
- **Required reviewers:** Finance Lead, Product Owner, Legal/Compliance.
- **Specific approval question:** "Do we support patient, corporate and insurer account types with distinct ownership and scope?"
- **Technical consequences:** Financial account schema; customer/payer separation; scope RLS; reconciliation examples.
- **Required implementation evidence:** Account/customer/payer policy; reconciliation examples; billing idempotency; account scope tests.
- **Dependencies:** DEC-05.
- **Blocking conditions:** No finance policy; no reconciliation examples; no scope tests.

## DEC-10 — Anonymous pharmacy sale policy

- **Classification:** Governance (Finance/Legal/Compliance/Clinical).
- **Exact existing proposal:** Options: allow anonymous sale without traceable invoice; require traceable invoice/receipt; facility-configurable.
- **Recommended resolution:** Unresolved. Recommendation (policy proposal, not approval): require a traceable receipt for every pharmacy sale, with an explicit facility-configured anonymous-sale policy only where a documented privacy/legal basis and audit trail exist; no sale without a receipt number. See billing approval pack.
- **Business justification:** Protects audit/receipt coverage and tax/compliance; prevents untraceable cash transactions.
- **Alternatives and disadvantages:**
  - Allow anonymous without traceable invoice: fastest POS but audit/compliance gaps.
  - Facility-configurable: flexible but requires per-facility policy and evidence.
- **Named owner role required:** Finance Lead (with Legal/Compliance and Clinical).
- **Required reviewers:** Finance Lead, Legal/Compliance Officer, Clinical Safety Lead, Pharmacy Operations.
- **Specific approval question:** "Is a traceable invoice/receipt mandatory for every pharmacy sale, and under what facility-configured conditions (if any) may an anonymous sale occur?"
- **Technical consequences:** POS invoice integration; receipt snapshot; anonymous-sale flag; audit trail.
- **Required implementation evidence:** POS invoice tests; receipt snapshot tests; facility policy document; privacy basis.
- **Dependencies:** DEC-09.
- **Blocking conditions:** No facility policy; no privacy basis; no receipt coverage evidence.

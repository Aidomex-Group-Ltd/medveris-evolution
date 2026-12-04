# Medveris Phase 0 governance meeting pack

- **Branch:** `fix/ci-plan-name-test`
- **Reviewed HEAD:** `0bc85f8ddbc71dae898bea24a3289a3bcc15b6c1`
- **Document date:** 2026-12-04
- **Status:** Preparation only. No decision approved. No implementation authorized.
- **Companion documents:** `docs/implementation/MEDVERIS_PHASE0_BLOCKER_RESOLUTION_PLAN.md`, `docs/implementation/MEDVERIS_DECISION_APPROVAL_MATRIX.md`, `docs/architecture/MEDVERIS_MIGRATION_RECONCILIATION_CHECKLIST.md`, `docs/implementation/MEDVERIS_DECISION_RESOLUTION_REGISTER.md`, `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md`.

## 1. Meeting purpose

Prepare Medveris for human approval of Phase 0 governance decisions (DEC-01..DEC-10), migration reconciliation, and evidence requirements. No implementation or release advancement.

## 2. Agenda

1. Repository and migration state briefing (5 min).
2. Decision-by-decision review DEC-01..DEC-10 (60 min).
3. Patient identifier discrepancy and DEC-07/08 (20 min).
4. Migration reconciliation and hosted ledger verification (15 min).
5. RBAC/departments acceptance criteria (15 min).
6. Billing policy proposal and legal verification gap (20 min).
7. Evidence and next steps (10 min).

## 3. Decision approval questions (one per DEC)

Use exact questions from `docs/implementation/MEDVERIS_DECISION_APPROVAL_MATRIX.md`:

- DEC-01: "Do we adopt responsibilities as the canonical unit of authority, retaining the 47 roles as a migration bridge, with enforcement disabled until shadow parity evidence is reviewed?"
- DEC-02: "Do we separate designation, primary posting and exceptional access, with independent approval, expiry and revocation for grants?"
- DEC-03: "Do we retain the routing enum for compatibility while adding an authoritative `department_id` FK as routing authority?"
- DEC-04: "Do we adopt `/patients/:publicId` as the canonical patient workspace while preserving encounter deep links and merge redirects?"
- DEC-05: "Do we separate facility care billing terms/service periods from platform SaaS subscriptions, with patient service agreements only for repeated care?"
- DEC-06: "Do we migrate from 14 sections to six primary areas via a redirect matrix and parity tests?"
- DEC-07: "Which single patient identifier architecture is approved as canonical — MVS facility-sequential, platform-wide MV, or an explicitly defined hybrid — and is the other retained as a derived alias only?"
- DEC-08: "Do we keep `public_id` immutable as the legacy/system/FHIR alias, with survivor resolution on merge?"
- DEC-09: "Do we support patient, corporate and insurer account types with distinct ownership and scope?"
- DEC-10: "Is a traceable invoice/receipt mandatory for every pharmacy sale, and under what facility-configured conditions (if any) may an anonymous sale occur?"

## 4. Required attendees / approver roles

- Product Owner
- Clinical Safety Lead
- Security/Privacy Officer
- MPI/Interop Lead
- Finance Lead
- Legal/Compliance Officer
- Operations Lead
- UX Lead
- Engineering Lead
- Pharmacy Operations (for DEC-10)

No individual names are assigned by this document.

## 5. Evidence to review in meeting

- `docs/implementation/MEDVERIS_DECISION_RESOLUTION_REGISTER.md`
- `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md`
- `docs/implementation/MEDVERIS_PHASE2_RECONCILIATION_REPORT.md`
- `docs/architecture/MIGRATION_161_163_CANONICAL_PLAN.md`
- `docs/implementation/PATIENT_IDENTITY_COMPATIBILITY_MATRIX.md`
- `docs/testing/PATIENT_REGISTRATION_VERIFICATION_PLAN.md`
- Test results: typecheck 0; domain 16; emergency 3; clinical-ai-and-maternity 2; patients/patient-merge/fhir 19.
- Local test DB state: through migration 174; 202 patients/198 with patient_number; 194 links/180 with local_mrn.

## 6. RBAC acceptance criteria (for discussion)

See section 6 of `docs/implementation/MEDVERIS_PHASE0_BLOCKER_RESOLUTION_PLAN.md`: parity, ceiling, cross-tenant rejection, temporary grants/expiry, department routing, lifecycle, auditability. No enforcement authorized.

## 7. Billing approval pack (for discussion)

See section 7 of `docs/implementation/MEDVERIS_PHASE0_BLOCKER_RESOLUTION_PLAN.md`. Distinguish recommended policy from legally verified requirements. Legal/compliance verification required before approval.

## 8. Migration safety assessment (for discussion)

- Duplicate 161 unresolved; no hosted ledger verification; no parity evidence.
- Forward-only history must be preserved; no applied migration edited.
- Renumbering only on unapplied artifacts in one authorized integration branch.
- Validate in isolated test DB only.

## 9. Decisions to record (not pre-approved)

For each DEC, record in `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md`:
- Owner name and date.
- Choice.
- Evidence links.
- Approval or deferral.
- Blocking conditions status.

## 10. Post-meeting next steps (if approved)

1. Record owners/choices/evidence for DEC-01..DEC-10.
2. Reconcile 161-174 into one reviewed forward-only numbering plan.
3. Inspect staging/production ledgers with approved access.
4. Keep RBAC enforcement disabled; implement responsibility catalog shadow-only.
5. Add transactional registration-path integration and concurrency tests with flags off.

No implementation may start before the above are recorded and approved.

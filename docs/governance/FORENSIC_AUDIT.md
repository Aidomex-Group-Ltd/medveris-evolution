# Medveris — Forensic Audit: ENHANCEMENTS.md vs Implementation State

**Date:** 2026-12-05
**Branch:** `feat/enhancements-implementation` @ `099c730`
**Source of truth:** `ENHANCEMENTS.md` (Rev 11), `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md`
**Type:** Audit only — no code or schema changes; no approvals fabricated.

---

## 1. Verification performed

- Git state: branch `feat/enhancements-implementation`, HEAD `099c730`, clean working tree, pushed to `origin/feat/enhancements-implementation`.
- Migrations present: `001` … `174` (174 total); 161 preserved; no migration number reused; no new migration added in this audit.
- Governance: DEC-01–DEC-10 pending (DEC-07 deferred); RBAC-REV-01–09 pending; Phase 1 formal acceptance pending.
- E2E: `tests/e2e/departments.spec.ts` 9/9 passed locally (3.3m) after the sidebar visibility-transition fix.
- Typecheck: passed.

## 2. Phase-by-phase status vs ENHANCEMENTS.md

| Phase | ENHANCEMENTS.md status | Audit finding | Gap |
|---|---|---|---|
| 0 Governance | DEC-01–10 pending; DEC-07 deferred | Decision papers prepared (DECISION_PAPERS.md); reviewer invitations drafted; no approvals received | Actual owner decisions and independent sign-offs outstanding |
| 1 RBAC shadow | Shadow core + contextual parity + DB containment implemented; designation deferred accepted; enforcement off | Matches; formal acceptance pending named reviewers | Named Security/Product/Clinical sign-off missing |
| 2 Department requests | API, lifecycle, queues, UI, escalation, notifications, E2E passed locally; DEC-03 selected, sign-off pending | Matches; nursing/maternity/finance/records queues not exercised E2E in every department; single external routing envelope not implemented | Queue exercise + DEC-03 sign-off + production catalogue |
| 3 Patient identity | Existing MVS slice (migration 161); DEC-07 deferred; rest incomplete | Identifier-dependent work correctly blocked; non-identifier patient features (workspace, search, demographics, appointments, history, prescriptions, labs, imaging, invoices, portal, audit) need inspection/completion | DEC-07/08 decisions; alias resolution; workspace/discovery/visibility/consent/merge redirects |
| 4 Billing | Legacy billing exists; enhancement scope incomplete | Finance decisions DEC-05/09/10 block new schema; existing invoice/payment/refund/POS/diagnostics billing can be completed on current schema | DEC-05/09/10 decisions; terms, deposits, accounts, POS-canonical integration, receipts, numbering, ageing, reconciliation |
| 5 UI | Not started | 14-section nav remains current model; six-area migration blocked by DEC-06; unblocked frontend polish (forms, validation, modals, error/loading/empty states, responsive, a11y, terminology, dead routes, honest disabled states) is available | DEC-06 decision; navigation migration; accessibility acceptance |
| 6 Enforcement/interop | Not started | Blocked by shadow parity + Phases 2–5 | Canonical auth decision point; route/RLS coverage; FHIR/DICOM/terminology |
| 7 Release readiness | Not started | Blocked by Phases 1–6 | Staging flags-off, smoke/E2E, rollback/restore, monitoring, release record, separate production authorization |

## 3. Blocked vs unblocked work

**Blocked (do not implement without the named authorization):**
- New patient identifier schema/generator/backfill/alias (DEC-07 deferred; DEC-08 pending).
- New billing/account schema (DEC-05/09/10 pending).
- Six-area navigation migration (DEC-06 pending).
- Phase 6 enforcement conversion (separate governed phase).
- Phase 7 deployment/hosted migrations (separate authorization).
- Any staging/production data purge or hosted migration.

**Unblocked (safe to implement now, within current schema):**
1. Phase 2 queue exercise: run nursing/maternity/finance/records department queues end-to-end; add E2E coverage.
2. Phase 3 non-identifier patient features: workspace, PT search, demographics, appointments, clinical history, prescriptions, labs, imaging, invoices, portal, audit trails — preserving migration 161 and separating patient/staff identity.
3. Phase 4 existing billing/catalogue workflow completion: invoice lifecycle, partial payments, allocation, outstanding balances, receipts, refunds/reversals, discounts/adjustments, financial reporting, billing audit, pharmacy/drugshop/lab/imaging/department billing — on the existing canonical invoice/payment model, with idempotency and no silent edits to posted invoices.
4. Phase 5 frontend polish: forms, validation, modals, confirmation dialogues, error/loading/empty states, responsive layouts, mobile navigation, accessibility, consistent terminology, elimination of duplicate menu entries and dead routes, honest disabled states for every visible button/menu item, sensitive medicine/POM confirmation dialogues.
5. Regression tests, error handling, accessibility and responsive behavior across all unblocked areas.

## 4. Next required implementations (prioritized)

### Work package A — Phase 5 frontend usability & accessibility (unblocked, highest user-visible value)
- Audit `apps/web/src` for dead routes and buttons without actions; fix or honestly disable.
- Eliminate duplicate menu entries.
- Add/verify loading, empty and error states on list/form pages.
- Responsive checks at 360/768/1280 px; mobile nav verification.
- Sensitive medicine/POM confirmation dialogues where missing.
- Automated accessibility checks + manual keyboard review.
- **Exit:** no dead routes, no unhandled buttons, parity tests green.

### Work package B — Phase 4 billing workflow completion on existing schema (unblocked)
- Complete invoice lifecycle transitions, partial payments, allocation, outstanding balances, receipts.
- Refunds/reversals, discounts/adjustments with audit.
- Financial reporting and billing audit surfaces.
- Pharmacy/drugshop/lab/imaging/department billing integration into the canonical engine.
- Idempotency + transaction handling; no silent edits to posted invoices.
- **Exit:** BILL-relevant flows pass integration + E2E; snapshots preserve issued totals.

### Work package C — Phase 2 queue exercise & E2E (unblocked)
- Exercise nursing/maternity/finance/records queues end-to-end.
- Add E2E coverage for each.
- Single external routing envelope across order sources (where feasible without new schema).
- **Exit:** all department queues exercised; negative auth tests pass.

### Work package D — Phase 3 non-identifier patient features (unblocked, preserve migration 161)
- Patient workspace, PT search, demographics, appointments, clinical history, prescriptions, labs, imaging, invoices, portal, audit trails.
- No new identifier schema/generator/backfill/alias.
- **Exit:** workspace/discovery/visibility tests pass; patient/staff identity separation maintained.

### Work package E — Governance closure (owner action required)
- Issue four reviewer invitations; record actual responses.
- Route DEC-01–DEC-10 to named owners; record decisions.
- Obtain named Clinical/Operations/Security sign-off + approved production department catalogue for DEC-03.
- **Exit:** Phase 1 formally accepted; DEC-03 approved.

## 5. Recommended immediate next step

Proceed with **Work package A (Phase 5 frontend usability & accessibility)** as the next genuinely unblocked implementation work package, since it delivers user-visible value without any pending decision, does not touch identity/billing schema, and does not require navigation migration. Follow with B and C.

No code, schema, migration or deployment change is made by this audit.
EOF

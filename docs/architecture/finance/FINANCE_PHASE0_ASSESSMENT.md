# Unified financial management system — Phase 0 assessment

- **Status:** Read-only assessment and proposal. No schema, API, RBAC or UI change has been made.
- **Date:** 11 December 2026.
- **Base:** `origin/master` at `e8dc47e` (PR #46, "fresh 14-day trials…"), inspected in `.worktree/finance-phase0`.
- **Companion document:** [`FINANCE_SCHEMA_RECONCILIATION.md`](./FINANCE_SCHEMA_RECONCILIATION.md), which maps every finance concept to its current table or code and gives a reuse/extend/new verdict.
- **Specification:** the MEDVERIS unified multi-tenant financial management brief (modules A–K, double-entry rules, role-aware workflows, acceptance criteria).

### Baseline note (read this before comparing environments)

The brief names `6fbe6d8` as the production/staging baseline. That commit is **four commits behind current `origin/master`**:

```
e8dc47e  Merge PR #46 (trial restart)        <- this assessment
46183de  feat: fresh 14-day trials
f3c0fbc  Merge PR #44 (command centre)
ba860b3  test(e2e): wait for reset form
6fbe6d8  Merge PR #45 (release entry bundle)  <- brief baseline
```

The checkout at `/home/aidomex/medveris` is on `staging` at `4934707` and is **missing the whole `care-billing`, `finance-clearance`, `procedures`, `accommodation` route set and migrations above 174**. Anything measured from that checkout understates the system. All findings below come from `origin/master`.

---

## 1. Verdict

The repository already contains a **working clinical billing and clearance engine**, not a finance ERP. It bills encounters and retail sales, records cash and provider-verified mobile money, handles refunds immutably, snapshots documents, ages receivables and produces patient statements. That engine is sound and must be the foundation.

What does **not** exist:

- general ledger, chart of accounts, journals, trial balance, periods or financial statements;
- expenses, supplier bills/accounts payable or supplier payments;
- patient deposits, payment allocations, insurer remittances or a claims lifecycle;
- cashier/till sessions, bank accounts, bank reconciliation or budgets;
- a finance workspace beyond five tabs (Overview, Invoices, Clearance, Accommodation, Catalogue);
- granular finance permissions and separation-of-duties enforcement;
- database-level immutability for invoices and payments.

The specification describes roughly **8–12 months of product work** at the current team size. It should not be attempted as one release. The proposal below is a gated, six-release path that keeps the existing money path authoritative and never runs a parallel ledger.

**Recommendation:** approve Phase 1 only (schema + RBAC reconciliation, additive migrations 201+, no behaviour change), then decide on Phase 3 (GL) after the Phase 1 schema review. Do not start with dashboards: without an accounting core, a dashboard only re-renders today's derived totals.

---

## 2. Method and evidence

| Check | Result |
|---|---|
| Git state | Worktree `.worktree/finance-phase0` on `docs/finance-phase0-assessment` at `e8dc47e`; no tracked modifications. |
| Files read | `apps/api/src/routes/{finance,care-billing,finance-clearance,procurement,pharmacy-pos}.ts`; `packages/authz/src/permissions.ts`, `packages/authz/src/matrix/actions/finance.ts`; `apps/web/src/pages/FinancePage.tsx`; finance migrations. |
| Migration inventory | 124 files in the stale checkout; `origin/master` highest is `196_restart_trials_on_new_packages.sql`. |
| Test inventory | 3 finance unit files, 7 finance integration files, no finance E2E spec. |
| Not done (by design) | No database connection, no staging call, no migration, no deploy. The "what works" claims are code-level, not a live staging run; that is Phase 1 exit evidence. |

---

## 3. What already exists and works

Grouped by the specification's language. Each item is backed by code that is reachable on `origin/master`.

### 3.1 Tenancy and isolation

- A tenant **is** the workspace; every finance row carries `tenant_id`, RLS is forced, and `scripts/migrations.ts` fails the build if a tenant-scoped table is not RLS-protected.
- Multi-site groups use `organization_links` with security-definer aggregate roll-ups; patient-level rows never reach the parent.
- Route authorization is tenant-bound in the authz matrix (`finance.*` entries declare `tenantBound: true`, `rls: true`).

**Implication:** "facility isolation" in the brief must **not** become a second `facility_id` hierarchy. Facility = tenant; group consolidation = organisation roll-ups. This is the single most important architectural decision to confirm before Phase 1.

### 3.2 Revenue documents

- `invoices` + `invoice_items` with source tracking (`care`, `pharmacy-pos`, `diagnostics`, `registration`, `agreement`, `accommodation`, `other`), department/unit, payment terms and due dates.
- Canonical numbering (`allocateDocumentNumber` under universal billing; `INV-YYYYMMDD-xxxxxx` otherwise).
- `billing_document_snapshots` (hashed), share links, patient statements (`GET /finance/patients/:id/statement`).
- Ageing endpoint (`GET /finance/ageing`).
- Recurring care agreements (`care_billing_agreements` + job).
- Idempotent registration billing (`patient_registration_billing`).
- Admission bed-day billing (`admission_stay_periods`, `routes/accommodation.ts`).

### 3.3 Money in

- `payments` with receipt numbers, tendered/change, currency; cash endpoint with idempotency; mobile money via provider callbacks that create a payment **only from verified evidence**; refunds in `payment_refunds` with an immutability trigger, over-refund guard and separation of duties.
- Pharmacy POS (`pharmacy_sales`, `pharmacy_sale_lines`) creates a canonical invoice and payment under universal billing, with an idempotency key.
- Payment plans and installments (immutable installments).
- `GET /finance/reconciliation`: daily totals by method/currency, reversals, refunds, POS sales missing an invoice.

### 3.4 Coverage and clearance

- Clearance engine ported from HMS `finance_rules`: `packages/domain/src/clearance.ts` (`evaluateClearance`, `planSchedule`, `planStanding`), backed by `app.department_request_payment_facts` and `…_cover_facts`.
- Server-side gate `requirePaymentClearance` (`routes/department-requests.ts:386`), applied when a **department request** starts or advances a stage, for the routing codes a facility lists in `prepayment_routing_codes` (laboratory, imaging, pharmacy, procedure, theatre, …), including walk-in requests logged through `routes/workflow.ts`.
  **Gap:** the gate covers only the department-request path. The direct clinical routes (`pharmacy.ts` dispensing, `diagnostics.ts`, `radiology.ts`, `procedures.ts`, `theatre.ts`) contain no payment or clearance check, so work started outside a department request is not financially gated. Phase 1 should decide whether to route those through the same gate or to state that the gate is request-only.
- Insurance authorisations, payment plans, financial exceptions, audited overrides, waivers.

**Terminology correction:** the brief's `ensureServiceBill`, `refreshClearance`, `assertServiceCleared` and `assertInvoiceCleared` do **not** exist under those names. Their responsibilities are split across `createCanonicalInvoice`, `refreshInvoice`, `evaluateClearance` and `requirePaymentClearance`. No code should reintroduce the HMS names as a parallel service.

### 3.5 Money out and stock (partial)

- Suppliers, purchase orders/lines, PO lifecycle, goods receipt into `inventory_lots` with `postMovement`, supplier invoice number as free text.
- No AP ledger; stock value is created at receipt, which is the correct place to stop double counting.

### 3.6 Price management

- `service_catalog` (test/approved price states, history), `catalog_item`, `price_lists`, `price_list_prices`, `facility_price_overrides`, `department_price_overrides`, `master_prices`; global fallback branch `feat/tenant-price-overrides` adds `v_effective_catalog_price`.
- Free/GoU items are blocked from payable totals in the API and by a DB guard.

### 3.7 SaaS revenue separation

- `subscriptions`, `subscription_invoices`, `subscription_payments`, `receipts`, `billing_accounts` and `/billing/*` are fully separate from patient invoices/payments. Package prices are UGX-only.
- **Residue:** `charge_currency` columns still default to `'USD'` and accept USD; plans keep an internal USD reference. Must be cleaned, not extended.

---

## 4. What is incomplete or wrong today

Severity: **S1** blocks the finance specification or risks money/data; **S2** material gap; **S3** polish.

### 4.1 Ledger and accounting

| ID | Finding | Severity |
|---|---|---|
| FIN-01 | No chart of accounts, journals, trial balance, periods or statements. All totals are computed live from invoice/payment rows, so there is no auditable posting state. | S1 |
| FIN-02 | No separation between transaction state, payment state and posting state; the brief requires all three. | S1 |
| FIN-03 | No tax treatment, rounding policy or revenue-recognition policy exists. | S2 |

### 4.2 Invoice and receivable integrity

| ID | Finding | Severity |
|---|---|---|
| FIN-04 | `POST /invoices/:id/items/:itemId/remove` **hard-deletes** an invoice line (`routes/finance.ts:651`); history is lost. | S1 |
| FIN-05 | Invoice status is only `open / part-paid / paid / void`. There is no draft → reviewed → approved → issued flow, no `closed`, no `adjusted`, no derived `overdue`. | S1 |
| FIN-06 | No credit notes or debit notes; corrections are limited to void, line removal, refund or waiver. | S1 |
| FIN-07 | `medveris_runtime` holds `DELETE` on `invoices`, `invoice_items`, `payments` and `claims`, and there is no immutability trigger on invoices/payments. A completed transaction can be erased at the DB level. | S1 |
| FIN-08 | Generic `POST /invoices/:id/payments` has **no idempotency key**, **no overpayment check**, and accepts `method = mobile-money` with no provider evidence. | S1 |
| FIN-09 | One payment maps to exactly one invoice: no allocations, no on-account credit, no deposit liability. | S1 |

### 4.3 Claims and remittances

| ID | Finding | Severity |
|---|---|---|
| FIN-10 | `claims` has `prepared / submitted / accepted / rejected`, but the API only inserts (`POST /claims`); nothing advances a claim, and there is no link to an authorisation. | S1 |
| FIN-11 | No insurer remittance or remittance allocation; insurer short-pays cannot be represented. | S1 |

### 4.4 Expenditure, payables and procurement

| ID | Finding | Severity |
|---|---|---|
| FIN-12 | No expenses at all (no claim, category, approval workflow, attachment or payment). | S1 |
| FIN-13 | No supplier bills, supplier payments or AP ageing; AP exists only as a free-text PO reference. | S1 |
| FIN-14 | PO create and approve are not separated; the creator can approve their own PO (only an audit `sameApprover` flag). | S1 |
| FIN-15 | No purchase returns or supplier credit notes. | S2 |
| FIN-16 | Stock purchases risk double counting once AP is added: the receipt currently creates inventory value, so AP must book the liability only, never the expense again. | S1 (design guard) |

### 4.5 Cash and banking

| ID | Finding | Severity |
|---|---|---|
| FIN-17 | No cashier sessions, opening float, declared cash or variance; reconciliation is a daily aggregate with no UI and no cashier grouping. | S1 |
| FIN-18 | No bank accounts, statement import, matching or unmatched queue. | S1 |
| FIN-19 | No patient deposit/advance entity; "deposit" means a percentage of an invoice or a payment-plan deposit, which is a different concept. | S2 |

### 4.6 Budgeting, reporting, UI

| ID | Finding | Severity |
|---|---|---|
| FIN-20 | No budgets or spending limits. | S2 |
| FIN-21 | No GL-based reports: income statement, balance sheet, cash flow, trial balance, departmental profitability, payables ageing, budget variance. | S1 |
| FIN-22 | Finance UI is five tabs (`FinancePage.tsx`): Overview, Invoices, Clearance, Accommodation, Catalogue. No expenses, procurement, AP, accounting, banking, budgets, reports, audit or settings. | S1 |
| FIN-23 | No report export path (PDF/spreadsheet) in finance. | S2 |

### 4.7 RBAC and audit

| ID | Finding | Severity |
|---|---|---|
| FIN-24 | The `facility_finance_manager` and `billing_officer` roles, defined in `packages/authz/src/permissions.ts`, receive **no finance permissions** (not even `finance.dashboard.read`). Only the `finance` role does. The brief's suggested roles therefore do not map to working grants. | S1 |
| FIN-25 | Existing finance grants are coarse: `finance.dashboard.read`, `finance.payment.record`, `finance.catalog.manage` plus read keys. There is no approve, refund, reverse, expense, payables, journal, period-close, reconcile, export or configuration permission. | S1 |
| FIN-26 | Separation of duties is targeted (self-action checks on refund/void/waiver) but not generalised as maker-checker. There is no dual-authorisation mechanism. | S2 |
| FIN-27 | `auditor` cannot read `invoices` or `payments` (only `payment_refunds`). | S1 |
| FIN-28 | Every new route needs a `packages/authz/src/matrix/actions/*.ts` entry or the coverage tests fail; roughly 60 new routes are implied by the brief. | S2 (process) |

---

## 5. What must not be duplicated

1. **Do not create a second invoice/payment engine.** POS, diagnostics, registration, procedures, accommodation and care agreements already converge on `invoices`/`payments`. The brief's "unified billing" is an extension of `createCanonicalInvoice`, not a new module.
2. **Do not add `facility_id` to finance tables.** Facility isolation is tenant isolation; group reporting uses `organization_links` roll-ups.
3. **Do not build a POS, price list, clearance engine or refund table.** Reuse `pharmacy_sales`, `service_catalog`/effective-price view, `packages/domain/src/clearance.ts`, `payment_refunds`.
4. **Do not read SaaS subscription tables from the facility finance workspace.** `subscriptions`/`billing_accounts` belong to the Medveris operator.
5. **Do not reintroduce HMS service names** (`ensureServiceBill`, `refreshClearance`, …) as a compatibility layer; the canonical functions already cover them.
6. **Do not compute financial statements from invoice/payment rows.** Statements must come from posted journals, or the GL and the reports will drift.
7. **Do not add another expense/POS/dashboard per department.** One finance workspace, permission-filtered.

---

## 6. Proposed data model (additive only)

Numbering: the highest applied migration on `origin/master` is **196**. `feat/tenant-price-overrides` also uses **196**, and `feat/drugshop-pos` holds **198**. Those branches must renumber before merge; finance starts at **199 or later**, confirmed against `origin/master` at Phase 1 kickoff. No finance migration may be applied to staging or production without release approval.

### Phase 1 — tenancy, lifecycle and permissions

| Table | Change | Notes |
|---|---|---|
| `invoices` | **Extend** | `lifecycle_status` (`draft/reviewed/approved/issued/closed/adjusted`), `approved_by/at`, `issued_at`, `closed_at`, `adjustment_of_id`; keep `status` as the payment-derived state for backward compatibility. |
| `invoice_items` | **Extend** | `released_at/released_by/release_reason`, `credit_note_id`; stop hard deletes. |
| `payments` | **Extend** | `status` (`pending_verification/confirmed/reversed`), `cashier_session_id`; immutability trigger. |
| `payment_allocations` | **New** | payment ↔ invoice/customer account, amount, created_by. |
| `credit_notes`, `debit_notes` | **New** | or one `adjustment_documents` with `kind`; linked to the original invoice and to the GL. |
| `patient_accounts` | **New (check first)** | A `patient_accounts` table already exists — reconcile its purpose before adding balances; add `account_type` (`patient/corporate/insurer`) only if it is the right home. |
| `patient_deposits` | **New** | unapplied cash liability; consumed via allocations. |
| `permissions`/roles | **Code** | New permission keys and role grants (see §8); no table change expected. |

### Phase 2 — claims, remittances, cash

| Table | Change |
|---|---|
| `claims` | **Extend**: `authorization_id`, `approved_amount`, `paid_amount`, `short_paid_amount`, lifecycle timestamps; routes to transition. |
| `insurer_remittances`, `remittance_allocations` | **New**, idempotent on remittance reference. |
| `cashier_sessions` | **New**: open/close, opening float, declared cash, variance, verified_by; `payments.cashier_session_id`. |
| `bank_accounts`, `bank_statement_lines`, `bank_matches` | **New**. |

### Phase 3 — accounting core

| Table | Change |
|---|---|
| `gl_accounts` | **New**: per-tenant chart, type, normal balance, parent, active. |
| `gl_journals`, `gl_journal_lines` | **New**: deferred balance constraint, immutable after posting, reversal link, source (`invoice/payment/expense/supplier_bill/pos/manual`), source_id, period_id, cost centre. |
| `fiscal_periods` | **New**: `open/soft-closed/closed`, guard refuses postings. |
| `accounting_policies` | **New**: mapping of transaction type → debit/credit accounts, tax, rounding. |
| `cost_centres` | **New** (or reuse departments if the owner accepts that equivalence — decision needed). |

### Phase 4 — expenses, procurement, AP

| Table | Change |
|---|---|
| `expense_claims`, `expense_lines`, `expense_attachments`, `expense_approvals` | **New**: draft → submitted → department review → finance review → approved → paid → posted; self-approval blocked. |
| `supplier_bills`, `supplier_bill_lines`, `supplier_payments` | **New**; lines matched to goods receipts; liability only (no second expense for stock). |
| `purchase_orders` | **Extend**: block creator approval, add return/credit fields. |
| `budgets`, `budget_lines` | **New**: account × department × period, approval, limits. |

Every new table gets `tenant_id`, forced RLS, no `DELETE` grant to `medveris_runtime`, and an authz matrix entry for every route.

---

## 7. Required API changes

### 7.1 Harden what exists (Phase 1, highest value per line of code)

| Route | Change |
|---|---|
| `POST /invoices/:id/items/:itemId/remove` | Replace the `DELETE` with a release/credit-note path; reject when the invoice is issued or paid. |
| `POST /invoices/:id/payments` | Require `Idempotency-Key`; reject overpayment; reject `mobile-money` without provider evidence; create `payment_allocations`. |
| `POST /invoices/:id/void` | Keep, but require a dedicated permission and a reason; never delete lines. |
| `POST /claims` | Add `GET /claims`, `POST /claims/:id/transition`, link to authorisation. |
| `POST /procurement/purchase-orders/:id/action` | Refuse approval by the creator (maker-checker), not just flag it. |
| All finance reads | Add `auditor` read grants for invoices and payments. |

### 7.2 New surfaces (phased)

- **Billing/invoicing:** `POST /invoices/:id/lifecycle` (draft→issued), `POST /invoices/:id/credit-notes`, `POST /invoices/:id/debit-notes`, `GET /invoices/ageing`.
- **Receivables:** `GET /receivables`, `POST /receivables/reminders`, `GET /customers/:id/statement`, `POST /payments/:id/allocations`.
- **Expenses:** `GET|POST /expenses`, `POST /expenses/:id/submit|review|approve|pay`.
- **AP:** `GET|POST /supplier-bills`, `POST /supplier-bills/:id/match`, `GET|POST /supplier-payments`, `GET /payables/ageing`.
- **Accounting:** `GET /gl/accounts`, `GET /gl/journals`, `POST /gl/journals` (draft/post), `POST /gl/journals/:id/reverse`, `GET /gl/trial-balance`, `GET /gl/statements/{income|balance-sheet|cash-flow}`, `POST /periods/:id/close|reopen`.
- **Banking:** `GET|POST /bank-accounts`, `POST /bank-accounts/:id/statement-import`, `POST /bank-accounts/:id/reconcile`, `GET /bank-unmatched`.
- **Budgets:** `GET|POST /budgets`, `POST /budgets/:id/approve`, `GET /budgets/variance`.
- **Reports:** a single `/finance/reports` dispatcher with filters and `?format=csv|pdf`, permission-gated.
- **Settings:** invoice/receipt numbering, financial year, periods, tax, approval thresholds, branding.

Every route gets a matrix entry; `tests/unit/authz-route-coverage.test.ts` and `route-authz-coverage.test.ts` are the gate.

---

## 8. RBAC changes

### 8.1 New permission keys (proposed)

```
finance.invoice.create        finance.invoice.approve       finance.invoice.issue
finance.payment.receive       finance.payment.refund        finance.payment.reverse
finance.expense.create        finance.expense.approve       finance.expense.pay
finance.supplier.manage       finance.budget.manage         finance.account.manage
finance.journal.post          finance.period.close          finance.reconcile
finance.report.read           finance.report.export         finance.configuration.manage
finance.audit.read
```

Keep the existing keys for backward compatibility; do not rename `finance.payment.record` in the same release (route-coverage tests and live grants depend on it). Introduce new keys additively, then deprecate.

### 8.2 Role mapping (map to existing roles; do not create parallel ones)

| Brief role | Existing role | Action |
|---|---|---|
| Tenant owner | `owner` | Full finance including configuration, period close, approvals. |
| Facility administrator | `facility_admin` | Configuration and approvals; no journal posting by default. |
| Finance manager | `facility_finance_manager` | **Grant** all finance keys; currently has none. |
| Accountant | `finance` | Invoice, payment, journal (draft), reconcile, reports. |
| Cashier | `finance` (scoped) | Receive/refund payments, own cashier session only. |
| Billing officer | `billing_officer` | **Grant** invoice create/issue, payment receive; currently has none. |
| Procurement officer | `procurement`/`unit_lead` | Suppliers, POs, supplier bills; no payment release. |
| Inventory manager | `inventory*` roles | Goods receipt; no AP approval. |
| Department head | `department_lead` | Department budget view, expense first-level review. |
| Clinician | `clinician` | View billable/clearance only. |
| Drugshop operator | `pharmacist` | POS sale/payment under existing grants. |
| Auditor | `auditor` | Read-only `finance.audit.read`, invoices, payments, journals; no mutations. |
| Patient | portal scope | Own invoices/receipts only. |

Least privilege and separation of duties: the same user may not both create and approve an invoice, expense, PO or journal; refund/reversal requires a second approver where configured. Today only targeted self-action checks exist.

---

## 9. Integration dependencies

| Dependency | Current state | Needed for |
|---|---|---|
| Patient/encounter/appointment/admission | Billing hooks exist for encounters, registration, admission; **appointment billing missing** | Billing & sales |
| Laboratory/imaging/procedures | Clearance gates exist; billable endpoints exist | Sales & AR |
| Pharmacy/drugshop POS | Canonical invoice+payment under universal billing; `feat/drugshop-pos` extends it | Sales |
| Inventory/procurement | PO, receipt, movement ledger exist | AP, inventory valuation |
| Insurance | Authorisations, plans, exceptions exist; claims lifecycle does not | AR/claims |
| Universal billing | `createCanonicalInvoice`, numbering, snapshots | All |
| Mobile money (Yo/LivePay) | Verified callback path works | Payments |
| SaaS subscription billing | Separate; UGX-only with USD residue | Must stay separate |
| HMIS | Separate reporting submission | Not finance |

---

## 10. Migration risks

| Risk | Detail | Mitigation |
|---|---|---|
| Number collisions | `196` is used by master and `feat/tenant-price-overrides`; `198` by `feat/drugshop-pos` | Renumber those branches first; finance starts at 199; never reuse a number |
| Stale 161–163 warning | `.worktree/enhancements` is gone; real 161–163 are patient identification and RBAC shadow | CLAUDE.md note is stale; no action |
| Stale checkout | `staging` at `4934707` lacks 175–196 and the newer routes | Always diff against `origin/master`; run migrations from a fresh worktree |
| Data integrity | `invoices`/`payments` are deletable; line deletes already lost history | Phase 1 adds append-only guard + immutability; backfill from audit/outbox where possible |
| Backfill of lifecycle | Existing invoices have no `lifecycle_status` | Backfill issued/paid/void from current `status`; default `issued` only after human review |
| GL cutover | No opening balances exist | Phase 3 needs an approved opening-balance import and a cutover date decision |
| Forced RLS | `schemaIntegrityProblems` fails on unprotected tables | Every new table in the same migration as its policy |
| Shared test DB | Integration tests refuse concurrent sessions | Coordinate test windows; Phase 1 runs migrations on a rehearsal copy |
| Production | Untouched until explicit release approval | Manual `deploy-production.yml`; no hosted migration without owner authorisation |

---

## 11. Testing requirements

Existing coverage (good foundation):

- Unit: `billing-enforcement`, `billing-thresholds`, `care-billing-examples`.
- Integration: `billing`, `universal-billing`, `workflow-payments`, `financial-clearance`, `registration-billing`, `catalog-billing-link`, `department-workflow-prepayment`.
- E2E: no finance spec; billing appears incidentally in `pharmacy-pos.spec.ts` and `journeys.spec.ts`.

Gap against the brief's 28 required test areas:

| # | Area | Today | Needed |
|---|---|---|---|
| 1–2 | Tenant/facility isolation | Partial (RLS + authz tests) | Cross-tenant finance read/write denial tests per new table |
| 3 | Role permissions | Partial | Matrix test for every new finance route and role |
| 4 | Invoice generation | Yes | Lifecycle states and credit notes |
| 5–6 | Payment / partial payment | Yes (cash, POS, mobile money) | Generic endpoint idempotency and overpayment |
| 7–8 | Reversal / refund | Yes | Allocation-aware reversal |
| 9–10 | Expense submit/approve | No | Full workflow incl. self-approval denial |
| 11–12 | Supplier invoice/AP | No | Match to receipt, AP ageing |
| 13 | Double-entry balance | No | Constraint test + every posting path |
| 14 | Duplicate prevention | Partial | Concurrency tests on every money command |
| 15 | Journal adjustment | No | Reversal/adjustment posting |
| 16–17 | Cashier/bank reconciliation | No | Session variance, unmatched queue |
| 18–19 | Insurance claims / patient billing | Partial | Claim lifecycle, remittance, short-pay |
| 20–21 | POS / inventory purchase accounting | Partial | No double counting (asset vs expense) |
| 22 | Budget limits | No | Block/flag over-budget spend |
| 23 | Financial reporting | Partial (ageing/statement) | Statements reconcile to trial balance |
| 24 | Period close | No | Posting refused into closed period |
| 25 | Multi-currency | Partial (UGX enforced) | Only if owner enables a second currency |
| 26 | Cross-tenant access | Partial | Explicit denial matrix |
| 27 | Concurrency | Partial | Parallel payment/close tests |
| 28 | Audit completeness | Partial | Every finance mutation writes audit with before/after |

Exit rule: no phase is "done" on unit tests alone. Each phase needs integration tests against the test DB plus one Playwright journey for the money path it changes.

---

## 12. Blockers and decisions required before Phase 1

| # | Decision | Owner | Blocks |
|---|---|---|---|
| D1 | Confirm facility = tenant, and group consolidation via `organization_links` only | Owner/architecture | Schema and reporting |
| D2 | Approve chart-of-accounts template and revenue-recognition policy | Finance owner | GL, statements |
| D3 | Approve invoice/receipt numbering authority and financial-year boundaries | Finance owner | Settings, lifecycle |
| D4 | VAT/withholding treatment (or explicitly defer tax) | Finance/legal | Journal mapping, invoices |
| D5 | Deposit and credit-balance policy (liability handling) | Finance owner | Allocations, deposits |
| D6 | Claims: which insurers, remittance formats, short-pay policy | Operations | Claims module |
| D7 | Expense approval thresholds and dual-authorisation policy | Owner | Expense workflow |
| D8 | Resolve migration collisions on `feat/tenant-price-overrides` and `feat/drugshop-pos` | Engineering | Phase 1 numbering |
| D9 | Select currencies (UGX only, or multi-currency) | Owner | Schema, reports |
| D10 | Approve separate GL release vs bundled release | Owner | Delivery plan |
| D11 | Fix `charge_currency` USD residue in subscription tables | Engineering | Revenue separation |
| D12 | Staging/production baseline reconciliation (`6fbe6d8` vs `e8dc47e`) | Owner | Release evidence |

Until D1–D4 are answered, GL work would encode guesses into immutable ledgers, which is expensive to undo.

---

## 13. Proposed delivery plan and gates

| Phase | Content | Exit evidence |
|---|---|---|
| 0 | This assessment | Approved decisions D1–D12 |
| 1 | Schema + RBAC + invoice lifecycle; stop line deletes; payment idempotency/overpayment; immutability triggers; auditor read | Migrations 201+ on rehearsal; authz coverage; integration tests |
| 2 | Allocations, deposits, claims lifecycle, remittances, cashier sessions | Money-in tests; reconciliation report |
| 3 | GL, periods, policies, statements; backfill opening balances | Every posting balances; statements tie to trial balance |
| 4 | Expenses, supplier bills, supplier payments, budget limits | Self-approval denial; no double counting |
| 5 | Bank accounts/import/matching; cashier close | Reconciliation tests |
| 6 | Finance workspace UI (14 sections, permission-filtered), reports/exports | Playwright journeys; permission-hidden nav |
| 7 | Maker-checker, dual authorisation, audit completeness | Audit matrix; negative tests |
| 8 | Full E2E + staging acceptance | Staging demonstration, reconciliation results |
| 9 | Production readiness | Signed release recommendation; owner approval |

Estimated effort at current team size: Phase 1 ≈ 2–3 weeks; Phase 2 ≈ 3–4 weeks; Phase 3 ≈ 6–8 weeks; Phases 4–5 ≈ 5–6 weeks; Phase 6 ≈ 4–5 weeks; Phases 7–9 ≈ 3–4 weeks. These are planning ranges, not commitments.

---

## 14. Immediate, low-risk fixes worth doing in Phase 1

In order of value:

1. Stop hard-deleting invoice lines.
2. Add idempotency and overpayment checks to `POST /invoices/:id/payments`.
3. Grant `auditor` read access to invoices and payments.
4. Fix the empty finance grants on `facility_finance_manager` and `billing_officer`.
5. Add an immutability trigger and remove `DELETE` from `medveris_runtime` on `invoices`/`invoice_items`/`payments`.
6. Block creator approval on purchase orders.
7. Add `lifecycle_status` with a reviewed backfill.
8. Renumber the colliding migration branches.

**Status on branch `feat/finance-phase1-integrity`:** items 1, 2, 3, 4 (for `facility_finance_manager`, which now implies `finance`; `billing_officer` gets read-only access) and 5 are implemented in migration `201_finance_integrity.sql` and the matching API and web changes:

- invoice lines are released, not deleted, and every bill total ignores released lines;
- `POST /invoices/:id/payments` honours an optional `Idempotency-Key` (the web sends one), rejects overpayment and refuses `mobile-money` without the provider flow;
- update triggers protect the money columns of invoices, invoice lines and payments;
- the runtime role loses `DELETE` on those three tables;
- auditors and billing officers can read them.

Items 6–8 remain.

These eight changes reduce financial risk without introducing the GL, and they make Phase 3 safe.

---

## 15. Verification statement

This assessment was produced by reading `origin/master` at `e8dc47e`. It did **not** connect to staging or production, run migrations, or execute the test suite. (The first Phase 1 slice was added later on the same branch; see §14.) Statements about "what works" are code-level claims pending Phase 1 staging evidence. The schema reconciliation is in `FINANCE_SCHEMA_RECONCILIATION.md`; where the two documents differ, the reconciliation's table-level detail wins.

No production system was touched. Implementation awaits explicit approval of the decisions in §12.

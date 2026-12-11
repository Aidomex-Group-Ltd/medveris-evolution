# Finance schema reconciliation (Phase 0)

Read-only audit of `origin/master` at `e8dc47e` (2026-12-11). Nothing was migrated, changed or deployed. Each row maps one concept from the finance specification to the table or code that holds it today, and says whether to reuse, extend or add.

**Key:** **Reuse**: already canonical, build on it unchanged. **Extend**: add columns, constraints or status values, but keep the table. **New**: nothing exists yet. **Do not duplicate**: a second implementation would split the money path.

## 1. Tenancy and scope

| Concept | Where it lives now | Verdict |
|---|---|---|
| Tenant / facility | `tenants`: a tenant *is* the workspace (facility, department or service unit) (`032_workspaces_organizations.sql` header). Every finance row carries `tenant_id`; RLS is forced (`scripts/migrations.ts` `schemaIntegrityProblems` fails if it isn't). | **Reuse.** "Facility isolation" equals tenant isolation. Don't add a parallel `facility_id` to finance tables. |
| Multi-site organisation | `organization_links`, with security-definer roll-ups only (no patient-level rows reach the parent). | **Reuse** for group reporting (Phase 8). Consolidation must go through aggregate roll-ups, not cross-tenant reads. |
| Department / unit | `invoices.department_id`, `invoices.unit_id` (032). Payments have none. | **Extend:** derive the department from the invoice for reports. Add `department_id` on journal lines (new GL), not on payments. |

## 2. Revenue documents

| Concept | Where it lives now | Verdict |
|---|---|---|
| Invoice (patient bill) | `invoices` (004). Status `open / part-paid / paid / void` only. Later columns: `void_reason/voided_by/voided_at` (036), `payment_terms_days, due_date, service_period_*, source_kind, source_id` (175), `department_id, unit_id` (032). Number `INV-YYYYMMDD-xxxxxx` (`services/billing.ts`); under universal billing, `allocateDocumentNumber` gives sequential numbers. | **Extend.** Add the `draft → reviewed → approved → issued` pre-states, plus `overdue` (derived), `closed` and `adjusted`, as a separate `lifecycle_status`. Today's `status` is a payment state derived by `refreshInvoice`, and readers depend on it. |
| Invoice line | `invoice_items` (004). `source` (`manual / recommendation / supply / registration …`), `recommendation_id`, `supply_usage_id`, `catalog_item_id`, `catalog_version`, `released_at`. | **Extend.** Lines are **hard-deleted** by `POST /invoices/:id/items/:itemId/remove` (`routes/finance.ts:650`). Replace the delete with a release or credit-note line. |
| Invoice source | `invoices.source_kind ∈ care, pharmacy-pos, diagnostics, registration, agreement, accommodation, other` (`domain/care-billing.ts`). | **Reuse** as the sales-channel dimension for the Sales module. |
| Invoice snapshot / statement | `billing_document_snapshots` (175, hashed), share links, `GET /finance/patients/:id/statement`. | **Reuse.** |
| Credit / debit notes | None. Corrections today are a void (unpaid only), a line removal (unpaid only), a refund or a waiver. | **New:** `credit_notes` / `debit_notes` (or an `adjustment_documents` table with a `kind`), which post to the GL. |
| Recurring care billing | `care_billing_agreements` (175) + `apps/jobs/src/care-billing.ts` (one invoice per period, unique on `source_kind, source_id`). | **Reuse.** |
| Registration / consultation charge | `patient_registration_billing` (122) + `services/registration-billing.ts` `ensureInitialRegistrationBilling` (idempotent). | **Reuse.** |
| Admission bed-days | `admission_stay_periods` (186) + `routes/accommodation.ts`. | **Reuse.** |
| Appointment billing | None found: no route that bills an appointment. | **New** (small): hook the booking or check-in into `createCanonicalInvoice`. |
| Price list | `service_catalog` with `price_status` (test/approved) and history; `catalog_item`, `price_lists`, `price_list_prices`, `facility_price_overrides`, `department_price_overrides`, `master_prices` (121, 148, 152, 155, 160). Unpushed branch `feat/tenant-price-overrides` adds `v_effective_catalog_price` (global fallback). | **Reuse. Do not duplicate.** The finance work must read prices only through the effective-price view once that branch lands. |

## 3. Money in

| Concept | Where it lives now | Verdict |
|---|---|---|
| Payment / receipt | `payments` (004 + 034: `receipt_number, amount_tendered, change_due, mobile_money_request_id, idempotency_key`; 036: `currency`). Reversal is an in-place update of `reversed_at/by/reason` with a guard trigger (036). | **Extend.** Add `status` (`pending_verification / confirmed / reversed`), `cashier_session_id`, `allocation` support and an immutability trigger (only the reversal columns may change, once). |
| Payment allocation | None. One payment belongs to exactly one invoice. | **New:** `payment_allocations` for multi-invoice and on-account receipts. |
| Refund | `payment_refunds` (036): append-only (immutable trigger), guard trigger against over-refund, a unique `idempotency_key`, separation of duties in the API. | **Reuse.** |
| Mobile money | `mobile_money_requests` (034) + `services/mobile-money.ts` + Yo/LivePay callbacks (`routes/payment-callbacks.ts`). A payment row is created only from provider evidence. | **Reuse.** This is the "confirmed after provider verification" path. |
| Deposits / advances | No deposit entity. "Deposit" is `facility_billing_settings.deposit_percent`: the share of an invoice that must be paid before service (181), and `payment_plans.deposit` (185). | **New:** `patient_deposits` (an unapplied-cash liability), applied to invoices through `payment_allocations`. |
| Pharmacy POS sale | `pharmacy_sales`, `pharmacy_sale_lines`, `pharmacy_sale_allocations` (040/041). Under universal billing each sale creates a canonical invoice and payment (`invoice_id`, 175). Idempotency key required. | **Reuse.** Migration 198 on `feat/drugshop-pos` extends it (`inventory_items.catalogue_code`, POS columns). Don't build another POS. |
| Cashier reconciliation | `GET /finance/reconciliation` (`routes/care-billing.ts:124`): daily totals by method and currency, reversals, refunds, and POS sales without an invoice. Not grouped by cashier. No till session, opening float, declared cash or variance. No UI. | **New:** `cashier_sessions` (open, declare, close, verify), linked from `payments`. |

## 4. Coverage and clearance

| Concept | Where it lives now | Verdict |
|---|---|---|
| Insurer authorisation | `insurance_authorizations` (185): limit, scope, validity, status. Usage is derived from `department_requests.payment_covered_amount`. | **Reuse.** |
| Claim | `claims` (004): `prepared / submitted / accepted / rejected`. The API only inserts (`POST /claims`); nothing moves a claim through its statuses. No link to an authorisation. | **Extend:** lifecycle routes, `authorization_id`, approved, paid and short-paid amounts. |
| Remittance (insurer payment) | None in schema or code. | **New:** `insurer_remittances` + `remittance_allocations` to claims, with an idempotency key on the remittance reference. |
| Payment plan | `payment_plans`, `payment_plan_installments` (185, installments immutable). | **Reuse.** |
| Financial exception / override | `financial_exceptions` (185, time-boxed); `department_requests.payment_clearance = 'overridden'` with a note; encounter waiver (`POST /encounters/:id/waive`). | **Reuse.** |
| Clearance engine | `packages/domain/src/clearance.ts` `evaluateClearance`, `planSchedule`, `planStanding` (ported from HMS `finance_rules`); `app.department_request_payment_facts` (181) and `app.department_request_cover_facts` (185). Gate: `requirePaymentClearance` in `routes/department-requests.ts:386`. | **Reuse.** The HMS names `ensureServiceBill`, `refreshClearance`, `assertServiceCleared` and `assertInvoiceCleared` **do not exist** in this codebase. Their roles are now split across the functions above. |

## 5. Money out and stock

| Concept | Where it lives now | Verdict |
|---|---|---|
| Supplier | `suppliers` (032). | **Reuse.** |
| Purchase order | `purchase_orders`, `purchase_order_lines` (032), `supplier_invoice_number` (040). States `draft → submitted → approved → partially-received → received / cancelled`. | **Extend:** the creator can currently approve (only flagged `sameApprover` in audit). |
| Goods receipt | `POST /procurement/purchase-orders/:id/receive` → `inventory_lots` + `postMovement` (receipt). | **Reuse.** Stock value comes from the receipt. AP must not book the same stock again (see the assessment, §4.4). |
| Supplier bill / AP | None: only a free-text `supplier_invoice_number`. | **New:** `supplier_bills`, `supplier_bill_lines` (matched to receipts), `supplier_payments`. |
| Expenses | None. | **New:** `expense_claims` with the spec lifecycle, `expense_lines`, attachments. |
| Payroll | `facility_payroll_grades`, `staff_payroll_assignments` (reference data only). | Out of scope. Later, post payroll journals into the GL. |

## 6. Accounting core (all new)

| Concept | Where it lives now | Verdict |
|---|---|---|
| Chart of accounts | None. (`ledger_anchors` in 001 is the audit-log integrity anchor, not a GL.) | **New:** `gl_accounts` per tenant, seeded from a template. |
| Journal / posting | None. Totals are computed live from `invoice_items`, `payments` and `payment_refunds` (`/finance/summary`, `invoiceTotals`). | **New:** `gl_journals` + `gl_journal_lines` (debit = credit enforced by a deferred constraint trigger; immutable once posted; reversal by a mirror journal). |
| Fiscal periods / close | None. (`hmis_report_periods` is HMIS reporting.) | **New:** `fiscal_periods` (`open / soft-closed / closed`), with a guard that refuses to post into a closed period. |
| Bank accounts / reconciliation | None. | **New:** `bank_accounts`, `bank_statement_lines`, `bank_matches`. |
| Budgets | None. | **New:** `budgets`, `budget_lines` (account × department × period). |
| Tax | None. | Deferred: needs an owner decision on VAT and withholding. |

## 7. SaaS subscription revenue (keep separate)

`subscriptions`, `subscription_invoices`, `subscription_invoice_lines`, `subscription_payments`, `receipts` (134), `subscription_fx_*`, `billing_accounts` (035 onward), served by `routes/billing.ts` (`/billing/*`, `/platform/billing/*`). They are fully separate from patient `invoices` and `payments`. Prices are UGX-only (195). **Residue:** `charge_currency` columns still default to `'USD'` and accept `USD` (194), and the plans keep an internal USD reference amount. The finance workspace must never read these tables. Platform revenue belongs to the Medveris operator tenant, not to a facility GL.

## 8. Database-level guarantees today

| Guarantee | State |
|---|---|
| Tenant RLS on `invoices`, `invoice_items`, `payments`, `claims` | Present (004, 123, 175). Roles are `finance`, `facility_admin`, `receptionist` (invoices and lines), plus pharmacist/owner on POS invoices. |
| No delete of financial rows | **Not enforced.** `medveris_runtime` holds `DELETE` on `invoices, invoice_items, payments, claims` (`004_clinical_departments.sql:993–1001`). Their RLS policies have no `FOR` clause, so they cover `DELETE`, and there is no immutability trigger on `payments` or `invoices`. `payment_refunds` and `payment_plan_installments` are protected. |
| Over-refund, refund-after-reversal, currency mismatch | Enforced by triggers (036). |
| Payment idempotency | Cash (`/invoices/:id/cash`), refunds, POS sales and mobile money: yes. The generic `POST /invoices/:id/payments` has **no** idempotency key and **no** overpayment check, and it accepts method `mobile-money` with no provider evidence. |
| Auditor read access | `payment_refunds` is readable by `auditor`. `invoices` and `payments` are not. |

## 9. Migration numbering on `origin/master`

- The highest migration is **`196_restart_trials_on_new_packages.sql`** (PR #46, `46183de`).
- **Collision:** `feat/tenant-price-overrides` adds `196_catalog_tenant_price_fallback.sql`. It must be renumbered before it merges (`197_global_price_list_seed.sql` moves too). `feat/drugshop-pos` holds `198_drugshop_pos.sql` and then also shifts by one. With those three landing first, finance migrations start at **199 at the earliest**, or later if those branches renumber. Confirm on `origin/master` when Phase 1 starts.
- The runner (`scripts/migrations.ts` `loadMigrations`) sorts by numeric prefix, then by name, and keys on the full filename. Two `196_*` files therefore don't overwrite each other's record, but the ordering against databases that already applied `196_restart…` is ambiguous. Renumbering is the safe fix.
- Historic gaps (044, 051–097, 114, 153) and the unpadded `98_`/`99_` are harmless, because the sort is numeric.
- **161–163 drafts:** `.worktree/enhancements` no longer exists, and `origin/feat/enhancements-implementation` carries no migration changes against master. The real 161–163 on master are `161_patient_identification`, `162_rbac_responsibility_shadow` and `163_rbac_responsibility_shadow_backfill`. The CLAUDE.md warning is stale, but harmless.

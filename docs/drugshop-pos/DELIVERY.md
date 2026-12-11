# Drugshop POS: delivery report

Branch `feat/drugshop-pos`, based on `origin/master` f3c0fbc. **Not pushed, not merged, not deployed.** The assessment and gap analysis are in [ASSESSMENT.md](ASSESSMENT.md).

## 1. Owner decisions applied (approved 2026-12-11)
| # | Decision | What the code does |
|---|---|---|
| D1 | Walk-in retail stays in `pharmacy_sales` while universal billing is off. | No new ledger. With `FEATURE_UNIVERSAL_BILLING` on, the existing `invoicePosSale` still creates the canonical invoice and payment (it now also records cash tendered and change). A patient is still required in that mode. |
| D2 | Keep the NDA block on prescription-only items at drug shops. | `dispensingDecision` is unchanged. The checkout shows such products as "Rx only: not sellable here", and drug shop workspaces have no Prescriptions tab. Pharmacy workspaces keep the full prescription flow. |
| D3 | Price source: the shop's own price when above 0; never cost. | `services/pos-pricing.ts`. A missing or zero price blocks the line, with the reason shown. |
| D4 | Electronic payments: a reference the operator confirms, unique per method. | Mobile Money, card and bank transfer need a reference and `paymentConfirmed`. A unique index plus a pre-check blocks reuse of a reference. |
| D5 | Counters are stock locations; no till sessions. | The header shows Session "Open". |
| D6 | No change to who sells. | Selling roles: pharmacist, finance, facility_admin, owner. |
| D7 | Drug shop operators see only their own sales. | Applies to history, receipts, returns list and reports, for any role without finance, facility_admin, owner or auditor. |

Additionally, following the spec's "authorized discounts": in a drug shop, line and sale discounts need finance, facility_admin or owner. Pharmacy workspaces are unchanged.

## 2. Architecture and UI changes
- **API** (`apps/api/src/routes/pharmacy-pos.ts`, extended, not replaced):
  - `GET /pharmacy/pos/counters`: the counters this operator can sell from, which are exactly the locations a sale accepts (`assertLocationInScope`). A workspace-wide user gets every active location; a department or unit user gets only their own. The checkout previously used the Stock page's "my locations" list. That list hides a store with no department or custodian, so a new drug shop's counter never appeared, even to its owner.
  - `GET /pharmacy/pos/price-lists`: shop retail price, global catalogue, and published in-date facility lists.
  - `GET /pharmacy/pos/catalog`: takes `priceBasis`, `priceListId` and `currency`. It returns `price`, `priceSource`, `priceMissingReason` and `categories`, and searches brand names and exact barcodes.
  - `POST /pharmacy/sales`:
    - resolves every line from the chosen source and snapshots `price_source`, `list_unit_price`, `price_list_id` and `catalogue_code`;
    - allows an override only for a manager, with a reason;
    - records cash tendered and change, and refuses underpayment;
    - requires electronic payments to be confirmed, with a unique reference;
    - keeps the existing FEFO, row locks, prescription, allergy, idempotency, audit and outbox behaviour.
  - `GET /pharmacy/sales`: filters by receipt or product search (`q`), operator, counter and payment method.
  - `GET /pharmacy/sales/:id/receipt`: facility name, address, contacts and licence, plus lines, batches, payment, change and returns.
  - `POST /pharmacy/sales/:id/returns` and `GET /pharmacy/sales/:id/returns`: partial, idempotent returns against the original sale.
    - Quantities are limited per batch allocation.
    - Only resaleable goods from an available, in-date batch are restocked, through `postMovement`.
    - The refund is proportional, including the line's share of a sale discount.
    - Prescription quantities are reversed.
    - For an invoiced sale, the money is refunded in Finance against the original payment (refund method `none` here), which keeps finance's separation of duties.
  - `POST /pharmacy/sales/:id/void`: refused once part of a sale was returned.
  - `GET /pharmacy/reports/sales`: totals (gross, discounts, tax, net, returns, net after returns), by operator, counter, payment method, category and product, returns, and stock movement. Margin is null unless every batch sold has a purchase cost.
- **Inventory items** take an optional `catalogueCode`, the link to price-list codes.
- **Web** (`/pharmacy-pos` route and `PharmacyPosPage` kept):
  - `components/pos/posCart.ts`: pure cart rules (merging lines, totals, change, blockers, scanner match) and the draft persisted in `sessionStorage`, with its idempotency key.
  - `PosCheckout.tsx`:
    - header: shop, counter, operator, session and transaction status;
    - drop-downs for counter, price list and optional customer;
    - search and scan (Enter adds an exact barcode or code), category filter, and quick-add from frequent items;
    - cart table showing each line's next batch and expiry, with insufficient-stock and prescription-only flags;
    - summary and payment panel;
    - "Complete Sale & Issue Receipt", disabled with a list of what is missing;
    - after a lost response, retry uses the same key, and the sale is never shown complete until the server confirms it;
    - shortcuts: `/` or F2 focuses search.
  - `PosReceipt.tsx`: receipt view, print (receipt only) and download as a self-contained HTML file.
  - `PosHistory.tsx`: filters, sale view, receipt reprint, return form, void.
  - `PosReports.tsx`: all report sections.
- **Wording** (drug shop workspaces only):
  - page title "Drugshop Point of Sale";
  - tab "Drugshop Sales";
  - nav "Drugshop POS", "Stock", "Products & Price Lists", "Drugshop Reports";
  - sections "Drugshop Sales", "Stock", "Management".

  Pharmacy workspaces keep "Pharmacy point of sale". No database entity, API route, service or migration was renamed.

## 3. Changed files
See `git diff --stat f3c0fbc..feat/drugshop-pos`.
- Migration: `packages/db/migrations/198_drugshop_pos.sql`.
- API: `apps/api/src/routes/pharmacy-pos.ts`, `apps/api/src/services/pos-pricing.ts` (new), `apps/api/src/routes/inventory.ts`.
- Contracts: `packages/contracts/src/index.ts`.
- Authz: `packages/authz/src/matrix/actions/finance.ts`.
- Web:
  - `apps/web/src/components/pos/*` (new);
  - `apps/web/src/pages/PharmacyPosPage.tsx` and `apps/web/src/pages/DrugshopDashboardPage.tsx`;
  - `apps/web/src/lib/nav.ts`, `apps/web/src/App.tsx` (auditor may open the page) and `apps/web/src/styles.css`.
- Tests:
  - `tests/integration/drugshop-pos.test.ts` (new) and `tests/integration/universal-billing.test.ts` (now confirms the card payment);
  - `apps/web/src/components/__tests__/PosCart.test.ts` and `PosCheckout.test.tsx` (new);
  - `tests/e2e/drugshop-pos.spec.ts` (new) and `tests/e2e/pharmacy-pos.spec.ts` (updated for the new checkout).

## 4. Migration 198
Additive only: nothing is renamed or deleted, and no existing row changes.
- `inventory_items.catalogue_code` (nullable, indexed per tenant).
- **Sales:** `pharmacy_sales.price_basis`, `price_list_id`, `price_list_name`, `amount_tendered`, `change_given`, `payment_confirmed_by` and `payment_confirmed_at`.
- **Sale lines:** `pharmacy_sale_lines.price_source`, `price_list_id`, `list_unit_price`, `catalogue_code`, `price_override_reason` and `price_override_by`. A check requires a reason and an actor on every override.
- **Duplicate references:** unique partial index `pharmacy_sales_payment_reference_unique`, for completed electronic sales. **Before applying to staging or production, check for existing duplicate references.** This query must return no rows:
  ```sql
  select tenant_id, payment_method, lower(btrim(payment_reference)), count(*)
    from pharmacy_sales
   where status = 'completed' and payment_method in ('mobile-money','bank-transfer','card')
     and coalesce(btrim(payment_reference), '') <> ''
   group by 1, 2, 3 having count(*) > 1;
  ```
- **Returns:** new `pharmacy_sale_returns` and `pharmacy_sale_return_lines`, with forced tenant RLS (the same policy as migration 040) and insert-only grants.
- Indexes on `pharmacy_sales` for operator and counter history.
- Applied to the local test database only.

## 5. RBAC changes
No new roles and no new permission keys. The new routes were added to existing matrix entries in `finance.ts`:
- `GET /pharmacy/pos/price-lists` and `GET /pharmacy/pos/counters` → `finance.po.catalog.read`
- `GET /pharmacy/sales/:id/receipt` and `GET /pharmacy/sales/:id/returns` → `finance.sale.read`
- `POST /pharmacy/sales/:id/returns` → `pharmacy.pos.payment` (pharmacist, facility_admin, owner)

Behaviour changes:
- **Price override:** needs finance, facility_admin or owner, and a reason. This was previously allowed without a reason.
- **Drug shop discounts:** need the same roles.
- **Electronic payments:** now need confirmation in every workspace.
- **D7:** drug shop operators see only their own sales.
- **Auditor:** can open `/pharmacy-pos` (history and reports, read-only).

## 6. Test results (local test database, 2026-12-11)
| Suite | Result |
|---|---|
| `tests/integration/drugshop-pos.test.ts` (new) | 22/22 pass |
| `tests/integration/pharmacy-pos.test.ts` | 7/7 pass |
| `tests/integration/universal-billing.test.ts` | 11/11 pass |
| `facility-experience`, `clinical-safety`, `inventory`, `billing`, `clinical-register-dispense`, `authz-enforcement` | All pass |
| Authz route coverage (`tests/unit/authz-route-coverage`, `route-authz-coverage`) | 77/77 pass |
| Web: `PosCart` (10) and `PosCheckout` (9) | 19/19 pass |
| Full web component suite | 62/65 in a run under heavy machine load. The 3 failures were 10 s timeouts; each passes on a re-run. |
| `tests/e2e/drugshop-pos.spec.ts` (new) and `tests/e2e/pharmacy-pos.spec.ts` (updated) | 2/2 pass |
| Typecheck of every changed file (scoped `tsc --noEmit`) | Clean |
| ESLint of every changed file | Clean |

**Failures from test data, not this change:**
- `rls.test.ts` hit a duplicate patient number.
- `global-catalog.test.ts` and `catalog-security.test.ts` hit "No unique facility prefix", because fixed facility names exhaust their prefixes in the shared test database. These are known issues of the test database; see the note in `tests/e2e/names.ts`.

**Not run:** the full-repository `npm run typecheck` (it timed out on this machine), and the whole e2e suite (only the two POS specs ran).

Spec §15 coverage: the integration test names carry the spec test numbers.
- Tests 1–5 and 8–23 are server-side.
- Tests 4–7 and 25 are covered by the cart and checkout component tests.
- Test 24 (phone and tablet) is covered by the Playwright journey, which asserts no sideways scroll at 820 px and 390 px.

## 7. Screenshots
`docs/drugshop-pos/screenshots/` is produced by `tests/e2e/drugshop-pos.spec.ts` on a newly registered synthetic drug shop:
- checkout on desktop (`01`)
- receipt (`02`)
- sales history (`03`)
- reports (`04`)
- checkout on tablet and on phone (`05`)

## 8. Staging demonstration and reconciliation
Not done. Staging needs the owner's explicit deploy approval after review, and release medveris-93 is in progress. The Playwright journey above is the same script to run on staging against a test drug shop. Its assertions are the reconciliation:
- the sale total equals the list prices times the quantities;
- cash received minus the total equals the recorded change;
- batch allocations follow FEFO across two batches;
- available stock falls by exactly the quantity sold.

The integration tests also check that one stock movement is written per batch allocation.

## 9. Limitations and blockers
- **Facility price overrides (price-list session, now migrations 199 and 200 after master took 196):** not yet used. Once 199 is on master, the "global" source should read `v_effective_catalog_price`:
  - `needs_pricing` blocks the sale;
  - `isFreeItem` sells at 0.

  Until then it reads `master_prices` only. In the seeded catalogue, medicines carry price 0, so they show "no price" under the global source. That is correct; the shop's own price or a published list prices them.
- **Wholesale and promotional lists:** any published list can be chosen. There is no list type, so wholesale prices have no separate permission. This needs a list-type column, which is a schema change requiring approval.
- **Payment methods:** fixed to Cash, Mobile Money, Card and Bank transfer, not configured per shop. Electronic payments are confirmed by the operator, not by a provider check (D4).
- **Credit and partial payment:** not supported; every sale must be paid in full.
- **Refunds:** with universal billing off, the refund is recorded on the return, not in a finance ledger. With it on, Finance refunds the original payment.
- **Till sessions and cash-up:** not built (D5).
- **Receipt logo:** none, because the workspace has no logo field.
- **Offline sales:** not supported, by design. A sale is shown complete only when the server confirms it.
- **Stock page:** the "my locations" view still hides a drug shop's counter that has no department or custodian. The POS no longer depends on it; a Stock-page fix would change inventory scope, so it is left for a separate decision.
- **Staging:** no demonstration, reconciliation evidence or production steps yet. They need the owner's deploy approval after review, and the medveris-93 release has priority.

## 10. Production recommendation
Do not release yet.
1. Review and approve this branch.
2. Merge it to master.
3. On staging:
   - check for duplicate payment references with the query in section 4;
   - apply migration 198;
   - run `tests/e2e/drugshop-pos.spec.ts` against a test drug shop;
   - reconcile the sale with stock and payment records.
4. Release to production only after that, as its own approved step.

Migration 198 is additive. The POS still accepts the old cash-sale request shape, but electronic sales now need `paymentConfirmed`. Rollback is a code revert. The new columns can stay in place.

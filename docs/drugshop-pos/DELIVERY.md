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

## 6. Test results
See section 9.

## 7. Screenshots
`docs/drugshop-pos/screenshots/` is produced by `tests/e2e/drugshop-pos.spec.ts`. See section 9 for whether it ran.

## 8. Staging demonstration and reconciliation
Not done. Staging needs the owner's explicit deploy approval after review, and release medveris-93 is in progress. The Playwright journey above is the same script to run on staging against a test drug shop. Its assertions are the reconciliation:
- the sale total equals the list prices times the quantities;
- cash received minus the total equals the recorded change;
- batch allocations follow FEFO across two batches;
- available stock falls by exactly the quantity sold.

The integration tests also check that one stock movement is written per batch allocation.

## 9. Limitations, blockers and test evidence
To be completed below.

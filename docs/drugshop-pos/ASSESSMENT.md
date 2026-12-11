# Drugshop POS: assessment, gap analysis and change proposal

Branch: `feat/drugshop-pos` (from `origin/master` f3c0fbc).
**Status 2026-12-11:** the owner approved the recommended answers to D1–D7, migration 198 and the RBAC proposal. The change is implemented on this branch; see [DELIVERY.md](DELIVERY.md) for what was built, tests and limitations. Sections 1–9 below are the original assessment, kept as written.

## 1. What exists today (traced)

| Area | Where | What it does |
|---|---|---|
| Page | `apps/web/src/pages/PharmacyPosPage.tsx` (579 lines) | Tabs: Checkout, Prescriptions, Sales, Reports. Title "Pharmacy point of sale". Checkout lists the whole location catalogue (up to 500 rows) with quantity and discount inputs on every row. |
| Nav | `apps/web/src/lib/nav.ts:485` | Drugshop entry "Sales and dispensing" goes to `/pharmacy-pos`. |
| Catalogue API | `GET /pharmacy/pos/catalog` | Searches by name, generic name, item code and barcode (not brand; no category filter). Returns available quantity per location, excluding reserved, quarantined and expired lots. The price is `inventory_items.selling_price`. |
| Lots API | `GET /pharmacy/pos/items/:id/lots` | Unexpired available lots, FEFO order. |
| Sale API | `POST /pharmacy/sales` (`apps/api/src/routes/pharmacy-pos.ts:452`) | One transaction covering: location scope check, prescription load with lock, drug shop licence and classification check (`dispensingDecision`), allergy check, Rx quantity and repeats, sale and line insert, **FEFO allocation with `FOR UPDATE` on balances**, expired lots excluded, `postMovement` issue per lot, allocation rows with unit cost, totals, optional canonical invoice, audit and outbox. Idempotency key has a unique index with race replay. |
| Void | `POST /pharmacy/sales/:id/void` | Full reversal only: restocks every allocation to the same lot, reverses prescription quantities, voids the canonical invoice and payment, keeps the records. |
| History | `GET /pharmacy/sales`, `GET /pharmacy/sales/:id` | Filters: patient, status, date. The detail view includes lot allocations. |
| Reports | `GET /pharmacy/reports/sales` (+CSV) | Daily totals, and by item with cost and margin from allocation unit costs. |
| Finance link | `invoicePosSale` in the same file | Only when `FEATURE_UNIVERSAL_BILLING` is on: canonical invoice, `payments` row, receipt number, `snapshotReceipt`. Today the flag is **off**. |
| Mobile money | `POST /invoices/:id/mobile-money`, webhook verification, `services/mobile-money.ts` | Verified provider confirmation, but **only against a canonical invoice**. |
| Refunds | `POST /payments/:id/refunds` (finance.ts:902) | Refund against a canonical payment. |
| Price lists | `price_lists`, `price_list_prices`, `master_prices` (mig. 121/144/148/160), `/global-catalogue/*`, `PriceListManagerPage` | Lists have dates, status and active flags; prices are keyed by **`master_price_code`, with no link to `inventory_items`**. `master_prices` is empty. |
| Drug shop rule | `packages/domain/src/facility-experience.ts:296` | In the drug shop experience, sales need a verified NDA licence. **Prescription-only, pharmacy-only and unverified-classification items are refused outright.** |
| RBAC | `packages/authz/src/matrix/actions/{pharmacy,finance}.ts` | Every current POS route has entries. Server roles: sell = pharmacist/finance/facility_admin/owner; void = pharmacist/facility_admin/owner; price override = finance/facility_admin/owner. |
| Tests | `tests/integration/pharmacy-pos.test.ts`, `tests/e2e/pharmacy-pos.spec.ts` | Existing coverage to extend. |

## 2. Reusable as-is (do not replace)
- The sale transaction: FEFO with row locks, no negative stock, expired-lot exclusion, deduction exactly once through `postMovement`, idempotency, audit and outbox. This already covers spec sections 5 and 8 for inventory.
- Prescription and allergy checks, and the drug shop `dispensingDecision`.
- Void reversal, as the model for returns.
- `invoicePosSale`, `snapshotReceipt`, mobile money verification and refunds, as the finance path.
- `inventory_locations` as counters.
- Catalogue and lots endpoints, extended rather than duplicated.

## 3. Gap analysis

| # | Gap | Spec | Severity |
|---|---|---|---|
| G1 | **No price list in the POS.** The price comes only from `inventory_items.selling_price`, and price-list entries cannot be joined to stock items. | §4 | Blocker: depends on migration 196 |
| G2 | **Zero-price sales are possible.** `selling_price` defaults to 0, and the POS sells at 0 without a warning. | §4 "never invent" | High |
| G3 | **No price snapshot or price-list identity** on sale lines, and no reason recorded for price overrides. | §4 | High |
| G4 | **Payment is not verified.** Electronic methods need only a typed reference, the sale is always "completed", there is no duplicate-reference check, and there is no amount received or change. | §7 | High |
| G5 | **POS sales are not in the finance ledger while universal billing is off**, and with it on every sale must have a patient (`invoices.patient_id NOT NULL`), which contradicts "retail needs no patient". | §7 | Decision needed (D1) |
| G6 | **Prescription-only sale is impossible in a drug shop**, by an existing NDA rule. The spec's §6 flow applies only to pharmacy workspaces. | §6 | Decision needed (D2); recommend keeping the block |
| G7 | **Returns are full voids only.** There are no partial returns, reason codes, condition or batch checks, or refunds through finance. | §10 | High |
| G8 | **No printable or downloadable receipt.** Only an on-screen notice; no branding block. | §9 | High |
| G9 | **History filters are thin:** no search by receipt number or product, and no filter by operator, location or method. Operators see everyone's sales. | §10, §11 | Medium |
| G10 | **Reports are partial:** nothing by operator, category, location or payment method, and no returns, gross vs net, or inventory movement. Margin shows even when unit cost is 0, which is unreliable. | §10 | Medium |
| G11 | **The checkout UX is a catalogue grid, not a cart.** No barcode or quick-add, adding the same item twice doesn't merge lines, there's no keyboard flow, and the complete button gives no "what's missing" message. | §2, §3, §13 | High (UI) |
| G12 | **The idempotency key is regenerated on page reload**, so a refresh after a network failure can create a second sale. | §13 | High |
| G13 | **Wording:** the title "Pharmacy point of sale" and the nav label in drug shop workspaces. | §12 | Low |
| G14 | **No till or session concept** for "session status" or cash-up. | §3 header | Defer (D5) |
| G15 | **Catalogue search** lacks brand name and a category filter. | §3 | Low |

## 4. Architecture (proposed)
- **API:** extend `pharmacy-pos.ts`. Pricing goes through a single resolver (G1), built on 196's design (coordination with that session is under way). `POST /pharmacy/sales` takes `priceListId`, `amountTendered` and `paymentConfirmation`; it rejects lines with no price, snapshots the list price, its source and any override reason, and blocks duplicate electronic references. Returns become a new endpoint that reuses the void movement code per line.
- **Web:** keep `/pharmacy-pos` and `PharmacyPosPage`, and split the checkout into `components/pos/*`: header, configuration bar (counter, price list, patient), search/scan box, cart, summary, payment panel and receipt view. The cart and idempotency key persist in `sessionStorage`. Labels switch on `facilityExperienceFor(me) === "drugshop"`.
- **No new ledger.** Finance goes through `invoicePosSale` when universal billing is on (see D1).

## 5. Decisions needed from the owner
- **D1. Finance ledger for walk-in retail.** (a) Allow canonical POS invoices for walk-in customers. This is a universal-billing schema change (`invoices.patient_id` nullable for `source_kind='pharmacy-pos'`) and would also need the flag turned on. (b) Keep POS sales recorded in `pharmacy_sales` while the flag is off (today's behaviour) and feed reports from there; when the flag is on, a patient stays required. *Recommendation: (b) in this change, with (a) as a separate billing decision.*
- **D2. Prescription-only items at drug shops.** *Recommendation: keep the existing NDA block.* The POS shows them as "Not sellable at a drug shop", and the full Rx flow stays as it is for pharmacy workspaces.
- **D3. Price source before 196 data exists.** *Recommendation:* show the item's own `selling_price` as "Shop retail price" only when it is above 0, and otherwise block the line with "No selling price set". Never fall back to cost.
- **D4. Electronic payment verification while universal billing is off.** *Recommendation:* the operator confirms a reference that is required and unique per method in the tenant. Provider-verified mobile money push (pending → confirmed) applies only when the flag is on, because it needs an invoice.
- **D5. Counters and sessions.** *Recommendation:* counters are the existing stock locations. Till sessions and cash-up are out of scope for this change, so the header shows "Open" with the counter name.
- **D6. Who sells in a drug shop.** Today the server allows pharmacist, finance, facility_admin and owner. Should drug shop staff with the `nurse` role also be operators? *Recommendation: no change unless you say so.*
- **D7. "Operators see only their own sales."** This restricts `GET /pharmacy/sales` for a pharmacist without finance, admin or owner to `cashier_id = self`. *Recommendation:* apply it in drug shop workspaces only, so the pharmacy workflow doesn't change.

## 6. Migration proposal: `198_drugshop_pos.sql` (196 catalogue security and fallback, 197 global seed data: both claimed by the price-list session)
Additive only; no data deleted, no renames.
- `pharmacy_sales`: `price_list_id uuid null`, `amount_tendered numeric(18,4) null`, `change_given numeric(18,4) null`, `payment_confirmed_by uuid null`, `payment_confirmed_at timestamptz null`.
- Unique partial index on `(tenant_id, payment_method, lower(payment_reference))` where `status='completed' and payment_method <> 'cash' and payment_reference is not null` (duplicate electronic reference). *Existing duplicates would make this fail, so check staging data first.*
- `pharmacy_sale_lines`: `price_list_id uuid null`, `price_source text null check in ('override','tenant-list','global','item')`, `list_unit_price numeric(18,4) null`, `price_override_reason text null`, `price_override_by uuid null`.
- New `pharmacy_sale_returns` (`id`, `tenant_id`, `sale_id`, `return_number`, `reason`, `refund_method`, `refund_amount`, `payment_refund_id` null, `idempotency_key`, `created_by`, `created_at`) and `pharmacy_sale_return_lines` (`return_id`, `sale_line_id`, `allocation_lot_id`, `quantity`, `condition check in ('resaleable','damaged','expired')`, `restocked bool`). Both use forced tenant RLS like 040.
- Indexes: `pharmacy_sales(tenant_id, cashier_id, created_at)`, `(tenant_id, location_id, created_at)`.
- Any column that 196 needs to link `inventory_items` to the catalogue belongs in 196 if that session includes it; otherwise it goes here. The price-list session's API (`GET /global-catalogue/search`, `PUT|DELETE /global-catalogue/items/:code/facility-price`) is keyed by catalogue code, so stock items still need a code link (asked).

## 7. RBAC proposal (no new roles)
| Route (new) | Roles | Matrix file |
|---|---|---|
| `GET /pharmacy/pos/price-lists` | POS roles | `finance.ts` |
| `GET /pharmacy/sales/:id/receipt` | POS roles + auditor | `finance.ts` |
| `POST /pharmacy/sales/:id/returns` | pharmacist, facility_admin, owner (same as void) | `finance.ts` |
| `GET /pharmacy/sales/:id/returns` | POS roles + auditor | `finance.ts` |

Changed behaviour:
- A price override still needs finance, facility_admin or owner, and now also needs a reason and is snapshotted.
- D7: operators see only their own history.
- Reports: no change (pharmacist, finance, facility_admin, owner, auditor).

## 8. Test plan (spec §15 mapping)
- **Integration, extending `tests/integration/pharmacy-pos.test.ts`:** 1–10, 13–18, 20–23. Concurrent sales are tested with parallel `POST`s on the last unit; tenant isolation through a second tenant; inventory "exactly once" by counting movements per sale.
- **Prescriptions (11, 12):** in a pharmacy workspace, plus a drug shop block test.
- **Web component tests:** cart merge, quantity changes, removal, totals, the disabled button with reasons, receipt rendering (19).
- **Playwright:** a full sale at desktop, tablet and mobile viewports (24), and a request abort and retry with the same key (25).
- **Before running:** check for no other vitest or Playwright run, because the test DB is shared.

## 9. Blockers
- Price-list resolution depends on migration 196's item link and override model (196 and 197 claimed by the price-list session; the stock-item-to-code link is still open).
- The finance-ledger behaviour depends on D1.
- Staging demonstration needs owner deploy approval after review. Release medveris-93 is in progress; nothing touches staging or production.

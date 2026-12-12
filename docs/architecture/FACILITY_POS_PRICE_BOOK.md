# Facility POS product and service price book

## What problem this solves

The global catalogue (`catalog_item` + `catalog_brand`, and the platform `master_prices` list) is
reference data: standard item identities, therapeutic classes, care level, VEN classification and
NDA registration source material. It is not a facility's selling price list, and it is not what a
cashier should search through.

This change adds a facility-owned price book that the point of sale, pharmacy and service billing
can read from, and keeps the global catalogue as the mapping source.

## Model

Migration `packages/db/migrations/175_facility_pos_price_book.sql` adds:

| Table | Purpose |
|---|---|
| `price_book_categories` | The facility's categories, seeded with the operational defaults and extendable by an administrator. |
| `facility_price_book_items` | One row per facility product or service: SKU, name, category, strength / spec, saleable unit, pack, costs, approved price, stock configuration, review state and source mapping. |
| `facility_price_book_price_history` | Every change to selling price, unit cost or reference price, written by a trigger and never editable. |
| `pos_sales` / `pos_sale_lines` | Completed till transactions and their immutable lines. |

Every table carries `tenant_id`, has `ENABLE`/`FORCE ROW LEVEL SECURITY`, and is scoped by
`app.current_tenant()`. A facility cannot read or write another facility's prices, supplier costs
or inventory. Writes are additionally limited to `facility_admin`, `finance`,
`facility_finance_manager`, `owner` and platform system administration; reads are limited to staff.

`catalog_item_id` and `source_item_code` keep the link back to the global catalogue for
traceability. Importing never updates the global row, and the global row is never a price source.

## Pricing rules

Three values are kept apart and are never conflated:

1. **Unit acquisition cost** — derived from supplier pack cost ÷ verified saleable units per pack.
   If the pack quantity is unknown the unit cost stays `NULL`; it is not guessed.
2. **Average market reference price** — a comparison figure. Never billed.
3. **Facility approved selling price** — the only value the till may charge. It is nullable, and a
   `NULL` price means the item cannot be sold.

`packages/domain/src/price-book.ts` holds the shared rules: pack conversion, gross profit, margin,
description review flags, sellability and sale totals. The API and the web client use the same
functions, so the screen and the server agree on what is sellable.

### Sellability

An item may be sold only when all of the following hold:

- `status = 'active'` (an approved item),
- it has a saleable / billing unit,
- it has an approved selling price greater than zero,
- a medicine has a strength and dosage form, a supply has a specification,
- a stock-controlled item is linked to an inventory item.

Imported rows are created as `draft` with **no** selling price. The global figure is stored only as
`market_reference_price` where the source supplies one. An administrator must enter the facility's
own price and approve the item before it appears at the till.

## API

`apps/api/src/routes/price-book.ts`, mounted at `/api/v1`.

| Route | Permission |
|---|---|
| `GET /price-book` (search, category, status, price status, pagination) | `facility_prices.read` |
| `GET /price-book/categories`, `POST /price-book/categories` | read / `facility_prices.create` |
| `POST /price-book/items`, `PATCH /price-book/items/:id` | `facility_prices.create` / `facility_prices.update` |
| `POST /price-book/items/:id/approve` | `facility_prices.approve` |
| `POST /price-book/prices` (bulk price update, mandatory reason) | `facility_prices.update` |
| `POST /price-book/import` (global catalogue → facility drafts) | `facility_prices.create` |
| `GET /price-book/items/:id/history` | `facility_prices.history.read` |
| `GET /price-book/pos/items` | till role (`pharmacist`, `finance`, `facility_admin`, `owner`, `billing_officer`) |
| `POST /price-book/sales` | till role; discounts, price overrides and credit require `finance` / `facility_admin` / `owner` |
| `GET /price-book/sales/:id`, `POST /price-book/sales/:id/void` | till role for read; pharmacist or finance/administration for void |

Authorization matrix entries are in `packages/authz/src/matrix/actions/billing.ts` under the
`billing.facility_price_book.*` and `billing.pos_sale.*` keys.

## Point of sale

`POST /price-book/sales` runs in one transaction:

1. resolve the patient (must be linked to this facility) and, when given, the encounter,
2. load each price-book item, refuse anything not sellable, enforce one currency,
3. compute line and invoice totals from the approved price, discount and tax rate,
4. allocate stock FEFO for stock-controlled items and post one `issue` movement per lot,
5. write `pos_sales` + `pos_sale_lines` and increment `quantity_sold`,
6. write the audit record and a `pos.sale.completed` outbox event.

Service items (`track_stock = false`) never post a movement. A sale is idempotent: replaying the
same idempotency key returns the original receipt and does not deduct stock again. A void posts a
compensating `return` movement and never edits the original lines.

## Screens

- `/price-book` — compact working table (SKU, item, category, strength/specification, unit, pack,
  unit cost, selling price, stock, status), with search, category/status/price filters, inline
  editing, approval, bulk repricing with a reason, catalogue import and price history.
- `/price-book-pos` — the till: optional patient link, approved-item search, cart, discount,
  payment method and reference, receipt.

## What was deliberately left alone

- The platform global catalogue screen (`/global-catalogue`) and the global default price list
  remain platform surfaces. Facilities no longer need them to price their own items.
- `master_prices` and the lifecycle price lists (`price_lists` / `price_list_prices`) are untouched.
  They are a separate, governed tariff workflow, not the POS price source.
- Existing patient billing (`/encounters/:id/bill`, invoices, receipts) still uses the service
  catalogue and its own price approval rules. Point-of-sale price-book sales are additive records;
  they do not rewrite historical invoices.

## Tests

- `tests/unit/price-book.test.ts` — pack conversion, gross profit/margin, review flags,
  sellability and sale totals.
- `tests/integration/price-book.test.ts` — creates a medicine and a service, verifies the derived
  unit cost, approval, POS search, a completed sale, stock deducted exactly once (including an
  idempotent replay), a service sale with no stock movement, price history, catalogue import as an
  unpriced draft, role denial and tenant-scoped 404s.

Apply migration 175 to the target database before running the integration test.

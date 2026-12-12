# Unified Catalogue, Facility Price Book and POS

Date: 2026-12-12
Status: implemented on feature branch; not deployed.

## 1. Purpose

This document describes how the catalogue, the per-facility price book and the point-of-sale (POS)
sell items together. It replaces the older separate workflows where a tenant re-imported a price
list and each facility kept its own copy of the master catalogue.

## 2. Data model (three layers)

1. **Global master catalogue (`catalog_item`, scope `GLOBAL`)**
   - One shared list of medicines, supplies and services. Every tenant sees it immediately; there is
     no manual re-import.
   - Rows carry the regulatory identity: code, name, strength, dosage form, route, pack, NDA status
     and a market reference price (`selling_price`, `pricing_basis`).
   - Prices here are reference data, not approved billing prices. Free items
     (`Free (GoU/donor)`) must never be charged to a patient.

2. **Facility price book (`facility_price_book_items`)**
   - One row per tenant per catalogue item. It stores the facility's own selling price and status.
   - `source_scope` is `GLOBAL` when the row came from the global catalogue, otherwise `NULL`.
   - `source_item_code` is the catalogue code it came from, and `catalog_item_id` is the catalogue UUID.
     These three columns are independent and are never swapped.
   - Status: `draft`, `approved`, `blocked`. A draft or blocked row cannot be sold. Only an approved
     row with a non-null selling price can be sold.

3. **Effective catalogue view (`v_effective_catalog`)**
   - Merges global rows with the tenant's own facility overrides, applying effective dates.
   - Used by the catalogue API so a tenant sees global items plus any of its own overrides.

## 3. Catalogue API

Routes under `/api/v1/global-catalogue`:

- `GET /global-catalogue` — paginated browse. Supports `status` (`active`, `inactive`, `expired`),
  `limit` and `offset`.
- `GET /global-catalogue/search?q=...` — search by item code, name, strength, dosage form, route,
  brand and NDA status. The total count uses the same filter as the page so the two always agree.
- `GET /global-catalogue/items/:code` — one item, matched by exact code or by text.

The response maps database columns to API fields with explicit aliases
(`item_code as code`, `name as generic_name`, `is_active as active`, `min_level as level`,
`item_type as type`). The mapper reads those aliases, so the API returns populated `code`, `name`,
`level` and `type` instead of nulls.

## 4. Price book and POS rules

- Importing the global catalogue into a facility creates draft rows with no selling price. A draft
  blocks sale. The user must enter and approve the facility's own price before the item can be sold.
- Importing the same catalogue item twice is idempotent: the second import returns `imported: 0`
  and creates no duplicate row. This is enforced by a `not exists` check on
  `(tenant_id, catalog_item_id)`.
- A sale only succeeds when the price-book row is approved and has a selling price. Facility prices
  never change another facility's rows.
- Selling posts the sale and, where stock is tracked, adjusts stock in the same transaction.

## 5. Insert mapping fix (`apps/api/src/routes/price-book.ts`)

The old `insertItem` bound the columns wrongly: `source_scope` received the catalogue UUID and
`catalog_item_id` received the source code. The fix binds:

- `source_scope` = `body.sourceScope ?? defaults.sourceScope ?? (catalogItemId ? "GLOBAL" : null)`
- `source_item_code` = the source code
- `catalog_item_id` = the catalogue UUID

The import route passes `{ sourceScope: "GLOBAL" }` as the default. A facility-only item (no
`catalogItemId`) gets `NULL` in all three source columns.

## 6. Catalogue search fix (`apps/api/src/routes/global-catalogue.ts`)

The route previously selected raw view columns (`item_code`, `name`, `is_active`, ...) while the
mapper read different keys (`code`, `generic_name`, `active`, ...), so fields came back null. It
also filtered the page by name only while the count query matched code, so a code search returned a
total but an empty page. Both are fixed:

- explicit aliases so the mapper populates every field;
- `item_code` added to the page filter and kept in the count filter, so totals and pages agree;
- the single-item route combined `item_code = ...` with an OR text filter under `and`, which made
  every lookup fail. The text filter is now an alternative to the equality.

## 7. Tests

`tests/integration/price-book-source-mapping.test.ts` (5 tests) covers:

- scope, source code and catalogue UUID stored in their own columns;
- no catalogue UUID in `source_scope` for a linked item;
- facility-only item leaves the source columns empty;
- importing a global item keeps scope `GLOBAL`, the source code and the UUID, as a draft with no
  selling price;
- importing the same item twice does not duplicate it.

`tests/integration/price-book.test.ts` (10 tests) covers approval, sellability, tenant isolation and
the existing workflows.

All tests run against `medveris_test` with the migration role for setup.

## 8. Workbook import

`assets/Medveris_Full_POS_Price_List.xlsx` has four sheets: POS Catalogue (777 rows), Price Review
(419 rows), POS Sales Entry (empty) and Read Me. The catalogue sheet carries prices for 356 rows and
blank prices for 419 rows. Blank or zero prices stay invalid and are not sold. Imported prices are
drafts until a facility approves them. The Price Review sheet is reference data and is kept separate
from the selling price. The sales entry sheet is empty and is not used by this import.

## 9. Known limits

- The workbook import is not yet wired to an API endpoint; this document records the data shape and
  rules so the import can be built against them.
- The `v_effective_catalog` view has no `level`, `type`, `active`, `manufacturer` or `*_name` columns.
  Queries must select the real columns and alias them for the response mapper.

## 10. Deploy

- Feature branch only. Pushes to `master` and `staging` deploy; this change is not deployed.
- Run `:check` variants before any hosted migration or deploy.
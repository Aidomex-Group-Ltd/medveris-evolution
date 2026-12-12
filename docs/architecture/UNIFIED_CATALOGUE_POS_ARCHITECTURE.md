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

## 8. Workbook price-list import (implemented)

`POST /api/v1/price-book/import/workbook` imports
`assets/Medveris_Full_POS_Price_List.xlsx` into the facility price book. It requires the
`facility_prices.create` permission (facility administrators and finance). A preview
(`confirm` absent) validates and reports without writing; a commit (`confirm: true`) writes in
one transaction and writes an audit record.

Request body (JSON): `dataBase64` (the .xlsx), optional `filename`, `declaredType`, `confirm`,
`skipDuplicates`. The file must be a ZIP with the xlsx signature and at most 5 MB.

Behaviour:

- The parser (`apps/api/src/lib/xlsx.ts`) is dependency-free and Workers-safe: it reads the ZIP
  (stored or deflate) and the SpreadsheetML parts with a small DOM-free XML reader. It supports
  inline strings, shared strings, numbers and formula cached values.
- The normalizer (`apps/api/src/services/price-book-workbook-import.ts`) maps each row to a
  candidate item. The `Price Review` sheet is a subset of the catalogue, so rows are deduplicated
  by SKU (case-insensitive), keeping the row that has a usable price.
- A row is `valid` (has a price), `review` (blank or zero price, imported as a draft but not
  sellable), `duplicate` (already in the tenant or repeated in the workbook) or `invalid`
  (missing SKU, name or unit). Zero and blank prices are never stored as a selling price; a
  positive workbook price is kept only as `market_reference_price`.
- Every committed row is `draft` with `selling_price = NULL`, so it cannot be sold until a person
  reviews and approves the facility's own price.
- Duplicates are detected against existing tenant rows by `catalog_item_id` and by
  `source_item_code` (case-insensitive), so a repeated commit imports nothing.
- The commit is one transaction: all inserts, or none. The audit action is
  `price_book.workbook_import`.

Response: `mode`, `filename`, `totals` (rows, valid, review, duplicate, invalid, imported,
skippedDuplicate, skippedInvalid), and for a preview the per-row `preview` array with `status`,
`issues` and `alreadyInPriceBook`.

Frontend: `FacilityPriceBookPage` has an "Import a price-list workbook" card that uploads the
file, shows a preview with validation/duplicate/review groups, then confirms and shows the
summary. It never auto-approves.

### Workbook structure discovered

- POS Catalogue: header on row 3; 777 data rows; 358 with a positive price, 419 blank, none zero.
  Reference Min/Max are separate guidance columns.
- Price Review: 419 data rows, all with a blank POS price (the same SKUs needing setup).
- POS Sales Entry: empty template (not imported).
- Read Me: notes; 2017 price ranges are advisory only.

### Tests

- `tests/unit/price-book-workbook-import.test.ts` (7) covers the reader (inline strings, numbers,
  non-zip rejection) and the normalizer (priced/blank/zero rows, missing unit, cross-sheet
  dedup preferring the priced row, both sheets required).
- `tests/integration/price-book-workbook-import.test.ts` (9) covers preview-without-write, commit
  as drafts with no selling price, idempotency on a repeated commit, zero/blank handling,
  duplicate/invalid reporting, a missing sheet, an invalid file, tenant isolation and the
  writer-role gate.

### Pre-existing test-DB issues observed (not caused by this change)

- `tests/integration/billing.test.ts` (5 failures) and
  `tests/integration/catalog-billing-link.test.ts` fail in this shared `medveris_test` database
  because of a `cancelled` subscription state and an existing `catalog_version` fixture row
  (`one_current_catalog_version`). They are unrelated to the workbook import (they do not touch
  the price-book import path) and need a clean/skipped subscription fixture to pass.

## 9. Known limits

- The `v_effective_catalog` view has no `level`, `type`, `active`, `manufacturer` or `*_name`
  columns. Queries must select the real columns and alias them for the response mapper.
- The import reads the two sheets by name and uses the first header row that contains a SKU
  column. A workbook with additional sheets or a different header row position needs the header
  map extended in `price-book-workbook-import.ts`.

## 10. Deploy

- Feature branch only. Pushes to `master` and `staging` deploy; this change is not deployed.
- Run `:check` variants before any hosted migration or deploy.
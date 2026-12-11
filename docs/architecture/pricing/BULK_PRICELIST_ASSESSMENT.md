# Bulk pricelist import, cloning and global catalogue adoption: assessment

Read-only assessment of `origin/master` at `5100d90` (live on staging and production since 2026-12-11), taken before any code change. Branch for the work: `feat/bulk-pricelist-adoption`.

## 1. What already exists (reuse, don't duplicate)

| Capability | Where | State |
|---|---|---|
| Global item catalogue | `catalog_item` (scope GLOBAL / FACILITY), `catalog_version`, `catalog_brand`, `catalog_price_history` (migrations 152, 154, 155) | Live. 3,267 GLOBAL items (MVR-UG-2026.12.0); PR #52 adds a reference tariff (3,595 items, version 2026.12.1). |
| Effective price per tenant | view `v_effective_catalog_price` (migration 199) | Live. Published price list > facility override > global; reports `price_source` and `needs_pricing`. |
| Facility override of one global item | `PUT/DELETE /global-catalogue/items/:code/facility-price`; *Catalogue prices* card | Live. facility_admin / finance only; RLS-enforced (199). |
| Global and facility price lists | `price_lists` (`tenant_id` null = global) + `price_list_prices`, keyed by `master_price_code` (migration 121) | Live. |
| Price list lifecycle and approval | `packages/domain/src/price-catalogue.ts`: DRAFT → VALIDATED → PENDING_APPROVAL → APPROVED → PUBLISHED → EXPIRED/ARCHIVED, per-action roles; `POST /global-catalogue/lists/:id/transition`; `/history` | Live. Editable only in DRAFT/VALIDATED; items approved on publish. |
| Clone a price list | `POST /global-catalogue/lists/:id/duplicate` | Live: copies a list (global or own) into a new DRAFT list for the tenant. |
| Global price master (picker) | `master_prices` → `/global-medicines/search`, `MedicineDropdown` | Live; mirrors the global catalogue codes. |
| POS pricing | `apps/api/src/services/pos-pricing.ts`: basis `item` / `global` / `list` (published in-date facility list), facility overrides via 199 | Live (PR #47). Server-side price is authoritative; sale stores `price_basis`, `price_list_id`. |
| Bulk stock-item import | `POST /inventory/items/import`, *Import a stock list* card | PR #52, not merged. JSON rows (CSV parsed in the browser) or the whole global catalogue; dry run; no duplicates. |
| Historical price safety | `invoice_items.unit_price`/`amount` are snapshots; migration 201 makes them immutable | Live. Catalogue changes never alter past invoices. |

Gaps the spec names that do **not** exist yet:

1. **Spreadsheet import into a price list.** There is no XLSX reader in the app, no worksheet or column mapping, no import batches and no import history. The only bulk path is PR #52's stock-item import, which takes CSV.
2. **Adoption by category or by item.** Global catalogue items can't be adopted into a facility price list by category or by item: `duplicate` copies a whole *price list*, not catalogue items.
3. **Version diff.** Nothing compares a facility list with a newer global list (new, removed, changed price, changed name).
4. **Sharing between facilities.** Facilities can't share or clone each other's lists: RLS hides one tenant's lists from another, and no sharing permission exists.
5. **Price classification.** No `indicative_reference` / `approved_operational` label exists. The nearest things today are `needs_pricing` on catalogue items, `approval_status` on price list items, and the list's `source_type`.
6. **Clinical billing doesn't read price lists.** `care-billing`, `workflow`, `registration-billing` and `finance` price from the tenant's `service_catalog`. Only the POS reads `price_list_prices`. So a published facility price list doesn't yet price a consultation, a lab request or theatre.

## 2. The 953 prepared HSP / EMHSLU records

- **Where the preparation lives:** the 30 November exercise is on the stale `origin/main` line only: `scripts/load_hospital_services.py` and `reports/hospital_services/*`, `reports/catalogue_dedupe/*`. CLAUDE.md says not to base work on that line, and none of it is on master.
- **What its report says:**
  - The HSP workbook has 417 rows: 378 procedures plus 39 fill-in services with no price, giving 13 departments, 0 duplicates and 39 missing prices.
  - The rows were loaded as global list `UG-HOSP-PROC-2017`, with codes `HSP-PROC-…`, into the **then** staging database. That database was later moved, from Aiven to Kamatera and then to Contabo.
  - The 536 EMHSLU rows were loaded alongside them.
- **What master has instead:** master doesn't load those 953 rows.
  - It builds the global list from the same two sources: the 378 HSP procedures (codes `SRV-…`, priced at the 2017 midpoint) and the full EMHSLU 2023 PDF (3,267 items after de-duplication, not 536).
  - The **39 fill-in rows are not in master's list.**
- **What the hosted databases show (read-only check, 2026-12-11):** `master_prices` holds exactly 3,267 rows on both staging and production, the count migration 200 loaded. So none of the old `HSP-PROC-…` codes are in the price master. `price_lists` and `price_list_prices` could not be read with the migration login (their RLS policies call `app.is_platform_operator()`, which it cannot execute), so whether an old `UG-HOSP-PROC-2017` list survives there is still open. It needs a read-only query as the table owner.
  - **If an old list is still there**, it is preserved and mapped to master's codes, never re-created.
  - **Either way**, the 39 fill-in rows still need loading, as reference lines with no price (phase 5).

No price is invented for any of these rows. Unpriced rows stay `needs_pricing` / "Verify Price" and can't be billed.

## 3. Architecture decisions proposed

1. **A catalogue is a `price_list`; a catalogue version is a successor `price_list`.**
   - Global master catalogues are `price_lists` with `tenant_id` null.
   - Facility catalogues are tenant `price_lists`.
   - A new version is a new DRAFT list that names the list it replaces, through `supersedes_price_list_id`, and is published through the existing lifecycle.
   - No parallel catalogue tables.
2. **The import runs in the browser first, then in chunks on the server.**
   - The browser reads the workbook: sheets, header row, preview, column mapping and normalisation, values only, so formulas and macros never run.
   - It sends JSON rows in chunks of about 500 to an import batch. Workers never hold an XLSX file, and no file is stored or exposed by URL.
   - The batch is validated server-side, then committed in one transaction into a DRAFT list. A failed import therefore never leaves a half-built active list.
3. **Import batches are a new table.** `price_list_import_batches` (tenant, list, mode, counts, status, created by, idempotency key) and `price_list_import_rows` (row number, raw values, outcome, message) back progress, the error report, history and safe retries.
4. **Import modes.** All four write only to a DRAFT list, so nothing goes live without the existing approve → publish steps:
   - *create new list*: build a new list from the file;
   - *add missing items*: add rows the list doesn't have yet;
   - *update matching items*: update rows matched by code;
   - *new version*: create a successor list that replaces the current one once approved.
5. **Matching** happens in this order:
   1. exact source item id;
   2. exact normalised code in the list's namespace;
   3. an approved cross-reference to a global catalogue code.

   Name, category and unit similarity only ever produces a *suggestion* for a person to confirm. Strengths, pack sizes and units are never merged. This is the same strict rule PR #52 uses.
6. **Adoption** creates a facility-owned DRAFT list from a global list or the global catalogue: the whole catalogue, chosen categories, or chosen items. Each line keeps `source_price_list_id` and `source_item_code`. A later global version is offered as a **diff**, never applied automatically.
7. **Price classification.** Add `pricing_class` (`indicative_reference` | `approved_operational`) to `price_list_prices`.
   - Imports from reference sources, and every unpriced row, come in as `indicative_reference`.
   - Only an approved, published, priced line is billable.
   - The POS and billing resolve prices only from `approved_operational` lines.
8. **Sharing between facilities** is opt-in. A source facility flags a published list as shareable (`price_lists.shared_with_tenants`, or an organisation link). A destination clone copies only codes, names, categories, units and prices, and records attribution.
9. **Clinical billing** reads `v_effective_catalog_price` and the published facility list, after `service_catalog`'s own price. The cashier never sends a price; the server resolves it. This is the largest integration and goes last.

## 4. Proposed phases (each its own PR, staging-verified)

| Phase | Scope | Migration |
|---|---|---|
| 1 | Import batches and rows; `pricing_class`, `supersedes_price_list_id`, `source_*` columns; import API (start batch, add chunk, validate/preview, commit, error report, history); spreadsheet import wizard (XLSX/CSV, sheet + header detection, column mapping, preview, four modes) | next free number after PR #52's 202 |
| 2 | Global catalogue library page; adopt the whole catalogue, chosen categories or chosen items into a DRAFT facility list; version diff and selective apply | as needed |
| 3 | Opt-in sharing and cloning between facilities | as needed |
| 4 | Clinical billing (consultation, lab, imaging, theatre, admission) resolves price from the published facility list or catalogue; approved-only billing; regression and isolation tests | none expected |
| 5 | Reconcile the hosted HSP/EMHSLU rows (after the read-only check) and load the 39 fill-in rows as reference items | data migration |

**Navigation:** one *Pricing & catalogues* area, reusing the existing price-lists page (`PriceListManagerPage`) rather than building a parallel one. Its tabs are Facility price lists, Catalogue prices, Global catalogues, Import, Import history and Approvals.

## 5. Risks and safeguards

- **Worker limits.** Uploads are chunked, the server processes them in bounded batches, and the browser never loads the whole global catalogue.
- **Hosted migration permissions.** `medveris_migrator` can't execute `app.is_platform_operator()` on hosted databases. Data migrations must run as the table owner, as in migration 200, and be rehearsed with `NOINHERIT`.
- **Cross-tenant leakage.** Every new table is tenant-scoped with FORCE RLS, and sharing is explicit and read-only at the source.
- **Spreadsheet formula injection.** Exported reports prefix cells that start with `= + - @`.
- **Historical prices.** These are already safe, because invoices snapshot their prices and 201 makes those snapshots immutable.
- **Overlapping open work.** PR #52, the stock import plus migration 202, is approved for release and queued behind the telehealth release. This work builds on top of it.

## 6. Phase 1 as built (`feat/bulk-pricelist-adoption`)

- **Migration 203** (additive; rollback in `packages/db/rollbacks/203_price_list_import_rollback.sql`):
  - `price_list_prices`: `pricing_class` (default `approved_operational`, so existing rows behave as before), `source_item_code`, `source_price_list_id`, `unit_of_measure`, `subcategory`, and code lookup indexes;
  - `price_lists.supersedes_price_list_id`;
  - `price_list_import_batches` and `price_list_import_rows`, tenant-scoped under FORCE RLS, facility_admin and finance only;
  - `v_effective_catalog_price` now reads approved operational list lines only.
- **Domain** (`packages/domain/src/price-import.ts`): header synonyms and detection, column mapping, strict price parsing (ambiguous separators refused, blank is "no price", never zero), row validation, code-only matching with name matches reported as suggestions, and formula-safe CSV.
- **API** (`apps/api/src/routes/price-list-imports.ts`), under `/global-catalogue/imports`: start (idempotent), add rows in chunks of up to 1,000 (retry-safe), validate/preview, commit in one transaction into a DRAFT list, cancel, rows, CSV report, history. Authz entry `facility.prices.import`.
- **Lifecycle changes:** publishing approves operational lines only; the POS and the effective-price view ignore reference lines; finance can promote a verified reference line from the list detail.
- **Web:** *Import a price list* wizard and *Import history* on Billing → Price lists. The browser reads .xlsx (values only, via `DecompressionStream`) or CSV; nothing is uploaded as a file.
- **Limits:** 20 MB, 20,000 rows per import. Rows go to the server in chunks of 500.

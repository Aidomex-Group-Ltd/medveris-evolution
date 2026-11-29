# Deploying the global price list to production (all facilities)

Status: the SQL and loader are written and the loader compiles. Neither has been run against your database. Test on staging first.

## Decisions (from the NDA notes)
- The NDA register is a **guiding reference only**. No automated crawl is approved.
- The price list ships from the seed catalog now. Every brand starts as "Unverified - match to NDA register".
- Mismatches against the NDA register are flagged for review later, never silently added or removed.

## Steps
1. **Staging backup and snapshot.** Back up the database before any migration.
2. **Run `001_global_catalog.sql`** as the owner role. It assumes `tenants(id uuid)` exists (the Medveris tenant table). The supplied file was rewritten from the `facilities` reference to `tenants` before it was placed in this repo.
3. **Tenant context.** Make sure the app runs `SET LOCAL app.tenant_id = '<uuid>'` on every request. The row-level security policies depend on it. Confirm the app's DB role is not the table owner and does not have BYPASSRLS, or tenant isolation will not apply.
4. **Load the global data:**
   `python load_global_catalog.py --dir . --xlsx Medveris_Uganda_Default_Pricelist.xlsx --version MVR-UG-2026.11.0 --dry-run`
   then rerun without `--dry-run`. Expected GLOBAL rows: 291 medicines, 134 services, 87 supplies.
5. **Make existing facilities see it.** Either:
   - let them fall back automatically by reading `v_effective_catalog`, which shows the global row until a facility edits it; or
   - run the commented backfill at the bottom of the SQL to give each existing facility its own editable copy.
6. **New facilities.** The trigger on `tenants` clones the full catalog on signup. If the signup wizard offers a subset, remove the trigger and call `clone_global_catalog(tenant_id, levels, types)` from the wizard.
7. **Point the app at the data:**
   - billing, dispensing and prescribing pickers read `v_effective_catalog`;
   - dropdowns read `catalog_list`;
   - brand typeahead reads `catalog_brand`.
8. **Free items.** Items marked `Free (GoU/donor)` have price 0 and must be blocked in billing. The database enforces price 0 via `CHECK (pricing_basis <> 'Free (GoU/donor)' OR selling_price = 0)`; the billing code must also reject them.
9. **RLS hardening.** The catalog tables have RLS enabled today but are in `ALLOWED_NO_RLS_TABLES` in `scripts/migrations.ts` (tracked as a follow-up in that file's comment). Before producing the import package or any production deployment, add tenant-scoped `FOR SELECT/INSERT/UPDATE/DELETE` policies on `catalog_item`, `catalog_brand`, `catalog_list`, and the regulatory master table so that tenants can only read GLOBAL or their own FACILITY rows, and cannot UPDATE/DELETE GLOBAL rows. Confirm with cross-tenant negative tests (the existing tests in `tests/integration/global-catalog.test.ts` cover the current RLS already).

## Acceptance tests (run on staging)
- A new facility signup creates 512 catalog rows (291 + 134 + 87) plus brands.
- Facility A edits a price. Facility B and the GLOBAL row are unchanged.
- A tenant cannot update or delete a GLOBAL row. The attempt is rejected.
- Re-running the loader leaves facility edits untouched.
- A facility with no clone still sees the full global list through `v_effective_catalog`.
- Deactivating an item in a facility hides it from `v_effective_catalog` for that facility only.

## Before real billing
- Calibrate prices against NMS/JMS lists and local quotes. The prices are estimates.
- Have a pharmacist review the dispensing text and the controlled-drug flags.
- Show "Indicative global default" in the UI until a facility publishes its own list (`facility_catalog_state.published_at`).
- Add the NDA reference comparison later, when you have an official export from NDA.

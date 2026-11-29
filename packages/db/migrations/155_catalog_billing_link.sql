-- Migration 155: catalogue-to-billing relationship bridge
--
-- A. Add catalog_item_id to service_catalog (nullable FK to catalog_item)
-- B. Add catalog_item_id to invoice_items (nullable FK to catalog_item)
-- C. Add released_at to invoice_items (referenced by migration 147's CHECK constraint)
-- D. Indexes for efficient lookups
--
-- Design decisions:
-- - catalog_item_id is NULLABLE: existing services and invoices have no mapping yet.
-- - No automatic mapping by name similarity: mapping is explicit and auditable.
-- - Historical invoices are not rewritten: released_at defaults to NULL.
-- - The pricing-resolution model supports: facility override → global default → existing service price.
-- - One facility's override cannot affect another facility: catalog_item RLS isolates facility rows.
--
-- NOTE: Migration numbers 148 and 149 are already occupied. This migration uses 155.

BEGIN;

-- ============================================================================
-- A. service_catalog.catalog_item_id
-- ============================================================================

ALTER TABLE service_catalog
  ADD COLUMN IF NOT EXISTS catalog_item_id uuid REFERENCES catalog_item(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS service_catalog_catalog_item_idx ON service_catalog(catalog_item_id) WHERE catalog_item_id IS NOT NULL;

COMMENT ON COLUMN service_catalog.catalog_item_id IS
  'Optional link to the global/facility catalogue item this service-catalog entry is derived from. Nullable until an explicit mapping is established.';

-- ============================================================================
-- B. invoice_items.catalog_item_id and released_at
-- ============================================================================

ALTER TABLE invoice_items
  ADD COLUMN IF NOT EXISTS catalog_item_id uuid REFERENCES catalog_item(id) ON DELETE SET NULL;

ALTER TABLE invoice_items
  ADD COLUMN IF NOT EXISTS released_at timestamptz;

CREATE INDEX IF NOT EXISTS invoice_items_catalog_item_idx ON invoice_items(catalog_item_id) WHERE catalog_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS invoice_items_released_at_idx ON invoice_items(released_at) WHERE released_at IS NOT NULL;

COMMENT ON COLUMN invoice_items.catalog_item_id IS
  'Optional link to the catalogue item this invoice line represents. Nullable for historical lines created before this migration.';
COMMENT ON COLUMN invoice_items.released_at IS
  'Timestamp when the invoice line was released for billing. Nullable; historical lines default to NULL.';

-- ============================================================================
-- D. Free-item billing guard (moved from migration 152; requires catalog_item_id
--    and released_at on invoice_items, both created above)
-- ============================================================================

-- NOTE: CHECK constraints with subqueries are not reliably enforced by PostgreSQL.
-- This guard is enforced at the application layer in apps/api/src/routes/finance.ts
-- (catalogItemFreeBasis) and should be complemented by a trigger in a future migration.
-- Kept as documentation of the intended invariant.
-- ALTER TABLE catalog_item
--   ADD CONSTRAINT billing_free_basis_ck CHECK (...subquery...);

-- ============================================================================
-- C. RLS: no policy changes needed on service_catalog / invoice_items.
--    Existing policies already scope by tenant_id = app.current_tenant().
--    The new catalog_item_id column is a reference only; it does not affect RLS.
-- ============================================================================

COMMIT;

-- ============================================================================
-- Down migration
-- ============================================================================
-- BEGIN;
-- DROP INDEX IF EXISTS invoice_items_released_at_idx;
-- DROP INDEX IF EXISTS invoice_items_catalog_item_idx;
-- ALTER TABLE invoice_items DROP COLUMN IF EXISTS released_at;
-- ALTER TABLE invoice_items DROP COLUMN IF EXISTS catalog_item_id;
-- DROP INDEX IF EXISTS service_catalog_catalog_item_idx;
-- ALTER TABLE service_catalog DROP COLUMN IF EXISTS catalog_item_id;
-- COMMIT;

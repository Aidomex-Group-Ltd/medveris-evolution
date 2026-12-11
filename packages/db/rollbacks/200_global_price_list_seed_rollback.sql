-- Rollback for migration 200: removes the seeded GLOBAL catalogue rows and their master_prices mirror.
-- Tenant (FACILITY) rows that re-price a seeded code are kept; they keep working as tenant-only items.
-- Price-list lines that reference a removed master code keep their own name and price.
BEGIN;

-- The migration role owns these tables; lift FORCE RLS for this transaction only (see migration 200).
ALTER TABLE master_prices NO FORCE ROW LEVEL SECURITY;
ALTER TABLE catalog_item NO FORCE ROW LEVEL SECURITY;
ALTER TABLE catalog_version NO FORCE ROW LEVEL SECURITY;

DELETE FROM master_prices
 WHERE created_by = '00000000-0000-4000-8000-000000000196';

DELETE FROM catalog_item
 WHERE scope = 'GLOBAL'
   AND catalog_version_id = (SELECT id FROM catalog_version WHERE version = 'MVR-UG-2026.12.0');

DELETE FROM catalog_version WHERE version = 'MVR-UG-2026.12.0';

DROP POLICY IF EXISTS master_prices_migrator_manage ON master_prices;

ALTER TABLE master_prices FORCE ROW LEVEL SECURITY;
ALTER TABLE catalog_item FORCE ROW LEVEL SECURITY;
ALTER TABLE catalog_version FORCE ROW LEVEL SECURITY;

COMMIT;

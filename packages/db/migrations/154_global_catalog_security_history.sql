-- Migration 154: global catalogue security hardening, price history, effective dates
--
-- A. FORCE ROW LEVEL SECURITY on catalog_item, catalog_brand, catalog_list, facility_catalog_state
--    Adds migrator bypass policies so migration and administrative operations remain functional.
-- B. Immutable catalog_price_history table capturing selling_price and pricing_basis changes
-- C. effective_from / effective_to columns on catalog_item with deterministic date-range rules
--
-- Forward plan: additive schema changes plus FORCE RLS; no data is rewritten.
-- Rollback: packages/db/rollbacks/154_global_catalog_security_history_rollback.sql
--
-- NOTE: Migration numbers 148 and 149 are already occupied by unrelated migrations
-- (facility price list write grants, optional facility licence documentation). This migration
-- uses the next available number (154) after the highest existing migration (153).

BEGIN;

-- ============================================================================
-- A. FORCE ROW LEVEL SECURITY
-- ============================================================================

-- FORCE RLS ensures even the table owner (medveris_migrator) is subject to policies.
-- Migrator bypass policies are added so migration/administrative operations continue to work.

ALTER TABLE catalog_item  FORCE ROW LEVEL SECURITY;
ALTER TABLE catalog_brand FORCE ROW LEVEL SECURITY;
ALTER TABLE catalog_list  FORCE ROW LEVEL SECURITY;
ALTER TABLE facility_catalog_state FORCE ROW LEVEL SECURITY;

-- Migrator bypass: allows medveris_migrator to manage these tables during migrations
-- and SECURITY DEFINER function execution, independent of app.tenant_id session state.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'catalog_item' AND policyname = 'item_migrator_manage') THEN
    CREATE POLICY item_migrator_manage ON catalog_item
      FOR ALL
      USING (current_user = 'medveris_migrator')
      WITH CHECK (current_user = 'medveris_migrator');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'catalog_brand' AND policyname = 'brand_migrator_manage') THEN
    CREATE POLICY brand_migrator_manage ON catalog_brand
      FOR ALL
      USING (current_user = 'medveris_migrator')
      WITH CHECK (current_user = 'medveris_migrator');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'catalog_list' AND policyname = 'list_migrator_manage') THEN
    CREATE POLICY list_migrator_manage ON catalog_list
      FOR ALL
      USING (current_user = 'medveris_migrator')
      WITH CHECK (current_user = 'medveris_migrator');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'facility_catalog_state' AND policyname = 'state_migrator_manage') THEN
    CREATE POLICY state_migrator_manage ON facility_catalog_state
      FOR ALL
      USING (current_user = 'medveris_migrator')
      WITH CHECK (current_user = 'medveris_migrator');
  END IF;
END $$;

-- ============================================================================
-- B. Price history table
-- ============================================================================

CREATE TABLE IF NOT EXISTS catalog_price_history (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  catalog_item_id uuid NOT NULL REFERENCES catalog_item(id) ON DELETE CASCADE,
  facility_id     uuid REFERENCES tenants(id) ON DELETE CASCADE,
  previous_price  numeric(14,0),
  new_price       numeric(14,0) NOT NULL,
  previous_pricing_basis text,
  new_pricing_basis text NOT NULL,
  currency        text NOT NULL DEFAULT 'UGX' CHECK (length(currency) = 3),
  changed_by      uuid,
  changed_at      timestamptz NOT NULL DEFAULT now(),
  change_source   text NOT NULL DEFAULT 'application',
  reason          text
);

ALTER TABLE catalog_price_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_price_history FORCE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_price_history TO medveris_runtime;

CREATE POLICY catalog_price_history_read ON catalog_price_history
  FOR SELECT
  USING (
    current_user = 'medveris_migrator'
    OR catalog_item_id IN (
      SELECT ci.id FROM catalog_item ci
      WHERE ci.scope = 'GLOBAL'
         OR ci.facility_id = app.current_tenant()
    )
    OR facility_id = app.current_tenant()
  );

CREATE POLICY catalog_price_history_insert ON catalog_price_history
  FOR INSERT
  WITH CHECK (
    catalog_item_id IN (
      SELECT ci.id FROM catalog_item ci
      WHERE ci.scope = 'GLOBAL'
         OR ci.facility_id = app.current_tenant()
    )
    OR facility_id = app.current_tenant()
    OR current_user = 'medveris_migrator'
  );

-- No UPDATE or DELETE policy on catalog_price_history: historical records are immutable.

CREATE INDEX IF NOT EXISTS catalog_price_history_item_idx ON catalog_price_history(catalog_item_id, changed_at DESC);
CREATE INDEX IF NOT EXISTS catalog_price_history_facility_idx ON catalog_price_history(facility_id, changed_at DESC) WHERE facility_id IS NOT NULL;

-- ============================================================================
-- C. Effective dates on catalog_item
-- ============================================================================

ALTER TABLE catalog_item
  ADD COLUMN IF NOT EXISTS effective_from timestamptz NOT NULL DEFAULT now();

ALTER TABLE catalog_item
  ADD COLUMN IF NOT EXISTS effective_to timestamptz;

-- Deterministic date range: effective_from must be <= effective_to when both are set.
ALTER TABLE catalog_item
  DROP CONSTRAINT IF EXISTS catalog_item_effective_range_ck;

ALTER TABLE catalog_item
  ADD CONSTRAINT catalog_item_effective_range_ck
  CHECK (effective_to IS NULL OR effective_from <= effective_to);

-- Index for effective-date price resolution queries.
CREATE INDEX IF NOT EXISTS catalog_item_effective_idx ON catalog_item(item_code, effective_from, effective_to) WHERE is_active;

-- Recreate effective catalog view to include effective_from/effective_to columns
-- (view was created in 152 with SELECT * which expanded at creation time) and
-- apply deterministic effective-date filtering.
CREATE OR REPLACE VIEW v_effective_catalog AS
SELECT * FROM (
  SELECT DISTINCT ON (item_code) *
  FROM catalog_item
  WHERE (scope='GLOBAL' OR facility_id = app.current_tenant())
    AND effective_from <= now()
    AND (effective_to IS NULL OR effective_to >= now())
  ORDER BY item_code, (scope='FACILITY') DESC
) x
WHERE is_active;

-- ============================================================================
-- Price-change trigger: capture selling_price and pricing_basis changes
-- ============================================================================

CREATE OR REPLACE FUNCTION trg_catalog_price_history() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_changed_by uuid := NULL;
  v_change_source text := 'application';
BEGIN
  -- Only record changes to selling_price or pricing_basis
  IF NEW.selling_price IS DISTINCT FROM OLD.selling_price
     OR NEW.pricing_basis IS DISTINCT FROM OLD.pricing_basis
  THEN
    -- Attempt to read the actor from session settings; may be NULL if not set
    SELECT NULLIF(current_setting('app.user_id', true), '')::uuid
      INTO v_changed_by;

    INSERT INTO catalog_price_history (
      catalog_item_id, facility_id,
      previous_price, new_price,
      previous_pricing_basis, new_pricing_basis,
      currency, changed_by, change_source, reason
    ) VALUES (
      OLD.id, OLD.facility_id,
      OLD.selling_price, NEW.selling_price,
      OLD.pricing_basis, NEW.pricing_basis,
      'UGX',
      v_changed_by, v_change_source,
      CASE
        WHEN NEW.selling_price IS DISTINCT FROM OLD.selling_price
             AND NEW.pricing_basis IS DISTINCT FROM OLD.pricing_basis
          THEN 'price_and_basis_changed'
        WHEN NEW.selling_price IS DISTINCT FROM OLD.selling_price
          THEN 'price_changed'
        ELSE 'basis_changed'
      END
    );
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER catalog_price_history_trigger
  AFTER UPDATE OF selling_price, pricing_basis ON catalog_item
  FOR EACH ROW
  EXECUTE FUNCTION trg_catalog_price_history();

COMMENT ON TABLE catalog_price_history IS
  'Immutable audit trail of selling_price and pricing_basis changes on catalog_item. Historical rows cannot be updated or deleted.';

COMMIT;

-- ============================================================================
-- Down migration
-- ============================================================================
-- BEGIN;
-- DROP TRIGGER IF EXISTS catalog_price_history_trigger ON catalog_item;
-- DROP FUNCTION IF EXISTS trg_catalog_price_history();
-- DROP POLICY IF EXISTS catalog_price_history_insert ON catalog_price_history;
-- DROP POLICY IF EXISTS catalog_price_history_read ON catalog_price_history;
-- DROP INDEX IF EXISTS catalog_price_history_facility_idx;
-- DROP INDEX IF EXISTS catalog_price_history_item_idx;
-- DROP TABLE IF EXISTS catalog_price_history;
-- ALTER TABLE catalog_item DROP CONSTRAINT IF EXISTS catalog_item_effective_range_ck;
-- ALTER TABLE catalog_item DROP COLUMN IF EXISTS effective_to;
-- ALTER TABLE catalog_item DROP COLUMN IF EXISTS effective_from;
-- DROP POLICY IF EXISTS state_migrator_manage ON facility_catalog_state;
-- DROP POLICY IF EXISTS list_migrator_manage ON catalog_list;
-- DROP POLICY IF EXISTS brand_migrator_manage ON catalog_brand;
-- DROP POLICY IF EXISTS item_migrator_manage ON catalog_item;
-- ALTER TABLE facility_catalog_state NO FORCE ROW LEVEL SECURITY;
-- ALTER TABLE catalog_list NO FORCE ROW LEVEL SECURITY;
-- ALTER TABLE catalog_brand NO FORCE ROW LEVEL SECURITY;
-- ALTER TABLE catalog_item NO FORCE ROW LEVEL SECURITY;
-- COMMIT;

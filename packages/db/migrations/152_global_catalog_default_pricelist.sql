-- Medveris M152: global default price list (fallback catalog) + facility clones
-- Target: PostgreSQL 13+. ASSUMES an existing table tenants(id uuid primary key).
-- App sets the tenant per request: SET LOCAL app.tenant_id = '<uuid>';
-- Run as the migration/owner role (medveris_migrator). The loader also runs as owner
-- (bypasses RLS) to write GLOBAL rows.
-- NOT yet run against your database: test on staging first.
--
-- This maps the supplied 001_global_catalog.sql for the real Medveris schema:
--   facilities            -> tenants
--   current_facility()    -> current_tenant()
--   SET LOCAL app.facility_id -> SET LOCAL app.tenant_id
-- catalog_item.facility_id still references tenants.id; the column name is unchanged.

BEGIN;

-- gen_random_uuid() is provided natively by PostgreSQL 13+ (pgcrypto is not required).
-- medveris_migrator does not have database CREATE privilege on medveris_staging,
-- so installing pgcrypto here would fail with SQLSTATE 42501.

DO $$ BEGIN
  CREATE TYPE catalog_scope AS ENUM ('GLOBAL','FACILITY');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE catalog_type AS ENUM ('MEDICINE','SERVICE','SUPPLY');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------- versions ----------
CREATE TABLE IF NOT EXISTS catalog_version (
  id           serial PRIMARY KEY,
  version      text UNIQUE NOT NULL,
  released_at  timestamptz NOT NULL DEFAULT now(),
  notes        text,
  is_current   boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX IF NOT EXISTS one_current_catalog_version ON catalog_version (is_current) WHERE is_current;

-- ---------- dropdown lists (global, read-only for tenants) ----------
CREATE TABLE IF NOT EXISTS catalog_list (
  list_name  text NOT NULL,
  value      text NOT NULL,
  sort_order int  NOT NULL DEFAULT 0,
  is_active  boolean NOT NULL DEFAULT true,
  PRIMARY KEY (list_name, value)
);

-- ---------- catalog items (medicines, services, supplies) ----------
CREATE TABLE IF NOT EXISTS catalog_item (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope            catalog_scope NOT NULL,
  facility_id      uuid REFERENCES tenants(id) ON DELETE CASCADE,
  item_type        catalog_type  NOT NULL,
  item_code        text NOT NULL,                 -- MED-0001 / SRV-0001 / SUP-0001 (same code in clones)
  name             text NOT NULL,                 -- generic name | service | supply item
  category         text,                          -- therapeutic class | department/category | supply category
  dosage_form      text,
  strength         text,
  route            text,
  dispensing_unit  text,                          -- smallest billable unit (services: charge unit)
  pack_presentation text,
  min_level        text,                          -- HC II ... National Referral
  ven              text CHECK (ven IN ('V','E','N')),
  legal_status     text,
  controlled       boolean NOT NULL DEFAULT false,
  storage          text,
  dispensing_info  text,                          -- adult dose / counselling / cautions; services: notes
  pricing_basis    text NOT NULL DEFAULT 'Market' CHECK (pricing_basis IN ('Market','Free (GoU/donor)')),
  unit_cost        numeric(14,0),
  markup_pct       numeric(6,4),
  selling_price    numeric(14,0) NOT NULL DEFAULT 0,   -- UGX
  price_override   boolean NOT NULL DEFAULT false,
  nda_status       text NOT NULL DEFAULT 'Unverified - match to NDA register',
  needs_pricing    boolean NOT NULL DEFAULT false,
  is_active        boolean NOT NULL DEFAULT true,
  catalog_version_id int REFERENCES catalog_version(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scope_facility_ck CHECK ((scope='GLOBAL' AND facility_id IS NULL) OR (scope='FACILITY' AND facility_id IS NOT NULL)),
  CONSTRAINT free_is_zero_ck   CHECK (pricing_basis <> 'Free (GoU/donor)' OR selling_price = 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS catalog_item_global_uq   ON catalog_item (item_code) WHERE scope='GLOBAL';
CREATE UNIQUE INDEX IF NOT EXISTS catalog_item_facility_uq ON catalog_item (facility_id, item_code) WHERE scope='FACILITY';
CREATE INDEX IF NOT EXISTS catalog_item_name_idx ON catalog_item (lower(name));
CREATE INDEX IF NOT EXISTS catalog_item_type_idx ON catalog_item (item_type, is_active);

CREATE TABLE IF NOT EXISTS catalog_brand (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  catalog_item_id uuid NOT NULL REFERENCES catalog_item(id) ON DELETE CASCADE,
  brand_name      text NOT NULL,
  manufacturer    text,
  nda_reg_no      text,
  nda_status      text NOT NULL DEFAULT 'Unverified - match to NDA register',
  UNIQUE (catalog_item_id, brand_name)
);
CREATE INDEX IF NOT EXISTS catalog_brand_name_idx ON catalog_brand (lower(brand_name));

-- facility adoption state + clone audit
CREATE TABLE IF NOT EXISTS facility_catalog_state (
  facility_id   uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  source_version_id int REFERENCES catalog_version(id),
  cloned_at     timestamptz,
  published_at  timestamptz,                      -- null = still using global fallback prices for billing
  published_by  uuid
);
CREATE TABLE IF NOT EXISTS catalog_clone_log (
  id bigserial PRIMARY KEY,
  facility_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  version_id int REFERENCES catalog_version(id),
  items_copied int, brands_copied int,
  levels text[], types catalog_type[],
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- row-level security: everyone reads GLOBAL; tenants write only their own rows ----------
ALTER TABLE catalog_item  ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_brand ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_list  ENABLE ROW LEVEL SECURITY;
ALTER TABLE facility_catalog_state ENABLE ROW LEVEL SECURITY;

-- Reuse the platform's existing tenant context helper if present; define a catalog-specific one otherwise.
CREATE OR REPLACE FUNCTION app.current_tenant() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

DROP POLICY IF EXISTS item_read   ON catalog_item;
DROP POLICY IF EXISTS item_write  ON catalog_item;
CREATE POLICY item_read  ON catalog_item FOR SELECT
  USING (scope='GLOBAL' OR facility_id = app.current_tenant());
CREATE POLICY item_write ON catalog_item FOR ALL
  USING (scope='FACILITY' AND facility_id = app.current_tenant())
  WITH CHECK (scope='FACILITY' AND facility_id = app.current_tenant());

DROP POLICY IF EXISTS brand_read  ON catalog_brand;
DROP POLICY IF EXISTS brand_write ON catalog_brand;
CREATE POLICY brand_read ON catalog_brand FOR SELECT
  USING (EXISTS (SELECT 1 FROM catalog_item i
                  WHERE i.id = catalog_brand.catalog_item_id
                    AND (i.scope='GLOBAL' OR i.facility_id = app.current_tenant())));
CREATE POLICY brand_write ON catalog_brand FOR ALL
  USING (EXISTS (SELECT 1 FROM catalog_item i
                  WHERE i.id = catalog_brand.catalog_item_id
                    AND i.scope='FACILITY' AND i.facility_id = app.current_tenant()))
  WITH CHECK (EXISTS (SELECT 1 FROM catalog_item i
                  WHERE i.id = catalog_brand.catalog_item_id
                    AND i.scope='FACILITY' AND i.facility_id = app.current_tenant()));

DROP POLICY IF EXISTS list_read ON catalog_list;
CREATE POLICY list_read ON catalog_list FOR SELECT USING (true);          -- no write policy => tenants cannot modify lists

DROP POLICY IF EXISTS state_rw ON facility_catalog_state;
CREATE POLICY state_rw ON facility_catalog_state FOR ALL
  USING (facility_id = app.current_tenant())
  WITH CHECK (facility_id = app.current_tenant());

-- ---------- effective catalog: facility copy wins, otherwise GLOBAL fallback ----------
CREATE OR REPLACE VIEW v_effective_catalog AS
SELECT * FROM (
  SELECT DISTINCT ON (item_code) *
  FROM catalog_item
  WHERE scope='GLOBAL' OR facility_id = app.current_tenant()        -- RLS enforces this too
  ORDER BY item_code, (scope='FACILITY') DESC
) x
WHERE is_active;

-- ---------- clone function (copy-on-write seed for a facility) ----------
CREATE OR REPLACE FUNCTION clone_global_catalog(
  p_facility uuid,
  p_levels   text[]         DEFAULT NULL,   -- e.g. {'HC II','HC III'}; null = all levels
  p_types    catalog_type[] DEFAULT NULL    -- null = all types
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_ver int; n_items int; n_brands int;
BEGIN
  SELECT id INTO v_ver FROM catalog_version WHERE is_current;

  WITH ins AS (
    INSERT INTO catalog_item (scope, facility_id, item_type, item_code, name, category, dosage_form, strength, route,
        dispensing_unit, pack_presentation, min_level, ven, legal_status, controlled, storage, dispensing_info,
        pricing_basis, unit_cost, markup_pct, selling_price, price_override, nda_status, needs_pricing, is_active, catalog_version_id)
    SELECT 'FACILITY', p_facility, item_type, item_code, name, category, dosage_form, strength, route,
        dispensing_unit, pack_presentation, min_level, ven, legal_status, controlled, storage, dispensing_info,
        pricing_basis, unit_cost, markup_pct, selling_price, false, nda_status, needs_pricing, is_active, v_ver
    FROM catalog_item g
    WHERE g.scope='GLOBAL' AND g.is_active
      AND (p_levels IS NULL OR g.min_level = ANY(p_levels))
      AND (p_types  IS NULL OR g.item_type = ANY(p_types))
    ON CONFLICT (facility_id, item_code) WHERE scope='FACILITY' DO NOTHING
    RETURNING id, item_code
  ), br AS (
    INSERT INTO catalog_brand (catalog_item_id, brand_name, manufacturer, nda_reg_no, nda_status)
    SELECT ins.id, b.brand_name, b.manufacturer, b.nda_reg_no, b.nda_status
    FROM ins
    JOIN catalog_item g ON g.scope='GLOBAL' AND g.item_code = ins.item_code
    JOIN catalog_brand b ON b.catalog_item_id = g.id
    ON CONFLICT DO NOTHING
    RETURNING 1
  )
  SELECT (SELECT count(*) FROM ins), (SELECT count(*) FROM br) INTO n_items, n_brands;

  INSERT INTO facility_catalog_state (facility_id, source_version_id, cloned_at)
    VALUES (p_facility, v_ver, now())
    ON CONFLICT (facility_id) DO UPDATE SET source_version_id = excluded.source_version_id,
                                         cloned_at = excluded.cloned_at;

  INSERT INTO catalog_clone_log (facility_id, version_id, items_copied, brands_copied, levels, types)
    VALUES (p_facility, v_ver, n_items, n_brands, p_levels, p_types);
END $$;

-- ---------- every new facility starts with the full global list ----------
CREATE OR REPLACE FUNCTION trg_new_facility_catalog() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM clone_global_catalog(NEW.id);      -- remove/replace if signup wizard lets users choose a subset
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS facility_catalog_on_insert ON tenants;
CREATE TRIGGER facility_catalog_on_insert AFTER INSERT ON tenants
  FOR EACH ROW EXECUTE FUNCTION trg_new_facility_catalog();

-- ---------- backfill: give EXISTING facilities the catalog too ----------
-- Uncomment after the loader has populated GLOBAL rows:
-- SELECT clone_global_catalog(id) FROM tenants t
--  WHERE NOT EXISTS (SELECT 1 FROM facility_catalog_state s WHERE s.facility_id = t.id);

-- ---------- grants ----------
GRANT SELECT ON catalog_version, catalog_list, catalog_clone_log TO medveris_runtime, medveris_jobs;
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_item, catalog_brand, facility_catalog_state TO medveris_runtime;
GRANT SELECT ON v_effective_catalog TO medveris_runtime;

COMMIT;

-- ---------- reverse (down migration) ----------
-- Run only when reverting M147 on a database where no FACILITY catalog rows are needed.
-- It does NOT drop facility_catalog_state rows; drop those first if you want a clean revert.
-- BEGIN;
-- NOTE: any FACILITY catalog rows or facility_catalog_state rows must be removed by hand before
-- this down migration is safe; the rest is straight DROP.
-- DROP TRIGGER IF EXISTS facility_catalog_on_insert ON tenants;
-- DROP FUNCTION IF EXISTS trg_new_facility_catalog();
-- DROP FUNCTION IF EXISTS clone_global_catalog(uuid, text[], catalog_type[]);
-- DROP VIEW IF EXISTS v_effective_catalog;
-- DROP POLICY IF EXISTS item_read ON catalog_item;
-- DROP POLICY IF EXISTS item_write ON catalog_item;
-- DROP POLICY IF EXISTS brand_read ON catalog_brand;
-- DROP POLICY IF EXISTS brand_write ON catalog_brand;
-- DROP POLICY IF EXISTS list_read ON catalog_list;
-- DROP POLICY IF EXISTS state_rw ON facility_catalog_state;
-- ALTER TABLE catalog_item DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE catalog_brand DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE catalog_list DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE facility_catalog_state DISABLE ROW LEVEL SECURITY;
-- DROP TABLE IF EXISTS catalog_clone_log;
-- DROP TABLE IF EXISTS facility_catalog_state;
-- DROP TABLE IF EXISTS catalog_brand;
-- DROP TABLE IF EXISTS catalog_item;
-- DROP TABLE IF EXISTS catalog_list;
-- DROP TABLE IF EXISTS catalog_version;
-- DROP TYPE IF EXISTS catalog_type;
-- DROP TYPE IF EXISTS catalog_scope;
-- COMMIT;

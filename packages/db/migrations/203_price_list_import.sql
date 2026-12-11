-- 203: bulk price-list import, pricing class and list lineage.
--
-- 1. price_list_prices.pricing_class separates indicative reference prices (published guidance,
--    unpriced rows, anything still to be verified) from prices approved for billing. Existing rows
--    keep today's behaviour ('approved_operational'). Publishing a list approves only operational
--    lines, so reference lines are never billable; the effective-price view and the POS read
--    approved operational lines only.
-- 2. price_list_prices.source_item_code / source_price_list_id record where a line came from (the
--    code as written in an imported file, or the list it was copied or adopted from).
-- 3. price_lists.supersedes_price_list_id links a new version to the list it replaces.
-- 4. price_list_import_batches / price_list_import_rows hold an import: rows arrive in chunks,
--    are validated and matched, then committed in one transaction into a DRAFT list. Both tables
--    are tenant-scoped under FORCE row-level security, writable by facility_admin and finance only.
--
-- Additive only: no existing row is changed, nothing is dropped.

ALTER TABLE price_list_prices
  ADD COLUMN IF NOT EXISTS pricing_class text NOT NULL DEFAULT 'approved_operational',
  ADD COLUMN IF NOT EXISTS source_item_code varchar(80),
  ADD COLUMN IF NOT EXISTS source_price_list_id uuid REFERENCES price_lists(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS unit_of_measure varchar(50),
  ADD COLUMN IF NOT EXISTS subcategory varchar(100);

DO $$ BEGIN
  ALTER TABLE price_list_prices ADD CONSTRAINT price_list_prices_pricing_class_chk
    CHECK (pricing_class IN ('indicative_reference', 'approved_operational'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS price_list_prices_source_code_idx
  ON price_list_prices (price_list_id, upper(source_item_code)) WHERE source_item_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS price_list_prices_list_code_idx
  ON price_list_prices (price_list_id, upper(master_price_code)) WHERE master_price_code IS NOT NULL;

ALTER TABLE price_lists
  ADD COLUMN IF NOT EXISTS supersedes_price_list_id uuid REFERENCES price_lists(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS price_list_import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  mode text NOT NULL CHECK (mode IN ('create', 'add_missing', 'update_matching', 'new_version')),
  status text NOT NULL DEFAULT 'uploading'
    CHECK (status IN ('uploading', 'validated', 'committed', 'failed', 'cancelled')),
  target_price_list_id uuid REFERENCES price_lists(id) ON DELETE SET NULL,
  result_price_list_id uuid REFERENCES price_lists(id) ON DELETE SET NULL,
  list_code varchar(50),
  list_name varchar(255),
  effective_from date NOT NULL,
  currency varchar(3) NOT NULL DEFAULT 'UGX',
  pricing_class text NOT NULL DEFAULT 'approved_operational'
    CHECK (pricing_class IN ('indicative_reference', 'approved_operational')),
  file_name varchar(255),
  sheet_name varchar(120),
  source_label varchar(255),
  expected_rows integer NOT NULL CHECK (expected_rows BETWEEN 1 AND 20000),
  received_rows integer NOT NULL DEFAULT 0,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key varchar(120) NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  validated_at timestamptz,
  committed_by uuid,
  committed_at timestamptz,
  UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS price_list_import_batches_tenant_idx
  ON price_list_import_batches (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS price_list_import_rows (
  batch_id uuid NOT NULL REFERENCES price_list_import_batches(id) ON DELETE CASCADE,
  row_number integer NOT NULL CHECK (row_number > 0),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  data jsonb NOT NULL,
  outcome text CHECK (outcome IN ('new', 'update', 'unchanged', 'duplicate', 'invalid', 'skip')),
  matched_price_id uuid,
  message text,
  PRIMARY KEY (batch_id, row_number)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['price_list_import_batches', 'price_list_import_rows'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant', t);
    EXECUTE format($p$CREATE POLICY %I ON %I
      USING (tenant_id = app.current_tenant() AND tenant_id IN (
        SELECT m.tenant_id FROM memberships m
         WHERE m.user_id = app.current_user() AND m.status = 'active'
           AND m.roles && ARRAY['facility_admin'::text, 'finance'::text]))
      WITH CHECK (tenant_id = app.current_tenant() AND tenant_id IN (
        SELECT m.tenant_id FROM memberships m
         WHERE m.user_id = app.current_user() AND m.status = 'active'
           AND m.roles && ARRAY['facility_admin'::text, 'finance'::text]))$p$, t || '_tenant', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON price_list_import_batches TO medveris_runtime;
GRANT SELECT, INSERT, UPDATE ON price_list_import_rows TO medveris_runtime;

-- Billing reads approved operational lines only: a reference price never prices a charge.
CREATE OR REPLACE VIEW v_effective_catalog_price AS
SELECT e.id,
       e.scope,
       e.facility_id,
       e.item_type,
       e.item_code,
       e.name,
       e.category,
       e.dosage_form,
       e.strength,
       e.route,
       e.dispensing_unit,
       e.pack_presentation,
       e.min_level,
       e.ven,
       e.controlled,
       e.pricing_basis,
       e.nda_status,
       e.is_active,
       e.effective_from,
       e.effective_to,
       g.selling_price                              AS global_price,
       COALESCE(pl.price, e.selling_price)          AS effective_price,
       CASE WHEN pl.price IS NOT NULL THEN 'price_list'
            WHEN e.scope = 'FACILITY' THEN 'facility'
            ELSE 'global' END                       AS price_source,
       (pl.price IS NULL AND e.scope = 'GLOBAL' AND e.needs_pricing) AS needs_pricing,
       e.updated_at
  FROM v_effective_catalog e
  LEFT JOIN catalog_item g
         ON g.scope = 'GLOBAL' AND g.item_code = e.item_code
  LEFT JOIN LATERAL (
        SELECT plp.price
          FROM price_list_prices plp
          JOIN price_lists l ON l.id = plp.price_list_id
         WHERE l.facility_id = app.current_tenant()
           AND upper(l.status) = 'PUBLISHED'
           AND l.active
           AND plp.is_active
           AND plp.approval_status = 'approved'
           AND plp.pricing_class = 'approved_operational'
           AND plp.currency = 'UGX'
           AND plp.master_price_code = e.item_code
           AND plp.effective_from <= current_date
           AND (plp.effective_to IS NULL OR plp.effective_to >= current_date)
         ORDER BY l.effective_from DESC, plp.effective_from DESC
         LIMIT 1
       ) pl ON true
 WHERE e.scope = 'GLOBAL' OR e.facility_id = app.current_tenant();

GRANT SELECT ON v_effective_catalog_price TO medveris_runtime;

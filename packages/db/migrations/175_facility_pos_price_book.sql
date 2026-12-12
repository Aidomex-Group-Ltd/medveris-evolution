-- Migration 175: facility POS product and service price book.
--
-- The global catalogue (`catalog_item`, `master_prices`) stays the source of standard item
-- identity and regulatory reference data. It is NOT a facility's selling-price source: a
-- facility's own approved prices live here, one row per tenant, and only these rows may be used
-- for POS billing.
--
-- Design decisions:
--  * `facility_price_book_items` is tenant-scoped and references the global catalogue item it was
--    mapped from (`catalog_item_id`, `source_item_code`) for traceability. The global row is never
--    updated by a facility.
--  * `selling_price` is nullable on purpose. An item may be mapped with no price; it cannot be
--    sold until an authorised person enters an approved price.
--  * Costs and prices are kept as three separate values: `unit_acquisition_cost`,
--    `market_reference_price`, `selling_price`. Only the last is billed.
--  * `track_stock = false` for services: a POS sale never posts a stock movement for them.
--  * POS sales are immutable evidence (`pos_sale_lines` cannot be updated or deleted).
--
-- Forward plan: new tables only; no existing table or row is rewritten.
-- Rollback: packages/db/rollbacks/175_facility_pos_price_book_rollback.sql (see bottom).

BEGIN;

-- ---------------------------------------------------------------- categories

CREATE TABLE IF NOT EXISTS price_book_categories (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name        text NOT NULL,
  sort_order  integer NOT NULL DEFAULT 100,
  is_active   boolean NOT NULL DEFAULT true,
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

CREATE INDEX IF NOT EXISTS price_book_categories_tenant_idx
  ON price_book_categories (tenant_id, sort_order, name);

-- ---------------------------------------------------------------- price book items

CREATE TABLE IF NOT EXISTS facility_price_book_items (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sku                      text NOT NULL,
  name                     text NOT NULL,
  generic_name             text,
  brand_name               text,
  category                 text NOT NULL,
  subcategory              text,
  strength                 text,
  dosage_form              text,
  specification            text,
  dispensing_unit          text,
  pack_size                text,
  saleable_units_per_pack  numeric(18,4),
  unit_acquisition_cost    numeric(18,4),
  market_reference_price   numeric(18,4),
  selling_price            numeric(18,4),
  currency                 text NOT NULL DEFAULT 'UGX' CHECK (currency ~ '^[A-Z]{3}$'),
  tax_rate                 numeric(5,2) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0 AND tax_rate <= 100),
  track_stock              boolean NOT NULL DEFAULT false,
  inventory_item_id        uuid REFERENCES inventory_items(id) ON DELETE SET NULL,
  stock_location_id        uuid REFERENCES inventory_locations(id) ON DELETE SET NULL,
  opening_stock            numeric(18,4) NOT NULL DEFAULT 0,
  stock_received           numeric(18,4) NOT NULL DEFAULT 0,
  quantity_sold            numeric(18,4) NOT NULL DEFAULT 0 CHECK (quantity_sold >= 0),
  reorder_level            numeric(18,4),
  status                   text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','inactive')),
  review_status            text NOT NULL DEFAULT 'needs-review' CHECK (review_status IN ('needs-review','ready')),
  review_flags             text[] NOT NULL DEFAULT '{}',
  source_scope             text,
  source_item_code         text,
  catalog_item_id          uuid REFERENCES catalog_item(id) ON DELETE SET NULL,
  effective_from           date NOT NULL DEFAULT current_date,
  effective_to             date,
  approved_by              uuid REFERENCES users(id),
  approved_at              timestamptz,
  created_by               uuid NOT NULL REFERENCES users(id),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_by               uuid REFERENCES users(id),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, sku),
  CHECK (unit_acquisition_cost IS NULL OR unit_acquisition_cost >= 0),
  CHECK (market_reference_price IS NULL OR market_reference_price >= 0),
  CHECK (selling_price IS NULL OR selling_price >= 0),
  CHECK (saleable_units_per_pack IS NULL OR saleable_units_per_pack > 0),
  CHECK (reorder_level IS NULL OR reorder_level >= 0),
  CHECK (effective_to IS NULL OR effective_from <= effective_to),
  CHECK (track_stock = false OR inventory_item_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS facility_price_book_tenant_idx
  ON facility_price_book_items (tenant_id, status, category, name);
CREATE INDEX IF NOT EXISTS facility_price_book_catalog_idx
  ON facility_price_book_items (tenant_id, catalog_item_id) WHERE catalog_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS facility_price_book_sellable_idx
  ON facility_price_book_items (tenant_id, category, name)
  WHERE status = 'active' AND selling_price IS NOT NULL;
CREATE INDEX IF NOT EXISTS facility_price_book_name_search_idx
  ON facility_price_book_items (tenant_id, lower(name));

CREATE OR REPLACE FUNCTION price_book_touch_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trigger_price_book_updated_at ON facility_price_book_items;
CREATE TRIGGER trigger_price_book_updated_at
  BEFORE UPDATE ON facility_price_book_items
  FOR EACH ROW EXECUTE FUNCTION price_book_touch_updated_at();

-- ---------------------------------------------------------------- price history

CREATE TABLE IF NOT EXISTS facility_price_book_price_history (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id               uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  item_id                 uuid NOT NULL REFERENCES facility_price_book_items(id) ON DELETE CASCADE,
  previous_price          numeric(18,4),
  new_price               numeric(18,4),
  previous_cost           numeric(18,4),
  new_cost                numeric(18,4),
  previous_reference      numeric(18,4),
  new_reference           numeric(18,4),
  currency                text NOT NULL DEFAULT 'UGX',
  changed_by              uuid,
  changed_at              timestamptz NOT NULL DEFAULT now(),
  effective_from          date,
  reason                  text
);

CREATE INDEX IF NOT EXISTS facility_price_book_history_item_idx
  ON facility_price_book_price_history (tenant_id, item_id, changed_at DESC);

CREATE OR REPLACE FUNCTION facility_price_book_record_history()
RETURNS TRIGGER AS $$
DECLARE
  v_changed_by uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
BEGIN
  IF NEW.selling_price IS DISTINCT FROM OLD.selling_price
     OR NEW.unit_acquisition_cost IS DISTINCT FROM OLD.unit_acquisition_cost
     OR NEW.market_reference_price IS DISTINCT FROM OLD.market_reference_price THEN
    INSERT INTO facility_price_book_price_history (
      tenant_id, item_id, previous_price, new_price, previous_cost, new_cost,
      previous_reference, new_reference, currency, changed_by, effective_from
    ) VALUES (
      NEW.tenant_id, NEW.id, OLD.selling_price, NEW.selling_price,
      OLD.unit_acquisition_cost, NEW.unit_acquisition_cost,
      OLD.market_reference_price, NEW.market_reference_price,
      NEW.currency, v_changed_by, NEW.effective_from
    );
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trigger_price_book_history ON facility_price_book_items;
CREATE TRIGGER trigger_price_book_history
  AFTER UPDATE OF selling_price, unit_acquisition_cost, market_reference_price
  ON facility_price_book_items
  FOR EACH ROW EXECUTE FUNCTION facility_price_book_record_history();

-- ---------------------------------------------------------------- POS sales

CREATE TABLE IF NOT EXISTS pos_sales (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  receipt_number   text NOT NULL,
  patient_id       uuid REFERENCES patients(id),
  encounter_id     uuid REFERENCES encounters(id),
  cashier_id       uuid NOT NULL REFERENCES users(id),
  currency         text NOT NULL DEFAULT 'UGX' CHECK (currency ~ '^[A-Z]{3}$'),
  subtotal         numeric(18,4) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  discount         numeric(18,4) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  tax              numeric(18,4) NOT NULL DEFAULT 0 CHECK (tax >= 0),
  total            numeric(18,4) NOT NULL DEFAULT 0 CHECK (total >= 0),
  amount_paid      numeric(18,4) NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),
  balance_due      numeric(18,4) NOT NULL DEFAULT 0 CHECK (balance_due >= 0),
  payment_method   text NOT NULL CHECK (payment_method IN ('cash','mobile-money','bank-transfer','card','credit')),
  payment_reference text,
  status           text NOT NULL DEFAULT 'completed' CHECK (status IN ('completed','voided')),
  idempotency_key  text,
  voided_by        uuid REFERENCES users(id),
  voided_at        timestamptz,
  void_reason      text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, receipt_number),
  CHECK (status <> 'voided' OR (voided_by IS NOT NULL AND voided_at IS NOT NULL AND void_reason IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS pos_sales_idempotency
  ON pos_sales (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS pos_sales_tenant_created_idx
  ON pos_sales (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS pos_sales_patient_idx
  ON pos_sales (tenant_id, patient_id, created_at DESC) WHERE patient_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS pos_sale_lines (
  id                  uuid PRIMARY KEY,
  tenant_id           uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sale_id             uuid NOT NULL REFERENCES pos_sales(id) ON DELETE CASCADE,
  price_book_item_id  uuid NOT NULL REFERENCES facility_price_book_items(id),
  inventory_item_id   uuid REFERENCES inventory_items(id),
  description         text NOT NULL,
  quantity            numeric(18,4) NOT NULL CHECK (quantity > 0),
  unit_price          numeric(18,4) NOT NULL CHECK (unit_price >= 0),
  discount            numeric(18,4) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  tax                 numeric(18,4) NOT NULL DEFAULT 0 CHECK (tax >= 0),
  line_total          numeric(18,4) NOT NULL CHECK (line_total >= 0),
  stock_deducted      boolean NOT NULL DEFAULT false,
  stock_movement_id   uuid REFERENCES inventory_movements(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sale_id, price_book_item_id)
);

CREATE INDEX IF NOT EXISTS pos_sale_lines_sale_idx ON pos_sale_lines (sale_id);
CREATE INDEX IF NOT EXISTS pos_sale_lines_item_idx ON pos_sale_lines (tenant_id, price_book_item_id, created_at DESC);

-- ---------------------------------------------------------------- RLS

ALTER TABLE price_book_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE price_book_categories FORCE ROW LEVEL SECURITY;
ALTER TABLE facility_price_book_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE facility_price_book_items FORCE ROW LEVEL SECURITY;
ALTER TABLE facility_price_book_price_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE facility_price_book_price_history FORCE ROW LEVEL SECURITY;
ALTER TABLE pos_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_sales FORCE ROW LEVEL SECURITY;
ALTER TABLE pos_sale_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_sale_lines FORCE ROW LEVEL SECURITY;

-- Migrator bypass: FORCE RLS applies to the migration role too. Without this, the default
-- category seed below (and any later data migration) would be refused by the tenant policy.
DROP POLICY IF EXISTS price_book_migrator_manage ON price_book_categories;
CREATE POLICY price_book_migrator_manage ON price_book_categories
  FOR ALL USING (current_user = 'medveris_migrator') WITH CHECK (current_user = 'medveris_migrator');
DROP POLICY IF EXISTS price_book_items_migrator_manage ON facility_price_book_items;
CREATE POLICY price_book_items_migrator_manage ON facility_price_book_items
  FOR ALL USING (current_user = 'medveris_migrator') WITH CHECK (current_user = 'medveris_migrator');
DROP POLICY IF EXISTS price_book_history_migrator_manage ON facility_price_book_price_history;
CREATE POLICY price_book_history_migrator_manage ON facility_price_book_price_history
  FOR ALL USING (current_user = 'medveris_migrator') WITH CHECK (current_user = 'medveris_migrator');
DROP POLICY IF EXISTS pos_sales_migrator_manage ON pos_sales;
CREATE POLICY pos_sales_migrator_manage ON pos_sales
  FOR ALL USING (current_user = 'medveris_migrator') WITH CHECK (current_user = 'medveris_migrator');
DROP POLICY IF EXISTS pos_sale_lines_migrator_manage ON pos_sale_lines;
CREATE POLICY pos_sale_lines_migrator_manage ON pos_sale_lines
  FOR ALL USING (current_user = 'medveris_migrator') WITH CHECK (current_user = 'medveris_migrator');

DROP POLICY IF EXISTS price_book_categories_read ON price_book_categories;
CREATE POLICY price_book_categories_read ON price_book_categories
  FOR SELECT USING (tenant_id = app.current_tenant() AND app.actor_kind() = 'staff');
DROP POLICY IF EXISTS price_book_categories_write ON price_book_categories;
CREATE POLICY price_book_categories_write ON price_book_categories
  FOR ALL
  USING (tenant_id = app.current_tenant() AND app.has_any_role(ARRAY[
    'facility_admin','finance','facility_finance_manager','owner','global_system_administrator'
  ]))
  WITH CHECK (tenant_id = app.current_tenant() AND app.has_any_role(ARRAY[
    'facility_admin','finance','facility_finance_manager','owner','global_system_administrator'
  ]));

DROP POLICY IF EXISTS price_book_items_read ON facility_price_book_items;
CREATE POLICY price_book_items_read ON facility_price_book_items
  FOR SELECT USING (tenant_id = app.current_tenant() AND app.actor_kind() = 'staff');
DROP POLICY IF EXISTS price_book_items_write ON facility_price_book_items;
CREATE POLICY price_book_items_write ON facility_price_book_items
  FOR ALL
  USING (tenant_id = app.current_tenant() AND app.has_any_role(ARRAY[
    'facility_admin','finance','facility_finance_manager','owner','global_system_administrator'
  ]))
  WITH CHECK (tenant_id = app.current_tenant() AND app.has_any_role(ARRAY[
    'facility_admin','finance','facility_finance_manager','owner','global_system_administrator'
  ]));

DROP POLICY IF EXISTS price_book_history_read ON facility_price_book_price_history;
CREATE POLICY price_book_history_read ON facility_price_book_price_history
  FOR SELECT USING (tenant_id = app.current_tenant() AND app.actor_kind() = 'staff');
-- The change-history trigger inserts as the calling (price-writer) role.
DROP POLICY IF EXISTS price_book_history_insert ON facility_price_book_price_history;
CREATE POLICY price_book_history_insert ON facility_price_book_price_history
  FOR INSERT WITH CHECK (
    tenant_id = app.current_tenant()
    AND app.has_any_role(ARRAY['facility_admin','finance','facility_finance_manager','owner','global_system_administrator'])
  );

-- Till roles, matching the API's POS_SELL_ROLES. The role list is explicit rather than
-- app.is_inventory_staff(): a billing officer or owner may sell without being inventory staff.
DROP POLICY IF EXISTS pos_sales_read ON pos_sales;
CREATE POLICY pos_sales_read ON pos_sales
  FOR SELECT USING (
    tenant_id = app.current_tenant()
    AND app.has_any_role(ARRAY['facility_admin','finance','facility_finance_manager','pharmacist','owner','billing_officer','auditor'])
  );
DROP POLICY IF EXISTS pos_sales_write ON pos_sales;
CREATE POLICY pos_sales_write ON pos_sales
  FOR ALL
  USING (
    tenant_id = app.current_tenant()
    AND app.has_any_role(ARRAY['facility_admin','finance','facility_finance_manager','pharmacist','owner','billing_officer'])
  )
  WITH CHECK (
    tenant_id = app.current_tenant()
    AND app.has_any_role(ARRAY['facility_admin','finance','facility_finance_manager','pharmacist','owner','billing_officer'])
  );

DROP POLICY IF EXISTS pos_sale_lines_read ON pos_sale_lines;
CREATE POLICY pos_sale_lines_read ON pos_sale_lines
  FOR SELECT USING (
    tenant_id = app.current_tenant()
    AND app.has_any_role(ARRAY['facility_admin','finance','facility_finance_manager','pharmacist','owner','billing_officer','auditor'])
  );
DROP POLICY IF EXISTS pos_sale_lines_insert ON pos_sale_lines;
CREATE POLICY pos_sale_lines_insert ON pos_sale_lines
  FOR INSERT WITH CHECK (
    tenant_id = app.current_tenant()
    AND app.has_any_role(ARRAY['facility_admin','finance','facility_finance_manager','pharmacist','owner','billing_officer'])
    AND sale_id IN (SELECT s.id FROM pos_sales s WHERE s.tenant_id = app.current_tenant())
  );

-- ---------------------------------------------------------------- grants

GRANT SELECT, INSERT, UPDATE ON price_book_categories TO medveris_runtime;
GRANT SELECT, INSERT, UPDATE ON facility_price_book_items TO medveris_runtime;
GRANT SELECT, INSERT ON facility_price_book_price_history TO medveris_runtime;
GRANT SELECT, INSERT, UPDATE ON pos_sales TO medveris_runtime;
GRANT SELECT, INSERT ON pos_sale_lines TO medveris_runtime;

-- Sale lines and the price history are evidence: they may not be edited or deleted.
REVOKE UPDATE, DELETE ON pos_sale_lines FROM medveris_runtime;
REVOKE UPDATE, DELETE ON facility_price_book_price_history FROM medveris_runtime;

-- ---------------------------------------------------------------- default categories

INSERT INTO price_book_categories (tenant_id, name, sort_order)
SELECT t.id, c.name, c.sort_order
  FROM tenants t
  CROSS JOIN (VALUES
    ('Medicines', 10),
    ('Medical Consumables', 20),
    ('Laboratory Tests', 30),
    ('Laboratory Supplies', 40),
    ('Radiology and Imaging', 50),
    ('Consultations', 60),
    ('Clinical Procedures', 70),
    ('Surgical Procedures', 80),
    ('Pharmacy Services', 90),
    ('General Hospital Supplies', 100),
    ('Admissions and Bed Charges', 110),
    ('Other Facility Services', 120)
  ) AS c(name, sort_order)
ON CONFLICT (tenant_id, name) DO NOTHING;

COMMENT ON TABLE facility_price_book_items IS
  'A facility''s own product and service price book. The only approved POS billing price source; the global catalogue is identity/reference data.';
COMMENT ON COLUMN facility_price_book_items.selling_price IS
  'Facility approved selling price. NULL means the item is not priced and cannot be sold.';
COMMENT ON COLUMN facility_price_book_items.market_reference_price IS
  'Reference price only. Never billed.';
COMMENT ON COLUMN facility_price_book_items.unit_acquisition_cost IS
  'Cost per saleable unit, derived from supplier pack cost and the verified saleable units per pack.';
COMMENT ON TABLE pos_sales IS 'Completed point-of-sale transactions, patient-linked where applicable.';

COMMIT;

-- ---------------------------------------------------------------- down migration
-- BEGIN;
-- DROP TABLE IF EXISTS pos_sale_lines;
-- DROP TABLE IF EXISTS pos_sales;
-- DROP TABLE IF EXISTS facility_price_book_price_history;
-- DROP FUNCTION IF EXISTS facility_price_book_record_history();
-- DROP TABLE IF EXISTS facility_price_book_items;
-- DROP FUNCTION IF EXISTS price_book_touch_updated_at();
-- DROP TABLE IF EXISTS price_book_categories;
-- COMMIT;

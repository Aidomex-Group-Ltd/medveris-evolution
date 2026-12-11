-- Drugshop point of sale (owner-approved 2026-12-11; see docs/drugshop-pos/ASSESSMENT.md).
--
-- Additive only. Nothing is renamed or deleted, and no existing sale, line, allocation, invoice or
-- payment row changes. 196 (catalogue security and fallback) and 197 (global seed data) belong to
-- the price-list work, which this migration does not depend on.
--
--   1. inventory_items.catalogue_code: the link from a stock item to its price-catalogue code, so a
--      sale can be priced from the global catalogue or a published facility price list.
--   2. Price snapshot on every sale and sale line: the price list (or basis) chosen, the list price,
--      where it came from, and any authorized override with its reason.
--   3. Payment evidence on the sale: cash tendered, change, and the operator who confirmed an
--      electronic payment. A completed sale cannot reuse an electronic payment reference.
--   4. Partial returns against the original sale, kept separately from the sale they reverse.

BEGIN;

-- 1. Stock item -> catalogue code ------------------------------------------------------------
ALTER TABLE inventory_items
  ADD COLUMN IF NOT EXISTS catalogue_code text
    CHECK (catalogue_code IS NULL OR length(catalogue_code) BETWEEN 1 AND 50);
CREATE INDEX IF NOT EXISTS inventory_items_catalogue_code_idx
  ON inventory_items(tenant_id, catalogue_code) WHERE catalogue_code IS NOT NULL;

-- 2. Price snapshot ---------------------------------------------------------------------------
-- price_basis says which price source the operator chose for the whole sale; price_list_id is set
-- when that source was a published facility price list.
ALTER TABLE pharmacy_sales
  ADD COLUMN IF NOT EXISTS price_basis text
    CHECK (price_basis IS NULL OR price_basis IN ('item','global','list')),
  ADD COLUMN IF NOT EXISTS price_list_id uuid REFERENCES price_lists(id),
  ADD COLUMN IF NOT EXISTS price_list_name text,
  ADD CONSTRAINT pharmacy_sales_price_list_basis
    CHECK (price_list_id IS NULL OR price_basis = 'list');

ALTER TABLE pharmacy_sale_lines
  ADD COLUMN IF NOT EXISTS price_source text
    CHECK (price_source IS NULL OR price_source IN ('item','global','facility','list','override')),
  ADD COLUMN IF NOT EXISTS price_list_id uuid REFERENCES price_lists(id),
  ADD COLUMN IF NOT EXISTS list_unit_price numeric(18,4) CHECK (list_unit_price IS NULL OR list_unit_price >= 0),
  ADD COLUMN IF NOT EXISTS catalogue_code text,
  ADD COLUMN IF NOT EXISTS price_override_reason text,
  ADD COLUMN IF NOT EXISTS price_override_by uuid REFERENCES users(id),
  ADD CONSTRAINT pharmacy_sale_lines_override_reason
    CHECK (price_source IS DISTINCT FROM 'override' OR (price_override_reason IS NOT NULL AND price_override_by IS NOT NULL));

-- 3. Payment evidence -------------------------------------------------------------------------
ALTER TABLE pharmacy_sales
  ADD COLUMN IF NOT EXISTS amount_tendered numeric(18,4) CHECK (amount_tendered IS NULL OR amount_tendered >= 0),
  ADD COLUMN IF NOT EXISTS change_given numeric(18,4) CHECK (change_given IS NULL OR change_given >= 0),
  ADD COLUMN IF NOT EXISTS payment_confirmed_by uuid REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS payment_confirmed_at timestamptz;

-- An electronic payment reference proves one payment only. Voided sales release their reference.
-- If historical data already holds duplicates this index fails and the migration rolls back:
-- resolve them before applying.
CREATE UNIQUE INDEX IF NOT EXISTS pharmacy_sales_payment_reference_unique
  ON pharmacy_sales(tenant_id, payment_method, lower(btrim(payment_reference)))
  WHERE status = 'completed' AND payment_method IN ('mobile-money','bank-transfer','card')
    AND payment_reference IS NOT NULL AND btrim(payment_reference) <> '';

CREATE INDEX IF NOT EXISTS pharmacy_sales_cashier_idx ON pharmacy_sales(tenant_id, cashier_id, created_at DESC);
CREATE INDEX IF NOT EXISTS pharmacy_sales_location_idx ON pharmacy_sales(tenant_id, location_id, created_at DESC);

-- 4. Returns ----------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pharmacy_sale_returns (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sale_id uuid NOT NULL REFERENCES pharmacy_sales(id),
  return_number text NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) >= 5),
  refund_method text NOT NULL CHECK (refund_method IN ('cash','mobile-money','bank-transfer','card','manual','none')),
  refund_reference text,
  refund_amount numeric(18,4) NOT NULL DEFAULT 0 CHECK (refund_amount >= 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  payment_refund_id uuid,
  idempotency_key text,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, return_number)
);
CREATE UNIQUE INDEX IF NOT EXISTS pharmacy_sale_returns_idempotency
  ON pharmacy_sale_returns(tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS pharmacy_sale_returns_sale_idx ON pharmacy_sale_returns(tenant_id, sale_id);
CREATE INDEX IF NOT EXISTS pharmacy_sale_returns_created_idx ON pharmacy_sale_returns(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS pharmacy_sale_return_lines (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  return_id uuid NOT NULL REFERENCES pharmacy_sale_returns(id) ON DELETE CASCADE,
  sale_line_id uuid NOT NULL REFERENCES pharmacy_sale_lines(id),
  allocation_id uuid NOT NULL REFERENCES pharmacy_sale_allocations(id),
  lot_id uuid REFERENCES inventory_lots(id),
  quantity numeric(18,4) NOT NULL CHECK (quantity > 0),
  condition text NOT NULL CHECK (condition IN ('resaleable','damaged','expired')),
  restocked boolean NOT NULL,
  refund_amount numeric(18,4) NOT NULL DEFAULT 0 CHECK (refund_amount >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT restocked OR condition = 'resaleable')
);
CREATE INDEX IF NOT EXISTS pharmacy_sale_return_lines_return_idx ON pharmacy_sale_return_lines(return_id);
CREATE INDEX IF NOT EXISTS pharmacy_sale_return_lines_allocation_idx ON pharmacy_sale_return_lines(tenant_id, allocation_id);

DO $$
DECLARE
  t text;
  tables text[] := ARRAY['pharmacy_sale_returns','pharmacy_sale_return_lines'];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app.current_tenant() AND app.is_inventory_staff()) WITH CHECK (tenant_id = app.current_tenant() AND app.is_inventory_staff())', t || '_tenant', t);
  END LOOP;
END $$;

-- Returns are append-only: a return is never edited or deleted.
GRANT SELECT, INSERT ON pharmacy_sale_returns, pharmacy_sale_return_lines TO medveris_runtime;

COMMIT;

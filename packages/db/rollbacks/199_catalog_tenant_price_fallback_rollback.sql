-- Rollback for migration 199. Restores 152's write policies and clone-on-insert trigger.
-- FACILITY catalog rows written after 199 are kept; they remain valid under the old policies.
BEGIN;

DROP VIEW IF EXISTS v_effective_catalog_price;

DROP POLICY IF EXISTS item_insert ON catalog_item;
DROP POLICY IF EXISTS item_update ON catalog_item;
DROP POLICY IF EXISTS item_delete ON catalog_item;
CREATE POLICY item_write ON catalog_item FOR ALL
  USING (scope='FACILITY' AND facility_id = app.current_tenant())
  WITH CHECK (scope='FACILITY' AND facility_id = app.current_tenant());

DROP POLICY IF EXISTS brand_insert ON catalog_brand;
DROP POLICY IF EXISTS brand_update ON catalog_brand;
DROP POLICY IF EXISTS brand_delete ON catalog_brand;
CREATE POLICY brand_write ON catalog_brand FOR ALL
  USING (EXISTS (SELECT 1 FROM catalog_item i WHERE i.id = catalog_brand.catalog_item_id
                   AND i.scope='FACILITY' AND i.facility_id = app.current_tenant()))
  WITH CHECK (EXISTS (SELECT 1 FROM catalog_item i WHERE i.id = catalog_brand.catalog_item_id
                        AND i.scope='FACILITY' AND i.facility_id = app.current_tenant()));

DROP FUNCTION IF EXISTS app.can_maintain_tenant_prices(uuid);

CREATE OR REPLACE FUNCTION trg_new_facility_catalog() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM clone_global_catalog(NEW.id);
  RETURN NEW;
END $$;
CREATE TRIGGER facility_catalog_on_insert AFTER INSERT ON tenants
  FOR EACH ROW EXECUTE FUNCTION trg_new_facility_catalog();

COMMIT;

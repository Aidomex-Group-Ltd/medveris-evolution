-- Migration 196: global catalogue as every tenant's price fallback, with tenant-only overrides.
--
-- A. Stop copying the global catalogue into each new tenant. Migration 152 cloned every GLOBAL
--    catalog_item into FACILITY rows on tenant insert, which froze a tenant's copy at sign-up (later
--    global corrections never reached it) and multiplied the table by the tenant count. Tenants now read
--    GLOBAL rows through v_effective_catalog and only hold rows they have actually re-priced.
--    clone_global_catalog() stays for an explicit, opt-in adoption.
-- B. Tighten writes. 152's item_write/brand_write let any session whose app.tenant_id matched write
--    that tenant's rows. Writes now also need an active facility_admin or finance membership of the
--    tenant, the same rule migration 121 applies to price_lists. GLOBAL rows stay unwritable by tenants.
-- C. v_effective_catalog_price: one row per item code for the calling tenant with the price it charges
--    and where that price came from: its published price list ('price_list'), its own catalogue
--    override ('facility') or the global default ('global').
--
-- Forward plan: trigger drop, policy replacement and one view; no table or data changes.
-- Rollback: packages/db/rollbacks/196_catalog_tenant_price_fallback_rollback.sql

BEGIN;

-- ============================================================================
-- A. No catalogue copy on tenant creation
-- ============================================================================

DROP TRIGGER IF EXISTS facility_catalog_on_insert ON tenants;
DROP FUNCTION IF EXISTS trg_new_facility_catalog();

-- ============================================================================
-- B. Tenant writes need a price-maintaining membership
-- ============================================================================

CREATE OR REPLACE FUNCTION app.can_maintain_tenant_prices(p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT p_tenant IS NOT NULL
     AND p_tenant = app.current_tenant()
     AND EXISTS (
       SELECT 1 FROM memberships m
        WHERE m.tenant_id = p_tenant
          AND m.user_id = app.current_user()
          AND m.status = 'active'
          AND m.roles && ARRAY['facility_admin'::text, 'finance'::text]
     )
$$;

COMMENT ON FUNCTION app.can_maintain_tenant_prices(uuid) IS
  'True when the session acts for this tenant and holds an active facility_admin or finance membership of it.';

DROP POLICY IF EXISTS item_write ON catalog_item;
DROP POLICY IF EXISTS item_insert ON catalog_item;
DROP POLICY IF EXISTS item_update ON catalog_item;
DROP POLICY IF EXISTS item_delete ON catalog_item;
CREATE POLICY item_insert ON catalog_item FOR INSERT
  WITH CHECK (scope = 'FACILITY' AND app.can_maintain_tenant_prices(facility_id));
CREATE POLICY item_update ON catalog_item FOR UPDATE
  USING (scope = 'FACILITY' AND app.can_maintain_tenant_prices(facility_id))
  WITH CHECK (scope = 'FACILITY' AND app.can_maintain_tenant_prices(facility_id));
CREATE POLICY item_delete ON catalog_item FOR DELETE
  USING (scope = 'FACILITY' AND app.can_maintain_tenant_prices(facility_id));

DROP POLICY IF EXISTS brand_write ON catalog_brand;
DROP POLICY IF EXISTS brand_insert ON catalog_brand;
DROP POLICY IF EXISTS brand_update ON catalog_brand;
DROP POLICY IF EXISTS brand_delete ON catalog_brand;
CREATE POLICY brand_insert ON catalog_brand FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM catalog_item i WHERE i.id = catalog_brand.catalog_item_id
                        AND i.scope = 'FACILITY' AND app.can_maintain_tenant_prices(i.facility_id)));
CREATE POLICY brand_update ON catalog_brand FOR UPDATE
  USING (EXISTS (SELECT 1 FROM catalog_item i WHERE i.id = catalog_brand.catalog_item_id
                   AND i.scope = 'FACILITY' AND app.can_maintain_tenant_prices(i.facility_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM catalog_item i WHERE i.id = catalog_brand.catalog_item_id
                        AND i.scope = 'FACILITY' AND app.can_maintain_tenant_prices(i.facility_id)));
CREATE POLICY brand_delete ON catalog_brand FOR DELETE
  USING (EXISTS (SELECT 1 FROM catalog_item i WHERE i.id = catalog_brand.catalog_item_id
                   AND i.scope = 'FACILITY' AND app.can_maintain_tenant_prices(i.facility_id)));

-- ============================================================================
-- C. Effective price per tenant
-- ============================================================================

-- PostgreSQL 14 views run their tables' RLS as the view owner, so this view filters by the calling
-- tenant explicitly as well; it never returns another tenant's FACILITY rows or price lists.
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
           AND plp.currency = 'UGX'
           AND plp.master_price_code = e.item_code
           AND plp.effective_from <= current_date
           AND (plp.effective_to IS NULL OR plp.effective_to >= current_date)
         ORDER BY l.effective_from DESC, plp.effective_from DESC
         LIMIT 1
       ) pl ON true
 WHERE e.scope = 'GLOBAL' OR e.facility_id = app.current_tenant();

GRANT SELECT ON v_effective_catalog_price TO medveris_runtime;

COMMENT ON VIEW v_effective_catalog_price IS
  'Catalogue items with the price the calling tenant charges: published price list, else tenant override, else global default.';

COMMIT;

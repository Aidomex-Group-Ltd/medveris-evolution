-- Rollback for 203. Restores the 199 view (published list lines regardless of approval or class),
-- drops the import tables and the added columns. Import history is lost; price lists created by
-- imports stay, as ordinary lists.

BEGIN;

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

DROP TABLE IF EXISTS price_list_import_rows;
DROP TABLE IF EXISTS price_list_import_batches;
ALTER TABLE price_lists DROP COLUMN IF EXISTS supersedes_price_list_id;
DROP INDEX IF EXISTS price_list_prices_source_code_idx;
DROP INDEX IF EXISTS price_list_prices_list_code_idx;
ALTER TABLE price_list_prices DROP CONSTRAINT IF EXISTS price_list_prices_pricing_class_chk;
ALTER TABLE price_list_prices
  DROP COLUMN IF EXISTS pricing_class,
  DROP COLUMN IF EXISTS source_item_code,
  DROP COLUMN IF EXISTS source_price_list_id,
  DROP COLUMN IF EXISTS unit_of_measure,
  DROP COLUMN IF EXISTS subcategory;

COMMIT;

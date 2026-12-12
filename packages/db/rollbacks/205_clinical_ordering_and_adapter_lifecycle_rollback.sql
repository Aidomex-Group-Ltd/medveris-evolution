BEGIN;

DROP TABLE IF EXISTS public.integration_adapter_state;

DROP INDEX IF EXISTS public.care_recommendations_tenant_department_status_idx;

ALTER TABLE public.care_recommendations
  DROP CONSTRAINT IF EXISTS care_recommendations_price_snapshot_complete,
  DROP CONSTRAINT IF EXISTS care_recommendations_price_source_values,
  DROP CONSTRAINT IF EXISTS care_recommendations_ordered_price_status_values,
  DROP CONSTRAINT IF EXISTS care_recommendations_ordered_currency_format,
  DROP CONSTRAINT IF EXISTS care_recommendations_ordered_price_nonnegative;

ALTER TABLE public.care_recommendations
  DROP COLUMN IF EXISTS catalogue_mapped_by,
  DROP COLUMN IF EXISTS catalogue_mapped_at,
  DROP COLUMN IF EXISTS catalogue_mapping_required,
  DROP COLUMN IF EXISTS price_source,
  DROP COLUMN IF EXISTS ordered_price_status,
  DROP COLUMN IF EXISTS ordered_currency,
  DROP COLUMN IF EXISTS ordered_unit_price;

COMMIT;

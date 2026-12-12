-- Migration 205: facility-priced clinical ordering and adapter lifecycle state.
--
-- Numbering: 204 is the highest applied migration on origin/master (2026-12-11). Never reuse a number.
-- Rollback: packages/db/rollbacks/205_clinical_ordering_and_adapter_lifecycle_rollback.sql
--
-- Additive and backward compatible:
--   * care_recommendations gains the facility price snapshot taken when a clinician orders an item.
--     Existing rows keep NULL and continue to resolve their price from service_catalog at bill time.
--   * A free-text request can be marked as needing catalogue mapping. Nothing is inferred, guessed or
--     back-filled: only new requests receive the new defaults.
--   * integration_adapter_state is a platform-level operator override (local disable). It never turns an
--     unconfigured adapter on; it can only stop a configured one, so the environment flag stays the
--     authority for what is requested.

BEGIN;

-- ---------------------------------------------------------------- recommendation price snapshot

ALTER TABLE public.care_recommendations
  ADD COLUMN IF NOT EXISTS ordered_unit_price numeric(18,4),
  ADD COLUMN IF NOT EXISTS ordered_currency text,
  ADD COLUMN IF NOT EXISTS ordered_price_status text,
  ADD COLUMN IF NOT EXISTS price_source text,
  ADD COLUMN IF NOT EXISTS catalogue_mapping_required boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS catalogue_mapped_at timestamptz,
  ADD COLUMN IF NOT EXISTS catalogue_mapped_by uuid REFERENCES users(id);

ALTER TABLE public.care_recommendations
  ADD CONSTRAINT care_recommendations_ordered_price_nonnegative
    CHECK (ordered_unit_price IS NULL OR ordered_unit_price >= 0),
  ADD CONSTRAINT care_recommendations_ordered_currency_format
    CHECK (ordered_currency IS NULL OR ordered_currency ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT care_recommendations_ordered_price_status_values
    CHECK (ordered_price_status IS NULL OR ordered_price_status IN ('approved', 'test')),
  ADD CONSTRAINT care_recommendations_price_source_values
    CHECK (price_source IS NULL OR price_source IN ('facility-price-list', 'global-catalogue', 'unpriced', 'free')),
  -- A snapshot is all or nothing: a price without a currency, or a currency without a price, cannot be billed.
  ADD CONSTRAINT care_recommendations_price_snapshot_complete
    CHECK ((ordered_unit_price IS NULL AND ordered_currency IS NULL)
        OR (ordered_unit_price IS NOT NULL AND ordered_currency IS NOT NULL));

COMMENT ON COLUMN public.care_recommendations.ordered_unit_price IS
  'Facility-approved selling price captured when the request was created. Billing uses this snapshot, never a later price.';
COMMENT ON COLUMN public.care_recommendations.catalogue_mapping_required IS
  'True for a free-text request that has no catalogue item yet; it cannot be billed until mapped to a priced item.';

-- Department order search: active, priced, approved items per department.
CREATE INDEX IF NOT EXISTS care_recommendations_tenant_department_status_idx
  ON public.care_recommendations (tenant_id, target_department, status, created_at DESC);

-- ---------------------------------------------------------------- adapter lifecycle overrides

CREATE TABLE IF NOT EXISTS public.integration_adapter_state (
  integration_id  text PRIMARY KEY CHECK (integration_id ~ '^[a-zA-Z]{2,40}$'),
  enabled         boolean NOT NULL DEFAULT true,
  reason          text,
  updated_by      uuid REFERENCES users(id),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (enabled OR (reason IS NOT NULL AND length(reason) >= 5))
);

ALTER TABLE public.integration_adapter_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integration_adapter_state FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS integration_adapter_state_read ON public.integration_adapter_state;
CREATE POLICY integration_adapter_state_read ON public.integration_adapter_state
  FOR SELECT TO medveris_runtime USING (true);

DROP POLICY IF EXISTS integration_adapter_state_write ON public.integration_adapter_state;
CREATE POLICY integration_adapter_state_write ON public.integration_adapter_state
  FOR ALL TO medveris_runtime
  USING (current_setting('app.platform_role', true) = 'platform_operator')
  WITH CHECK (current_setting('app.platform_role', true) = 'platform_operator');

GRANT SELECT, INSERT, UPDATE ON public.integration_adapter_state TO medveris_runtime;

COMMENT ON TABLE public.integration_adapter_state IS
  'Platform operator local disable for an integration. It cannot turn an unconfigured adapter on; the environment flag and configured endpoint remain the authority.';

COMMIT;

-- Currency and local-pricing controls for subscription checkout.
--
-- The subscription price stays denominated in USD (subscription_plans.monthly_price_minor). This
-- migration adds the pieces needed to collect it reliably in a local payment currency:
--
--   1. subscription_pricing_settings: one platform row controlling automatic USD->local conversion
--      and how long a cached exchange rate stays usable.
--   2. subscription_plan_local_prices: administrator-configured local prices per plan, billing
--      interval and currency. They never overwrite the plan's USD price.
--   3. subscription_fx_failures: redacted records of failed rate resolutions so operators can see
--      what is failing without reading application logs.
--   4. subscription_checkouts gains plan_id and pricing_source so each payment keeps the exact
--      pricing decision that produced its amount.
--
-- Additive and backward compatible: existing checkouts keep their stored amounts and receive a
-- neutral pricing_source; no historical row is rewritten.

BEGIN;

CREATE TABLE subscription_pricing_settings (
  id text PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
  automatic_conversion_enabled boolean NOT NULL DEFAULT true,
  cache_validity_hours integer NOT NULL DEFAULT 24 CHECK (cache_validity_hours BETWEEN 1 AND 720),
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  note text
);
INSERT INTO subscription_pricing_settings (id) VALUES ('default') ON CONFLICT (id) DO NOTHING;

ALTER TABLE subscription_pricing_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_pricing_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY subscription_pricing_settings_read ON subscription_pricing_settings FOR SELECT USING (
  app.actor_kind() IN ('staff','system') OR app.is_platform_operator()
);
CREATE POLICY subscription_pricing_settings_write ON subscription_pricing_settings FOR INSERT WITH CHECK (
  app.is_platform_operator() OR app.actor_kind() = 'system'
);
CREATE POLICY subscription_pricing_settings_update ON subscription_pricing_settings FOR UPDATE
  USING (app.is_platform_operator() OR app.actor_kind() = 'system')
  WITH CHECK (app.is_platform_operator() OR app.actor_kind() = 'system');
GRANT SELECT, INSERT, UPDATE ON subscription_pricing_settings TO medveris_runtime;

CREATE TABLE subscription_plan_local_prices (
  id uuid PRIMARY KEY,
  plan_id uuid NOT NULL REFERENCES subscription_plans(id),
  billing_interval text NOT NULL CHECK (billing_interval IN ('daily','weekly','monthly','quarterly','annually')),
  base_currency text NOT NULL DEFAULT 'USD' CHECK (base_currency ~ '^[A-Z]{3}$'),
  base_price_minor bigint NOT NULL CHECK (base_price_minor >= 0),
  currency text NOT NULL DEFAULT 'UGX' CHECK (currency ~ '^[A-Z]{3}$'),
  local_price_minor bigint NOT NULL CHECK (local_price_minor > 0),
  pricing_source text NOT NULL DEFAULT 'manual' CHECK (pricing_source IN ('manual','automatic')),
  fx_rate numeric(18, 8) CHECK (fx_rate IS NULL OR fx_rate > 0),
  fx_timestamp timestamptz,
  effective_from timestamptz NOT NULL DEFAULT now(),
  effective_to timestamptz,
  active boolean NOT NULL DEFAULT true,
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to > effective_from)
);
-- Only one live administrator price for a plan, interval and currency.
CREATE UNIQUE INDEX subscription_plan_local_prices_one_active
  ON subscription_plan_local_prices(plan_id, billing_interval, currency) WHERE active;
CREATE INDEX subscription_plan_local_prices_plan_idx
  ON subscription_plan_local_prices(plan_id, billing_interval, currency, effective_from DESC);

ALTER TABLE subscription_plan_local_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_plan_local_prices FORCE ROW LEVEL SECURITY;
CREATE POLICY subscription_plan_local_prices_read ON subscription_plan_local_prices FOR SELECT USING (
  app.actor_kind() IN ('staff','system','registration') OR app.is_platform_operator()
);
CREATE POLICY subscription_plan_local_prices_write ON subscription_plan_local_prices FOR INSERT WITH CHECK (
  app.is_platform_operator() OR app.actor_kind() = 'system'
);
CREATE POLICY subscription_plan_local_prices_update ON subscription_plan_local_prices FOR UPDATE
  USING (app.is_platform_operator() OR app.actor_kind() = 'system')
  WITH CHECK (app.is_platform_operator() OR app.actor_kind() = 'system');
GRANT SELECT, INSERT, UPDATE ON subscription_plan_local_prices TO medveris_runtime;

CREATE TABLE subscription_fx_failures (
  id uuid PRIMARY KEY,
  base text NOT NULL,
  quote text NOT NULL,
  outcome text NOT NULL,
  reason text NOT NULL,
  provider text,
  correlation_id text,
  billing_account_id uuid,
  plan_id uuid REFERENCES subscription_plans(id),
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX subscription_fx_failures_recent_idx ON subscription_fx_failures(occurred_at DESC);

ALTER TABLE subscription_fx_failures ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_fx_failures FORCE ROW LEVEL SECURITY;
CREATE POLICY subscription_fx_failures_read ON subscription_fx_failures FOR SELECT USING (
  app.is_platform_operator() OR app.actor_kind() = 'system'
);
CREATE POLICY subscription_fx_failures_write ON subscription_fx_failures FOR INSERT WITH CHECK (
  app.actor_kind() = 'system'
);
GRANT SELECT, INSERT ON subscription_fx_failures TO medveris_runtime;

-- Operators must be able to enter the break-glass manual rate through the admin API. The cache
-- itself stays system-write-only: it is shared pricing state, not tenant data.
DROP POLICY subscription_fx_manual_rates_write ON subscription_fx_manual_rates;
DROP POLICY subscription_fx_manual_rates_update ON subscription_fx_manual_rates;
CREATE POLICY subscription_fx_manual_rates_write ON subscription_fx_manual_rates FOR INSERT WITH CHECK (
  app.is_platform_operator() OR app.actor_kind() = 'system'
);
CREATE POLICY subscription_fx_manual_rates_update ON subscription_fx_manual_rates FOR UPDATE
  USING (app.is_platform_operator() OR app.actor_kind() = 'system')
  WITH CHECK (app.is_platform_operator() OR app.actor_kind() = 'system');

ALTER TABLE subscription_checkouts ADD COLUMN plan_id uuid REFERENCES subscription_plans(id);
ALTER TABLE subscription_checkouts ADD COLUMN pricing_source text NOT NULL DEFAULT 'automatic';
ALTER TABLE subscription_checkouts DROP CONSTRAINT IF EXISTS subscription_checkouts_status_check;
ALTER TABLE subscription_checkouts ADD CONSTRAINT subscription_checkouts_status_check
  CHECK (status IN ('pending','succeeded','failed','cancelled','indeterminate','expired','refunded'));

COMMIT;

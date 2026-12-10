-- The published package price is a fixed monthly amount in whole Uganda shillings, independent of the
-- plan's internal USD reference and of administrator-configured local prices. Keeping it on the plan
-- row means the catalogue price cannot be deactivated or lost the way a promotional local price can.
--
-- Resolution order when a customer pays for a package:
--   1. an active administrator-configured local price for the chosen interval and currency;
--   2. this published fixed UGX price (daily/weekly periods are derived from the monthly amount);
--   3. automatic USD->UGX conversion of the plan's internal reference price.
--
-- Additive and non-destructive: existing local prices and subscriptions are unchanged.

BEGIN;

ALTER TABLE subscription_plans
  ADD COLUMN monthly_price_ugx bigint CHECK (monthly_price_ugx IS NULL OR monthly_price_ugx >= 0);

ALTER TABLE subscription_plans NO FORCE ROW LEVEL SECURITY;

UPDATE subscription_plans SET monthly_price_ugx = 20000 WHERE code = 'basic';
UPDATE subscription_plans SET monthly_price_ugx = 50000 WHERE code = 'standard';
UPDATE subscription_plans SET monthly_price_ugx = 100000 WHERE code = 'advanced';

ALTER TABLE subscription_plans FORCE ROW LEVEL SECURITY;

-- A checkout priced from the published package price records its own pricing token.
ALTER TABLE subscription_checkouts DROP CONSTRAINT IF EXISTS subscription_checkouts_fx_rounding_check;
ALTER TABLE subscription_checkouts ADD CONSTRAINT subscription_checkouts_fx_rounding_check
  CHECK (
    fx_rounding = 'ceil-whole-shilling'
    OR fx_rounding = 'plan-local-price'
    OR fx_rounding = 'plan-published-price'
    OR fx_rounding ~ '^(up|nearest)-(1|100|1000)$'
  );

COMMIT;

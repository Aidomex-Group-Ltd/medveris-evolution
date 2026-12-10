-- Medveris UGX-only commercial pricing (2026).
--
-- The canonical catalogue in `packages/domain/src/packages.ts` is the single source of package
-- definitions and prices:
--   Medveris Lite     UGX 20,000 per month, 4 active accounts
--   Medveris Standard UGX 50,000 per month, 10 active accounts
--   Medveris Pro      UGX 100,000 per month, 30 active accounts
--
-- `subscription_plans.monthly_price_ugx` may persist that catalogue for operational queries, but it
-- must never become a competing pricing authority. This migration:
--   * brings every existing row for the three codes to the canonical price, and
--   * deactivates administrator local prices for those codes, and
--   * adds a constraint that makes a divergent or missing package price impossible.
--
-- Additive and non-destructive: historical invoices, invoice lines, payments, consents, refunds and
-- the legacy USD reference columns are untouched. No subscription, patient or clinical record changes.

BEGIN;

ALTER TABLE subscription_plans NO FORCE ROW LEVEL SECURITY;
ALTER TABLE subscription_plan_local_prices NO FORCE ROW LEVEL SECURITY;

-- 1. Every stored row for a commercial package carries the catalogue price.
UPDATE subscription_plans
   SET monthly_price_ugx = CASE code
         WHEN 'basic' THEN 20000
         WHEN 'standard' THEN 50000
         WHEN 'advanced' THEN 100000
       END
 WHERE code IN ('basic', 'standard', 'advanced')
   AND monthly_price_ugx IS DISTINCT FROM CASE code
         WHEN 'basic' THEN 20000
         WHEN 'standard' THEN 50000
         WHEN 'advanced' THEN 100000
       END;

-- 2. A local price may not override a published package. Historical local-price rows are retained
--    (deactivated, not deleted) so their audit trail remains readable.
UPDATE subscription_plan_local_prices l
   SET active = false, updated_at = now()
  FROM subscription_plans p
 WHERE l.plan_id = p.id
   AND p.code IN ('basic', 'standard', 'advanced')
   AND l.active = true;

ALTER TABLE subscription_plan_local_prices FORCE ROW LEVEL SECURITY;

-- 3. The database refuses a package row whose published price differs from the catalogue.
ALTER TABLE subscription_plans ADD CONSTRAINT subscription_plans_canonical_ugx_price
  CHECK (
    code NOT IN ('basic', 'standard', 'advanced')
    OR monthly_price_ugx = CASE code
         WHEN 'basic' THEN 20000
         WHEN 'standard' THEN 50000
         WHEN 'advanced' THEN 100000
       END
  );

ALTER TABLE subscription_plans FORCE ROW LEVEL SECURITY;

COMMIT;

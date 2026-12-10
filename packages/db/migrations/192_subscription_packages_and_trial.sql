-- Medveris package restructuring (2026).
--
-- Three commercial packages replace the previous Basic/Standard/Professional catalogue:
--   Medveris Lite     UGX 20,000 per month, 4 staff accounts
--   Medveris Standard UGX 50,000 per month, 10 staff accounts
--   Medveris Pro      UGX 100,000 per month, 30 staff accounts
--
-- Internal plan codes stay `basic`, `standard` and `advanced` so existing subscriptions, invoices,
-- consents and events keep their references. The published UGX price is registered as the plan's
-- monthly local price, the mechanism the platform already uses to collect fixed shilling amounts;
-- the plan's USD price remains the internal billing reference. The free trial grows from seven to
-- fourteen days and every legacy seven-day trial is extended in place.
--
-- Nothing is deleted: existing subscriptions, patient and clinical records, and paid histories are
-- untouched. Existing trials are extended, not restarted, and every change is recorded as a
-- subscription event and a customer notification. The former Enterprise draft is retired so exactly
-- three commercial packages remain.

BEGIN;

-- Old trial-length constraints are replaced after existing rows have been brought to fourteen days.
DO $$
DECLARE constraint_row record;
BEGIN
  FOR constraint_row IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'subscriptions'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%7 days%'
  LOOP
    EXECUTE format('ALTER TABLE subscriptions DROP CONSTRAINT %I', constraint_row.conname);
  END LOOP;
  FOR constraint_row IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'subscription_plans'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%trial_days = 7%'
  LOOP
    EXECUTE format('ALTER TABLE subscription_plans DROP CONSTRAINT %I', constraint_row.conname);
  END LOOP;
END $$;

-- Controlled catalogue and data changes run without forced row-level security for this transaction
-- only, following the pattern used by migration 035 for its one-time backfills.
ALTER TABLE subscription_plans NO FORCE ROW LEVEL SECURITY;
ALTER TABLE plan_resource_rules NO FORCE ROW LEVEL SECURITY;
ALTER TABLE subscription_plan_local_prices NO FORCE ROW LEVEL SECURITY;
ALTER TABLE subscriptions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE subscription_events NO FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_notifications NO FORCE ROW LEVEL SECURITY;
ALTER TABLE subscription_plans DISABLE TRIGGER subscription_plans_guard;
ALTER TABLE plan_resource_rules DISABLE TRIGGER plan_resource_rules_guard;

-- ---------------------------------------------------------------- catalogue

UPDATE subscription_plans
   SET name = 'Free trial',
       description = 'Fourteen calendar days of Medveris Lite functionality with no subscription or usage charges.',
       trial_days = 14,
       features = ARRAY['patients','clinical','pos','billing','pharmacy-basic','inventory-basic',
                        'laboratory-essential','reports-basic','units-essential']
 WHERE code = 'trial';

UPDATE subscription_plans
   SET name = 'Medveris Lite',
       description = 'Essential healthcare management for small clinics, medical centres and independent facilities. UGX 20,000 per month for up to 4 user accounts.',
       features = ARRAY['patients','clinical','pos','billing','pharmacy-basic','inventory-basic',
                        'laboratory-essential','reports-basic','units-essential']
 WHERE code = 'basic';

UPDATE subscription_plans
   SET name = 'Medveris Standard',
       description = 'Expanded clinical, departmental and financial management for growing clinics and health centres. UGX 50,000 per month for up to 10 user accounts.',
       features = ARRAY['patients','clinical','pos','billing','pharmacy-basic','inventory-basic',
                        'laboratory-essential','reports-basic','units-essential',
                        'laboratory-advanced','dental','pharmacy-advanced','inventory-advanced',
                        'finance-expanded','reports-advanced','units-configurable',
                        'access-controls-expanded','audit-expanded','advanced-diagnostics']
 WHERE code = 'standard';

UPDATE subscription_plans
   SET name = 'Medveris Pro',
       description = 'Comprehensive hospital management, dashboards and accountability features for larger facilities. UGX 100,000 per month for up to 30 user accounts.',
       features = ARRAY['patients','clinical','pos','billing','pharmacy-basic','inventory-basic',
                        'laboratory-essential','reports-basic','units-essential',
                        'laboratory-advanced','dental','pharmacy-advanced','inventory-advanced',
                        'finance-expanded','reports-advanced','units-configurable',
                        'access-controls-expanded','audit-expanded','advanced-diagnostics',
                        'management-dashboards','finance-advanced','reports-comprehensive',
                        'access-controls-advanced','audit-advanced','units-multiple',
                        'hospital-workflows','priority-support']
 WHERE code = 'advanced';

-- Exactly three commercial packages: the unused Enterprise draft is retired rather than deleted so
-- any historical reference remains valid.
UPDATE subscription_plans SET status = 'retired' WHERE code = 'enterprise' AND status = 'draft';

-- Staff-account limits are enforced server-side from plan_resource_rules (the same allowance used by
-- workspaceCapacity and the invitation flow).
UPDATE plan_resource_rules r
   SET included_quantity = limits.seats
  FROM subscription_plans p,
       (VALUES ('basic', 4), ('standard', 10), ('advanced', 30)) AS limits(code, seats)
 WHERE r.plan_id = p.id AND p.code = limits.code AND r.resource = 'users.active';

INSERT INTO plan_resource_rules (plan_id, resource, treatment, included_quantity)
SELECT p.id, 'users.active', 'included', limits.seats
  FROM subscription_plans p
  JOIN (VALUES ('basic', 4), ('standard', 10), ('advanced', 30)) AS limits(code, seats) ON p.code = limits.code
ON CONFLICT (plan_id, resource) DO NOTHING;

-- Published fixed monthly UGX prices. A local price is the collection price and never overwrites the
-- plan's internal USD reference; the checkout quotes it ahead of any exchange-rate conversion.
INSERT INTO subscription_plan_local_prices
  (id, plan_id, billing_interval, base_currency, base_price_minor, currency, local_price_minor,
   pricing_source, effective_from, active, note)
SELECT gen_random_uuid(), p.id, 'monthly', 'USD', p.monthly_price_minor, 'UGX', prices.price,
       'manual', now(), true,
       'Published Medveris package price (2026 restructuring)'
  FROM subscription_plans p
  JOIN (VALUES ('basic', 20000), ('standard', 50000), ('advanced', 100000)) AS prices(code, price)
    ON p.code = prices.code
 WHERE p.status = 'approved'
   AND NOT EXISTS (
     SELECT 1 FROM subscription_plan_local_prices l
      WHERE l.plan_id = p.id AND l.billing_interval = 'monthly' AND l.currency = 'UGX' AND l.active
   );

-- ---------------------------------------------------------------- trial policy

-- Legacy seven-day trials are extended in place. Commencement time is preserved; only the expiry
-- moves. An immutable event records the previous and new dates for accountability.
INSERT INTO subscription_events
  (id, subscription_id, billing_account_id, event, from_plan_id, to_plan_id, detail, actor_kind)
SELECT gen_random_uuid(), s.id, s.billing_account_id, 'trial-extended', s.plan_id, s.plan_id,
       jsonb_build_object(
         'previousTrialEndsAt', s.trial_ends_at,
         'trialEndsAt', s.trial_started_at + interval '14 days',
         'reason', 'Free trial increased from 7 to 14 days'
       ),
       'system'
  FROM subscriptions s
 WHERE s.status = 'trialing'
   AND s.trial_ends_at = s.trial_started_at + interval '7 days';

UPDATE subscriptions
   SET trial_ends_at = trial_started_at + interval '14 days',
       updated_at = now(),
       version = version + 1
 WHERE status = 'trialing'
   AND trial_ends_at = trial_started_at + interval '7 days';

-- A fresh fourteen-day trial applies to every eligible new trial account through provisionBillingAccount.
-- New trials are exactly fourteen days. The upper bound also admits pre-existing operator-granted or
-- in-flight shorter trials (for example a concurrent seven-day trial created before the deploy), so
-- the constraint can be added safely without rewriting customer data; no trial can exceed fourteen days.
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_trial_fourteen_days
  CHECK (trial_ends_at IS NULL OR (trial_ends_at > trial_started_at AND trial_ends_at <= trial_started_at + interval '14 days'));
ALTER TABLE subscription_plans ADD CONSTRAINT subscription_plans_trial_fourteen_days
  CHECK (code <> 'trial' OR (coalesce(monthly_price_minor, 0) = 0 AND NOT usage_overages AND trial_days = 14));

-- ---------------------------------------------------------------- accountability and customer notice

-- Every affected subscription gets an immutable event describing the mapping from the old package
-- name to the new one. No billing amounts, periods or statuses change here.
INSERT INTO subscription_events
  (id, subscription_id, billing_account_id, event, from_plan_id, to_plan_id, detail, actor_kind)
SELECT gen_random_uuid(), s.id, s.billing_account_id, 'package-catalogue-restructured', s.plan_id, s.plan_id,
       jsonb_build_object(
         'previousPlanName', CASE p.code
           WHEN 'basic' THEN 'Basic'
           WHEN 'standard' THEN 'Standard'
           WHEN 'advanced' THEN 'Professional'
           ELSE p.name END,
         'planName', p.name,
         'planCode', p.code,
         'monthlyPriceUgx', prices.price,
         'seatLimit', prices.seats,
         'reason', 'Medveris package restructuring 2026'
       ),
       'system'
  FROM subscriptions s
  JOIN subscription_plans p ON p.id = s.plan_id
  JOIN (VALUES ('basic', 20000, 4), ('standard', 50000, 10), ('advanced', 100000, 30))
    AS prices(code, price, seats) ON prices.code = p.code
 WHERE NOT EXISTS (
   SELECT 1 FROM subscription_events e
    WHERE e.subscription_id = s.id AND e.event = 'package-catalogue-restructured'
 );

-- Existing customers are told about the revised packages, prices and trial length in-app.
-- A direct insert, not app.record_billing_notification: that function belongs to medveris_exchange and
-- the hosted migrator holds no EXECUTE on it. The dedupe key keeps a re-run from notifying twice.
INSERT INTO billing_notifications (billing_account_id, kind, title, body, dedupe_key)
SELECT DISTINCT s.billing_account_id,
       'subscription-changed',
       'Revised Medveris packages and pricing',
       'Medveris now offers three packages: Medveris Lite at UGX 20,000 per month for 4 user accounts, '
         || 'Medveris Standard at UGX 50,000 per month for 10 user accounts, and Medveris Pro at '
         || 'UGX 100,000 per month for 30 user accounts. New trials last 14 days. Your current package, '
         || 'subscription and all patient and clinical records are unchanged.',
       'package-restructure-2026:' || s.billing_account_id
  FROM subscriptions s
 WHERE s.status <> 'cancelled'
ON CONFLICT (dedupe_key) DO NOTHING;

ALTER TABLE plan_resource_rules ENABLE TRIGGER plan_resource_rules_guard;
ALTER TABLE subscription_plans ENABLE TRIGGER subscription_plans_guard;
ALTER TABLE subscription_plans FORCE ROW LEVEL SECURITY;
ALTER TABLE plan_resource_rules FORCE ROW LEVEL SECURITY;
ALTER TABLE subscription_plan_local_prices FORCE ROW LEVEL SECURITY;
ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;
ALTER TABLE subscription_events FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_notifications FORCE ROW LEVEL SECURITY;

COMMIT;

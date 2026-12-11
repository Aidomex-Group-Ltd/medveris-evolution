-- Fresh fourteen-day trial for every trial account on the 2026 package catalogue (owner decision,
-- 2026-12-11).
--
-- Migration 192 lengthened the free trial from seven to fourteen days but extended only trials that
-- were still running. By the time it reached the hosted databases every seven-day trial had already
-- lapsed, so every account sat in `trial_expired` on the new catalogue and was shown "Trial ended".
-- The owner reset all trial accounts to a fresh fourteen-day trial on the new packages (Medveris Lite
-- UGX 20,000, Standard UGX 50,000, Pro UGX 100,000).
--
-- Scope: subscriptions on the free `trial` package whose status is `trialing` or `trial_expired`.
-- Paid, pending, overdue, restricted, suspended and cancelled subscriptions are not touched. The
-- new window is exactly what a new account receives (trialWindow: activation + 14 days), starting at
-- this migration's transaction time. A plan already chosen during the trial (pending_plan_id) is
-- kept, so it still starts when the new trial ends.
--
-- Nothing is deleted: usage events, invoices, receipts, consents and every patient and clinical
-- record are unchanged. Each restart is recorded as an immutable subscription event that keeps the
-- previous dates, and each account is told in-app.

BEGIN;

-- Controlled data change without forced row-level security for this transaction only, the pattern
-- of migrations 035 and 192.
ALTER TABLE subscriptions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE subscription_events NO FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_notifications NO FORCE ROW LEVEL SECURITY;

CREATE TEMPORARY TABLE trial_restart ON COMMIT DROP AS
SELECT s.id, s.billing_account_id, s.plan_id, s.status, s.trial_started_at, s.trial_ends_at
  FROM subscriptions s
  JOIN subscription_plans p ON p.id = s.plan_id
 WHERE p.code = 'trial'
   AND s.status IN ('trialing', 'trial_expired');

INSERT INTO subscription_events
  (id, subscription_id, billing_account_id, event, from_status, to_status, from_plan_id, to_plan_id, detail, actor_kind)
SELECT gen_random_uuid(), r.id, r.billing_account_id, 'trial-restarted', r.status, 'trialing', r.plan_id, r.plan_id,
       jsonb_build_object(
         'previousTrialStartedAt', r.trial_started_at,
         'previousTrialEndsAt', r.trial_ends_at,
         'trialStartedAt', now(),
         'trialEndsAt', now() + interval '14 days',
         'reason', 'Fresh 14-day trial on the 2026 Medveris packages (owner decision 2026-12-11)'
       ),
       'system'
  FROM trial_restart r;

UPDATE subscriptions s
   SET status = 'trialing',
       trial_started_at = now(),
       trial_ends_at = now() + interval '14 days',
       status_reason = 'Fresh 14-day trial on the 2026 Medveris packages',
       status_changed_at = now(),
       updated_at = now(),
       version = s.version + 1
  FROM trial_restart r
 WHERE s.id = r.id;

-- A direct insert, as in 192: app.record_billing_notification belongs to medveris_exchange and the
-- hosted migrator holds no EXECUTE on it. The dedupe key keeps a re-run from notifying twice.
INSERT INTO billing_notifications (billing_account_id, kind, title, body, dedupe_key)
SELECT DISTINCT r.billing_account_id,
       'subscription-changed',
       'Your free 14-day trial has started again',
       'Medveris has started a fresh 14-day free trial for your workspace on the new packages: '
         || 'Medveris Lite at UGX 20,000, Medveris Standard at UGX 50,000 and Medveris Pro at UGX 100,000 '
         || 'per month. Nothing is charged during the trial. Choose a package on the Subscription page at '
         || 'any time; all patient and clinical records are unchanged.',
       'trial-restart-2026-12:' || r.billing_account_id
  FROM trial_restart r
ON CONFLICT (dedupe_key) DO NOTHING;

ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;
ALTER TABLE subscription_events FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_notifications FORCE ROW LEVEL SECURITY;

COMMIT;

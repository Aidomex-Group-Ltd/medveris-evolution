-- 180: flexible subscription durations (N days, weeks, months or years).
--
-- A checkout now pays for `interval_count` intervals of `interval`, priced as the one-interval rate
-- times the count (owner decision 2026-12-06). `pricing_basis` records how the amount was produced
-- (rule, interval, count, one-interval USD and local amounts, local price id, seats) so a payment can
-- be reproduced and audited later.
--
-- Additive and backward compatible: existing rows and callers that never send a count keep
-- interval_count = 1, which is exactly the previous behaviour. The application caps counts per
-- interval (MAX_INTERVAL_COUNT in packages/domain); the check here is the outer safety bound.

alter table subscription_checkouts
  add column if not exists interval_count integer not null default 1,
  add column if not exists pricing_basis jsonb;

alter table subscription_checkouts drop constraint if exists subscription_checkouts_interval_count_check;
alter table subscription_checkouts add constraint subscription_checkouts_interval_count_check
  check (interval_count between 1 and 366);

alter table subscriptions
  add column if not exists billing_interval_count integer not null default 1;

alter table subscriptions drop constraint if exists subscriptions_billing_interval_count_check;
alter table subscriptions add constraint subscriptions_billing_interval_count_check
  check (billing_interval_count between 1 and 366);

-- A stuck mobile-money prompt now raises an in-app notice so the payer can check or cancel it.
alter table billing_notifications drop constraint if exists billing_notifications_kind_check;
alter table billing_notifications add constraint billing_notifications_kind_check check (kind in (
  'trial-reminder','trial-expired','usage-threshold','invoice-issued','payment-overdue',
  'payment-failed','payment-received','restricted','tier-recommendation','subscription-changed',
  'checkout-unresolved'
));

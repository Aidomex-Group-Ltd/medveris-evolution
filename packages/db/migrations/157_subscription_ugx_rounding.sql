-- Rounding is now operator-configurable (up/nearest at 1, 100 or 1000 UGX) and a plan-local price
-- records its own token. The original check allowed only the single whole-shilling label.
alter table subscription_checkouts drop constraint if exists subscription_checkouts_fx_rounding_check;
alter table subscription_checkouts add constraint subscription_checkouts_fx_rounding_check
  check (
    fx_rounding = 'ceil-whole-shilling'
    or fx_rounding = 'plan-local-price'
    or fx_rounding ~ '^(up|nearest)-(1|100|1000)$'
  );

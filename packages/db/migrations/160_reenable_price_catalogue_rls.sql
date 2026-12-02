-- The local dev copy drifted from the reviewed schema: migration 121 enabled and forced RLS on
-- these four tables, but the dev database had FORCE left set while ENABLE was cleared, so the
-- existing policies were bypassed. Re-assert the intended state from 121. Setting both flags is
-- idempotent, so this is safe on every environment and does not alter any applied migration.
alter table public.master_prices enable row level security;
alter table public.master_prices force row level security;
alter table public.price_history enable row level security;
alter table public.price_history force row level security;
alter table public.price_list_prices enable row level security;
alter table public.price_list_prices force row level security;
alter table public.price_lists enable row level security;
alter table public.price_lists force row level security;

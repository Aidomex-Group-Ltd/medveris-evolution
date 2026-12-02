-- The scheduled cycle flags prompts that have been unresolved for a long time. It only reads them
-- (money state still moves through the normal evidence path), so the jobs role needs read access.
grant select on subscription_checkouts to medveris_jobs;
drop policy if exists subscription_checkouts_jobs_read on subscription_checkouts;
create policy subscription_checkouts_jobs_read on subscription_checkouts
  for select to medveris_jobs using (true);

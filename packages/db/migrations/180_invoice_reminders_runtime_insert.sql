-- 180: let the runtime role record overdue invoice reminders.
--
-- POST /api/v1/finance/care-billing/run ("run billing now") executes the same code as the scheduled
-- jobs runner, but as medveris_runtime with the system actor. Migration 175 granted INSERT on
-- invoice_reminders only to medveris_jobs, so the manual run failed with "permission denied for
-- table invoice_reminders". The invoice_reminders_tenant policy already limits inserts to the
-- system actor within the current tenant, so this grant does not widen who can write reminders.
--
-- Additive only: one GRANT, nothing altered or removed.

BEGIN;

GRANT INSERT ON public.invoice_reminders TO medveris_runtime;

COMMIT;

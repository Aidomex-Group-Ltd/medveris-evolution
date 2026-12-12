-- Reverses 204. Removes the two guards and the partial index; no data was written by 204, so nothing
-- else needs restoring. Remove the 204 row from the migration ledger only if the release process
-- for this rollback says to (scripts/db-migrate.ts treats a missing ledger row as pending).

BEGIN;

DROP INDEX IF EXISTS public.encounters_tenant_patient_active_idx;

DROP TRIGGER IF EXISTS encounters_patient_link_guard ON public.encounters;
-- Owned by medveris_exchange; on hosted databases only the owner role can drop it.
SET LOCAL ROLE medveris_exchange;
DROP FUNCTION IF EXISTS app.guard_encounter_patient_link();
RESET ROLE;

DROP TRIGGER IF EXISTS encounters_state_transition_guard ON public.encounters;
DROP FUNCTION IF EXISTS app.guard_encounter_state_transition();

COMMIT;

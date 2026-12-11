-- Migration 204: database-enforced encounter lifecycle and tenant registry consistency.
--
-- Numbering: 203 is the highest migration on origin/master (2026-12-11); 202 is claimed by the open
-- PR #52. Never reuse a number. Rollback: packages/db/rollbacks/204_encounter_lifecycle_integrity_rollback.sql.
--
-- Additive and backward compatible:
--   * No existing row is read, rewritten or validated. Both guards fire only on new writes
--     (state changes; inserts and patient/tenant changes), so historical rows cannot block the migration.
--   * The allowed state graph is the application graph (packages/domain canTransitionEncounter) plus
--     the edges that existing routes already take outside it, so no current workflow is refused:
--       planned -> triaged       (POST /encounters/:id/triage accepts a planned encounter)
--       planned -> in-progress   (inpatient admission of a planned encounter)
--       triaged -> completed     (inpatient discharge of an admission whose encounter stayed triaged)
--       any open -> entered-in-error
--   * What it adds is the guarantee the application alone could not give: a completed, cancelled or
--     entered-in-error encounter stays closed, and nothing moves an encounter back to planned or arrived.
--   * No table touched here has policies that call app.is_platform_operator(), and no row is written,
--     so the hosted migrator needs no FORCE RLS lift (contrast migration 200).

BEGIN;

-- ---------------------------------------------------------------- state lifecycle

CREATE OR REPLACE FUNCTION app.guard_encounter_state_transition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.state IS NOT DISTINCT FROM OLD.state THEN
    RETURN NEW;
  END IF;
  IF NOT (
       (OLD.state = 'planned'     AND NEW.state IN ('arrived', 'triaged', 'in-progress', 'cancelled', 'entered-in-error'))
    OR (OLD.state = 'arrived'     AND NEW.state IN ('triaged', 'in-progress', 'cancelled', 'entered-in-error'))
    OR (OLD.state = 'triaged'     AND NEW.state IN ('in-progress', 'completed', 'cancelled', 'entered-in-error'))
    OR (OLD.state = 'in-progress' AND NEW.state IN ('completed', 'cancelled', 'entered-in-error'))
  ) THEN
    RAISE EXCEPTION 'encounter_state_transition_invalid'
      USING ERRCODE = '23514', DETAIL = format('%s -> %s', OLD.state, NEW.state);
  END IF;
  -- A closed encounter always records when it closed.
  IF NEW.state IN ('completed', 'cancelled', 'entered-in-error') AND NEW.closed_at IS NULL THEN
    NEW.closed_at := now();
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION app.guard_encounter_state_transition() FROM PUBLIC;

DROP TRIGGER IF EXISTS encounters_state_transition_guard ON public.encounters;
CREATE TRIGGER encounters_state_transition_guard
  BEFORE UPDATE OF state ON public.encounters
  FOR EACH ROW EXECUTE FUNCTION app.guard_encounter_state_transition();

-- ---------------------------------------------------------------- tenant registry consistency

-- An encounter may only be opened for a patient in the facility's own registry. Routes already check
-- tenant_patient_links; this repeats the rule in the database so a direct writer or a future route
-- cannot attach a visit to another facility's patient. SECURITY DEFINER, owned by medveris_exchange like
-- the migration 171 guards, so the check sees the link row whatever the caller's RLS context.
--
-- Hosted databases: medveris_migrator is a NOINHERIT member of medveris_exchange, so it may create
-- objects as that role but holds none of its privileges. The function is therefore created as its
-- owner, the trigger is created by the migrator while PUBLIC still has the default EXECUTE (creating a
-- trigger requires EXECUTE on its function), and PUBLIC's EXECUTE is then revoked as the owner, the
-- only role whose REVOKE takes effect (see migration 177).
SET LOCAL ROLE medveris_exchange;

CREATE OR REPLACE FUNCTION app.guard_encounter_patient_link()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.patient_id IS NOT DISTINCT FROM OLD.patient_id
     AND NEW.tenant_id IS NOT DISTINCT FROM OLD.tenant_id THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.tenant_patient_links l
     WHERE l.tenant_id = NEW.tenant_id AND l.patient_id = NEW.patient_id
  ) THEN
    RAISE EXCEPTION 'encounter_patient_not_linked' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

RESET ROLE;

DROP TRIGGER IF EXISTS encounters_patient_link_guard ON public.encounters;
CREATE TRIGGER encounters_patient_link_guard
  BEFORE INSERT OR UPDATE OF patient_id, tenant_id ON public.encounters
  FOR EACH ROW EXECUTE FUNCTION app.guard_encounter_patient_link();

-- A trigger fires whatever the writer's EXECUTE rights, so nobody needs to call this directly.
SET LOCAL ROLE medveris_exchange;
REVOKE ALL ON FUNCTION app.guard_encounter_patient_link() FROM PUBLIC;
RESET ROLE;

-- ---------------------------------------------------------------- indexes

-- "Is this patient in an open visit here?": patient discovery, check-in and department pickers.
CREATE INDEX IF NOT EXISTS encounters_tenant_patient_active_idx
  ON public.encounters (tenant_id, patient_id, opened_at DESC)
  WHERE state IN ('planned', 'arrived', 'triaged', 'in-progress');

COMMIT;

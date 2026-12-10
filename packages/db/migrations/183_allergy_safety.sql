-- 183: allergy safety for prescribing and dispensing, and structured triage.
--
-- Prescribing a medicine that conflicts with a recorded allergy is refused unless the prescriber
-- documents a clinical reason. The override is kept on the order so dispensing and administration
-- know the conflict was seen and accepted, and who accepted it.
--
-- Allergies gain a status so an entry recorded in error, or one that no longer applies, can be
-- inactivated with a reason instead of blocking prescribing forever. Rows are never deleted.
--
-- Additive: existing allergies become 'active' and existing orders carry no override.

BEGIN;

alter table public.allergies
  add column if not exists status text not null default 'active',
  add column if not exists status_reason text,
  add column if not exists status_changed_at timestamptz,
  add column if not exists status_changed_by uuid references public.users(id);

alter table public.allergies drop constraint if exists allergies_status_check;
alter table public.allergies add constraint allergies_status_check
  check (status in ('active', 'inactive', 'entered-in-error'));

alter table public.allergies drop constraint if exists allergies_status_reason_check;
alter table public.allergies add constraint allergies_status_reason_check
  check (status = 'active' or (status_reason is not null and length(btrim(status_reason)) >= 5 and status_changed_by is not null));

create index if not exists allergies_active_patient_idx
  on public.allergies (tenant_id, patient_id) where status = 'active' and state = 'recorded';

alter table public.medication_orders
  add column if not exists allergy_override_reason text,
  add column if not exists allergy_override_by uuid references public.users(id),
  add column if not exists allergy_override_at timestamptz,
  add column if not exists allergy_conflicts jsonb;

alter table public.medication_orders drop constraint if exists medication_orders_allergy_override_check;
alter table public.medication_orders add constraint medication_orders_allergy_override_check
  check (
    allergy_override_reason is null
    or (length(btrim(allergy_override_reason)) >= 10 and allergy_override_by is not null and allergy_override_at is not null)
  );

-- Prescriptions issued from the pharmacy point of sale carry the same override.
alter table public.pharmacy_prescriptions
  add column if not exists allergy_override_reason text,
  add column if not exists allergy_override_by uuid references public.users(id),
  add column if not exists allergy_override_at timestamptz;

alter table public.pharmacy_prescriptions drop constraint if exists pharmacy_prescriptions_allergy_override_check;
alter table public.pharmacy_prescriptions add constraint pharmacy_prescriptions_allergy_override_check
  check (
    allergy_override_reason is null
    or (length(btrim(allergy_override_reason)) >= 10 and allergy_override_by is not null and allergy_override_at is not null)
  );

-- Structured triage: vital signs as recorded, the computed BMI, and the advisory priority from the
-- danger-sign screen (four HMS levels). The triaging professional's urgency stays the decision.
alter table public.triage_records
  add column if not exists vitals jsonb,
  add column if not exists bmi numeric(5, 1),
  add column if not exists suggested_priority text,
  add column if not exists suggestion_reasons jsonb;

alter table public.triage_records drop constraint if exists triage_records_suggested_priority_check;
alter table public.triage_records add constraint triage_records_suggested_priority_check
  check (suggested_priority is null or suggested_priority in ('emergency', 'very_urgent', 'urgent', 'routine'));

-- Pharmacists and point-of-sale staff cannot read clinical allergy records under RLS (only clinicians
-- and nurses can), yet they must not dispense or sell into a recorded allergy. This SECURITY DEFINER
-- function returns only the substance names of one patient's active allergies in the caller's
-- facility: no reactions, severities, notes, authors or encounters. It is owned by
-- medveris_exchange, which already holds SELECT on allergies.
SET LOCAL ROLE medveris_exchange;

CREATE OR REPLACE FUNCTION app.patient_active_allergy_names(p_patient uuid)
RETURNS TABLE (name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT DISTINCT btrim(n.value)
    FROM public.allergies a
    CROSS JOIN LATERAL (VALUES (a.substance_coding ->> 'display'), (a.substance_coding ->> 'text')) AS n(value)
   WHERE a.patient_id = p_patient
     AND a.tenant_id = app.current_tenant()
     AND app.actor_kind() = 'staff'
     AND a.state = 'recorded'
     AND a.status = 'active'
     AND coalesce(btrim(n.value), '') <> '';
$$;

REVOKE ALL ON FUNCTION app.patient_active_allergy_names(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.patient_active_allergy_names(uuid) TO medveris_runtime;

RESET ROLE;

COMMIT;

-- Reverses 161. It removes the derived MVS numbers only; the permanent public ids, UUIDs and
-- tenant links were never replaced, so all existing records remain addressable after rollback.

BEGIN;

DROP TRIGGER IF EXISTS patients_protect_patient_number ON public.patients;
DROP FUNCTION IF EXISTS app.protect_patient_number();
DROP TRIGGER IF EXISTS patients_assign_patient_number ON public.patients;
DROP FUNCTION IF EXISTS app.assign_patient_number_on_insert();

DROP TRIGGER IF EXISTS tenants_protect_patient_prefix ON public.tenants;
DROP FUNCTION IF EXISTS app.protect_tenant_patient_prefix();
DROP TRIGGER IF EXISTS tenants_assign_patient_prefix ON public.tenants;
DROP FUNCTION IF EXISTS app.assign_tenant_patient_prefix();

DROP FUNCTION IF EXISTS app.patient_enrollment_lookup(text, text, date);
CREATE FUNCTION app.patient_enrollment_lookup(p_public_id text, p_family_name text, p_date_of_birth date)
RETURNS TABLE (
  id uuid, public_id text, merged_into uuid, survivor_id uuid, survivor_public_id text,
  survivor_given_name text, survivor_family_name text, survivor_date_of_birth text,
  survivor_sex text, survivor_identity_confidence text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p.id, p.public_id, p.merged_into,
         CASE WHEN p.merged_into IS NULL THEN p.id ELSE p.merged_into END AS survivor_id,
         COALESCE(s.public_id, p.public_id) AS survivor_public_id,
         COALESCE(s.given_name, p.given_name) AS survivor_given_name,
         COALESCE(s.family_name, p.family_name) AS survivor_family_name,
         to_char(COALESCE(s.date_of_birth, p.date_of_birth), 'YYYY-MM-DD') AS survivor_date_of_birth,
         COALESCE(s.sex, p.sex) AS survivor_sex,
         COALESCE(s.identity_confidence, p.identity_confidence) AS survivor_identity_confidence
  FROM public.patients p
  LEFT JOIN public.patients s ON s.id = p.merged_into AND s.merged_into IS NULL
  WHERE app.actor_kind() = 'staff'
    AND app.current_user() IS NOT NULL
    AND app.current_tenant() IS NOT NULL
    AND p.public_id = p_public_id
    AND lower(p.family_name) = lower(p_family_name)
    AND p.date_of_birth = p_date_of_birth
    AND (
      p.created_tenant_id = app.current_tenant()
      OR EXISTS (
        SELECT 1
        FROM public.tenant_patient_links l
        WHERE l.patient_id = p.id
          AND l.tenant_id = app.current_tenant()
      )
      OR EXISTS (
        SELECT 1
        FROM public.exchange_grants g
        WHERE g.patient_id = p.id
          AND g.recipient_tenant_id = app.current_tenant()
          AND g.revoked_at IS NULL
          AND g.starts_at <= now()
          AND g.expires_at > now()
      )
    )
    AND (p.merged_into IS NULL OR s.id IS NOT NULL)
  LIMIT 1
$$;

ALTER FUNCTION app.patient_enrollment_lookup(text, text, date) OWNER TO medveris_exchange;
REVOKE ALL ON FUNCTION app.patient_enrollment_lookup(text, text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.patient_enrollment_lookup(text, text, date) TO medveris_runtime;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'medveris_app') THEN
    GRANT EXECUTE ON FUNCTION app.patient_enrollment_lookup(text, text, date) TO medveris_app;
  END IF;
END
$$;

DROP TABLE IF EXISTS public.tenant_patient_sequences;
DROP INDEX IF EXISTS public.patients_patient_number_tenant_idx;
DROP INDEX IF EXISTS public.patients_patient_number_unique;
ALTER TABLE public.patients
  DROP CONSTRAINT IF EXISTS patients_patient_number_tenant_pair,
  DROP CONSTRAINT IF EXISTS patients_patient_number_format,
  DROP COLUMN IF EXISTS patient_number_assigned_at,
  DROP COLUMN IF EXISTS patient_number_tenant_id,
  DROP COLUMN IF EXISTS patient_number;

DROP INDEX IF EXISTS public.tenants_patient_id_prefix_unique;
ALTER TABLE public.tenants
  DROP CONSTRAINT IF EXISTS tenants_patient_id_prefix_format,
  DROP COLUMN IF EXISTS patient_id_prefix;

DROP FUNCTION IF EXISTS app.suggest_facility_prefix(text, text);

COMMIT;

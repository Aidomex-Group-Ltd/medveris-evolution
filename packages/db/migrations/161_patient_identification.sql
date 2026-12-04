-- 161: Medveris universal patient identification number.
--
-- The MVS PT ID is a human-readable, per-tenant registration number. It does not replace the
-- permanent UUID or the legacy MV-.... public id; both remain the canonical system and FHIR
-- identifiers, and old cards/links keep resolving. Existing patients are numbered from their
-- earliest tenant link (or created_tenant_id) in creation order; nothing is randomly regenerated.

BEGIN;

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS patient_id_prefix text;

ALTER TABLE public.tenants
  DROP CONSTRAINT IF EXISTS tenants_patient_id_prefix_format;
ALTER TABLE public.tenants
  ADD CONSTRAINT tenants_patient_id_prefix_format
  CHECK (patient_id_prefix IS NULL OR patient_id_prefix ~ '^[A-Z]{3}$');

CREATE UNIQUE INDEX IF NOT EXISTS tenants_patient_id_prefix_unique
  ON public.tenants (patient_id_prefix)
  WHERE patient_id_prefix IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.tenant_patient_sequences (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE RESTRICT,
  next_value bigint NOT NULL DEFAULT 1 CHECK (next_value >= 1),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.patients
  ADD COLUMN IF NOT EXISTS patient_number text;
ALTER TABLE public.patients
  ADD COLUMN IF NOT EXISTS patient_number_tenant_id uuid REFERENCES public.tenants(id) ON DELETE RESTRICT;
ALTER TABLE public.patients
  ADD COLUMN IF NOT EXISTS patient_number_assigned_at timestamptz;

ALTER TABLE public.patients
  DROP CONSTRAINT IF EXISTS patients_patient_number_format;
ALTER TABLE public.patients
  ADD CONSTRAINT patients_patient_number_format
  CHECK (patient_number IS NULL OR patient_number ~ '^MVS-[A-Z]{3}-[0-9]{3,}$');

ALTER TABLE public.patients
  DROP CONSTRAINT IF EXISTS patients_patient_number_tenant_pair;
ALTER TABLE public.patients
  ADD CONSTRAINT patients_patient_number_tenant_pair
  CHECK ((patient_number IS NULL) = (patient_number_tenant_id IS NULL));

CREATE UNIQUE INDEX IF NOT EXISTS patients_patient_number_unique
  ON public.patients (patient_number)
  WHERE patient_number IS NOT NULL;

CREATE INDEX IF NOT EXISTS patients_patient_number_tenant_idx
  ON public.patients (patient_number_tenant_id)
  WHERE patient_number_tenant_id IS NOT NULL;

-- Derive a stable three-letter code from the facility name. Initials are used when available,
-- then the slug supplies remaining letters. Existing codes are never silently shared: a collision
-- advances the last letter, and exhaustion fails the migration instead of inventing a conflict.
CREATE OR REPLACE FUNCTION app.suggest_facility_prefix(p_name text, p_slug text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  words text[];
  word text;
  base text := '';
  candidate text;
  i integer;
BEGIN
  words := regexp_split_to_array(coalesce(nullif(btrim(p_name), ''), nullif(btrim(p_slug), ''), 'Facility'), '\s+');
  FOREACH word IN ARRAY words LOOP
    word := upper(regexp_replace(word, '[^A-Za-z]', '', 'g'));
    CONTINUE WHEN word = '';
    IF length(base) < 3 THEN
      base := base || left(word, 1);
    END IF;
  END LOOP;

  IF length(base) < 3 THEN
    base := base || upper(regexp_replace(coalesce(p_slug, ''), '[^A-Za-z]', '', 'g'));
  END IF;
  base := substr(base || 'FAC', 1, 3);
  candidate := base;
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE patient_id_prefix = candidate) THEN
    RETURN candidate;
  END IF;

  FOR i IN 0..25 LOOP
    candidate := substr(base, 1, 2) || chr(65 + i);
    IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE patient_id_prefix = candidate) THEN
      RETURN candidate;
    END IF;
  END LOOP;

  RAISE EXCEPTION 'No unique facility prefix is available for %', p_name;
END;
$$;

-- Owned by the BYPASSRLS exchange helper so it can see every tenant prefix while checking for a
-- collision. It only returns a code; the caller still writes through normal tenant RLS.
ALTER FUNCTION app.suggest_facility_prefix(text, text) OWNER TO medveris_exchange;
REVOKE ALL ON FUNCTION app.suggest_facility_prefix(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.suggest_facility_prefix(text, text) TO medveris_runtime;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'medveris_app') THEN
    GRANT EXECUTE ON FUNCTION app.suggest_facility_prefix(text, text) TO medveris_app;
  END IF;
END
$$;

DO $$
DECLARE
  tenant_record record;
BEGIN
  FOR tenant_record IN
    SELECT id, name, slug FROM public.tenants
    WHERE patient_id_prefix IS NULL
    ORDER BY created_at, id
  LOOP
    UPDATE public.tenants
    SET patient_id_prefix = app.suggest_facility_prefix(tenant_record.name, tenant_record.slug)
    WHERE id = tenant_record.id;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION app.assign_tenant_patient_prefix()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.patient_id_prefix IS NULL OR btrim(NEW.patient_id_prefix) = '' THEN
    NEW.patient_id_prefix := app.suggest_facility_prefix(NEW.name, NEW.slug);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tenants_assign_patient_prefix ON public.tenants;
CREATE TRIGGER tenants_assign_patient_prefix
  BEFORE INSERT ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION app.assign_tenant_patient_prefix();

-- A prefix is written once and is the historical origin of every number issued by the tenant.
CREATE OR REPLACE FUNCTION app.protect_tenant_patient_prefix()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.patient_id_prefix IS NOT NULL
     AND NEW.patient_id_prefix IS DISTINCT FROM OLD.patient_id_prefix THEN
    RAISE EXCEPTION 'The facility patient identifier prefix is permanent and cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tenants_protect_patient_prefix ON public.tenants;
CREATE TRIGGER tenants_protect_patient_prefix
  BEFORE UPDATE OF patient_id_prefix ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION app.protect_tenant_patient_prefix();

-- Existing patients keep their permanent public id and UUID. Their MVS number is assigned from
-- the facility that first created or linked them, ordered deterministically by patient creation.
WITH primary_tenant AS (
  SELECT
    p.id,
    p.created_at,
    coalesce(
      p.created_tenant_id,
      (
        SELECT l.tenant_id
        FROM public.tenant_patient_links l
        WHERE l.patient_id = p.id
        ORDER BY l.created_at, l.id
        LIMIT 1
      )
    ) AS tenant_id
  FROM public.patients p
  WHERE p.patient_number IS NULL
),
numbered AS (
  SELECT
    id,
    tenant_id,
    row_number() OVER (PARTITION BY tenant_id ORDER BY created_at, id) AS sequence
  FROM primary_tenant
  WHERE tenant_id IS NOT NULL
)
UPDATE public.patients p
SET patient_number = 'MVS-' || t.patient_id_prefix || '-' || lpad(n.sequence::text, 3, '0'),
    patient_number_tenant_id = n.tenant_id,
    patient_number_assigned_at = now()
FROM numbered n
JOIN public.tenants t ON t.id = n.tenant_id
WHERE p.id = n.id
  AND p.patient_number IS NULL;

-- Every tenant receives a sequence row, including tenants that have not registered a patient yet.
INSERT INTO public.tenant_patient_sequences (tenant_id, next_value)
SELECT
  t.id,
  coalesce(max(substring(p.patient_number FROM '([0-9]+)$')::bigint), 0) + 1
FROM public.tenants t
LEFT JOIN public.patients p ON p.patient_number_tenant_id = t.id
GROUP BY t.id
ON CONFLICT (tenant_id) DO UPDATE
SET next_value = greatest(public.tenant_patient_sequences.next_value, excluded.next_value),
    updated_at = now();

-- Direct facility inserts (seed data, imports, future integrations) are numbered too. Upserts are
-- skipped so re-running a seed does not burn sequence numbers for rows that already exist.
CREATE OR REPLACE FUNCTION app.assign_patient_number_on_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  prefix text;
  sequence bigint;
BEGIN
  IF NEW.patient_number IS NULL AND NEW.created_tenant_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.patients WHERE id = NEW.id) THEN
    SELECT patient_id_prefix INTO prefix FROM public.tenants WHERE id = NEW.created_tenant_id;
    IF prefix IS NULL THEN
      RAISE EXCEPTION 'Facility % has no patient identifier prefix', NEW.created_tenant_id;
    END IF;
    INSERT INTO public.tenant_patient_sequences (tenant_id, next_value, updated_at)
    VALUES (NEW.created_tenant_id, 2, now())
    ON CONFLICT (tenant_id) DO UPDATE
      SET next_value = public.tenant_patient_sequences.next_value + 1, updated_at = now()
    RETURNING next_value - 1 INTO sequence;
    NEW.patient_number := 'MVS-' || prefix || '-' || lpad(sequence::text, 3, '0');
    NEW.patient_number_tenant_id := NEW.created_tenant_id;
    NEW.patient_number_assigned_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS patients_assign_patient_number ON public.patients;
CREATE TRIGGER patients_assign_patient_number
  BEFORE INSERT ON public.patients
  FOR EACH ROW EXECUTE FUNCTION app.assign_patient_number_on_insert();

CREATE OR REPLACE FUNCTION app.protect_patient_number()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.patient_number IS NOT NULL
     AND NEW.patient_number IS DISTINCT FROM OLD.patient_number THEN
    RAISE EXCEPTION 'The permanent patient identifier cannot be changed';
  END IF;
  IF OLD.patient_number_tenant_id IS NOT NULL
     AND NEW.patient_number_tenant_id IS DISTINCT FROM OLD.patient_number_tenant_id THEN
    RAISE EXCEPTION 'The permanent patient identifier origin cannot be changed';
  END IF;
  IF OLD.patient_number_assigned_at IS NOT NULL
     AND NEW.patient_number_assigned_at IS DISTINCT FROM OLD.patient_number_assigned_at THEN
    RAISE EXCEPTION 'The permanent patient identifier assignment time cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS patients_protect_patient_number ON public.patients;
CREATE TRIGGER patients_protect_patient_number
  BEFORE UPDATE OF patient_number, patient_number_tenant_id, patient_number_assigned_at ON public.patients
  FOR EACH ROW EXECUTE FUNCTION app.protect_patient_number();

-- The allocation lookup accepts the MVS number as well as the legacy public id and resolves a
-- merged source to its survivor. The return shape gains the survivor's human-readable number.
DROP FUNCTION IF EXISTS app.patient_enrollment_lookup(text, text, date);
CREATE FUNCTION app.patient_enrollment_lookup(p_identifier text, p_family_name text, p_date_of_birth date)
RETURNS TABLE (
  id uuid, public_id text, patient_number text, merged_into uuid, survivor_id uuid,
  survivor_public_id text, survivor_patient_number text,
  survivor_given_name text, survivor_family_name text, survivor_date_of_birth text,
  survivor_sex text, survivor_identity_confidence text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p.id, p.public_id, p.patient_number, p.merged_into,
         CASE WHEN p.merged_into IS NULL THEN p.id ELSE p.merged_into END AS survivor_id,
         COALESCE(s.public_id, p.public_id) AS survivor_public_id,
         COALESCE(s.patient_number, p.patient_number) AS survivor_patient_number,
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
    AND (p.public_id = p_identifier OR p.patient_number = upper(btrim(p_identifier)))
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

GRANT SELECT, INSERT, UPDATE ON public.tenant_patient_sequences TO medveris_runtime;

ALTER TABLE public.tenant_patient_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_patient_sequences FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_patient_sequences_tenant ON public.tenant_patient_sequences;
CREATE POLICY tenant_patient_sequences_tenant ON public.tenant_patient_sequences
FOR ALL TO public
USING (tenant_id = app.current_tenant() AND app.actor_kind() = 'staff')
WITH CHECK (tenant_id = app.current_tenant() AND app.actor_kind() = 'staff');

COMMIT;

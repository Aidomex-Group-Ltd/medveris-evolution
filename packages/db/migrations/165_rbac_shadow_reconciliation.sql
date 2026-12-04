-- 165: reconcile persisted shadow responsibility rows with legacy memberships
-- and approved role grants without making those rows an authorization source.

BEGIN;

ALTER TABLE public.staff_responsibilities
  ADD COLUMN IF NOT EXISTS expired_at timestamptz;
ALTER TABLE public.staff_responsibilities
  DROP CONSTRAINT IF EXISTS staff_responsibilities_shadow_expiry;
ALTER TABLE public.staff_responsibilities
  ADD CONSTRAINT staff_responsibilities_shadow_expiry
  CHECK (
    (status = 'expired' AND expired_at IS NOT NULL)
    OR (status <> 'expired' AND expired_at IS NULL)
  );

DROP POLICY IF EXISTS staff_responsibilities_shadow_backfill ON public.staff_responsibilities;

CREATE TABLE public.legacy_role_responsibility_mappings (
  legacy_role text NOT NULL,
  responsibility_code text NOT NULL REFERENCES public.responsibilities(code) ON DELETE RESTRICT,
  mapping_version integer NOT NULL CHECK (mapping_version > 0),
  PRIMARY KEY (legacy_role, responsibility_code)
);

INSERT INTO public.legacy_role_responsibility_mappings (
  legacy_role, responsibility_code, mapping_version
) VALUES
  ('receptionist', 'front_desk', 1),
  ('nurse', 'nursing', 1),
  ('midwife', 'nursing', 1),
  ('midwife', 'midwifery', 1),
  ('clinician', 'clinical_care', 1),
  ('specialist_clinician', 'clinical_care', 1),
  ('specialist_clinician', 'specialist_care', 1),
  ('laboratory', 'diagnostics_lab', 1),
  ('radiology', 'diagnostics_imaging', 1),
  ('radiographer', 'diagnostics_imaging', 1),
  ('radiologist', 'diagnostics_imaging', 1),
  ('radiologist', 'radiology_reporting', 1),
  ('lab_validator', 'diagnostics_lab', 1),
  ('privacy_officer', 'privacy_review', 1),
  ('hr', 'workforce_admin', 1),
  ('records', 'records', 1),
  ('records', 'front_desk', 1),
  ('theatre', 'theatre', 1),
  ('content_editor', 'content_manage', 1),
  ('content_reviewer', 'content_manage', 1),
  ('opportunity_moderator', 'content_manage', 1)
ON CONFLICT (legacy_role, responsibility_code) DO UPDATE
  SET mapping_version = EXCLUDED.mapping_version;

ALTER TABLE public.legacy_role_responsibility_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.legacy_role_responsibility_mappings FORCE ROW LEVEL SECURITY;
CREATE POLICY legacy_role_responsibility_mappings_read
  ON public.legacy_role_responsibility_mappings FOR SELECT USING (true);

REVOKE ALL ON public.legacy_role_responsibility_mappings FROM PUBLIC;
GRANT SELECT ON public.legacy_role_responsibility_mappings TO medveris_runtime, medveris_exchange;
GRANT SELECT ON public.memberships, public.role_grants TO medveris_exchange;
GRANT SELECT, INSERT, UPDATE ON public.staff_responsibilities TO medveris_exchange;

CREATE OR REPLACE FUNCTION app.sync_legacy_membership_shadow(p_membership_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  member_row public.memberships%ROWTYPE;
BEGIN
  SELECT * INTO member_row
    FROM public.memberships
   WHERE id = p_membership_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.staff_responsibilities sr
     SET status = 'expired', expired_at = COALESCE(sr.expired_at, now()), updated_at = now()
   WHERE sr.membership_id = member_row.id
     AND sr.source_kind = 'legacy_membership'
     AND sr.status = 'shadow'
     AND (
       member_row.status <> 'active'
       OR NOT EXISTS (
         SELECT 1
           FROM unnest(member_row.roles) AS assigned(role)
           JOIN public.legacy_role_responsibility_mappings mapping
             ON mapping.legacy_role = assigned.role
          WHERE mapping.responsibility_code = sr.responsibility_code
            AND mapping.legacy_role = sr.source_legacy_role
       )
     );

  IF member_row.status <> 'active' THEN
    RETURN;
  END IF;

  INSERT INTO public.staff_responsibilities (
    id, tenant_id, membership_id, responsibility_code, status, source_kind,
    source_legacy_role, requested_by, requested_at, starts_at
  )
  SELECT gen_random_uuid(), member_row.tenant_id, member_row.id, mapping.responsibility_code,
         'shadow', 'legacy_membership', mapping.legacy_role, member_row.user_id, now(), now()
    FROM (
      SELECT DISTINCT role_name
        FROM unnest(member_row.roles) AS roles(role_name)
    ) assigned
    JOIN public.legacy_role_responsibility_mappings mapping
      ON mapping.legacy_role = assigned.role_name
  ON CONFLICT (membership_id, responsibility_code, source_legacy_role)
    WHERE source_kind = 'legacy_membership'
  DO UPDATE SET status = 'shadow', expired_at = NULL, updated_at = now()
    WHERE public.staff_responsibilities.status = 'expired';
END
$function$;
ALTER FUNCTION app.sync_legacy_membership_shadow(uuid) OWNER TO medveris_exchange;
REVOKE ALL ON FUNCTION app.sync_legacy_membership_shadow(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.sync_legacy_role_grant_shadow(p_role_grant_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  grant_row public.role_grants%ROWTYPE;
  membership_row public.memberships%ROWTYPE;
  is_active boolean;
BEGIN
  SELECT * INTO grant_row
    FROM public.role_grants
   WHERE id = p_role_grant_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT * INTO membership_row
    FROM public.memberships
   WHERE tenant_id = grant_row.tenant_id AND user_id = grant_row.user_id AND status = 'active'
   LIMIT 1;

  is_active := FOUND
    AND grant_row.status = 'approved'
    AND grant_row.starts_at <= now()
    AND (grant_row.expires_at IS NULL OR grant_row.expires_at > now())
    AND EXISTS (
      SELECT 1 FROM public.legacy_role_responsibility_mappings mapping
       WHERE mapping.legacy_role = grant_row.role
    );

  UPDATE public.staff_responsibilities sr
     SET status = 'expired', expired_at = COALESCE(sr.expired_at, now()), updated_at = now()
   WHERE sr.source_role_grant_id = grant_row.id
     AND sr.source_kind = 'legacy_role_grant'
     AND sr.status = 'shadow'
     AND NOT is_active;

  IF NOT is_active THEN
    RETURN;
  END IF;

  INSERT INTO public.staff_responsibilities (
    id, tenant_id, membership_id, responsibility_code, status, source_kind,
    source_legacy_role, source_role_grant_id, requested_by, requested_at, starts_at, expires_at
  )
  SELECT gen_random_uuid(), membership_row.tenant_id, membership_row.id, mapping.responsibility_code,
         'shadow', 'legacy_role_grant', grant_row.role, grant_row.id,
         membership_row.user_id, now(), grant_row.starts_at, grant_row.expires_at
    FROM public.legacy_role_responsibility_mappings mapping
   WHERE mapping.legacy_role = grant_row.role
  ON CONFLICT (source_role_grant_id, responsibility_code)
    WHERE source_kind = 'legacy_role_grant'
  DO UPDATE SET status = 'shadow', expired_at = NULL, expires_at = EXCLUDED.expires_at, updated_at = now()
    WHERE public.staff_responsibilities.status = 'expired';
END
$function$;
ALTER FUNCTION app.sync_legacy_role_grant_shadow(uuid) OWNER TO medveris_exchange;
REVOKE ALL ON FUNCTION app.sync_legacy_role_grant_shadow(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.sync_legacy_membership_shadow_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  PERFORM app.sync_legacy_membership_shadow(NEW.id);
  RETURN NEW;
END
$function$;
ALTER FUNCTION app.sync_legacy_membership_shadow_trigger() OWNER TO medveris_exchange;
REVOKE ALL ON FUNCTION app.sync_legacy_membership_shadow_trigger() FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.sync_legacy_role_grant_shadow_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  PERFORM app.sync_legacy_role_grant_shadow(NEW.id);
  RETURN NEW;
END
$function$;
ALTER FUNCTION app.sync_legacy_role_grant_shadow_trigger() OWNER TO medveris_exchange;
REVOKE ALL ON FUNCTION app.sync_legacy_role_grant_shadow_trigger() FROM PUBLIC;

CREATE TRIGGER memberships_shadow_responsibility_sync
  AFTER INSERT OR UPDATE OF roles, status ON public.memberships
  FOR EACH ROW EXECUTE FUNCTION app.sync_legacy_membership_shadow_trigger();
CREATE TRIGGER role_grants_shadow_responsibility_sync
  AFTER INSERT OR UPDATE OF role, status, starts_at, expires_at, user_id, tenant_id
  ON public.role_grants
  FOR EACH ROW EXECUTE FUNCTION app.sync_legacy_role_grant_shadow_trigger();

CREATE OR REPLACE FUNCTION app.backfill_shadow_responsibilities()
RETURNS TABLE (
  expected_membership_assignments bigint,
  actual_membership_assignments bigint,
  expected_role_grant_assignments bigint,
  actual_role_grant_assignments bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  membership_id uuid;
  role_grant_id uuid;
BEGIN
  FOR membership_id IN SELECT id FROM public.memberships LOOP
    PERFORM app.sync_legacy_membership_shadow(membership_id);
  END LOOP;
  FOR role_grant_id IN SELECT id FROM public.role_grants LOOP
    PERFORM app.sync_legacy_role_grant_shadow(role_grant_id);
  END LOOP;

  RETURN QUERY
  SELECT
    (SELECT count(*) FROM (
      SELECT DISTINCT m.id, mapping.responsibility_code, mapping.legacy_role
        FROM public.memberships m
        CROSS JOIN LATERAL unnest(m.roles) AS assigned(role_name)
        JOIN public.legacy_role_responsibility_mappings mapping ON mapping.legacy_role = assigned.role_name
       WHERE m.status = 'active'
    ) expected),
    (SELECT count(*) FROM public.staff_responsibilities
      WHERE source_kind = 'legacy_membership' AND status = 'shadow'),
    (SELECT count(*) FROM (
      SELECT DISTINCT rg.id, mapping.responsibility_code
        FROM public.role_grants rg
        JOIN public.memberships m ON m.tenant_id = rg.tenant_id AND m.user_id = rg.user_id AND m.status = 'active'
        JOIN public.legacy_role_responsibility_mappings mapping ON mapping.legacy_role = rg.role
       WHERE rg.status = 'approved' AND rg.starts_at <= now() AND (rg.expires_at IS NULL OR rg.expires_at > now())
    ) expected),
    (SELECT count(*) FROM public.staff_responsibilities
      WHERE source_kind = 'legacy_role_grant' AND status = 'shadow');
END
$function$;
ALTER FUNCTION app.backfill_shadow_responsibilities() OWNER TO medveris_exchange;
REVOKE ALL ON FUNCTION app.backfill_shadow_responsibilities() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.backfill_shadow_responsibilities() TO medveris_migrator;

SELECT * FROM app.backfill_shadow_responsibilities();

COMMIT;

-- 166: refresh shadow metadata and retire candidates when a mapped source changes.

BEGIN;

-- Both functions are already owned by medveris_exchange (migration 165). CREATE OR REPLACE,
-- ALTER ... OWNER and REVOKE need the owner, and hosted databases give the migrator only a
-- temporary INHERIT FALSE, SET TRUE membership, so act as the owner for this block only.
-- SET LOCAL ends with the runner's per-migration transaction; RESET ROLE returns to the migrator
-- before the runner records the migration in schema_migrations.
SET LOCAL ROLE medveris_exchange;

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
  DO UPDATE SET tenant_id = EXCLUDED.tenant_id,
                requested_by = EXCLUDED.requested_by,
                status = 'shadow',
                expired_at = NULL,
                updated_at = now()
    WHERE (
      public.staff_responsibilities.tenant_id,
      public.staff_responsibilities.requested_by,
      public.staff_responsibilities.status,
      public.staff_responsibilities.expired_at
    ) IS DISTINCT FROM (
      EXCLUDED.tenant_id,
      EXCLUDED.requested_by,
      EXCLUDED.status,
      EXCLUDED.expired_at
    );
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
     AND (
       NOT is_active
       OR sr.membership_id <> membership_row.id
       OR sr.source_legacy_role <> grant_row.role
       OR NOT EXISTS (
         SELECT 1
           FROM public.legacy_role_responsibility_mappings mapping
          WHERE mapping.legacy_role = grant_row.role
            AND mapping.responsibility_code = sr.responsibility_code
       )
     );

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
  DO UPDATE SET tenant_id = EXCLUDED.tenant_id,
                membership_id = EXCLUDED.membership_id,
                source_legacy_role = EXCLUDED.source_legacy_role,
                requested_by = EXCLUDED.requested_by,
                status = 'shadow',
                expired_at = NULL,
                starts_at = EXCLUDED.starts_at,
                expires_at = EXCLUDED.expires_at,
                updated_at = now()
    WHERE (
      public.staff_responsibilities.tenant_id,
      public.staff_responsibilities.membership_id,
      public.staff_responsibilities.source_legacy_role,
      public.staff_responsibilities.requested_by,
      public.staff_responsibilities.status,
      public.staff_responsibilities.expired_at,
      public.staff_responsibilities.starts_at,
      public.staff_responsibilities.expires_at
    ) IS DISTINCT FROM (
      EXCLUDED.tenant_id,
      EXCLUDED.membership_id,
      EXCLUDED.source_legacy_role,
      EXCLUDED.requested_by,
      EXCLUDED.status,
      EXCLUDED.expired_at,
      EXCLUDED.starts_at,
      EXCLUDED.expires_at
    );
END
$function$;
ALTER FUNCTION app.sync_legacy_role_grant_shadow(uuid) OWNER TO medveris_exchange;
REVOKE ALL ON FUNCTION app.sync_legacy_role_grant_shadow(uuid) FROM PUBLIC;

RESET ROLE;

COMMIT;

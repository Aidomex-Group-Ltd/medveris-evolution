-- 172: enforce target-membership scope containment inside the database.
--
-- The Phase 1 pre-review (RBAC-REV-09) found that the API compared a requested
-- responsibility/grant scope with the target membership scope, while the database
-- trigger only checked active membership and scope shape. A direct writer could
-- therefore create a record scoped wider than the target member's posting. The
-- trigger now repeats the API containment rule and re-checks it at approval time,
-- because a membership scope can narrow while a request waits for review.

BEGIN;

CREATE OR REPLACE FUNCTION app.validate_rbac_lifecycle_scope()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
DECLARE
  target_status text;
  target_department uuid;
  target_unit uuid;
  responsibility_is_scoped boolean;
BEGIN
  IF TG_TABLE_NAME = 'staff_responsibilities'
     AND (to_jsonb(NEW) ->> 'source_kind') <> 'manual' THEN
    RETURN NEW;
  END IF;

  SELECT m.status, m.scope_department_id, m.scope_unit_id
    INTO target_status, target_department, target_unit
    FROM public.memberships m
   WHERE m.id = NEW.membership_id AND m.tenant_id = NEW.tenant_id;

  IF TG_OP = 'INSERT' THEN
    IF target_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'RBAC requests require an active target membership'
        USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.memberships m
       WHERE m.id = app.current_membership_id()
         AND m.tenant_id = NEW.tenant_id
         AND m.user_id = app.current_user()
         AND m.status = 'active'
    ) THEN
      RAISE EXCEPTION 'RBAC requests require an active requester membership'
        USING ERRCODE = '42501';
    END IF;
    IF TG_TABLE_NAME = 'staff_responsibilities' THEN
      SELECT r.scoped INTO responsibility_is_scoped
        FROM public.responsibilities r
       WHERE r.code = NEW.responsibility_code;
      IF responsibility_is_scoped AND NEW.scope_department_id IS NULL AND NEW.scope_unit_id IS NULL THEN
        RAISE EXCEPTION 'Scoped responsibilities require a department or unit'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSIF OLD.status = 'requested' AND NEW.status = 'approved' THEN
    IF target_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'RBAC requests cannot be approved for an inactive membership'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    RETURN NEW;
  END IF;

  IF target_unit IS NOT NULL AND NEW.scope_unit_id IS DISTINCT FROM target_unit THEN
    RAISE EXCEPTION 'RBAC record scope exceeds the target membership unit scope'
      USING ERRCODE = '42501';
  END IF;
  IF target_department IS NOT NULL AND NEW.scope_department_id IS DISTINCT FROM target_department THEN
    RAISE EXCEPTION 'RBAC record scope exceeds the target membership department scope'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app.validate_rbac_lifecycle_scope() FROM PUBLIC;

COMMIT;

-- 169: keep manual responsibility and grant records inside active membership scope.

BEGIN;

ALTER TABLE public.staff_responsibilities
  ADD CONSTRAINT staff_responsibilities_unit_scope_requires_department
  CHECK (scope_unit_id IS NULL OR scope_department_id IS NOT NULL) NOT VALID;
ALTER TABLE public.permission_grants
  ADD CONSTRAINT permission_grants_unit_scope_requires_department
  CHECK (scope_unit_id IS NULL OR scope_department_id IS NOT NULL) NOT VALID;
ALTER TABLE public.staff_responsibilities
  VALIDATE CONSTRAINT staff_responsibilities_unit_scope_requires_department;
ALTER TABLE public.permission_grants
  VALIDATE CONSTRAINT permission_grants_unit_scope_requires_department;

CREATE OR REPLACE FUNCTION app.validate_rbac_lifecycle_scope()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
DECLARE
  target_status text;
  responsibility_is_scoped boolean;
BEGIN
  IF TG_TABLE_NAME = 'staff_responsibilities'
     AND (to_jsonb(NEW) ->> 'source_kind') <> 'manual' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT m.status INTO target_status
      FROM public.memberships m
     WHERE m.id = NEW.membership_id AND m.tenant_id = NEW.tenant_id;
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
    SELECT m.status INTO target_status
      FROM public.memberships m
     WHERE m.id = NEW.membership_id AND m.tenant_id = NEW.tenant_id;
    IF target_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'RBAC requests cannot be approved for an inactive membership'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app.validate_rbac_lifecycle_scope() FROM PUBLIC;

CREATE TRIGGER staff_responsibilities_lifecycle_scope_guard
  BEFORE INSERT OR UPDATE OF status, membership_id, tenant_id, scope_department_id, scope_unit_id
  ON public.staff_responsibilities
  FOR EACH ROW EXECUTE FUNCTION app.validate_rbac_lifecycle_scope();
CREATE TRIGGER permission_grants_lifecycle_scope_guard
  BEFORE INSERT OR UPDATE OF status, membership_id, tenant_id, scope_department_id, scope_unit_id
  ON public.permission_grants
  FOR EACH ROW EXECUTE FUNCTION app.validate_rbac_lifecycle_scope();

COMMIT;

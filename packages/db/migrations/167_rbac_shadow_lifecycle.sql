-- 167: controlled lifecycle for non-authoritative responsibility and permission records.
-- These rows remain a shadow comparison input; no request authorization reads them.

BEGIN;

ALTER TABLE public.staff_responsibilities
  ADD COLUMN request_reason text,
  ADD COLUMN rejected_by uuid REFERENCES public.users(id),
  ADD COLUMN rejected_at timestamptz,
  ADD COLUMN rejection_reason text;

ALTER TABLE public.permission_grants
  ADD COLUMN request_reason text,
  ADD COLUMN rejected_by uuid REFERENCES public.users(id),
  ADD COLUMN rejected_at timestamptz,
  ADD COLUMN rejection_reason text,
  ADD COLUMN expired_at timestamptz;

DO $migration$
DECLARE
  constraint_row record;
BEGIN
  FOR constraint_row IN
    SELECT conrelid::regclass AS table_name, conname
      FROM pg_constraint
     WHERE conrelid IN (
       'public.staff_responsibilities'::regclass,
       'public.permission_grants'::regclass
     )
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%status = ''approved''%'
       AND pg_get_constraintdef(oid) ILIKE '%approved_at%'
       AND pg_get_constraintdef(oid) ILIKE '%approved_by%'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', constraint_row.table_name, constraint_row.conname);
  END LOOP;
END
$migration$;

ALTER TABLE public.staff_responsibilities
  ADD CONSTRAINT staff_responsibilities_manual_request_reason
    CHECK (source_kind <> 'manual' OR request_reason IS NULL OR length(btrim(request_reason)) >= 10),
  ADD CONSTRAINT staff_responsibilities_approval_metadata
    CHECK (
      (approved_at IS NULL) = (approved_by IS NULL)
      AND (status <> 'approved' OR approved_at IS NOT NULL)
      AND (approved_at IS NULL OR status IN ('approved', 'revoked', 'expired'))
    ),
  ADD CONSTRAINT staff_responsibilities_rejection_metadata
    CHECK (
      (status = 'rejected' AND rejected_by IS NOT NULL AND rejected_at IS NOT NULL AND length(btrim(rejection_reason)) >= 10)
      OR (status <> 'rejected' AND rejected_by IS NULL AND rejected_at IS NULL AND rejection_reason IS NULL)
    ),
  ADD CONSTRAINT staff_responsibilities_reviewer_not_requester
    CHECK (rejected_by IS NULL OR rejected_by <> requested_by);

ALTER TABLE public.permission_grants
  ADD CONSTRAINT permission_grants_request_reason
    CHECK (request_reason IS NULL OR length(btrim(request_reason)) >= 10),
  ADD CONSTRAINT permission_grants_approval_metadata
    CHECK (
      (approved_at IS NULL) = (approved_by IS NULL)
      AND (status <> 'approved' OR approved_at IS NOT NULL)
      AND (approved_at IS NULL OR status IN ('approved', 'revoked', 'expired'))
    ),
  ADD CONSTRAINT permission_grants_rejection_metadata
    CHECK (
      (status = 'rejected' AND rejected_by IS NOT NULL AND rejected_at IS NOT NULL AND length(btrim(rejection_reason)) >= 10)
      OR (status <> 'rejected' AND rejected_by IS NULL AND rejected_at IS NULL AND rejection_reason IS NULL)
    ),
  ADD CONSTRAINT permission_grants_reviewer_not_requester
    CHECK (rejected_by IS NULL OR rejected_by <> requested_by),
  ADD CONSTRAINT permission_grants_expiry_metadata
    CHECK ((status = 'expired') = (expired_at IS NOT NULL));

CREATE UNIQUE INDEX staff_responsibilities_manual_active_unique
  ON public.staff_responsibilities (
    tenant_id,
    membership_id,
    responsibility_code,
    COALESCE(scope_department_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(scope_unit_id, '00000000-0000-0000-0000-000000000000'::uuid)
  )
  WHERE source_kind = 'manual' AND status IN ('requested', 'approved');

CREATE UNIQUE INDEX permission_grants_manual_active_unique
  ON public.permission_grants (
    tenant_id,
    membership_id,
    permission_code,
    effect,
    COALESCE(scope_department_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(scope_unit_id, '00000000-0000-0000-0000-000000000000'::uuid)
  )
  WHERE status IN ('requested', 'approved');

DROP POLICY IF EXISTS staff_responsibilities_read ON public.staff_responsibilities;
CREATE POLICY staff_responsibilities_read ON public.staff_responsibilities
  FOR SELECT USING (
    tenant_id = app.current_tenant()
    AND (
      membership_id = app.current_membership_id()
      OR requested_by = app.current_user()
      OR (
        app.has_any_role(ARRAY[
          'facility_admin', 'hr', 'auditor', 'privacy_officer', 'department_admin', 'unit_lead'
        ])
        AND app.rbac_in_scope(scope_department_id, scope_unit_id)
      )
    )
  );
DROP POLICY IF EXISTS permission_grants_read ON public.permission_grants;
CREATE POLICY permission_grants_read ON public.permission_grants
  FOR SELECT USING (
    tenant_id = app.current_tenant()
    AND (
      membership_id = app.current_membership_id()
      OR requested_by = app.current_user()
      OR (
        app.has_any_role(ARRAY[
          'facility_admin', 'hr', 'auditor', 'privacy_officer', 'department_admin', 'unit_lead'
        ])
        AND app.rbac_in_scope(scope_department_id, scope_unit_id)
      )
    )
  );

CREATE OR REPLACE FUNCTION app.guard_rbac_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
DECLARE
  actor_id uuid := app.current_user();
  actor_kind text := app.actor_kind();
  old_row jsonb;
  new_row jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN
    new_row := to_jsonb(NEW);
    IF TG_TABLE_NAME = 'staff_responsibilities'
       AND actor_kind = 'system'
       AND NEW.status = 'shadow'
       AND (new_row ->> 'source_kind') IN ('legacy_membership', 'legacy_role_grant') THEN
      RETURN NEW;
    END IF;
    IF actor_kind <> 'staff'
       OR NEW.status <> 'requested'
       OR NEW.requested_by IS DISTINCT FROM actor_id
       OR (TG_TABLE_NAME = 'staff_responsibilities' AND (new_row ->> 'source_kind') <> 'manual')
       OR length(btrim(NEW.request_reason)) < 10 THEN
      RAISE EXCEPTION 'RBAC records must be created as a self-attributed manual request'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  old_row := to_jsonb(OLD);
  new_row := to_jsonb(NEW);

  IF actor_kind = 'system'
     AND TG_TABLE_NAME = 'staff_responsibilities'
     AND (to_jsonb(NEW) ->> 'source_kind') IN ('legacy_membership', 'legacy_role_grant')
     AND NEW.status IN ('shadow', 'expired') THEN
    RETURN NEW;
  END IF;

  IF actor_kind = 'system'
     AND NEW.status = 'expired'
     AND OLD.status IN ('requested', 'approved', 'shadow')
     AND NEW.expired_at IS NOT NULL
     AND (old_row - ARRAY['status', 'expired_at', 'updated_at']) =
         (new_row - ARRAY['status', 'expired_at', 'updated_at']) THEN
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'staff_responsibilities'
     AND (to_jsonb(OLD) ->> 'source_kind') IN ('legacy_membership', 'legacy_role_grant')
     AND pg_trigger_depth() > 1
     AND NEW.status IN ('shadow', 'expired') THEN
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'staff_responsibilities'
     AND (old_row ->> 'source_kind') IS DISTINCT FROM 'manual' THEN
    RAISE EXCEPTION 'Legacy shadow rows can only be changed by source synchronization'
      USING ERRCODE = '42501';
  END IF;

  IF actor_kind <> 'staff'
     OR (old_row - ARRAY[
       'status', 'approved_by', 'approved_at', 'approval_reason',
       'rejected_by', 'rejected_at', 'rejection_reason',
       'revoked_by', 'revoked_at', 'revoke_reason', 'expired_at', 'updated_at'
     ]) IS DISTINCT FROM (new_row - ARRAY[
       'status', 'approved_by', 'approved_at', 'approval_reason',
       'rejected_by', 'rejected_at', 'rejection_reason',
       'revoked_by', 'revoked_at', 'revoke_reason', 'expired_at', 'updated_at'
     ]) THEN
    RAISE EXCEPTION 'RBAC request details are immutable after creation'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.status = 'requested' AND NEW.status = 'approved'
     AND NEW.approved_by = actor_id
     AND NEW.approved_by <> NEW.requested_by
     AND NEW.approved_at IS NOT NULL
     AND length(btrim(NEW.approval_reason)) >= 10 THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'requested' AND NEW.status = 'rejected'
     AND NEW.rejected_by = actor_id
     AND NEW.rejected_by <> NEW.requested_by
     AND NEW.rejected_at IS NOT NULL
     AND length(btrim(NEW.rejection_reason)) >= 10 THEN
    RETURN NEW;
  END IF;
  IF OLD.status IN ('requested', 'approved') AND NEW.status = 'revoked'
     AND NEW.revoked_by = actor_id
     AND NEW.revoked_at IS NOT NULL
     AND length(btrim(NEW.revoke_reason)) >= 10 THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Invalid RBAC lifecycle transition'
    USING ERRCODE = '23514';
END
$function$;
REVOKE ALL ON FUNCTION app.guard_rbac_lifecycle() FROM PUBLIC;

CREATE TRIGGER staff_responsibilities_lifecycle_guard
  BEFORE INSERT OR UPDATE ON public.staff_responsibilities
  FOR EACH ROW EXECUTE FUNCTION app.guard_rbac_lifecycle();
CREATE TRIGGER permission_grants_lifecycle_guard
  BEFORE INSERT OR UPDATE ON public.permission_grants
  FOR EACH ROW EXECUTE FUNCTION app.guard_rbac_lifecycle();

CREATE POLICY staff_responsibilities_manual_request
  ON public.staff_responsibilities FOR INSERT WITH CHECK (
    tenant_id = app.current_tenant()
    AND source_kind = 'manual'
    AND status = 'requested'
    AND requested_by = app.current_user()
    AND app.has_any_role(ARRAY['facility_admin', 'hr', 'department_lead'])
    AND app.rbac_in_scope(scope_department_id, scope_unit_id)
  );
CREATE POLICY staff_responsibilities_manual_review
  ON public.staff_responsibilities FOR UPDATE USING (
    tenant_id = app.current_tenant()
    AND source_kind = 'manual'
    AND status IN ('requested', 'approved')
    AND app.has_any_role(ARRAY['facility_admin'])
    AND app.rbac_in_scope(scope_department_id, scope_unit_id)
  ) WITH CHECK (
    tenant_id = app.current_tenant()
    AND source_kind = 'manual'
    AND status IN ('approved', 'rejected', 'revoked')
    AND app.has_any_role(ARRAY['facility_admin'])
    AND app.rbac_in_scope(scope_department_id, scope_unit_id)
  );
CREATE POLICY staff_responsibilities_expiry_job
  ON public.staff_responsibilities FOR UPDATE USING (
    app.actor_kind() = 'system'
    AND status IN ('requested', 'approved', 'shadow')
    AND expires_at IS NOT NULL
    AND expires_at <= now()
  ) WITH CHECK (app.actor_kind() = 'system' AND status = 'expired' AND expired_at IS NOT NULL);
CREATE POLICY staff_responsibilities_expiry_job_read
  ON public.staff_responsibilities FOR SELECT USING (
    app.actor_kind() = 'system'
    AND status IN ('requested', 'approved', 'shadow')
    AND expires_at IS NOT NULL
    AND expires_at <= now()
  );

CREATE POLICY permission_grants_manual_request
  ON public.permission_grants FOR INSERT WITH CHECK (
    tenant_id = app.current_tenant()
    AND status = 'requested'
    AND requested_by = app.current_user()
    AND app.has_any_role(ARRAY['facility_admin', 'hr', 'department_lead'])
    AND app.rbac_in_scope(scope_department_id, scope_unit_id)
  );
CREATE POLICY permission_grants_manual_review
  ON public.permission_grants FOR UPDATE USING (
    tenant_id = app.current_tenant()
    AND status IN ('requested', 'approved')
    AND app.has_any_role(ARRAY['facility_admin'])
    AND app.rbac_in_scope(scope_department_id, scope_unit_id)
  ) WITH CHECK (
    tenant_id = app.current_tenant()
    AND status IN ('approved', 'rejected', 'revoked')
    AND app.has_any_role(ARRAY['facility_admin'])
    AND app.rbac_in_scope(scope_department_id, scope_unit_id)
  );
CREATE POLICY permission_grants_expiry_job
  ON public.permission_grants FOR UPDATE USING (
    app.actor_kind() = 'system'
    AND status IN ('requested', 'approved')
    AND expires_at IS NOT NULL
    AND expires_at <= now()
  ) WITH CHECK (app.actor_kind() = 'system' AND status = 'expired' AND expired_at IS NOT NULL);
CREATE POLICY permission_grants_expiry_job_read
  ON public.permission_grants FOR SELECT USING (
    app.actor_kind() = 'system'
    AND status IN ('requested', 'approved')
    AND expires_at IS NOT NULL
    AND expires_at <= now()
  );

GRANT INSERT ON public.staff_responsibilities, public.permission_grants TO medveris_runtime;
GRANT UPDATE (status, approved_by, approved_at, approval_reason, rejected_by, rejected_at, rejection_reason,
  revoked_by, revoked_at, revoke_reason, updated_at)
  ON public.staff_responsibilities, public.permission_grants TO medveris_runtime;
GRANT SELECT ON public.staff_responsibilities, public.permission_grants TO medveris_jobs;
GRANT UPDATE (status, expired_at, updated_at)
  ON public.staff_responsibilities, public.permission_grants TO medveris_jobs;

COMMIT;

-- 164: permit scoped department/unit managers to review only rows inside their
-- assigned scope; broader governance roles retain tenant-wide review access.

BEGIN;

DROP POLICY IF EXISTS staff_responsibilities_read ON public.staff_responsibilities;
CREATE POLICY staff_responsibilities_read ON public.staff_responsibilities
  FOR SELECT USING (
    tenant_id = app.current_tenant()
    AND (
      membership_id = app.current_membership_id()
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
      OR (
        app.has_any_role(ARRAY[
          'facility_admin', 'hr', 'auditor', 'privacy_officer', 'department_admin', 'unit_lead'
        ])
        AND app.rbac_in_scope(scope_department_id, scope_unit_id)
      )
    )
  );

DROP POLICY IF EXISTS access_review_events_read ON public.access_review_events;
CREATE POLICY access_review_events_read ON public.access_review_events
  FOR SELECT USING (
    tenant_id = app.current_tenant()
    AND (
      subject_membership_id = app.current_membership_id()
      OR (
        app.has_any_role(ARRAY[
          'facility_admin', 'hr', 'auditor', 'privacy_officer', 'department_admin', 'unit_lead'
        ])
        AND app.rbac_in_scope(
          COALESCE((after_state ->> 'scope_department_id')::uuid, (before_state ->> 'scope_department_id')::uuid),
          COALESCE((after_state ->> 'scope_unit_id')::uuid, (before_state ->> 'scope_unit_id')::uuid)
        )
      )
    )
  );

COMMIT;

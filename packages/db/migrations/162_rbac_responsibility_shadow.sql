-- 162: persist responsibility metadata and shadow-only legacy assignments.
--
-- No rows written by this migration participate in authorization. The runtime
-- role receives SELECT only; assignment writes remain unavailable until their
-- reviewed lifecycle API and enforcement boundary are implemented.

BEGIN;

CREATE UNIQUE INDEX memberships_tenant_id_id_unique ON public.memberships (tenant_id, id);
CREATE UNIQUE INDEX departments_tenant_id_id_unique ON public.departments (tenant_id, id);
CREATE UNIQUE INDEX units_tenant_id_id_unique ON public.units (tenant_id, id);
CREATE UNIQUE INDEX cadres_tenant_id_id_unique ON public.cadres (tenant_id, id);
CREATE UNIQUE INDEX role_grants_tenant_id_id_unique ON public.role_grants (tenant_id, id);

CREATE TABLE public.responsibilities (
  code text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,63}$'),
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  description text NOT NULL CHECK (length(btrim(description)) > 0),
  clinical boolean NOT NULL,
  scoped boolean NOT NULL,
  catalog_version integer NOT NULL CHECK (catalog_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.responsibilities (code, name, description, clinical, scoped, catalog_version) VALUES
  ('front_desk', 'Front desk', 'Patient registration, appointments, and reception queues', false, false, 1),
  ('nursing', 'Nursing', 'Nursing observations, triage support, and ward care', true, true, 1),
  ('midwifery', 'Midwifery', 'Maternity and midwifery care', true, true, 1),
  ('clinical_care', 'Clinical care', 'General clinical encounters, notes, and orders', true, false, 1),
  ('specialist_care', 'Specialist care', 'Specialist clinical practice', true, false, 1),
  ('diagnostics_lab', 'Laboratory', 'Laboratory request processing and results', true, true, 1),
  ('diagnostics_imaging', 'Imaging operations', 'Imaging study registration and image access', true, true, 1),
  ('radiology_reporting', 'Radiology reporting', 'Radiology report drafting and signing', true, true, 1),
  ('pharmacy_dispense', 'Pharmacy dispensing', 'Prescription dispensing and medication administration support', true, true, 1),
  ('pharmacy_retail', 'Pharmacy retail', 'Pharmacy point-of-sale operations', false, true, 1),
  ('theatre', 'Theatre', 'Theatre and procedure department operations', true, true, 1),
  ('ward_management', 'Ward management', 'Ward assignment and inpatient coordination', true, true, 1),
  ('finance_cashier', 'Cashier', 'Record payments and issue receipts', false, false, 1),
  ('finance_admin', 'Finance administration', 'Catalog, invoices, and financial administration', false, false, 1),
  ('records', 'Health records', 'Medical records and documentation workflows', false, false, 1),
  ('facility_operations', 'Facility operations', 'Day-to-day facility administration', false, false, 1),
  ('facility_governance', 'Facility governance', 'Owner-level governance, separate from clinical authority', false, false, 1),
  ('workforce_admin', 'Workforce administration', 'HR and onboarding administration', false, false, 1),
  ('inventory_operate', 'Inventory operations', 'Stock and procurement operations', false, true, 1),
  ('content_manage', 'Content management', 'Content governance workflows', false, false, 1),
  ('privacy_review', 'Privacy review', 'Privacy access reviews', false, false, 1),
  ('public_health', 'Public health', 'Public-health aggregate and disclosure workflows', false, false, 1),
  ('platform_support', 'Platform support', 'Platform support access, separate from facility authority', false, false, 1);

CREATE TABLE public.staff_designations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  designation_code text NOT NULL CHECK (designation_code ~ '^[a-z][a-z0-9._-]{1,63}$'),
  display_name text NOT NULL CHECK (length(btrim(display_name)) > 0),
  cadre_id uuid,
  specialty_code text,
  status text NOT NULL DEFAULT 'self_reported'
    CHECK (status IN ('self_reported', 'verified', 'revoked')),
  starts_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz,
  recorded_by uuid NOT NULL REFERENCES public.users(id),
  verified_by uuid REFERENCES public.users(id),
  verified_at timestamptz,
  revoked_by uuid REFERENCES public.users(id),
  revoked_at timestamptz,
  revoke_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, membership_id)
    REFERENCES public.memberships (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, cadre_id)
    REFERENCES public.cadres (tenant_id, id) ON DELETE RESTRICT,
  CHECK (ends_at IS NULL OR ends_at > starts_at),
  CHECK ((verified_by IS NULL) = (verified_at IS NULL)),
  CHECK (status <> 'verified' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL)),
  CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL)),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
  CHECK (status <> 'revoked' OR revoked_at IS NOT NULL)
);
CREATE INDEX staff_designations_membership_idx
  ON public.staff_designations (tenant_id, membership_id, status, ends_at);

CREATE TABLE public.staff_responsibilities (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  responsibility_code text NOT NULL REFERENCES public.responsibilities(code) ON DELETE RESTRICT,
  scope_department_id uuid,
  scope_unit_id uuid,
  status text NOT NULL
    CHECK (status IN ('shadow', 'requested', 'approved', 'rejected', 'revoked', 'expired')),
  source_kind text NOT NULL
    CHECK (source_kind IN ('legacy_membership', 'legacy_role_grant', 'manual')),
  source_legacy_role text,
  source_role_grant_id uuid,
  requested_by uuid NOT NULL REFERENCES public.users(id),
  approved_by uuid REFERENCES public.users(id),
  approval_reason text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz,
  starts_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_by uuid REFERENCES public.users(id),
  revoked_at timestamptz,
  revoke_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, membership_id)
    REFERENCES public.memberships (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, scope_department_id)
    REFERENCES public.departments (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, scope_unit_id)
    REFERENCES public.units (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, source_role_grant_id)
    REFERENCES public.role_grants (tenant_id, id) ON DELETE RESTRICT,
  CHECK (expires_at IS NULL OR expires_at > starts_at),
  CHECK (approved_by IS NULL OR approved_by <> requested_by),
  CHECK ((status = 'approved') = (approved_at IS NOT NULL AND approved_by IS NOT NULL)
    OR (status = 'shadow' AND source_kind <> 'manual' AND approved_at IS NULL AND approved_by IS NULL)),
  CHECK ((status = 'revoked') = (revoked_at IS NOT NULL AND revoke_reason IS NOT NULL)),
  CHECK (
    (source_kind = 'manual' AND source_legacy_role IS NULL AND source_role_grant_id IS NULL)
    OR (source_kind = 'legacy_membership' AND source_legacy_role IS NOT NULL AND source_role_grant_id IS NULL)
    OR (source_kind = 'legacy_role_grant' AND source_legacy_role IS NOT NULL AND source_role_grant_id IS NOT NULL)
  ),
  CHECK (status <> 'shadow' OR source_kind <> 'manual')
);
CREATE INDEX staff_responsibilities_membership_idx
  ON public.staff_responsibilities (tenant_id, membership_id, status, expires_at);
CREATE UNIQUE INDEX staff_responsibilities_legacy_membership_unique
  ON public.staff_responsibilities (membership_id, responsibility_code, source_legacy_role)
  WHERE source_kind = 'legacy_membership';
CREATE UNIQUE INDEX staff_responsibilities_legacy_grant_unique
  ON public.staff_responsibilities (source_role_grant_id, responsibility_code)
  WHERE source_kind = 'legacy_role_grant';

CREATE TABLE public.permission_grants (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  permission_code text NOT NULL CHECK (permission_code ~ '^[a-z][a-z0-9._-]{1,127}$'),
  effect text NOT NULL CHECK (effect IN ('allow', 'deny')),
  scope_department_id uuid,
  scope_unit_id uuid,
  status text NOT NULL CHECK (status IN ('requested', 'approved', 'rejected', 'revoked', 'expired')),
  requested_by uuid NOT NULL REFERENCES public.users(id),
  approved_by uuid REFERENCES public.users(id),
  approval_reason text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz,
  starts_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_by uuid REFERENCES public.users(id),
  revoked_at timestamptz,
  revoke_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, membership_id)
    REFERENCES public.memberships (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, scope_department_id)
    REFERENCES public.departments (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, scope_unit_id)
    REFERENCES public.units (tenant_id, id) ON DELETE RESTRICT,
  CHECK (expires_at IS NULL OR expires_at > starts_at),
  CHECK (approved_by IS NULL OR approved_by <> requested_by),
  CHECK ((status = 'approved') = (approved_at IS NOT NULL AND approved_by IS NOT NULL)),
  CHECK ((status = 'revoked') = (revoked_at IS NOT NULL AND revoke_reason IS NOT NULL))
);
CREATE INDEX permission_grants_membership_idx
  ON public.permission_grants (tenant_id, membership_id, status, expires_at);

CREATE TABLE public.access_review_events (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  subject_membership_id uuid NOT NULL,
  actor_user_id uuid REFERENCES public.users(id),
  actor_kind text NOT NULL,
  action text NOT NULL,
  resource_table text NOT NULL,
  resource_id uuid NOT NULL,
  before_state jsonb,
  after_state jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX access_review_events_membership_idx
  ON public.access_review_events (tenant_id, subject_membership_id, occurred_at DESC);

CREATE OR REPLACE FUNCTION app.rbac_in_scope(p_department_id uuid, p_unit_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $function$
  SELECT CASE
    WHEN 'unit_lead' = ANY(app.roles()) THEN
      p_unit_id IS NOT NULL
      AND p_unit_id = NULLIF(current_setting('app.unit_id', true), '')::uuid
    WHEN 'department_admin' = ANY(app.roles()) THEN
      p_department_id IS NOT NULL
      AND p_department_id = NULLIF(current_setting('app.department_id', true), '')::uuid
    ELSE true
  END
$function$;
REVOKE ALL ON FUNCTION app.rbac_in_scope(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rbac_in_scope(uuid, uuid) TO medveris_runtime, medveris_jobs;

CREATE OR REPLACE FUNCTION app.validate_rbac_scope()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
DECLARE
  unit_department uuid;
BEGIN
  IF NEW.scope_unit_id IS NOT NULL AND NEW.scope_department_id IS NOT NULL THEN
    SELECT u.department_id INTO unit_department
      FROM public.units u
     WHERE u.tenant_id = NEW.tenant_id AND u.id = NEW.scope_unit_id;
    IF unit_department IS DISTINCT FROM NEW.scope_department_id THEN
      RAISE EXCEPTION 'rbac scope unit must belong to the selected department'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app.validate_rbac_scope() FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.record_access_review_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  row_state jsonb;
  actor_id uuid := app.current_user();
  tenant uuid;
  membership uuid;
  resource uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    row_state := to_jsonb(OLD);
  ELSE
    row_state := to_jsonb(NEW);
  END IF;
  tenant := (row_state ->> 'tenant_id')::uuid;
  membership := (row_state ->> 'membership_id')::uuid;
  resource := (row_state ->> 'id')::uuid;

  INSERT INTO public.access_review_events (
    id, tenant_id, subject_membership_id, actor_user_id, actor_kind, action,
    resource_table, resource_id, before_state, after_state
  ) VALUES (
    gen_random_uuid(), tenant, membership, actor_id,
    CASE WHEN actor_id IS NULL THEN 'migration' ELSE app.actor_kind() END,
    'rbac.' || lower(TG_TABLE_NAME) || '.' || lower(TG_OP),
    TG_TABLE_NAME, resource,
    CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END,
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END
  );
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$function$;
ALTER FUNCTION app.record_access_review_change() OWNER TO medveris_exchange;
REVOKE ALL ON FUNCTION app.record_access_review_change() FROM PUBLIC;

CREATE TRIGGER staff_responsibilities_scope_guard
  BEFORE INSERT OR UPDATE OF tenant_id, scope_department_id, scope_unit_id
  ON public.staff_responsibilities
  FOR EACH ROW EXECUTE FUNCTION app.validate_rbac_scope();
CREATE TRIGGER permission_grants_scope_guard
  BEFORE INSERT OR UPDATE OF tenant_id, scope_department_id, scope_unit_id
  ON public.permission_grants
  FOR EACH ROW EXECUTE FUNCTION app.validate_rbac_scope();

CREATE TRIGGER staff_designations_access_review
  AFTER INSERT OR UPDATE OR DELETE ON public.staff_designations
  FOR EACH ROW EXECUTE FUNCTION app.record_access_review_change();
CREATE TRIGGER staff_responsibilities_access_review
  AFTER INSERT OR UPDATE OR DELETE ON public.staff_responsibilities
  FOR EACH ROW EXECUTE FUNCTION app.record_access_review_change();
CREATE TRIGGER permission_grants_access_review
  AFTER INSERT OR UPDATE OR DELETE ON public.permission_grants
  FOR EACH ROW EXECUTE FUNCTION app.record_access_review_change();

CREATE TRIGGER access_review_events_immutable
  BEFORE UPDATE OR DELETE ON public.access_review_events
  FOR EACH ROW EXECUTE FUNCTION app.reject_immutable_mutation();

DO $migration$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'responsibilities', 'staff_designations', 'staff_responsibilities',
    'permission_grants', 'access_review_events'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', table_name);
  END LOOP;
END
$migration$;

CREATE POLICY responsibilities_read ON public.responsibilities
  FOR SELECT USING (true);

CREATE POLICY staff_designations_read ON public.staff_designations
  FOR SELECT USING (
    tenant_id = app.current_tenant()
    AND (
      membership_id = app.current_membership_id()
      OR (app.has_any_role(ARRAY['facility_admin', 'hr']) AND app.rbac_in_scope(NULL, NULL))
    )
  );

CREATE POLICY staff_responsibilities_read ON public.staff_responsibilities
  FOR SELECT USING (
    tenant_id = app.current_tenant()
    AND (
      membership_id = app.current_membership_id()
      OR (
        app.has_any_role(ARRAY['facility_admin', 'hr', 'auditor', 'privacy_officer'])
        AND app.rbac_in_scope(scope_department_id, scope_unit_id)
      )
    )
  );

CREATE POLICY staff_responsibilities_shadow_backfill ON public.staff_responsibilities
  FOR INSERT WITH CHECK (
    app.actor_kind() = 'system'
    AND status = 'shadow'
    AND source_kind IN ('legacy_membership', 'legacy_role_grant')
  );

CREATE POLICY permission_grants_read ON public.permission_grants
  FOR SELECT USING (
    tenant_id = app.current_tenant()
    AND (
      membership_id = app.current_membership_id()
      OR (
        app.has_any_role(ARRAY['facility_admin', 'hr', 'auditor', 'privacy_officer'])
        AND app.rbac_in_scope(scope_department_id, scope_unit_id)
      )
    )
  );

CREATE POLICY access_review_events_read ON public.access_review_events
  FOR SELECT USING (
    tenant_id = app.current_tenant()
    AND (
      subject_membership_id = app.current_membership_id()
      OR (
        app.has_any_role(ARRAY['facility_admin', 'hr', 'auditor', 'privacy_officer'])
        AND app.rbac_in_scope(NULL, NULL)
      )
    )
  );

REVOKE ALL ON public.responsibilities, public.staff_designations, public.staff_responsibilities,
  public.permission_grants, public.access_review_events FROM PUBLIC;
GRANT SELECT ON public.responsibilities, public.staff_designations, public.staff_responsibilities,
  public.permission_grants, public.access_review_events TO medveris_runtime;
GRANT INSERT ON public.access_review_events TO medveris_exchange;

SELECT set_config('app.actor_kind', 'system', true);

WITH legacy_map (legacy_role, responsibility_code) AS (
  VALUES
    ('receptionist', 'front_desk'),
    ('nurse', 'nursing'),
    ('midwife', 'nursing'),
    ('midwife', 'midwifery'),
    ('clinician', 'clinical_care'),
    ('specialist_clinician', 'clinical_care'),
    ('specialist_clinician', 'specialist_care'),
    ('laboratory', 'diagnostics_lab'),
    ('radiology', 'diagnostics_imaging'),
    ('radiographer', 'diagnostics_imaging'),
    ('radiologist', 'diagnostics_imaging'),
    ('radiologist', 'radiology_reporting'),
    ('lab_validator', 'diagnostics_lab'),
    ('privacy_officer', 'privacy_review'),
    ('hr', 'workforce_admin'),
    ('records', 'records'),
    ('records', 'front_desk'),
    ('theatre', 'theatre'),
    ('content_editor', 'content_manage'),
    ('content_reviewer', 'content_manage'),
    ('opportunity_moderator', 'content_manage')
)
INSERT INTO public.staff_responsibilities (
  id, tenant_id, membership_id, responsibility_code, status, source_kind,
  source_legacy_role, requested_by, requested_at, starts_at
)
SELECT gen_random_uuid(), m.tenant_id, m.id, legacy_map.responsibility_code, 'shadow',
       'legacy_membership', legacy_map.legacy_role, m.user_id, now(), now()
  FROM public.memberships m
  CROSS JOIN LATERAL unnest(m.roles) AS role_name
  JOIN legacy_map ON legacy_map.legacy_role = role_name
 WHERE m.status = 'active'
ON CONFLICT (membership_id, responsibility_code, source_legacy_role)
  WHERE source_kind = 'legacy_membership'
DO NOTHING;

WITH legacy_map (legacy_role, responsibility_code) AS (
  VALUES
    ('receptionist', 'front_desk'),
    ('nurse', 'nursing'),
    ('midwife', 'nursing'),
    ('midwife', 'midwifery'),
    ('clinician', 'clinical_care'),
    ('specialist_clinician', 'clinical_care'),
    ('specialist_clinician', 'specialist_care'),
    ('laboratory', 'diagnostics_lab'),
    ('radiology', 'diagnostics_imaging'),
    ('radiographer', 'diagnostics_imaging'),
    ('radiologist', 'diagnostics_imaging'),
    ('radiologist', 'radiology_reporting'),
    ('lab_validator', 'diagnostics_lab'),
    ('privacy_officer', 'privacy_review'),
    ('hr', 'workforce_admin'),
    ('records', 'records'),
    ('records', 'front_desk'),
    ('theatre', 'theatre'),
    ('content_editor', 'content_manage'),
    ('content_reviewer', 'content_manage'),
    ('opportunity_moderator', 'content_manage')
)
INSERT INTO public.staff_responsibilities (
  id, tenant_id, membership_id, responsibility_code, status, source_kind,
  source_legacy_role, source_role_grant_id, requested_by, requested_at, starts_at
)
SELECT gen_random_uuid(), m.tenant_id, m.id, legacy_map.responsibility_code, 'shadow',
       'legacy_role_grant', rg.role, rg.id, m.user_id, now(), now()
  FROM public.role_grants rg
  JOIN public.memberships m ON m.tenant_id = rg.tenant_id AND m.user_id = rg.user_id AND m.status = 'active'
  JOIN legacy_map ON legacy_map.legacy_role = rg.role
 WHERE rg.status = 'approved' AND rg.starts_at <= now() AND (rg.expires_at IS NULL OR rg.expires_at > now())
ON CONFLICT (source_role_grant_id, responsibility_code)
  WHERE source_kind = 'legacy_role_grant'
DO NOTHING;

COMMIT;

-- 163: make the shadow assignment bootstrap safe to rerun after migration 162.
--
-- This also repairs databases where the initial RBAC shadow migration was
-- applied before the system-only insert policy was introduced.

BEGIN;

DROP POLICY IF EXISTS staff_responsibilities_shadow_backfill ON public.staff_responsibilities;
CREATE POLICY staff_responsibilities_shadow_backfill ON public.staff_responsibilities
  FOR INSERT WITH CHECK (
    app.actor_kind() = 'system'
    AND status = 'shadow'
    AND source_kind IN ('legacy_membership', 'legacy_role_grant')
  );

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

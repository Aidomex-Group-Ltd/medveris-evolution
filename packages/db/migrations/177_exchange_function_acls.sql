-- 177: re-apply the intended EXECUTE privileges on functions owned by medveris_exchange.
--
-- Hosted databases give the migrator only an INHERIT FALSE, SET TRUE membership in
-- medveris_exchange. Migrations 161, 162, 165, 168, 171, 174 and 175 transfer a SECURITY DEFINER
-- function to medveris_exchange and only then REVOKE or GRANT on it. Run by a non-owner that does
-- not inherit the owner's rights, those statements are silent no-ops (a warning, not an error).
-- Where they ran under that membership, BYPASSRLS definer functions therefore kept the default PUBLIC
-- EXECUTE, and their explicit GRANTs were never recorded. Local and CI databases inherit the
-- membership, so they already hold the state below.
--
-- This migration acts as the owner and re-applies exactly what those migrations intended, then
-- makes sure no function owned by medveris_exchange stays executable by PUBLIC. It is idempotent
-- and only removes PUBLIC access or adds a grant that a migration already declared.

BEGIN;

SET LOCAL ROLE medveris_exchange;

-- 161: facility prefix suggestion and enrolment lookup (runtime only).
REVOKE ALL ON FUNCTION app.suggest_facility_prefix(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.suggest_facility_prefix(text, text) TO medveris_runtime;
REVOKE ALL ON FUNCTION app.patient_enrollment_lookup(text, text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.patient_enrollment_lookup(text, text, date) TO medveris_runtime;

-- 162: access-review trigger (no direct callers).
REVOKE ALL ON FUNCTION app.record_access_review_change() FROM PUBLIC;

-- 165/166: shadow sync helpers and their triggers (no direct callers); backfill (migrator only).
REVOKE ALL ON FUNCTION app.sync_legacy_membership_shadow(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.sync_legacy_role_grant_shadow(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.sync_legacy_membership_shadow_trigger() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.sync_legacy_role_grant_shadow_trigger() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.backfill_shadow_responsibilities() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.backfill_shadow_responsibilities() TO medveris_migrator;

-- 168: RBAC shadow expiry (jobs only).
REVOKE ALL ON FUNCTION app.expire_rbac_shadow_records() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.expire_rbac_shadow_records() TO medveris_jobs;

-- 171: departmental-request scope guard trigger (no direct callers).
REVOKE ALL ON FUNCTION app.guard_department_request_scope() FROM PUBLIC;

-- 174: departmental escalation inbox writer (jobs consumer and runtime).
REVOKE ALL ON FUNCTION app.enqueue_department_escalation_notification(uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.enqueue_department_escalation_notification(uuid, uuid, text, text, text) TO medveris_jobs, medveris_runtime;

-- 175: share-link tenant resolution (runtime only).
REVOKE ALL ON FUNCTION app.document_share_link_tenant(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.document_share_link_tenant(text) TO medveris_runtime;

-- No function owned by medveris_exchange is meant to be executable by PUBLIC.
DO $acl$
DECLARE
  fn regprocedure;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE p.proowner = 'medveris_exchange'::regrole AND n.nspname IN ('app', 'public')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
  END LOOP;
END
$acl$;

RESET ROLE;

COMMIT;

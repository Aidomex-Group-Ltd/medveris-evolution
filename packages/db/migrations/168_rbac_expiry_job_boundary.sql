-- 168: make expiry a narrow system operation rather than direct jobs-role table access.

BEGIN;

DROP POLICY IF EXISTS staff_responsibilities_expiry_job ON public.staff_responsibilities;
DROP POLICY IF EXISTS staff_responsibilities_expiry_job_read ON public.staff_responsibilities;
DROP POLICY IF EXISTS permission_grants_expiry_job ON public.permission_grants;
DROP POLICY IF EXISTS permission_grants_expiry_job_read ON public.permission_grants;

REVOKE SELECT ON public.staff_responsibilities, public.permission_grants FROM medveris_jobs;
REVOKE UPDATE (status, expired_at, updated_at)
  ON public.staff_responsibilities, public.permission_grants FROM medveris_jobs;
GRANT SELECT, UPDATE ON public.permission_grants TO medveris_exchange;

CREATE OR REPLACE FUNCTION app.expire_rbac_shadow_records()
RETURNS TABLE (responsibilities integer, permission_grants integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  UPDATE public.staff_responsibilities
     SET status = 'expired', expired_at = COALESCE(expired_at, now()), updated_at = now()
   WHERE status IN ('requested', 'approved', 'shadow')
     AND expires_at IS NOT NULL AND expires_at <= now();
  GET DIAGNOSTICS responsibilities = ROW_COUNT;

  UPDATE public.permission_grants
     SET status = 'expired', expired_at = COALESCE(expired_at, now()), updated_at = now()
   WHERE status IN ('requested', 'approved')
     AND expires_at IS NOT NULL AND expires_at <= now();
  GET DIAGNOSTICS permission_grants = ROW_COUNT;

  RETURN NEXT;
END
$function$;
ALTER FUNCTION app.expire_rbac_shadow_records() OWNER TO medveris_exchange;
REVOKE ALL ON FUNCTION app.expire_rbac_shadow_records() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.expire_rbac_shadow_records() TO medveris_jobs;

COMMIT;

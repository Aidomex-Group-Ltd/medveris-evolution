-- 174: escalation delivery for departmental requests.
--
-- The scheduled sweep publishes `department.request.escalated`. The outbox consumer turns that
-- event into durable inbox rows so the escalation is not pull-only: the receiving department's
-- active leads are notified, and facility administrators are notified when the department has no
-- lead assigned. Rows carry the request id and a dedupe key derived from the request and its due
-- time, so redelivery of the same event cannot double-notify.
--
-- The helper is SECURITY DEFINER and owned by medveris_exchange (BYPASSRLS), mirroring
-- app.enqueue_inventory_notifications from migration 038. The jobs role therefore needs no read
-- access to the workforce tables. Additive: notifications keeps its existing policies and no
-- existing grant is narrowed.

BEGIN;

ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_kind_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('low-stock', 'near-expiry', 'critical-result', 'clarification', 'department-escalation'));

GRANT SELECT ON public.staff_persons, public.engagements, public.department_assignments,
  public.department_requests TO medveris_exchange;

CREATE OR REPLACE FUNCTION app.enqueue_department_escalation_notification(
  p_tenant_id uuid,
  p_request_id uuid,
  p_title text,
  p_body text,
  p_dedupe_key text
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_department_id uuid;
  v_inserted integer := 0;
BEGIN
  SELECT r.department_id INTO v_department_id
    FROM public.department_requests r
   WHERE r.id = p_request_id AND r.tenant_id = p_tenant_id;

  IF v_department_id IS NULL THEN
    RETURN 0;
  END IF;

  WITH department_leads AS (
    SELECT DISTINCT m.user_id
      FROM public.memberships m
      JOIN public.staff_persons s ON s.user_id = m.user_id
      JOIN public.engagements e ON e.staff_person_id = s.id AND e.tenant_id = m.tenant_id
      JOIN public.department_assignments a ON a.engagement_id = e.id AND a.tenant_id = m.tenant_id
     WHERE m.tenant_id = p_tenant_id
       AND m.status = 'active'
       AND e.status = 'active'
       AND a.department_id = v_department_id
       AND (a.ends_on IS NULL OR a.ends_on >= current_date)
       AND m.roles && ARRAY['department_lead']::text[]
  ),
  recipients AS (
    SELECT user_id FROM department_leads
    UNION
    SELECT m.user_id
      FROM public.memberships m
     WHERE m.tenant_id = p_tenant_id
       AND m.status = 'active'
       AND m.roles && ARRAY['facility_admin']::text[]
       AND NOT EXISTS (SELECT 1 FROM department_leads)
  ),
  inserted AS (
    INSERT INTO public.notifications (
      tenant_id, recipient_user_id, kind, title, body, resource_type, resource_id, dedupe_key
    )
    SELECT p_tenant_id, recipients.user_id, 'department-escalation', p_title, p_body,
           'department-request', p_request_id, p_dedupe_key
      FROM recipients
    ON CONFLICT (recipient_user_id, dedupe_key) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_inserted FROM inserted;

  RETURN v_inserted;
END;
$$;

ALTER FUNCTION app.enqueue_department_escalation_notification(uuid, uuid, text, text, text)
  OWNER TO medveris_exchange;
REVOKE ALL ON FUNCTION app.enqueue_department_escalation_notification(uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.enqueue_department_escalation_notification(uuid, uuid, text, text, text) TO medveris_jobs;
GRANT EXECUTE ON FUNCTION app.enqueue_department_escalation_notification(uuid, uuid, text, text, text) TO medveris_runtime;

COMMIT;

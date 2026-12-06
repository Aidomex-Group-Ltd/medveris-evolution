-- 178: front-line clinical staff may register patients and dispense, with audited activity notifications.
--
-- Doctors (clinician, specialist_clinician), nurses and midwives may dispense against an approved
-- medication order. The API enforces the order, lot, expiry and stock rules; these policies only let
-- those roles write the rows a dispense creates, and no more:
--   * dispenses:       insert their own dispense (dispensed_by = the acting user);
--   * stock_movements: insert a stock decrease recorded as their own action;
--   * stock_lots:      update a lot without driving it below zero (receipt and adjustment stay
--                      pharmacist-only, both in the API and in the existing stock_lots_tenant policy);
--   * specialist_clinician gains the read/update access nurses and clinicians already had on the
--     medication and stock tables used by dispensing.
-- Patient registration needs no policy change: patients and tenant_patient_links already accept any
-- staff actor, and the API's front-desk check gains specialist_clinician and midwife.
--
-- Each registration or dispense performed by these roles notifies the facility's administrators and
-- owner, and for dispensing also its pharmacists (never the actor). app.enqueue_activity_notification
-- is SECURITY DEFINER, owned by medveris_exchange like the other notification producers (038, 174),
-- and takes the tenant and actor from the session, never from its arguments. Hosted migrators hold a
-- SET-only membership in medveris_exchange, so the function is created while acting as the owner
-- (see 166/177); table DDL stays with the migrator, which owns those tables.
--
-- Additive: no existing policy, grant or notification kind is removed or narrowed.

BEGIN;

ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_kind_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('low-stock', 'near-expiry', 'critical-result', 'clarification', 'department-escalation',
                  'patient-registered', 'medication-dispensed'));

CREATE INDEX IF NOT EXISTS notifications_recipient_kind_idx
  ON public.notifications (recipient_user_id, kind, created_at DESC);

CREATE POLICY dispenses_clinical_insert ON public.dispenses FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant()
  AND app.has_any_role(ARRAY['clinician', 'specialist_clinician', 'nurse', 'midwife'])
  AND dispensed_by = app.current_user()
);
CREATE POLICY dispenses_specialist_read ON public.dispenses FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['specialist_clinician'])
);

CREATE POLICY stock_movements_clinical_dispense ON public.stock_movements FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant()
  AND app.has_any_role(ARRAY['clinician', 'specialist_clinician', 'nurse', 'midwife'])
  AND delta < 0
  AND actor_id = app.current_user()
);
CREATE POLICY stock_movements_specialist_read ON public.stock_movements FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['specialist_clinician'])
);

CREATE POLICY stock_lots_clinical_dispense ON public.stock_lots FOR UPDATE
  USING (tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['clinician', 'specialist_clinician', 'nurse', 'midwife']))
  WITH CHECK (tenant_id = app.current_tenant()
    AND app.has_any_role(ARRAY['clinician', 'specialist_clinician', 'nurse', 'midwife'])
    AND quantity >= 0);
CREATE POLICY stock_lots_specialist_read ON public.stock_lots FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['specialist_clinician'])
);

CREATE POLICY medication_orders_specialist ON public.medication_orders FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['specialist_clinician'])
);
CREATE POLICY medication_orders_specialist_update ON public.medication_orders FOR UPDATE
  USING (tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['specialist_clinician']))
  WITH CHECK (tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['specialist_clinician']));

-- The definer reads these to choose recipients and to confirm the resource belongs to the session.
GRANT SELECT ON public.memberships, public.tenant_patient_links, public.dispenses TO medveris_exchange;

SET LOCAL ROLE medveris_exchange;

CREATE OR REPLACE FUNCTION app.enqueue_activity_notification(
  p_kind text,
  p_resource_type text,
  p_resource_id uuid,
  p_title text,
  p_body text
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app.current_tenant();
  v_actor uuid := app.current_user();
  v_inserted integer := 0;
BEGIN
  IF p_kind NOT IN ('patient-registered', 'medication-dispensed') THEN
    RAISE EXCEPTION 'unsupported activity notification kind: %', p_kind USING ERRCODE = '22023';
  END IF;
  IF v_tenant IS NULL OR v_actor IS NULL OR p_resource_id IS NULL THEN
    RETURN 0;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.memberships m
     WHERE m.tenant_id = v_tenant AND m.user_id = v_actor AND m.status = 'active'
  ) THEN
    RAISE EXCEPTION 'activity notifications require an active facility member' USING ERRCODE = '42501';
  END IF;
  -- The resource must belong to this facility (and a dispense to this actor), so the helper cannot be
  -- used to announce arbitrary records.
  IF p_kind = 'patient-registered' AND NOT EXISTS (
    SELECT 1 FROM public.tenant_patient_links l WHERE l.tenant_id = v_tenant AND l.patient_id = p_resource_id
  ) THEN
    RETURN 0;
  END IF;
  IF p_kind = 'medication-dispensed' AND NOT EXISTS (
    SELECT 1 FROM public.dispenses d WHERE d.tenant_id = v_tenant AND d.id = p_resource_id AND d.dispensed_by = v_actor
  ) THEN
    RETURN 0;
  END IF;

  WITH recipients AS (
    SELECT DISTINCT m.user_id
      FROM public.memberships m
     WHERE m.tenant_id = v_tenant
       AND m.status = 'active'
       AND m.user_id <> v_actor
       AND (m.roles && ARRAY['facility_admin', 'owner']::text[]
            OR (p_kind = 'medication-dispensed' AND m.roles && ARRAY['pharmacist']::text[]))
  ),
  inserted AS (
    INSERT INTO public.notifications (
      tenant_id, recipient_user_id, kind, title, body, resource_type, resource_id, dedupe_key
    )
    SELECT v_tenant, recipients.user_id, p_kind, left(p_title, 200), left(p_body, 1000),
           p_resource_type, p_resource_id, p_kind || ':' || p_resource_id::text
      FROM recipients
    ON CONFLICT (recipient_user_id, dedupe_key) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_inserted FROM inserted;

  RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION app.enqueue_activity_notification(text, text, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.enqueue_activity_notification(text, text, uuid, text, text) TO medveris_runtime;

RESET ROLE;

COMMIT;

-- Patient-linked departmental work items. Clinical records remain canonical;
-- this table routes requests and never substitutes for an order, prescription,
-- referral or follow-up record.

BEGIN;

CREATE TABLE public.department_requests (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  patient_id uuid NOT NULL REFERENCES public.patients(id) ON DELETE RESTRICT,
  encounter_id uuid REFERENCES public.encounters(id) ON DELETE RESTRICT,
  department_id uuid NOT NULL REFERENCES public.departments(id) ON DELETE RESTRICT,
  unit_id uuid REFERENCES public.units(id) ON DELETE RESTRICT,
  routing_code text NOT NULL CHECK (routing_code IN (
    'nursing','maternity','laboratory','imaging','pharmacy','theatre','procedure','finance','records','other'
  )),
  request_kind text NOT NULL CHECK (request_kind IN (
    'administrative','clinical-order','prescription','referral','result-follow-up'
  )),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 2 AND 300),
  instructions text,
  authorization_basis text,
  authorizing_clinician_id uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  service_order_id uuid REFERENCES public.service_orders(id) ON DELETE RESTRICT,
  medication_order_id uuid REFERENCES public.medication_orders(id) ON DELETE RESTRICT,
  pharmacy_prescription_id uuid REFERENCES public.pharmacy_prescriptions(id) ON DELETE RESTRICT,
  referral_id uuid REFERENCES public.referrals(id) ON DELETE RESTRICT,
  follow_up_id uuid REFERENCES public.follow_ups(id) ON DELETE RESTRICT,
  priority text NOT NULL DEFAULT 'routine' CHECK (priority IN ('routine','urgent','emergency')),
  status text NOT NULL DEFAULT 'requested' CHECK (status IN (
    'requested','accepted','in-progress','completed','declined','cancelled'
  )),
  status_note text,
  assigned_to uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  assigned_by uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  assigned_at timestamptz,
  due_at timestamptz,
  escalation_policy text,
  source text NOT NULL DEFAULT 'staff' CHECK (source IN ('staff','patient','external','system')),
  idempotency_key text,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  requested_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (tenant_id, id),
  CHECK (num_nonnulls(service_order_id, medication_order_id, pharmacy_prescription_id, referral_id, follow_up_id) <= 1),
  CHECK (
    (request_kind = 'administrative'
      AND num_nonnulls(service_order_id, medication_order_id, pharmacy_prescription_id, referral_id, follow_up_id) = 0)
    OR (request_kind = 'clinical-order'
      AND num_nonnulls(service_order_id, medication_order_id) = 1
      AND num_nonnulls(pharmacy_prescription_id, referral_id, follow_up_id) = 0)
    OR (request_kind = 'prescription'
      AND num_nonnulls(medication_order_id, pharmacy_prescription_id) = 1
      AND num_nonnulls(service_order_id, referral_id, follow_up_id) = 0)
    OR (request_kind = 'referral'
      AND referral_id IS NOT NULL
      AND num_nonnulls(service_order_id, medication_order_id, pharmacy_prescription_id, follow_up_id) = 0)
    OR (request_kind = 'result-follow-up'
      AND follow_up_id IS NOT NULL
      AND num_nonnulls(service_order_id, medication_order_id, pharmacy_prescription_id, referral_id) = 0)
  ),
  CHECK (
    request_kind = 'administrative'
    OR (authorizing_clinician_id IS NOT NULL AND authorization_basis IS NOT NULL
      AND length(btrim(authorization_basis)) >= 5)
  ),
  CHECK ((assigned_to IS NULL) = (assigned_at IS NULL)),
  CHECK (assigned_to IS NULL OR assigned_by IS NOT NULL),
  CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
  CHECK (status NOT IN ('declined','cancelled') OR (status_note IS NOT NULL AND length(btrim(status_note)) >= 3))
);
CREATE UNIQUE INDEX department_requests_idempotency
  ON public.department_requests(tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX department_requests_queue_idx
  ON public.department_requests(tenant_id, department_id, status, priority, due_at, created_at);
CREATE INDEX department_requests_patient_idx
  ON public.department_requests(tenant_id, patient_id, created_at DESC);
CREATE INDEX department_requests_owner_idx
  ON public.department_requests(tenant_id, assigned_to, status)
  WHERE assigned_to IS NOT NULL;

CREATE FUNCTION app.guard_department_request_scope()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (
       NEW.id IS DISTINCT FROM OLD.id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.patient_id IS DISTINCT FROM OLD.patient_id
    OR NEW.encounter_id IS DISTINCT FROM OLD.encounter_id
    OR NEW.request_kind IS DISTINCT FROM OLD.request_kind
    OR NEW.description IS DISTINCT FROM OLD.description
    OR NEW.authorization_basis IS DISTINCT FROM OLD.authorization_basis
    OR NEW.authorizing_clinician_id IS DISTINCT FROM OLD.authorizing_clinician_id
    OR NEW.service_order_id IS DISTINCT FROM OLD.service_order_id
    OR NEW.medication_order_id IS DISTINCT FROM OLD.medication_order_id
    OR NEW.pharmacy_prescription_id IS DISTINCT FROM OLD.pharmacy_prescription_id
    OR NEW.referral_id IS DISTINCT FROM OLD.referral_id
    OR NEW.follow_up_id IS DISTINCT FROM OLD.follow_up_id
    OR NEW.source IS DISTINCT FROM OLD.source
    OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
    OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
  ) THEN
    RAISE EXCEPTION 'department_request_identity_immutable' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.tenant_patient_links l
     WHERE l.tenant_id = NEW.tenant_id AND l.patient_id = NEW.patient_id
  ) THEN
    RAISE EXCEPTION 'department_request_patient_not_linked' USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.departments d
     WHERE d.id = NEW.department_id AND d.tenant_id = NEW.tenant_id AND d.enabled
  ) THEN
    RAISE EXCEPTION 'department_request_department_mismatch' USING ERRCODE = '23514';
  END IF;

  IF NEW.unit_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.units u
     WHERE u.id = NEW.unit_id AND u.tenant_id = NEW.tenant_id
       AND u.department_id = NEW.department_id AND u.enabled
  ) THEN
    RAISE EXCEPTION 'department_request_unit_mismatch' USING ERRCODE = '23514';
  END IF;

  IF NEW.encounter_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.encounters e
     WHERE e.id = NEW.encounter_id AND e.tenant_id = NEW.tenant_id AND e.patient_id = NEW.patient_id
  ) THEN
    RAISE EXCEPTION 'department_request_encounter_mismatch' USING ERRCODE = '23514';
  END IF;

  IF NEW.service_order_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.service_orders o
     WHERE o.id = NEW.service_order_id AND o.tenant_id = NEW.tenant_id AND o.patient_id = NEW.patient_id
  ) THEN
    RAISE EXCEPTION 'department_request_service_order_mismatch' USING ERRCODE = '23514';
  END IF;

  IF NEW.medication_order_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.medication_orders o
     WHERE o.id = NEW.medication_order_id AND o.tenant_id = NEW.tenant_id AND o.patient_id = NEW.patient_id
  ) THEN
    RAISE EXCEPTION 'department_request_medication_order_mismatch' USING ERRCODE = '23514';
  END IF;

  IF NEW.pharmacy_prescription_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.pharmacy_prescriptions p
     WHERE p.id = NEW.pharmacy_prescription_id AND p.tenant_id = NEW.tenant_id AND p.patient_id = NEW.patient_id
  ) THEN
    RAISE EXCEPTION 'department_request_prescription_mismatch' USING ERRCODE = '23514';
  END IF;

  IF NEW.referral_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.referrals r
     WHERE r.id = NEW.referral_id AND r.tenant_id = NEW.tenant_id AND r.patient_id = NEW.patient_id
  ) THEN
    RAISE EXCEPTION 'department_request_referral_mismatch' USING ERRCODE = '23514';
  END IF;

  IF NEW.follow_up_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.follow_ups f
     WHERE f.id = NEW.follow_up_id AND f.tenant_id = NEW.tenant_id AND f.patient_id = NEW.patient_id
  ) THEN
    RAISE EXCEPTION 'department_request_follow_up_mismatch' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;
ALTER FUNCTION app.guard_department_request_scope() OWNER TO medveris_exchange;
REVOKE ALL ON FUNCTION app.guard_department_request_scope() FROM PUBLIC;
CREATE TRIGGER department_requests_scope_guard
  BEFORE INSERT OR UPDATE ON public.department_requests
  FOR EACH ROW EXECUTE FUNCTION app.guard_department_request_scope();

CREATE TABLE public.department_request_events (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  event text NOT NULL CHECK (event IN (
    'created','status-changed','assigned','reassigned','priority-changed','due-date-changed','note','escalated'
  )),
  from_status text,
  to_status text,
  note text,
  changes jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_user_id uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  actor_roles text[] NOT NULL DEFAULT ARRAY[]::text[],
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, request_id)
    REFERENCES public.department_requests(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX department_request_events_request_idx
  ON public.department_request_events(request_id, occurred_at, id);
CREATE TRIGGER department_request_events_immutable
  BEFORE UPDATE OR DELETE ON public.department_request_events
  FOR EACH ROW EXECUTE FUNCTION app.reject_immutable_mutation();

ALTER TABLE public.department_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.department_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY department_requests_read ON public.department_requests FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.actor_kind() IN ('staff','system')
);
CREATE POLICY department_requests_insert ON public.department_requests FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY[
    'clinician','specialist_clinician','nurse','midwife','receptionist','laboratory','radiology',
    'radiographer','radiologist','pharmacist','theatre','finance','records','facility_admin',
    'department_admin','unit_lead'
  ])
);
CREATE POLICY department_requests_update ON public.department_requests FOR UPDATE USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY[
    'clinician','specialist_clinician','nurse','midwife','receptionist','laboratory','radiology',
    'radiographer','radiologist','pharmacist','theatre','finance','records','facility_admin',
    'department_admin','unit_lead'
  ])
) WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY[
    'clinician','specialist_clinician','nurse','midwife','receptionist','laboratory','radiology',
    'radiographer','radiologist','pharmacist','theatre','finance','records','facility_admin',
    'department_admin','unit_lead'
  ])
);

ALTER TABLE public.department_request_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.department_request_events FORCE ROW LEVEL SECURITY;
CREATE POLICY department_request_events_read ON public.department_request_events FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.actor_kind() IN ('staff','system')
);
CREATE POLICY department_request_events_insert ON public.department_request_events FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() IN ('staff','system')
);

GRANT SELECT, INSERT, UPDATE ON public.department_requests TO medveris_runtime;
GRANT SELECT, INSERT ON public.department_request_events TO medveris_runtime;

COMMIT;

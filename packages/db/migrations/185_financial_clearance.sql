-- 185: financial clearance (HMS parity) on top of the pay-before-service gate from 181.
--
-- A department request that the facility makes wait for payment can now clear in more ways than a
-- paid deposit, an urgent bypass or a per-request finance override:
--   * an insurer authorization (limit, departments in scope, validity) for the patient;
--   * a payment plan on the linked invoice: installment plans clear while the patient is up to date
--     (installments are ordinary invoice payments, so there is no second money path); credit plans
--     give treatment credit up to a limit;
--   * a time-limited financial exception: emergency (clinical staff, at most 24 hours) or financial
--     (finance staff, at most 30 days). The medical director holds neither.
--
-- Usage against an insurer limit or a credit limit is not a mutable counter that department staff
-- would need to write. It is derived from the amounts recorded on the requests the cover cleared
-- (payment_cover_kind / payment_cover_id / payment_covered_amount), plus any adjustment finance
-- records on the cover itself.
--
-- Department staff still cannot read invoices, insurer authorizations or plans under RLS.
-- app.department_request_cover_facts() is a SECURITY DEFINER function bound to one request in the
-- caller's facility; it returns only the facts the gate needs. Owner: medveris_exchange.
--
-- Additive: new tables; the clearance values on department_requests are widened, never narrowed.

BEGIN;

-- ---------------------------------------------------------------- insurer authorizations
CREATE TABLE public.insurance_authorizations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  payer_name text NOT NULL CHECK (length(btrim(payer_name)) BETWEEN 2 AND 200),
  member_number text CHECK (member_number IS NULL OR length(member_number) <= 100),
  authorization_number text CHECK (authorization_number IS NULL OR length(authorization_number) <= 100),
  status text NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'eligibility_verified', 'authorized', 'partially_authorized', 'denied', 'expired', 'cancelled')),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  coverage_limit numeric(14, 2) NOT NULL DEFAULT 0 CHECK (coverage_limit >= 0),
  used_adjustment numeric(14, 2) NOT NULL DEFAULT 0 CHECK (used_adjustment >= 0),
  scope text[] NOT NULL DEFAULT ARRAY[]::text[],
  valid_until date,
  notes text CHECK (notes IS NULL OR length(notes) <= 2000),
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 2000),
  requested_by uuid NOT NULL REFERENCES public.users(id),
  decided_by uuid REFERENCES public.users(id),
  decided_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (status NOT IN ('authorized', 'partially_authorized', 'denied') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (status NOT IN ('authorized', 'partially_authorized') OR coverage_limit > 0)
);
CREATE INDEX insurance_authorizations_patient_idx ON public.insurance_authorizations (tenant_id, patient_id, status);

-- ---------------------------------------------------------------- payment plans
CREATE TABLE public.payment_plans (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  invoice_id uuid,
  mode text NOT NULL CHECK (mode IN ('installment', 'credit')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'defaulted', 'cancelled')),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  total numeric(14, 2) NOT NULL DEFAULT 0 CHECK (total >= 0),
  deposit numeric(14, 2) NOT NULL DEFAULT 0 CHECK (deposit >= 0),
  frequency text CHECK (frequency IS NULL OR frequency IN ('weekly', 'monthly', 'custom')),
  credit_limit numeric(14, 2) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  used_adjustment numeric(14, 2) NOT NULL DEFAULT 0 CHECK (used_adjustment >= 0),
  scope text[] NOT NULL DEFAULT ARRAY[]::text[],
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 5 AND 2000),
  approved_by uuid NOT NULL REFERENCES public.users(id),
  cancelled_by uuid REFERENCES public.users(id),
  cancel_reason text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES public.invoices (tenant_id, id) ON DELETE RESTRICT,
  CHECK (mode <> 'installment' OR (invoice_id IS NOT NULL AND total > 0 AND deposit < total AND frequency IS NOT NULL)),
  CHECK (mode <> 'credit' OR credit_limit > 0),
  CHECK (status <> 'cancelled' OR (cancelled_by IS NOT NULL AND length(btrim(coalesce(cancel_reason, ''))) >= 5))
);
CREATE INDEX payment_plans_patient_idx ON public.payment_plans (tenant_id, patient_id, status);
-- One active installment plan per invoice.
CREATE UNIQUE INDEX payment_plans_active_invoice_idx ON public.payment_plans (tenant_id, invoice_id)
  WHERE mode = 'installment' AND status = 'active';

CREATE TABLE public.payment_plan_installments (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  plan_id uuid NOT NULL,
  sequence integer NOT NULL CHECK (sequence BETWEEN 1 AND 60),
  due_on date NOT NULL,
  amount numeric(14, 2) NOT NULL CHECK (amount > 0),
  UNIQUE (plan_id, sequence),
  FOREIGN KEY (tenant_id, plan_id) REFERENCES public.payment_plans (tenant_id, id) ON DELETE RESTRICT
);
CREATE TRIGGER payment_plan_installments_immutable
  BEFORE UPDATE OR DELETE ON public.payment_plan_installments
  FOR EACH ROW EXECUTE FUNCTION app.reject_immutable_mutation();

-- ---------------------------------------------------------------- financial exceptions
CREATE TABLE public.financial_exceptions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  kind text NOT NULL CHECK (kind IN ('emergency', 'financial')),
  routing_codes text[] NOT NULL DEFAULT ARRAY[]::text[],
  amount numeric(14, 2) CHECK (amount IS NULL OR amount > 0),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 2000),
  expires_at timestamptz NOT NULL,
  approved_by uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_by uuid REFERENCES public.users(id),
  revoke_reason text,
  UNIQUE (tenant_id, id),
  CHECK (expires_at > created_at),
  CHECK (kind <> 'emergency' OR expires_at <= created_at + interval '24 hours 1 minute'),
  CHECK (kind <> 'financial' OR expires_at <= created_at + interval '30 days 1 minute'),
  -- An emergency exception names the departments it is for.
  CHECK (kind <> 'emergency' OR cardinality(routing_codes) > 0),
  CHECK (revoked_at IS NULL OR (revoked_by IS NOT NULL AND length(btrim(coalesce(revoke_reason, ''))) >= 5))
);
CREATE INDEX financial_exceptions_patient_idx ON public.financial_exceptions (tenant_id, patient_id, expires_at DESC);

-- ---------------------------------------------------------------- how a request was cleared
ALTER TABLE public.department_requests
  ADD COLUMN IF NOT EXISTS payment_cover_kind text,
  ADD COLUMN IF NOT EXISTS payment_cover_id uuid,
  ADD COLUMN IF NOT EXISTS payment_covered_amount numeric(14, 2);

ALTER TABLE public.department_requests DROP CONSTRAINT IF EXISTS department_requests_payment_clearance_check;
ALTER TABLE public.department_requests ADD CONSTRAINT department_requests_payment_clearance_check
  CHECK (
    payment_clearance IS NULL
    OR (payment_clearance IN ('overridden', 'urgent-bypass', 'insurance-authorized', 'credit-authorized', 'payment-plan', 'exception')
        AND payment_cleared_at IS NOT NULL
        AND (payment_clearance <> 'overridden'
             OR (payment_cleared_by IS NOT NULL AND length(btrim(coalesce(payment_clearance_note, ''))) >= 3)))
  );
ALTER TABLE public.department_requests DROP CONSTRAINT IF EXISTS department_requests_payment_cover_check;
ALTER TABLE public.department_requests ADD CONSTRAINT department_requests_payment_cover_check
  CHECK (
    (payment_cover_kind IS NULL AND payment_cover_id IS NULL AND payment_covered_amount IS NULL)
    OR (payment_cover_kind IN ('insurance', 'credit', 'plan', 'exception') AND payment_cover_id IS NOT NULL AND payment_covered_amount >= 0)
  );
CREATE INDEX IF NOT EXISTS department_requests_cover_idx
  ON public.department_requests (tenant_id, payment_cover_kind, payment_cover_id) WHERE payment_cover_id IS NOT NULL;

ALTER TABLE public.department_request_events DROP CONSTRAINT IF EXISTS department_request_events_event_check;
ALTER TABLE public.department_request_events ADD CONSTRAINT department_request_events_event_check
  CHECK (event IN (
    'created','status-changed','assigned','reassigned','priority-changed','due-date-changed','note','escalated',
    'stage-changed','invoice-linked','payment-overridden','payment-bypassed','payment-covered'
  ));

-- ---------------------------------------------------------------- row-level security
ALTER TABLE public.insurance_authorizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.insurance_authorizations FORCE ROW LEVEL SECURITY;
CREATE POLICY insurance_authorizations_read ON public.insurance_authorizations FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff'
  AND app.has_any_role(ARRAY['finance', 'billing_officer', 'facility_finance_manager', 'facility_admin', 'receptionist'])
);
CREATE POLICY insurance_authorizations_insert ON public.insurance_authorizations FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff'
  AND app.has_any_role(ARRAY['finance', 'billing_officer', 'facility_finance_manager', 'facility_admin', 'receptionist'])
);
CREATE POLICY insurance_authorizations_update ON public.insurance_authorizations FOR UPDATE USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff'
  AND app.has_any_role(ARRAY['finance', 'billing_officer', 'facility_finance_manager', 'facility_admin'])
) WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff'
  AND app.has_any_role(ARRAY['finance', 'billing_officer', 'facility_finance_manager', 'facility_admin'])
);

ALTER TABLE public.payment_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY payment_plans_read ON public.payment_plans FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff'
  AND app.has_any_role(ARRAY['finance', 'billing_officer', 'facility_finance_manager', 'facility_admin'])
);
CREATE POLICY payment_plans_insert ON public.payment_plans FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff'
  AND app.has_any_role(ARRAY['finance', 'facility_finance_manager', 'facility_admin'])
);
CREATE POLICY payment_plans_update ON public.payment_plans FOR UPDATE USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff'
  AND app.has_any_role(ARRAY['finance', 'facility_finance_manager', 'facility_admin'])
) WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff'
  AND app.has_any_role(ARRAY['finance', 'facility_finance_manager', 'facility_admin'])
);

ALTER TABLE public.payment_plan_installments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_plan_installments FORCE ROW LEVEL SECURITY;
CREATE POLICY payment_plan_installments_read ON public.payment_plan_installments FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff'
  AND app.has_any_role(ARRAY['finance', 'billing_officer', 'facility_finance_manager', 'facility_admin'])
);
CREATE POLICY payment_plan_installments_insert ON public.payment_plan_installments FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff'
  AND app.has_any_role(ARRAY['finance', 'facility_finance_manager', 'facility_admin'])
);

-- Clinical staff record emergency exceptions; finance staff record financial ones and may revoke any.
ALTER TABLE public.financial_exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_exceptions FORCE ROW LEVEL SECURITY;
CREATE POLICY financial_exceptions_read ON public.financial_exceptions FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff'
  AND app.has_any_role(ARRAY['finance', 'billing_officer', 'facility_finance_manager', 'facility_admin', 'clinician', 'specialist_clinician', 'nurse'])
);
CREATE POLICY financial_exceptions_insert ON public.financial_exceptions FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff'
  AND (
    (kind = 'emergency' AND app.has_any_role(ARRAY['clinician', 'specialist_clinician']))
    OR (kind = 'financial' AND app.has_any_role(ARRAY['finance', 'facility_finance_manager', 'facility_admin']))
  )
);
CREATE POLICY financial_exceptions_update ON public.financial_exceptions FOR UPDATE USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff'
  AND app.has_any_role(ARRAY['finance', 'facility_finance_manager', 'facility_admin'])
) WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff'
  AND app.has_any_role(ARRAY['finance', 'facility_finance_manager', 'facility_admin'])
);

GRANT SELECT, INSERT, UPDATE ON public.insurance_authorizations TO medveris_runtime;
GRANT SELECT, INSERT, UPDATE ON public.payment_plans TO medveris_runtime;
GRANT SELECT, INSERT ON public.payment_plan_installments TO medveris_runtime;
GRANT SELECT, INSERT, UPDATE ON public.financial_exceptions TO medveris_runtime;
GRANT SELECT ON public.insurance_authorizations, public.payment_plans, public.payment_plan_installments, public.financial_exceptions TO medveris_exchange;

-- ---------------------------------------------------------------- cover facts for the gate
SET LOCAL ROLE medveris_exchange;

-- What can clear one request beyond its linked invoice's payments: the best in-scope insurer
-- authorization and credit plan (with remaining amounts, derived from what earlier requests used),
-- an active exception, and the installment plan on the linked invoice. Bound to the caller's facility.
CREATE OR REPLACE FUNCTION app.department_request_cover_facts(p_request uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH r AS (
    SELECT id, tenant_id, patient_id, routing_code, invoice_id
      FROM public.department_requests
     WHERE id = p_request AND tenant_id = app.current_tenant() AND app.actor_kind() = 'staff'
  )
  SELECT jsonb_build_object(
    'insurance', (
      SELECT jsonb_build_object(
        'id', a.id, 'status', a.status, 'coverage_limit', a.coverage_limit, 'scope', a.scope, 'valid_until', a.valid_until,
        'used_amount', a.used_adjustment + coalesce((
          SELECT sum(d.payment_covered_amount) FROM public.department_requests d
           WHERE d.tenant_id = a.tenant_id AND d.payment_cover_kind = 'insurance' AND d.payment_cover_id = a.id AND d.id <> r.id), 0))
        FROM public.insurance_authorizations a
       WHERE a.tenant_id = r.tenant_id AND a.patient_id = r.patient_id
         AND a.status IN ('requested', 'eligibility_verified', 'authorized', 'partially_authorized')
         AND (cardinality(a.scope) = 0 OR r.routing_code = ANY (a.scope))
         AND (a.valid_until IS NULL OR a.valid_until >= current_date)
       ORDER BY (a.status IN ('authorized', 'partially_authorized')) DESC, a.created_at DESC
       LIMIT 1),
    'credit', (
      SELECT jsonb_build_object(
        'id', p.id, 'status', p.status, 'credit_limit', p.credit_limit, 'scope', p.scope,
        'used_amount', p.used_adjustment + coalesce((
          SELECT sum(d.payment_covered_amount) FROM public.department_requests d
           WHERE d.tenant_id = p.tenant_id AND d.payment_cover_kind = 'credit' AND d.payment_cover_id = p.id AND d.id <> r.id), 0))
        FROM public.payment_plans p
       WHERE p.tenant_id = r.tenant_id AND p.patient_id = r.patient_id AND p.mode = 'credit' AND p.status = 'active'
         AND (cardinality(p.scope) = 0 OR r.routing_code = ANY (p.scope))
       ORDER BY p.created_at DESC
       LIMIT 1),
    'exception', (
      SELECT jsonb_build_object('id', e.id, 'kind', e.kind, 'amount', e.amount, 'expires_at', e.expires_at)
        FROM public.financial_exceptions e
       WHERE e.tenant_id = r.tenant_id AND e.patient_id = r.patient_id AND e.revoked_at IS NULL AND e.expires_at > now()
         AND (cardinality(e.routing_codes) = 0 OR r.routing_code = ANY (e.routing_codes))
       ORDER BY e.amount IS NULL DESC, e.expires_at DESC
       LIMIT 1),
    'plan', (
      SELECT jsonb_build_object(
        'id', p.id, 'deposit', p.deposit,
        'installments', coalesce((SELECT jsonb_agg(jsonb_build_object('sequence', i.sequence, 'due_on', i.due_on, 'amount', i.amount) ORDER BY i.sequence)
                                    FROM public.payment_plan_installments i WHERE i.plan_id = p.id), '[]'::jsonb))
        FROM public.payment_plans p
       WHERE p.tenant_id = r.tenant_id AND p.invoice_id = r.invoice_id AND p.mode = 'installment' AND p.status = 'active'
       LIMIT 1)
  )
  FROM r;
$$;

REVOKE ALL ON FUNCTION app.department_request_cover_facts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.department_request_cover_facts(uuid) TO medveris_runtime;

RESET ROLE;

COMMIT;

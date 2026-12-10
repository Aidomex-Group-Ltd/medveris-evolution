-- 186: ward accommodation tiers and bed-day billing (HMS parity).
--
-- A facility prices inpatient stays by accommodation tier (HMS: Basic 30,000, Standard 40,000,
-- Premium 100,000 UGX a night). Each ward is put on a tier. When a patient moves into a bed, the
-- tier's nightly rate is snapshotted into a stay period; moving to a ward on another tier closes the
-- period at the old rate and opens one at the new rate. Discharge closes the last period.
--
-- Billing: finance turns a closed stay into one invoice (source_kind 'accommodation', source_id =
-- the admission). The existing one-invoice-per-source index makes it idempotent. Clinicians close
-- stays; they do not gain the right to create invoices.
--
-- Additive: wards without a tier and admissions without periods behave exactly as before.

BEGIN;

CREATE TABLE public.accommodation_tiers (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  code text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{1,30}$'),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  nightly_rate numeric(14, 2) NOT NULL CHECK (nightly_rate > 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  included_services text[] NOT NULL DEFAULT ARRAY[]::text[],
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);

ALTER TABLE public.wards ADD COLUMN IF NOT EXISTS tier_id uuid;
ALTER TABLE public.wards DROP CONSTRAINT IF EXISTS wards_tier_fk;
ALTER TABLE public.wards ADD CONSTRAINT wards_tier_fk
  FOREIGN KEY (tenant_id, tier_id) REFERENCES public.accommodation_tiers (tenant_id, id) ON DELETE RESTRICT;

CREATE TABLE public.admission_stay_periods (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  admission_id uuid NOT NULL REFERENCES public.admissions(id),
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  ward_id uuid NOT NULL REFERENCES public.wards(id),
  tier_id uuid NOT NULL,
  tier_name text NOT NULL,
  nightly_rate numeric(14, 2) NOT NULL CHECK (nightly_rate > 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  end_reason text CHECK (end_reason IS NULL OR end_reason IN ('category-change', 'discharged', 'transferred-out', 'deceased', 'cancelled')),
  created_by uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, tier_id) REFERENCES public.accommodation_tiers (tenant_id, id) ON DELETE RESTRICT,
  CHECK (ended_at IS NULL OR ended_at >= started_at),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);
-- At most one open period per admission.
CREATE UNIQUE INDEX admission_stay_periods_open_idx ON public.admission_stay_periods (admission_id) WHERE ended_at IS NULL;
CREATE INDEX admission_stay_periods_admission_idx ON public.admission_stay_periods (tenant_id, admission_id, started_at);

-- A closed period is final: only the open period may be updated, and only to close it.
CREATE OR REPLACE FUNCTION app.reject_stay_period_rewrite() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.ended_at IS NOT NULL
     OR NEW.nightly_rate <> OLD.nightly_rate OR NEW.started_at <> OLD.started_at OR NEW.tier_id <> OLD.tier_id
     OR NEW.admission_id <> OLD.admission_id OR NEW.ward_id <> OLD.ward_id THEN
    RAISE EXCEPTION 'immutable_audit_or_version_row' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER admission_stay_periods_close_only
  BEFORE UPDATE OR DELETE ON public.admission_stay_periods
  FOR EACH ROW EXECUTE FUNCTION app.reject_stay_period_rewrite();

ALTER TABLE public.invoices DROP CONSTRAINT IF EXISTS invoices_source_kind_check;
ALTER TABLE public.invoices ADD CONSTRAINT invoices_source_kind_check
  CHECK (source_kind = ANY (ARRAY['care', 'pharmacy-pos', 'diagnostics', 'registration', 'agreement', 'accommodation', 'other']));

-- ---------------------------------------------------------------- row-level security
ALTER TABLE public.accommodation_tiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accommodation_tiers FORCE ROW LEVEL SECURITY;
CREATE POLICY accommodation_tiers_read ON public.accommodation_tiers FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.actor_kind() IN ('staff', 'system')
);
CREATE POLICY accommodation_tiers_insert ON public.accommodation_tiers FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['facility_admin', 'facility_finance_manager'])
);
CREATE POLICY accommodation_tiers_update ON public.accommodation_tiers FOR UPDATE USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['facility_admin', 'facility_finance_manager'])
) WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['facility_admin', 'facility_finance_manager'])
);

ALTER TABLE public.admission_stay_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admission_stay_periods FORCE ROW LEVEL SECURITY;
CREATE POLICY admission_stay_periods_read ON public.admission_stay_periods FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff'
  AND app.has_any_role(ARRAY['clinician', 'nurse', 'finance', 'billing_officer', 'facility_finance_manager', 'facility_admin'])
);
CREATE POLICY admission_stay_periods_insert ON public.admission_stay_periods FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse', 'facility_admin'])
);
CREATE POLICY admission_stay_periods_update ON public.admission_stay_periods FOR UPDATE USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse', 'facility_admin'])
) WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse', 'facility_admin'])
);

GRANT SELECT, INSERT, UPDATE ON public.accommodation_tiers TO medveris_runtime;
GRANT SELECT, INSERT, UPDATE ON public.admission_stay_periods TO medveris_runtime;

COMMIT;

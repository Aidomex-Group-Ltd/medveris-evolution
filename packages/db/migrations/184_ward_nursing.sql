-- 184: ward nursing (HMS parity): observations with NEWS2, nursing notes, care plans with
-- reviews, SBAR handover with acknowledgement, and entered-in-error corrections.
--
-- Observations store the NEWS2 score computed by packages/domain (nursing.ts) at the time they were
-- taken, so the chart shows what the nurse saw and the response it prompted. Nothing is deleted: a
-- wrong observation, note or fluid entry is marked entered-in-error with a reason and an author.
--
-- Ward care plans are separate from programme care plans (public.care_plans, tied to a chronic-care
-- enrolment with JSON goals): a ward plan is one nursing problem with a goal, interventions, a
-- priority and a review cycle, and every review is kept.
--
-- Access follows the existing ward tables: clinicians and nurses (and roles implying them: midwife,
-- ward_manager, medical_director) in the admission's facility.
--
-- Additive: new tables and nullable or defaulted columns only.

BEGIN;

-- ---------------------------------------------------------------- observations
CREATE TABLE public.nursing_observations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  admission_id uuid NOT NULL REFERENCES public.admissions(id),
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  taken_at timestamptz NOT NULL,
  respiratory_rate numeric(4, 1) CHECK (respiratory_rate BETWEEN 2 AND 90),
  spo2 numeric(4, 1) CHECK (spo2 BETWEEN 40 AND 100),
  spo2_scale smallint NOT NULL DEFAULT 1 CHECK (spo2_scale IN (1, 2)),
  on_oxygen boolean,
  oxygen_flow numeric(4, 1) CHECK (oxygen_flow BETWEEN 0 AND 60),
  oxygen_device text CHECK (oxygen_device IS NULL OR length(oxygen_device) <= 60),
  bp_systolic numeric(4, 0) CHECK (bp_systolic BETWEEN 40 AND 300),
  bp_diastolic numeric(4, 0) CHECK (bp_diastolic BETWEEN 20 AND 200),
  pulse_bpm numeric(4, 0) CHECK (pulse_bpm BETWEEN 20 AND 260),
  consciousness text CHECK (consciousness IN ('A', 'C', 'V', 'P', 'U')),
  temperature_c numeric(4, 1) CHECK (temperature_c BETWEEN 25 AND 45),
  pain_score smallint CHECK (pain_score BETWEEN 0 AND 10),
  blood_glucose numeric(4, 1) CHECK (blood_glucose BETWEEN 0.5 AND 40),
  notes text CHECK (notes IS NULL OR length(notes) <= 1000),
  news2_total smallint NOT NULL CHECK (news2_total BETWEEN 0 AND 20),
  news2_risk text NOT NULL CHECK (news2_risk IN ('low', 'low_medium', 'medium', 'high')),
  news2_complete boolean NOT NULL,
  interval_minutes integer NOT NULL CHECK (interval_minutes IN (15, 60, 240, 720)),
  status text NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'entered-in-error')),
  error_reason text,
  error_by uuid REFERENCES public.users(id),
  error_at timestamptz,
  recorded_by uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((bp_systolic IS NULL) = (bp_diastolic IS NULL)),
  CHECK (bp_diastolic IS NULL OR bp_diastolic < bp_systolic),
  CHECK (status = 'recorded' OR (length(btrim(error_reason)) >= 5 AND error_by IS NOT NULL AND error_at IS NOT NULL))
);
CREATE INDEX nursing_observations_admission_idx ON public.nursing_observations (admission_id, taken_at DESC);

-- ---------------------------------------------------------------- nursing notes
CREATE TABLE public.nursing_notes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  admission_id uuid NOT NULL REFERENCES public.admissions(id),
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  note_type text NOT NULL CHECK (note_type IN ('progress', 'assessment', 'procedure', 'communication', 'incident', 'admission', 'discharge')),
  shift text NOT NULL CHECK (shift IN ('day', 'evening', 'night')),
  body text NOT NULL CHECK (length(btrim(body)) >= 5 AND length(body) <= 4000),
  status text NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'entered-in-error')),
  error_reason text,
  error_by uuid REFERENCES public.users(id),
  error_at timestamptz,
  author_id uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status = 'recorded' OR (length(btrim(error_reason)) >= 5 AND error_by IS NOT NULL AND error_at IS NOT NULL))
);
CREATE INDEX nursing_notes_admission_idx ON public.nursing_notes (admission_id, created_at DESC);

-- ---------------------------------------------------------------- ward care plans
CREATE TABLE public.nursing_care_plans (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  admission_id uuid NOT NULL REFERENCES public.admissions(id),
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  problem text NOT NULL CHECK (length(btrim(problem)) >= 3 AND length(problem) <= 200),
  goal text NOT NULL CHECK (length(btrim(goal)) >= 3 AND length(goal) <= 600),
  interventions text NOT NULL CHECK (length(btrim(interventions)) >= 5 AND length(interventions) <= 2000),
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('high', 'medium', 'low')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'resolved', 'discontinued')),
  review_due date,
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX nursing_care_plans_admission_idx ON public.nursing_care_plans (admission_id, status);

CREATE TABLE public.nursing_care_plan_reviews (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  care_plan_id uuid NOT NULL,
  progress text NOT NULL CHECK (progress IN ('improving', 'unchanged', 'deteriorating', 'goal_met')),
  evaluation text NOT NULL CHECK (length(btrim(evaluation)) >= 5 AND length(evaluation) <= 2000),
  interventions text CHECK (interventions IS NULL OR length(interventions) <= 2000),
  status text NOT NULL CHECK (status IN ('active', 'resolved', 'discontinued')),
  next_review date,
  reviewed_by uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, care_plan_id) REFERENCES public.nursing_care_plans (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX nursing_care_plan_reviews_plan_idx ON public.nursing_care_plan_reviews (care_plan_id, created_at DESC);
CREATE TRIGGER nursing_care_plan_reviews_immutable
  BEFORE UPDATE OR DELETE ON public.nursing_care_plan_reviews
  FOR EACH ROW EXECUTE FUNCTION app.reject_immutable_mutation();

-- ---------------------------------------------------------------- SBAR handover
ALTER TABLE public.nursing_handoffs
  ADD COLUMN IF NOT EXISTS shift text,
  ADD COLUMN IF NOT EXISTS situation text,
  ADD COLUMN IF NOT EXISTS background text,
  ADD COLUMN IF NOT EXISTS assessment text,
  ADD COLUMN IF NOT EXISTS recommendation text,
  ADD COLUMN IF NOT EXISTS pending_tasks text,
  ADD COLUMN IF NOT EXISTS acknowledged_at timestamptz,
  ADD COLUMN IF NOT EXISTS acknowledged_by uuid REFERENCES public.users(id);
ALTER TABLE public.nursing_handoffs DROP CONSTRAINT IF EXISTS nursing_handoffs_shift_check;
ALTER TABLE public.nursing_handoffs ADD CONSTRAINT nursing_handoffs_shift_check CHECK (shift IS NULL OR shift IN ('day', 'evening', 'night'));
-- Only the addressee acknowledges a handover; the sender cannot acknowledge their own.
ALTER TABLE public.nursing_handoffs DROP CONSTRAINT IF EXISTS nursing_handoffs_acknowledged_check;
ALTER TABLE public.nursing_handoffs ADD CONSTRAINT nursing_handoffs_acknowledged_check
  CHECK (acknowledged_at IS NULL OR (acknowledged_by = to_user_id AND acknowledged_by <> from_user_id));

-- ---------------------------------------------------------------- fluid balance corrections
ALTER TABLE public.fluid_balance_entries
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'recorded',
  ADD COLUMN IF NOT EXISTS error_reason text,
  ADD COLUMN IF NOT EXISTS error_by uuid REFERENCES public.users(id),
  ADD COLUMN IF NOT EXISTS error_at timestamptz;
ALTER TABLE public.fluid_balance_entries DROP CONSTRAINT IF EXISTS fluid_balance_entries_status_check;
ALTER TABLE public.fluid_balance_entries ADD CONSTRAINT fluid_balance_entries_status_check
  CHECK (status = 'recorded' OR (status = 'entered-in-error' AND length(btrim(error_reason)) >= 5 AND error_by IS NOT NULL AND error_at IS NOT NULL));

-- ---------------------------------------------------------------- row-level security
ALTER TABLE public.nursing_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nursing_observations FORCE ROW LEVEL SECURITY;
CREATE POLICY nursing_observations_read ON public.nursing_observations FOR SELECT USING (
  (tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['clinician', 'nurse'])) OR patient_id = app.current_patient()
);
CREATE POLICY nursing_observations_insert ON public.nursing_observations FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse'])
);
CREATE POLICY nursing_observations_update ON public.nursing_observations FOR UPDATE USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse'])
) WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse'])
);

ALTER TABLE public.nursing_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nursing_notes FORCE ROW LEVEL SECURITY;
CREATE POLICY nursing_notes_read ON public.nursing_notes FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['clinician', 'nurse'])
);
CREATE POLICY nursing_notes_insert ON public.nursing_notes FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse'])
);
CREATE POLICY nursing_notes_update ON public.nursing_notes FOR UPDATE USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse'])
) WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse'])
);

ALTER TABLE public.nursing_care_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nursing_care_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY nursing_care_plans_read ON public.nursing_care_plans FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['clinician', 'nurse'])
);
CREATE POLICY nursing_care_plans_insert ON public.nursing_care_plans FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse'])
);
CREATE POLICY nursing_care_plans_update ON public.nursing_care_plans FOR UPDATE USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse'])
) WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse'])
);

ALTER TABLE public.nursing_care_plan_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nursing_care_plan_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY nursing_care_plan_reviews_read ON public.nursing_care_plan_reviews FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['clinician', 'nurse'])
);
CREATE POLICY nursing_care_plan_reviews_insert ON public.nursing_care_plan_reviews FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse'])
);

GRANT SELECT, INSERT, UPDATE ON public.nursing_observations TO medveris_runtime;
GRANT SELECT, INSERT, UPDATE ON public.nursing_notes TO medveris_runtime;
GRANT SELECT, INSERT, UPDATE ON public.nursing_care_plans TO medveris_runtime;
GRANT SELECT, INSERT ON public.nursing_care_plan_reviews TO medveris_runtime;

COMMIT;

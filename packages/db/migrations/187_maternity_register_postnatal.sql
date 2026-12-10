-- 187: maternity register and postnatal care (HMS parity).
--
-- The pregnancy register on maternity_episodes gains the dating and history HMS records (LMP,
-- abortions, living children, previous caesareans) and the booking tests (Hb, blood group, rhesus,
-- HIV, syphilis), from which registration risk factors are derived. Postnatal contacts follow the
-- WHO schedule (within 24 hours, day 3, days 7–14, 6 weeks); each is recorded once per episode.
--
-- Additive: new nullable columns and a new table. Access follows the other maternity tables
-- (clinicians and nurses, including roles implying them such as midwives).

BEGIN;

ALTER TABLE public.maternity_episodes
  ADD COLUMN IF NOT EXISTS lmp_date date,
  ADD COLUMN IF NOT EXISTS abortions smallint CHECK (abortions IS NULL OR abortions BETWEEN 0 AND 25),
  ADD COLUMN IF NOT EXISTS living_children smallint CHECK (living_children IS NULL OR living_children BETWEEN 0 AND 25),
  ADD COLUMN IF NOT EXISTS previous_caesareans smallint CHECK (previous_caesareans IS NULL OR previous_caesareans BETWEEN 0 AND 25),
  ADD COLUMN IF NOT EXISTS hb_gdl numeric(4, 1) CHECK (hb_gdl IS NULL OR hb_gdl BETWEEN 2 AND 22),
  ADD COLUMN IF NOT EXISTS blood_group text CHECK (blood_group IS NULL OR blood_group IN ('A', 'B', 'AB', 'O')),
  ADD COLUMN IF NOT EXISTS rhesus text CHECK (rhesus IS NULL OR rhesus IN ('positive', 'negative')),
  ADD COLUMN IF NOT EXISTS hiv_status text CHECK (hiv_status IS NULL OR hiv_status IN ('not_done', 'negative', 'positive', 'unknown')),
  ADD COLUMN IF NOT EXISTS syphilis_status text CHECK (syphilis_status IS NULL OR syphilis_status IN ('not_done', 'negative', 'positive', 'unknown')),
  ADD COLUMN IF NOT EXISTS planned_place_of_birth text CHECK (planned_place_of_birth IS NULL OR length(planned_place_of_birth) <= 120),
  ADD COLUMN IF NOT EXISTS risk_factors text[] NOT NULL DEFAULT ARRAY[]::text[];

-- Antenatal contacts record fetal movements and reported danger signs (both raise red flags) and
-- keep the alerts computed at the contact.
ALTER TABLE public.antenatal_visits
  ADD COLUMN IF NOT EXISTS fetal_movements text CHECK (fetal_movements IS NULL OR fetal_movements IN ('present', 'reduced', 'not_yet')),
  ADD COLUMN IF NOT EXISTS danger_signs text CHECK (danger_signs IS NULL OR length(danger_signs) <= 500),
  ADD COLUMN IF NOT EXISTS alerts jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE public.postnatal_visits (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  episode_id uuid NOT NULL REFERENCES public.maternity_episodes(id),
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  contact text NOT NULL CHECK (contact IN ('within_24h', 'day_3', 'day_7_14', 'week_6')),
  visited_at timestamptz NOT NULL,
  bp_systolic smallint NOT NULL CHECK (bp_systolic BETWEEN 50 AND 260),
  bp_diastolic smallint NOT NULL CHECK (bp_diastolic BETWEEN 30 AND 180),
  temperature_c numeric(4, 1) CHECK (temperature_c IS NULL OR temperature_c BETWEEN 33 AND 43),
  pulse_bpm smallint CHECK (pulse_bpm IS NULL OR pulse_bpm BETWEEN 30 AND 220),
  uterus text CHECK (uterus IS NULL OR uterus IN ('contracted', 'boggy', 'not_palpable')),
  lochia text CHECK (lochia IS NULL OR lochia IN ('normal', 'heavy', 'offensive')),
  breasts text CHECK (breasts IS NULL OR breasts IN ('normal', 'engorged', 'cracked_nipples', 'mastitis')),
  perineum_wound text CHECK (perineum_wound IS NULL OR perineum_wound IN ('healing', 'infected', 'not_applicable')),
  mood text CHECK (mood IS NULL OR mood IN ('well', 'concern')),
  family_planning text CHECK (family_planning IS NULL OR length(family_planning) <= 200),
  baby_temperature_c numeric(4, 1) CHECK (baby_temperature_c IS NULL OR baby_temperature_c BETWEEN 30 AND 43),
  baby_weight_g integer CHECK (baby_weight_g IS NULL OR baby_weight_g BETWEEN 300 AND 9000),
  baby_feeding text CHECK (baby_feeding IS NULL OR baby_feeding IN ('exclusive_breastfeeding', 'mixed', 'replacement', 'poor')),
  cord text CHECK (cord IS NULL OR cord IN ('clean', 'infected', 'separated')),
  jaundice text CHECK (jaundice IS NULL OR jaundice IN ('no', 'yes')),
  immunisation text CHECK (immunisation IS NULL OR length(immunisation) <= 200),
  danger_signs text CHECK (danger_signs IS NULL OR length(danger_signs) <= 500),
  notes text CHECK (notes IS NULL OR length(notes) <= 1500),
  alerts jsonb NOT NULL DEFAULT '[]'::jsonb,
  recorded_by uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (bp_diastolic < bp_systolic),
  UNIQUE (episode_id, contact)
);
CREATE INDEX postnatal_visits_episode_idx ON public.postnatal_visits (episode_id, visited_at);
CREATE TRIGGER postnatal_visits_immutable
  BEFORE UPDATE OR DELETE ON public.postnatal_visits
  FOR EACH ROW EXECUTE FUNCTION app.reject_immutable_mutation();

ALTER TABLE public.postnatal_visits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.postnatal_visits FORCE ROW LEVEL SECURITY;
CREATE POLICY postnatal_visits_read ON public.postnatal_visits FOR SELECT USING (
  (tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['clinician', 'nurse'])) OR patient_id = app.current_patient()
);
CREATE POLICY postnatal_visits_insert ON public.postnatal_visits FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse'])
);

GRANT SELECT, INSERT ON public.postnatal_visits TO medveris_runtime;

COMMIT;

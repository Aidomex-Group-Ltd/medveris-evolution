-- 188: clinical consent (HMS parity).
--
-- Medveris already records consent to share records between facilities (consent_grants), a yes/no
-- consent flag on theatre cases and telehealth consent. This adds informed consent to care:
--   * seven consent categories (reference data, HMS wording and defaults);
--   * consent documents in versions with a content hash; a version is approved by someone other
--     than its author or submitter (medical director or facility administrator);
--   * requirements: which trigger (admission, procedure, transfusion, photography, research,
--     disclosure) needs which consent in which department, enforced or warned. With no rows for a
--     facility the API applies the HMS inpatient pilot policy;
--   * the patient's representatives (name, relationship, basis of authority, how it was checked);
--   * consent records with the decision, capacity, method, risks, benefits and alternatives explained,
--     witness and validity; signatures (drawn PNG, hashed); withdrawals; hash-chained events;
--   * emergency exceptions (at most 24 hours), reviewed by the medical director, never their own.
--
-- Records are never deleted: corrections are voids and supersessions with a reason.

BEGIN;

CREATE TABLE public.consent_categories (
  code text PRIMARY KEY CHECK (code ~ '^[a-z_]{3,40}$'),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('clinical', 'privacy', 'authorization', 'research', 'media')),
  description text NOT NULL,
  signature_required boolean NOT NULL,
  witness_required boolean NOT NULL,
  verification_required boolean NOT NULL,
  default_validity_days integer NOT NULL CHECK (default_validity_days BETWEEN 1 AND 3650),
  sort integer NOT NULL
);
INSERT INTO public.consent_categories (code, name, kind, description, signature_required, witness_required, verification_required, default_validity_days, sort) VALUES
  ('general_treatment', 'General consent to examination, care and treatment', 'clinical', 'Routine examination, nursing care, observations, ordinary medicines and investigations during an admission or episode of care.', true, false, false, 90, 10),
  ('procedure', 'Informed consent for a procedure or operation', 'clinical', 'A named procedure after its nature, purpose, benefits, material risks and alternatives, including doing nothing, have been explained.', true, false, false, 30, 20),
  ('transfusion', 'Consent to blood transfusion', 'clinical', 'Receiving blood or blood components after the reason, risks, benefits and alternatives have been explained. Refusal is recorded and respected.', true, true, false, 30, 30),
  ('privacy_notice', 'Patient information notice', 'privacy', 'The patient is told what health information is collected, why, who may receive it, how long it is kept, and their rights.', false, false, false, 365, 40),
  ('information_sharing', 'Authorization to share health information', 'authorization', 'Disclosure of named information to a named person or organisation for a stated purpose beyond direct care.', true, false, true, 180, 50),
  ('research', 'Consent to take part in research', 'research', 'Voluntary participation in a named, ethics-approved study. Declining does not affect care.', true, true, true, 365, 60),
  ('photography', 'Authorization for clinical photography, video or other media', 'media', 'Taking and using photographs or video for the stated uses only.', true, false, false, 365, 70);

CREATE TABLE public.consent_document_versions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  code text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9-]{1,30}$'),
  version integer NOT NULL CHECK (version > 0),
  category_code text NOT NULL REFERENCES public.consent_categories(code),
  language text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'lg')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 5 AND 200),
  body jsonb NOT NULL,
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'published', 'rejected', 'retired')),
  author_id uuid NOT NULL REFERENCES public.users(id),
  submitted_by uuid REFERENCES public.users(id),
  decided_by uuid REFERENCES public.users(id),
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code, language, version),
  UNIQUE (tenant_id, id),
  -- Four eyes: the approver is neither the author nor the submitter.
  CHECK (status <> 'published' OR (decided_by IS NOT NULL AND decided_by <> author_id AND decided_by IS DISTINCT FROM submitted_by))
);
-- One published version per document and language.
CREATE UNIQUE INDEX consent_document_versions_published_idx ON public.consent_document_versions (tenant_id, code, language) WHERE status = 'published';

CREATE TABLE public.consent_requirements (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  department text NOT NULL CHECK (department IN ('inpatient', 'outpatient', 'emergency', 'maternity', 'theatre')),
  trigger text NOT NULL CHECK (trigger IN ('admission', 'procedure', 'transfusion', 'photography', 'research', 'disclosure')),
  procedure_code text,
  category_code text NOT NULL REFERENCES public.consent_categories(code),
  mode text NOT NULL CHECK (mode IN ('enforce', 'warn', 'off')),
  emergency_exception boolean NOT NULL,
  grace_hours integer NOT NULL DEFAULT 0 CHECK (grace_hours BETWEEN 0 AND 168),
  note text,
  created_by uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
-- One rule per department, trigger and procedure code (a null code is the general rule).
CREATE UNIQUE INDEX consent_requirements_rule_idx ON public.consent_requirements (tenant_id, department, trigger, coalesce(procedure_code, ''));

CREATE TABLE public.consent_representatives (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 3 AND 120),
  relationship text NOT NULL CHECK (length(btrim(relationship)) BETWEEN 3 AND 60),
  authority_basis text NOT NULL CHECK (authority_basis IN ('parent_of_minor', 'legal_guardian', 'court_order', 'power_of_attorney', 'clinical_next_of_kin')),
  verification_method text NOT NULL CHECK (length(btrim(verification_method)) BETWEEN 3 AND 200),
  id_number text,
  phone text,
  document_id uuid,
  effective_from timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  revoked_reason text,
  created_by uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (expires_at IS NULL OR expires_at > effective_from),
  CHECK (authority_basis NOT IN ('court_order', 'power_of_attorney', 'legal_guardian') OR document_id IS NOT NULL)
);

CREATE TABLE public.consent_records (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  reference text NOT NULL,
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  category_code text NOT NULL REFERENCES public.consent_categories(code),
  document_version_id uuid,
  content_hash text,
  procedure_code text,
  procedure_id uuid,
  admission_id uuid REFERENCES public.admissions(id),
  status text NOT NULL CHECK (status IN ('presented', 'pending_signature', 'signed', 'verified', 'active', 'deferred', 'declined', 'withdrawn', 'expired', 'superseded', 'voided')),
  decision text CHECK (decision IN ('agree', 'decline', 'defer')),
  signer_type text CHECK (signer_type IN ('patient', 'representative')),
  representative_id uuid,
  capacity text CHECK (capacity IN ('has_capacity', 'lacks_capacity', 'minor', 'not_assessed')),
  method text CHECK (method IN ('digital', 'physical', 'verbal')),
  scan_document_id uuid,
  risks_explained text,
  benefits_explained text,
  alternatives_explained text,
  questions text,
  interpreter text,
  witness_name text,
  decision_note text,
  valid_from timestamptz,
  expires_at timestamptz,
  obtained_by uuid NOT NULL REFERENCES public.users(id),
  decided_at timestamptz,
  verified_by uuid REFERENCES public.users(id),
  verified_at timestamptz,
  status_reason text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, reference),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, document_version_id) REFERENCES public.consent_document_versions (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, representative_id) REFERENCES public.consent_representatives (tenant_id, id) ON DELETE RESTRICT,
  CHECK (category_code <> 'procedure' OR procedure_code IS NOT NULL OR procedure_id IS NOT NULL),
  CHECK (status NOT IN ('active', 'signed', 'verified') OR (decision = 'agree' AND expires_at IS NOT NULL)),
  CHECK (signer_type <> 'representative' OR representative_id IS NOT NULL),
  CHECK (status <> 'verified' OR verified_by IS NOT NULL)
);
CREATE INDEX consent_records_patient_idx ON public.consent_records (tenant_id, patient_id, category_code, status);

CREATE TABLE public.consent_signatures (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  consent_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('signer', 'witness')),
  name text NOT NULL,
  image_png bytea NOT NULL CHECK (octet_length(image_png) BETWEEN 200 AND 204800),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, consent_id) REFERENCES public.consent_records (tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (consent_id, role)
);

CREATE TABLE public.consent_withdrawals (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  consent_id uuid NOT NULL,
  scope text NOT NULL CHECK (scope IN ('full', 'partial')),
  scope_text text,
  requested_by text NOT NULL CHECK (requested_by IN ('patient', 'representative')),
  requester_name text NOT NULL,
  verification_method text NOT NULL,
  reason text,
  recorded_by uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, consent_id) REFERENCES public.consent_records (tenant_id, id) ON DELETE RESTRICT,
  CHECK (scope = 'full' OR length(btrim(coalesce(scope_text, ''))) >= 5)
);

CREATE TABLE public.consent_events (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  consent_id uuid NOT NULL,
  seq integer NOT NULL CHECK (seq > 0),
  action text NOT NULL,
  from_status text,
  to_status text,
  reason text,
  actor_id uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL,
  prev_hash text,
  hash text NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  FOREIGN KEY (tenant_id, consent_id) REFERENCES public.consent_records (tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (consent_id, seq)
);

CREATE TABLE public.consent_exceptions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  reference text NOT NULL,
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  trigger text NOT NULL CHECK (trigger IN ('admission', 'procedure', 'transfusion', 'photography', 'research', 'disclosure')),
  procedure_code text,
  admission_id uuid REFERENCES public.admissions(id),
  emergency text NOT NULL CHECK (length(btrim(emergency)) BETWEEN 10 AND 1000),
  intervention text NOT NULL CHECK (length(btrim(intervention)) BETWEEN 5 AND 500),
  reason_no_consent text NOT NULL CHECK (length(btrim(reason_no_consent)) BETWEEN 10 AND 1000),
  justification text NOT NULL CHECK (length(btrim(justification)) BETWEEN 10 AND 1000),
  hours integer NOT NULL CHECK (hours BETWEEN 1 AND 24),
  expires_at timestamptz NOT NULL,
  created_by uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid REFERENCES public.users(id),
  reviewed_at timestamptz,
  review_outcome text CHECK (review_outcome IN ('appropriate', 'concerns')),
  review_note text,
  UNIQUE (tenant_id, reference),
  CHECK (expires_at <= created_at + interval '24 hours 1 minute'),
  -- The medical director reviews an exception once, and never one they recorded.
  CHECK (reviewed_by IS NULL OR (reviewed_by <> created_by AND reviewed_at IS NOT NULL AND review_outcome IS NOT NULL))
);

CREATE TRIGGER consent_signatures_immutable BEFORE UPDATE OR DELETE ON public.consent_signatures FOR EACH ROW EXECUTE FUNCTION app.reject_immutable_mutation();
CREATE TRIGGER consent_withdrawals_immutable BEFORE UPDATE OR DELETE ON public.consent_withdrawals FOR EACH ROW EXECUTE FUNCTION app.reject_immutable_mutation();
CREATE TRIGGER consent_events_immutable BEFORE UPDATE OR DELETE ON public.consent_events FOR EACH ROW EXECUTE FUNCTION app.reject_immutable_mutation();

-- ---------------------------------------------------------------- row-level security
ALTER TABLE public.consent_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consent_categories FORCE ROW LEVEL SECURITY;
CREATE POLICY consent_categories_read ON public.consent_categories FOR SELECT USING (true);

ALTER TABLE public.consent_document_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consent_document_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY consent_document_versions_read ON public.consent_document_versions FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff'
);
CREATE POLICY consent_document_versions_insert ON public.consent_document_versions FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['medical_director', 'facility_admin'])
);
CREATE POLICY consent_document_versions_update ON public.consent_document_versions FOR UPDATE USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['medical_director', 'facility_admin'])
) WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['medical_director', 'facility_admin'])
);

ALTER TABLE public.consent_requirements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consent_requirements FORCE ROW LEVEL SECURITY;
CREATE POLICY consent_requirements_read ON public.consent_requirements FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff'
);
CREATE POLICY consent_requirements_write ON public.consent_requirements FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['medical_director', 'facility_admin'])
);
CREATE POLICY consent_requirements_update ON public.consent_requirements FOR UPDATE USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['medical_director', 'facility_admin'])
) WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['medical_director', 'facility_admin'])
);

-- Clinical consent is read and recorded by clinical staff; the patient reads their own.
ALTER TABLE public.consent_representatives ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consent_representatives FORCE ROW LEVEL SECURITY;
CREATE POLICY consent_representatives_read ON public.consent_representatives FOR SELECT USING (
  (tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['clinician', 'nurse', 'records', 'facility_admin'])) OR patient_id = app.current_patient()
);
CREATE POLICY consent_representatives_insert ON public.consent_representatives FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse', 'records'])
);
CREATE POLICY consent_representatives_update ON public.consent_representatives FOR UPDATE USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse', 'records'])
) WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse', 'records'])
);

ALTER TABLE public.consent_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consent_records FORCE ROW LEVEL SECURITY;
CREATE POLICY consent_records_read ON public.consent_records FOR SELECT USING (
  (tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['clinician', 'nurse', 'records', 'facility_admin'])) OR patient_id = app.current_patient()
);
CREATE POLICY consent_records_insert ON public.consent_records FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse'])
);
CREATE POLICY consent_records_update ON public.consent_records FOR UPDATE USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse', 'records'])
) WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse', 'records'])
);

ALTER TABLE public.consent_signatures ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consent_signatures FORCE ROW LEVEL SECURITY;
CREATE POLICY consent_signatures_read ON public.consent_signatures FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['clinician', 'nurse', 'records', 'facility_admin'])
);
CREATE POLICY consent_signatures_insert ON public.consent_signatures FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse'])
);

ALTER TABLE public.consent_withdrawals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consent_withdrawals FORCE ROW LEVEL SECURITY;
CREATE POLICY consent_withdrawals_read ON public.consent_withdrawals FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['clinician', 'nurse', 'records', 'facility_admin'])
);
CREATE POLICY consent_withdrawals_insert ON public.consent_withdrawals FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse', 'records'])
);

ALTER TABLE public.consent_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consent_events FORCE ROW LEVEL SECURITY;
CREATE POLICY consent_events_read ON public.consent_events FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['clinician', 'nurse', 'records', 'facility_admin', 'auditor'])
);
CREATE POLICY consent_events_insert ON public.consent_events FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff'
);

ALTER TABLE public.consent_exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consent_exceptions FORCE ROW LEVEL SECURITY;
CREATE POLICY consent_exceptions_read ON public.consent_exceptions FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['clinician', 'nurse', 'facility_admin', 'medical_director'])
);
CREATE POLICY consent_exceptions_insert ON public.consent_exceptions FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'specialist_clinician'])
);
CREATE POLICY consent_exceptions_update ON public.consent_exceptions FOR UPDATE USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['medical_director'])
) WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['medical_director'])
);

GRANT SELECT ON public.consent_categories TO medveris_runtime;
GRANT SELECT, INSERT, UPDATE ON public.consent_document_versions, public.consent_requirements, public.consent_representatives, public.consent_records, public.consent_exceptions TO medveris_runtime;
GRANT SELECT, INSERT ON public.consent_signatures, public.consent_withdrawals, public.consent_events TO medveris_runtime;

COMMIT;

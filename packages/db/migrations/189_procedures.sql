-- 189: procedures catalogue and execution (HMS parity).
--
-- Each facility keeps a procedures catalogue: who may perform each procedure, whether it needs approval,
-- an order, consent or supervision, its risk class, an optional privilege code (privilege_catalog), and
-- its documentation form. The medical director edits entries (with optimistic locking and a reason);
-- every change is kept as a version. A facility administrator may withdraw an entry.
--
-- A procedure record follows requested -> approved -> scheduled -> in_progress -> completed -> reviewed
-- (or cancelled / deferred). Documentation is validated against the catalogue form at the version the
-- record started with. Supervised procedures are countersigned by the named supervisor. Every action is
-- an append-only event. Records are corrected by amendment with a reason, never deleted.

BEGIN;

CREATE TABLE public.procedure_catalog (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  code text NOT NULL CHECK (code ~ '^[A-Z]{2,5}-[A-Z0-9]{1,10}$'),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 3 AND 160),
  discipline text NOT NULL CHECK (discipline IN ('nursing', 'midwifery', 'clinical', 'medical')),
  category text,
  eligible_roles text[] NOT NULL CHECK (cardinality(eligible_roles) > 0),
  requires_approval boolean NOT NULL DEFAULT false,
  requires_order boolean NOT NULL DEFAULT false,
  requires_consent boolean NOT NULL DEFAULT false,
  supervision text NOT NULL DEFAULT 'none' CHECK (supervision IN ('none', 'indirect', 'direct')),
  risk_class text NOT NULL CHECK (risk_class IN ('low', 'moderate', 'high')),
  privilege_code text,
  form jsonb NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn')),
  version integer NOT NULL DEFAULT 1,
  updated_by uuid REFERENCES public.users(id),
  change_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);

CREATE TABLE public.procedure_catalog_versions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  catalog_id uuid NOT NULL,
  version integer NOT NULL,
  snapshot jsonb NOT NULL,
  changed_by uuid REFERENCES public.users(id),
  change_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, catalog_id) REFERENCES public.procedure_catalog (tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (catalog_id, version)
);

CREATE TABLE public.procedure_records (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  reference text NOT NULL,
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  admission_id uuid REFERENCES public.admissions(id),
  encounter_id uuid REFERENCES public.encounters(id),
  catalog_id uuid NOT NULL,
  catalog_version integer NOT NULL,
  code text NOT NULL,
  status text NOT NULL CHECK (status IN ('requested', 'approved', 'scheduled', 'in_progress', 'completed', 'reviewed', 'cancelled', 'deferred')),
  indication text NOT NULL CHECK (length(btrim(indication)) BETWEEN 3 AND 2000),
  requested_by uuid NOT NULL REFERENCES public.users(id),
  ordered_by uuid REFERENCES public.users(id),
  approved_by uuid REFERENCES public.users(id),
  scheduled_for timestamptz,
  performer_id uuid REFERENCES public.users(id),
  supervisor_id uuid REFERENCES public.users(id),
  started_at timestamptz,
  completed_at timestamptz,
  countersign_required boolean NOT NULL DEFAULT false,
  countersigned_by uuid REFERENCES public.users(id),
  countersigned_at timestamptz,
  reviewed_by uuid REFERENCES public.users(id),
  checks jsonb NOT NULL DEFAULT '{}'::jsonb,
  values jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary text,
  consent_reference text,
  status_reason text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, catalog_id) REFERENCES public.procedure_catalog (tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, reference),
  UNIQUE (tenant_id, id),
  CHECK (status NOT IN ('in_progress', 'completed', 'reviewed') OR performer_id IS NOT NULL),
  CHECK (status NOT IN ('completed', 'reviewed') OR completed_at IS NOT NULL),
  -- The supervisor countersigns; nobody countersigns their own procedure.
  CHECK (countersigned_by IS NULL OR (countersigned_by = supervisor_id AND countersigned_by <> performer_id AND countersigned_at IS NOT NULL)),
  CHECK (supervisor_id IS NULL OR supervisor_id IS DISTINCT FROM performer_id),
  CHECK (reviewed_by IS NULL OR reviewed_by IS DISTINCT FROM performer_id)
);
CREATE INDEX procedure_records_patient_idx ON public.procedure_records (tenant_id, patient_id, created_at DESC);
CREATE INDEX procedure_records_countersign_idx ON public.procedure_records (tenant_id, supervisor_id) WHERE countersign_required AND countersigned_at IS NULL;

CREATE TABLE public.procedure_events (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  procedure_id uuid NOT NULL,
  action text NOT NULL,
  from_status text,
  to_status text,
  reason text,
  decision jsonb,
  actor_id uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, procedure_id) REFERENCES public.procedure_records (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX procedure_events_procedure_idx ON public.procedure_events (procedure_id, created_at);

CREATE TRIGGER procedure_catalog_versions_immutable BEFORE UPDATE OR DELETE ON public.procedure_catalog_versions FOR EACH ROW EXECUTE FUNCTION app.reject_immutable_mutation();
CREATE TRIGGER procedure_events_immutable BEFORE UPDATE OR DELETE ON public.procedure_events FOR EACH ROW EXECUTE FUNCTION app.reject_immutable_mutation();

ALTER TABLE public.procedure_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.procedure_catalog FORCE ROW LEVEL SECURITY;
CREATE POLICY procedure_catalog_read ON public.procedure_catalog FOR SELECT USING (tenant_id = app.current_tenant() AND app.actor_kind() = 'staff');
CREATE POLICY procedure_catalog_insert ON public.procedure_catalog FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['medical_director', 'facility_admin'])
);
CREATE POLICY procedure_catalog_update ON public.procedure_catalog FOR UPDATE USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['medical_director', 'facility_admin'])
) WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['medical_director', 'facility_admin'])
);

ALTER TABLE public.procedure_catalog_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.procedure_catalog_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY procedure_catalog_versions_read ON public.procedure_catalog_versions FOR SELECT USING (tenant_id = app.current_tenant() AND app.actor_kind() = 'staff');
CREATE POLICY procedure_catalog_versions_insert ON public.procedure_catalog_versions FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['medical_director', 'facility_admin'])
);

ALTER TABLE public.procedure_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.procedure_records FORCE ROW LEVEL SECURITY;
CREATE POLICY procedure_records_read ON public.procedure_records FOR SELECT USING (
  (tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['clinician', 'nurse', 'facility_admin'])) OR patient_id = app.current_patient()
);
CREATE POLICY procedure_records_insert ON public.procedure_records FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse'])
);
CREATE POLICY procedure_records_update ON public.procedure_records FOR UPDATE USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse'])
) WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['clinician', 'nurse'])
);

ALTER TABLE public.procedure_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.procedure_events FORCE ROW LEVEL SECURITY;
CREATE POLICY procedure_events_read ON public.procedure_events FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['clinician', 'nurse', 'facility_admin', 'auditor'])
);
CREATE POLICY procedure_events_insert ON public.procedure_events FOR INSERT WITH CHECK (tenant_id = app.current_tenant() AND app.actor_kind() = 'staff');

GRANT SELECT, INSERT, UPDATE ON public.procedure_catalog, public.procedure_records TO medveris_runtime;
GRANT SELECT, INSERT ON public.procedure_catalog_versions, public.procedure_events TO medveris_runtime;

COMMIT;

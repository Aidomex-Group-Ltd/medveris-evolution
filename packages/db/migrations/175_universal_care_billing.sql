-- 175: universal facility-care billing (ENHANCEMENTS Phase 4; DEC-05 A, DEC-09 B, DEC-10 A).
--
-- Additive only. One canonical invoice/payment/receipt engine serves care, pharmacy POS,
-- standalone diagnostics and recurring-care agreements:
--   * invoices gain payment terms, a due date, a service period and a typed source, with a unique
--     (source_kind, source_id) so one POS sale or agreement period can never produce two invoices;
--   * document_sequences + app.next_document_number give gap-free, concurrency-safe numbering per
--     tenant, kind and year (the row lock serialises allocators; a rolled-back transaction returns
--     its number);
--   * billing_document_snapshots are immutable, hash-addressed copies of issued receipts/invoices;
--   * document_share_links are hashed, expiring, revocable tokens for a snapshot;
--   * facility_billing_settings gains default terms, deposit percentage and reminder cadence;
--   * care_billing_agreements bill a recurring service period once per period;
--   * invoice_reminders deduplicates overdue reminders per invoice and ageing bucket.
-- Accounts are patient-only (DEC-09 B): invoices stay patient-attributed. SaaS subscriptions are
-- untouched (DEC-05). Existing invoices keep source_kind 'care' and no due date.

BEGIN;

-- Invoice terms, service period and source -------------------------------------------------------
ALTER TABLE public.invoices
  ADD COLUMN payment_terms_days integer CHECK (payment_terms_days IS NULL OR payment_terms_days BETWEEN 0 AND 365),
  ADD COLUMN due_date date,
  ADD COLUMN service_period_start date,
  ADD COLUMN service_period_end date,
  ADD COLUMN source_kind text NOT NULL DEFAULT 'care'
    CHECK (source_kind IN ('care','pharmacy-pos','diagnostics','registration','agreement','other')),
  ADD COLUMN source_id uuid,
  ADD CONSTRAINT invoices_service_period_order
    CHECK (service_period_start IS NULL OR service_period_end IS NULL OR service_period_end >= service_period_start),
  ADD CONSTRAINT invoices_service_period_pair
    CHECK ((service_period_start IS NULL) = (service_period_end IS NULL)),
  ADD CONSTRAINT invoices_due_with_terms
    CHECK ((payment_terms_days IS NULL) = (due_date IS NULL));

CREATE UNIQUE INDEX invoices_one_per_source
  ON public.invoices (tenant_id, source_kind, source_id) WHERE source_id IS NOT NULL;
CREATE INDEX invoices_due_open_idx
  ON public.invoices (tenant_id, due_date) WHERE status IN ('open','part-paid') AND due_date IS NOT NULL;

ALTER TABLE public.pharmacy_sales ADD COLUMN invoice_id uuid REFERENCES public.invoices(id);
CREATE UNIQUE INDEX pharmacy_sales_invoice_unique ON public.pharmacy_sales (invoice_id) WHERE invoice_id IS NOT NULL;

-- A pharmacy POS cashier works only on the canonical invoices its own sales create.
CREATE POLICY invoices_pos_cashier ON public.invoices
  USING (tenant_id = app.current_tenant() AND source_kind = 'pharmacy-pos' AND app.actor_kind() = 'staff'
         AND app.has_any_role(ARRAY['pharmacist','owner']))
  WITH CHECK (tenant_id = app.current_tenant() AND source_kind = 'pharmacy-pos' AND app.actor_kind() = 'staff'
         AND app.has_any_role(ARRAY['pharmacist','owner']));
CREATE POLICY invoice_items_pos_cashier ON public.invoice_items
  USING (tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['pharmacist','owner'])
         AND EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = invoice_id AND i.source_kind = 'pharmacy-pos'))
  WITH CHECK (tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['pharmacist','owner'])
         AND EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = invoice_id AND i.source_kind = 'pharmacy-pos'));
CREATE POLICY payments_pos_cashier ON public.payments
  USING (tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['pharmacist','owner'])
         AND EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = invoice_id AND i.source_kind = 'pharmacy-pos'))
  WITH CHECK (tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['pharmacist','owner'])
         AND EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = invoice_id AND i.source_kind = 'pharmacy-pos'));

-- Facility payment policy --------------------------------------------------------------------------
ALTER TABLE public.facility_billing_settings
  ADD COLUMN default_payment_terms_days integer NOT NULL DEFAULT 0 CHECK (default_payment_terms_days BETWEEN 0 AND 365),
  ADD COLUMN deposit_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (deposit_percent BETWEEN 0 AND 100),
  ADD COLUMN reminder_interval_days integer NOT NULL DEFAULT 7 CHECK (reminder_interval_days BETWEEN 1 AND 90);

-- Document numbering -------------------------------------------------------------------------------
CREATE TABLE public.document_sequences (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('invoice','receipt','refund','pos-sale')),
  year integer NOT NULL CHECK (year BETWEEN 2000 AND 2999),
  last_value bigint NOT NULL CHECK (last_value > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, kind, year)
);
ALTER TABLE public.document_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_sequences FORCE ROW LEVEL SECURITY;
CREATE POLICY document_sequences_tenant ON public.document_sequences
  USING (tenant_id = app.current_tenant() AND app.actor_kind() IN ('staff','system'))
  WITH CHECK (tenant_id = app.current_tenant() AND app.actor_kind() IN ('staff','system'));
GRANT SELECT, INSERT, UPDATE ON public.document_sequences TO medveris_runtime, medveris_jobs;

-- Returns the next value for the current tenant. The upsert takes a row lock, so concurrent
-- allocators serialise and never share a value; the increment commits or rolls back with the caller.
CREATE FUNCTION app.next_document_number(p_kind text, p_year integer) RETURNS bigint
LANGUAGE sql VOLATILE SET search_path = public, pg_temp AS $$
  INSERT INTO public.document_sequences AS s (tenant_id, kind, year, last_value)
  VALUES (app.current_tenant(), p_kind, p_year, 1)
  ON CONFLICT (tenant_id, kind, year) DO UPDATE SET last_value = s.last_value + 1, updated_at = now()
  RETURNING last_value
$$;
REVOKE ALL ON FUNCTION app.next_document_number(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.next_document_number(text, integer) TO medveris_runtime, medveris_jobs;

-- Immutable document snapshots -----------------------------------------------------------------------
CREATE TABLE public.billing_document_snapshots (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  document_kind text NOT NULL CHECK (document_kind IN ('invoice','receipt')),
  document_id uuid NOT NULL,
  invoice_id uuid NOT NULL REFERENCES public.invoices(id),
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  number text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  snapshot jsonb NOT NULL,
  snapshot_sha256 text NOT NULL CHECK (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  created_by uuid REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, document_kind, document_id, version)
);
CREATE INDEX billing_document_snapshots_invoice_idx ON public.billing_document_snapshots (tenant_id, invoice_id);
ALTER TABLE public.billing_document_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_document_snapshots FORCE ROW LEVEL SECURITY;
CREATE POLICY billing_document_snapshots_read ON public.billing_document_snapshots FOR SELECT USING (
  tenant_id = app.current_tenant() AND (
    app.actor_kind() = 'system'
    OR app.has_any_role(ARRAY['finance','facility_admin','receptionist','auditor','pharmacist','owner'])
  )
);
CREATE POLICY billing_document_snapshots_insert ON public.billing_document_snapshots FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND (
    app.actor_kind() = 'system'
    OR app.has_any_role(ARRAY['finance','facility_admin','receptionist','pharmacist','owner'])
  )
);
GRANT SELECT, INSERT ON public.billing_document_snapshots TO medveris_runtime, medveris_jobs;

CREATE FUNCTION app.billing_snapshot_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'billing document snapshots are immutable' USING ERRCODE = 'check_violation';
END;
$$;
CREATE TRIGGER billing_document_snapshots_immutable
  BEFORE UPDATE OR DELETE ON public.billing_document_snapshots
  FOR EACH ROW EXECUTE FUNCTION app.billing_snapshot_immutable();

-- Expiring share links -------------------------------------------------------------------------------
CREATE TABLE public.document_share_links (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  snapshot_id uuid NOT NULL REFERENCES public.billing_document_snapshots(id),
  token_sha256 text NOT NULL UNIQUE CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES public.users(id),
  created_by uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  access_count integer NOT NULL DEFAULT 0,
  last_accessed_at timestamptz,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '168 hours')
);
ALTER TABLE public.document_share_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_share_links FORCE ROW LEVEL SECURITY;
CREATE POLICY document_share_links_tenant ON public.document_share_links
  USING (tenant_id = app.current_tenant() AND (app.actor_kind() = 'system'
         OR app.has_any_role(ARRAY['finance','facility_admin','receptionist','pharmacist','owner'])))
  WITH CHECK (tenant_id = app.current_tenant() AND (app.actor_kind() = 'system'
         OR app.has_any_role(ARRAY['finance','facility_admin','receptionist','pharmacist','owner'])));
GRANT SELECT, INSERT, UPDATE ON public.document_share_links TO medveris_runtime;

-- Finds the workspace a share token belongs to without revealing anything else; the caller then reads
-- the snapshot inside that workspace's row-level security as the system actor.
GRANT SELECT ON public.document_share_links TO medveris_exchange;
CREATE FUNCTION app.document_share_link_tenant(p_token_sha256 text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT tenant_id FROM public.document_share_links
   WHERE token_sha256 = p_token_sha256 AND revoked_at IS NULL AND expires_at > now()
$$;
ALTER FUNCTION app.document_share_link_tenant(text) OWNER TO medveris_exchange;
REVOKE ALL ON FUNCTION app.document_share_link_tenant(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.document_share_link_tenant(text) TO medveris_runtime;

-- Recurring-care agreements (DEC-05 A) ----------------------------------------------------------------
CREATE TABLE public.care_billing_agreements (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  service_id uuid NOT NULL REFERENCES public.service_catalog(id),
  description text NOT NULL CHECK (length(description) BETWEEN 3 AND 500),
  billing_interval text NOT NULL CHECK (billing_interval IN ('weekly','monthly','quarterly')),
  quantity numeric NOT NULL DEFAULT 1 CHECK (quantity > 0),
  payment_terms_days integer NOT NULL DEFAULT 0 CHECK (payment_terms_days BETWEEN 0 AND 365),
  starts_on date NOT NULL,
  ends_on date,
  next_period_start date NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','ended')),
  created_by uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  CHECK (ends_on IS NULL OR ends_on >= starts_on),
  CHECK (next_period_start >= starts_on)
);
CREATE INDEX care_billing_agreements_due_idx ON public.care_billing_agreements (tenant_id, next_period_start) WHERE status = 'active';
ALTER TABLE public.care_billing_agreements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.care_billing_agreements FORCE ROW LEVEL SECURITY;
CREATE POLICY care_billing_agreements_tenant ON public.care_billing_agreements
  USING (tenant_id = app.current_tenant() AND (app.actor_kind() = 'system' OR app.has_any_role(ARRAY['finance','facility_admin'])))
  WITH CHECK (tenant_id = app.current_tenant() AND (app.actor_kind() = 'system' OR app.has_any_role(ARRAY['finance','facility_admin'])));
GRANT SELECT, INSERT, UPDATE ON public.care_billing_agreements TO medveris_runtime;

-- Overdue reminders ------------------------------------------------------------------------------------
CREATE TABLE public.invoice_reminders (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL REFERENCES public.invoices(id),
  ageing_bucket text NOT NULL CHECK (ageing_bucket IN ('1-30','31-60','61-90','90+')),
  balance numeric NOT NULL CHECK (balance > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (invoice_id, ageing_bucket)
);
ALTER TABLE public.invoice_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoice_reminders FORCE ROW LEVEL SECURITY;
CREATE POLICY invoice_reminders_tenant ON public.invoice_reminders
  USING (tenant_id = app.current_tenant() AND (app.actor_kind() = 'system' OR app.has_any_role(ARRAY['finance','facility_admin','auditor'])))
  WITH CHECK (tenant_id = app.current_tenant() AND app.actor_kind() = 'system');
GRANT SELECT ON public.invoice_reminders TO medveris_runtime;

-- The jobs runner bills agreement periods and records reminders as the system actor; the existing
-- invoices_system/payments_system policies already scope it to one tenant at a time.
GRANT SELECT, INSERT, UPDATE ON public.invoices TO medveris_jobs;
GRANT SELECT, INSERT ON public.invoice_items TO medveris_jobs;
GRANT SELECT ON public.payments, public.payment_refunds, public.service_catalog, public.facility_billing_settings TO medveris_jobs;
GRANT SELECT, UPDATE ON public.care_billing_agreements TO medveris_jobs;
GRANT SELECT, INSERT ON public.invoice_reminders TO medveris_jobs;

CREATE POLICY invoice_items_system_insert ON public.invoice_items FOR INSERT
  WITH CHECK (tenant_id = app.current_tenant() AND app.actor_kind() = 'system');
-- service_catalog and facility_billing_settings already admit the system actor for reads.

COMMIT;

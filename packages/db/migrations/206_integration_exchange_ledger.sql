-- Migration 206: integration exchange evidence and adapter runtime state.
--
-- Additive. Stores only non-PHI metadata (counts, digests, external refs, statuses). No secrets.
-- Rollback: packages/db/rollbacks/206_integration_exchange_ledger_rollback.sql

BEGIN;

CREATE TABLE IF NOT EXISTS public.integration_exchanges (
  id uuid PRIMARY KEY,
  tenant_id uuid REFERENCES tenants(id) ON DELETE CASCADE,
  integration_id text NOT NULL CHECK (integration_id ~ '^[a-zA-Z]{2,40}$'),
  capability text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('outbound','inbound')),
  status text NOT NULL CHECK (status IN ('pending','submitted','acknowledged','confirmed','failed','dead-letter','skipped')),
  idempotency_key text,
  correlation_id text,
  external_reference text,
  request_digest text,
  response_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  error text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  actor_user_id uuid REFERENCES users(id),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS integration_exchanges_idempotency_idx
  ON public.integration_exchanges (tenant_id, integration_id, capability, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS integration_exchanges_lookup_idx
  ON public.integration_exchanges (tenant_id, integration_id, created_at DESC);

ALTER TABLE public.integration_exchanges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integration_exchanges FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS integration_exchanges_read ON public.integration_exchanges;
CREATE POLICY integration_exchanges_read ON public.integration_exchanges
  FOR SELECT TO medveris_runtime
  USING (
    (tenant_id IS NOT NULL AND tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    OR current_setting('app.platform_role', true) = 'platform_operator'
    OR current_setting('app.actor_kind', true) = 'system'
  );

DROP POLICY IF EXISTS integration_exchanges_write ON public.integration_exchanges;
CREATE POLICY integration_exchanges_write ON public.integration_exchanges
  FOR ALL TO medveris_runtime
  USING (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    OR current_setting('app.platform_role', true) = 'platform_operator'
    OR current_setting('app.actor_kind', true) = 'system'
  )
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    OR current_setting('app.platform_role', true) = 'platform_operator'
    OR current_setting('app.actor_kind', true) = 'system'
  );

GRANT SELECT, INSERT, UPDATE ON public.integration_exchanges TO medveris_runtime;

CREATE TABLE IF NOT EXISTS public.ledger_anchor_receipts (
  id uuid PRIMARY KEY,
  checkpoint_id uuid NOT NULL REFERENCES integrity_checkpoints(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','submitted','confirmed','failed')),
  digest text NOT NULL,
  receipt bytea,
  external_reference text,
  network text,
  submitted_at timestamptz,
  confirmed_at timestamptz,
  last_error text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (checkpoint_id, provider)
);

ALTER TABLE public.ledger_anchor_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_anchor_receipts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ledger_anchor_receipts_read ON public.ledger_anchor_receipts;
CREATE POLICY ledger_anchor_receipts_read ON public.ledger_anchor_receipts
  FOR SELECT TO medveris_runtime
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid OR current_setting('app.platform_role', true) = 'platform_operator');
DROP POLICY IF EXISTS ledger_anchor_receipts_write ON public.ledger_anchor_receipts;
CREATE POLICY ledger_anchor_receipts_write ON public.ledger_anchor_receipts
  FOR ALL TO medveris_runtime
  USING (current_setting('app.actor_kind', true) = 'system' OR current_setting('app.platform_role', true) = 'platform_operator')
  WITH CHECK (current_setting('app.actor_kind', true) = 'system' OR current_setting('app.platform_role', true) = 'platform_operator');
GRANT SELECT, INSERT, UPDATE ON public.ledger_anchor_receipts TO medveris_runtime;

COMMIT;

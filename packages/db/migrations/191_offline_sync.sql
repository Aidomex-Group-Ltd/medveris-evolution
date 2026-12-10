-- 191: offline operation (HMS parity).
--
-- A staff member registers a browser for offline use. While offline it queues operations; on
-- reconnect each one is replayed through the normal API endpoint with the user's current session,
-- so roles, record rules and validation are checked again at upload time. The operation id is the
-- idempotency key: the primary key on sync_operations makes the claim exclusive and a replay
-- returns the stored outcome. A revoked device is told to wipe its local data and can no longer
-- provision or synchronise. Each facility sets its own offline policy.

BEGIN;

CREATE TABLE public.offline_policies (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id),
  enabled boolean NOT NULL DEFAULT true,
  max_offline_hours integer NOT NULL DEFAULT 24 CHECK (max_offline_hours BETWEEN 1 AND 168),
  inactivity_lock_minutes integer NOT NULL DEFAULT 15 CHECK (inactivity_lock_minutes BETWEEN 1 AND 240),
  allow_offline_payments boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  updated_by uuid REFERENCES public.users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.offline_devices (
  id text PRIMARY KEY CHECK (id ~ '^dev_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  user_id uuid NOT NULL REFERENCES public.users(id),
  label text CHECK (label IS NULL OR length(label) <= 120),
  user_agent text CHECK (user_agent IS NULL OR length(user_agent) <= 300),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  last_sync_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES public.users(id),
  revoke_reason text,
  UNIQUE (tenant_id, id),
  CHECK (status <> 'revoked' OR (revoked_at IS NOT NULL AND revoked_by IS NOT NULL))
);
CREATE INDEX offline_devices_user_idx ON public.offline_devices (tenant_id, user_id);

CREATE TABLE public.sync_operations (
  op_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  device_id text NOT NULL,
  user_id uuid NOT NULL REFERENCES public.users(id),
  op_type text NOT NULL,
  local_id text,
  status text NOT NULL CHECK (status IN ('pending', 'applied', 'conflict', 'rejected')),
  http_status integer,
  server_id uuid,
  result jsonb,
  error text,
  client_created_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz,
  FOREIGN KEY (tenant_id, device_id) REFERENCES public.offline_devices (tenant_id, id) ON DELETE RESTRICT,
  CHECK (status = 'pending' OR applied_at IS NOT NULL)
);
CREATE INDEX sync_operations_device_idx ON public.sync_operations (tenant_id, device_id, received_at DESC);
CREATE INDEX sync_operations_user_idx ON public.sync_operations (tenant_id, user_id, received_at DESC);

-- A finished operation is a permanent record: only a pending claim may change.
CREATE FUNCTION app.sync_operation_final() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'sync operation % is final', OLD.op_id USING ERRCODE = '55000';
  END IF;
  IF NEW.op_id <> OLD.op_id OR NEW.tenant_id <> OLD.tenant_id OR NEW.device_id <> OLD.device_id OR NEW.user_id <> OLD.user_id OR NEW.op_type <> OLD.op_type THEN
    RAISE EXCEPTION 'sync operation identity cannot change' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sync_operations_final BEFORE UPDATE ON public.sync_operations FOR EACH ROW EXECUTE FUNCTION app.sync_operation_final();
CREATE TRIGGER sync_operations_no_delete BEFORE DELETE ON public.sync_operations FOR EACH ROW EXECUTE FUNCTION app.reject_immutable_mutation();

ALTER TABLE public.offline_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.offline_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY offline_policies_read ON public.offline_policies FOR SELECT USING (tenant_id = app.current_tenant() AND app.actor_kind() = 'staff');
CREATE POLICY offline_policies_insert ON public.offline_policies FOR INSERT WITH CHECK (tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['facility_admin']));
CREATE POLICY offline_policies_update ON public.offline_policies FOR UPDATE
  USING (tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['facility_admin']))
  WITH CHECK (tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND app.has_any_role(ARRAY['facility_admin']));

ALTER TABLE public.offline_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.offline_devices FORCE ROW LEVEL SECURITY;
-- Own devices, or every device in the facility for its administrators.
CREATE POLICY offline_devices_read ON public.offline_devices FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND (user_id = app.current_user() OR app.has_any_role(ARRAY['facility_admin']))
);
CREATE POLICY offline_devices_insert ON public.offline_devices FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND user_id = app.current_user()
);
CREATE POLICY offline_devices_update ON public.offline_devices FOR UPDATE
  USING (tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND (user_id = app.current_user() OR app.has_any_role(ARRAY['facility_admin'])))
  WITH CHECK (tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND (user_id = app.current_user() OR app.has_any_role(ARRAY['facility_admin'])));

ALTER TABLE public.sync_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_operations FORCE ROW LEVEL SECURITY;
CREATE POLICY sync_operations_read ON public.sync_operations FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND (user_id = app.current_user() OR app.has_any_role(ARRAY['facility_admin', 'auditor']))
);
CREATE POLICY sync_operations_insert ON public.sync_operations FOR INSERT WITH CHECK (
  tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND user_id = app.current_user()
);
CREATE POLICY sync_operations_update ON public.sync_operations FOR UPDATE
  USING (tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND user_id = app.current_user())
  WITH CHECK (tenant_id = app.current_tenant() AND app.actor_kind() = 'staff' AND user_id = app.current_user());

GRANT SELECT, INSERT, UPDATE ON public.offline_policies, public.offline_devices, public.sync_operations TO medveris_runtime;

COMMIT;

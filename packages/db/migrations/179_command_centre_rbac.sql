-- 179: Medveris Command Centre operator RBAC (observability.medveris.online).
--
-- The Command Centre is an internal operations plane. It shares identity (users, sessions, MFA) with
-- the public platform but has its own authorization: approved operator memberships, operator roles
-- and permissions, invitations, and a step-up "command session" with its own audience, expiry and
-- revocation. Facility memberships, facility roles and subscriptions are never consulted.
--
-- Additive only: new tables, policies and functions; nothing existing is altered or removed. Current
-- holders of an active platform_operator grant are bootstrapped as Platform Owners so the plane has
-- an administrator from the start (production: exactly the operator granted on 2026-12-06).
--
-- app.command_permissions() is SECURITY DEFINER, owned by medveris_exchange like the other
-- definers, and created while acting as the owner (166/177 pattern) because hosted migrators hold a
-- SET-only membership in medveris_exchange.

BEGIN;

CREATE TABLE public.command_permissions (
  key text PRIMARY KEY,
  description text NOT NULL
);

CREATE TABLE public.command_roles (
  key text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]{2,39}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  builtin boolean NOT NULL DEFAULT false,
  protected boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.command_role_permissions (
  role_key text NOT NULL REFERENCES public.command_roles(key) ON DELETE CASCADE,
  permission text NOT NULL REFERENCES public.command_permissions(key),
  PRIMARY KEY (role_key, permission)
);

CREATE TABLE public.command_operators (
  user_id uuid PRIMARY KEY REFERENCES public.users(id),
  status text NOT NULL CHECK (status IN ('pending', 'active', 'suspended', 'rejected')),
  source text NOT NULL CHECK (source IN ('request', 'invitation', 'bootstrap')),
  environments text[] NOT NULL DEFAULT ARRAY['production', 'staging']::text[]
    CHECK (environments <@ ARRAY['production', 'staging']::text[] AND cardinality(environments) >= 1),
  requested_role text,
  request_reason text CHECK (request_reason IS NULL OR length(request_reason) <= 500),
  invited_by uuid REFERENCES public.users(id),
  decided_by uuid REFERENCES public.users(id),
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 500),
  suspended_by uuid REFERENCES public.users(id),
  suspended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.command_operator_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.command_operators(user_id),
  role_key text NOT NULL REFERENCES public.command_roles(key),
  granted_by uuid REFERENCES public.users(id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  reason text CHECK (reason IS NULL OR length(reason) <= 500),
  revoked_by uuid REFERENCES public.users(id),
  revoked_at timestamptz,
  CHECK (expires_at IS NULL OR expires_at > granted_at)
);
CREATE UNIQUE INDEX command_operator_roles_active_idx
  ON public.command_operator_roles (user_id, role_key) WHERE revoked_at IS NULL;

CREATE TABLE public.command_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL CHECK (email = lower(email) AND position('@' IN email) > 1),
  role_key text NOT NULL REFERENCES public.command_roles(key),
  environments text[] NOT NULL DEFAULT ARRAY['production', 'staging']::text[]
    CHECK (environments <@ ARRAY['production', 'staging']::text[] AND cardinality(environments) >= 1),
  token_hash text NOT NULL UNIQUE,
  invited_by uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  accepted_by uuid REFERENCES public.users(id),
  accepted_at timestamptz,
  revoked_by uuid REFERENCES public.users(id),
  revoked_at timestamptz
);

-- Step-up sessions for the Command Centre audience. Bound to one platform session; revoking either ends it.
CREATE TABLE public.command_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id),
  session_id uuid NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  audience text NOT NULL DEFAULT 'command' CHECK (audience = 'command'),
  totp_step bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_by uuid REFERENCES public.users(id),
  revoked_reason text
);
CREATE INDEX command_sessions_user_idx ON public.command_sessions (user_id, created_at DESC);
-- A TOTP code opens at most one command session.
CREATE UNIQUE INDEX command_sessions_totp_step_idx ON public.command_sessions (user_id, totp_step);

-- Failed step-up attempts, for rate limiting.
CREATE TABLE public.command_auth_failures (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id),
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX command_auth_failures_user_idx ON public.command_auth_failures (user_id, occurred_at DESC);

INSERT INTO public.command_permissions (key, description) VALUES
  ('observability.dashboard.read', 'View the overview dashboard'),
  ('observability.logs.read', 'Search historical Workers logs'),
  ('observability.logs.live', 'Stream live Workers logs'),
  ('observability.metrics.read', 'View Workers metrics'),
  ('observability.traces.read', 'View distributed traces'),
  ('workers.read', 'View Workers, versions and deployments'),
  ('workers.deploy', 'Deploy Worker versions'),
  ('workers.rollback', 'Roll back Worker deployments'),
  ('infrastructure.read', 'View infrastructure health'),
  ('infrastructure.database.read', 'View database health and migration state'),
  ('infrastructure.database.manage', 'Manage database operations'),
  ('security.events.read', 'View security events'),
  ('security.access.manage', 'Revoke sessions and manage access'),
  ('operators.read', 'View operators, requests and roles'),
  ('operators.invite', 'Invite operators'),
  ('operators.roles.assign', 'Approve operators and assign roles'),
  ('operators.deactivate', 'Suspend and reactivate operators'),
  ('audit.logs.read', 'Read Command Centre audit logs'),
  ('platform.settings.manage', 'Manage platform configuration and custom roles');

INSERT INTO public.command_roles (key, name, description, builtin, protected) VALUES
  ('platform_owner', 'Platform Owner', 'Full authority over the Command Centre, including Platform Owner assignments.', true, true),
  ('platform_administrator', 'Platform Administrator', 'Operates the platform and administers operators; cannot assign Platform Owner.', true, false),
  ('infrastructure_engineer', 'Infrastructure Engineer', 'Monitors and manages infrastructure, databases and Workers.', true, false),
  ('devops_engineer', 'DevOps Engineer', 'Releases and rolls back Workers and investigates telemetry.', true, false),
  ('security_officer', 'Security Officer', 'Investigates security events, revokes sessions and reviews audit trails.', true, false),
  ('observability_analyst', 'Observability Analyst', 'Read-only telemetry: dashboards, logs, metrics and traces.', true, false),
  ('support_engineer', 'Support Engineer', 'Investigates incidents from dashboards and logs.', true, false),
  ('auditor', 'Auditor', 'Read-only access to audit trails, security events and operator records.', true, false);

INSERT INTO public.command_role_permissions (role_key, permission)
SELECT 'platform_owner', key FROM public.command_permissions
UNION ALL
SELECT 'platform_administrator', key FROM public.command_permissions WHERE key <> 'infrastructure.database.manage'
UNION ALL
SELECT 'infrastructure_engineer', unnest(ARRAY['observability.dashboard.read', 'observability.logs.read', 'observability.logs.live',
  'observability.metrics.read', 'observability.traces.read', 'workers.read', 'infrastructure.read',
  'infrastructure.database.read', 'infrastructure.database.manage', 'workers.deploy', 'workers.rollback'])
UNION ALL
SELECT 'devops_engineer', unnest(ARRAY['observability.dashboard.read', 'observability.logs.read', 'observability.logs.live',
  'observability.metrics.read', 'observability.traces.read', 'workers.read', 'infrastructure.read',
  'infrastructure.database.read', 'workers.deploy', 'workers.rollback'])
UNION ALL
SELECT 'security_officer', unnest(ARRAY['observability.dashboard.read', 'observability.logs.read', 'workers.read',
  'security.events.read', 'security.access.manage', 'operators.read', 'operators.deactivate', 'audit.logs.read'])
UNION ALL
SELECT 'observability_analyst', unnest(ARRAY['observability.dashboard.read', 'observability.logs.read', 'observability.logs.live',
  'observability.metrics.read', 'observability.traces.read', 'workers.read', 'infrastructure.read'])
UNION ALL
SELECT 'support_engineer', unnest(ARRAY['observability.dashboard.read', 'observability.logs.read', 'observability.logs.live',
  'observability.metrics.read', 'workers.read', 'infrastructure.read'])
UNION ALL
SELECT 'auditor', unnest(ARRAY['observability.dashboard.read', 'security.events.read', 'operators.read', 'audit.logs.read']);

ALTER TABLE public.command_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.command_permissions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.command_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.command_roles FORCE ROW LEVEL SECURITY;
ALTER TABLE public.command_role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.command_role_permissions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.command_operators ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.command_operators FORCE ROW LEVEL SECURITY;
ALTER TABLE public.command_operator_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.command_operator_roles FORCE ROW LEVEL SECURITY;
ALTER TABLE public.command_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.command_invitations FORCE ROW LEVEL SECURITY;
ALTER TABLE public.command_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.command_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.command_auth_failures ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.command_auth_failures FORCE ROW LEVEL SECURITY;

-- The permission resolver (owned by medveris_exchange) reads membership, roles and permissions.
GRANT SELECT ON public.command_operators, public.command_operator_roles, public.command_role_permissions,
  public.command_roles, public.command_invitations TO medveris_exchange;
GRANT SELECT ON public.audit_events TO medveris_exchange;
GRANT INSERT, UPDATE ON public.command_operators, public.command_operator_roles, public.command_invitations TO medveris_exchange;
CREATE POLICY command_operators_resolver ON public.command_operators FOR SELECT TO medveris_exchange USING (true);
CREATE POLICY command_operator_roles_resolver ON public.command_operator_roles FOR SELECT TO medveris_exchange USING (true);
CREATE POLICY command_role_permissions_resolver ON public.command_role_permissions FOR SELECT TO medveris_exchange USING (true);
CREATE POLICY command_roles_resolver ON public.command_roles FOR SELECT TO medveris_exchange USING (true);
-- Invitation acceptance (app.command_accept_invitation) runs as the owner and checks the token itself.
CREATE POLICY command_invitations_resolver ON public.command_invitations FOR SELECT TO medveris_exchange USING (true);
CREATE POLICY command_invitations_accept ON public.command_invitations FOR UPDATE TO medveris_exchange USING (true) WITH CHECK (true);
CREATE POLICY command_operators_accept_insert ON public.command_operators FOR INSERT TO medveris_exchange WITH CHECK (source = 'invitation');
CREATE POLICY command_operators_accept_update ON public.command_operators FOR UPDATE TO medveris_exchange USING (true) WITH CHECK (source = 'invitation');
CREATE POLICY command_operator_roles_accept ON public.command_operator_roles FOR INSERT TO medveris_exchange WITH CHECK (true);

SET LOCAL ROLE medveris_exchange;

-- Effective Command Centre permissions of the session user: active operator, unexpired roles only.
CREATE OR REPLACE FUNCTION app.command_permissions()
RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(array_agg(DISTINCT rp.permission ORDER BY rp.permission), ARRAY[]::text[])
    FROM public.command_operators o
    JOIN public.command_operator_roles r
      ON r.user_id = o.user_id
     AND r.revoked_at IS NULL
     AND (r.expires_at IS NULL OR r.expires_at > now())
    JOIN public.command_role_permissions rp ON rp.role_key = r.role_key
   WHERE o.user_id = app.current_user()
     AND o.status = 'active';
$$;

CREATE OR REPLACE FUNCTION app.command_has_permission(p_permission text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p_permission = ANY (app.command_permissions());
$$;

-- Accept an invitation for the session user. The invitation must be open, unexpired and addressed to
-- the user's own (verified) email; it activates the operator with the invited role and environments.
CREATE OR REPLACE FUNCTION app.command_accept_invitation(p_token_hash text, p_email text)
RETURNS TABLE (accepted_invitation_id uuid, accepted_role text, accepted_environments text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user uuid := app.current_user();
  v_inv public.command_invitations%ROWTYPE;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'sign in to accept an invitation' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_inv FROM public.command_invitations i
   WHERE i.token_hash = p_token_hash
     AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invitation is invalid, expired or already used' USING ERRCODE = '22023';
  END IF;
  IF v_inv.email <> lower(p_email) THEN
    RAISE EXCEPTION 'invitation is addressed to a different email' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.command_operators o WHERE o.user_id = v_user AND o.status = 'suspended') THEN
    RAISE EXCEPTION 'a suspended operator cannot accept an invitation' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.command_operators (user_id, status, source, environments, requested_role, invited_by, decided_by, decided_at)
  VALUES (v_user, 'active', 'invitation', v_inv.environments, v_inv.role_key, v_inv.invited_by, v_inv.invited_by, now())
  ON CONFLICT (user_id) DO UPDATE
     SET status = 'active', source = 'invitation', environments = excluded.environments,
         requested_role = excluded.requested_role, invited_by = excluded.invited_by,
         decided_by = excluded.decided_by, decided_at = now(), updated_at = now();

  INSERT INTO public.command_operator_roles (user_id, role_key, granted_by, reason)
  VALUES (v_user, v_inv.role_key, v_inv.invited_by, 'Accepted invitation ' || v_inv.id::text)
  ON CONFLICT (user_id, role_key) WHERE revoked_at IS NULL DO NOTHING;

  UPDATE public.command_invitations SET accepted_at = now(), accepted_by = v_user WHERE id = v_inv.id;

  RETURN QUERY SELECT v_inv.id, v_inv.role_key, v_inv.environments;
END;
$$;

-- Security telemetry for the Command Centre: identity, session and privileged-access events only.
-- No metadata, subject or resource columns are returned, so no clinical data can leave through it;
-- IPv4 addresses are truncated to /24.
CREATE OR REPLACE FUNCTION app.command_security_events(p_minutes integer, p_limit integer)
RETURNS TABLE (id uuid, occurred_at timestamptz, action text, decision text, reason_code text,
               actor_user_id uuid, actor_kind text, ip_prefix text, correlation_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.id, a.occurred_at, a.action, a.decision, a.reason_code, a.actor_user_id, a.actor_kind,
         CASE WHEN a.ip_address IS NULL THEN NULL
              WHEN a.ip_address ~ '^\d+\.\d+\.\d+\.\d+$' THEN regexp_replace(a.ip_address, '\.\d+$', '.0/24')
              ELSE 'ipv6' END,
         a.correlation_id
    FROM audit_events a
   WHERE app.command_has_permission('security.events.read')
     AND (a.action LIKE 'auth.%' OR a.action LIKE 'session.%' OR a.action LIKE 'command.%'
          OR a.action LIKE 'platform_operator.%' OR a.action IN ('membership.roles.change', 'role_grant.approve'))
     AND a.occurred_at > now() - make_interval(mins => GREATEST(1, LEAST(COALESCE(p_minutes, 60), 43200)))
   ORDER BY a.occurred_at DESC
   LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 100), 500));
$$;

CREATE OR REPLACE FUNCTION app.command_security_summary(p_minutes integer)
RETURNS TABLE (action text, decision text, reason_code text, events bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.action, a.decision, a.reason_code, count(*)
    FROM audit_events a
   WHERE app.command_has_permission('security.events.read')
     AND (a.action LIKE 'auth.%' OR a.action LIKE 'session.%' OR a.action LIKE 'command.%'
          OR a.action LIKE 'platform_operator.%' OR a.action IN ('membership.roles.change', 'role_grant.approve'))
     AND a.occurred_at > now() - make_interval(mins => GREATEST(1, LEAST(COALESCE(p_minutes, 60), 43200)))
   GROUP BY a.action, a.decision, a.reason_code;
$$;

-- Command Centre audit trail: Command Centre and platform-operator actions, with their (operator-only) metadata.
CREATE OR REPLACE FUNCTION app.command_audit_events(p_limit integer, p_before timestamptz, p_action text)
RETURNS TABLE (id uuid, occurred_at timestamptz, action text, decision text, reason_code text,
               actor_user_id uuid, resource_type text, resource_id text, correlation_id text,
               metadata jsonb, event_hash text, signature_key_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.id, a.occurred_at, a.action, a.decision, a.reason_code, a.actor_user_id, a.resource_type,
         a.resource_id::text, a.correlation_id, a.metadata, a.event_hash, a.signature_key_id
    FROM audit_events a
   WHERE app.command_has_permission('audit.logs.read')
     AND (a.action LIKE 'command.%' OR a.action LIKE 'platform_operator.%')
     AND a.tenant_id IS NULL
     AND (p_before IS NULL OR a.occurred_at < p_before)
     AND (p_action IS NULL OR a.action = p_action)
   ORDER BY a.occurred_at DESC
   LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 100), 500));
$$;

REVOKE ALL ON FUNCTION app.command_security_events(integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.command_security_summary(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.command_audit_events(integer, timestamptz, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.command_security_events(integer, integer) TO medveris_runtime;
GRANT EXECUTE ON FUNCTION app.command_security_summary(integer) TO medveris_runtime;
GRANT EXECUTE ON FUNCTION app.command_audit_events(integer, timestamptz, text) TO medveris_runtime;

REVOKE ALL ON FUNCTION app.command_permissions() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.command_has_permission(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.command_accept_invitation(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.command_permissions() TO medveris_runtime;
GRANT EXECUTE ON FUNCTION app.command_has_permission(text) TO medveris_runtime;
GRANT EXECUTE ON FUNCTION app.command_accept_invitation(text, text) TO medveris_runtime;

RESET ROLE;

-- Runtime policies, scoped TO medveris_runtime so the permission resolver (medveris_exchange) never
-- evaluates a policy that calls back into it. System actors (seed, migrations, break-glass CLI) get
-- separate policies that only read a session setting.
GRANT SELECT ON public.command_permissions, public.command_roles, public.command_role_permissions TO medveris_runtime;
GRANT INSERT, UPDATE, DELETE ON public.command_roles, public.command_role_permissions TO medveris_runtime;
GRANT SELECT, INSERT, UPDATE ON public.command_operators, public.command_operator_roles, public.command_invitations,
  public.command_sessions TO medveris_runtime;
GRANT SELECT, INSERT ON public.command_auth_failures TO medveris_runtime;

CREATE POLICY command_permissions_system ON public.command_permissions FOR ALL
  USING (app.actor_kind() = 'system') WITH CHECK (app.actor_kind() = 'system');
CREATE POLICY command_roles_system ON public.command_roles FOR ALL
  USING (app.actor_kind() = 'system') WITH CHECK (app.actor_kind() = 'system');
CREATE POLICY command_role_permissions_system ON public.command_role_permissions FOR ALL
  USING (app.actor_kind() = 'system') WITH CHECK (app.actor_kind() = 'system');
CREATE POLICY command_operators_system ON public.command_operators FOR ALL
  USING (app.actor_kind() = 'system') WITH CHECK (app.actor_kind() = 'system');
CREATE POLICY command_operator_roles_system ON public.command_operator_roles FOR ALL
  USING (app.actor_kind() = 'system') WITH CHECK (app.actor_kind() = 'system');
CREATE POLICY command_invitations_system ON public.command_invitations FOR ALL
  USING (app.actor_kind() = 'system') WITH CHECK (app.actor_kind() = 'system');

CREATE POLICY command_permissions_read ON public.command_permissions FOR SELECT TO medveris_runtime
  USING (app.current_user() IS NOT NULL);

CREATE POLICY command_roles_read ON public.command_roles FOR SELECT TO medveris_runtime
  USING (app.current_user() IS NOT NULL);
-- Custom roles only; built-in and protected roles are immutable from the API.
CREATE POLICY command_roles_write ON public.command_roles FOR INSERT TO medveris_runtime
  WITH CHECK (NOT builtin AND NOT protected AND app.command_has_permission('platform.settings.manage'));
CREATE POLICY command_roles_update ON public.command_roles FOR UPDATE TO medveris_runtime
  USING (NOT builtin AND app.command_has_permission('platform.settings.manage'))
  WITH CHECK (NOT builtin AND NOT protected AND app.command_has_permission('platform.settings.manage'));
CREATE POLICY command_roles_delete ON public.command_roles FOR DELETE TO medveris_runtime
  USING (NOT builtin AND app.command_has_permission('platform.settings.manage'));

CREATE POLICY command_role_permissions_read ON public.command_role_permissions FOR SELECT TO medveris_runtime
  USING (app.current_user() IS NOT NULL);
CREATE POLICY command_role_permissions_insert ON public.command_role_permissions FOR INSERT TO medveris_runtime
  WITH CHECK (app.command_has_permission('platform.settings.manage')
    AND NOT EXISTS (SELECT 1 FROM public.command_roles r WHERE r.key = role_key AND r.builtin));
CREATE POLICY command_role_permissions_delete ON public.command_role_permissions FOR DELETE TO medveris_runtime
  USING (app.command_has_permission('platform.settings.manage')
    AND NOT EXISTS (SELECT 1 FROM public.command_roles r WHERE r.key = role_key AND r.builtin));

CREATE POLICY command_operators_read ON public.command_operators FOR SELECT TO medveris_runtime
  USING (user_id = app.current_user() OR app.command_has_permission('operators.read'));
-- Self-service access request: only a pending request for oneself.
CREATE POLICY command_operators_request ON public.command_operators FOR INSERT TO medveris_runtime
  WITH CHECK (user_id = app.current_user() AND status = 'pending' AND source = 'request');
CREATE POLICY command_operators_self_rerequest ON public.command_operators FOR UPDATE TO medveris_runtime
  USING (user_id = app.current_user() AND status = 'rejected')
  WITH CHECK (user_id = app.current_user() AND status = 'pending' AND source = 'request');
-- Administrators never change their own membership (no self-approval, self-suspension or self-elevation).
CREATE POLICY command_operators_admin ON public.command_operators FOR UPDATE TO medveris_runtime
  USING (user_id <> app.current_user()
    AND (app.command_has_permission('operators.roles.assign') OR app.command_has_permission('operators.deactivate')))
  WITH CHECK (user_id <> app.current_user()
    AND (app.command_has_permission('operators.roles.assign') OR app.command_has_permission('operators.deactivate')));

CREATE POLICY command_operator_roles_read ON public.command_operator_roles FOR SELECT TO medveris_runtime
  USING (user_id = app.current_user() OR app.command_has_permission('operators.read'));
CREATE POLICY command_operator_roles_assign ON public.command_operator_roles FOR INSERT TO medveris_runtime
  WITH CHECK (user_id <> app.current_user() AND app.command_has_permission('operators.roles.assign'));
CREATE POLICY command_operator_roles_revoke ON public.command_operator_roles FOR UPDATE TO medveris_runtime
  USING (user_id <> app.current_user() AND app.command_has_permission('operators.roles.assign'))
  WITH CHECK (user_id <> app.current_user() AND app.command_has_permission('operators.roles.assign'));

CREATE POLICY command_invitations_admin ON public.command_invitations FOR SELECT TO medveris_runtime
  USING (app.command_has_permission('operators.invite') OR app.command_has_permission('operators.read'));
CREATE POLICY command_invitations_create ON public.command_invitations FOR INSERT TO medveris_runtime
  WITH CHECK (invited_by = app.current_user() AND app.command_has_permission('operators.invite'));
CREATE POLICY command_invitations_revoke ON public.command_invitations FOR UPDATE TO medveris_runtime
  USING (app.command_has_permission('operators.invite'))
  WITH CHECK (app.command_has_permission('operators.invite'));

CREATE POLICY command_sessions_read ON public.command_sessions FOR SELECT TO medveris_runtime
  USING (user_id = app.current_user() OR app.command_has_permission('security.access.manage'));
CREATE POLICY command_sessions_open ON public.command_sessions FOR INSERT TO medveris_runtime
  WITH CHECK (user_id = app.current_user());
CREATE POLICY command_sessions_update ON public.command_sessions FOR UPDATE TO medveris_runtime
  USING (user_id = app.current_user() OR app.command_has_permission('security.access.manage')
    OR app.command_has_permission('operators.deactivate'))
  WITH CHECK (user_id = app.current_user() OR app.command_has_permission('security.access.manage')
    OR app.command_has_permission('operators.deactivate'));

CREATE POLICY command_auth_failures_own ON public.command_auth_failures FOR ALL TO medveris_runtime
  USING (user_id = app.current_user()) WITH CHECK (user_id = app.current_user());

-- Bootstrap: current platform operators become Platform Owners of the Command Centre.
SELECT set_config('app.actor_kind', 'system', true);
SELECT set_config('app.platform_roles_bootstrap', 'true', true);
INSERT INTO public.command_operators (user_id, status, source, decided_at, decision_note)
SELECT DISTINCT pr.user_id, 'active', 'bootstrap', now(), 'Bootstrapped from an active platform_operator grant (migration 179)'
  FROM public.platform_roles pr
 WHERE pr.role = 'platform_operator' AND pr.revoked_at IS NULL AND (pr.expires_at IS NULL OR pr.expires_at > now())
ON CONFLICT (user_id) DO NOTHING;
INSERT INTO public.command_operator_roles (user_id, role_key, reason)
SELECT o.user_id, 'platform_owner', 'Bootstrapped from an active platform_operator grant (migration 179)'
  FROM public.command_operators o
 WHERE o.source = 'bootstrap'
ON CONFLICT (user_id, role_key) WHERE revoked_at IS NULL DO NOTHING;
SELECT set_config('app.platform_roles_bootstrap', 'false', true);
SELECT set_config('app.actor_kind', '', true);

COMMIT;

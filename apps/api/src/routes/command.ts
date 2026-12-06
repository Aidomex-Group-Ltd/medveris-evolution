import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { decryptSecret, totpCode } from "@medveris/auth";
import { withTimeout } from "@medveris/platform";
import {
  canDelegate,
  COMMAND_BUILTIN_ROLES,
  COMMAND_ENVIRONMENTS,
  COMMAND_OWNER_ROLE,
  COMMAND_PERMISSIONS,
  isCommandEnvironment,
  isCommandPermission,
  isValidCustomRoleKey,
  type CommandEnvironment,
  type CommandPermission,
} from "@medveris/authz";
import { parseSpan, type ObservabilitySpan } from "../observability/cloudflare-client.js";
import { CommandTelemetryClient, type LiveTailEvent } from "../command/telemetry.js";
import { COMMAND_ENVIRONMENT_MANIFEST } from "../command/environments.js";
import {
  assertAssurance,
  clearCommandCookie,
  COMMAND_SESSION_TTL_MS,
  COMMAND_STEP_UP_MAX_FAILURES,
  CommandAccessError,
  commandTokenHash,
  loadCommandContext,
  newCommandToken,
  recentStepUpFailures,
  requireCommand,
  setCommandCookie,
  withCommandActor,
  writeCommandAudit,
  type CommandContext,
} from "../command/access.js";
import { getCookie } from "hono/cookie";
import { COMMAND_COOKIE } from "../command/access.js";
import { ConflictError, NotFoundError, ValidationError } from "../lib/errors.js";
import type { AppDeps, AppEnv } from "../types.js";

/**
 * Medveris Command Centre API (/api/v1/command/*): the operator control plane served on
 * observability.medveris.online. Every endpoint is deny-by-default through requireCommand (or the
 * identity-only gates for status, access requests and invitations). No endpoint changes
 * infrastructure: deploy, rollback and database management permissions exist in the model but no
 * browser-triggered action is exposed in this release. Subscription and trial state are never read.
 */
export const commandRoutes = new Hono<AppEnv>();

/** In production the Command Centre answers only on its own hostname: a separate application boundary. */
export const COMMAND_CONSOLE_HOST = "observability.medveris.online";
commandRoutes.use("/command/*", async (c, next) => {
  if (c.get("deps").config.appEnv === "production") {
    const host = new URL(c.req.url).hostname.toLowerCase();
    if (host !== COMMAND_CONSOLE_HOST) {
      return c.json({ error: { code: "command_wrong_host", message: `The Command Centre is only available at https://${COMMAND_CONSOLE_HOST}` } }, 404);
    }
  }
  c.header("cache-control", "no-store");
  await next();
});

const SPANS = new Set(["1h", "6h", "24h", "7d"]);
const LIVE_STREAM_MAX_MS = 10 * 60_000;
const OVERVIEW_STREAM_MAX_MS = 15 * 60_000;
const OVERVIEW_PUSH_MS = 30_000;
const HEARTBEAT_MS = 15_000;

let sharedClient: { key: string; client: CommandTelemetryClient } | null = null;

/** One client (and response cache) per isolate and credential, so operators share upstream calls. */
export function commandTelemetry(deps: AppDeps): CommandTelemetryClient {
  if (deps.commandTelemetry) return deps.commandTelemetry;
  const cf = deps.config.cloudflare;
  const key = `${cf.enabled}:${cf.accountId ?? ""}:${cf.apiToken ? cf.apiToken.length : 0}`;
  if (!sharedClient || sharedClient.key !== key) {
    sharedClient = {
      key,
      client: new CommandTelemetryClient({
        config: { enabled: cf.enabled, apiToken: cf.apiToken, accountId: cf.accountId, timeoutMs: cf.timeoutMs, cacheTtlMs: cf.cacheTtlMs },
      }),
    };
  }
  return sharedClient.client;
}

function spanOf(c: Context<AppEnv>): ObservabilitySpan {
  const raw = c.req.query("span");
  if (raw !== undefined && !SPANS.has(raw)) throw new ValidationError("span must be one of 1h, 6h, 24h, 7d");
  return parseSpan(raw);
}

function environmentOf(c: Context<AppEnv>, required = true): CommandEnvironment | null {
  const raw = c.req.query("environment");
  if (!raw) {
    if (required) throw new ValidationError("environment is required (production or staging)");
    return null;
  }
  if (!isCommandEnvironment(raw)) throw new ValidationError("environment must be production or staging");
  return raw;
}

/** The environment this deployment itself runs in; database health is only observable for it. */
function selfEnvironment(deps: AppDeps): CommandEnvironment | null {
  return deps.config.appEnv === "production" ? "production" : deps.config.appEnv === "staging" ? "staging" : null;
}

function allowedEnvironments(ctx: CommandContext): CommandEnvironment[] {
  return COMMAND_ENVIRONMENTS.filter((env) => ctx.operator?.environments.includes(env));
}

function scriptsFor(environments: CommandEnvironment[]): string[] {
  return environments.map((env) => COMMAND_ENVIRONMENT_MANIFEST[env].script);
}

function consoleOrigin(deps: AppDeps): string {
  return deps.config.appEnv === "production" ? "https://observability.medveris.online" : deps.config.origin;
}

async function databaseHealth(deps: AppDeps): Promise<{ state: "healthy" | "unavailable"; latencyMs: number | null; error: string | null }> {
  const started = Date.now();
  try {
    await withTimeout("command.database", 2_000, () => deps.sql`select 1 as ok`);
    return { state: "healthy", latencyMs: Date.now() - started, error: null };
  } catch (error) {
    return { state: "unavailable", latencyMs: null, error: error instanceof Error ? error.name : "Error" };
  }
}

// ---------------------------------------------------------------------------------------------
// Identity, assurance and command sessions
// ---------------------------------------------------------------------------------------------

commandRoutes.get("/command/auth/status", async (c) => {
  const ctx = await loadCommandContext(c);
  const deps = c.get("deps");
  if (!ctx) return c.json({ signedIn: false, environment: deps.config.appEnv });
  const { auth } = ctx;
  return c.json({
    signedIn: true,
    environment: deps.config.appEnv,
    user: {
      id: auth.user.id,
      email: auth.user.email,
      displayName: auth.user.displayName,
      emailVerified: Boolean(auth.user.emailVerifiedAt),
      mfaEnrolled: Boolean(auth.user.mfaEnrolledAt),
      mfaVerified: auth.mfaVerified,
      status: auth.user.status,
    },
    operator: ctx.operator,
    roles: ctx.roles,
    permissions: [...ctx.permissions].sort(),
    session: { active: Boolean(ctx.sessionId), expiresAt: ctx.sessionExpiresAt },
  });
});

const stepUpSchema = z.object({ code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code from your authenticator") });

/** Opens a Command Centre session after a fresh TOTP check (step-up). One code opens one session. */
commandRoutes.post("/command/auth/step-up", async (c) => {
  const ctx = await loadCommandContext(c);
  assertAssurance(ctx);
  if (ctx.operator?.status !== "active") {
    throw new CommandAccessError(403, ctx.operator?.status === "pending" ? "command_access_pending" : ctx.operator?.status === "suspended" ? "command_operator_suspended" : "command_operator_required",
      "Command Centre access has not been granted to this account");
  }
  const body = stepUpSchema.parse(await c.req.json().catch(() => ({})));
  const deps = c.get("deps");
  const { auth } = ctx;
  const failures = await withCommandActor(c, (tx) => recentStepUpFailures(tx, auth.user.id));
  if (failures >= COMMAND_STEP_UP_MAX_FAILURES) {
    await withCommandActor(c, (tx) => writeCommandAudit(c, tx, "command.session.denied", { decision: "deny", reasonCode: "rate_limited", outcome: "denied" }));
    throw new CommandAccessError(403, "command_step_up_locked", "Too many incorrect codes. Wait 15 minutes and try again.");
  }
  if (!auth.user.totpSecretEnc) throw new CommandAccessError(403, "command_mfa_enrollment_required", "Set up an authenticator app before using the Command Centre");
  const secret = await decryptSecret(auth.user.totpSecretEnc, deps.config.mfaEncryptionKey);
  const nowStep = Math.floor(Date.now() / 30_000);
  let matchedStep: number | null = null;
  for (const step of [nowStep, nowStep - 1, nowStep + 1]) {
    if ((await totpCode(secret, step * 30_000)) === body.code) {
      matchedStep = step;
      break;
    }
  }
  if (matchedStep === null) {
    await withCommandActor(c, async (tx) => {
      await tx`insert into command_auth_failures (user_id) values (${auth.user.id})`;
      await writeCommandAudit(c, tx, "command.session.denied", { decision: "deny", reasonCode: "invalid_code", outcome: "denied" });
    });
    throw new CommandAccessError(401, "command_step_up_invalid", "That code is not valid. Check your authenticator and try again.");
  }
  const { token, hash } = await newCommandToken();
  const expiresAt = new Date(Math.min(Date.now() + COMMAND_SESSION_TTL_MS, auth.session.expiresAt.getTime()));
  try {
    await withCommandActor(c, async (tx) => {
      await tx`
        insert into command_sessions (user_id, session_id, token_hash, totp_step, expires_at)
        values (${auth.user.id}, ${auth.session.id}, ${hash}, ${matchedStep}, ${expiresAt})
      `;
      await writeCommandAudit(c, tx, "command.session.open", {
        resourceType: "CommandSession",
        metadata: { expiresAt: expiresAt.toISOString(), roles: ctx.roles },
      });
    });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      throw new CommandAccessError(401, "command_step_up_reused", "That code was already used. Wait for the next code.");
    }
    throw error;
  }
  setCommandCookie(c, token, expiresAt);
  return c.json({ ok: true, expiresAt: expiresAt.toISOString() });
});

commandRoutes.post("/command/auth/sign-out", async (c) => {
  const auth = c.get("auth");
  const token = getCookie(c, COMMAND_COOKIE);
  if (auth && token) {
    const hash = await commandTokenHash(token);
    await withCommandActor(c, async (tx) => {
      const rows = await tx`
        update command_sessions set revoked_at = now(), revoked_by = ${auth.user.id}, revoked_reason = 'sign-out'
         where token_hash = ${hash} and user_id = ${auth.user.id} and revoked_at is null
        returning id
      `;
      if (rows.length) await writeCommandAudit(c, tx, "command.session.close", { resourceType: "CommandSession", resourceId: String(rows[0]!.id) });
    });
  }
  clearCommandCookie(c);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------------------------
// Registration: access requests (existing identity) and invitations
// ---------------------------------------------------------------------------------------------

const REQUESTABLE_ROLES = COMMAND_BUILTIN_ROLES.filter((role) => role.key !== COMMAND_OWNER_ROLE).map((role) => role.key);

const accessRequestSchema = z.object({
  reason: z.string().trim().min(10, "Explain why you need access (at least 10 characters)").max(500),
  requestedRole: z.string().refine((value) => REQUESTABLE_ROLES.includes(value), "Choose a role to request"),
});

commandRoutes.post("/command/access-requests", async (c) => {
  const ctx = await loadCommandContext(c);
  assertAssurance(ctx);
  const body = accessRequestSchema.parse(await c.req.json().catch(() => ({})));
  const userId = ctx.auth.user.id;
  const status = ctx.operator?.status;
  if (status === "active") throw new ConflictError("You already have Command Centre access");
  if (status === "pending") throw new ConflictError("Your access request is already awaiting approval");
  if (status === "suspended") throw new CommandAccessError(403, "command_operator_suspended", "This operator account is suspended; contact a Platform Administrator");
  await withCommandActor(c, async (tx) => {
    if (status === "rejected") {
      await tx`
        update command_operators
           set status = 'pending', source = 'request', requested_role = ${body.requestedRole}, request_reason = ${body.reason},
               decided_by = null, decided_at = null, decision_note = null, updated_at = now()
         where user_id = ${userId}
      `;
    } else {
      await tx`
        insert into command_operators (user_id, status, source, requested_role, request_reason)
        values (${userId}, 'pending', 'request', ${body.requestedRole}, ${body.reason})
      `;
    }
    await writeCommandAudit(c, tx, "command.access.request", {
      resourceType: "CommandOperator",
      resourceId: userId,
      metadata: { requestedRole: body.requestedRole, resubmitted: status === "rejected" },
    });
  });
  return c.json({ ok: true, status: "pending" }, 201);
});

const acceptSchema = z.object({ token: z.string().trim().min(20).max(200) });

commandRoutes.post("/command/invitations/accept", async (c) => {
  const ctx = await loadCommandContext(c);
  assertAssurance(ctx);
  const body = acceptSchema.parse(await c.req.json().catch(() => ({})));
  const hash = await commandTokenHash(body.token);
  const accepted = await withCommandActor(c, async (tx) => {
    let rows;
    try {
      rows = await tx`select * from app.command_accept_invitation(${hash}, ${ctx.auth.user.email})`;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "22023") throw new ValidationError("This invitation is invalid, expired or already used");
      if (code === "42501") throw new CommandAccessError(403, "command_invitation_mismatch", (error as Error).message);
      throw error;
    }
    const row = rows[0]!;
    await writeCommandAudit(c, tx, "command.invitation.accept", {
      resourceType: "CommandInvitation",
      resourceId: String(row.acceptedInvitationId),
      metadata: { role: row.acceptedRole, environments: row.acceptedEnvironments },
    });
    return row;
  });
  return c.json({ ok: true, role: accepted.acceptedRole, environments: accepted.acceptedEnvironments });
});

// ---------------------------------------------------------------------------------------------
// Operator management and RBAC
// ---------------------------------------------------------------------------------------------

async function roleDefinitions(c: Context<AppEnv>): Promise<Map<string, { name: string; protected: boolean; builtin: boolean; permissions: string[] }>> {
  const rows = await withCommandActor(c, (tx) => tx`
    select r.key, r.name, r.protected, r.builtin, coalesce(array_agg(rp.permission order by rp.permission) filter (where rp.permission is not null), '{}') as permissions
      from command_roles r left join command_role_permissions rp on rp.role_key = r.key
     group by r.key, r.name, r.protected, r.builtin
  `);
  return new Map(rows.map((row) => [String(row.key), {
    name: String(row.name),
    protected: Boolean(row.protected),
    builtin: Boolean(row.builtin),
    permissions: (row.permissions as string[]) ?? [],
  }]));
}

function assertDelegable(ctx: CommandContext, roleKey: string, definitions: Awaited<ReturnType<typeof roleDefinitions>>): void {
  const role = definitions.get(roleKey);
  if (!role) throw new ValidationError(`Unknown role: ${roleKey}`);
  const verdict = canDelegate({ roles: ctx.roles, permissions: ctx.permissions }, { roleKey, permissions: role.permissions });
  if (!verdict.ok) throw new CommandAccessError(403, "command_delegation_exceeded", verdict.reason);
}

async function targetOperator(c: Context<AppEnv>, userId: string) {
  if (!z.string().uuid().safeParse(userId).success) throw new ValidationError("Invalid operator id");
  const rows = await withCommandActor(c, (tx) => tx`
    select o.user_id, o.status, o.environments,
           coalesce(array_agg(r.role_key) filter (where r.role_key is not null), '{}') as roles
      from command_operators o
      left join command_operator_roles r on r.user_id = o.user_id and r.revoked_at is null and (r.expires_at is null or r.expires_at > now())
     where o.user_id = ${userId}
     group by o.user_id, o.status, o.environments
  `);
  if (!rows[0]) throw new NotFoundError("Operator not found");
  return { userId, status: String(rows[0].status), environments: rows[0].environments as string[], roles: (rows[0].roles as string[]) ?? [] };
}

function assertNotSelf(ctx: CommandContext, userId: string, action: string): void {
  if (ctx.auth.user.id === userId) throw new CommandAccessError(403, "command_self_change", `You cannot ${action} your own operator account`);
}

function assertOwnerProtection(ctx: CommandContext, target: { roles: string[] }, action: string): void {
  if (target.roles.includes(COMMAND_OWNER_ROLE) && !ctx.roles.includes(COMMAND_OWNER_ROLE)) {
    throw new CommandAccessError(403, "command_owner_protected", `Only a Platform Owner can ${action} a Platform Owner`);
  }
}

async function assertNotLastOwner(c: Context<AppEnv>, target: { userId: string; roles: string[] }): Promise<void> {
  if (!target.roles.includes(COMMAND_OWNER_ROLE)) return;
  const [row] = await withCommandActor(c, (tx) => tx`
    select count(distinct o.user_id)::int as n
      from command_operators o join command_operator_roles r on r.user_id = o.user_id
     where o.status = 'active' and r.role_key = ${COMMAND_OWNER_ROLE} and r.revoked_at is null
       and (r.expires_at is null or r.expires_at > now()) and o.user_id <> ${target.userId}
  `);
  if (Number(row?.n ?? 0) < 1) throw new CommandAccessError(403, "command_last_owner", "The last active Platform Owner cannot be removed or suspended");
}

commandRoutes.get("/command/operators", async (c) => {
  await requireCommand(c, "operators.read");
  const rows = await withCommandActor(c, (tx) => tx`
    select o.user_id, u.email, u.display_name, u.status as account_status, (u.mfa_enrolled_at is not null) as mfa_enrolled,
           (u.email_verified_at is not null) as email_verified,
           o.status, o.source, o.environments, o.requested_role, o.request_reason, o.created_at, o.decided_at, o.decision_note,
           o.suspended_at,
           coalesce(array_agg(distinct r.role_key) filter (where r.role_key is not null), '{}') as roles,
           (select count(*)::int from command_sessions s where s.user_id = o.user_id and s.revoked_at is null and s.expires_at > now()) as active_sessions,
           (select max(s.last_seen_at) from command_sessions s where s.user_id = o.user_id) as last_seen_at
      from command_operators o
      join users u on u.id = o.user_id
      left join command_operator_roles r on r.user_id = o.user_id and r.revoked_at is null and (r.expires_at is null or r.expires_at > now())
     group by o.user_id, u.email, u.display_name, u.status, u.mfa_enrolled_at, u.email_verified_at
     order by case o.status when 'pending' then 0 when 'active' then 1 when 'suspended' then 2 else 3 end, u.email
  `);
  return c.json({
    operators: rows.map((row) => ({
      userId: String(row.userId),
      email: String(row.email),
      displayName: String(row.displayName ?? ""),
      accountStatus: String(row.accountStatus),
      mfaEnrolled: Boolean(row.mfaEnrolled),
      emailVerified: Boolean(row.emailVerified),
      status: String(row.status),
      source: String(row.source),
      environments: row.environments as string[],
      requestedRole: row.requestedRole ?? null,
      requestReason: row.requestReason ?? null,
      createdAt: row.createdAt,
      decidedAt: row.decidedAt,
      decisionNote: row.decisionNote ?? null,
      suspendedAt: row.suspendedAt,
      roles: row.roles as string[],
      activeSessions: Number(row.activeSessions ?? 0),
      lastSeenAt: row.lastSeenAt,
    })),
  });
});

const environmentsSchema = z.array(z.enum(COMMAND_ENVIRONMENTS)).min(1).max(2);
const approveSchema = z.object({
  roles: z.array(z.string()).min(1, "Assign at least one role").max(8),
  environments: environmentsSchema.default(["production", "staging"]),
  note: z.string().trim().max(500).optional(),
});

commandRoutes.post("/command/operators/:userId/approve", async (c) => {
  const ctx = await requireCommand(c, "operators.roles.assign");
  const userId = c.req.param("userId");
  assertNotSelf(ctx, userId, "approve");
  const body = approveSchema.parse(await c.req.json().catch(() => ({})));
  const target = await targetOperator(c, userId);
  if (target.status !== "pending" && target.status !== "rejected") throw new ConflictError(`Only pending requests can be approved (current status: ${target.status})`);
  const definitions = await roleDefinitions(c);
  for (const role of new Set(body.roles)) assertDelegable(ctx, role, definitions);
  await withCommandActor(c, async (tx) => {
    await tx`
      update command_operators
         set status = 'active', environments = ${body.environments}, decided_by = ${ctx.auth.user.id}, decided_at = now(),
             decision_note = ${body.note ?? null}, updated_at = now()
       where user_id = ${userId}
    `;
    for (const role of new Set(body.roles)) {
      await tx`
        insert into command_operator_roles (user_id, role_key, granted_by, reason)
        values (${userId}, ${role}, ${ctx.auth.user.id}, ${body.note ?? "Access request approved"})
        on conflict (user_id, role_key) where revoked_at is null do nothing
      `;
    }
    await writeCommandAudit(c, tx, "command.operator.approve", {
      resourceType: "CommandOperator",
      resourceId: userId,
      metadata: { before: { status: target.status, roles: target.roles }, after: { status: "active", roles: [...new Set(body.roles)], environments: body.environments } },
    });
  });
  return c.json({ ok: true });
});

commandRoutes.post("/command/operators/:userId/reject", async (c) => {
  const ctx = await requireCommand(c, "operators.roles.assign");
  const userId = c.req.param("userId");
  assertNotSelf(ctx, userId, "reject");
  const body = z.object({ note: z.string().trim().min(3, "Give a reason").max(500) }).parse(await c.req.json().catch(() => ({})));
  const target = await targetOperator(c, userId);
  if (target.status !== "pending") throw new ConflictError("Only pending requests can be rejected");
  await withCommandActor(c, async (tx) => {
    await tx`
      update command_operators set status = 'rejected', decided_by = ${ctx.auth.user.id}, decided_at = now(),
             decision_note = ${body.note}, updated_at = now()
       where user_id = ${userId}
    `;
    await writeCommandAudit(c, tx, "command.operator.reject", { resourceType: "CommandOperator", resourceId: userId, metadata: { note: body.note } });
  });
  return c.json({ ok: true });
});

const rolesSchema = z.object({
  roles: z.array(z.string()).max(8),
  environments: environmentsSchema.optional(),
  expiresAt: z.string().datetime().optional().nullable(),
  reason: z.string().trim().max(500).optional(),
});

commandRoutes.put("/command/operators/:userId/roles", async (c) => {
  const ctx = await requireCommand(c, "operators.roles.assign");
  const userId = c.req.param("userId");
  assertNotSelf(ctx, userId, "change roles on");
  const body = rolesSchema.parse(await c.req.json().catch(() => ({})));
  const target = await targetOperator(c, userId);
  if (target.status !== "active") throw new ConflictError("Roles can only be changed for active operators");
  const definitions = await roleDefinitions(c);
  const wanted = new Set(body.roles);
  const added = [...wanted].filter((role) => !target.roles.includes(role));
  const removed = target.roles.filter((role) => !wanted.has(role));
  for (const role of [...added, ...removed]) assertDelegable(ctx, role, definitions);
  if (removed.includes(COMMAND_OWNER_ROLE)) await assertNotLastOwner(c, target);
  if (body.expiresAt && new Date(body.expiresAt).getTime() <= Date.now()) throw new ValidationError("expiresAt must be in the future");
  await withCommandActor(c, async (tx) => {
    for (const role of removed) {
      await tx`
        update command_operator_roles set revoked_at = now(), revoked_by = ${ctx.auth.user.id}
         where user_id = ${userId} and role_key = ${role} and revoked_at is null
      `;
    }
    for (const role of added) {
      await tx`
        insert into command_operator_roles (user_id, role_key, granted_by, expires_at, reason)
        values (${userId}, ${role}, ${ctx.auth.user.id}, ${body.expiresAt ?? null}, ${body.reason ?? null})
      `;
    }
    if (body.environments) {
      await tx`update command_operators set environments = ${body.environments}, updated_at = now() where user_id = ${userId}`;
    }
    await writeCommandAudit(c, tx, "command.operator.roles.change", {
      resourceType: "CommandOperator",
      resourceId: userId,
      metadata: {
        before: { roles: target.roles, environments: target.environments },
        after: { roles: [...wanted], environments: body.environments ?? target.environments },
        added, removed, expiresAt: body.expiresAt ?? null, reason: body.reason ?? null,
      },
    });
  });
  return c.json({ ok: true, added, removed });
});

async function revokeCommandSessions(tx: Parameters<Parameters<typeof withCommandActor>[1]>[0], userId: string, actorId: string, reason: string): Promise<number> {
  const rows = await tx`
    update command_sessions set revoked_at = now(), revoked_by = ${actorId}, revoked_reason = ${reason}
     where user_id = ${userId} and revoked_at is null and expires_at > now()
    returning id
  `;
  return rows.length;
}

commandRoutes.post("/command/operators/:userId/suspend", async (c) => {
  const ctx = await requireCommand(c, "operators.deactivate");
  const userId = c.req.param("userId");
  assertNotSelf(ctx, userId, "suspend");
  const body = z.object({ reason: z.string().trim().min(3, "Give a reason").max(500) }).parse(await c.req.json().catch(() => ({})));
  const target = await targetOperator(c, userId);
  if (target.status !== "active") throw new ConflictError("Only active operators can be suspended");
  assertOwnerProtection(ctx, target, "suspend");
  await assertNotLastOwner(c, target);
  const revoked = await withCommandActor(c, async (tx) => {
    await tx`
      update command_operators set status = 'suspended', suspended_by = ${ctx.auth.user.id}, suspended_at = now(),
             decision_note = ${body.reason}, updated_at = now()
       where user_id = ${userId}
    `;
    const count = await revokeCommandSessions(tx, userId, ctx.auth.user.id, `suspended: ${body.reason}`);
    await writeCommandAudit(c, tx, "command.operator.suspend", {
      resourceType: "CommandOperator", resourceId: userId,
      metadata: { reason: body.reason, revokedSessions: count, before: { status: "active" }, after: { status: "suspended" } },
    });
    return count;
  });
  return c.json({ ok: true, revokedSessions: revoked });
});

commandRoutes.post("/command/operators/:userId/reactivate", async (c) => {
  const ctx = await requireCommand(c, "operators.deactivate");
  const userId = c.req.param("userId");
  assertNotSelf(ctx, userId, "reactivate");
  const target = await targetOperator(c, userId);
  if (target.status !== "suspended") throw new ConflictError("Only suspended operators can be reactivated");
  assertOwnerProtection(ctx, target, "reactivate");
  await withCommandActor(c, async (tx) => {
    await tx`update command_operators set status = 'active', suspended_by = null, suspended_at = null, updated_at = now() where user_id = ${userId}`;
    await writeCommandAudit(c, tx, "command.operator.reactivate", {
      resourceType: "CommandOperator", resourceId: userId, metadata: { before: { status: "suspended" }, after: { status: "active" } },
    });
  });
  return c.json({ ok: true });
});

commandRoutes.post("/command/operators/:userId/sessions/revoke", async (c) => {
  const ctx = await requireCommand(c, ["security.access.manage", "operators.deactivate"]);
  const userId = c.req.param("userId");
  const target = await targetOperator(c, userId);
  if (userId !== ctx.auth.user.id) assertOwnerProtection(ctx, target, "revoke sessions of");
  const count = await withCommandActor(c, async (tx) => {
    const revoked = await revokeCommandSessions(tx, userId, ctx.auth.user.id, "revoked by operator");
    await writeCommandAudit(c, tx, "command.operator.sessions.revoke", { resourceType: "CommandOperator", resourceId: userId, metadata: { revokedSessions: revoked } });
    return revoked;
  });
  if (userId === ctx.auth.user.id) clearCommandCookie(c);
  return c.json({ ok: true, revokedSessions: count });
});

commandRoutes.get("/command/invitations", async (c) => {
  await requireCommand(c, ["operators.invite", "operators.read"]);
  const rows = await withCommandActor(c, (tx) => tx`
    select i.id, i.email, i.role_key, i.environments, i.created_at, i.expires_at, i.accepted_at, i.revoked_at, u.email as invited_by_email
      from command_invitations i join users u on u.id = i.invited_by
     order by i.created_at desc limit 200
  `);
  return c.json({
    invitations: rows.map((row) => ({
      id: String(row.id), email: String(row.email), role: String(row.roleKey), environments: row.environments as string[],
      createdAt: row.createdAt, expiresAt: row.expiresAt, acceptedAt: row.acceptedAt, revokedAt: row.revokedAt,
      invitedBy: String(row.invitedByEmail),
      state: row.revokedAt ? "revoked" : row.acceptedAt ? "accepted" : new Date(row.expiresAt as string) < new Date() ? "expired" : "open",
    })),
  });
});

const inviteSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  role: z.string(),
  environments: environmentsSchema.default(["production", "staging"]),
  expiresInDays: z.number().int().min(1).max(14).default(7),
});

commandRoutes.post("/command/invitations", async (c) => {
  const ctx = await requireCommand(c, "operators.invite");
  const body = inviteSchema.parse(await c.req.json().catch(() => ({})));
  const definitions = await roleDefinitions(c);
  assertDelegable(ctx, body.role, definitions);
  for (const env of body.environments) {
    if (!ctx.operator?.environments.includes(env)) throw new CommandAccessError(403, "command_environment_denied", `You cannot grant access to ${env}`);
  }
  const { token, hash } = await newCommandToken();
  const expiresAt = new Date(Date.now() + body.expiresInDays * 86_400_000);
  const id = await withCommandActor(c, async (tx) => {
    const [row] = await tx`
      insert into command_invitations (email, role_key, environments, token_hash, invited_by, expires_at)
      values (${body.email}, ${body.role}, ${body.environments}, ${hash}, ${ctx.auth.user.id}, ${expiresAt})
      returning id
    `;
    await writeCommandAudit(c, tx, "command.invitation.create", {
      resourceType: "CommandInvitation", resourceId: String(row!.id),
      metadata: { email: body.email, role: body.role, environments: body.environments, expiresAt: expiresAt.toISOString() },
    });
    return String(row!.id);
  });
  // The token is shown once to the inviting administrator, who delivers it to the invitee.
  return c.json({ id, expiresAt: expiresAt.toISOString(), acceptUrl: `${consoleOrigin(c.get("deps"))}/command/accept#token=${token}` }, 201);
});

commandRoutes.post("/command/invitations/:id/revoke", async (c) => {
  const ctx = await requireCommand(c, "operators.invite");
  const id = c.req.param("id");
  if (!z.string().uuid().safeParse(id).success) throw new ValidationError("Invalid invitation id");
  await withCommandActor(c, async (tx) => {
    const rows = await tx`
      update command_invitations set revoked_at = now(), revoked_by = ${ctx.auth.user.id}
       where id = ${id} and accepted_at is null and revoked_at is null returning id
    `;
    if (!rows.length) throw new ConflictError("Only open invitations can be revoked");
    await writeCommandAudit(c, tx, "command.invitation.revoke", { resourceType: "CommandInvitation", resourceId: id });
  });
  return c.json({ ok: true });
});

commandRoutes.get("/command/rbac", async (c) => {
  await requireCommand(c, "operators.read");
  const [definitions, holders] = await Promise.all([
    roleDefinitions(c),
    withCommandActor(c, (tx) => tx`
      select r.role_key, count(*)::int as n from command_operator_roles r join command_operators o on o.user_id = r.user_id
       where r.revoked_at is null and (r.expires_at is null or r.expires_at > now()) and o.status = 'active'
       group by r.role_key
    `),
  ]);
  const counts = new Map(holders.map((row) => [String(row.roleKey), Number(row.n)]));
  const descriptions = await withCommandActor(c, (tx) => tx`select key, description from command_roles`);
  const describe = new Map(descriptions.map((row) => [String(row.key), String(row.description)]));
  return c.json({
    permissions: COMMAND_PERMISSIONS.map((key) => ({ key })),
    roles: [...definitions.entries()].map(([key, role]) => ({
      key, name: role.name, description: describe.get(key) ?? "", builtin: role.builtin, protected: role.protected,
      permissions: role.permissions, holders: counts.get(key) ?? 0,
    })).sort((a, b) => Number(b.builtin) - Number(a.builtin) || a.name.localeCompare(b.name)),
  });
});

const customRoleSchema = z.object({
  key: z.string().trim(),
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(500).default(""),
  permissions: z.array(z.string()).min(1).max(COMMAND_PERMISSIONS.length),
});

function validatePermissions(ctx: CommandContext, permissions: string[]): CommandPermission[] {
  const unique = [...new Set(permissions)];
  for (const permission of unique) if (!isCommandPermission(permission)) throw new ValidationError(`Unknown permission: ${permission}`);
  const exceeding = unique.filter((permission) => !ctx.permissions.has(permission as CommandPermission));
  if (exceeding.length) throw new CommandAccessError(403, "command_delegation_exceeded", `You cannot grant permissions you do not hold: ${exceeding.join(", ")}`);
  return unique as CommandPermission[];
}

commandRoutes.post("/command/rbac/roles", async (c) => {
  const ctx = await requireCommand(c, "platform.settings.manage");
  const body = customRoleSchema.parse(await c.req.json().catch(() => ({})));
  if (!isValidCustomRoleKey(body.key)) throw new ValidationError("Role key must be 3-40 lower-case letters, digits or underscores and must not match a built-in role");
  const permissions = validatePermissions(ctx, body.permissions);
  await withCommandActor(c, async (tx) => {
    const existing = await tx`select 1 from command_roles where key = ${body.key}`;
    if (existing.length) throw new ConflictError("A role with this key already exists");
    await tx`insert into command_roles (key, name, description, created_by) values (${body.key}, ${body.name}, ${body.description}, ${ctx.auth.user.id})`;
    for (const permission of permissions) await tx`insert into command_role_permissions (role_key, permission) values (${body.key}, ${permission})`;
    await writeCommandAudit(c, tx, "command.role.create", { resourceType: "CommandRole", metadata: { key: body.key, name: body.name, permissions } });
  });
  return c.json({ ok: true }, 201);
});

commandRoutes.put("/command/rbac/roles/:key", async (c) => {
  const ctx = await requireCommand(c, "platform.settings.manage");
  const key = c.req.param("key");
  const body = customRoleSchema.omit({ key: true }).parse(await c.req.json().catch(() => ({})));
  const definitions = await roleDefinitions(c);
  const role = definitions.get(key);
  if (!role) throw new NotFoundError("Role not found");
  if (role.builtin || role.protected) throw new CommandAccessError(403, "command_builtin_role", "Built-in roles cannot be modified");
  const permissions = validatePermissions(ctx, body.permissions);
  // Removing permissions also requires holding them, so a delegated administrator cannot strip what they could not grant.
  validatePermissions(ctx, role.permissions);
  await withCommandActor(c, async (tx) => {
    await tx`update command_roles set name = ${body.name}, description = ${body.description}, updated_at = now() where key = ${key}`;
    await tx`delete from command_role_permissions where role_key = ${key}`;
    for (const permission of permissions) await tx`insert into command_role_permissions (role_key, permission) values (${key}, ${permission})`;
    await writeCommandAudit(c, tx, "command.role.update", {
      resourceType: "CommandRole",
      metadata: { key, before: { name: role.name, permissions: role.permissions }, after: { name: body.name, permissions } },
    });
  });
  return c.json({ ok: true });
});

commandRoutes.delete("/command/rbac/roles/:key", async (c) => {
  const ctx = await requireCommand(c, "platform.settings.manage");
  const key = c.req.param("key");
  const definitions = await roleDefinitions(c);
  const role = definitions.get(key);
  if (!role) throw new NotFoundError("Role not found");
  if (role.builtin || role.protected) throw new CommandAccessError(403, "command_builtin_role", "Built-in roles cannot be deleted");
  validatePermissions(ctx, role.permissions);
  await withCommandActor(c, async (tx) => {
    const holders = await tx`select 1 from command_operator_roles where role_key = ${key} limit 1`;
    if (holders.length) throw new ConflictError("This role has been assigned; revoke it from operators before deleting it");
    await tx`delete from command_roles where key = ${key}`;
    await writeCommandAudit(c, tx, "command.role.delete", { resourceType: "CommandRole", metadata: { key, permissions: role.permissions } });
  });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------------------------
// Observability (read-only Cloudflare telemetry)
// ---------------------------------------------------------------------------------------------

function requestedEnvironments(c: Context<AppEnv>, ctx: CommandContext): CommandEnvironment[] {
  const env = environmentOf(c, false);
  const allowed = allowedEnvironments(ctx);
  if (env) {
    if (!allowed.includes(env)) throw new CommandAccessError(403, "command_environment_denied", `You are not authorized for the ${env} environment`);
    return [env];
  }
  return allowed;
}

async function overviewSnapshot(c: Context<AppEnv>, ctx: CommandContext, span: ObservabilitySpan) {
  const deps = c.get("deps");
  const client = commandTelemetry(deps);
  const environments = allowedEnvironments(ctx);
  const scripts = scriptsFor(environments);
  const self = selfEnvironment(deps);
  const [metrics, workers, database, issues, ...deployments] = await Promise.all([
    client.metrics(scripts, span),
    client.workers(),
    databaseHealth(deps),
    ctx.permissions.has("observability.logs.read") ? client.issues(scripts, span) : Promise.resolve(null),
    ...scripts.map((script) => client.deployments(script)),
  ]);
  const perEnvironment = environments.map((environment, index) => {
    const script = COMMAND_ENVIRONMENT_MANIFEST[environment].script;
    const m = metrics.ok ? metrics.data?.find((entry) => entry.script === script) ?? null : null;
    const deployed = workers.ok ? workers.data?.some((worker) => worker.name === script) ?? false : null;
    const latest = deployments[index]?.ok ? deployments[index]!.data?.[0] ?? null : null;
    const db = environment === self
      ? { state: database.state, latencyMs: database.latencyMs, observedFrom: self }
      : { state: "unknown" as const, latencyMs: null, observedFrom: self, note: `Database health is measured from inside each environment; this console runs in ${self ?? deps.config.appEnv}.` };
    const errorRate = m?.errorRate ?? null;
    const health: "healthy" | "degraded" | "unavailable" | "unknown" =
      deployed === false ? "unavailable"
        : db.state === "unavailable" ? "unavailable"
          : errorRate !== null && m && m.requests >= 20 && errorRate >= 0.05 ? "degraded"
            : !metrics.ok ? "unknown"
              : "healthy";
    return {
      environment,
      script,
      health,
      deployed,
      requests: m ? m.requests : null,
      errors: m ? m.errors : null,
      errorRate,
      cpuTimeP99Ms: m?.cpuTimeP99Ms ?? null,
      series: m?.series ?? [],
      database: db,
      latestDeployment: latest,
      deploymentsAvailable: deployments[index]?.ok ?? false,
    };
  });
  const healthRank = { unavailable: 3, degraded: 2, unknown: 1, healthy: 0 } as const;
  const overall = perEnvironment.reduce<"healthy" | "degraded" | "unavailable" | "unknown">(
    (worst, entry) => (healthRank[entry.health] > healthRank[worst] ? entry.health : worst), "healthy");
  return {
    generatedAt: new Date().toISOString(),
    span,
    overall: perEnvironment.length ? overall : "unknown",
    environments: perEnvironment,
    telemetry: {
      configured: client.isConfigured(),
      metrics: { ok: metrics.ok, error: metrics.error, stale: metrics.stale, fetchedAt: metrics.fetchedAt },
      inventory: { ok: workers.ok, error: workers.error },
      issues: issues ? { ok: issues.ok, error: issues.error } : null,
      cacheTtlSeconds: Math.round(deps.config.cloudflare.cacheTtlMs / 1000),
    },
    issues: issues?.ok ? (issues.data ?? []).slice(0, 10) : [],
    incidents: deriveIncidents(perEnvironment, metrics.ok, issues?.ok ? issues.data ?? [] : []),
  };
}

function deriveIncidents(
  environments: Array<{ environment: string; health: string; errorRate: number | null; requests: number | null; database: { state: string }; deployed: boolean | null }>,
  metricsOk: boolean,
  issues: Array<{ message: string; classification: string; count: number; script: string | null; lastSeen: string }>,
) {
  const incidents: Array<{ id: string; severity: "critical" | "warning" | "info"; title: string; detail: string; environment: string | null; source: string }> = [];
  for (const env of environments) {
    if (env.deployed === false) incidents.push({ id: `${env.environment}-not-deployed`, severity: "critical", environment: env.environment, source: "inventory", title: `${env.environment}: Worker not found`, detail: "The Worker script is missing from the Cloudflare account inventory." });
    if (env.database.state === "unavailable") incidents.push({ id: `${env.environment}-db`, severity: "critical", environment: env.environment, source: "database", title: `${env.environment}: database unreachable`, detail: "The health query through Hyperdrive failed." });
    if (env.errorRate !== null && (env.requests ?? 0) >= 20 && env.errorRate >= 0.05) {
      incidents.push({ id: `${env.environment}-errors`, severity: env.errorRate >= 0.2 ? "critical" : "warning", environment: env.environment, source: "metrics", title: `${env.environment}: elevated error rate`, detail: `${(env.errorRate * 100).toFixed(1)}% of ${env.requests} invocations failed in the window.` });
    }
  }
  if (!metricsOk) incidents.push({ id: "telemetry-metrics", severity: "warning", environment: null, source: "telemetry", title: "Workers metrics unavailable", detail: "Cloudflare metrics could not be read; health is shown as unknown rather than healthy." });
  for (const issue of issues.filter((entry) => entry.classification === "new").slice(0, 5)) {
    incidents.push({ id: `issue-${issue.lastSeen}-${issue.count}`, severity: "warning", environment: null, source: "workers-logs", title: `New error: ${issue.message.slice(0, 80)}`, detail: `${issue.count} occurrence(s) in ${issue.script ?? "unknown Worker"}, last at ${issue.lastSeen}.` });
  }
  return incidents;
}

commandRoutes.get("/command/overview", async (c) => {
  const ctx = await requireCommand(c, "observability.dashboard.read");
  return c.json(await overviewSnapshot(c, ctx, spanOf(c)));
});

function sseResponse(start: (send: (event: string, data: unknown) => void, close: () => void, signal: AbortSignal) => Promise<() => void>): Response {
  const encoder = new TextEncoder();
  const abort = new AbortController();
  let cleanup: (() => void) | null = null;
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          closed = true;
        }
      };
      const close = () => {
        if (closed) return;
        closed = true;
        abort.abort();
        cleanup?.();
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      try {
        cleanup = await start(send, close, abort.signal);
      } catch (error) {
        send("error", { message: error instanceof Error ? error.message : "Stream failed" });
        close();
      }
    },
    cancel() {
      closed = true;
      abort.abort();
      cleanup?.();
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
    },
  });
}

/** Overview snapshots over SSE; telemetry comes from the shared cache, so streams add no upstream load. */
commandRoutes.get("/command/stream", async (c) => {
  const ctx = await requireCommand(c, "observability.dashboard.read");
  const span = spanOf(c);
  return sseResponse(async (send, close) => {
    const push = async () => {
      try {
        send("overview", await overviewSnapshot(c, ctx, span));
      } catch (error) {
        send("error", { message: error instanceof Error ? error.message : "Snapshot failed" });
      }
    };
    send("ready", { pushEverySeconds: OVERVIEW_PUSH_MS / 1000, maxSeconds: OVERVIEW_STREAM_MAX_MS / 1000 });
    await push();
    const pushTimer = setInterval(() => void push(), OVERVIEW_PUSH_MS);
    const heartbeat = setInterval(() => send("heartbeat", { at: new Date().toISOString() }), HEARTBEAT_MS);
    const stop = setTimeout(() => {
      send("end", { reason: "Stream lifetime reached; reconnecting resumes it" });
      close();
    }, OVERVIEW_STREAM_MAX_MS);
    return () => {
      clearInterval(pushTimer);
      clearInterval(heartbeat);
      clearTimeout(stop);
    };
  });
});

commandRoutes.get("/command/workers", async (c) => {
  const ctx = await requireCommand(c, "workers.read");
  const client = commandTelemetry(c.get("deps"));
  const environments = requestedEnvironments(c, ctx);
  const [workers, domains, ...deployments] = await Promise.all([
    client.workers(),
    client.domains(),
    ...environments.map((env) => client.deployments(COMMAND_ENVIRONMENT_MANIFEST[env].script)),
  ]);
  const services = environments.map((env, index) => {
    const manifest = COMMAND_ENVIRONMENT_MANIFEST[env];
    const discovered = workers.ok ? workers.data?.find((worker) => worker.name === manifest.script) ?? null : null;
    return {
      environment: env,
      script: manifest.script,
      status: !workers.ok ? "unknown" : discovered ? "deployed" : "not-found",
      worker: discovered,
      hostnames: domains.ok ? domains.data?.filter((domain) => domain.service === manifest.script).map((domain) => domain.hostname) ?? [] : null,
      configuredRoutes: manifest.hostnames,
      latestDeployment: deployments[index]?.ok ? deployments[index]!.data?.[0] ?? null : null,
      deploymentsError: deployments[index]?.ok ? null : deployments[index]?.error ?? null,
    };
  });
  return c.json({
    services,
    otherMedverisScripts: workers.ok ? (workers.data ?? []).filter((worker) => !services.some((service) => service.script === worker.name)).map((worker) => worker.name) : [],
    inventory: { ok: workers.ok, error: workers.error, fetchedAt: workers.fetchedAt },
    domains: { ok: domains.ok, error: domains.error },
  });
});

commandRoutes.get("/command/deployments", async (c) => {
  const env = environmentOf(c)!;
  await requireCommand(c, "workers.read", { environment: env });
  const client = commandTelemetry(c.get("deps"));
  const script = COMMAND_ENVIRONMENT_MANIFEST[env].script;
  const [deployments, versions] = await Promise.all([client.deployments(script), client.versions(script)]);
  return c.json({ environment: env, script, deployments, versions });
});

commandRoutes.get("/command/metrics", async (c) => {
  const ctx = await requireCommand(c, "observability.metrics.read");
  const environments = requestedEnvironments(c, ctx);
  const span = spanOf(c);
  const metrics = await commandTelemetry(c.get("deps")).metrics(scriptsFor(environments), span);
  return c.json({ span, environments, metrics });
});

const logQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  level: z.enum(["debug", "info", "log", "warn", "error"]).optional(),
  outcome: z.string().regex(/^[a-zA-Z]{2,40}$/).optional(),
  errorsOnly: z.enum(["true", "false"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).max(10_000).optional(),
  requestId: z.string().regex(/^[A-Za-z0-9-]{6,80}$/).optional(),
});

async function logSearch(c: Context<AppEnv>, ctx: CommandContext) {
  const environments = requestedEnvironments(c, ctx);
  const span = spanOf(c);
  const query = logQuerySchema.parse(c.req.query());
  const result = await commandTelemetry(c.get("deps")).logs({
    scripts: scriptsFor(environments),
    span,
    search: query.q ?? null,
    level: query.level ?? null,
    outcome: query.outcome ?? null,
    errorsOnly: query.errorsOnly === "true",
    limit: query.limit ?? 100,
    offset: query.offset ?? 0,
    requestId: query.requestId ?? null,
  });
  return { environments, span, query, result };
}

commandRoutes.get("/command/logs", async (c) => {
  const ctx = await requireCommand(c, "observability.logs.read");
  const { environments, span, result } = await logSearch(c, ctx);
  return c.json({
    environments,
    span,
    logs: result,
    disclosure: "Workers Logs are stored by Cloudflare with head-based sampling and a limited retention period; search results reflect what was retained.",
  });
});

commandRoutes.get("/command/logs/export", async (c) => {
  const ctx = await requireCommand(c, "observability.logs.read");
  const { environments, span, query, result } = await logSearch(c, ctx);
  if (!result.ok) return c.json({ error: { code: "telemetry_unavailable", message: result.error ?? "Logs are unavailable" } }, 503);
  const events = result.data?.events ?? [];
  await withCommandActor(c, (tx) => writeCommandAudit(c, tx, "command.logs.export", {
    resourceType: "WorkersLogs",
    metadata: { environments, span, rows: events.length, filters: { ...query } },
  }));
  const header = ["timestamp", "environment", "script", "level", "outcome", "status", "method", "route", "requestId", "correlationId", "version", "wallMs", "message", "error"];
  const escape = (value: unknown) => {
    const text = value === null || value === undefined ? "" : String(value);
    const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const csv = [header.join(","), ...events.map((event) => [
    event.timestamp, event.environment, event.script, event.level, event.outcome, event.status, event.method, event.route,
    event.requestId, event.correlationId, event.version, event.wallMs, event.message, event.error,
  ].map(escape).join(","))].join("\n");
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="medveris-workers-logs-${span}.csv"`,
      "cache-control": "no-store",
    },
  });
});

/** Live tail over SSE. One Cloudflare tail per stream, deleted when the client disconnects or the lifetime ends. */
commandRoutes.get("/command/logs/live", async (c) => {
  const env = environmentOf(c)!;
  const ctx = await requireCommand(c, "observability.logs.live", { environment: env });
  const errorsOnly = c.req.query("errorsOnly") === "true";
  const search = (c.req.query("q") ?? "").trim().toLowerCase().slice(0, 200);
  const script = COMMAND_ENVIRONMENT_MANIFEST[env].script;
  const client = commandTelemetry(c.get("deps"));
  await withCommandActor(c, (tx) => writeCommandAudit(c, tx, "command.logs.live.start", {
    resourceType: "WorkersTail", environment: env, metadata: { script, errorsOnly, search: Boolean(search) },
  }));
  void ctx;
  return sseResponse(async (send, close) => {
    let delivered = 0;
    const matches = (event: LiveTailEvent) => {
      if (errorsOnly && event.outcome === "ok" && !event.exceptions.length && !event.logs.some((log) => log.level === "error") && (event.status ?? 0) < 500) return false;
      if (search) {
        const haystack = [event.route, event.method, event.outcome, ...event.logs.map((log) => log.message), ...event.exceptions.map((error) => `${error.name} ${error.message}`)].join(" ").toLowerCase();
        if (!haystack.includes(search)) return false;
      }
      return true;
    };
    const tail = await client.openLiveTail(script, (event) => {
      if (!matches(event)) return;
      delivered += 1;
      send("event", { environment: env, ...event });
    }, (reason) => {
      send("disconnected", { reason });
      close();
    });
    send("ready", {
      environment: env,
      script,
      expiresAt: tail.expiresAt,
      maxSeconds: LIVE_STREAM_MAX_MS / 1000,
      disclosure: "Live tail is not retained and Cloudflare samples it under high load; use historical search for complete records.",
    });
    const heartbeat = setInterval(() => send("heartbeat", { at: new Date().toISOString(), delivered }), HEARTBEAT_MS);
    const stop = setTimeout(() => {
      send("end", { reason: "Live tail lifetime reached; resume to continue" });
      close();
    }, LIVE_STREAM_MAX_MS);
    return () => {
      clearInterval(heartbeat);
      clearTimeout(stop);
      void tail.close();
    };
  });
});

commandRoutes.get("/command/traces", async (c) => {
  const ctx = await requireCommand(c, "observability.traces.read");
  const environments = requestedEnvironments(c, ctx);
  const span = spanOf(c);
  const traces = await commandTelemetry(c.get("deps")).traces(scriptsFor(environments), span);
  return c.json({
    environments,
    span,
    traces,
    disclosure: "Traces come from Workers tracing (enabled in wrangler.jsonc) and are sampled by Cloudflare; spans appear only for sampled invocations.",
  });
});

commandRoutes.get("/command/issues", async (c) => {
  const ctx = await requireCommand(c, "observability.logs.read");
  const environments = requestedEnvironments(c, ctx);
  const span = spanOf(c);
  const issues = await commandTelemetry(c.get("deps")).issues(scriptsFor(environments), span);
  return c.json({ environments, span, issues, disclosure: "Issues group error-level Workers Logs in the window by message; counts reflect sampled logs." });
});

commandRoutes.get("/command/incidents", async (c) => {
  const ctx = await requireCommand(c, "observability.dashboard.read");
  const snapshot = await overviewSnapshot(c, ctx, spanOf(c));
  return c.json({
    generatedAt: snapshot.generatedAt,
    incidents: snapshot.incidents,
    disclosure: "Incidents are derived live from metrics, inventory, database health and new Workers errors; there is no separate incident store yet.",
  });
});

commandRoutes.get("/command/infrastructure", async (c) => {
  const ctx = await requireCommand(c, "infrastructure.read");
  const deps = c.get("deps");
  const client = commandTelemetry(deps);
  const environments = allowedEnvironments(ctx);
  const self = selfEnvironment(deps);
  const [database, hyperdrive, r2, queues, durableObjects, domains] = await Promise.all([
    databaseHealth(deps), client.hyperdrive(), client.r2(), client.queues(), client.durableObjects(), client.domains(),
  ]);
  let migrations: { state: string; latest: string | null; applied: number | null; error: string | null } | null = null;
  if (ctx.permissions.has("infrastructure.database.read")) {
    try {
      const [row] = await deps.sql`select max(version) as latest, count(*)::int as applied from schema_migrations`;
      migrations = { state: "known", latest: (row?.latest as string | null) ?? null, applied: Number(row?.applied ?? 0), error: null };
    } catch (error) {
      migrations = { state: "unavailable", latest: null, applied: null, error: (error as { code?: string }).code === "42501" ? "The runtime role cannot read migration state" : "Migration state could not be read" };
    }
  }
  const inEnv = <T extends { environment: string | null }>(list: T[] | null) => (list ?? []).filter((item) => item.environment === null || environments.includes(item.environment as CommandEnvironment));
  return c.json({
    observedFrom: self ?? deps.config.appEnv,
    environments,
    database: {
      environment: self,
      ...database,
      note: "Measured from this deployment through its Hyperdrive binding; other environments report their own database health.",
    },
    migrations,
    hyperdrive: { ok: hyperdrive.ok, error: hyperdrive.error, items: inEnv(hyperdrive.data) },
    r2: { ok: r2.ok, error: r2.error, items: inEnv(r2.data), metrics: "Storage and request metrics are not collected by this release" },
    queues: { ok: queues.ok, error: queues.error, items: inEnv(queues.data), backlog: "Queue backlog is not exposed by the configured APIs" },
    durableObjects: { ok: durableObjects.ok, error: durableObjects.error, items: inEnv(durableObjects.data) },
    kv: { state: "not-configured", note: "No KV namespaces are bound to Medveris Workers" },
    analyticsEngine: { state: "not-configured", note: "No Analytics Engine datasets are bound; tenant-level custom analytics are not collected" },
    routes: {
      domains: { ok: domains.ok, error: domains.error, items: inEnv(domains.data) },
      configured: environments.map((env) => ({ environment: env, hostnames: COMMAND_ENVIRONMENT_MANIFEST[env].hostnames })),
    },
  });
});

commandRoutes.get("/command/security", async (c) => {
  const ctx = await requireCommand(c, "security.events.read");
  const span = spanOf(c);
  const minutes = { "1h": 60, "6h": 360, "24h": 1440, "7d": 10_080 }[span];
  const { summary, events, operators, sessions } = await withCommandActor(c, async (tx) => ({
    summary: await tx`select * from app.command_security_summary(${minutes})`,
    events: await tx`select * from app.command_security_events(${minutes}, 200)`,
    operators: await tx`
      select o.user_id, u.email, o.status, (u.mfa_enrolled_at is not null) as mfa_enrolled, u.status as account_status
        from command_operators o join users u on u.id = o.user_id order by u.email
    `,
    sessions: ctx.permissions.has("security.access.manage") || ctx.permissions.has("operators.read")
      ? await tx`
          select s.id, s.user_id, u.email, s.created_at, s.expires_at, s.last_seen_at
            from command_sessions s join users u on u.id = s.user_id
           where s.revoked_at is null and s.expires_at > now() order by s.last_seen_at desc limit 100
        `
      : [],
  }));
  const count = (predicate: (row: Record<string, unknown>) => boolean) => summary.filter(predicate).reduce((sum, row) => sum + Number(row.events ?? 0), 0);
  return c.json({
    span,
    totals: {
      failedSignIns: count((row) => String(row.action).startsWith("auth.") && row.decision === "deny"),
      commandDenials: count((row) => row.action === "command.access.denied" || row.action === "command.session.denied"),
      privilegedChanges: count((row) => /^command\.(operator|role|invitation)\./.test(String(row.action)) || String(row.action).startsWith("platform_operator.")),
      sessionsOpened: count((row) => row.action === "command.session.open"),
    },
    summary,
    events,
    operators: operators.map((row) => ({ userId: String(row.userId), email: String(row.email), status: String(row.status), mfaEnrolled: Boolean(row.mfaEnrolled), accountStatus: String(row.accountStatus) })),
    activeSessions: sessions.map((row) => ({ id: String(row.id), userId: String(row.userId), email: String(row.email), createdAt: row.createdAt, expiresAt: row.expiresAt, lastSeenAt: row.lastSeenAt })),
  });
});

commandRoutes.get("/command/audit", async (c) => {
  await requireCommand(c, "audit.logs.read");
  const query = z.object({
    limit: z.coerce.number().int().min(1).max(500).optional(),
    before: z.string().datetime().optional(),
    action: z.string().regex(/^(command|platform_operator)\.[a-z0-9_.-]+$/).optional(),
    resourceId: z.string().uuid().optional(),
  }).parse(c.req.query());
  const rows = await withCommandActor(c, (tx) => tx`
    select * from app.command_audit_events(${query.limit ?? 100}, ${query.before ?? null}, ${query.action ?? null})
  `);
  const filtered = query.resourceId ? rows.filter((row) => row.resourceId === query.resourceId || (row.metadata as Record<string, unknown> | null)?.userId === query.resourceId) : rows;
  return c.json({
    events: filtered,
    disclosure: "Audit events are hash-chained and signed at write time; the runtime role can insert but never update or delete them.",
  });
});

commandRoutes.get("/command/configuration", async (c) => {
  const ctx = await requireCommand(c, "platform.settings.manage");
  const deps = c.get("deps");
  const client = commandTelemetry(deps);
  const capabilities = await client.capabilities();
  void ctx;
  return c.json({
    environment: deps.config.appEnv,
    cloudflare: {
      observabilityEnabled: deps.config.cloudflare.enabled,
      credentialsPresent: client.isConfigured(),
      timeoutMs: deps.config.cloudflare.timeoutMs,
      cacheTtlMs: deps.config.cloudflare.cacheTtlMs,
      capabilities,
    },
    requestLogSampleRate: deps.config.observability.requestLogSampleRate,
    commandSession: { ttlHours: COMMAND_SESSION_TTL_MS / 3_600_000, stepUpMaxFailures: COMMAND_STEP_UP_MAX_FAILURES },
    environments: COMMAND_ENVIRONMENTS.map((env) => COMMAND_ENVIRONMENT_MANIFEST[env]),
    mutations: "Deploy, rollback and database management are modelled as permissions but have no browser action in this release.",
  });
});

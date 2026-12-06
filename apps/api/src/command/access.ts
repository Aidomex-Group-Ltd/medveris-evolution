import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { randomToken, sha256Hex } from "@medveris/auth";
import { withContext, type Tx } from "@medveris/db";
import { isCommandEnvironment, type CommandEnvironment, type CommandPermission } from "@medveris/authz";
import { auditMeta } from "../lib/http.js";
import { writeAudit, type AuditInput } from "../lib/audit.js";
import { AppError } from "../lib/errors.js";
import type { AppEnv, AuthContext } from "../types.js";

/**
 * Command Centre access: shared identity, independent authorization.
 *
 * A request to /api/v1/command/* is allowed only when all of these hold, each checked on the server:
 *   1. a valid platform session (existing identity) for an active, email-verified user;
 *   2. MFA enrolled and verified on that session;
 *   3. an active Command Centre operator membership (facility roles and subscriptions are ignored);
 *   4. a Command Centre session: a separate step-up token (audience "command", own expiry and
 *      revocation, bound to the platform session) in a host-only cookie;
 *   5. the specific operator permission, and the environment when the request targets one.
 * Every denial for a signed-in user is audited.
 */

export const COMMAND_COOKIE = "mv_command";
export const COMMAND_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
export const COMMAND_STEP_UP_MAX_FAILURES = 5;
export const COMMAND_STEP_UP_WINDOW_MINUTES = 15;

export interface CommandOperator {
  status: "pending" | "active" | "suspended" | "rejected";
  source: string;
  environments: CommandEnvironment[];
  requestedRole: string | null;
  requestReason: string | null;
  createdAt: string;
  decidedAt: string | null;
  decisionNote: string | null;
}

export interface CommandContext {
  auth: AuthContext;
  operator: CommandOperator | null;
  roles: string[];
  permissions: Set<CommandPermission>;
  sessionId: string | null;
  sessionExpiresAt: string | null;
}

export class CommandAccessError extends AppError {
  constructor(status: 401 | 403, code: string, message: string) {
    super(status, code, message);
  }
}

/** The database context for a Command Centre actor: the user, never a facility. */
export function commandDbContext(auth: AuthContext) {
  return { tenantId: null, userId: auth.user.id, actorKind: "staff" as const, roles: [] as string[] };
}

export async function withCommandActor<T>(c: Context<AppEnv>, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const auth = c.get("auth");
  if (!auth) throw new CommandAccessError(401, "command_sign_in_required", "Sign in with your Medveris account to use the Command Centre");
  return withContext(c.get("deps").sql, commandDbContext(auth), fn);
}

/** Audit row for Command Centre activity: platform scope (no facility), the operator as actor. */
export function commandAudit(
  c: Context<AppEnv>,
  action: string,
  input: Omit<AuditInput, "actorKind" | "action" | "actorUserId" | "tenantId" | "actorRoles"> & {
    environment?: CommandEnvironment | null;
    outcome?: "success" | "denied" | "failed";
  } = {},
): AuditInput {
  const auth = c.get("auth")!;
  const { environment, outcome, metadata, ...rest } = input;
  return {
    tenantId: null,
    actorUserId: auth.user.id,
    actorKind: "staff",
    actorRoles: [],
    action,
    ...rest,
    ...auditMeta(c),
    metadata: {
      plane: "command",
      ...(environment ? { environment } : {}),
      outcome: outcome ?? (rest.decision === "deny" ? "denied" : "success"),
      ...(metadata ?? {}),
    },
  };
}

export async function writeCommandAudit(c: Context<AppEnv>, tx: Tx, action: string, input: Parameters<typeof commandAudit>[2] = {}): Promise<void> {
  await writeAudit(tx, c.get("deps").config, commandAudit(c, action, input));
}

function cookieSecure(c: Context<AppEnv>): boolean {
  const config = c.get("deps").config;
  return config.appEnv === "production" || config.origin.startsWith("https://");
}

export function setCommandCookie(c: Context<AppEnv>, token: string, expiresAt: Date): void {
  // Host-only (no Domain attribute) and scoped to the Command Centre API: the public site never
  // receives or sends it, which keeps the audience separate even though identity is shared.
  setCookie(c, COMMAND_COOKIE, token, {
    httpOnly: true,
    secure: cookieSecure(c),
    sameSite: "Strict",
    path: "/api/v1/command",
    maxAge: Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000)),
  });
}

export function clearCommandCookie(c: Context<AppEnv>): void {
  deleteCookie(c, COMMAND_COOKIE, { path: "/api/v1/command" });
}

export async function newCommandToken(): Promise<{ token: string; hash: string }> {
  const token = randomToken(32);
  return { token, hash: await sha256Hex(`command:${token}`) };
}

export async function commandTokenHash(token: string): Promise<string> {
  return sha256Hex(`command:${token}`);
}

/** Loads identity, operator membership, permissions and the command session (if any). */
export async function loadCommandContext(c: Context<AppEnv>): Promise<CommandContext | null> {
  const auth = c.get("auth");
  if (!auth) return null;
  const token = getCookie(c, COMMAND_COOKIE);
  const tokenHash = token ? await commandTokenHash(token) : null;
  return withCommandActor(c, async (tx) => {
    const [operatorRow] = await tx`
      select status, source, environments, requested_role, request_reason, created_at, decided_at, decision_note
        from command_operators where user_id = ${auth.user.id}
    `;
    const operator: CommandOperator | null = operatorRow
      ? {
          status: operatorRow.status as CommandOperator["status"],
          source: String(operatorRow.source),
          environments: ((operatorRow.environments as string[]) ?? []).filter(isCommandEnvironment),
          requestedRole: (operatorRow.requestedRole as string | null) ?? null,
          requestReason: (operatorRow.requestReason as string | null) ?? null,
          createdAt: new Date(operatorRow.createdAt as string).toISOString(),
          decidedAt: operatorRow.decidedAt ? new Date(operatorRow.decidedAt as string).toISOString() : null,
          decisionNote: (operatorRow.decisionNote as string | null) ?? null,
        }
      : null;
    let roles: string[] = [];
    let permissions = new Set<CommandPermission>();
    if (operator?.status === "active") {
      const roleRows = await tx`
        select role_key from command_operator_roles
         where user_id = ${auth.user.id} and revoked_at is null and (expires_at is null or expires_at > now())
         order by role_key
      `;
      roles = roleRows.map((row) => String(row.roleKey));
      const [permRow] = await tx`select app.command_permissions() as permissions`;
      permissions = new Set(((permRow?.permissions as string[]) ?? []) as CommandPermission[]);
    }
    let sessionId: string | null = null;
    let sessionExpiresAt: string | null = null;
    if (tokenHash) {
      const [session] = await tx`
        update command_sessions
           set last_seen_at = now()
         where token_hash = ${tokenHash}
           and user_id = ${auth.user.id}
           and session_id = ${auth.session.id}
           and audience = 'command'
           and revoked_at is null
           and expires_at > now()
        returning id, expires_at
      `;
      if (session) {
        sessionId = String(session.id);
        sessionExpiresAt = new Date(session.expiresAt as string).toISOString();
      }
    }
    return { auth, operator, roles, permissions, sessionId, sessionExpiresAt };
  });
}

async function auditDenial(c: Context<AppEnv>, reasonCode: string, permission: string | null, environment: string | null): Promise<void> {
  if (!c.get("auth")) return;
  try {
    await withCommandActor(c, (tx) => writeCommandAudit(c, tx, "command.access.denied", {
      decision: "deny",
      reasonCode,
      resourceType: "CommandRoute",
      resourceId: null,
      outcome: "denied",
      metadata: { method: c.req.method, route: c.req.routePath, permission, environment },
    }));
  } catch {
    // The denial itself still stands; auditing must not turn a 403 into a 500.
  }
}

/** Identity and assurance checks shared by every Command Centre gate. */
export function assertAssurance(ctx: CommandContext | null): asserts ctx is CommandContext {
  if (!ctx) throw new CommandAccessError(401, "command_sign_in_required", "Sign in with your Medveris account to use the Command Centre");
  if (ctx.auth.user.status !== "active") throw new CommandAccessError(403, "command_account_inactive", "This account is not active");
  if (!ctx.auth.user.emailVerifiedAt) throw new CommandAccessError(403, "command_email_unverified", "Verify your email address before using the Command Centre");
  if (!ctx.auth.user.mfaEnrolledAt) throw new CommandAccessError(403, "command_mfa_enrollment_required", "Set up two-step verification before using the Command Centre");
  if (!ctx.auth.mfaVerified) throw new CommandAccessError(403, "command_mfa_required", "Complete two-step verification for this session");
}

/**
 * Gate for operator endpoints. Deny by default: an active operator, a live command session and the
 * named permission are all required. `environment`, when given, must be one the operator may access.
 */
export async function requireCommand(
  c: Context<AppEnv>,
  permission: CommandPermission | CommandPermission[] | null,
  options: { environment?: string | null } = {},
): Promise<CommandContext> {
  const ctx = await loadCommandContext(c);
  try {
    assertAssurance(ctx);
  } catch (error) {
    if (error instanceof CommandAccessError) await auditDenial(c, error.code, Array.isArray(permission) ? permission.join("|") : permission, options.environment ?? null);
    throw error;
  }
  const deny = async (status: 401 | 403, code: string, message: string): Promise<never> => {
    await auditDenial(c, code, Array.isArray(permission) ? permission.join("|") : permission, options.environment ?? null);
    throw new CommandAccessError(status, code, message);
  };
  if (!ctx.operator || ctx.operator.status === "rejected") {
    return deny(403, "command_operator_required", "Command Centre access has not been granted to this account");
  }
  if (ctx.operator.status === "pending") return deny(403, "command_access_pending", "Your Command Centre access request is awaiting approval");
  if (ctx.operator.status === "suspended") return deny(403, "command_operator_suspended", "This operator account is suspended");
  if (!ctx.sessionId) return deny(401, "command_step_up_required", "Confirm your two-step verification code to open a Command Centre session");
  if (permission) {
    const needed = Array.isArray(permission) ? permission : [permission];
    if (!needed.some((entry) => ctx.permissions.has(entry))) {
      return deny(403, "command_permission_denied", `This action requires the ${needed.join(" or ")} permission`);
    }
  }
  if (options.environment) {
    if (!isCommandEnvironment(options.environment)) return deny(403, "command_environment_denied", "Unknown environment");
    if (!ctx.operator.environments.includes(options.environment)) {
      return deny(403, "command_environment_denied", `You are not authorized for the ${options.environment} environment`);
    }
  }
  return ctx;
}

/** Current step-up failure count in the rate-limit window. */
export async function recentStepUpFailures(tx: Tx, userId: string): Promise<number> {
  const [row] = await tx`
    select count(*)::int as n from command_auth_failures
     where user_id = ${userId} and occurred_at > now() - make_interval(mins => ${COMMAND_STEP_UP_WINDOW_MINUTES})
  `;
  return Number(row?.n ?? 0);
}

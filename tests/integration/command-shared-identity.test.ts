import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { totpCode } from "@medveris/auth";
import { createSql } from "@medveris/db";
import { KAMPALA_TENANT, createHarness, type Session, uniqueFacilityName } from "./support.js";

/**
 * One email, two planes. A person who registered publicly as a facility owner must also be able to
 * hold a Medveris Command Centre (observability.medveris.online) operator account under the same
 * email, without either account blocking, replacing or widening the other:
 *   - the identity (users row, password, MFA) is shared, never duplicated or overwritten;
 *   - operator access comes only from command_operators and grants no facility, clinical or tenant access;
 *   - facility roles never grant operator access, and operator changes never touch facility memberships.
 */
const h = createHarness("command-shared-identity");
const PASSWORD = "Synthetic-Shared-Identity-2026!";
const run = crypto.randomUUID().slice(0, 8);

interface Account { email: string; secret: string; tenantId: string }

let owner: Account;
let facilityOwner: Session;
let inviter: Account;
let commandOwner: Session;

function address(): string {
  return `198.51.100.${Math.floor(Math.random() * 200) + 20}`;
}

function cookieFrom(response: Response): string {
  const match = (response.headers.getSetCookie?.() ?? []).find((value) => value.startsWith("mv_session="));
  if (!match) throw new Error("no session cookie");
  return match.split(";")[0]!;
}

async function anonymous(path: string, body: unknown): Promise<Response> {
  return h.app.fetch(new Request(`http://localhost${path}`, {
    method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": address() }, body: JSON.stringify(body),
  }));
}

async function verifyToken(email: string): Promise<string> {
  const files = (await readdir(h.mailDir)).filter((name) => name.includes(email)).sort();
  for (const name of files) {
    const match = /\/verify-email\?token=([A-Za-z0-9_-]+)/.exec(await readFile(join(h.mailDir, name), "utf8"));
    if (match) return match[1]!;
  }
  throw new Error(`no verification email for ${email}`);
}

/** Work as the migration role and a system actor, so RLS cannot hide a duplicate row. */
async function asSystem<T>(fn: (tx: any) => Promise<T>): Promise<T> {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error("MIGRATION_DATABASE_URL is required");
  const admin = createSql(url, { max: 1 });
  try {
    let result!: T;
    await admin.begin(async (tx) => {
      await tx`select set_config('app.actor_kind', 'system', true)`;
      result = await fn(tx);
    });
    return result;
  } finally {
    await admin.end();
  }
}

async function systemCount(query: (tx: any) => Promise<Array<{ n: number }>>): Promise<number> {
  return asSystem(async (tx) => Number((await query(tx))[0]?.n ?? 0));
}

function usersWithEmail(email: string): Promise<number> {
  return systemCount((tx) => tx`select count(*)::int as n from users where lower(email) = ${email.toLowerCase()}`);
}

/**
 * A public facility owner registration, the path a clinic owner takes on medveris.online: workspace,
 * verified email and an authenticator, exactly as the first sign-in sets them up.
 */
async function registerFacilityOwner(label: string): Promise<Account> {
  const email = `${label}.${run}@example.test`;
  const registered = await anonymous("/api/v1/auth/register/workspace", {
    path: "independent",
    owner: { email, password: PASSWORD, givenName: "Synthetic", familyName: `Owner ${label} ${run}` },
    workspace: {
      name: uniqueFacilityName(`Synthetic Shared Identity ${label} ${run}`), serviceCategory: "clinic", serviceSubtype: "general-outpatient",
      ownership: "private-for-profit", levelStatus: "medveris-equivalent", equivalentLevel: "hc2",
    },
    legal: await h.legalAcceptance(),
  });
  const created = await h.json(registered);
  expect(registered.status, JSON.stringify(created)).toBe(201);
  const session = { cookie: cookieFrom(registered), csrf: created.session.csrfToken };
  expect((await anonymous("/api/v1/auth/verify-email", { token: await verifyToken(email) })).status).toBe(200);
  const started = await h.post(session, "/api/v1/auth/mfa/enroll/start", {}, 200);
  await h.post(session, "/api/v1/auth/mfa/enroll/verify", { code: await totpCode(started.secret) }, 200);
  return { email, secret: started.secret, tenantId: created.workspace.id };
}

/** The ordinary Medveris sign-in (password, then authenticator), exactly as either console performs it. */
async function signIn(account: Account): Promise<{ session: Session; activeTenantId: string | null }> {
  const first = await anonymous("/api/v1/auth/login", { email: account.email, password: PASSWORD });
  const challenge = await h.json(first);
  expect(first.status, JSON.stringify(challenge)).toBe(200);
  expect(challenge.mfaRequired).toBe(true);
  const second = await anonymous("/api/v1/auth/login/mfa", { challengeId: challenge.challengeId, code: await totpCode(account.secret) });
  const verified = await h.json(second);
  expect(second.status, JSON.stringify(verified)).toBe(200);
  return { session: { cookie: cookieFrom(second), csrf: verified.csrfToken }, activeTenantId: verified.activeTenantId ?? null };
}

async function get(session: Session, path: string, status = 200): Promise<any> {
  return h.expectOk(await h.call(session, path), status);
}

async function commandStatus(session: Session): Promise<any> {
  return get(session, "/api/v1/command/auth/status");
}

/** Opens a command session; `offsetSteps` picks a TOTP step not yet used by this account. */
async function stepUp(session: Session, account: Account, offsetSteps = 0): Promise<Session> {
  const code = await totpCode(account.secret, Date.now() + offsetSteps * 30_000);
  const response = await h.call(session, "/api/v1/command/auth/step-up", { method: "POST", body: JSON.stringify({ code }) });
  const body = await h.json(response);
  expect(response.status, JSON.stringify(body)).toBe(200);
  const cookie = (response.headers.getSetCookie?.() ?? []).find((value) => value.startsWith("mv_command="))!;
  return { cookie: `${session.cookie}; ${cookie.split(";")[0]}`, csrf: session.csrf };
}

/** Facility memberships as Medveris itself reports them, without volatile fields. */
async function facilityView(session: Session) {
  const me = await get(session, "/api/v1/me");
  return {
    memberships: (me.memberships ?? []).map((m: { tenantId: string; roles: string[] }) => ({ tenantId: m.tenantId, roles: [...m.roles].sort() })),
    platformRoles: me.platformRoles ?? [],
  };
}

beforeAll(async () => {
  [owner, inviter] = await Promise.all([registerFacilityOwner("facility-owner"), registerFacilityOwner("command-inviter")]);
  facilityOwner = (await signIn(owner)).session;

  // This suite's own Platform Owner, made as the seed does (system actor), so it never shares step-up
  // state with the seeded owner other suites use. Source 'bootstrap' keeps other suites' resets off it.
  const inviterSession = (await signIn(inviter)).session;
  const inviterId = (await commandStatus(inviterSession)).user.id as string;
  await asSystem(async (tx) => {
    await tx`insert into command_operators (user_id, status, source, decided_at, decision_note)
             values (${inviterId}, 'active', 'bootstrap', now(), 'Synthetic test operator (command-shared-identity)')`;
    await tx`insert into command_operator_roles (user_id, role_key, reason)
             values (${inviterId}, 'platform_owner', 'Synthetic test operator (command-shared-identity)')`;
  });
  commandOwner = await stepUp(inviterSession, inviter);
});

afterAll(async () => {
  // Leave no extra Platform Owner behind for suites that count operators.
  await asSystem(async (tx) => {
    const ids = tx`select id from users where email in (${owner?.email ?? ""}, ${inviter?.email ?? ""})`;
    await tx`update command_sessions set revoked_at = now(), revoked_reason = 'test cleanup' where user_id in (${ids}) and revoked_at is null`;
    await tx`delete from command_operator_roles where user_id in (${ids})`;
    await tx`delete from command_operators where user_id in (${ids})`;
  });
  await h.sql.end();
});

describe("one email as facility owner and Command Centre operator", () => {
  let before: Awaited<ReturnType<typeof facilityView>>;

  it("starts as a facility owner with no operator access: facility roles never grant it", async () => {
    before = await facilityView(facilityOwner);
    expect(before.memberships).toEqual([expect.objectContaining({ tenantId: owner.tenantId })]);
    expect(before.memberships[0].roles).toContain("owner");
    const status = await commandStatus(facilityOwner);
    expect(status).toMatchObject({ signedIn: true, operator: null, permissions: [] });
    expect(status.user.email).toBe(owner.email);
    const denied = await h.call(facilityOwner, "/api/v1/command/overview");
    expect(denied.status).toBe(403);
    expect((await denied.json()).error.code).toBe("command_operator_required");
  });

  it("never creates a second account or overwrites the owner when the same email signs up again", async () => {
    const again = await anonymous("/api/v1/auth/register/patient", {
      email: owner.email.toUpperCase(), password: "Another-Password-2026!", givenName: "Someone", familyName: "Else",
      dateOfBirth: "1990-01-01", sex: "female", legal: await h.legalAcceptance(),
    });
    expect(again.status).toBe(409);
    expect(await usersWithEmail(owner.email)).toBe(1);
    const replaced = await anonymous("/api/v1/auth/login", { email: owner.email, password: "Another-Password-2026!" });
    expect(replaced.status).toBe(401);
  });

  it("accepts a Command Centre invitation for that email and opens a command session", async () => {
    const invite = await h.expectOk(await h.call(commandOwner, "/api/v1/command/invitations", {
      method: "POST", body: JSON.stringify({ email: owner.email.toUpperCase(), role: "observability_analyst", environments: ["staging"] }),
    }), 201);
    const token = new URL(invite.acceptUrl.replace("#", "?")).searchParams.get("token")!;
    await h.expectOk(await h.call(facilityOwner, "/api/v1/command/invitations/accept", { method: "POST", body: JSON.stringify({ token }) }));

    // The operator signs in to the console with the same email and password, then steps up.
    const consoleSession = await stepUp((await signIn(owner)).session, owner, 1);
    const status = await commandStatus(consoleSession);
    expect(status.operator).toMatchObject({ status: "active", environments: ["staging"] });
    expect(status.roles).toEqual(["observability_analyst"]);
    expect(status.session.active).toBe(true);
    const overview = await get(consoleSession, "/api/v1/command/overview");
    expect(overview.environments.map((entry: { environment: string }) => entry.environment)).toEqual(["staging"]);
    const production = await h.call(consoleSession, "/api/v1/command/logs?environment=production");
    expect(production.status).toBe(403);
  });

  it("still signs in to Medveris as the same facility owner, with facility access unchanged", async () => {
    const { session, activeTenantId } = await signIn(owner);
    expect(activeTenantId).toBe(owner.tenantId);
    expect(await facilityView(session)).toEqual(before);
    await get(session, "/api/v1/workspace");
    expect(await usersWithEmail(owner.email)).toBe(1);
  });

  it("gains no clinical, platform or other-tenant access from the operator role", async () => {
    const { session } = await signIn(owner);
    expect((await facilityView(session)).platformRoles).toEqual([]);
    const otherTenant = await h.call(session, "/api/v1/me/context", { method: "POST", body: JSON.stringify({ tenantId: KAMPALA_TENANT }) });
    expect([403, 404]).toContain(otherTenant.status);
    expect(await systemCount((tx) => tx`
      select count(*)::int as n from memberships m join users u on u.id = m.user_id
       where lower(u.email) = ${owner.email} and m.tenant_id <> ${owner.tenantId}
    `)).toBe(0);
  });

  it("suspending the operator removes only Command Centre access", async () => {
    const operatorId = (await commandStatus(facilityOwner)).user.id;
    await h.expectOk(await h.call(commandOwner, `/api/v1/command/operators/${operatorId}/suspend`, { method: "POST", body: JSON.stringify({ reason: "Rotation ended" }) }));
    const { session } = await signIn(owner);
    const denied = await h.call(session, "/api/v1/command/overview");
    expect(denied.status).toBe(403);
    expect((await denied.json()).error.code).toBe("command_operator_suspended");
    expect(await facilityView(session)).toEqual(before);
    await get(session, "/api/v1/workspace");
  });
});

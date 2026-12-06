import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { totpCode } from "@medveris/auth";
import { createSql } from "@medveris/db";
import { CommandTelemetryClient, type TailSocket } from "../../apps/api/src/command/telemetry.js";
import { createHarness, type Session } from "./support.js";

/**
 * Medveris Command Centre (observability.medveris.online): shared identity, independent operator
 * authorization, step-up command sessions, and read-only Cloudflare telemetry. Cloudflare is faked at
 * the fetch boundary so the real client code (normalization, redaction, envelopes) is exercised.
 */
const CF_TOKEN = "cf-test-token-must-never-leak-0123456789";
const tailDeletes: string[] = [];
let tailMessage: ((data: string) => void) | null = null;

const now = Date.now();
function cf(result: unknown): Response {
  return new Response(JSON.stringify({ success: true, errors: [], result }), { status: 200, headers: { "content-type": "application/json" } });
}

async function fakeFetch(input: string, init?: RequestInit): Promise<Response> {
  const url = new URL(input);
  const method = init?.method ?? "GET";
  const auth = new Headers(init?.headers).get("authorization");
  if (auth !== `Bearer ${CF_TOKEN}`) return new Response("{}", { status: 403 });
  const path = url.pathname.replace("/client/v4", "");
  if (path === "/graphql") {
    return new Response(JSON.stringify({ data: { viewer: { accounts: [{ workersInvocationsAdaptive: [
      { sum: { requests: 120, errors: 10, subrequests: 40 }, quantiles: { cpuTimeP50: 1500, cpuTimeP99: 9000 }, dimensions: { datetime: new Date(now - 600_000).toISOString(), scriptName: "medveris-production", status: "success" } },
      { sum: { requests: 3, errors: 3, subrequests: 0 }, quantiles: { cpuTimeP50: 2000, cpuTimeP99: 12000 }, dimensions: { datetime: new Date(now - 300_000).toISOString(), scriptName: "medveris-production", status: "scriptThrewException" } },
      { sum: { requests: 10, errors: 0, subrequests: 2 }, quantiles: { cpuTimeP50: 900, cpuTimeP99: 3000 }, dimensions: { datetime: new Date(now - 300_000).toISOString(), scriptName: "medveris-staging", status: "success" } },
    ] }] } } }), { status: 200 });
  }
  if (path.endsWith("/workers/scripts") && method === "GET") {
    return cf([{ id: "medveris-production", modified_on: "2026-12-06T04:52:45Z" }, { id: "medveris-staging", modified_on: "2026-12-06T03:00:00Z" }, { id: "someone-elses-worker" }]);
  }
  if (path.endsWith("/deployments")) {
    return cf({ deployments: [{ id: "dep-1", created_on: "2026-12-06T04:52:45Z", source: "wrangler", strategy: "percentage", author_email: "deployer@medveris.online",
      annotations: { "workers/message": "Merge pull request #12", "workers/triggered_by": "deployment" }, versions: [{ version_id: "0da5da73-ccb1-49ad-b397-c07c9f8a16d1", percentage: 100 }] }] });
  }
  if (path.endsWith("/versions")) return cf({ items: [{ id: "0da5da73-ccb1-49ad-b397-c07c9f8a16d1", number: 42, metadata: { created_on: "2026-12-06T04:52:00Z", source: "wrangler", author_email: "deployer@medveris.online" } }] });
  if (path.endsWith("/workers/domains")) return cf([{ hostname: "medveris.online", service: "medveris-production", zone_name: "medveris.online" }]);
  if (path.endsWith("/telemetry/query")) {
    return cf({
      events: { events: [{
        timestamp: now - 120_000,
        $metadata: { id: "evt-1", message: "login failed for jane.doe@example.com token=abc123secret", level: "error", error: "TypeError: Cannot read properties of undefined", traceId: "trace-1", spanId: "span-1" },
        $workers: { scriptName: "medveris-production", outcome: "exception", requestId: "req-1234567", wallTimeMs: 42,
          event: { request: { method: "GET", url: "https://medveris.online/api/v1/patients/0e3a1f2b-1111-4111-8111-111111111111?name=Jane", headers: { cookie: "mv_session=SECRET-COOKIE" } }, response: { status: 500 } } },
        source: { correlationId: "corr-1", patientName: "Jane Doe" },
      }] },
      run: { statistics: { rows_read: 1, elapsed: 3 } },
    });
  }
  if (path.endsWith("/tails") && method === "POST") return cf({ id: "tail-1", url: "wss://tail.example.invalid/tail-1", expires_at: new Date(now + 3_600_000).toISOString() });
  if (path.includes("/tails/") && method === "DELETE") {
    tailDeletes.push(path);
    return cf({});
  }
  if (path.endsWith("/hyperdrive/configs")) {
    return cf([{ id: "6e4306de01004ce692878c7a61899fb7", name: "medveris-prod", origin: { scheme: "postgres", database: "medveris-prod", host: "db.internal", port: 5432, user: "medveris_app", password: "HYPERDRIVE-PASSWORD-NEVER" }, caching: { disabled: true } },
      { id: "unrelated", name: "other", origin: {} }]);
  }
  if (path.endsWith("/r2/buckets")) return cf({ buckets: [{ name: "medveris-production-uploads", creation_date: "2026-01-01T00:00:00Z", location: "WEUR" }, { name: "private-other" }] });
  if (path.endsWith("/queues")) return cf([{ queue_name: "medveris-production-jobs", queue_id: "q1", producers: [{}], consumers: [{}] }]);
  if (path.endsWith("/durable_objects/namespaces")) return cf([{ id: "do1", name: "medveris-production_RealtimeHub", script: "medveris-production", class: "RealtimeHub" }]);
  return new Response(JSON.stringify({ success: false, errors: [{ message: `unexpected ${method} ${path}` }] }), { status: 404 });
}

const fakeTailOpener = async (): Promise<TailSocket> => ({
  onMessage: (listener) => { tailMessage = listener; },
  onClose: () => undefined,
  close: () => { tailMessage = null; },
});

const h = createHarness("command-centre", {
  deps: () => ({
    commandTelemetry: new CommandTelemetryClient({
      config: { enabled: true, apiToken: CF_TOKEN, accountId: "acct-test", timeoutMs: 5_000, cacheTtlMs: 60_000 },
      fetchImpl: fakeFetch,
      tailSocketOpener: fakeTailOpener,
    }),
  }),
});

let owner: Session;
let admin: Session;
let clinician: Session;
let nurse: Session;
let ownerId = "";
let clinicianId = "";
let nurseId = "";
let adminId = "";

async function codeFor(email: string, offsetSteps = 0): Promise<string> {
  const { secret } = await h.json(await h.app.fetch(new Request(`http://localhost/api/v1/auth/totp/dev?email=${encodeURIComponent(email)}`)));
  return totpCode(secret, Date.now() + offsetSteps * 30_000);
}

/** Step-up: returns a session that also carries the Command Centre cookie. */
async function stepUp(session: Session, email: string, offsetSteps = 0): Promise<Session> {
  const response = await h.call(session, "/api/v1/command/auth/step-up", { method: "POST", body: JSON.stringify({ code: await codeFor(email, offsetSteps) }) });
  const body = await h.json(response);
  expect(response.status, JSON.stringify(body)).toBe(200);
  const cookie = (response.headers.getSetCookie?.() ?? []).find((value) => value.startsWith("mv_command="));
  expect(cookie).toBeTruthy();
  expect(cookie).toMatch(/HttpOnly/i);
  expect(cookie).toMatch(/SameSite=Strict/i);
  expect(cookie).toMatch(/Path=\/api\/v1\/command/);
  expect(cookie).not.toMatch(/Domain=/i);
  const base = session.cookie.split("; ").filter((part) => !part.startsWith("mv_command=")).join("; ");
  return { cookie: `${base}; ${cookie!.split(";")[0]}`, csrf: session.csrf };
}

async function get(session: Session, path: string, status = 200) {
  return h.expectOk(await h.call(session, path), status);
}

async function status(session: Session) {
  return get(session, "/api/v1/command/auth/status");
}

/**
 * The suite creates operators, invitations and custom roles. Clear what earlier runs left in a reused
 * database (bootstrapped owners stay) through the tables' system policies, so a rerun starts clean.
 */
async function resetCommandState(): Promise<void> {
  const migrationUrl = process.env.MIGRATION_DATABASE_URL;
  if (!migrationUrl) throw new Error("MIGRATION_DATABASE_URL is required");
  const admin = createSql(migrationUrl, { max: 1 });
  try {
    await admin.begin(async (tx) => {
      await tx`select set_config('app.actor_kind', 'system', true)`;
      await tx`delete from command_operator_roles where user_id in (select user_id from command_operators where source <> 'bootstrap')`;
      await tx`delete from command_operators where source <> 'bootstrap'`;
      await tx`delete from command_invitations`;
      await tx`delete from command_role_permissions where role_key in (select key from command_roles where not builtin)`;
      await tx`delete from command_roles where not builtin`;
    });
  } finally {
    await admin.end();
  }
}

beforeAll(async () => {
  await resetCommandState();
  [owner, admin, clinician, nurse] = await Promise.all([
    h.login("reviewer@medveris.local"),
    h.login("admin@medveris.local"),
    h.login("clinician@medveris.local"),
    h.login("nurse@medveris.local"),
  ]);
  ownerId = (await status(owner)).user.id;
  clinicianId = (await status(clinician)).user.id;
  nurseId = (await status(nurse)).user.id;
});

afterAll(async () => {
  await h.sql.end();
});

describe("Command Centre identity and access gate", () => {
  it("answers status without a session and refuses protected endpoints", async () => {
    const anonymous = await h.app.fetch(new Request("http://localhost/api/v1/command/auth/status"));
    expect(await anonymous.json()).toMatchObject({ signedIn: false });
    const refused = await h.app.fetch(new Request("http://localhost/api/v1/command/overview"));
    expect(refused.status).toBe(401);
    expect((await refused.json()).error.code).toBe("command_sign_in_required");
  });

  it("never turns facility administration into platform access, and audits the denial", async () => {
    const me = await status(admin);
    expect(me.signedIn).toBe(true);
    expect(me.operator).toBeNull();
    expect(me.permissions).toEqual([]);
    const response = await h.call(admin, "/api/v1/command/overview");
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("command_operator_required");
    const step = await h.call(admin, "/api/v1/command/auth/step-up", { method: "POST", body: JSON.stringify({ code: await codeFor("admin@medveris.local") }) });
    expect(step.status).toBe(403);
    adminId = me.user.id as string;
  });

  it("requires a step-up command session even for an owner, rejects bad and reused codes, and enforces CSRF", async () => {
    const before = await h.call(owner, "/api/v1/command/overview");
    expect(before.status).toBe(401);
    expect((await before.json()).error.code).toBe("command_step_up_required");

    const wrong = await h.call(owner, "/api/v1/command/auth/step-up", { method: "POST", body: JSON.stringify({ code: "000000" }) });
    expect([401]).toContain(wrong.status);

    const noCsrf = await h.app.fetch(new Request("http://localhost/api/v1/command/auth/step-up", {
      method: "POST", headers: { cookie: owner.cookie, "content-type": "application/json" }, body: JSON.stringify({ code: "123456" }),
    }));
    expect(noCsrf.status).toBe(403);

    const code = await codeFor("reviewer@medveris.local");
    const first = await h.call(owner, "/api/v1/command/auth/step-up", { method: "POST", body: JSON.stringify({ code }) });
    expect(first.status).toBe(200);
    const reused = await h.call(owner, "/api/v1/command/auth/step-up", { method: "POST", body: JSON.stringify({ code }) });
    expect(reused.status).toBe(401);
    expect((await reused.json()).error.code).toBe("command_step_up_reused");

    const cookie = (first.headers.getSetCookie?.() ?? []).find((value) => value.startsWith("mv_command="))!.split(";")[0];
    owner = { cookie: `${owner.cookie}; ${cookie}`, csrf: owner.csrf };
    const me = await status(owner);
    expect(me.session.active).toBe(true);
    expect(me.roles).toEqual(["platform_owner"]);
    expect(me.permissions).toHaveLength(19);
  });

  it("does not accept the command cookie with another platform session", async () => {
    const commandCookie = owner.cookie.split("; ").find((part) => part.startsWith("mv_command="))!;
    const otherSession = await h.login("reviewer@medveris.local");
    const response = await h.call({ cookie: `${otherSession.cookie}; ${commandCookie}`, csrf: otherSession.csrf }, "/api/v1/command/overview");
    expect(response.status).toBe(401);
  });
});

describe("operator registration, approval, invitation and delegation", () => {
  it("lets an existing identity request access, which stays pending without privileges", async () => {
    const created = await h.call(clinician, "/api/v1/command/access-requests", {
      method: "POST", body: JSON.stringify({ reason: "On-call support for the clinical platform", requestedRole: "observability_analyst" }),
    });
    expect(created.status).toBe(201);
    const duplicate = await h.call(clinician, "/api/v1/command/access-requests", {
      method: "POST", body: JSON.stringify({ reason: "On-call support for the clinical platform", requestedRole: "observability_analyst" }),
    });
    expect(duplicate.status).toBe(409);
    expect((await status(clinician)).operator.status).toBe("pending");
    const step = await h.call(clinician, "/api/v1/command/auth/step-up", { method: "POST", body: JSON.stringify({ code: await codeFor("clinician@medveris.local") }) });
    expect(step.status).toBe(403);
    expect((await step.json()).error.code).toBe("command_access_pending");
    const ownerRequest = await h.call(clinician, "/api/v1/command/access-requests", {
      method: "POST", body: JSON.stringify({ reason: "I would like to own the platform", requestedRole: "platform_owner" }),
    });
    expect(ownerRequest.status).toBe(422);
  });

  it("lets the owner approve with roles and a staging-only scope, recorded with before/after state", async () => {
    const list = await get(owner, "/api/v1/command/operators");
    const pending = list.operators.find((entry: { userId: string }) => entry.userId === clinicianId);
    expect(pending).toMatchObject({ status: "pending", requestedRole: "observability_analyst", mfaEnrolled: true });
    await h.expectOk(await h.call(owner, `/api/v1/command/operators/${clinicianId}/approve`, {
      method: "POST", body: JSON.stringify({ roles: ["observability_analyst"], environments: ["staging"], note: "Approved for staging" }),
    }));
    const audit = await get(owner, `/api/v1/command/audit?action=command.operator.approve&resourceId=${clinicianId}`);
    expect(audit.events[0].metadata).toMatchObject({ plane: "command", outcome: "success", before: { status: "pending" }, after: { status: "active", roles: ["observability_analyst"], environments: ["staging"] } });
  });

  it("enforces permissions and the environment scope for the approved analyst", async () => {
    clinician = await stepUp(clinician, "clinician@medveris.local");
    await get(clinician, "/api/v1/command/metrics?environment=staging");
    const production = await h.call(clinician, "/api/v1/command/logs?environment=production");
    expect(production.status).toBe(403);
    expect((await production.json()).error.code).toBe("command_environment_denied");
    await get(clinician, "/api/v1/command/logs?environment=staging");
    for (const path of ["/api/v1/command/operators", "/api/v1/command/security", "/api/v1/command/audit", "/api/v1/command/configuration"]) {
      const response = await h.call(clinician, path);
      expect(response.status, path).toBe(403);
      expect((await response.json()).error.code, path).toBe("command_permission_denied");
    }
    const overview = await get(clinician, "/api/v1/command/overview");
    expect(overview.environments.map((entry: { environment: string }) => entry.environment)).toEqual(["staging"]);
  });

  it("onboards an administrator by invitation and bounds their delegation", async () => {
    const wrongRole = await h.call(owner, "/api/v1/command/invitations", { method: "POST", body: JSON.stringify({ email: "nurse@medveris.local", role: "no_such_role" }) });
    expect(wrongRole.status).toBe(422);
    const invite = await h.expectOk(await h.call(owner, "/api/v1/command/invitations", {
      method: "POST", body: JSON.stringify({ email: "Nurse@Medveris.local", role: "platform_administrator", environments: ["production", "staging"] }),
    }), 201);
    const token = new URL(invite.acceptUrl.replace("#", "?")).searchParams.get("token")!;
    expect(token.length).toBeGreaterThan(20);

    const listed = await get(owner, "/api/v1/command/invitations");
    expect(JSON.stringify(listed)).not.toContain(token);

    const wrongPerson = await h.call(admin, "/api/v1/command/invitations/accept", { method: "POST", body: JSON.stringify({ token }) });
    expect(wrongPerson.status).toBe(403);
    await h.expectOk(await h.call(nurse, "/api/v1/command/invitations/accept", { method: "POST", body: JSON.stringify({ token }) }));
    const reuse = await h.call(nurse, "/api/v1/command/invitations/accept", { method: "POST", body: JSON.stringify({ token }) });
    expect(reuse.status).toBe(422);
    nurse = await stepUp(nurse, "nurse@medveris.local");
    expect((await status(nurse)).roles).toEqual(["platform_administrator"]);

    const elevateSelf = await h.call(nurse, `/api/v1/command/operators/${nurseId}/roles`, { method: "PUT", body: JSON.stringify({ roles: ["platform_owner"] }) });
    expect(elevateSelf.status).toBe(403);
    expect((await elevateSelf.json()).error.code).toBe("command_self_change");

    const grantOwner = await h.call(nurse, `/api/v1/command/operators/${clinicianId}/roles`, { method: "PUT", body: JSON.stringify({ roles: ["observability_analyst", "platform_owner"] }) });
    expect(grantOwner.status).toBe(403);
    expect((await grantOwner.json()).error.code).toBe("command_delegation_exceeded");

    const grantDbManage = await h.call(nurse, `/api/v1/command/operators/${clinicianId}/roles`, { method: "PUT", body: JSON.stringify({ roles: ["observability_analyst", "infrastructure_engineer"] }) });
    expect(grantDbManage.status).toBe(403);

    await h.expectOk(await h.call(nurse, `/api/v1/command/operators/${clinicianId}/roles`, { method: "PUT", body: JSON.stringify({ roles: ["observability_analyst", "support_engineer"] }) }));

    const suspendOwner = await h.call(nurse, `/api/v1/command/operators/${ownerId}/suspend`, { method: "POST", body: JSON.stringify({ reason: "attempted takeover" }) });
    expect(suspendOwner.status).toBe(403);
    expect((await suspendOwner.json()).error.code).toBe("command_owner_protected");
  });

  it("supports custom roles without letting them exceed the creator's permissions", async () => {
    const created = await h.call(owner, "/api/v1/command/rbac/roles", {
      method: "POST", body: JSON.stringify({ key: "release_watcher", name: "Release watcher", description: "Deployments only", permissions: ["workers.read", "observability.dashboard.read"] }),
    });
    expect(created.status).toBe(201);
    const builtin = await h.call(owner, "/api/v1/command/rbac/roles/platform_owner", { method: "PUT", body: JSON.stringify({ name: "Owner", permissions: ["workers.read"] }) });
    expect(builtin.status).toBe(403);
    const clash = await h.call(owner, "/api/v1/command/rbac/roles", { method: "POST", body: JSON.stringify({ key: "auditor", name: "Clash", permissions: ["workers.read"] }) });
    expect(clash.status).toBe(422);
    const rbac = await get(owner, "/api/v1/command/rbac");
    expect(rbac.permissions).toHaveLength(19);
    expect(rbac.roles.find((role: { key: string }) => role.key === "release_watcher")).toMatchObject({ builtin: false, permissions: ["observability.dashboard.read", "workers.read"] });
    await h.expectOk(await h.call(owner, "/api/v1/command/rbac/roles/release_watcher", { method: "DELETE" }));
  });

  it("suspends an operator, revoking their command sessions immediately, and reactivates them", async () => {
    await h.expectOk(await h.call(owner, `/api/v1/command/operators/${clinicianId}/suspend`, { method: "POST", body: JSON.stringify({ reason: "Rotation ended" }) }));
    const after = await h.call(clinician, "/api/v1/command/metrics?environment=staging");
    expect(after.status).toBe(403);
    expect((await after.json()).error.code).toBe("command_operator_suspended");
    await h.expectOk(await h.call(owner, `/api/v1/command/operators/${clinicianId}/reactivate`, { method: "POST" }));
    const stillRevoked = await h.call(clinician, "/api/v1/command/metrics?environment=staging");
    expect(stillRevoked.status).toBe(401);
    clinician = await stepUp(clinician, "clinician@medveris.local", 1);
    await get(clinician, "/api/v1/command/metrics?environment=staging");
  });

  it("protects the last Platform Owner and forbids self-suspension", async () => {
    const self = await h.call(owner, `/api/v1/command/operators/${ownerId}/suspend`, { method: "POST", body: JSON.stringify({ reason: "test" }) });
    expect(self.status).toBe(403);
    expect((await self.json()).error.code).toBe("command_self_change");
  });
});

describe("real telemetry, privacy and secrets", () => {
  it("builds the overview from Cloudflare metrics, inventory and deployments, distinguishing environments", async () => {
    const overview = await get(owner, "/api/v1/command/overview?span=1h");
    const production = overview.environments.find((entry: { environment: string }) => entry.environment === "production");
    const staging = overview.environments.find((entry: { environment: string }) => entry.environment === "staging");
    expect(production).toMatchObject({ requests: 123, errors: 13, deployed: true, latestDeployment: { id: "dep-1" } });
    expect(production.errorRate).toBeCloseTo(13 / 123);
    expect(production.health).toBe("degraded");
    expect(staging).toMatchObject({ requests: 10, errors: 0, health: "healthy" });
    // The test API is neither environment, so database health is reported as unknown, not healthy.
    expect(production.database.state).toBe("unknown");
    expect(overview.incidents.some((incident: { id: string }) => incident.id === "production-errors")).toBe(true);
  });

  it("returns sanitized historical logs: no cookies, headers, query strings, emails or raw logged objects", async () => {
    const response = await get(owner, "/api/v1/command/logs?environment=production&span=1h&q=login");
    const event = response.logs.data.events[0];
    expect(event).toMatchObject({ script: "medveris-production", environment: "production", status: 500, method: "GET", requestId: "req-1234567", correlationId: "corr-1" });
    expect(event.route).toBe("/api/v1/patients/:id");
    const text = JSON.stringify(response);
    for (const forbidden of ["SECRET-COOKIE", "jane.doe@example.com", "abc123secret", "name=Jane", "Jane Doe", "patientName"]) {
      expect(text, forbidden).not.toContain(forbidden);
    }
    expect(response.disclosure).toMatch(/sampling/);
  });

  it("exports logs as CSV and audits the export", async () => {
    const response = await h.call(owner, "/api/v1/command/logs/export?environment=production&span=1h");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/text\/csv/);
    const csv = await response.text();
    expect(csv.split("\n")[0]).toContain("timestamp,environment,script");
    expect(csv).not.toContain("SECRET-COOKIE");
    const audit = await get(owner, "/api/v1/command/audit?action=command.logs.export");
    expect(audit.events.length).toBeGreaterThan(0);
  });

  it("derives issues and traces from telemetry, and lists deployments and versions", async () => {
    const issues = await get(owner, "/api/v1/command/issues?environment=production");
    expect(issues.issues.data[0]).toMatchObject({ script: "medveris-production", count: 1 });
    const traces = await get(owner, "/api/v1/command/traces?environment=production");
    expect(traces.traces.data[0]).toMatchObject({ traceId: "trace-1", spanCount: 1, failed: true });
    const deployments = await get(owner, "/api/v1/command/deployments?environment=production");
    expect(deployments.deployments.data[0]).toMatchObject({ id: "dep-1", message: "Merge pull request #12", versions: [{ percentage: 100 }] });
    expect(deployments.versions.data[0]).toMatchObject({ number: 42 });
    const workers = await get(owner, "/api/v1/command/workers");
    expect(workers.services.map((service: { script: string; status: string }) => [service.script, service.status])).toEqual([
      ["medveris-production", "deployed"], ["medveris-staging", "deployed"],
    ]);
    expect(JSON.stringify(workers)).not.toContain("someone-elses-worker");
  });

  it("reports infrastructure without credentials and marks unconfigured resources as such", async () => {
    const infra = await get(owner, "/api/v1/command/infrastructure");
    expect(infra.hyperdrive.items).toHaveLength(1);
    expect(infra.hyperdrive.items[0]).toMatchObject({ environment: "production", binding: "HYPERDRIVE", origin: { database: "medveris-prod" } });
    expect(infra.r2.items.map((bucket: { name: string }) => bucket.name)).toEqual(["medveris-production-uploads"]);
    expect(infra.kv.state).toBe("not-configured");
    expect(infra.analyticsEngine.state).toBe("not-configured");
    const text = JSON.stringify(infra);
    expect(text).not.toContain("HYPERDRIVE-PASSWORD-NEVER");
    expect(text).not.toContain("medveris_app");
  });

  it("never exposes the Cloudflare token, and reports capabilities instead", async () => {
    const configuration = await get(owner, "/api/v1/command/configuration");
    expect(configuration.cloudflare.credentialsPresent).toBe(true);
    expect(configuration.cloudflare.capabilities.every((probe: { ok: boolean }) => probe.ok)).toBe(true);
    for (const path of ["/api/v1/command/overview", "/api/v1/command/workers", "/api/v1/command/configuration", "/api/v1/command/infrastructure", "/api/v1/command/auth/status"]) {
      expect(await (await h.call(owner, path)).text(), path).not.toContain(CF_TOKEN);
    }
  });

  it("streams sanitized live tail events over SSE and deletes the tail on disconnect", async () => {
    const response = await h.call(owner, "/api/v1/command/logs/live?environment=production");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/text\/event-stream/);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const readUntil = async (needle: string) => {
      const deadline = Date.now() + 5_000;
      while (!text.includes(needle) && Date.now() < deadline) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += decoder.decode(chunk.value);
      }
    };
    await readUntil("event: ready");
    expect(tailMessage).toBeTypeOf("function");
    tailMessage!(JSON.stringify({
      scriptName: "medveris-production", outcome: "exception", eventTimestamp: Date.now(),
      event: { request: { method: "POST", url: "https://medveris.online/api/v1/auth/login?email=x@y.com", headers: { cookie: "mv_session=LIVE-SECRET", authorization: "Bearer LIVE-TOKEN" }, cf: { colo: "NBO" } }, response: { status: 500 } },
      logs: [{ level: "error", message: ["failed for", "someone@example.org"], timestamp: Date.now() }],
      exceptions: [{ name: "Error", message: "boom" }],
    }));
    await readUntil("event: event");
    await reader.cancel();
    expect(text).toContain("/api/v1/auth/login");
    for (const forbidden of ["LIVE-SECRET", "LIVE-TOKEN", "x@y.com", "someone@example.org", "colo"]) expect(text, forbidden).not.toContain(forbidden);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(tailDeletes.some((path) => path.endsWith("/tails/tail-1"))).toBe(true);
  });

  it("shows security events and the audit trail to the owner only", async () => {
    const security = await get(owner, "/api/v1/command/security?span=24h");
    expect(security.totals.commandDenials).toBeGreaterThan(0);
    expect(security.operators.length).toBeGreaterThanOrEqual(3);
    expect(security.events.some((event: { action: string }) => event.action === "command.session.open")).toBe(true);
    for (const event of security.events) expect(Object.keys(event)).not.toContain("metadata");
    const audit = await get(owner, "/api/v1/command/audit");
    const denial = audit.events.find((event: { action: string; actorUserId: string }) => event.action === "command.access.denied" && event.actorUserId === adminId);
    expect(denial).toMatchObject({ decision: "deny", reasonCode: "command_operator_required" });
    expect(audit.events.every((event: { action: string }) => /^(command|platform_operator)\./.test(event.action))).toBe(true);
  });

  it("signs out of the command session without ending the platform session", async () => {
    await h.expectOk(await h.call(owner, "/api/v1/command/auth/sign-out", { method: "POST" }));
    const after = await h.call(owner, "/api/v1/command/overview");
    expect(after.status).toBe(401);
    expect((await status(owner)).signedIn).toBe(true);
  });
});

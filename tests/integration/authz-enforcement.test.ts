import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Session } from "./support.js";

/**
 * Phase 6 canonical authorization modes. `off` is the default and is covered by every other suite;
 * here `shadow` must return exactly what `off` returns, and `enforce` must refuse unregistered actions
 * while leaving legacy-bound routes to their own predicates.
 */
const off = createHarness("authz-off");
const shadow = createHarness("authz-shadow", { env: { AUTHZ_ENFORCEMENT: "shadow" } });
const enforce = createHarness("authz-enforce", { env: { AUTHZ_ENFORCEMENT: "enforce" } });

const probes: Array<{ email: string; path: string }> = [
  { email: "reception@medveris.local", path: "/api/v1/patients/search?q=zz-none" },
  { email: "reception@medveris.local", path: "/api/v1/finance/ageing" },
  { email: "finance@medveris.local", path: "/api/v1/finance/ageing" },
  { email: "clinician@medveris.local", path: "/api/v1/admin/access-review" },
  { email: "admin@medveris.local", path: "/api/v1/admin/access-review" },
  { email: "clinician@medveris.local", path: "/api/v1/department-queues" },
];

const sessions = new Map<string, Session>();

beforeAll(async () => {
  for (const email of new Set(probes.map((p) => p.email))) {
    sessions.set(`off:${email}`, await off.login(email));
    sessions.set(`shadow:${email}`, await shadow.login(email));
  }
  sessions.set("enforce:admin", await enforce.login("admin@medveris.local"));
});

afterAll(async () => {
  await Promise.all([off.sql.end({ timeout: 5 }), shadow.sql.end({ timeout: 5 }), enforce.sql.end({ timeout: 5 })]);
});

describe("AUTHZ_ENFORCEMENT", () => {
  it("defaults to off", () => {
    expect(off.config.authzEnforcement).toBe("off");
    expect(shadow.config.authzEnforcement).toBe("shadow");
  });

  it("shadow mode never changes a response status", async () => {
    for (const probe of probes) {
      const a = await off.call(sessions.get(`off:${probe.email}`)!, probe.path);
      const b = await shadow.call(sessions.get(`shadow:${probe.email}`)!, probe.path);
      expect(b.status, `${probe.email} ${probe.path}`).toBe(a.status);
    }
  });

  it("enforce mode refuses an unregistered action", async () => {
    const admin = sessions.get("enforce:admin")!;
    const res = await enforce.call(admin, "/api/v1/not-a-registered-action", { method: "POST", body: "{}" });
    expect(res.status).toBe(403);
    const offRes = await off.call(sessions.get("off:admin@medveris.local")!, "/api/v1/not-a-registered-action", { method: "POST", body: "{}" });
    expect(offRes.status).toBe(404);
  });

  it("enforce mode leaves registered routes to their predicates", async () => {
    const admin = sessions.get("enforce:admin")!;
    expect((await enforce.call(admin, "/api/v1/admin/access-review")).status).toBe(200);
    expect((await enforce.call(admin, "/api/v1/finance/ageing")).status).toBe(200);
  });
});

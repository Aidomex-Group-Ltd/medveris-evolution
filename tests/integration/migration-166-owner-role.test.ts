import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { applyMigration, loadMigrations, type Migration } from "../../scripts/migrations.js";

/**
 * Migration 166 replaces two functions that medveris_exchange already owns. Hosted databases give the
 * migrator only a temporary membership that can SET ROLE but does not inherit privileges
 * (PostgreSQL 16+: INHERIT FALSE, SET TRUE; on 14/15 a NOINHERIT member behaves the same way).
 * These tests run 166's real body through the real runner as such a migrator, inside a transaction
 * that is always rolled back, so the shared test database is never changed.
 */

const VERSION = "166_rbac_shadow_sync_refresh.sql";
const FUNCTIONS = ["app.sync_legacy_membership_shadow(uuid)", "app.sync_legacy_role_grant_shadow(uuid)"];
const PROBE = `medveris_mig166_probe_${process.pid}`;
const PROBE_PASSWORD = `probe-${crypto.randomUUID()}`;

const testDbUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
const adminUrl = new URL(process.env.PGADMIN_URL ?? "postgres://postgres:postgres@localhost:5432/postgres");
adminUrl.pathname = testDbUrl.pathname;

let admin: Client;
let migration: Migration;

async function asProbe<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const url = new URL(testDbUrl);
  url.username = PROBE;
  url.password = PROBE_PASSWORD;
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

async function functionState(client: Client) {
  const { rows } = await client.query<{ fn: string; owner: string; secdef: boolean; config: string[] | null; publicExecute: boolean; src: string }>(
    `select p.oid::regprocedure::text as fn, p.proowner::regrole::text as owner, p.prosecdef as secdef, p.proconfig as config,
            (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE')) as "publicExecute",
            md5(p.prosrc) as src
       from pg_proc p where p.oid = any($1::regprocedure[]) order by 1`,
    [FUNCTIONS],
  );
  return rows;
}

/** What setup actually created, so cleanup only undoes those steps. */
const created = { connected: false, role: false, membership: false, schemaGrants: false, ledgerGrant: false };

/** PostgreSQL "undefined_object": the role or grant to undo is already gone. */
const UNDEFINED_OBJECT = "42704";

async function cleanup(): Promise<void> {
  if (!created.connected) return;
  const steps: Array<[keyof typeof created, string]> = [
    ["ledgerGrant", `revoke all on schema_migrations from ${PROBE}`],
    ["schemaGrants", `revoke all on schema public, app from ${PROBE}`],
    ["membership", `revoke medveris_exchange from ${PROBE}`],
    ["role", `drop role ${PROBE}`],
  ];
  const failures: unknown[] = [];
  for (const [step, statement] of steps) {
    if (!created[step]) continue;
    try {
      await admin.query(statement);
    } catch (error) {
      if ((error as { code?: string }).code !== UNDEFINED_OBJECT) failures.push(error);
    }
    created[step] = false;
  }
  try {
    await admin.end();
  } catch (error) {
    failures.push(error);
  }
  created.connected = false;
  if (failures.length) throw failures[0];
}

beforeAll(async () => {
  migration = (await loadMigrations()).find((m) => m.version === VERSION)!;
  let ready = false;
  try {
    admin = new Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    created.connected = true;
    const { rows: [server] } = await admin.query<{ version: number }>("select current_setting('server_version_num')::int as version");
    const version = server!.version;
    // A login role with only the hosted-style membership in medveris_exchange: it may SET ROLE but does
    // not inherit the owner's privileges, exactly the condition that broke 166 on staging.
    await admin.query(`create role ${PROBE} login nosuperuser nobypassrls ${version >= 160000 ? "" : "noinherit"} password '${PROBE_PASSWORD}'`);
    created.role = true;
    await admin.query(`grant medveris_exchange to ${PROBE}${version >= 160000 ? " with inherit false, set true" : ""}`);
    created.membership = true;
    // The migrator's own schema rights (it creates functions in app), but nothing it would inherit from the owner.
    await admin.query(`grant usage, create on schema public, app to ${PROBE}`);
    created.schemaGrants = true;
    await admin.query(`grant insert, select on schema_migrations to ${PROBE}`);
    created.ledgerGrant = true;
    ready = true;
  } finally {
    // A failed setup undoes only what it created; afterAll then has nothing left to do. The setup
    // error is the one to report, so a cleanup failure here must not replace it.
    if (!ready) await cleanup().catch(() => undefined);
  }
});

afterAll(cleanup);

describe("migration 166 under a non-inheriting exchange membership", () => {
  it("contains a role switch that the runner's transaction-wrapper stripping keeps", () => {
    expect(migration.body).toMatch(/^SET LOCAL ROLE medveris_exchange;$/m);
    expect(migration.body).toMatch(/^RESET ROLE;$/m);
    expect(migration.body.indexOf("SET LOCAL ROLE")).toBeLessThan(migration.body.indexOf("CREATE OR REPLACE FUNCTION"));
    expect(migration.body.lastIndexOf("RESET ROLE")).toBeGreaterThan(migration.body.lastIndexOf("REVOKE ALL ON FUNCTION"));
    expect(migration.body).not.toMatch(/^\s*(BEGIN|COMMIT);/im);
  });

  it("applies, keeps both functions exchange-owned SECURITY DEFINER without PUBLIC execute, and records the ledger as the migrator", async () => {
    await asProbe(async (client) => {
      const probeVersion = `zz_probe_${VERSION}`;
      await client.query("begin");
      try {
        // Re-open the PUBLIC grant inside this transaction, so the test proves 166's REVOKE takes effect.
        await client.query("set local role medveris_exchange");
        for (const fn of FUNCTIONS) await client.query(`grant execute on function ${fn} to public`);
        await client.query("reset role");
        expect((await functionState(client)).every((f) => f.publicExecute)).toBe(true);

        await applyMigration(client, { version: probeVersion, body: migration.body });

        const { rows: [who] } = await client.query<{ current: string; session: string }>("select current_user as current, session_user as session");
        expect(who).toEqual({ current: PROBE, session: PROBE });
        const { rows: ledger } = await client.query("select version from schema_migrations where version = $1", [probeVersion]);
        expect(ledger).toHaveLength(1);

        for (const state of await functionState(client)) {
          expect(state.owner).toBe("medveris_exchange");
          expect(state.secdef).toBe(true);
          expect(state.config).toEqual(["search_path=public, pg_temp"]);
          expect(state.publicExecute).toBe(false);
        }
      } finally {
        await client.query("rollback");
      }
    });
  });

  it("fails as before without the role switch, and a failed migration rolls back cleanly", async () => {
    const before = await functionState(admin);
    await asProbe(async (client) => {
      const withoutSwitch = migration.body.replace(/^SET LOCAL ROLE medveris_exchange;$/m, "").replace(/^RESET ROLE;$/m, "");
      await client.query("begin");
      await expect(applyMigration(client, { version: "zz_probe_without_switch", body: withoutSwitch })).rejects.toThrow(/must be owner of function/);
      await client.query("rollback");

      await client.query("begin");
      await expect(applyMigration(client, { version: "zz_probe_failing", body: `${migration.body}\nselect 1 / 0;` })).rejects.toThrow(/division by zero/);
      await client.query("rollback");

      const { rows: [who] } = await client.query<{ current: string }>("select current_user as current");
      expect(who!.current).toBe(PROBE);
    });
    expect(await functionState(admin)).toEqual(before);
    const { rows } = await admin.query("select version from schema_migrations where version like 'zz_probe_%'");
    expect(rows).toEqual([]);
  });
});

import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { applyMigration, loadMigrations, type Migration } from "../../scripts/migrations.js";

/**
 * Hosted databases give the migrator only a non-inheriting membership in medveris_exchange, so a
 * REVOKE or GRANT that a migration runs after `OWNER TO medveris_exchange` was a silent no-op there:
 * definer functions kept PUBLIC EXECUTE and lacked their declared grants. Migration 177 re-applies
 * the intended privileges as the owner. These tests recreate that hosted damage, run 177's real body
 * through the real runner as a non-inheriting member, and always roll back.
 */

const VERSION = "177_exchange_function_acls.sql";
const PROBE = `medveris_mig177_probe_${process.pid}`;
const PROBE_PASSWORD = `probe-${crypto.randomUUID()}`;

/** Intended non-owner EXECUTE grants, as declared by migrations 161–175 (sorted by role name). */
const EXPECTED: Record<string, string[]> = {
  "app.backfill_shadow_responsibilities()": ["medveris_migrator"],
  "app.document_share_link_tenant(text)": ["medveris_runtime"],
  "app.enqueue_department_escalation_notification(uuid,uuid,text,text,text)": ["medveris_jobs", "medveris_runtime"],
  "app.expire_rbac_shadow_records()": ["medveris_jobs"],
  "app.guard_department_request_scope()": [],
  "app.patient_enrollment_lookup(text,text,date)": ["medveris_runtime"],
  "app.record_access_review_change()": [],
  "app.suggest_facility_prefix(text,text)": ["medveris_runtime"],
  "app.sync_legacy_membership_shadow(uuid)": [],
  "app.sync_legacy_membership_shadow_trigger()": [],
  "app.sync_legacy_role_grant_shadow(uuid)": [],
  "app.sync_legacy_role_grant_shadow_trigger()": [],
};

const testDbUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
const adminUrl = new URL(process.env.PGADMIN_URL ?? "postgres://postgres:postgres@localhost:5432/postgres");
adminUrl.pathname = testDbUrl.pathname;

let admin: Client;
let migration: Migration;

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

/** Every function owned by medveris_exchange: whether PUBLIC may execute it, and who else may. */
async function exchangeAcls(client: Client) {
  const { rows } = await client.query<{ fn: string; publicExecute: boolean; grantees: string[] }>(`
    select p.oid::regprocedure::text as fn,
           (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE')) as "publicExecute",
           coalesce((select array_agg(a.grantee::regrole::text order by a.grantee::regrole::text) from aclexplode(p.proacl) a
                      where a.privilege_type = 'EXECUTE' and a.grantee not in (0, p.proowner)), '{}') as grantees
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where p.proowner = 'medveris_exchange'::regrole and n.nspname in ('app', 'public')
     order by 1`);
  return rows;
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
    await admin.query(`create role ${PROBE} login nosuperuser nobypassrls ${version >= 160000 ? "" : "noinherit"} password '${PROBE_PASSWORD}'`);
    created.role = true;
    await admin.query(`grant medveris_exchange to ${PROBE}${version >= 160000 ? " with inherit false, set true" : ""}`);
    created.membership = true;
    await admin.query(`grant usage, create on schema public, app to ${PROBE}`);
    created.schemaGrants = true;
    await admin.query(`grant insert, select on schema_migrations to ${PROBE}`);
    created.ledgerGrant = true;
    ready = true;
  } finally {
    if (!ready) await cleanup().catch(() => undefined);
  }
});

afterAll(cleanup);

describe("migration 177 (exchange-owned function privileges)", () => {
  it("is loadable by the runner and switches to the owner for its whole body", () => {
    expect(migration).toBeDefined();
    expect(migration.body).toMatch(/^SET LOCAL ROLE medveris_exchange;$/m);
    expect(migration.body).toMatch(/^RESET ROLE;$/m);
    expect(migration.body.lastIndexOf("RESET ROLE")).toBeGreaterThan(migration.body.lastIndexOf("REVOKE ALL"));
  });

  it("repairs the hosted state: no PUBLIC execute, declared grants present, ledger written as the migrator", async () => {
    await asProbe(async (client) => {
      const probeVersion = `zz_probe_${VERSION}`;
      await client.query("begin");
      try {
        // Recreate what staging and production hold: PUBLIC can execute, declared grants are missing.
        await client.query("set local role medveris_exchange");
        for (const [fn, grantees] of Object.entries(EXPECTED)) {
          await client.query(`grant execute on function ${fn} to public`);
          for (const grantee of grantees) await client.query(`revoke execute on function ${fn} from ${grantee}`);
        }
        await client.query("reset role");
        const damaged = await exchangeAcls(client);
        expect(damaged.filter((f) => f.fn in EXPECTED).every((f) => f.publicExecute)).toBe(true);

        await applyMigration(client, { version: probeVersion, body: migration.body });

        const { rows: [who] } = await client.query<{ current: string }>("select current_user as current");
        expect(who!.current).toBe(PROBE);
        expect((await client.query("select 1 from schema_migrations where version = $1", [probeVersion])).rowCount).toBe(1);

        const repaired = await exchangeAcls(client);
        expect(repaired.filter((f) => f.publicExecute).map((f) => f.fn)).toEqual([]);
        for (const [fn, grantees] of Object.entries(EXPECTED)) {
          expect(repaired.find((f) => f.fn === fn)?.grantees, fn).toEqual(grantees);
        }
      } finally {
        await client.query("rollback");
      }
    });
  });

  it("leaves the migrated test database with no PUBLIC-executable exchange function", async () => {
    const rows = await exchangeAcls(admin);
    expect(rows.filter((f) => f.publicExecute).map((f) => f.fn)).toEqual([]);
    for (const [fn, grantees] of Object.entries(EXPECTED)) expect(rows.find((f) => f.fn === fn)?.grantees, fn).toEqual(grantees);
  });

  it("keeps later migrations from changing privileges on exchange-owned functions without acting as the owner", () => {
    for (const m of loadMigrationFilesFrom(177)) {
      const transfersThenChangesAcl = /OWNER TO medveris_exchange;[\s\S]*^(REVOKE|GRANT)\b[^;]*ON FUNCTION/m.test(m.sql);
      if (transfersThenChangesAcl) expect(m.sql, m.version).toMatch(/^SET LOCAL ROLE medveris_exchange;$/m);
    }
  });
});

function loadMigrationFilesFrom(first: number): Array<{ version: string; sql: string }> {
  const dir = resolve(process.cwd(), "packages/db/migrations");
  return readdirSync(dir)
    .filter((file) => file.endsWith(".sql") && Number.parseInt(file, 10) >= first)
    .sort()
    .map((version) => ({ version, sql: readFileSync(resolve(dir, version), "utf8") }));
}

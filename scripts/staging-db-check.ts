import { Client } from "pg";
import { loadMigrations, schemaIntegrityProblems } from "./migrations.js";
import {
  assertStagingServerIdentity,
  configureStagingPostgresSocketSelection,
  databaseName,
  loadStagingDatabaseEnv,
  stagingPostgresConnectionString,
  stagingDatabaseConfigProblems,
} from "./lib.js";

if (process.env.APP_ENV && process.env.APP_ENV !== "staging") {
  throw new Error("verify:staging:db cannot run when APP_ENV selects another environment");
}
process.env.APP_ENV = "staging";
loadStagingDatabaseEnv();
configureStagingPostgresSocketSelection();
const configProblems = stagingDatabaseConfigProblems(process.env);
if (configProblems.length) {
  for (const problem of configProblems) console.error(`staging database config: BLOCKED: ${problem}`);
  process.exit(1);
}

const url = process.env.MIGRATION_DATABASE_URL;
if (!url || databaseName(url) !== "medveris_staging") {
  throw new Error("Refusing to connect: MIGRATION_DATABASE_URL does not identify medveris_staging");
}

const migrations = await loadMigrations();
const client = new Client({
  connectionString: stagingPostgresConnectionString(url),
  connectionTimeoutMillis: 10_000,
});
let connected = false;
const migrationProblems: string[] = [];
try {
  await client.connect();
  connected = true;
  await assertStagingServerIdentity(client);
  await client.query("set default_transaction_read_only = on");
  await client.query("begin read only");
  const identity = (await client.query<{
    database: string;
    role: string;
    readOnly: string;
    ledger: string | null;
  }>(`
    select current_database() as database,
           current_user as role,
           current_setting('transaction_read_only') as "readOnly",
           to_regclass('public.schema_migrations')::text as ledger
  `)).rows[0];
  if (identity?.database !== "medveris_staging") {
    throw new Error("Connected database identity did not match medveris_staging");
  }
  if (identity.role !== "medveris_migrator" || identity.readOnly !== "on") {
    throw new Error("Connected database role or transaction mode failed the read-only staging check");
  }
  console.log(`staging database: connected database=${identity.database} role=${identity.role} read_only=${identity.readOnly}`);

  let applied: string[] = [];
  if (!identity.ledger) {
    migrationProblems.push("schema_migrations ledger is missing");
  } else {
    applied = (await client.query<{ version: string }>(
      "select version from schema_migrations order by version",
    )).rows.map((row) => row.version);
  }
  const known = new Set(migrations.map((migration) => migration.version));
  const appliedSet = new Set(applied);
  const pending = migrations.map((migration) => migration.version).filter((version) => !appliedSet.has(version));
  const unexpected = applied.filter((version) => !known.has(version));
  if (pending.length) migrationProblems.push(`pending migrations: ${pending.join(", ")}`);
  if (unexpected.length) migrationProblems.push(`unexpected applied migrations: ${unexpected.join(", ")}`);
  console.log(`staging database: migrations applied=${applied.length}/${migrations.length} pending=${pending.length} unexpected=${unexpected.length}`);
  if (pending.length) console.log(`staging database: pending set: ${pending.join(", ")}`);
  if (unexpected.length) console.log(`staging database: unexpected set: ${unexpected.join(", ")}`);
  if (identity.ledger) {
    const schemaProblems = await schemaIntegrityProblems(client);
    if (schemaProblems.length) migrationProblems.push(...schemaProblems.map((problem) => `schema integrity: ${problem}`));
  }
  await client.query("rollback");
} catch (error) {
  const code = typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : "unknown";
  console.error(`staging database: read-only verification failed (error code ${code})`);
  process.exitCode = 1;
} finally {
  if (connected) await client.end();
}

if (configProblems.length || migrationProblems.length) {
  for (const problem of migrationProblems) console.error(`staging database: BLOCKED: ${problem}`);
  process.exitCode = 1;
}
if (process.exitCode !== 1) {
  console.log("staging database: PASS (identity, migration ledger and schema checks completed read-only)");
}

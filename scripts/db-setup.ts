import { Client } from "pg";
import {
  assertStagingDatabaseBoundary,
  assertRoleProvisioningInputs,
  assertStagingServerIdentity,
  configureStagingPostgresSocketSelection,
  databaseName,
  loadLocalEnv,
  loadStagingDatabaseEnv,
  sqlLiteral,
  stagingPostgresConnectionString,
} from "./lib.js";

if (process.env.APP_ENV === "staging") {
  loadStagingDatabaseEnv();
  configureStagingPostgresSocketSelection();
} else loadLocalEnv();
if (process.env.MIGRATION_DATABASE_URL) assertRoleProvisioningInputs(process.env);

const adminUrl = process.env.PGADMIN_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
const migrationUrl = process.env.MIGRATION_DATABASE_URL ?? "postgres://medveris_migrator:medveris_migrator_dev@localhost:5432/medveris_dev";
const targetDatabase = databaseName(migrationUrl);
assertStagingDatabaseBoundary(process.env.APP_ENV, targetDatabase);
const roleSpecs = [
  {
    name: "medveris_migrator",
    password: process.env.MIGRATOR_PASSWORD ?? "medveris_migrator_dev",
    options: "LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS",
  },
  {
    name: "medveris_runtime",
    password: process.env.RUNTIME_PASSWORD ?? "medveris_runtime_dev",
    options: "LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS",
  },
  {
    name: "medveris_jobs",
    password: process.env.JOBS_PASSWORD ?? "medveris_jobs_dev",
    options: "LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS",
  },
  {
    name: "medveris_exchange",
    password: null,
    options: "NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS",
  },
  {
    // Dedicated NOLOGIN owner for SECURITY DEFINER transfer helpers. Membership/ownership
    // transfer is granted only for disposable local/dev/test bootstrap or explicit rebuilds.
    name: "medveris_transfer_guard",
    password: null,
    options: "NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS",
  },
  {
    // Support/observability roles. Created by the bootstrap (which connects as
    // the database admin) rather than by migrations 132/133, because the
    // migration role is NOCREATEROLE by design and role DDL there made every
    // fresh database unmigratable. Passwords are set out of band; the bootstrap
    // never assigns one. The migrations verify these roles and apply grants.
    name: "medveris_assistant",
    password: null,
    options: "LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT",
    comment: "Read-only assistant surface: EXECUTE on count-only app helpers, no table privileges, no BYPASSRLS.",
  },
  {
    name: "medveris_operator_guard",
    password: null,
    options: "LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT",
    comment: "Break-glass verification: EXECUTE on app.is_platform_operator() only. No table access, no BYPASSRLS.",
  },
];

if (!/^[a-z][a-z0-9_-]+$/.test(targetDatabase)) throw new Error("Unsafe database name");
const databaseIdent = `"${targetDatabase.replaceAll('"', '""')}"`;

const admin = new Client({
  connectionString: process.env.APP_ENV === "staging" ? stagingPostgresConnectionString(adminUrl) : adminUrl,
});
await admin.connect();
await assertStagingServerIdentity(admin);

for (const role of roleSpecs) {
  const existing = await admin.query("select 1 from pg_roles where rolname = $1", [role.name]);
  if (existing.rowCount === 0) {
    const passwordClause = role.password ? ` PASSWORD ${sqlLiteral(role.password)}` : "";
    await admin.query(`CREATE ROLE ${role.name} ${role.options}${passwordClause}`);
    console.log(`created role ${role.name}`);
  } else {
    console.log(`role ${role.name} already exists (left unchanged)`);
  }
  if ("comment" in role && role.comment) {
    // Migrations cannot do this (COMMENT ON ROLE needs CREATEROLE/ownership).
    await admin.query(`COMMENT ON ROLE ${role.name} IS ${sqlLiteral(role.comment)}`);
  }
}

const isLocalSynthetic = /^medveris_(dev|test)$/.test(targetDatabase);
if (isLocalSynthetic) {
  await admin.query("GRANT medveris_exchange TO medveris_migrator");
  console.log("granted medveris_exchange to medveris_migrator for disposable local/test SECURITY DEFINER ownership");
  await admin.query("GRANT medveris_transfer_guard TO medveris_migrator");
  console.log("granted medveris_transfer_guard to medveris_migrator for disposable local/test SECURITY DEFINER ownership");
} else {
  for (const privileged of ["medveris_exchange", "medveris_transfer_guard"]) {
    await admin.query(`REVOKE ${privileged} FROM medveris_migrator`);
  }
  console.log(`hosted/non-local target ${targetDatabase}: migrator membership in BYPASSRLS helper-owner roles revoked/not granted (requires DBA-controlled ownership transfer)`);
}

const db = await admin.query("select 1 from pg_database where datname = $1", [targetDatabase]);
if (db.rowCount === 0) {
  await admin.query(`CREATE DATABASE ${databaseIdent} OWNER medveris_migrator`);
  console.log(`created database ${targetDatabase}`);
} else {
  console.log(`database ${targetDatabase} already exists (not reset)`);
}

await admin.query(`GRANT CONNECT ON DATABASE ${databaseIdent} TO medveris_migrator, medveris_runtime, medveris_jobs`);
try {
  await admin.query(`ALTER DATABASE ${databaseIdent} OWNER TO medveris_migrator`);
} catch (error) {
  console.warn(`could not change database owner: ${(error as Error).message}`);
}
await admin.end();

// PostgreSQL 14 and earlier create `public` owned by the bootstrap superuser;
// the migration role must own it so synthetic resets can recreate it.
const targetAdminUrl = new URL(adminUrl);
targetAdminUrl.pathname = `/${targetDatabase}`;
const targetAdmin = new Client({
  connectionString: process.env.APP_ENV === "staging"
    ? stagingPostgresConnectionString(targetAdminUrl.toString())
    : targetAdminUrl.toString(),
});
await targetAdmin.connect();
await assertStagingServerIdentity(targetAdmin);
try {
  await targetAdmin.query("BEGIN");
  await targetAdmin.query("ALTER SCHEMA public OWNER TO medveris_migrator");
  await targetAdmin.query("REVOKE ALL ON SCHEMA public FROM PUBLIC");
  await targetAdmin.query("GRANT USAGE ON SCHEMA public TO medveris_runtime, medveris_jobs, medveris_exchange, medveris_transfer_guard");
  await targetAdmin.query("COMMIT");
  console.log(`schema public in ${targetDatabase} is owned by medveris_migrator`);
} catch (error) {
  await targetAdmin.query("ROLLBACK").catch(() => undefined);
  throw error;
} finally {
  await targetAdmin.end();
}
console.log("database roles and database are ready");

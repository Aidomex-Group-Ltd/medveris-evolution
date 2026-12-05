import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { loadStagingDatabaseCa } from "@medveris/db/staging-tls";

const STAGING_DATABASE = "medveris_staging";
const STAGING_AIVEN_SERVICE = "pg-22a3085";
const STAGING_AIVEN_HOST_SUFFIX = ".aivencloud.com";
const STAGING_CA_PATH = resolve(homedir(), ".config/medveris/staging/aiven-ca.pem");
/**
 * Staging database targets. `aiven` (the default when unset) is the managed Aiven service reached
 * over CA-verified TLS. `kamatera` is the dedicated `medveris_staging` PostgreSQL cluster (18/medveris_staging) on the
 * Kamatera VM, which listens on loopback only: operator tooling reaches it through an SSH tunnel on
 * a fixed local port, so SSH provides the transport encryption, as for production.
 */
export type StagingDatabaseTarget = "aiven" | "kamatera";
/** Local SSH-tunnel port for the Kamatera staging cluster; never the production tunnel port (55433). */
export const STAGING_KAMATERA_TUNNEL_PORT = "55434";
const PRODUCTION_TUNNEL_PORT = "55433";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const STAGING_SOCKET_ATTEMPT_TIMEOUT_MS = 1_000;
const STAGING_DATABASE_URLS = {
  MIGRATION_DATABASE_URL: "medveris_migrator",
  DATABASE_URL: "medveris_runtime",
  JOBS_DATABASE_URL: "medveris_jobs",
} as const;
const STAGING_ENV_KEYS = [
  "APP_ENV",
  "STAGING_DATABASE_TARGET",
  "PGADMIN_URL",
  ...Object.keys(STAGING_DATABASE_URLS),
  "MIGRATOR_PASSWORD",
  "RUNTIME_PASSWORD",
  "JOBS_PASSWORD",
] as const;

export function loadLocalEnv(): void {
  const path = resolve(process.cwd(), ".env");
  if (existsSync(path) && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(path);
  }
}

export function configureStagingPostgresSocketSelection(): void {
  // Node's 250 ms per-address default is shorter than the verified staging TCP handshake.
  setDefaultAutoSelectFamilyAttemptTimeout(STAGING_SOCKET_ATTEMPT_TIMEOUT_MS);
}

export function verifiedStagingPostgresUrl(connectionString: string, caPath: string): string {
  const url = new URL(connectionString);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname) {
    throw new Error("staging database URL must be a PostgreSQL URL with a host");
  }
  url.searchParams.set("sslmode", "verify-full");
  url.searchParams.set("sslrootcert", caPath);
  return url.toString();
}

export function stagingDatabaseTarget(env: Record<string, string | undefined> = process.env): StagingDatabaseTarget {
  const value = env.STAGING_DATABASE_TARGET ?? "aiven";
  if (value !== "aiven" && value !== "kamatera") {
    throw new Error("STAGING_DATABASE_TARGET must be aiven or kamatera");
  }
  return value;
}

/** `cluster_name` and port of the dedicated Kamatera staging cluster (production is 18/main on 5432). */
export const STAGING_KAMATERA_CLUSTER = { name: "18/medveris_staging", port: "5433" } as const;

/**
 * After connecting in kamatera mode, proves the session reached the dedicated staging cluster and not
 * the production cluster on the same VM (for example through a mis-pointed tunnel). No-op for Aiven.
 */
export async function assertStagingServerIdentity(
  client: { query: (sql: string) => Promise<{ rows: Array<Record<string, unknown>> }> },
): Promise<void> {
  if (process.env.APP_ENV !== "staging" || stagingDatabaseTarget() !== "kamatera") return;
  const { rows } = await client.query("select current_setting('cluster_name') as cluster, current_setting('port') as port");
  const cluster = String(rows[0]?.cluster ?? "");
  const port = String(rows[0]?.port ?? "");
  if (cluster !== STAGING_KAMATERA_CLUSTER.name || port !== STAGING_KAMATERA_CLUSTER.port) {
    throw new Error(`Refusing to continue: connected to cluster "${cluster}" on port ${port}, expected the Kamatera staging cluster ${STAGING_KAMATERA_CLUSTER.name} on ${STAGING_KAMATERA_CLUSTER.port}`);
  }
}

export function stagingPostgresConnectionString(connectionString: string): string {
  if (process.env.APP_ENV !== "staging") {
    throw new Error("Aiven CA configuration is only available when APP_ENV=staging");
  }
  if (stagingDatabaseTarget() === "kamatera") {
    // Loopback SSH tunnel to the Kamatera staging cluster: identity was checked when the protected
    // file was loaded; SSH encrypts the transport, so libpq TLS is not negotiated.
    const problems = kamateraStagingUrlProblems("connection", connectionString);
    if (problems.length) throw new Error(problems.join("; "));
    const url = new URL(connectionString);
    url.searchParams.set("sslmode", "disable");
    return url.toString();
  }
  loadStagingDatabaseCa();
  return verifiedStagingPostgresUrl(connectionString, STAGING_CA_PATH);
}

function parseEnv(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (match) values.set(match[1]!, match[2]!.replace(/^["']|["']$/g, ""));
  }
  return values;
}

function kamateraStagingUrlProblems(name: string, value: string): string[] {
  const url = new URL(value);
  const problems: string[] = [];
  if (!LOOPBACK_HOSTS.has(url.hostname)) problems.push(`${name} must use the local SSH tunnel to the Kamatera staging cluster (127.0.0.1)`);
  if (url.port === PRODUCTION_TUNNEL_PORT) problems.push(`${name} must not use the production tunnel port ${PRODUCTION_TUNNEL_PORT}`);
  else if (url.port !== STAGING_KAMATERA_TUNNEL_PORT) problems.push(`${name} must use the staging tunnel port ${STAGING_KAMATERA_TUNNEL_PORT}`);
  return problems;
}

function stagingDatabaseIdentityProblems(env: Record<string, string | undefined>): string[] {
  const problems: string[] = [];
  if (env.APP_ENV !== "staging") problems.push("staging database file must set APP_ENV=staging");
  let target: StagingDatabaseTarget = "aiven";
  try {
    target = stagingDatabaseTarget(env);
  } catch (error) {
    problems.push((error as Error).message);
  }
  const parsed = new Map<string, URL>();
  for (const [name, role] of Object.entries(STAGING_DATABASE_URLS)) {
    const value = env[name];
    if (!value) {
      problems.push(`${name} is required in the protected staging database file`);
      continue;
    }
    try {
      const url = new URL(value);
      if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname) {
        problems.push(`${name} must be a PostgreSQL URL with a host`);
      }
      if (target === "kamatera") {
        problems.push(...kamateraStagingUrlProblems(name, value));
      } else if (!url.hostname.includes(STAGING_AIVEN_SERVICE) || !url.hostname.endsWith(STAGING_AIVEN_HOST_SUFFIX)) {
        problems.push(`${name} must use the staging Aiven service`);
      }
      if (databaseName(value) !== STAGING_DATABASE) problems.push(`${name} must target ${STAGING_DATABASE}`);
      if (decodeURIComponent(url.username) !== role) problems.push(`${name} must use the ${role} role`);
      if (/prod(uction)?/i.test(url.hostname)) problems.push(`${name} must not target a production host`);
      parsed.set(name, url);
    } catch {
      problems.push(`${name} must be a valid PostgreSQL URL`);
    }
  }
  const migration = parsed.get("MIGRATION_DATABASE_URL");
  const runtime = parsed.get("DATABASE_URL");
  const jobs = parsed.get("JOBS_DATABASE_URL");
  if (migration && runtime && jobs && new Set([migration.host, runtime.host, jobs.host]).size !== 1) {
    problems.push("staging database URLs must use the same host");
  }
  return problems;
}

export function stagingDatabaseConfigProblems(env: Record<string, string | undefined>): string[] {
  const problems = stagingDatabaseIdentityProblems(env);
  const admin = env.PGADMIN_URL;
  const migration = env.MIGRATION_DATABASE_URL;
  if (!admin) {
    problems.push("PGADMIN_URL is required in the protected staging database file");
  } else if (migration) {
    try {
      const adminUrl = new URL(admin);
      if (!["postgres:", "postgresql:"].includes(adminUrl.protocol) || !adminUrl.hostname) {
        problems.push("PGADMIN_URL must be a PostgreSQL URL with a host");
      } else if (adminUrl.host !== new URL(migration).host) {
        problems.push("PGADMIN_URL must point to the same database server as MIGRATION_DATABASE_URL");
      }
    } catch {
      problems.push("PGADMIN_URL must be a valid PostgreSQL URL");
    }
  }
  return problems;
}

export function assertStagingDatabaseBoundary(appEnv: string | undefined, targetDatabase: string): void {
  if ((appEnv === "staging" && targetDatabase !== STAGING_DATABASE)
    || (targetDatabase === STAGING_DATABASE && appEnv !== "staging")) {
    throw new Error("Refusing to cross the staging database boundary");
  }
}

/** Loads only the protected staging database file after an explicit APP_ENV=staging selection. */
export function loadStagingDatabaseEnv(): void {
  if (process.env.APP_ENV !== "staging") {
    throw new Error("Set APP_ENV=staging explicitly to load the protected staging database configuration");
  }
  const path = resolve(
    process.env.STAGING_DATABASE_ENV_FILE
      || resolve(homedir(), ".config/medveris/staging/db.env"),
  );
  const rel = relative(process.cwd(), path);
  if (rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel))) {
    throw new Error("the staging database file must be stored outside the repository");
  }
  if (!existsSync(path)) throw new Error(`protected staging database file is missing: ${path}`);
  if ((statSync(path).mode & 0o077) !== 0) throw new Error("the protected staging database file must be mode 0600");
  if (typeof process.loadEnvFile !== "function") throw new Error("this Node.js version cannot load the protected staging database file");

  const values = parseEnv(readFileSync(path, "utf8"));
  for (const name of STAGING_ENV_KEYS) {
    if (process.env[name] !== undefined && process.env[name] !== values.get(name)) {
      throw new Error(`process environment conflicts with protected staging setting ${name}`);
    }
  }
  const fileEnv = Object.fromEntries(values);
  const problems = stagingDatabaseIdentityProblems(fileEnv);
  if (problems.length) throw new Error(problems.join("; "));

  process.loadEnvFile(path);
  const loadedProblems = stagingDatabaseIdentityProblems(process.env);
  if (loadedProblems.length) throw new Error(loadedProblems.join("; "));
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

/** Returns true when seeding the isolated synthetic staging database. */
export function assertSyntheticEnvironment(): boolean {
  const env = process.env.APP_ENV ?? process.env.NODE_ENV ?? "development";
  if (env === "production") throw new Error("Synthetic seed/reset is disabled in production");
  const urls = [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL].filter((value): value is string => Boolean(value));
  if (!urls.length) throw new Error("DATABASE_URL is required");
  const names = new Set(urls.map(databaseName));
  if (names.size !== 1) throw new Error("MIGRATION_DATABASE_URL and DATABASE_URL target different databases");
  const [name] = [...names];
  if (name === "medveris_staging") {
    if (env !== "staging") throw new Error("Seeding medveris_staging requires APP_ENV=staging");
    return true;
  }
  if (!/^medveris_(dev|test)$/.test(name!) || env === "staging") {
    throw new Error("Synthetic seed requires medveris_dev/medveris_test, or medveris_staging with APP_ENV=staging");
  }
  return false;
}

export function databaseName(url: string): string {
  const parsed = new URL(url);
  return parsed.pathname.replace(/^\//, "");
}

const ROLE_PASSWORD_VARS = ["MIGRATOR_PASSWORD", "RUNTIME_PASSWORD", "JOBS_PASSWORD"] as const;
const DEV_ROLE_PASSWORDS = new Set(["medveris_migrator_dev", "medveris_runtime_dev", "medveris_jobs_dev"]);

/**
 * Hosted databases (anything but medveris_dev/medveris_test) must not receive the published
 * development role passwords or be provisioned through a different server's admin connection.
 */
export function assertRoleProvisioningInputs(env: Record<string, string | undefined>): void {
  const migrationUrl = env.MIGRATION_DATABASE_URL;
  if (!migrationUrl) throw new Error("MIGRATION_DATABASE_URL is required");
  const target = databaseName(migrationUrl);
  if (/^medveris_(dev|test)$/.test(target)) return;
  if (!env.PGADMIN_URL) throw new Error(`PGADMIN_URL is required to provision ${target}`);
  if (new URL(env.PGADMIN_URL).host !== new URL(migrationUrl).host) {
    throw new Error("PGADMIN_URL and MIGRATION_DATABASE_URL must point at the same database server");
  }
  const values = ROLE_PASSWORD_VARS.map((name) => {
    const value = env[name] ?? "";
    if (value.length < 20 || DEV_ROLE_PASSWORDS.has(value)) {
      throw new Error(`${name} must be a unique value of at least 20 characters to provision ${target}`);
    }
    return value;
  });
  if (new Set(values).size !== values.length) throw new Error("Role passwords must be distinct");
}

export function sqlLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

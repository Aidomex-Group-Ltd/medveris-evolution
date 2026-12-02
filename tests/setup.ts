import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { assertTestDatabase } from "./assert-test-database.js";
import { assertNoOtherTestSessions, refreshSyntheticOperatorGrant } from "./test-db.js";

const envTest = resolve(process.cwd(), ".env.test");
const envFile = resolve(process.cwd(), ".env");
const CRYPTO_SECRET_KEYS = ["SESSION_SECRET", "AUDIT_SIGNING_KEY", "MFA_ENCRYPTION_KEY"];
if (existsSync(envTest)) {
  for (const [key, value] of Object.entries(parseEnv(readFileSync(envTest, "utf8")))) process.env[key] = value;
  // Seeding and the e2e API load .env for keys .env.test omits; mirror that for the crypto secrets
  // so TOTP secrets encrypted with .env's key stay decryptable in integration tests.
  if (existsSync(envFile)) {
    const fallback = parseEnv(readFileSync(envFile, "utf8"));
    for (const key of CRYPTO_SECRET_KEYS) {
      if (!process.env[key] && fallback[key]) process.env[key] = fallback[key];
    }
  }
} else if (existsSync(envFile)) process.loadEnvFile(envFile);
process.env.APP_ENV = "test";
process.env.DEV_SHOW_TOTP_SECRETS = "true";

assertTestDatabase("DATABASE_URL");
assertTestDatabase("MIGRATION_DATABASE_URL");
await assertNoOtherTestSessions();
await refreshSyntheticOperatorGrant();

// Structured telemetry is asserted through explicit sinks in tests; keep the console readable.
const { setLogSink } = await import("@medveris/platform");
if (process.env.MEDVERIS_TEST_TELEMETRY !== "1") setLogSink(() => undefined);

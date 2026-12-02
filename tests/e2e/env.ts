import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { assertTestDatabase } from "../assert-test-database.js";

const REQUIRED_E2E_ENV = [
  "APP_ENV",
  "APP_ORIGIN",
  "DEV_SHOW_TOTP_SECRETS",
  "DATABASE_URL",
  "MIGRATION_DATABASE_URL",
  "JOBS_DATABASE_URL",
  "SESSION_SECRET",
  "MFA_ENCRYPTION_KEY",
  "AUDIT_SIGNING_KEY",
  "AUDIT_SIGNING_KEY_ID",
  "TERMINOLOGY_MODE",
] as const;

export type RequiredE2eEnv = (typeof REQUIRED_E2E_ENV)[number];

export async function loadE2eEnv(cwd = process.cwd(), env: NodeJS.ProcessEnv = process.env): Promise<{ loadedEnvFile: string | null }> {
  const testEnv = resolve(cwd, ".env.test");
  const loadedEnvFile = existsSync(testEnv) ? testEnv : null;
  if (loadedEnvFile) {
    try {
      process.loadEnvFile(loadedEnvFile, { processEnv: env });
    } catch {
      // Fallback for runtimes without processEnv option: parse simple KEY=VALUE lines.
      const { readFileSync } = await import("node:fs");
      for (const line of readFileSync(loadedEnvFile, "utf8").split(/\r?\n/)) {
        const m = /^(\w+)=(.*)$/.exec(line);
        if (m && env[m[1]] === undefined) env[m[1]] = m[2];
      }
    }
  }

  env.APP_ENV = "test";
  env.DEV_SHOW_TOTP_SECRETS = env.DEV_SHOW_TOTP_SECRETS ?? "true";
  if (!env.API_PORT) env.API_PORT = "18787";

  // process.loadEnvFile may not populate a custom processEnv in some runtimes; merge manually.
  if (loadedEnvFile) {
    const { readFileSync } = await import("node:fs");
    for (const line of readFileSync(loadedEnvFile, "utf8").split(/\r?\n/)) {
      const m = /^(\w+)=(.*)$/.exec(line);
      if (m && (env[m[1]] === undefined || String(env[m[1]]).trim() === "")) env[m[1]] = m[2];
    }
  }

  const missing = REQUIRED_E2E_ENV.filter((name) => !env[name] || String(env[name]).trim() === "");
  if (missing.length > 0) {
    const hint = loadedEnvFile
      ? `Loaded ${loadedEnvFile}, but required E2E variables are still missing.`
      : "No .env.test file found and required E2E variables are not fully provided in the environment.";
    throw new Error(`${hint} Missing: ${missing.join(", ")}. Provide them in CI env or in a local .env.test file (no production credentials).`);
  }

  const dbEnv = env as Record<string, string | undefined>;
  const original = {
    DATABASE_URL: process.env.DATABASE_URL,
    MIGRATION_DATABASE_URL: process.env.MIGRATION_DATABASE_URL,
    JOBS_DATABASE_URL: process.env.JOBS_DATABASE_URL,
  };
  try {
    for (const name of ["DATABASE_URL", "MIGRATION_DATABASE_URL", "JOBS_DATABASE_URL"] as const) {
      process.env[name] = dbEnv[name];
      assertTestDatabase(name);
    }
  } finally {
    for (const [k, v] of Object.entries(original)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }

  return { loadedEnvFile };
}

export const requiredE2eEnvVars = [...REQUIRED_E2E_ENV];

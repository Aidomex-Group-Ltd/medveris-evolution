import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadE2eEnv, requiredE2eEnvVars } from "../e2e/env.js";

const dirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "medveris-e2e-env-"));
  dirs.push(dir);
  return dir;
}

const baseEnv = (): NodeJS.ProcessEnv => ({
  APP_ENV: "test",
  APP_ORIGIN: "http://127.0.0.1:5174",
  DEV_SHOW_TOTP_SECRETS: "true",
  DATABASE_URL: "postgres://medveris_runtime:dev@localhost:5432/medveris_test",
  MIGRATION_DATABASE_URL: "postgres://medveris_migrator:dev@localhost:5432/medveris_test",
  JOBS_DATABASE_URL: "postgres://medveris_jobs:dev@localhost:5432/medveris_test",
  SESSION_SECRET: "test-session-secret-test-session-secret",
  MFA_ENCRYPTION_KEY: "test-mfa-encryption-key-test-mfa-key",
  AUDIT_SIGNING_KEY: "test-audit-signing-key-test-audit-key",
  AUDIT_SIGNING_KEY_ID: "test-key-1",
  TERMINOLOGY_MODE: "synthetic",
});

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("loadE2eEnv", () => {
  it("loads required vars from .env.test for local dev", async () => {
    const dir = makeDir();
    writeFileSync(join(dir, ".env.test"), [
      "APP_ENV=test",
      "APP_ORIGIN=http://127.0.0.1:5174",
      "DEV_SHOW_TOTP_SECRETS=true",
      "DATABASE_URL=postgres://u:p@localhost:5432/medveris_test",
      "MIGRATION_DATABASE_URL=postgres://u:p@localhost:5432/medveris_test",
      "JOBS_DATABASE_URL=postgres://u:p@localhost:5432/medveris_test",
      "SESSION_SECRET=test-session-secret-test-session-secret",
      "MFA_ENCRYPTION_KEY=test-mfa-encryption-key-test-mfa-key",
      "AUDIT_SIGNING_KEY=test-audit-signing-key-test-audit-key",
      "AUDIT_SIGNING_KEY_ID=test-key-1",
      "TERMINOLOGY_MODE=synthetic",
    ].join("\n"));
    const env: NodeJS.ProcessEnv = {};
    const result = await loadE2eEnv(dir, env);
    expect(result.loadedEnvFile).toBe(join(dir, ".env.test"));
    for (const key of requiredE2eEnvVars) expect(env[key]).toBeTruthy();
  });

  it("allows CI-provided env vars without .env.test and forces test-only TOTP helper on", async () => {
    const dir = makeDir();
    const env: NodeJS.ProcessEnv = { ...baseEnv(), DEV_SHOW_TOTP_SECRETS: "false" };
    const result = await loadE2eEnv(dir, env);
    expect(result.loadedEnvFile).toBeNull();
    expect(env["APP_ENV"]).toBe("test");
    expect(env["DEV_SHOW_TOTP_SECRETS"]).toBe("true");
  });

  it("throws a useful error when required vars are missing and no env file exists", async () => {
    const dir = makeDir();
    await expect(loadE2eEnv(dir, { APP_ENV: "test" })).rejects.toThrow(/Missing: .*DATABASE_URL/);
  });

  it("refuses non-local or non-test database URLs", async () => {
    const dir = makeDir();
    const env = { ...baseEnv(), DATABASE_URL: "postgres://u:p@prod.example.com:5432/medveris_prod" };
    await expect(loadE2eEnv(dir, env)).rejects.toThrow(/local \*_test database/);
  });
});

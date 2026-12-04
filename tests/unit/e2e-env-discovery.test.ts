import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadE2eEnv } from "../e2e/env.js";

/**
 * `playwright test --list` only collects tests: it starts no server and opens no database. Playwright
 * loads its config for that command too, so discovery must not require E2E secrets or a database URL.
 * A validated run must keep refusing anything that is not a local `*_test` database.
 */

const dirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "medveris-e2e-discovery-"));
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

describe("loadE2eEnv without validation (test discovery)", () => {
  it("returns without secrets instead of throwing for missing variables", async () => {
    const dir = makeDir();
    const env: NodeJS.ProcessEnv = { APP_ENV: "test" };
    await expect(loadE2eEnv(dir, env, { validate: false })).resolves.toEqual({ loadedEnvFile: null });
  });

  it("keeps the test-only defaults and does not run the database safety check", async () => {
    const dir = makeDir();
    const env: NodeJS.ProcessEnv = {
      ...baseEnv(),
      DEV_SHOW_TOTP_SECRETS: "false",
      DATABASE_URL: "postgres://u:p@prod.example.com:5432/medveris_prod",
    };
    await expect(loadE2eEnv(dir, env, { validate: false })).resolves.toEqual({ loadedEnvFile: null });
    expect(env["APP_ENV"]).toBe("test");
    expect(env["DEV_SHOW_TOTP_SECRETS"]).toBe("true");
    expect(env["API_PORT"]).toBe("18787");
  });

  it("still refuses an unsafe database URL when validation is on", async () => {
    const dir = makeDir();
    const env = { ...baseEnv(), DATABASE_URL: "postgres://u:p@prod.example.com:5432/medveris_prod" };
    await expect(loadE2eEnv(dir, env)).rejects.toThrow(/local \*_test database/);
  });
});

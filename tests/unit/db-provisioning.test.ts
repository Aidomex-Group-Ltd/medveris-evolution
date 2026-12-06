import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertStagingDatabaseBoundary,
  assertRoleProvisioningInputs,
  configureStagingPostgresSocketSelection,
  loadStagingDatabaseEnv,
  stagingDatabaseConfigProblems,
} from "../../scripts/lib.js";

const hosted = {
  PGADMIN_URL: "postgres://admin:unused@db.staging.example.net:5432/postgres",
  MIGRATION_DATABASE_URL: "postgres://medveris_migrator:unused@db.staging.example.net:5432/medveris_staging",
  MIGRATOR_PASSWORD: "m".repeat(24),
  RUNTIME_PASSWORD: "r".repeat(24),
  JOBS_PASSWORD: "j".repeat(24),
};

describe("database role provisioning inputs", () => {
  it("keeps the local development defaults for medveris_dev and medveris_test", () => {
    expect(() => assertRoleProvisioningInputs({
      MIGRATION_DATABASE_URL: "postgres://medveris_migrator:medveris_migrator_dev@localhost:5432/medveris_dev",
    })).not.toThrow();
  });

  it("accepts explicit distinct passwords on the same hosted server", () => {
    expect(() => assertRoleProvisioningInputs(hosted)).not.toThrow();
  });

  it("refuses published development passwords or missing passwords for a hosted database", () => {
    expect(() => assertRoleProvisioningInputs({ ...hosted, RUNTIME_PASSWORD: "medveris_runtime_dev" })).toThrow("RUNTIME_PASSWORD");
    expect(() => assertRoleProvisioningInputs({ ...hosted, JOBS_PASSWORD: undefined })).toThrow("JOBS_PASSWORD");
    expect(() => assertRoleProvisioningInputs({ ...hosted, JOBS_PASSWORD: hosted.RUNTIME_PASSWORD })).toThrow("distinct");
  });

  it("refuses an admin connection to a different server", () => {
    expect(() => assertRoleProvisioningInputs({ ...hosted, PGADMIN_URL: "postgres://postgres:postgres@localhost:5432/postgres" }))
      .toThrow("same database server");
    expect(() => assertRoleProvisioningInputs({ ...hosted, PGADMIN_URL: undefined })).toThrow("PGADMIN_URL is required");
  });
});

describe("staging database configuration", () => {
  const staging = {
    APP_ENV: "staging",
    PGADMIN_URL: "postgres://admin:unused@pg-22a3085-staging.aivencloud.com:5432/postgres",
    MIGRATION_DATABASE_URL: "postgres://medveris_migrator:unused@pg-22a3085-staging.aivencloud.com:5432/medveris_staging",
    DATABASE_URL: "postgres://medveris_runtime:unused@pg-22a3085-staging.aivencloud.com:5432/medveris_staging",
    JOBS_DATABASE_URL: "postgres://medveris_jobs:unused@pg-22a3085-staging.aivencloud.com:5432/medveris_staging",
  };

  it("allows enough time for each staging endpoint address before trying the next", () => {
    const original = getDefaultAutoSelectFamilyAttemptTimeout();
    try {
      configureStagingPostgresSocketSelection();
      expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBe(1_000);
    } finally {
      setDefaultAutoSelectFamilyAttemptTimeout(original);
    }
  });

  it("refuses to cross the staging database boundary", () => {
    expect(() => assertStagingDatabaseBoundary("staging", "medveris_staging")).not.toThrow();
    expect(() => assertStagingDatabaseBoundary("staging", "medveris_prod")).toThrow("Refusing to cross the staging database boundary");
    expect(() => assertStagingDatabaseBoundary(undefined, "medveris_staging")).toThrow("Refusing to cross the staging database boundary");
  });

  it("accepts a Kamatera staging target only through the loopback staging tunnel port", () => {
    const tunnel = (role: string, database = "medveris_staging", port = "55434") => `postgresql://${role}:unused@127.0.0.1:${port}/${database}`;
    const kamatera = {
      APP_ENV: "staging",
      STAGING_DATABASE_TARGET: "kamatera",
      PGADMIN_URL: tunnel("medveris_staging_admin", "postgres"),
      MIGRATION_DATABASE_URL: tunnel("medveris_migrator"),
      DATABASE_URL: tunnel("medveris_runtime"),
      JOBS_DATABASE_URL: tunnel("medveris_jobs"),
    };
    expect(stagingDatabaseConfigProblems(kamatera)).toEqual([]);
    // The production tunnel port, another host, the production database or an unknown target are refused.
    expect(stagingDatabaseConfigProblems({ ...kamatera, DATABASE_URL: tunnel("medveris_runtime", "medveris_staging", "55433") }))
      .toContain("DATABASE_URL must not use the production tunnel port 55433");
    expect(stagingDatabaseConfigProblems({ ...kamatera, JOBS_DATABASE_URL: "postgresql://medveris_jobs:unused@113.30.188.181:5433/medveris_staging" }))
      .toContain("JOBS_DATABASE_URL must use the local SSH tunnel to the Kamatera staging cluster (127.0.0.1)");
    expect(stagingDatabaseConfigProblems({ ...kamatera, MIGRATION_DATABASE_URL: tunnel("medveris_migrator", "medveris-prod") }))
      .toContain("MIGRATION_DATABASE_URL must target medveris_staging");
    expect(stagingDatabaseConfigProblems({ ...kamatera, STAGING_DATABASE_TARGET: "elsewhere" }))
      .toContain("STAGING_DATABASE_TARGET must be aiven or kamatera");
    // Without the explicit target, the Aiven rules still apply to the same URLs.
    const { STAGING_DATABASE_TARGET: _target, ...unset } = kamatera;
    expect(stagingDatabaseConfigProblems(unset)).toContain("MIGRATION_DATABASE_URL must use the staging Aiven service");
  });

  it("accepts staging URLs only when database roles share the expected staging server", () => {
    expect(stagingDatabaseConfigProblems(staging)).toEqual([]);
    expect(stagingDatabaseConfigProblems({
      ...staging,
      MIGRATION_DATABASE_URL: "postgres://medveris_migrator:unused@db.production.example.net:5432/medveris_prod",
    })).toContain("MIGRATION_DATABASE_URL must target medveris_staging");
    expect(stagingDatabaseConfigProblems({
      ...staging,
      DATABASE_URL: "postgres://medveris_runtime:unused@db.other-provider.example:5432/medveris_staging",
    })).toContain("DATABASE_URL must use the staging Aiven service");
    expect(stagingDatabaseConfigProblems({
      ...staging,
      JOBS_DATABASE_URL: "postgres://wrong_role:unused@pg-22a3085-staging.aivencloud.com:5432/medveris_staging",
    })).toContain("JOBS_DATABASE_URL must use the medveris_jobs role");
  });

  it("rejects a staging admin URL on a different server without exposing URL values", () => {
    const problems = stagingDatabaseConfigProblems({
      ...staging,
      PGADMIN_URL: "postgres://admin:secret@admin.other.example.net:5432/postgres",
    });
    expect(problems).toContain("PGADMIN_URL must point to the same database server as MIGRATION_DATABASE_URL");
    expect(problems.join("\n")).not.toContain("secret");
  });

  it("loads the protected staging file only for an explicitly selected staging environment", () => {
    const dir = mkdtempSync(join(tmpdir(), "medveris-staging-env-test-"));
    const file = join(dir, "db.env");
    const envNames = [
      "APP_ENV", "STAGING_DATABASE_ENV_FILE", "PGADMIN_URL", "MIGRATION_DATABASE_URL", "DATABASE_URL",
      "JOBS_DATABASE_URL", "MIGRATOR_PASSWORD", "RUNTIME_PASSWORD", "JOBS_PASSWORD",
    ];
    const original = new Map(envNames.map((name) => [name, process.env[name]]));
    writeFileSync(file, [
      "APP_ENV=staging",
      "PGADMIN_URL=postgres://admin:unused@pg-22a3085-staging.aivencloud.com:5432/postgres",
      "MIGRATION_DATABASE_URL=postgres://medveris_migrator:unused@pg-22a3085-staging.aivencloud.com:5432/medveris_staging",
      "DATABASE_URL=postgres://medveris_runtime:unused@pg-22a3085-staging.aivencloud.com:5432/medveris_staging",
      "JOBS_DATABASE_URL=postgres://medveris_jobs:unused@pg-22a3085-staging.aivencloud.com:5432/medveris_staging",
      `MIGRATOR_PASSWORD=${"m".repeat(24)}`,
      `RUNTIME_PASSWORD=${"r".repeat(24)}`,
      `JOBS_PASSWORD=${"j".repeat(24)}`,
      "",
    ].join("\n"), { mode: 0o600 });
    try {
      for (const name of envNames) delete process.env[name];
      process.env.APP_ENV = "staging";
      process.env.STAGING_DATABASE_ENV_FILE = file;
      expect(() => loadStagingDatabaseEnv()).not.toThrow();
      expect(process.env.APP_ENV).toBe("staging");
      expect(process.env.MIGRATION_DATABASE_URL).toContain("/medveris_staging");
    } finally {
      for (const [name, value] of original) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

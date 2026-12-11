import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseWranglerConfig } from "../../scripts/staging-gate.mjs";
import {
  PRODUCTION,
  checkBackupAttestation,
  checkDomainState,
  checkMigrationState,
  checkProductionConfig,
  checkProductionHyperdrive,
  checkProductionIsolation,
  checkSmokeResponses,
  expectedAvailableIntegrations,
  migrationSetDigest,
  requiredProductionSecrets,
  verificationOrigin,
} from "../../scripts/production-gate.mjs";

const RUNTIME_ID = "0123456789abcdef0123456789abcdef";
const JOBS_ID = "fedcba9876543210fedcba9876543210";
const STAGING_RUNTIME_ID = "b1a50559cc544d74b530798c903d20d8";

function repoConfig(): any {
  return parseWranglerConfig(readFileSync("wrangler.jsonc", "utf8"));
}

function readyConfig(): any {
  const config = repoConfig();
  config.env.production.hyperdrive = [
    { binding: "HYPERDRIVE", id: RUNTIME_ID },
    { binding: "HYPERDRIVE_JOBS", id: JOBS_ID },
  ];
  return config;
}

function remote(user: string, overrides: Record<string, unknown> = {}): any {
  return {
    id: RUNTIME_ID,
    name: "medveris-production-runtime",
    origin: { host: "db.production.example.net", port: 5432, database: PRODUCTION.database, scheme: "postgresql", user },
    caching: { disabled: true },
    mtls: { sslmode: "verify-full", ca_certificate_id: "ca" },
    ...overrides,
  };
}

describe("production configuration rules", () => {
  it("passes the committed configuration", () => {
    expect(checkProductionConfig(repoConfig())).toEqual([]);
  });

  it("blocks placeholder Hyperdrive IDs", () => {
    const config = repoConfig();
    config.env.production.hyperdrive = [
      { binding: "HYPERDRIVE", id: "REPLACE_WITH_PRODUCTION_RUNTIME_HYPERDRIVE_ID" },
      { binding: "HYPERDRIVE_JOBS", id: "REPLACE_WITH_PRODUCTION_JOBS_HYPERDRIVE_ID" },
    ];
    expect(checkProductionConfig(config)).toEqual([
      "HYPERDRIVE needs a real 32-character Hyperdrive ID (found REPLACE_WITH_PRODUCTION_RUNTIME_HYPERDRIVE_ID)",
      "HYPERDRIVE_JOBS needs a real 32-character Hyperdrive ID (found REPLACE_WITH_PRODUCTION_JOBS_HYPERDRIVE_ID)",
      "production config still contains REPLACE_WITH placeholders",
    ]);
  });

  it("passes once real, distinct production Hyperdrive IDs are configured", () => {
    expect(checkProductionConfig(readyConfig())).toEqual([]);
  });

  it("rejects staging resources, keys and origins", () => {
    const config = readyConfig();
    config.env.production.hyperdrive[0].id = STAGING_RUNTIME_ID;
    config.env.production.r2_buckets = [{ binding: "UPLOADS", bucket_name: "medveris-staging-uploads" }];
    config.env.production.vars.AUDIT_SIGNING_KEY_ID = "staging-key-1";
    config.env.production.vars.APP_ORIGIN = "https://medveris-staging.aidomexgroupltd.workers.dev";
    expect(checkProductionConfig(config)).toEqual(expect.arrayContaining([
      "HYPERDRIVE must not reuse a staging Hyperdrive config",
      `UPLOADS must bind ${PRODUCTION.bucket}`,
      "AUDIT_SIGNING_KEY_ID must be a production key id (production-key-<n>)",
      `APP_ORIGIN must be ${PRODUCTION.origin}`,
      "production config references a staging, local or synthetic resource",
    ]));
  });

  it("rejects synthetic terminology, enabled external writes and inline secrets", () => {
    const config = readyConfig();
    Object.assign(config.env.production.vars, {
      TERMINOLOGY_MODE: "synthetic",
      FHIR_EXTERNAL_WRITES_ENABLED: "false",
      FHIR_BULK_EXPORT_ENABLED: "false",
      FEATURE_PAYMENTS: "true",
      DEV_SHOW_TOTP_SECRETS: "true",
      SESSION_SECRET: "inline-value",
    });
    const problems = checkProductionConfig(config);
    expect(problems).toEqual(expect.arrayContaining([
      "TERMINOLOGY_MODE must be unavailable, local-reference, or production (with a provider URL)",
      "FHIR_EXTERNAL_WRITES_ENABLED must be true",
      "FHIR_BULK_EXPORT_ENABLED must be true",
      "DEV_SHOW_TOTP_SECRETS must be false",
      "SESSION_SECRET looks like a secret and must not be a plaintext var",
      "production config references a staging, local or synthetic resource",
    ]));
    expect(problems.join("\n")).not.toContain("inline-value");
  });

  it("accepts local-reference terminology in production (in-app local reference catalogue)", () => {
    const config = readyConfig();
    config.env.production.vars.TERMINOLOGY_MODE = "local-reference";
    expect(checkProductionConfig(config)).toEqual([]);
    // local-reference must not be treated as a licensed external provider: it must not require
    // TERMINOLOGY_PROVIDER_URL, and the config must not reference a staging/synthetic resource.
    config.env.production.vars.TERMINOLOGY_PROVIDER_URL = "https://example.invalid/terminology";
    expect(checkProductionConfig(config)).toEqual([]);
  });

  it("declares the enhancement switches and refuses authorization enforcement", () => {
    const config = readyConfig();
    delete config.env.production.vars.FEATURE_UNIVERSAL_BILLING;
    Object.assign(config.env.production.vars, { FEATURE_SIX_AREA_NAVIGATION: "yes", AUTHZ_ENFORCEMENT: "enforce" });
    expect(checkProductionConfig(config)).toEqual(expect.arrayContaining([
      "FEATURE_UNIVERSAL_BILLING must be declared true or false",
      "FEATURE_SIX_AREA_NAVIGATION must be declared true or false",
      "AUTHZ_ENFORCEMENT must be off or shadow in production until a recorded cut-over",
    ]));
    config.env.production.vars.AUTHZ_ENFORCEMENT = "shadow";
    expect(checkProductionConfig(config).join("\n")).not.toContain("AUTHZ_ENFORCEMENT");
  });

  it("uses LivePay as the only production payment provider", () => {
    const config = readyConfig();
    expect(checkProductionConfig(config)).toEqual([]);
    expect(requiredProductionSecrets(config.env.production)).not.toContain("YO_API_PASSWORD");

    const yoMode = readyConfig();
    yoMode.env.production.vars.YO_MODE = "production";
    expect(checkProductionConfig(yoMode)).toContain("PAYMENT_PROVIDER=livepay requires YO_MODE=disabled");

    const missingKey = readyConfig();
    missingKey.env.production.secrets.required = missingKey.env.production.secrets.required.filter((name: string) => name !== "LIVEPAY_API_KEY");
    expect(checkProductionConfig(missingKey)).toContain("PAYMENT_PROVIDER=livepay requires the LIVEPAY_API_KEY secret to be declared");

    const missingWebhook = readyConfig();
    missingWebhook.env.production.secrets.required = missingWebhook.env.production.secrets.required.filter((name: string) => name !== "LIVEPAY_WEBHOOK_SECRET");
    expect(checkProductionConfig(missingWebhook)).toContain("PAYMENT_PROVIDER=livepay requires the LIVEPAY_WEBHOOK_SECRET secret to be declared");
  });

  it("enables DICOMweb only with an HTTPS endpoint, credentials and declared secrets", () => {
    const config = readyConfig();
    Object.assign(config.env.production.vars, {
      FEATURE_DICOMWEB: "true",
      DICOMWEB_TRANSPORT: "url",
      DICOMWEB_BASE_URL: "http://pacs.medveris.online/dicom-web",
      DICOMWEB_AUTH: "none",
    });
    expect(checkProductionConfig(config)).toEqual(expect.arrayContaining([
      "DICOMWEB_TRANSPORT=url requires DICOMWEB_BASE_URL with an HTTPS DICOMweb root",
      "FEATURE_DICOMWEB=true requires DICOMWEB_AUTH=basic or bearer in production",
      "FEATURE_DICOMWEB=true requires the DICOMWEB_USERNAME secret to be declared",
      "FEATURE_DICOMWEB=true requires the DICOMWEB_PASSWORD secret to be declared",
    ]));
    expect(requiredProductionSecrets(config.env.production)).toEqual(expect.arrayContaining(["DICOMWEB_USERNAME", "DICOMWEB_PASSWORD"]));

    Object.assign(config.env.production.vars, { DICOMWEB_BASE_URL: "https://pacs.medveris.online/dicom-web", DICOMWEB_AUTH: "basic" });
    config.env.production.secrets.required.push("DICOMWEB_USERNAME", "DICOMWEB_PASSWORD");
    expect(checkProductionConfig(config).filter((problem: string) => /DICOMWEB|DICOMweb/.test(problem))).toEqual([]);

    Object.assign(config.env.production.vars, { DICOMWEB_AUTH: "bearer" });
    config.env.production.secrets.required = config.env.production.secrets.required.filter((name: string) => !name.startsWith("DICOMWEB_"));
    config.env.production.secrets.required.push("DICOMWEB_BEARER_TOKEN");
    expect(checkProductionConfig(config).filter((problem: string) => /DICOMWEB|DICOMweb/.test(problem))).toEqual([]);
  });

  it("rejects vpc transport in production because there is no PACS binding", () => {
    const config = readyConfig();
    Object.assign(config.env.production.vars, {
      FEATURE_DICOMWEB: "true",
      DICOMWEB_TRANSPORT: "vpc",
      DICOMWEB_BASE_URL: "http://medveris-pacs/dicom-web",
      DICOMWEB_AUTH: "basic",
    });
    config.env.production.secrets.required.push("DICOMWEB_USERNAME", "DICOMWEB_PASSWORD");
    expect(checkProductionConfig(config)).toContain("DICOMWEB_TRANSPORT=vpc requires a PACS VPC service binding (vpc_services.PACS)");
  });

  it("enables AI only with an HTTPS Ollama endpoint, a declared AI_TOKEN secret, a non-empty AI_MODEL and no sandbox mode", () => {
    const base = readyConfig();

    // Case 1: bad URL, empty model and sandbox.
    const case1 = {
      ...base,
      env: {
        ...base.env,
        production: {
          ...base.env.production,
          vars: { ...base.env.production.vars, FEATURE_AI: "true", AI_BASE_URL: "http://localhost:11434", AI_MODEL: "", AI_MODE: "sandbox" },
          secrets: { required: ["SESSION_SECRET", "AUDIT_SIGNING_KEY", "MFA_ENCRYPTION_KEY", "RESEND_API_KEY"] },
        },
      },
    };
    expect(checkProductionConfig(case1)).toEqual(expect.arrayContaining([
      "FEATURE_AI=true requires AI_BASE_URL with an HTTPS Ollama endpoint",
      "FEATURE_AI=true requires a non-empty AI_MODEL model identifier",
      "FEATURE_AI=true must not use AI_MODE=sandbox in production",
    ]));

    // Case 2: correct URL and model, but no AI_TOKEN and still sandbox.
    const case2 = {
      ...base,
      env: {
        ...base.env,
        production: {
          ...base.env.production,
          vars: { ...base.env.production.vars, FEATURE_AI: "true", AI_BASE_URL: "https://ollama.medveris.online", AI_MODEL: "medveris-clinical", AI_MODE: "sandbox" },
          secrets: { required: ["SESSION_SECRET", "AUDIT_SIGNING_KEY", "MFA_ENCRYPTION_KEY", "RESEND_API_KEY"] },
        },
      },
    };
    expect(checkProductionConfig(case2).filter((problem) => /AI|OLLAMA|Ollama/.test(problem))).toEqual([
      "FEATURE_AI=true requires the AI_TOKEN secret to be declared",
      "FEATURE_AI=true must not use AI_MODE=sandbox in production",
    ]);
    expect(requiredProductionSecrets(case2.env.production)).toContain("AI_TOKEN");

    // Case 3: token declared, still sandbox.
    const case3 = {
      ...base,
      env: {
        ...base.env,
        production: {
          ...base.env.production,
          vars: { ...base.env.production.vars, FEATURE_AI: "true", AI_BASE_URL: "https://ollama.medveris.online", AI_MODEL: "medveris-clinical", AI_MODE: "sandbox" },
          secrets: { required: ["SESSION_SECRET", "AUDIT_SIGNING_KEY", "MFA_ENCRYPTION_KEY", "RESEND_API_KEY", "AI_TOKEN"] },
        },
      },
    };
    expect(checkProductionConfig(case3).filter((problem) => /AI/.test(problem))).toEqual([
      "FEATURE_AI=true requires the OLLAMA_USERNAME secret to be declared",
      "FEATURE_AI=true requires the OLLAMA_PASSWORD secret to be declared",
      "FEATURE_AI=true must not use AI_MODE=sandbox in production",
    ]);
    expect(requiredProductionSecrets(case3.env.production)).toContain("AI_TOKEN");
    expect(requiredProductionSecrets(case3.env.production)).toContain("OLLAMA_USERNAME");
    expect(requiredProductionSecrets(case3.env.production)).toContain("OLLAMA_PASSWORD");

    // Case 4: credentials must not be embedded in AI_BASE_URL.
    const case4 = {
      ...base,
      env: {
        ...base.env,
        production: {
          ...base.env.production,
          vars: { ...base.env.production.vars, FEATURE_AI: "true", AI_BASE_URL: "https://user:pass@ollama.medveris.online", AI_MODEL: "medveris-clinical", AI_MODE: "live" },
          secrets: { required: ["SESSION_SECRET", "AUDIT_SIGNING_KEY", "MFA_ENCRYPTION_KEY", "RESEND_API_KEY", "AI_TOKEN"] },
        },
      },
    };
    expect(checkProductionConfig(case4)).toContain("AI_BASE_URL must not embed credentials; use OLLAMA_USERNAME and OLLAMA_PASSWORD");
  });

  it("requires every secret, the cron and version metadata to be declared", () => {
    const config = readyConfig();
    config.env.production.secrets.required = ["SESSION_SECRET"];
    delete config.env.production.triggers;
    delete config.env.production.version_metadata;
    expect(checkProductionConfig(config)).toEqual(expect.arrayContaining([
      "AUDIT_SIGNING_KEY must be listed in env.production.secrets.required",
      "RESEND_API_KEY must be listed in env.production.secrets.required",
      "production cron trigger is missing",
      "env.production.version_metadata must bind CF_VERSION_METADATA",
    ]));
  });

  it("only allows routes that are custom domains of medveris.online", () => {
    const config = readyConfig();
    config.env.production.routes = [{ pattern: "medveris.online/*", zone_name: "medveris.online" }];
    expect(checkProductionConfig(config)).toContain("production routes must be custom domains for medveris.online or www.medveris.online");
    config.env.production.routes = [{ pattern: "medveris.online", custom_domain: true }];
    expect(checkProductionConfig(config)).toEqual([]);
  });
});

describe("production Hyperdrive rules", () => {
  it("accepts caching-disabled verify-full configs for the intended roles", () => {
    expect([
      ...checkProductionHyperdrive("HYPERDRIVE", remote(PRODUCTION.runtimeRole)),
      ...checkProductionHyperdrive("HYPERDRIVE_JOBS", remote(PRODUCTION.jobsRole, { id: JOBS_ID, name: "medveris-production-jobs" })),
    ]).toEqual([]);
  });

  it("rejects caching, weak TLS, wrong roles and databases", () => {
    const weak = remote(PRODUCTION.runtimeRole, { caching: { disabled: false }, mtls: { sslmode: "require" } });
    weak.origin.database = "medveris_staging";
    expect(checkProductionHyperdrive("HYPERDRIVE", weak)).toEqual([
      "HYPERDRIVE: query caching must be disabled",
      `HYPERDRIVE: origin database must be ${PRODUCTION.database}`,
      "HYPERDRIVE: TLS must verify the server certificate (sslmode verify-ca or verify-full)",
      "HYPERDRIVE: Hyperdrive config references staging",
    ]);
    expect(checkProductionHyperdrive("HYPERDRIVE_JOBS", remote(PRODUCTION.runtimeRole))).toContain("HYPERDRIVE_JOBS: origin user must be medveris_jobs");
    expect(checkProductionHyperdrive("HYPERDRIVE", null)).toEqual(["HYPERDRIVE: Hyperdrive config could not be read"]);
  });

  it("requires a production database server separate from staging", () => {
    const production = { runtime: remote(PRODUCTION.runtimeRole), jobs: remote(PRODUCTION.jobsRole) };
    const staging = [{ origin: { host: "db.production.example.net", port: 5432, database: "medveris_staging" } }];
    expect(checkProductionIsolation(production, staging)).toEqual([
      "production Hyperdrive targets the staging PostgreSQL server db.production.example.net:5432; production needs its own server",
    ]);
    expect(checkProductionIsolation(production, [{ origin: { host: "other.example.net", port: 5432 } }])).toEqual([]);
    const split = { runtime: remote(PRODUCTION.runtimeRole), jobs: remote(PRODUCTION.jobsRole) };
    split.jobs.origin.host = "elsewhere.example.net";
    expect(checkProductionIsolation(split, [])).toContain("HYPERDRIVE and HYPERDRIVE_JOBS must target the same production host, port and database");
  });
});

describe("production domain rules", () => {
  it("verifies on workers.dev until the domain is attached and declared", () => {
    expect(checkDomainState({ declared: [], attached: [], workersDev: true })).toEqual([]);
    expect(verificationOrigin({ declared: [], attached: [] })).toBe(PRODUCTION.workersDevOrigin);
    expect(verificationOrigin({ declared: ["medveris.online"], attached: ["medveris.online"] })).toBe(PRODUCTION.origin);
  });

  it("refuses a declared domain that was not attached through the verified domain step", () => {
    expect(checkDomainState({ declared: ["medveris.online"], attached: [], workersDev: true }))
      .toEqual(["medveris.online is declared in wrangler.jsonc but not attached; run npm run domain:production after verification"]);
  });

  it("requires attached domains to be declared so releases keep them", () => {
    expect(checkDomainState({ declared: [], attached: ["medveris.online"], workersDev: true }))
      .toEqual(["medveris.online is attached but not declared in env.production.routes as a custom domain"]);
  });

  it("refuses to disable workers.dev before a domain serves production", () => {
    expect(checkDomainState({ declared: [], attached: [], workersDev: false }))
      .toEqual(["workers_dev may only be disabled after medveris.online is attached and declared"]);
  });
});

describe("production migration and recovery rules", () => {
  const files = [{ version: "001_a.sql", body: "select 1" }, { version: "002_b.sql", body: "select 2" }];

  it("passes only when every migration is applied and nothing unknown is recorded", () => {
    expect(checkMigrationState({ files, applied: ["001_a.sql", "002_b.sql"] })).toEqual([]);
    expect(checkMigrationState({ files, applied: ["001_a.sql"] }))
      .toEqual(["1 migration(s) not applied to production: 002_b.sql; apply them with the reviewed migration procedure first"]);
    expect(checkMigrationState({ files, applied: ["001_a.sql", "002_b.sql", "003_c.sql"] }))
      .toEqual(["production has migrations this release does not contain: 003_c.sql"]);
    expect(checkMigrationState({ files, applied: null })).toEqual(["production migration state could not be read"]);
  });

  it("fingerprints the migration set", () => {
    expect(migrationSetDigest(files)).toMatch(/^[0-9a-f]{64}$/);
    expect(migrationSetDigest(files)).not.toBe(migrationSetDigest([files[0]!]));
  });

  it("requires a recent recorded restore drill with point-in-time recovery", () => {
    const now = new Date("2026-10-28T00:00:00Z");
    const inventory = [{
      stanza: { name: PRODUCTION.expectedBackupStanza },
      backup: [{ label: "20261001-000000F", type: "full" }, { label: "20261002-000000I", type: "incr" }],
    }];
    const good = {
      provider: PRODUCTION.expectedBackupProvider,
      targetDatabase: PRODUCTION.database,
      pointInTimeRecovery: true,
      encryptedBackups: true,
      restoreDrillAt: "2026-10-01T00:00:00Z",
      restoreDrillBy: "ops",
      backupLabel: "20261001-000000F",
    };
    expect(checkBackupAttestation(good, now, inventory)).toEqual([]);
    expect(checkBackupAttestation(null, now, inventory)).toEqual([
      "no backup and restore verification is recorded in ~/.config/medveris/production/backup-verification.json",
    ]);
    expect(checkBackupAttestation({ ...good, pointInTimeRecovery: false, restoreDrillAt: "2026-01-01T00:00:00Z" }, now, inventory)).toEqual([
      "point-in-time recovery must be enabled on the production database",
      "the last restore drill is older than 90 days",
    ]);
  });

  it("requires the backup attestation to name the expected production provider and target database", () => {
    const now = new Date("2026-11-20T00:00:00Z");
    const inventory = [{
      stanza: { name: PRODUCTION.expectedBackupStanza },
      backup: [{ label: "20261119-000000F", type: "full" }],
    }];
    const good = {
      provider: PRODUCTION.expectedBackupProvider,
      targetDatabase: PRODUCTION.database,
      pointInTimeRecovery: true,
      encryptedBackups: true,
      restoreDrillAt: "2026-11-19T00:00:00Z",
      restoreDrillBy: "ops",
      backupLabel: "20261119-000000F",
    };
    expect(checkBackupAttestation(good, now, inventory)).toEqual([]);
    expect(checkBackupAttestation({ ...good, provider: "Aiven (medverispro)" }, now, inventory)).toEqual([
      `backup verification provider must be ${PRODUCTION.expectedBackupProvider}`,
    ]);
    expect(checkBackupAttestation({ ...good, targetDatabase: "medveris_staging" }, now, inventory)).toEqual([
      `backup verification must name the target database ${PRODUCTION.database}`,
    ]);
  });

  it("requires the attested full backup label to match the real pgBackRest inventory", () => {
    const now = new Date("2026-11-23T00:00:00Z");
    const inventory = [{
      stanza: { name: PRODUCTION.expectedBackupStanza },
      backup: [{ label: "20261120-000000F", type: "full" }, { label: "20261122-000000F", type: "full" }],
    }];
    const good = {
      provider: PRODUCTION.expectedBackupProvider,
      targetDatabase: PRODUCTION.database,
      pointInTimeRecovery: true,
      encryptedBackups: true,
      restoreDrillAt: "2026-11-22T00:00:00Z",
      restoreDrillBy: "ops",
      backupLabel: "20261120-000000F",
    };
    expect(checkBackupAttestation(good, now, inventory)).toEqual([
      "backup verification must name the latest pgBackRest full backup 20261122-000000F, found 20261120-000000F",
    ]);
    expect(checkBackupAttestation({ ...good, backupLabel: "20261123-000000F" }, now, inventory)).toEqual([
      "backup verification names full backup 20261123-000000F that is absent from the pgBackRest inventory",
    ]);
    expect(checkBackupAttestation({ ...good, backupLabel: "" }, now, inventory)).toEqual([
      "backup verification must name the pgBackRest full backup label that was restored",
    ]);
    expect(checkBackupAttestation({ ...good, backupLabel: "20261122-000000F" }, now, null)).toEqual([
      "pgBackRest inventory is missing; supply the production stanza inventory captured with `pgbackrest info --output=json`",
    ]);
  });
  it("reads the stanza from real `pgbackrest info --output=json` output (synthetic values)", () => {
    const now = new Date("2026-12-06T00:00:00Z");
    const t = (iso: string) => Math.floor(Date.parse(iso) / 1000);
    const backup = (label: string, type: string, start: string, prior: string | null = null) => ({
      archive: { start: "000000010000000000000010", stop: "000000010000000000000011" },
      backrest: { format: 5, version: "2.54.0" },
      database: { id: 1, "repo-key": 1 },
      error: false,
      info: { delta: 1000, repository: { delta: 100, size: 100 }, size: 1000 },
      label,
      lsn: { start: "0/10000028", stop: "0/11000100" },
      prior,
      reference: prior ? [prior] : null,
      timestamp: { start: t(start), stop: t(start) + 4 },
      type,
    });
    const realShape = (name: string) => [{
      archive: [{ database: { id: 1, "repo-key": 1 }, id: "18-1", max: "000000010000000000000020", min: "000000010000000000000001" }],
      backup: [
        backup("20261129-033001F", "full", "2026-11-29T03:30:01Z"),
        backup("20261129-033001F_20261205-023001D", "diff", "2026-12-05T02:30:01Z", "20261129-033001F"),
        backup("20261205-140212F", "full", "2026-12-05T14:02:12Z"),
      ],
      cipher: "aes-256-cbc",
      db: [{ id: 1, "repo-key": 1, "system-id": 7400000000000001, version: "18" }],
      name,
      repo: [{ cipher: "aes-256-cbc", key: 1, status: { code: 0, message: "ok" } }],
      status: { code: 0, lock: { backup: { held: false } }, message: "ok" },
    }];
    const good = {
      provider: PRODUCTION.expectedBackupProvider,
      targetDatabase: PRODUCTION.database,
      pointInTimeRecovery: true,
      encryptedBackups: true,
      restoreDrillAt: "2026-12-05T15:00:00Z",
      restoreDrillBy: "ops",
      backupLabel: "20261205-140212F",
    };
    expect(checkBackupAttestation(good, now, realShape(PRODUCTION.expectedBackupStanza))).toEqual([]);
    // Strictness is unchanged: the newest full must be named, and only the production stanza is accepted.
    expect(checkBackupAttestation({ ...good, backupLabel: "20261129-033001F" }, now, realShape(PRODUCTION.expectedBackupStanza))).toEqual([
      "backup verification must name the latest pgBackRest full backup 20261205-140212F, found 20261129-033001F",
    ]);
    expect(checkBackupAttestation(good, now, realShape("medveris-staging"))).toEqual([
      `pgBackRest inventory must contain only the ${PRODUCTION.expectedBackupStanza} stanza`,
    ]);
    expect(checkBackupAttestation(good, now, [...realShape(PRODUCTION.expectedBackupStanza), ...realShape("other")])).toEqual([
      `pgBackRest inventory must contain only the ${PRODUCTION.expectedBackupStanza} stanza`,
    ]);
    expect(checkBackupAttestation(good, now, [{ ...realShape(PRODUCTION.expectedBackupStanza)[0], stanza: { name: "other" } }])).toEqual([
      `pgBackRest inventory must contain only the ${PRODUCTION.expectedBackupStanza} stanza`,
    ]);
    expect(checkBackupAttestation(good, now, [{ ...realShape(PRODUCTION.expectedBackupStanza)[0], name: undefined }])).toEqual([
      `pgBackRest inventory must contain only the ${PRODUCTION.expectedBackupStanza} stanza`,
    ]);
  });
});

describe("production smoke rules", () => {
  const ok = {
    config: { status: 200, body: JSON.stringify({ appEnv: "production", terminology: { mode: "local-reference", synthetic: false, available: true }, features: { lab: false } }) },
    me: { status: 401, body: JSON.stringify({ error: { code: "unauthenticated", correlationId: "x" } }) },
    missing: { status: 404, body: JSON.stringify({ error: { code: "not_found", correlationId: "y" } }) },
  };

  it("passes a production deployment that reports its limits truthfully", () => {
    expect(checkSmokeResponses(ok)).toBeNull();
  });

  it("accepts integrations the production config explicitly enables but not undeclared ones", () => {
    expect(expectedAvailableIntegrations({ vars: { FEATURE_PAYMENTS: "true", FEATURE_LAB: "false" } })).toEqual(["payments"]);
    const payments = { ...ok, config: { status: 200, body: JSON.stringify({ appEnv: "production", terminology: { synthetic: false }, features: { payments: true, lab: true } }) } };
    expect(checkSmokeResponses({ ...payments, expectedFeatures: ["payments"] })).toBe("integration lab reports available");
    expect(checkSmokeResponses({ ...payments, expectedFeatures: ["payments", "lab"] })).toBeNull();
  });

  it("detects staging, synthetic terminology, open protected routes and leaky errors", () => {
    expect(checkSmokeResponses({ ...ok, config: { status: 200, body: JSON.stringify({ appEnv: "staging", terminology: { synthetic: false }, features: {} }) } }))
      .toBe("public config reports appEnv=staging");
    expect(checkSmokeResponses({ ...ok, config: { status: 200, body: JSON.stringify({ appEnv: "production", terminology: { synthetic: true }, features: {} }) } }))
      .toBe("synthetic terminology is active");
    expect(checkSmokeResponses({ ...ok, config: { status: 200, body: JSON.stringify({ appEnv: "production", terminology: { synthetic: false }, features: { lab: true } }) } }))
      .toBe("integration lab reports available");
    expect(checkSmokeResponses({ ...ok, me: { status: 200, body: "{}" } })).toBe("protected route /api/v1/me answered 200 without a session");
    expect(checkSmokeResponses({ ...ok, missing: { status: 500, body: "Error: at handler (worker.js:1)" } }))
      .toBe("unknown API route answered 500 instead of a JSON 404");
    expect(checkSmokeResponses({ ...ok, config: { status: 200, body: JSON.stringify({ appEnv: "production", terminology: { mode: "unavailable", synthetic: false, available: false }, features: {} }) } }))
      .toBe("the terminology service is not available in production");
  });
});

describe("production gate telehealth rules", () => {
  it("ships live telehealth on the self-hosted Jitsi server with the signing secret declared, never in vars", () => {
    const production = repoConfig().env.production;
    expect(production.vars).toMatchObject({ FEATURE_TELEMEDICINE: "true", TELEMEDICINE_MODE: "live", JITSI_BASE_URL: "https://meet.medveris.online", JITSI_APP_ID: "medveris-production" });
    expect(production.vars).not.toHaveProperty("JITSI_APP_SECRET");
    expect(production.secrets.required).toContain("JITSI_APP_SECRET");
    expect(requiredProductionSecrets(production)).toContain("JITSI_APP_SECRET");
    expect(checkProductionConfig(repoConfig()).filter((problem) => /TELEMEDICINE|JITSI/.test(problem))).toEqual([]);
  });

  it("refuses the public sandbox server and requires the declared signing secret for live", () => {
    const sandbox = readyConfig();
    Object.assign(sandbox.env.production.vars, { FEATURE_TELEMEDICINE: "true", TELEMEDICINE_MODE: "sandbox" });
    expect(checkProductionConfig(sandbox)).toContain("TELEMEDICINE_MODE=sandbox uses public meet.jit.si rooms and is not allowed here; use live with a self-hosted Jitsi server");
    const live = readyConfig();
    Object.assign(live.env.production.vars, { FEATURE_TELEMEDICINE: "true", TELEMEDICINE_MODE: "live", JITSI_BASE_URL: "https://meet.example.org", JITSI_APP_ID: "medveris-production" });
    live.env.production.secrets.required = live.env.production.secrets.required.filter((name: string) => name !== "JITSI_APP_SECRET");
    expect(requiredProductionSecrets(live.env.production)).toContain("JITSI_APP_SECRET");
    expect(checkProductionConfig(live)).toContain("FEATURE_TELEMEDICINE=true requires the JITSI_APP_SECRET secret to be declared");
  });
});

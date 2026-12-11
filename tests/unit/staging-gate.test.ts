import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  EXPECTED,
  checkHyperdrivePair,
  checkHyperdriveRemote,
  checkStagingVpcService,
  checkResendKey,
  checkSecretValues,
  checkStagingConfig,
  parseEnvFile,
  parseJsonOutput,
  parseWranglerConfig,
  planSecretUpload,
  requiredSecrets,
  blueVersion,
  rollbackTarget,
  uploadedVersionId,
  versionOverrideHeader,
  webShellEntry,
} from "../../scripts/staging-gate.mjs";

const RUNTIME_ID = "0123456789abcdef0123456789abcdef";
const JOBS_ID = "fedcba9876543210fedcba9876543210";

function repoConfig(): any {
  return parseWranglerConfig(readFileSync("wrangler.jsonc", "utf8"));
}

function readyConfig(): any {
  const config = repoConfig();
  config.env.staging.hyperdrive = [
    { binding: "HYPERDRIVE", id: RUNTIME_ID },
    { binding: "HYPERDRIVE_JOBS", id: JOBS_ID },
  ];
  return config;
}

function remote(user: string, overrides: Record<string, unknown> = {}): any {
  return {
    id: RUNTIME_ID,
    name: "medveris-staging-runtime",
    origin: { host: `${EXPECTED.aivenService}-staging${EXPECTED.aivenHostSuffix}`, port: 5432, database: EXPECTED.database, scheme: "postgresql", user },
    caching: { disabled: true },
    mtls: { sslmode: "verify-full", ca_certificate_id: EXPECTED.aivenCaCertificateId },
    ...overrides,
  };
}

const strongSecrets = new Map([
  ["SESSION_SECRET", "s".repeat(20) + "-staging-session-value"],
  ["AUDIT_SIGNING_KEY", "a".repeat(20) + "-staging-audit-value"],
  ["MFA_ENCRYPTION_KEY", "m".repeat(20) + "-staging-mfa-value"],
]);

describe("staging gate configuration rules", () => {
  it("passes the committed staging configuration", () => {
    expect(checkStagingConfig(repoConfig())).toEqual([]);
    expect(checkStagingConfig(readyConfig())).toEqual([]);
  });

  it("blocks placeholder Hyperdrive IDs", () => {
    const config = repoConfig();
    config.env.staging.hyperdrive = [
      { binding: "HYPERDRIVE", id: "REPLACE_WITH_STAGING_RUNTIME_HYPERDRIVE_ID" },
      { binding: "HYPERDRIVE_JOBS", id: "REPLACE_WITH_STAGING_JOBS_HYPERDRIVE_ID" },
    ];
    expect(checkStagingConfig(config)).toEqual([
      "HYPERDRIVE needs a real 32-character Hyperdrive ID (found REPLACE_WITH_STAGING_RUNTIME_HYPERDRIVE_ID)",
      "HYPERDRIVE_JOBS needs a real 32-character Hyperdrive ID (found REPLACE_WITH_STAGING_JOBS_HYPERDRIVE_ID)",
      "staging config still contains REPLACE_WITH placeholders",
    ]);
  });

  it("rejects a shared or local-only Hyperdrive config", () => {
    const shared = readyConfig();
    shared.env.staging.hyperdrive[1].id = RUNTIME_ID;
    expect(checkStagingConfig(shared)).toContain("HYPERDRIVE and HYPERDRIVE_JOBS must be different configs (different roles)");
    const local = readyConfig();
    local.env.staging.hyperdrive[0].id = "local-only";
    expect(checkStagingConfig(local).join("\n")).toMatch(/local-only/);
  });

  it("rejects unsafe staging values and secrets in vars", () => {
    const config = readyConfig();
    Object.assign(config.env.staging.vars, {
      DEV_SHOW_TOTP_SECRETS: "true",
      FHIR_EXTERNAL_WRITES_ENABLED: "true",
      TERMINOLOGY_MODE: "production",
      SESSION_SECRET: "inline",
      RESEND_API_KEY: "inline",
    });
    const problems = checkStagingConfig(config);
    expect(problems).toEqual(expect.arrayContaining([
      "DEV_SHOW_TOTP_SECRETS must be false",
      "FHIR_EXTERNAL_WRITES_ENABLED must be false",
      "TERMINOLOGY_MODE must be synthetic",
      "SESSION_SECRET looks like a secret and must not be a plaintext var",
      "RESEND_API_KEY looks like a secret and must not be a plaintext var",
      "staging config references a production resource or value",
    ]));
    expect(problems.join("\n")).not.toContain("inline");
  });

  it("rejects other buckets, routes and missing secret declarations", () => {
    const config = readyConfig();
    config.env.staging.r2_buckets = [{ binding: "UPLOADS", bucket_name: "joblite-media" }];
    config.env.staging.routes = [{ pattern: "medveris.example/*", zone_name: "medveris.example" }];
    config.env.staging.secrets.required = ["SESSION_SECRET"];
    const problems = checkStagingConfig(config);
    expect(problems).toEqual(expect.arrayContaining([
      `UPLOADS must bind ${EXPECTED.bucket}`,
      "R2 binding UPLOADS must use a medveris-staging bucket",
      "env.staging must not declare routes; staging is served only from workers.dev",
      "AUDIT_SIGNING_KEY must be listed in env.staging.secrets.required",
      "MFA_ENCRYPTION_KEY must be listed in env.staging.secrets.required",
    ]));
  });
});

describe("staging gate Kamatera (Workers VPC) rules", () => {
  const vpcRemote = (user: string, serviceId: string = EXPECTED.kamateraVpcServiceId, extra: Record<string, unknown> = {}) => ({
    id: "a".repeat(32),
    name: "medveris-staging-kamatera",
    origin: { database: EXPECTED.database, scheme: "postgresql", user, service_id: serviceId },
    caching: { disabled: true },
    mtls: {},
    ...extra,
  });
  const vpcService = (extra: Record<string, unknown> = {}) => ({
    service_id: EXPECTED.kamateraVpcServiceId,
    type: "tcp",
    name: "medveris-pg18-staging",
    tcp_port: 5433,
    app_protocol: "postgresql",
    host: { ipv4: "127.0.0.1", ipv6: null, hostname: null, network: { tunnel_id: "e48e45dd-af49-4180-92c8-87b18927821e" } },
    tls_settings: { certificate_authority: EXPECTED.kamateraCaCertificateId, cert_verification_mode: "verify_full" },
    ...extra,
  });

  it("accepts both bindings on the dedicated staging VPC service, with no Aiven TLS requirement", () => {
    const runtime = vpcRemote(EXPECTED.runtimeRole);
    const jobs = vpcRemote(EXPECTED.jobsRole);
    expect([...checkHyperdriveRemote("HYPERDRIVE", runtime), ...checkHyperdriveRemote("HYPERDRIVE_JOBS", jobs), ...checkHyperdrivePair(runtime, jobs)])
      .toEqual([]);
    expect(checkStagingVpcService(vpcService())).toEqual([]);
  });

  it("never accepts the production VPC service, another service, a host, or the wrong database or role", () => {
    expect(checkHyperdriveRemote("HYPERDRIVE", vpcRemote(EXPECTED.runtimeRole, EXPECTED.productionVpcServiceId)))
      .toEqual(["HYPERDRIVE: Hyperdrive must not use the production Workers VPC service"]);
    expect(checkHyperdriveRemote("HYPERDRIVE", vpcRemote(EXPECTED.runtimeRole, "01a1d809-cef2-7e03-b9bb-9794aa4d0a33")))
      .toEqual([`HYPERDRIVE: Workers VPC origin must be the staging service ${EXPECTED.kamateraVpcServiceId}`]);
    const withHost = vpcRemote(EXPECTED.runtimeRole);
    (withHost.origin as Record<string, unknown>).host = "127.0.0.1";
    expect(checkHyperdriveRemote("HYPERDRIVE", withHost)).toEqual(["HYPERDRIVE: a Workers VPC origin must not also set a host"]);
    const prodDb = vpcRemote(EXPECTED.runtimeRole);
    (prodDb.origin as Record<string, unknown>).database = "medveris-prod";
    expect(checkHyperdriveRemote("HYPERDRIVE", prodDb)).toEqual(["HYPERDRIVE: origin database must be medveris_staging"]);
    expect(checkHyperdriveRemote("HYPERDRIVE", vpcRemote("medveris_app"))).toEqual(["HYPERDRIVE: origin user must be medveris_runtime"]);
    expect(checkHyperdriveRemote("HYPERDRIVE", vpcRemote(EXPECTED.runtimeRole, EXPECTED.kamateraVpcServiceId, { name: "medveris-kamatera-prod" })))
      .toEqual(["HYPERDRIVE: Hyperdrive config references production"]);
    expect(checkHyperdrivePair(vpcRemote(EXPECTED.runtimeRole), vpcRemote(EXPECTED.jobsRole, EXPECTED.productionVpcServiceId)))
      .toEqual(["HYPERDRIVE and HYPERDRIVE_JOBS must target the same staging database host, port and database"]);
  });

  it("requires the VPC service to reach only loopback 127.0.0.1:5433 over TCP PostgreSQL", () => {
    expect(checkStagingVpcService(vpcService({ tcp_port: 5432 })))
      .toEqual(["Workers VPC service must target the staging cluster port 5433"]);
    expect(checkStagingVpcService(vpcService({ service_id: EXPECTED.productionVpcServiceId, name: "medveris-pg18" })))
      .toEqual(["Workers VPC service is the production service"]);
    expect(checkStagingVpcService(vpcService({ host: { ipv4: "10.0.0.5", ipv6: null, hostname: null } })))
      .toEqual(["Workers VPC service must target loopback 127.0.0.1 on the VM"]);
    expect(checkStagingVpcService(vpcService({ type: "http", app_protocol: null })))
      .toEqual(["Workers VPC service must be a TCP PostgreSQL service"]);
    expect(checkStagingVpcService(vpcService({ name: "medveris-pg18-production" })))
      .toEqual(["Workers VPC service name references production"]);
    expect(checkStagingVpcService(null)).toEqual(["the staging Workers VPC service could not be read"]);
  });

  it("fails unless the route verifies the origin certificate with verify_full against the staging CA", () => {
    expect(EXPECTED.kamateraCertVerificationMode).toBe("verify_full");
    expect(checkStagingVpcService(vpcService({ tls_settings: { cert_verification_mode: "disabled" } }))).toEqual([
      "Workers VPC service must verify the origin certificate with verify_full (found disabled)",
      `Workers VPC service must trust only the MedVeris Staging PostgreSQL CA ${EXPECTED.kamateraCaCertificateId}`,
    ]);
    // A weaker mode, even with the right CA, differs from the approved mode and is refused.
    expect(checkStagingVpcService(vpcService({ tls_settings: { certificate_authority: EXPECTED.kamateraCaCertificateId, cert_verification_mode: "verify_ca" } })))
      .toEqual(["Workers VPC service must verify the origin certificate with verify_full (found verify_ca)"]);
    // Missing TLS settings (public CAs only) or another CA are refused.
    expect(checkStagingVpcService(vpcService({ tls_settings: undefined }))).toEqual([
      "Workers VPC service must verify the origin certificate with verify_full (found default)",
      `Workers VPC service must trust only the MedVeris Staging PostgreSQL CA ${EXPECTED.kamateraCaCertificateId}`,
    ]);
    expect(checkStagingVpcService(vpcService({ tls_settings: { certificate_authority: "00000000-0000-0000-0000-000000000000", cert_verification_mode: "verify_full" } })))
      .toEqual([`Workers VPC service must trust only the MedVeris Staging PostgreSQL CA ${EXPECTED.kamateraCaCertificateId}`]);
  });
});

describe("staging gate remote Hyperdrive rules", () => {
  it("accepts caching-disabled configs for the intended roles on one database", () => {
    const runtime = remote(EXPECTED.runtimeRole);
    const jobs = remote(EXPECTED.jobsRole, { id: JOBS_ID });
    expect([...checkHyperdriveRemote("HYPERDRIVE", runtime), ...checkHyperdriveRemote("HYPERDRIVE_JOBS", jobs), ...checkHyperdrivePair(runtime, jobs)])
      .toEqual([]);
  });

  it("rejects caching, wrong roles, wrong databases and local origins", () => {
    expect(checkHyperdriveRemote("HYPERDRIVE", remote(EXPECTED.runtimeRole, { caching: { disabled: false } })))
      .toEqual(["HYPERDRIVE: query caching must be disabled"]);
    expect(checkHyperdriveRemote("HYPERDRIVE", remote(EXPECTED.jobsRole))).toEqual(["HYPERDRIVE: origin user must be medveris_runtime"]);
    expect(checkHyperdriveRemote("HYPERDRIVE_JOBS", remote("postgres"))).toEqual(["HYPERDRIVE_JOBS: origin user must be medveris_jobs"]);
    const wrongDatabase = remote(EXPECTED.runtimeRole);
    wrongDatabase.origin.database = "medveris_prod";
    expect(checkHyperdriveRemote("HYPERDRIVE", wrongDatabase)).toEqual(["HYPERDRIVE: origin database must be medveris_staging"]);
    const local = remote(EXPECTED.runtimeRole);
    local.origin.host = "localhost";
    expect(checkHyperdriveRemote("HYPERDRIVE", local)).toEqual(["HYPERDRIVE: origin host is a local or private address"]);
    expect(checkHyperdriveRemote("HYPERDRIVE", null)).toEqual(["HYPERDRIVE: Hyperdrive config could not be read"]);
  });

  it("requires the staging Aiven service, verified TLS and its CA", () => {
    const wrongProvider = remote(EXPECTED.runtimeRole);
    wrongProvider.origin.host = "db.staging.example.net";
    expect(checkHyperdriveRemote("HYPERDRIVE", wrongProvider))
      .toContain("HYPERDRIVE: origin host must belong to the staging Aiven service");

    const unverifiedTls = remote(EXPECTED.runtimeRole, { mtls: { sslmode: "require" } });
    expect(checkHyperdriveRemote("HYPERDRIVE", unverifiedTls)).toEqual([
      "HYPERDRIVE: TLS mode must verify the CA chain and hostname",
      "HYPERDRIVE: the verified staging Aiven CA certificate must be configured",
    ]);

    const wrongCa = remote(EXPECTED.runtimeRole, { mtls: { sslmode: "verify-full", ca_certificate_id: "other-ca" } });
    expect(checkHyperdriveRemote("HYPERDRIVE", wrongCa))
      .toContain("HYPERDRIVE: the verified staging Aiven CA certificate must be configured");
  });

  it("requires both bindings to reach the same database", () => {
    const jobs = remote(EXPECTED.jobsRole);
    jobs.origin.host = "other-db.example.net";
    expect(checkHyperdrivePair(remote(EXPECTED.runtimeRole), jobs)).toHaveLength(1);
  });

  it("parses JSON printed after the Wrangler banner", () => {
    expect(parseJsonOutput(" ⛅️ wrangler 4.152.0\n───\n{\n  \"id\": \"x\"\n}\n")).toEqual({ id: "x" });
    expect(parseJsonOutput("no json here")).toBeNull();
  });
});

describe("staging gate secrets rules", () => {
  it("accepts distinct generated staging values", () => {
    expect(checkSecretValues(strongSecrets, new Map([["SESSION_SECRET", "a-different-local-value-123456"]]))).toEqual([]);
  });

  it("requires every secret declared by the staging Worker", () => {
    const staging = repoConfig().env.staging;
    expect(requiredSecrets(staging)).toEqual(expect.arrayContaining(staging.secrets.required));
  });

  it("rejects weak, reused, duplicated or unexpected values without echoing them", () => {
    const values = new Map(strongSecrets);
    values.set("SESSION_SECRET", "replace-with-at-least-32-random-characters");
    values.set("MFA_ENCRYPTION_KEY", values.get("AUDIT_SIGNING_KEY")!);
    values.set("PGPASSWORD", "database-password-value");
    const local = new Map([["AUDIT_SIGNING_KEY", strongSecrets.get("AUDIT_SIGNING_KEY")!]]);
    const problems = checkSecretValues(values, local);
    expect(problems).toEqual(expect.arrayContaining([
      "secrets file contains unexpected key PGPASSWORD; only SESSION_SECRET, AUDIT_SIGNING_KEY, MFA_ENCRYPTION_KEY may be uploaded",
      "SESSION_SECRET is a placeholder or test value",
      "AUDIT_SIGNING_KEY matches a local development value",
      "staging secrets must be distinct values",
    ]));
    const text = problems.join("\n");
    for (const value of values.values()) expect(text).not.toContain(value);
  });

  it("parses dotenv files", () => {
    expect(parseEnvFile("# comment\nSESSION_SECRET=\"abc\"\nlower=ignored\n").get("SESSION_SECRET")).toBe("abc");
  });

  it("uploads every required secret to a new Worker only when local files provide them all", () => {
    const names = [...strongSecrets.keys()];
    expect(planSecretUpload({ remoteNames: null, availableNames: names, required: names })).toEqual({
      upload: names, problems: [], notes: ["new Worker: secrets will be uploaded with the first deployment"],
    });
    expect(planSecretUpload({ remoteNames: null, availableNames: ["SESSION_SECRET"], required: names }).problems)
      .toEqual(["required secrets are not configured on the Worker and no local file provides them: AUDIT_SIGNING_KEY, MFA_ENCRYPTION_KEY"]);
  });

  it("never re-uploads secrets that already exist on the Worker", () => {
    const names = [...strongSecrets.keys()];
    expect(planSecretUpload({ remoteNames: names, availableNames: names, required: names })).toMatchObject({ upload: [], problems: [] });
    const withResend = [...names, "RESEND_API_KEY"];
    expect(planSecretUpload({ remoteNames: names, availableNames: withResend, required: withResend }))
      .toMatchObject({ upload: ["RESEND_API_KEY"], problems: [] });
    expect(planSecretUpload({ remoteNames: ["AUDIT_SIGNING_KEY"], availableNames: names, required: names }).upload)
      .toEqual(["SESSION_SECRET", "MFA_ENCRYPTION_KEY"]);
  });

  it("validates the Resend API key shape without echoing it", () => {
    expect(checkResendKey("re_" + "a".repeat(30))).toEqual([]);
    expect(checkResendKey(undefined)).toEqual(["the Resend secrets file is missing RESEND_API_KEY"]);
    expect(checkResendKey("sk_live_not_resend")).toEqual(["RESEND_API_KEY does not look like a Resend API key"]);
  });
});

describe("staging gate email rules", () => {
  it("requires a real sender and the Resend secret once Resend is selected", () => {
    const config = readyConfig();
    config.env.staging.vars.EMAIL_ADAPTER = "resend";
    config.env.staging.vars.EMAIL_FROM = "MedVeris <no-reply@medveris.local>";
    config.env.staging.secrets.required = ["SESSION_SECRET", "AUDIT_SIGNING_KEY", "MFA_ENCRYPTION_KEY", "JITSI_APP_SECRET"];
    expect(requiredSecrets(config.env.staging)).toContain("RESEND_API_KEY");
    expect(checkStagingConfig(config)).toEqual([
      "EMAIL_FROM must use a verified Resend sending domain when EMAIL_ADAPTER is resend",
      "RESEND_API_KEY must be listed in env.staging.secrets.required",
    ]);
    config.env.staging.vars.EMAIL_FROM = "MedVeris <no-reply@mail.example.org>";
    config.env.staging.secrets.required.push("RESEND_API_KEY");
    expect(checkStagingConfig(config)).toEqual([]);
  });

  it("rejects an unknown email adapter", () => {
    const config = readyConfig();
    config.env.staging.vars.EMAIL_ADAPTER = "smtp";
    expect(checkStagingConfig(config)).toContain("EMAIL_ADAPTER must be local (no delivery) or resend");
  });
});

describe("staging gate DICOMweb rules", () => {
  it("requires an HTTPS endpoint with url transport, supported auth and declared credentials once enabled", () => {
    const config = readyConfig();
    Object.assign(config.env.staging.vars, {
      FEATURE_DICOMWEB: "true",
      DICOMWEB_TRANSPORT: "url",
      DICOMWEB_BASE_URL: "http://pacs.medveris.test/dicom-web",
      DICOMWEB_AUTH: "none",
    });
    expect(requiredSecrets(config.env.staging)).toEqual(expect.arrayContaining(["DICOMWEB_USERNAME", "DICOMWEB_PASSWORD"]));
    expect(checkStagingConfig(config)).toEqual(expect.arrayContaining([
      "DICOMWEB_TRANSPORT=url requires DICOMWEB_BASE_URL with an HTTPS DICOMweb root",
      "FEATURE_DICOMWEB=true requires DICOMWEB_AUTH=basic or bearer in staging",
      "DICOMWEB_USERNAME must be listed in env.staging.secrets.required",
      "DICOMWEB_PASSWORD must be listed in env.staging.secrets.required",
    ]));

    Object.assign(config.env.staging.vars, { DICOMWEB_BASE_URL: "https://pacs.medveris.test/dicom-web", DICOMWEB_AUTH: "basic" });
    config.env.staging.secrets.required.push("DICOMWEB_USERNAME", "DICOMWEB_PASSWORD");
    expect(checkStagingConfig(config).filter((problem: string) => /DICOMWEB|DICOMweb/.test(problem))).toEqual([]);
  });

  it("accepts the internal VPC label only with the PACS binding", () => {
    const config = readyConfig();
    Object.assign(config.env.staging.vars, {
      FEATURE_DICOMWEB: "true",
      DICOMWEB_TRANSPORT: "vpc",
      DICOMWEB_BASE_URL: "http://medveris-pacs/dicom-web",
      DICOMWEB_AUTH: "basic",
    });
    config.env.staging.secrets.required.push("DICOMWEB_USERNAME", "DICOMWEB_PASSWORD");
    expect(checkStagingConfig(config).filter((problem: string) => /DICOMWEB|DICOMweb/.test(problem))).toEqual([]);

    config.env.staging.vpc_services = [];
    expect(checkStagingConfig(config)).toContain("DICOMWEB_TRANSPORT=vpc requires a PACS VPC service binding (vpc_services.PACS)");
  });

  it("rejects an arbitrary http URL for vpc transport", () => {
    const config = readyConfig();
    Object.assign(config.env.staging.vars, {
      FEATURE_DICOMWEB: "true",
      DICOMWEB_TRANSPORT: "vpc",
      DICOMWEB_BASE_URL: "http://pacs.example.test/dicom-web",
      DICOMWEB_AUTH: "basic",
    });
    config.env.staging.secrets.required.push("DICOMWEB_USERNAME", "DICOMWEB_PASSWORD");
    expect(checkStagingConfig(config)).toContain("DICOMWEB_TRANSPORT=vpc requires DICOMWEB_BASE_URL to be exactly http://medveris-pacs/dicom-web");
  });

  it("asks for the bearer token instead of basic credentials", () => {
    const config = readyConfig();
    Object.assign(config.env.staging.vars, {
      FEATURE_DICOMWEB: "true",
      DICOMWEB_BASE_URL: "https://pacs.medveris.test/dicom-web",
      DICOMWEB_AUTH: "bearer",
    });
    expect(requiredSecrets(config.env.staging)).toEqual(expect.arrayContaining(["DICOMWEB_BEARER_TOKEN"]));
    expect(requiredSecrets(config.env.staging)).not.toContain("DICOMWEB_USERNAME");
  });
});

describe("blue-green release rules", () => {
  const BLUE = "0e3daf50-7a54-4107-9e7b-44794cf475b7";
  const GREEN = "5c80fb1e-7895-49f6-8987-2655ee1cb0bc";
  const OLDER = "19470c2b-bdc4-4572-a517-1765e96410c8";
  const single = (id: string) => ({ versions: [{ version_id: id, percentage: 100 }] });

  it("declares the version metadata binding the probes rely on", () => {
    expect(repoConfig().env.staging.version_metadata).toEqual({ binding: "CF_VERSION_METADATA" });
  });

  it("uses the version serving all traffic as blue", () => {
    expect(blueVersion(single(BLUE))).toEqual({ blue: BLUE, problems: [] });
  });

  it("refuses to start a release while an earlier one is split", () => {
    const split = { versions: [{ version_id: BLUE, percentage: 100 }, { version_id: GREEN, percentage: 0 }] };
    expect(blueVersion(split).blue).toBeNull();
    expect(blueVersion(split).problems[0]).toContain("split between versions");
    expect(blueVersion(null).blue).toBeNull();
  });

  it("reads the uploaded version id and builds the override header", () => {
    expect(uploadedVersionId(`Uploaded medveris-staging (4.2 sec)\nWorker Version ID: ${GREEN}\nVersion Preview URL: none`)).toBe(GREEN);
    expect(uploadedVersionId("Upload failed")).toBeNull();
    expect(versionOverrideHeader("medveris-staging", GREEN)).toBe(`medveris-staging="${GREEN}"`);
  });

  it("rolls back to the previous fully deployed version", () => {
    const history = [single(OLDER), single(BLUE), { versions: [{ version_id: BLUE, percentage: 100 }, { version_id: GREEN, percentage: 0 }] }, single(GREEN)];
    expect(rollbackTarget(single(GREEN), history)).toEqual({ target: BLUE, current: GREEN, problems: [] });
  });

  it("restores blue when a release stopped while split", () => {
    const split = { versions: [{ version_id: GREEN, percentage: 0 }, { version_id: BLUE, percentage: 100 }] };
    expect(rollbackTarget(split, []).target).toBe(BLUE);
  });

  it("reports when there is nothing to roll back to", () => {
    expect(rollbackTarget(single(BLUE), [single(BLUE)]).target).toBeNull();
  });
});

describe("staging gate telehealth rules", () => {
  it("ships live telehealth on the self-hosted Jitsi server with the signing secret declared, never in vars", () => {
    const config = repoConfig();
    expect(config.env.staging.vars).toMatchObject({ FEATURE_TELEMEDICINE: "true", TELEMEDICINE_MODE: "live", JITSI_BASE_URL: "https://meet.medveris.online", JITSI_APP_ID: "medveris-staging" });
    expect(config.env.staging.vars).not.toHaveProperty("JITSI_APP_SECRET");
    expect(config.env.staging.secrets.required).toContain("JITSI_APP_SECRET");
    expect(requiredSecrets(config.env.staging)).toContain("JITSI_APP_SECRET");
    expect(checkStagingConfig(readyConfig())).toEqual([]);
  });

  it("requires the signing secret and a self-hosted HTTPS server once live telehealth is on", () => {
    const config = readyConfig();
    Object.assign(config.env.staging.vars, { FEATURE_TELEMEDICINE: "true", JITSI_BASE_URL: "https://meet.jit.si", JITSI_APP_ID: "" });
    config.env.staging.secrets.required = config.env.staging.secrets.required.filter((name: string) => name !== "JITSI_APP_SECRET");
    expect(requiredSecrets(config.env.staging)).toContain("JITSI_APP_SECRET");
    expect(checkStagingConfig(config)).toEqual(expect.arrayContaining([
      "JITSI_BASE_URL must be a self-hosted Jitsi server; the public meet.jit.si cannot enforce room tokens",
      "live telehealth requires JITSI_APP_ID, the Jitsi server's JWT app id",
      "JITSI_APP_SECRET must be listed in env.staging.secrets.required",
    ]));
    config.env.staging.vars.JITSI_BASE_URL = "http://meet.medveris.online";
    expect(checkStagingConfig(config)).toContain("JITSI_BASE_URL must use HTTPS");
  });

  it("passes once the secret is declared, and never accepts it as a plaintext var", () => {
    const config = readyConfig();
    config.env.staging.vars.FEATURE_TELEMEDICINE = "true";
    config.env.staging.secrets.required.push("JITSI_APP_SECRET");
    expect(checkStagingConfig(config)).toEqual([]);
    config.env.staging.vars.JITSI_APP_SECRET = "x".repeat(64);
    expect(checkStagingConfig(config)).toContain("JITSI_APP_SECRET must be a Worker secret, never a plaintext var");
  });

  it("allows the public sandbox server on staging", () => {
    const config = readyConfig();
    Object.assign(config.env.staging.vars, { FEATURE_TELEMEDICINE: "true", TELEMEDICINE_MODE: "sandbox" });
    config.env.staging.secrets.required = config.env.staging.secrets.required.filter((name: string) => name !== "JITSI_APP_SECRET");
    expect(requiredSecrets(config.env.staging)).not.toContain("JITSI_APP_SECRET");
    expect(checkStagingConfig(config)).toEqual([]);
  });
});

describe("webShellEntry", () => {
  it("finds the root-relative entry the web build emits (vite base \"/\")", () => {
    const html = '<script type="module" crossorigin src="/assets/index-C2UY7ncr.js"></script><link rel="stylesheet" href="/assets/index-x.css">';
    expect(webShellEntry(html)).toBe("/assets/index-C2UY7ncr.js");
  });
  it("still finds the relative entry the Capacitor build emits (vite base \"./\")", () => {
    expect(webShellEntry('<script type="module" crossorigin src="./assets/index-Ab12.js"></script>')).toBe("./assets/index-Ab12.js");
  });
  it("returns undefined when the shell has no entry bundle", () => {
    expect(webShellEntry('<script src="/assets/vendor-1.js"></script><img src="/assets/index-logo.png">')).toBeUndefined();
    expect(webShellEntry("")).toBeUndefined();
  });
});

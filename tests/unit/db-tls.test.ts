import { describe, expect, it } from "vitest";
import { stagingSqlOptions } from "../../packages/db/src/index.js";
import { verifiedStagingPostgresUrl } from "../../scripts/lib.js";

describe("staging database TLS", () => {
  it("requires the supplied CA and certificate verification", () => {
    const ca = "-----BEGIN CERTIFICATE-----\nsynthetic test CA\n-----END CERTIFICATE-----";
    expect(stagingSqlOptions(ca, { max: 2 })).toEqual({
      max: 2,
      ssl: { ca, rejectUnauthorized: true },
    });
  });

  it("refuses staging connections without CA material", () => {
    expect(() => stagingSqlOptions("  ")).toThrow("CA certificate is required");
  });

  it("configures the pg tooling parser for full verification with the staging CA", () => {
    const configured = new URL(verifiedStagingPostgresUrl(
      "postgres://medveris_migrator:unused@db.staging.example:28997/medveris_staging?sslmode=require&application_name=cutover",
      "/protected/staging/aiven-ca.pem",
    ));

    expect(configured.searchParams.get("sslmode")).toBe("verify-full");
    expect(configured.searchParams.get("sslrootcert")).toBe("/protected/staging/aiven-ca.pem");
    expect(configured.searchParams.get("application_name")).toBe("cutover");
  });
});

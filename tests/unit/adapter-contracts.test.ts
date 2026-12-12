import { describe, expect, it } from "vitest";
import { checkpointAnchorDigest, sha256Digest } from "../../apps/api/src/integrations/ledger-anchoring";
import { nhfrConfigProblems } from "../../apps/api/src/integrations/nhfr";

const baseConfig = {
  appEnv: "test",
  features: { nhfr: true },
  nhfr: { baseUrl: null, token: null, timeoutMs: 1000 },
} as any;

describe("adapter contracts", () => {
  it("builds a deterministic digest-only ledger anchor payload", () => {
    const digest = checkpointAnchorDigest({ tenantId: "t1", checkpointId: "c1", merkleRoot: "abc", signature: "sig", batchNumber: 7 });
    expect(digest).toBe(sha256Digest(JSON.stringify({ tenantId: "t1", checkpointId: "c1", merkleRoot: "abc", signature: "sig", batchNumber: 7 })));
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
  });

  it("reports NHFR config problems honestly", () => {
    expect(nhfrConfigProblems(baseConfig)).toEqual(["NHFR_BASE_URL is not set"]);
    expect(nhfrConfigProblems({ ...baseConfig, nhfr: { ...baseConfig.nhfr, baseUrl: "https://nhfr.example.test" } })).toEqual([]);
  });
});

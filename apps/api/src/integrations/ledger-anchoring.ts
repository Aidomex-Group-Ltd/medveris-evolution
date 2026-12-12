import { createHash, randomUUID } from "node:crypto";
import { mkdir, appendFile } from "node:fs/promises";
import path from "node:path";
import type { AppConfig } from "../config.js";

export interface AnchorSubmission {
  digest: string;
  checkpointId: string;
  tenantId: string;
}

export interface AnchorReceipt {
  provider: "local-sandbox" | "opentimestamps";
  status: "pending" | "submitted" | "confirmed" | "failed";
  externalReference: string | null;
  receipt: Buffer | null;
  network: string | null;
  detail: string;
}

export interface LedgerAnchorClient {
  submit(input: AnchorSubmission): Promise<AnchorReceipt>;
  verify(input: { digest: string; receipt: Buffer | null; externalReference: string | null }): Promise<{ ok: boolean; detail: string }>;
}

export function sha256Digest(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Canonical digest for an integrity checkpoint. Contains no PHI, only proof material. */
export function checkpointAnchorDigest(input: { tenantId: string; checkpointId: string; merkleRoot: string; signature: string; batchNumber: number }): string {
  return sha256Digest(JSON.stringify({
    tenantId: input.tenantId,
    checkpointId: input.checkpointId,
    merkleRoot: input.merkleRoot,
    signature: input.signature,
    batchNumber: input.batchNumber,
  }));
}

export class LocalSandboxAnchorClient implements LedgerAnchorClient {
  constructor(private readonly dir: string) {}

  async submit(input: AnchorSubmission): Promise<AnchorReceipt> {
    await mkdir(this.dir, { recursive: true });
    const externalReference = `local:${randomUUID()}`;
    const line = JSON.stringify({ at: new Date().toISOString(), digest: input.digest, checkpointId: input.checkpointId, tenantId: input.tenantId, ref: externalReference }) + "\n";
    await appendFile(path.join(this.dir, "anchors.log"), line, "utf8");
    const receipt = Buffer.from(line, "utf8");
    return { provider: "local-sandbox", status: "confirmed", externalReference, receipt, network: "local-append-only", detail: "Recorded in a local append-only sandbox anchor log. This is not an external anchor." };
  }

  async verify(input: { digest: string; receipt: Buffer | null }): Promise<{ ok: boolean; detail: string }> {
    if (!input.receipt) return { ok: false, detail: "No receipt stored" };
    const ok = input.receipt.toString("utf8").includes(input.digest);
    return { ok, detail: ok ? "Digest found in local sandbox receipt" : "Digest not found in receipt" };
  }
}

/**
 * OpenTimestamps calendar submission. Sends only a SHA-256 digest (no PHI). Confirmation depends on
 * Bitcoin anchoring by the calendars and is therefore asynchronous; submitted != confirmed.
 */
export class OpenTimestampsAnchorClient implements LedgerAnchorClient {
  constructor(
    private readonly calendars: string[],
    private readonly timeoutMs: number,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async submit(input: AnchorSubmission): Promise<AnchorReceipt> {
    const body = Buffer.from(input.digest, "hex");
    let lastError = "No calendar accepted the digest";
    for (const calendar of this.calendars) {
      try {
        const res = await this.fetchFn(calendar.replace(/\/+$/, "") + "/digest", {
          method: "POST",
          headers: { "content-type": "application/octet-stream", accept: "application/octet-stream" },
          body,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (!res.ok) { lastError = `Calendar ${calendar} answered HTTP ${res.status}`; continue; }
        const bytes = Buffer.from(await res.arrayBuffer());
        if (bytes.length === 0) { lastError = `Calendar ${calendar} returned an empty receipt`; continue; }
        return {
          provider: "opentimestamps",
          status: "submitted",
          externalReference: `ots:${sha256Digest(bytes).slice(0, 32)}`,
          receipt: bytes,
          network: "opentimestamps-calendars",
          detail: `Digest submitted to ${calendar}. Bitcoin confirmation is asynchronous; the receipt must be upgraded/verified later.`,
        };
      } catch (error) {
        lastError = error instanceof Error ? error.message : "calendar request failed";
      }
    }
    return { provider: "opentimestamps", status: "failed", externalReference: null, receipt: null, network: "opentimestamps-calendars", detail: lastError };
  }

  async verify(input: { digest: string; receipt: Buffer | null }): Promise<{ ok: boolean; detail: string }> {
    if (!input.receipt || input.receipt.length === 0) return { ok: false, detail: "No receipt stored" };
    // A full OTS proof verification requires parsing the timestamp proof; we record the submitted proof
    // and require an explicit upgrade/verification step. Presence of a non-empty receipt is necessary but
    // not sufficient to claim Bitcoin confirmation.
    return { ok: false, detail: "Receipt is stored but Bitcoin confirmation has not been proven by an upgrade/verify pass." };
  }
}

export function ledgerAnchorClientFor(config: AppConfig): LedgerAnchorClient {
  const mode = config.modes.ledgerAnchoring ?? "off";
  if (mode === "sandbox") return new LocalSandboxAnchorClient(config.ledgerAnchor.anchorDir);
  const calendars = config.ledgerAnchor.calendars;
  return new OpenTimestampsAnchorClient(calendars, config.ledgerAnchor.timeoutMs);
}

export function ledgerConfigProblems(config: AppConfig): string[] {
  const mode = config.modes.ledgerAnchoring ?? "off";
  if (mode !== "live") return [];
  if (!config.ledgerAnchor.calendars.length) return ["LEDGER_ANCHOR_CALENDARS is not set (comma-separated OpenTimestamps calendar URLs)"];
  const bad = config.ledgerAnchor.calendars.filter((url) => {
    try { const u = new URL(url); return u.protocol !== "https:" && u.protocol !== "http:"; } catch { return true; }
  });
  if (bad.length) return [`Invalid ledger calendar URL(s): ${bad.join(", ")}`];
  return [];
}

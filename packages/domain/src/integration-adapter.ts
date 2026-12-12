/**
 * Shared adapter contract. Implementations must keep configuration, validation, exchange and
 * verification distinct: a configured endpoint is not a verified connection, and a health check is
 * not proof that every capability works.
 */

export type AdapterEnvironment = "sandbox" | "live";

export interface AdapterExchangeEvidence {
  exchangeId: string;
  capability: string;
  outcome: "succeeded" | "failed";
  occurredAt: string;
  correlationId: string | null;
  externalReference: string | null;
  /** Counts/identifiers safe to store; never secrets or PHI payloads. */
  summary: Record<string, unknown>;
}

export interface AdapterValidationResult {
  ok: boolean;
  problems: string[];
}

export interface AdapterCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface AdapterProbeResult {
  ok: boolean;
  checks: AdapterCheck[];
  /** Safe metadata discovered during validation (version, host, capability list). */
  discovered?: Record<string, unknown>;
}

export type IntegrationExchangeStatus = "pending" | "submitted" | "acknowledged" | "confirmed" | "failed" | "dead-letter";

export interface IntegrationExchangeRecord {
  id: string;
  integrationId: string;
  tenantId: string | null;
  capability: string;
  idempotencyKey: string | null;
  status: IntegrationExchangeStatus;
  externalReference: string | null;
  requestDigest: string | null;
  responseSummary: Record<string, unknown>;
  error: string | null;
  attempts: number;
  lastAttemptAt: string | null;
  createdAt: string;
}

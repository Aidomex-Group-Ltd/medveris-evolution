import type { Sql } from "@medveris/db";
import type { AppConfig } from "../config.js";
import { IntegrationUnavailableError, integrationStatus, isIntegrationOperationalStatus, type IntegrationId, type VerificationRecord } from "./registry.js";

/**
 * Runtime gate for adapter use. A deployment may be configured and even verified, but a platform
 * operator can still disable the adapter locally; that disable must be enforced, not only displayed.
 */
export async function assertAdapterOperational(
  sql: Sql,
  config: AppConfig,
  id: IntegrationId,
  operation: string,
  outcome: string,
  verification?: VerificationRecord | null,
): Promise<void> {
  const status = integrationStatus(config, id, verification);
  if (!isIntegrationOperationalStatus(status)) throw new IntegrationUnavailableError(status, operation, outcome);
  const [row] = (await sql`select enabled, reason from integration_adapter_state where integration_id = ${id}`) as Array<{ enabled: boolean; reason: string | null }>;
  if (row && !Boolean(row.enabled)) {
    throw new IntegrationUnavailableError(
      { ...status, state: "disabled", reason: row.reason?.trim() || "Disabled by a platform operator" },
      operation,
      outcome,
    );
  }
}

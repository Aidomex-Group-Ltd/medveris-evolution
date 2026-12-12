import type { Sql, Tx } from "@medveris/db";

export type ExchangeStatus = "pending" | "submitted" | "acknowledged" | "confirmed" | "failed" | "dead-letter" | "skipped";

export async function recordExchange(tx: Sql | Tx, input: {
  tenantId?: string | null;
  integrationId: string;
  capability: string;
  direction: "outbound" | "inbound";
  status: ExchangeStatus;
  idempotencyKey?: string | null;
  correlationId?: string | null;
  externalReference?: string | null;
  requestDigest?: string | null;
  responseSummary?: Record<string, unknown>;
  error?: string | null;
  attempts?: number;
  actorUserId?: string | null;
  startedAt?: Date;
  finishedAt?: Date | null;
}): Promise<string> {
  const id = crypto.randomUUID();
  await tx`
    insert into integration_exchanges (id, tenant_id, integration_id, capability, direction, status, idempotency_key, correlation_id, external_reference, request_digest, response_summary, error, attempts, actor_user_id, started_at, finished_at)
    values (${id}, ${input.tenantId ?? null}, ${input.integrationId}, ${input.capability}, ${input.direction}, ${input.status},
      ${input.idempotencyKey ?? null}, ${input.correlationId ?? null}, ${input.externalReference ?? null}, ${input.requestDigest ?? null},
      ${tx.json((input.responseSummary ?? {}) as never)}, ${input.error ?? null}, ${input.attempts ?? 0}, ${input.actorUserId ?? null},
      ${input.startedAt ?? new Date()}, ${input.finishedAt ?? null})
  `;
  return id;
}

export async function listExchanges(tx: Sql | Tx, integrationId: string, limit = 20) {
  return await tx`
    select id, tenant_id, integration_id, capability, direction, status, idempotency_key, correlation_id, external_reference,
           request_digest, response_summary, error, attempts, actor_user_id, started_at, finished_at, created_at
      from integration_exchanges
     where integration_id = ${integrationId}
     order by created_at desc
     limit ${limit}
  `;
}

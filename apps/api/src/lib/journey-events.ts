import { journeyEventKey, journeyPayload, type JourneyEvent, type JourneyPayload } from "@medveris/domain";
import type { Tx } from "@medveris/db";

export interface JourneyEventInput {
  tenantId: string;
  event: JourneyEvent;
  /** The record the event is about (patient, encounter, order, result, report, prescription, dispense). */
  aggregateId: string;
  aggregateVersion?: number | null;
  /** Distinguishes legitimate repeats for the same aggregate; defaults to the version, else 1. */
  occurrence?: string | number;
  payload?: JourneyPayload;
}

/**
 * Writes a canonical journey event to the outbox inside the caller's transaction, so the event exists
 * only if the work commits. The idempotency key is deterministic, and a repeat of the same occurrence
 * is absorbed by the outbox's unique idempotency index instead of failing the request.
 * Returns whether a new row was written.
 */
export async function writeJourneyEvent(tx: Tx, input: JourneyEventInput): Promise<boolean> {
  const occurrence = input.occurrence ?? input.aggregateVersion ?? 1;
  const rows = await tx`
    insert into outbox_events (id, tenant_id, event_type, aggregate_id, aggregate_version, payload, occurred_at, idempotency_key)
    values (${crypto.randomUUID()}, ${input.tenantId}, ${input.event}, ${input.aggregateId}, ${input.aggregateVersion ?? null},
      ${tx.json(journeyPayload(input.payload ?? {}) as never)}, now(), ${journeyEventKey(input.event, input.aggregateId, occurrence)})
    on conflict do nothing
  `;
  // No conflict target and no RETURNING: either would make PostgreSQL apply the outbox's SELECT
  // policies to the new row, and the runtime role may insert outbox rows but not read them. The only
  // unique keys are the random primary key and the idempotency key, so a conflict is a repeat.
  return rows.count > 0;
}

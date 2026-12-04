import type { Sql } from "@medveris/db";
import { handleAiJobRequested, type AiJobRuntime } from "./ai.js";
import { handleDepartmentEscalationNotification } from "./department-escalation.js";
import { dispatchLocalEvent, type DispatchResult, type OutboxEvent } from "./outbox.js";

/**
 * The outbox dispatcher used by the jobs loop and the queue consumer.
 *
 * Event types with work to do are handled here; everything else is recorded by the local
 * recorder so the outbox still reaches a terminal `processed` state.
 */
export function outboxDispatch(sql: Sql, runtime: AiJobRuntime | undefined): (event: OutboxEvent) => Promise<DispatchResult> {
  return async (event: OutboxEvent) => {
    switch (event.eventType) {
      case "ai.job.requested":
        return handleAiJobRequested(sql, runtime, event);
      case "department.request.escalated":
        return handleDepartmentEscalationNotification(sql, event);
      default:
        return dispatchLocalEvent(event);
    }
  };
}

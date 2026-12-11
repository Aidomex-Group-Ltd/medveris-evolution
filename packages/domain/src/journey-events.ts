/**
 * Canonical patient-journey events.
 *
 * These names are the stable contract for anything that follows a patient through a visit (department
 * worklists, dashboards, integrations). They are written to the transactional outbox next to the
 * older, more specific event names, which stay unchanged because consumers and replay tooling key on
 * them.
 *
 * A journey event identifies; it never describes. Its payload carries record IDs and a few closed
 * enumerations only, never names, phone numbers, complaints, results or amounts, so delivery logs and
 * realtime fan-out cannot leak patient data.
 */

export const JOURNEY_EVENTS = [
  "patient.registered",
  "patient.updated",
  "encounter.created",
  "encounter.checked_in",
  "triage.completed",
  "consultation.started",
  "consultation.completed",
  "lab.order.created",
  "lab.result.verified",
  "radiology.order.created",
  "radiology.report.verified",
  "prescription.created",
  "prescription.dispensed",
  "invoice.created",
  "payment.received",
  "encounter.discharged",
] as const;

export type JourneyEvent = (typeof JOURNEY_EVENTS)[number];

export function isJourneyEvent(value: unknown): value is JourneyEvent {
  return typeof value === "string" && (JOURNEY_EVENTS as readonly string[]).includes(value);
}

/** Payload fields a journey event may carry. Anything else is dropped before it reaches the outbox. */
export interface JourneyPayload {
  patientId?: string | null;
  encounterId?: string | null;
  orderId?: string | null;
  resultId?: string | null;
  reportId?: string | null;
  prescriptionId?: string | null;
  dispenseId?: string | null;
  invoiceId?: string | null;
  paymentId?: string | null;
  /** Closed vocabulary: the route or workflow that produced the event. */
  source?: string | null;
  /** Encounter state after the event, for encounter events. */
  state?: string | null;
}

const ID_FIELDS = ["patientId", "encounterId", "orderId", "resultId", "reportId", "prescriptionId", "dispenseId", "invoiceId", "paymentId"] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[a-z][a-z0-9_.-]{0,39}$/;

/**
 * Keeps only UUID identifiers and short lower-case tokens. A value that is not a UUID (for example a
 * public ID or a name passed by mistake) is dropped rather than published.
 */
export function journeyPayload(input: JourneyPayload): JourneyPayload {
  const out: JourneyPayload = {};
  for (const field of ID_FIELDS) {
    const value = input[field];
    if (typeof value === "string" && UUID.test(value)) out[field] = value.toLowerCase();
  }
  if (typeof input.source === "string" && TOKEN.test(input.source)) out.source = input.source;
  if (typeof input.state === "string" && TOKEN.test(input.state)) out.state = input.state;
  return out;
}

/**
 * Deterministic de-duplication key: one journey event per event name, aggregate and occurrence.
 * `occurrence` distinguishes legitimate repeats (an encounter version, a triage record ID); a retried
 * request reproduces the same key and the outbox's unique index absorbs it.
 */
export function journeyEventKey(event: JourneyEvent, aggregateId: string, occurrence: string | number = 1): string {
  return `journey:${event}:${aggregateId.toLowerCase()}:${occurrence}`;
}

/**
 * Journey events implied by an encounter state change. Leaving `in-progress` for `completed` ends the
 * consultation and discharges the patient; reaching `arrived` from `planned` is check-in.
 */
export function encounterTransitionJourneyEvents(from: string, to: string): JourneyEvent[] {
  if (from === to) return [];
  const events: JourneyEvent[] = [];
  if (to === "arrived") events.push("encounter.checked_in");
  if (to === "in-progress") events.push("consultation.started");
  if (from === "in-progress" && to === "completed") events.push("consultation.completed");
  if (to === "completed") events.push("encounter.discharged");
  return events;
}

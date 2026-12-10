/**
 * Offline operations (HMS parity): what may be done on a device without the server, in what order
 * queued work is uploaded, and how retries back off. Shared by the browser sync engine and the API,
 * which re-checks every rule: each operation is replayed through the normal endpoint with the
 * caller's current session, so roles, record rules and validation apply at upload time. The client
 * copy only stops the UI offering what the server would refuse.
 */

const FRONT_DESK = ["receptionist", "records", "nurse", "midwife", "clinician", "specialist_clinician", "facility_admin"];
const CLINICAL = ["clinician", "specialist_clinician", "nurse", "midwife"];
const NOTE_WRITERS = ["clinician", "specialist_clinician", "nurse", "midwife"];
const PRESCRIBERS = ["clinician", "specialist_clinician", "nurse"];
const CASHIERS = ["finance", "facility_admin"];

export interface OfflineOpType {
  /** Upload priority: parents before children, money last. */
  order: number;
  /** Who may queue it (the endpoint checks again on apply). */
  roles: readonly string[];
  /** Payload fields that may hold a local id of another queued record. */
  refs: readonly string[];
  /** Whether a successful apply creates a record later operations can refer to. */
  creates: boolean;
}

export const OFFLINE_OP_TYPES = {
  "patient.register": { order: 10, roles: FRONT_DESK, refs: [], creates: true },
  "encounter.walkin": { order: 20, roles: FRONT_DESK, refs: ["patientId"], creates: true },
  "triage.record": { order: 30, roles: CLINICAL, refs: ["encounterId"], creates: false },
  "note.draft": { order: 40, roles: NOTE_WRITERS, refs: ["encounterId"], creates: true },
  "prescription.create": { order: 70, roles: PRESCRIBERS, refs: ["patientId", "encounterId"], creates: true },
  "payment.cash": { order: 100, roles: CASHIERS, refs: [], creates: true },
} as const satisfies Record<string, OfflineOpType>;

export type OfflineOpKind = keyof typeof OFFLINE_OP_TYPES;
export const OFFLINE_MAX_ATTEMPTS = 8;
export const OFFLINE_MAX_OPS_PER_REQUEST = 25;
export type OfflineOpStatus = "pending" | "syncing" | "synced" | "failed" | "conflict" | "rejected" | "blocked";

export interface OfflineOp {
  opId: string;
  type: string;
  deviceId: string;
  localId?: string | null;
  clientCreatedAt: string;
  payload: Record<string, unknown>;
  status?: OfflineOpStatus;
  attempts?: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const OFFLINE_DEVICE_ID = /^dev_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isLocalId = (id: unknown): id is string => typeof id === "string" && /^local_[A-Za-z0-9-]{8,64}$/.test(id);
export const isOfflineOpKind = (type: unknown): type is OfflineOpKind => typeof type === "string" && Object.hasOwn(OFFLINE_OP_TYPES, type);

export function canQueueOffline(type: string, roles: readonly string[]): boolean {
  return isOfflineOpKind(type) && roles.some((role) => (OFFLINE_OP_TYPES[type].roles as readonly string[]).includes(role));
}

/** Validates the envelope every queued operation carries; null when it is well formed. */
export function validateOfflineEnvelope(op: unknown, now: number = Date.now()): string | null {
  if (!op || typeof op !== "object") return "Operation is missing.";
  const value = op as Partial<OfflineOp>;
  if (!UUID.test(String(value.opId ?? ""))) return "opId must be a UUID.";
  if (!isOfflineOpKind(value.type)) return `Unknown operation type: ${String(value.type)}`;
  if (!OFFLINE_DEVICE_ID.test(String(value.deviceId ?? ""))) return "deviceId is invalid.";
  if (!value.payload || typeof value.payload !== "object" || Array.isArray(value.payload)) return "payload is required.";
  if (value.localId != null && !isLocalId(value.localId)) return "localId must start with local_.";
  const created = Date.parse(String(value.clientCreatedAt ?? ""));
  if (!Number.isFinite(created)) return "clientCreatedAt must be a timestamp.";
  if (created > now + 10 * 60_000) return "clientCreatedAt is in the future.";
  return null;
}

/** Local ids an operation's payload still points at (its unsynchronised dependencies). */
export function pendingOfflineRefs(op: Pick<OfflineOp, "type" | "payload">): string[] {
  if (!isOfflineOpKind(op.type)) return [];
  return OFFLINE_OP_TYPES[op.type].refs.map((field) => op.payload?.[field]).filter(isLocalId);
}

/** Replaces local ids in a payload with server ids from the mapping. */
export function resolveOfflineRefs<T extends Pick<OfflineOp, "type" | "payload">>(op: T, idMap: Record<string, string>): T {
  if (!isOfflineOpKind(op.type)) return op;
  const payload = { ...op.payload };
  for (const field of OFFLINE_OP_TYPES[op.type].refs) {
    const value = payload[field];
    if (isLocalId(value) && idMap[value]) payload[field] = idMap[value];
  }
  return { ...op, payload };
}

/**
 * Upload order: dependency-aware, then by type priority, then by when the user did it. An operation
 * whose parent is not yet applied waits; one whose parent failed for good is blocked (it is never
 * sent with a dangling local id).
 */
export function planOfflineUpload<T extends OfflineOp>(ops: T[], idMap: Record<string, string> = {}): { ready: T[]; waiting: T[]; blocked: T[] } {
  const byLocal = new Map(ops.filter((op) => op.localId).map((op) => [op.localId!, op]));
  const open = ops.filter((op) => ["pending", "failed"].includes(op.status ?? "pending") && (op.attempts ?? 0) < OFFLINE_MAX_ATTEMPTS);
  const ready: T[] = [];
  const waiting: T[] = [];
  const blocked: T[] = [];
  for (const op of open) {
    const deps = pendingOfflineRefs(op).filter((id) => !idMap[id]);
    if (!deps.length) { ready.push(op); continue; }
    const parents = deps.map((id) => byLocal.get(id));
    const dead = parents.some((parent) => !parent || ["conflict", "rejected", "blocked"].includes(parent.status ?? "")
      || (parent.status === "failed" && (parent.attempts ?? 0) >= OFFLINE_MAX_ATTEMPTS));
    (dead ? blocked : waiting).push(op);
  }
  const rank = (op: T) => (isOfflineOpKind(op.type) ? OFFLINE_OP_TYPES[op.type].order : 999);
  ready.sort((a, b) => rank(a) - rank(b) || a.clientCreatedAt.localeCompare(b.clientCreatedAt));
  return { ready, waiting, blocked };
}

/** Exponential backoff with full jitter: 5 s, 10 s, 20 s … capped at 15 minutes. */
export function nextOfflineRetryDelay(attempts: number, random: () => number = Math.random): number {
  const base = Math.min(5_000 * 2 ** Math.max(0, attempts - 1), 15 * 60_000);
  return Math.round(base / 2 + random() * (base / 2));
}

/**
 * How a server answer is classified:
 *  applied  – done (2xx), or the stored outcome of an earlier upload
 *  conflict – needs a person (409 duplicate or version mismatch)
 *  retry    – try later (network, 5xx, 429, 423 in progress)
 *  rejected – refused for good (400/401/402/403/404/422); kept for review
 */
export function classifyOfflineResponse(status: number): "applied" | "conflict" | "retry" | "rejected" {
  if (status >= 200 && status < 300) return "applied";
  if (status === 409) return "conflict";
  if (status === 0 || status === 423 || status === 429 || status >= 500) return "retry";
  return "rejected";
}

/** A record id that goes into a replayed URL: only a server UUID, never free text (no path traversal). */
function pathId(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new Error(`${field} must be the id of a synchronised record.`);
  return value.toLowerCase();
}

/**
 * The endpoint an operation is replayed through, and the body it sends. Throws when a path id is
 * not a UUID (a payload can never steer the request to another endpoint).
 */
export function offlineOpRequest(type: OfflineOpKind, payload: Record<string, unknown>): { method: "POST"; path: string; body: Record<string, unknown> } {
  const { encounterId, invoiceId, ...rest } = payload;
  switch (type) {
    case "patient.register": return { method: "POST", path: "/reception/patients", body: payload };
    case "encounter.walkin": return { method: "POST", path: "/encounters", body: { ...payload, type: "walk-in" } };
    case "triage.record": return { method: "POST", path: `/encounters/${pathId(encounterId, "encounterId")}/triage`, body: rest };
    case "note.draft": return { method: "POST", path: `/encounters/${pathId(encounterId, "encounterId")}/entries`, body: rest };
    case "prescription.create": return { method: "POST", path: "/medication-orders", body: payload };
    case "payment.cash": return { method: "POST", path: `/invoices/${pathId(invoiceId, "invoiceId")}/payments`, body: { ...rest, invoiceId, method: "cash" } };
  }
}

/** The id of the record an applied operation created, from the endpoint's response. */
export function offlineServerId(type: OfflineOpKind, data: unknown): string | null {
  const body = (data ?? {}) as Record<string, any>;
  const id = type === "patient.register" ? body.patient?.patientId ?? body.patient?.id
    : type === "encounter.walkin" ? body.encounterId
      : type === "note.draft" ? body.entryId
        : type === "prescription.create" ? body.order?.id
          : type === "payment.cash" ? body.payment?.id
            : null;
  return typeof id === "string" && UUID.test(id) ? id : null;
}

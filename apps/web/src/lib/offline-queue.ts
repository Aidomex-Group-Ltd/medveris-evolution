import {
  canQueueOffline, classifyOfflineResponse, nextOfflineRetryDelay, OFFLINE_MAX_ATTEMPTS, OFFLINE_MAX_OPS_PER_REQUEST,
  planOfflineUpload, resolveOfflineRefs, validateOfflineEnvelope, type OfflineOp, type OfflineOpKind, type OfflineOpStatus,
} from "@medveris/domain";
import { api, ApiError } from "./api";

/**
 * The browser side of offline operation: an IndexedDB queue of operations done without the server,
 * the device id, the local-id → server-id map and the provisioned snapshot of today's work.
 * Nothing here is trusted by the server: every operation is replayed through its normal endpoint.
 */

export interface QueuedOp extends OfflineOp {
  status: OfflineOpStatus;
  attempts: number;
  nextAttemptAt?: number;
  message?: string | null;
  serverId?: string | null;
  label: string;
}

const DB_NAME = "medveris-offline";
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") { reject(new Error("This browser cannot store work offline.")); return; }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("ops")) db.createObjectStore("ops", { keyPath: "opId" });
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Offline storage could not be opened."));
  });
}

async function tx<T>(store: "ops" | "kv", mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await openDb();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const transaction = db.transaction(store, mode);
      const request = work(transaction.objectStore(store));
      transaction.oncomplete = () => resolve(request ? request.result : undefined);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error ?? new Error("Offline storage write was aborted."));
    });
  } finally {
    db.close();
  }
}

const kvGet = <T>(key: string) => tx<T>("kv", "readonly", (s) => s.get(key) as IDBRequest<T>);
const kvSet = (key: string, value: unknown) => tx("kv", "readwrite", (s) => { s.put(value, key); });

export async function listQueued(): Promise<QueuedOp[]> {
  const rows = (await tx<QueuedOp[]>("ops", "readonly", (s) => s.getAll() as IDBRequest<QueuedOp[]>)) ?? [];
  return rows.sort((a, b) => a.clientCreatedAt.localeCompare(b.clientCreatedAt));
}

const saveOp = (op: QueuedOp) => tx("ops", "readwrite", (s) => { s.put(op); });

let deviceIdPromise: Promise<string> | null = null;

/**
 * This browser's offline device id (created once, kept until wiped). Read and created in one
 * transaction behind one shared promise, so concurrent callers on first load agree on the id.
 */
export function deviceId(): Promise<string> {
  deviceIdPromise ??= (async () => {
    const db = await openDb();
    try {
      return await new Promise<string>((resolve, reject) => {
        const transaction = db.transaction("kv", "readwrite");
        const store = transaction.objectStore("kv");
        let id = "";
        const read = store.get("deviceId");
        read.onsuccess = () => {
          id = typeof read.result === "string" ? read.result : `dev_${crypto.randomUUID()}`;
          if (id !== read.result) store.put(id, "deviceId");
        };
        transaction.oncomplete = () => resolve(id);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error ?? new Error("Offline storage write was aborted."));
      });
    } finally {
      db.close();
    }
  })().catch((error: unknown) => { deviceIdPromise = null; throw error; });
  return deviceIdPromise;
}

export async function idMap(): Promise<Record<string, string>> {
  return (await kvGet<Record<string, string>>("idMap")) ?? {};
}

export interface Provisioned { generatedAt: string; offlineUntil: string; policy: Record<string, unknown>; [key: string]: unknown }
export const provisioned = () => kvGet<Provisioned>("provision");

export const newLocalId = () => `local_${crypto.randomUUID()}`;

/** Queues one operation for upload; refuses what the user's role could not do online either. */
export async function enqueue(type: OfflineOpKind, payload: Record<string, unknown>, label: string, roles: readonly string[], localId?: string): Promise<QueuedOp> {
  if (!canQueueOffline(type, roles)) throw new Error("Your role cannot do this offline.");
  const op: QueuedOp = {
    opId: crypto.randomUUID(), type, deviceId: await deviceId(), localId: localId ?? null, clientCreatedAt: new Date().toISOString(),
    payload, status: "pending", attempts: 0, label,
  };
  const bad = validateOfflineEnvelope(op);
  if (bad) throw new Error(bad);
  await saveOp(op);
  notify();
  return op;
}

/** Removes the provisioned snapshot (today's patients) but keeps queued work. */
export async function dropProvision(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  await tx("kv", "readwrite", (s) => { s.delete("provision"); });
  notify();
}

/* ---- Offline unlock PIN --------------------------------------------------------------------
 * The inactivity lock must work without a connection, so it is unlocked with a PIN chosen when the
 * device is prepared. Only a salted PBKDF2-SHA-256 hash is stored. Five wrong attempts remove the
 * provisioned snapshot (queued work is kept; only this user's signed-in session can upload it).
 */
export const OFFLINE_PIN = /^\d{4,8}$/;
export const OFFLINE_PIN_MAX_FAILURES = 5;
const PIN_ITERATIONS = 150_000;

interface StoredPin { salt: string; hash: string; iterations: number; failures: number }

const toHex = (bytes: ArrayBuffer | Uint8Array) => Array.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (hex: string) => new Uint8Array((hex.match(/../g) ?? []).map((pair) => parseInt(pair, 16)));

async function derivePin(pin: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations }, key, 256);
  return toHex(bits);
}

export async function setOfflinePin(pin: string): Promise<void> {
  if (!OFFLINE_PIN.test(pin)) throw new Error("The offline PIN must be 4 to 8 digits.");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const stored: StoredPin = { salt: toHex(salt), hash: await derivePin(pin, salt, PIN_ITERATIONS), iterations: PIN_ITERATIONS, failures: 0 };
  await kvSet("pin", stored);
}

export async function hasOfflinePin(): Promise<boolean> {
  return Boolean(await kvGet<StoredPin>("pin"));
}

/** Checks the PIN; after too many failures the snapshot is removed and "wiped" is returned. */
export async function verifyOfflinePin(pin: string): Promise<"ok" | "wrong" | "wiped"> {
  const stored = await kvGet<StoredPin>("pin");
  if (!stored) return "wiped";
  const candidate = await derivePin(pin, fromHex(stored.salt), stored.iterations);
  let same = candidate.length === stored.hash.length;
  for (let i = 0; i < candidate.length; i += 1) same = same && candidate[i] === stored.hash[i];
  if (same) {
    if (stored.failures) await kvSet("pin", { ...stored, failures: 0 });
    return "ok";
  }
  const failures = stored.failures + 1;
  if (failures >= OFFLINE_PIN_MAX_FAILURES) {
    await tx("kv", "readwrite", (s) => { s.delete("pin"); s.delete("provision"); });
    notify();
    return "wiped";
  }
  await kvSet("pin", { ...stored, failures });
  return "wrong";
}

/** Registers this browser for offline use and downloads today's role-scoped work. */
export async function prepareDevice(label: string, pin?: string): Promise<Provisioned> {
  if (pin !== undefined) await setOfflinePin(pin);
  else if (!(await hasOfflinePin())) throw new Error("Choose an offline PIN first.");
  const id = await deviceId();
  await api("/offline/devices", { method: "POST", body: { deviceId: id, label, userAgent: navigator.userAgent.slice(0, 300) } });
  const data = await api<Provisioned>(`/offline/provision?deviceId=${encodeURIComponent(id)}`);
  await kvSet("provision", data);
  notify();
  return data;
}

/** Removes everything this browser holds for offline use (sign-out, revoked device, expiry). */
export async function wipeOfflineData(): Promise<void> {
  await new Promise<void>((resolve) => {
    if (typeof indexedDB === "undefined") { resolve(); return; }
    deviceIdPromise = null;
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = request.onerror = request.onblocked = () => resolve();
  });
  notify();
}

/** Drops the provisioned snapshot once the facility's maximum offline time has passed. */
export async function expireIfStale(now = Date.now()): Promise<boolean> {
  const data = await provisioned();
  if (!data || Date.parse(data.offlineUntil) > now) return false;
  await tx("kv", "readwrite", (s) => { s.delete("provision"); });
  notify();
  return true;
}

export interface SyncSummary { applied: number; conflict: number; rejected: number; retry: number; blocked: number; waiting: number; revoked?: boolean }

let running: Promise<SyncSummary> | null = null;

/** Uploads what is ready, parents first, in batches; one run at a time. */
export function syncNow(now = Date.now()): Promise<SyncSummary> {
  running ??= runSync(now).finally(() => { running = null; notify(); });
  return running;
}

async function runSync(now: number): Promise<SyncSummary> {
  const summary: SyncSummary = { applied: 0, conflict: 0, rejected: 0, retry: 0, blocked: 0, waiting: 0 };
  const device = await deviceId();
  const map = await idMap();
  for (let round = 0; round < 20; round += 1) {
    const all = await listQueued();
    const plan = planOfflineUpload(all, map);
    for (const op of plan.blocked) {
      if (op.status !== "blocked") await saveOp({ ...op, status: "blocked", message: "A record this depends on could not be synchronised." });
    }
    summary.blocked = plan.blocked.length;
    summary.waiting = plan.waiting.length;
    const due = plan.ready.filter((op) => !op.nextAttemptAt || op.nextAttemptAt <= now).slice(0, OFFLINE_MAX_OPS_PER_REQUEST);
    if (!due.length) break;
    const batch = due.map((op) => resolveOfflineRefs(op, map));
    let results: Array<{ opId: string; outcome: string; httpStatus: number; serverId?: string | null; message?: string | null }>;
    try {
      ({ results } = await api<{ results: typeof results }>("/offline/sync", {
        method: "POST",
        body: { deviceId: device, ops: batch.map(({ opId, type, deviceId: d, localId, clientCreatedAt, payload }) => ({ opId, type, deviceId: d, localId, clientCreatedAt, payload })) },
      }));
    } catch (error) {
      if (error instanceof ApiError && error.code === "device_revoked") {
        await wipeOfflineData();
        return { ...summary, revoked: true };
      }
      const status = error instanceof ApiError ? error.status : 0;
      if (classifyOfflineResponse(status) !== "retry") throw error;
      for (const op of due) {
        const attempts = op.attempts + 1;
        await saveOp({ ...op, status: "failed", attempts, nextAttemptAt: now + nextOfflineRetryDelay(attempts), message: "The server could not be reached." });
      }
      summary.retry += due.length;
      break;
    }
    const byId = new Map(due.map((op) => [op.opId, op]));
    for (const result of results) {
      const op = byId.get(result.opId);
      if (!op) continue;
      const attempts = op.attempts + 1;
      if (result.outcome === "applied") {
        if (op.localId && result.serverId) map[op.localId] = result.serverId;
        await saveOp({ ...op, status: "synced", attempts, serverId: result.serverId ?? null, message: null });
        summary.applied += 1;
      } else if (result.outcome === "retry") {
        await saveOp({ ...op, status: "failed", attempts, nextAttemptAt: now + nextOfflineRetryDelay(attempts), message: result.message ?? null });
        summary.retry += 1;
      } else {
        await saveOp({ ...op, status: result.outcome === "conflict" ? "conflict" : "rejected", attempts, message: result.message ?? null });
        summary[result.outcome === "conflict" ? "conflict" : "rejected"] += 1;
      }
    }
    await kvSet("idMap", map);
    if (summary.retry) break;
  }
  return summary;
}

/** Removes synchronised operations from the device (the server keeps the record). */
export async function clearSynced(): Promise<void> {
  for (const op of await listQueued()) {
    if (op.status === "synced") await tx("ops", "readwrite", (s) => { s.delete(op.opId); });
  }
  notify();
}

/**
 * Sign-out: the provisioned snapshot (today's patients) and uploaded operations are removed. Work not
 * yet uploaded stays so nothing clinical is lost; only this user's session can upload it.
 */
export async function onSignOut(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  await tx("kv", "readwrite", (s) => { s.delete("provision"); s.delete("pin"); });
  await clearSynced();
}

/** Discards one operation the user has reviewed (rejected, conflicting, blocked or exhausted). */
export async function discard(opId: string): Promise<void> {
  await tx("ops", "readwrite", (s) => { s.delete(opId); });
  notify();
}

export const isExhausted = (op: QueuedOp) => op.status === "failed" && op.attempts >= OFFLINE_MAX_ATTEMPTS;

const listeners = new Set<() => void>();
export function onOfflineChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function notify() {
  for (const listener of listeners) listener();
}

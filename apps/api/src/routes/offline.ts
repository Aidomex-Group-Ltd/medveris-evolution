import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  canQueueOffline, classifyOfflineResponse, OFFLINE_DEVICE_ID, OFFLINE_MAX_OPS_PER_REQUEST, offlineOpRequest,
  offlineServerId, pendingOfflineRefs, validateOfflineEnvelope, type OfflineOpKind,
} from "@medveris/domain";
import type { Tx } from "@medveris/db";
import { requireStaff, withStaffActor } from "../auth/middleware.js";
import { requestActor, requestAudit } from "../lib/actor.js";
import { writeAudit } from "../lib/audit.js";
import { AppError, ForbiddenError, NotFoundError, ValidationError } from "../lib/errors.js";
import { ensureMatch, parseJson } from "../lib/http.js";
import type { AppEnv } from "../types.js";

/**
 * Offline operation (HMS parity): device registration and revocation, the facility offline policy,
 * role-scoped provisioning of what a device may hold for today's work, and idempotent application of
 * operations queued on a device.
 *
 * Sync never trusts the device. Each operation is replayed as an internal request through the whole
 * API (session, CSRF, roles, RLS, validation) with the caller's current session, so a role removed
 * or a record changed while the device was offline is caught at upload time. The operation id is the
 * idempotency key: the primary key on sync_operations makes the claim exclusive, and a replay
 * returns the stored outcome instead of applying twice.
 */

/** Sends a request through the full application (all middleware), as the caller. */
export type InternalDispatch = (request: Request, c: Context<AppEnv>) => Promise<Response>;

const STALE_CLAIM_SECONDS = 120;
const DEVICE_ADMINS = ["facility_admin"];

const deviceSchema = z.object({ deviceId: z.string().regex(OFFLINE_DEVICE_ID), label: z.string().trim().max(120).optional().or(z.literal("")), userAgent: z.string().max(300).optional() });
const revokeSchema = z.object({ reason: z.string().trim().min(5).max(300) });
const policySchema = z.object({
  enabled: z.boolean(),
  maxOfflineHours: z.number().int().min(1).max(168),
  inactivityLockMinutes: z.number().int().min(1).max(240),
  allowOfflinePayments: z.boolean(),
  expectedVersion: z.number().int().min(0),
});
const syncSchema = z.object({ deviceId: z.string().regex(OFFLINE_DEVICE_ID), ops: z.array(z.unknown()).min(1).max(OFFLINE_MAX_OPS_PER_REQUEST) });

class DeviceRevokedError extends AppError {
  constructor() {
    super(403, "device_revoked", "This device is no longer authorised for offline use. Local offline data must be removed.");
  }
}

class OfflineDisabledError extends AppError {
  constructor() {
    super(403, "offline_disabled", "Offline use is switched off for this facility.");
  }
}

interface Policy { enabled: boolean; maxOfflineHours: number; inactivityLockMinutes: number; allowOfflinePayments: boolean; version: number }

async function policyFor(tx: Tx, tenantId: string): Promise<Policy> {
  const [row] = await tx`select * from offline_policies where tenant_id = ${tenantId}`;
  return {
    enabled: row ? Boolean(row.enabled) : true,
    maxOfflineHours: Number(row?.maxOfflineHours ?? 24),
    inactivityLockMinutes: Number(row?.inactivityLockMinutes ?? 15),
    allowOfflinePayments: row ? Boolean(row.allowOfflinePayments) : false,
    version: Number(row?.version ?? 0),
  };
}

/** The caller's own active device, or a refusal (unknown, someone else's, or revoked). */
async function ownDevice(tx: Tx, tenantId: string, userId: string, deviceId: string) {
  if (!OFFLINE_DEVICE_ID.test(deviceId)) throw new ValidationError("deviceId is invalid");
  const [device] = await tx`select * from offline_devices where id = ${deviceId} and tenant_id = ${tenantId}`;
  if (!device || String(device.userId) !== userId) throw new AppError(403, "device_unknown", "This device is not registered for your account");
  if (device.status !== "active") throw new DeviceRevokedError();
  return device;
}

export function createOfflineRoutes(dispatch: InternalDispatch) {
  const routes = new Hono<AppEnv>();

  routes.get("/offline/policy", async (c) => {
    requireStaff(c);
    const auth = c.get("auth")!;
    const policy = await withStaffActor(c, (tx) => policyFor(tx, auth.activeTenant!.id));
    return c.json({ policy });
  });

  routes.put("/offline/policy", async (c) => {
    requireStaff(c);
    if (!requestActor(c).roles.includes("facility_admin")) throw new ForbiddenError("The offline policy is set by a facility administrator");
    const auth = c.get("auth")!;
    const body = await parseJson(c, policySchema);
    const policy = await withStaffActor(c, async (tx) => {
      const current = await policyFor(tx, auth.activeTenant!.id);
      ensureMatch(body.expectedVersion, current.version);
      await tx`
        insert into offline_policies (tenant_id, enabled, max_offline_hours, inactivity_lock_minutes, allow_offline_payments, version, updated_by)
        values (${auth.activeTenant!.id}, ${body.enabled}, ${body.maxOfflineHours}, ${body.inactivityLockMinutes}, ${body.allowOfflinePayments}, 1, ${auth.user.id})
        on conflict (tenant_id) do update set enabled = excluded.enabled, max_offline_hours = excluded.max_offline_hours,
          inactivity_lock_minutes = excluded.inactivity_lock_minutes, allow_offline_payments = excluded.allow_offline_payments,
          version = offline_policies.version + 1, updated_by = excluded.updated_by, updated_at = now()
      `;
      await writeAudit(tx, c.get("deps").config, requestAudit(c, "offline.policy.update", { resourceType: "OfflinePolicy", resourceId: auth.activeTenant!.id, metadata: { ...body } }));
      return policyFor(tx, auth.activeTenant!.id);
    });
    return c.json({ policy });
  });

  /** Register (or re-confirm) this browser for offline use. */
  routes.post("/offline/devices", async (c) => {
    requireStaff(c);
    const auth = c.get("auth")!;
    const body = await parseJson(c, deviceSchema);
    const result = await withStaffActor(c, async (tx) => {
      const policy = await policyFor(tx, auth.activeTenant!.id);
      if (!policy.enabled) throw new OfflineDisabledError();
      const taken = () => new AppError(409, "device_taken", "This device id belongs to another account");
      const [existing] = await tx`select user_id, status from offline_devices where id = ${body.deviceId} and tenant_id = ${auth.activeTenant!.id}`;
      if (existing && String(existing.userId) !== auth.user.id) throw taken();
      if (existing?.status === "revoked") throw new DeviceRevokedError();
      if (existing) {
        await tx`update offline_devices set last_seen_at = now(), label = coalesce(${body.label || null}, label) where id = ${body.deviceId}`;
      } else {
        // The id is global: one held by another account or facility (invisible here) leaves nothing inserted.
        const [inserted] = await tx`
          insert into offline_devices (id, tenant_id, user_id, label, user_agent)
          values (${body.deviceId}, ${auth.activeTenant!.id}, ${auth.user.id}, ${body.label || null}, ${body.userAgent?.slice(0, 300) || null})
          on conflict (id) do nothing returning id
        `;
        if (!inserted) throw taken();
        await writeAudit(tx, c.get("deps").config, requestAudit(c, "offline.device.register", { resourceType: "OfflineDevice", resourceId: null, metadata: { deviceId: body.deviceId, label: body.label || null } }));
      }
      return { created: !existing, policy, offlineUntil: new Date(Date.now() + policy.maxOfflineHours * 3_600_000).toISOString() };
    });
    return c.json({ ok: true, deviceId: body.deviceId, policy: result.policy, offlineUntil: result.offlineUntil }, result.created ? 201 : 200);
  });

  /** Own devices; facility administrators see every device in the facility (?all=1). */
  routes.get("/offline/devices", async (c) => {
    requireStaff(c);
    const auth = c.get("auth")!;
    const all = c.req.query("all") === "1" && requestActor(c).roles.some((role) => DEVICE_ADMINS.includes(role));
    const rows = await withStaffActor(c, async (tx) => tx`
      select d.id, d.user_id, u.display_name as user_name, d.label, d.status, d.created_at, d.last_seen_at, d.last_sync_at, d.revoked_at, d.revoke_reason,
             (select count(*)::int from sync_operations s where s.device_id = d.id) as operations
        from offline_devices d join users u on u.id = d.user_id
       where d.tenant_id = ${auth.activeTenant!.id} and (${all} or d.user_id = ${auth.user.id})
       order by d.status, d.last_seen_at desc limit 500
    `);
    return c.json({ devices: rows });
  });

  routes.post("/offline/devices/:id/revoke", async (c) => {
    requireStaff(c);
    const auth = c.get("auth")!;
    const deviceId = c.req.param("id");
    if (!OFFLINE_DEVICE_ID.test(deviceId)) throw new ValidationError("deviceId is invalid");
    const body = await parseJson(c, revokeSchema);
    await withStaffActor(c, async (tx) => {
      const [device] = await tx`select user_id, status from offline_devices where id = ${deviceId} and tenant_id = ${auth.activeTenant!.id} for update`;
      if (!device) throw new NotFoundError("Device not found");
      const admin = requestActor(c).roles.some((role) => DEVICE_ADMINS.includes(role));
      if (String(device.userId) !== auth.user.id && !admin) throw new ForbiddenError("You can only revoke your own devices");
      if (device.status === "revoked") return;
      await tx`update offline_devices set status = 'revoked', revoked_at = now(), revoked_by = ${auth.user.id}, revoke_reason = ${body.reason} where id = ${deviceId}`;
      await writeAudit(tx, c.get("deps").config, requestAudit(c, "offline.device.revoke", { resourceType: "OfflineDevice", resourceId: null, metadata: { deviceId, ownerUserId: String(device.userId), reason: body.reason } }));
    });
    return c.json({ ok: true, deviceId, status: "revoked" });
  });

  /** The minimum the caller's role needs to keep working offline today (no directory download). */
  routes.get("/offline/provision", async (c) => {
    requireStaff(c);
    const auth = c.get("auth")!;
    const tenantId = auth.activeTenant!.id;
    const roles = requestActor(c).roles;
    const has = (...allowed: string[]) => roles.some((role) => allowed.includes(role));
    const deviceId = c.req.query("deviceId") ?? "";
    const out = await withStaffActor(c, async (tx) => {
      const device = await ownDevice(tx, tenantId, auth.user.id, deviceId);
      const policy = await policyFor(tx, tenantId);
      if (!policy.enabled) throw new OfflineDisabledError();
      const patientIds = new Set<string>();
      const data: Record<string, readonly unknown[]> = { appointments: [], worklist: [], medicines: [], invoices: [], patients: [] };
      if (has("receptionist", "records", "nurse", "midwife", "clinician", "specialist_clinician", "facility_admin")) {
        data.appointments = await tx`
          select id, patient_id, clinician_user_id, start_at, duration_minutes, reason, status from appointments
           where tenant_id = ${tenantId} and start_at >= date_trunc('day', now()) and start_at < date_trunc('day', now()) + interval '1 day'
             and status in ('scheduled', 'arrived') order by start_at limit 300
        `;
        for (const row of data.appointments as Array<{ patientId: string }>) patientIds.add(String(row.patientId));
      }
      if (has("nurse", "midwife", "clinician", "specialist_clinician")) {
        data.worklist = await tx`
          select id, patient_id, state, type, reason, opened_at, version from encounters
           where tenant_id = ${tenantId} and state in ('arrived', 'triaged', 'in-progress') order by opened_at limit 200
        `;
        for (const row of data.worklist as Array<{ patientId: string }>) patientIds.add(String(row.patientId));
      }
      if (has("clinician", "specialist_clinician", "nurse")) {
        data.medicines = await tx`select id, name, strength, form, route from medicines where tenant_id = ${tenantId} order by name limit 1000`;
      }
      if (has("finance", "facility_admin") && policy.allowOfflinePayments) {
        data.invoices = await tx`
          select i.id, i.number, i.patient_id, i.status, i.currency, i.created_at,
                 coalesce((select sum(ii.amount) from invoice_items ii where ii.invoice_id = i.id and ii.released_at is null), 0)::float8 as total,
                 coalesce((select sum(p.amount) from payments p where p.invoice_id = i.id and p.reversed_at is null), 0)::float8 as paid
            from invoices i
           where i.tenant_id = ${tenantId} and i.status in ('open', 'part-paid') and i.created_at >= now() - interval '7 days' order by i.created_at desc limit 300
        `;
        for (const row of data.invoices as Array<{ patientId: string }>) patientIds.add(String(row.patientId));
      }
      const ids = [...patientIds].slice(0, 500);
      if (ids.length) {
        data.patients = await tx`
          select p.id, p.public_id, p.patient_number, p.given_name, p.family_name, p.date_of_birth, p.sex,
                 array(select name from app.patient_active_allergy_names(p.id) order by name) as allergies
            from patients p join tenant_patient_links l on l.patient_id = p.id and l.tenant_id = ${tenantId}
           where p.id = any(${ids}::uuid[])
        `;
      }
      await tx`update offline_devices set last_seen_at = now() where id = ${device.id}`;
      await writeAudit(tx, c.get("deps").config, requestAudit(c, "offline.provision", { resourceType: "OfflineDevice", resourceId: null, metadata: { deviceId, patients: data.patients!.length } }));
      return { policy, generatedAt: new Date().toISOString(), offlineUntil: new Date(Date.now() + policy.maxOfflineHours * 3_600_000).toISOString(), ...data };
    });
    return c.json(out);
  });

  /** Applies queued operations, each exactly once, through the normal endpoints. */
  routes.post("/offline/sync", async (c) => {
    requireStaff(c);
    const auth = c.get("auth")!;
    const tenantId = auth.activeTenant!.id;
    const roles = requestActor(c).roles;
    const body = await parseJson(c, syncSchema);
    const policy = await withStaffActor(c, async (tx) => {
      await ownDevice(tx, tenantId, auth.user.id, body.deviceId);
      const current = await policyFor(tx, tenantId);
      if (!current.enabled) throw new OfflineDisabledError();
      return current;
    });

    const results: Array<Record<string, unknown>> = [];
    for (const raw of body.ops) {
      const op = raw as { opId: string; type: string; deviceId: string; localId?: string | null; clientCreatedAt: string; payload: Record<string, unknown> };
      const opId = String((raw as { opId?: unknown })?.opId ?? "");
      const bad = validateOfflineEnvelope(raw) ?? (op.deviceId !== body.deviceId ? "deviceId does not match this device." : null);
      if (bad) { results.push({ opId, outcome: "rejected", httpStatus: 400, message: bad }); continue; }
      if (pendingOfflineRefs(op).length) {
        results.push({ opId, outcome: "rejected", httpStatus: 422, message: "The operation still refers to a record that has not been synchronised." });
        continue;
      }
      const type = op.type as OfflineOpKind;

      // Claim the operation id, or return the stored outcome of an earlier upload.
      const claim = await withStaffActor(c, async (tx) => {
        const [inserted] = await tx`
          insert into sync_operations (op_id, tenant_id, device_id, user_id, op_type, local_id, status, client_created_at)
          values (${opId}, ${tenantId}, ${body.deviceId}, ${auth.user.id}, ${type}, ${op.localId ?? null}, 'pending', ${new Date(op.clientCreatedAt)})
          on conflict (op_id) do nothing returning op_id
        `;
        if (inserted) return { claimed: true as const };
        const [prior] = await tx`select * from sync_operations where op_id = ${opId}`;
        // Not visible under RLS means another user or facility owns this id.
        if (!prior || String(prior.userId) !== auth.user.id || prior.deviceId !== body.deviceId) {
          return { result: { opId, outcome: "rejected", httpStatus: 409, message: "Operation id already used by another device." } };
        }
        if (prior.status !== "pending") {
          return { result: { opId, outcome: prior.status, httpStatus: prior.httpStatus, serverId: prior.serverId, data: prior.result, message: prior.error, replayed: true } };
        }
        // A claim left by a request that stopped part-way is taken over only once it is clearly stale.
        const [taken] = await tx`
          update sync_operations set received_at = now()
           where op_id = ${opId} and status = 'pending' and received_at < now() - make_interval(secs => ${STALE_CLAIM_SECONDS}) returning op_id
        `;
        if (!taken) return { result: { opId, outcome: "retry", httpStatus: 423, message: "This operation is being applied by another request." } };
        return { claimed: true as const };
      });
      if ("result" in claim) { results.push(claim.result!); continue; }

      const finish = (outcome: string, httpStatus: number, serverId: string | null, data: unknown, message: string | null) => withStaffActor(c, async (tx) => {
        await tx`
          update sync_operations set status = ${outcome}, http_status = ${httpStatus}, server_id = ${serverId}, result = ${data == null ? null : tx.json(data as never)},
            error = ${message}, applied_at = now() where op_id = ${opId}
        `;
      });

      if (!canQueueOffline(type, roles)) {
        const message = `Your role cannot perform ${type} offline.`;
        await finish("rejected", 403, null, null, message);
        results.push({ opId, outcome: "rejected", httpStatus: 403, message });
        continue;
      }
      if (type === "payment.cash" && !policy.allowOfflinePayments) {
        const message = "Offline payments are switched off for this facility.";
        await finish("rejected", 403, null, null, message);
        results.push({ opId, outcome: "rejected", httpStatus: 403, message });
        continue;
      }

      let status = 500;
      let json: Record<string, any> | null = null;
      try {
        const request = offlineOpRequest(type, op.payload);
        const payload = type === "payment.cash"
          ? { ...request.body, notes: `Collected offline ${op.clientCreatedAt}. ${String(request.body.notes ?? "")}`.trim().slice(0, 2000) }
          : request.body;
        const url = new URL(`/api/v1${request.path}`, c.req.url);
        const csrfHeader = c.get("deps").config.csrfHeader;
        const headers = new Headers({ "content-type": "application/json", accept: "application/json", "idempotency-key": `offline-${opId}` });
        for (const name of ["cookie", csrfHeader, "user-agent", "cf-connecting-ip", "x-forwarded-for"]) {
          const value = c.req.header(name);
          if (value) headers.set(name, value);
        }
        const response = await dispatch(new Request(url, { method: request.method, headers, body: JSON.stringify(payload) }), c);
        status = response.status;
        json = await response.json().catch(() => null) as Record<string, any> | null;
      } catch (error) {
        status = error instanceof Error && /synchronised record/.test(error.message) ? 422 : 500;
        json = { error: { message: status === 422 ? error instanceof Error ? error.message : "Invalid operation" : "The server could not apply this operation." } };
      }
      const outcome = classifyOfflineResponse(status);
      const message = outcome === "applied" ? null : String(json?.error?.message ?? "").slice(0, 500) || null;
      if (outcome === "retry") {
        // Transient: release the claim (kept pending, marked stale) so the device retries with the same id.
        await withStaffActor(c, async (tx) => tx`update sync_operations set received_at = 'epoch' where op_id = ${opId} and status = 'pending'`);
        results.push({ opId, outcome, httpStatus: status, message: message ?? "Temporary server error." });
        continue;
      }
      const serverId = outcome === "applied" ? offlineServerId(type, json) : null;
      const data = outcome === "applied" ? json : json?.error ? { code: json.error.code, details: json.error.details ?? null } : null;
      await finish(outcome, status, serverId, data, message);
      results.push({ opId, outcome, httpStatus: status, serverId, data, message });
    }

    await withStaffActor(c, async (tx) => {
      await tx`update offline_devices set last_sync_at = now(), last_seen_at = now() where id = ${body.deviceId}`;
      const summary = results.reduce<Record<string, number>>((acc, row) => ({ ...acc, [String(row.outcome)]: (acc[String(row.outcome)] ?? 0) + 1 }), {});
      await writeAudit(tx, c.get("deps").config, requestAudit(c, "offline.sync", { resourceType: "OfflineDevice", resourceId: null, metadata: { deviceId: body.deviceId, ...summary } }));
    });
    return c.json({ results });
  });

  /** Sync record: own operations, or every device's for facility administrators (?all=1). */
  routes.get("/offline/sync-log", async (c) => {
    requireStaff(c);
    const auth = c.get("auth")!;
    const all = c.req.query("all") === "1" && requestActor(c).roles.some((role) => DEVICE_ADMINS.includes(role));
    const rows = await withStaffActor(c, async (tx) => tx`
      select s.op_id, s.device_id, s.user_id, u.display_name as user_name, s.op_type, s.local_id, s.server_id, s.status, s.http_status, s.error,
             s.client_created_at, s.received_at, s.applied_at
        from sync_operations s join users u on u.id = s.user_id
       where s.tenant_id = ${auth.activeTenant!.id} and (${all} or s.user_id = ${auth.user.id})
       order by s.received_at desc limit 300
    `);
    return c.json({ operations: rows });
  });

  return routes;
}

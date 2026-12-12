import { Hono } from "hono";
import {
  telehealthCompleteSchema,
  telehealthConsentSchema,
  telehealthSessionSchema,
  uuidSchema,
} from "@medveris/contracts";
import { assertWardAccess } from "@medveris/authz";
import { jitsiJoinUrl, SANDBOX_JITSI_BASE_URL, telehealthMayJoin, telehealthMediaRole, telehealthRoomName } from "@medveris/domain";
import type { Tx } from "@medveris/db";
import { requirePatient, requireStaff, withActor, withStaffActor } from "../auth/middleware.js";
import { requestActor, requestAudit, requireRows } from "../lib/actor.js";
import { parseJson } from "../lib/http.js";
import { writeAudit } from "../lib/audit.js";
import { AppError, ConflictError, NotFoundError, ValidationError } from "../lib/errors.js";
import { integrationStatus, isIntegrationOperational } from "../integrations/registry.js";
import { assertAdapterOperational } from "../integrations/adapter-guard.js";
import { signJitsiToken, type JitsiRole } from "../integrations/jitsi-token.js";
import type { AppConfig } from "../config.js";
import type { AppEnv } from "../types.js";

export const telehealthRoutes = new Hono<AppEnv>();

/** The Jitsi server for this deployment: the configured server, or the public one in sandbox mode. */
function mediaBaseUrl(config: AppConfig): string {
  // In live mode without JITSI_BASE_URL the registry reports the integration misconfigured and every
  // join is refused with 503 before this runs, so the public server is only ever used in sandbox mode.
  return config.telemedicine.baseUrl ?? SANDBOX_JITSI_BASE_URL;
}

/**
 * The join link for one participant. With token authentication configured (always, in live mode) the
 * link carries a short-lived token bound to this room and role; the public sandbox server gets none.
 */
async function joinLink(config: AppConfig, room: string, participant: { userId: string; displayName: string | null; role: JitsiRole }) {
  const baseUrl = mediaBaseUrl(config);
  const jwtConfig = config.telemedicine.jwt;
  const useToken = jwtConfig !== null && new URL(baseUrl).origin !== SANDBOX_JITSI_BASE_URL;
  const issued = useToken
    ? await signJitsiToken(jwtConfig, { room, role: participant.role, user: { id: participant.userId, name: participant.displayName } })
    : null;
  const joinUrl = jitsiJoinUrl(baseUrl, room, { displayName: participant.displayName, subject: "Medveris consultation", jwt: issued?.token ?? null });
  return {
    joinUrl,
    auth: issued ? "jwt" as const : "none" as const,
    role: participant.role,
    tokenExpiresAt: issued ? issued.expiresAt.toISOString() : null,
    // Audit evidence only: the token id and lifetime, never the token itself.
    audit: issued ? { mediaAuth: "jwt", jitsiRole: participant.role, tokenId: issued.jti, tokenExpiresAt: issued.expiresAt.toISOString() } : { mediaAuth: "none", jitsiRole: participant.role },
  };
}

/** What the page shows about the media connection: whether joining works and the plain-language mode. */
function mediaAdapter(config: AppConfig) {
  const status = integrationStatus(config, "telemedicine");
  return { configured: isIntegrationOperational(config, "telemedicine"), provider: "jitsi", mode: status.mode, label: status.modeLabel, reason: status.reason };
}

/** Assigns the session's room the first time it is needed; the name is the only secret in the link. */
async function ensureRoom(tx: Tx, sessionId: string, current: string | null): Promise<string> {
  if (current) return current;
  const room = telehealthRoomName(crypto.getRandomValues(new Uint8Array(16)));
  const [row] = await tx`
    update telehealth_sessions set media_room = coalesce(media_room, ${room}), media_provider = 'jitsi' where id = ${sessionId} returning media_room
  `;
  return String(row!.mediaRoom);
}

class JoinRefusedError extends AppError {
  constructor(code: string, reason: string) {
    super(409, "telehealth_join_refused", reason, { reason: code });
  }
}

telehealthRoutes.get("/telehealth/sessions", async (c) => {
  requireStaff(c);
  assertWardAccess(requestActor(c));
  const auth = c.get("auth")!;
  const rows = await withStaffActor(c, async (tx) => tx`
    select s.*, p.public_id, p.patient_number, p.given_name, p.family_name, u.display_name as clinician_name,
           (select tc.consent from telehealth_consents tc where tc.session_id = s.id order by tc.created_at desc limit 1) as latest_consent
      from telehealth_sessions s join patients p on p.id = s.patient_id join users u on u.id = s.clinician_user_id
     where s.tenant_id = ${auth.activeTenant!.id} order by s.scheduled_at desc limit 200
  `);
  return c.json({ sessions: rows, adapter: mediaAdapter(c.get("deps").config) });
});

telehealthRoutes.post("/telehealth/sessions", async (c) => {
  requireStaff(c);
  assertWardAccess(requestActor(c));
  const auth = c.get("auth")!;
  const body = await parseJson(c, telehealthSessionSchema);
  const id = crypto.randomUUID();
  await withStaffActor(c, async (tx) => {
    const linked = await tx`select 1 from tenant_patient_links where tenant_id = ${auth.activeTenant!.id} and patient_id = ${body.patientId}`;
    if (!linked[0]) throw new ValidationError("Patient is not linked to this facility");
    const clinician = await tx`
      select 1 from memberships where tenant_id = ${auth.activeTenant!.id} and user_id = ${body.clinicianUserId}
         and status = 'active' and roles && ARRAY['clinician','nurse']
    `;
    if (!clinician[0]) throw new ValidationError("The selected clinician is not an active clinical member");
    if (body.appointmentId) {
      const appointment = await tx`
        select 1 from appointments where id = ${body.appointmentId} and patient_id = ${body.patientId} and tenant_id = ${auth.activeTenant!.id}
      `;
      if (!appointment[0]) throw new ValidationError("The appointment does not belong to this patient");
    }
    await tx`
      insert into telehealth_sessions (id, tenant_id, appointment_id, patient_id, clinician_user_id, scheduled_at, created_by)
      values (${id}, ${auth.activeTenant!.id}, ${body.appointmentId ?? null}, ${body.patientId}, ${body.clinicianUserId},
        ${new Date(body.scheduledAt)}, ${auth.user.id})
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "telehealth.session.create", {
      subjectPatientId: body.patientId, resourceType: "TelehealthSession", resourceId: id,
      metadata: { clinicianUserId: body.clinicianUserId, adapterAvailable: isIntegrationOperational(c.get("deps").config, "telemedicine") },
    }));
  });
  return c.json({ ok: true, session: { id } }, 201);
});

telehealthRoutes.get("/telehealth/sessions/:id", async (c) => {
  requireStaff(c);
  assertWardAccess(requestActor(c));
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const data = await withStaffActor(c, async (tx) => {
    const session = await requireRows(await tx`
      select s.*, p.public_id, p.patient_number, p.given_name, p.family_name, u.display_name as clinician_name
        from telehealth_sessions s join patients p on p.id = s.patient_id join users u on u.id = s.clinician_user_id
       where s.id = ${id} and s.tenant_id = ${auth.activeTenant!.id}
    `, "Telehealth session not found");
    const consents = await tx`select * from telehealth_consents where session_id = ${id} order by created_at desc`;
    return { session, consents, adapter: mediaAdapter(c.get("deps").config) };
  });
  await withStaffActor(c, async (tx) => writeAudit(tx, c.get("deps").config, requestAudit(c, "telehealth.session.read", {
    subjectPatientId: String(data.session.patientId), resourceType: "TelehealthSession", resourceId: id,
  })));
  return c.json(data);
});

telehealthRoutes.post("/telehealth/sessions/:id/consent", async (c) => {
  requireStaff(c);
  assertWardAccess(requestActor(c));
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, telehealthConsentSchema);
  await withStaffActor(c, async (tx) => {
    const session = await requireRows(await tx`
      select id, patient_id, status, media_room from telehealth_sessions where id = ${id} and tenant_id = ${auth.activeTenant!.id} for update
    `, "Telehealth session not found");
    if (!["scheduled", "consented"].includes(String(session.status))) throw new ConflictError("Consent is closed for this session");
    if (!body.consent) throw new ValidationError("Telehealth cannot proceed without patient consent");
    await tx`
      insert into telehealth_consents (id, tenant_id, session_id, consent, notes, recorded_by)
      values (${crypto.randomUUID()}, ${auth.activeTenant!.id}, ${id}, ${body.consent}, ${body.notes || null}, ${auth.user.id})
    `;
    await tx`update telehealth_sessions set status = 'consented', version = version + 1 where id = ${id}`;
    // The room exists from consent onwards so the patient can join inside the window before the clinician.
    await ensureRoom(tx, id, (session.mediaRoom as string | null) ?? null);
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "telehealth.consent.record", {
      subjectPatientId: String(session.patientId), resourceType: "TelehealthSession", resourceId: id,
    }));
  });
  return c.json({ ok: true });
});

/** Staff join: the clinician opens the room while the session is consented or live (and may rejoin). */
telehealthRoutes.post("/telehealth/sessions/:id/join", async (c) => {
  requireStaff(c);
  assertWardAccess(requestActor(c));
  const deps = c.get("deps");
  const config = deps.config;
  await assertAdapterOperational(deps.sql, config, "telemedicine", "telehealth.session.join",
    "no media session was started; session records remain available without a media link");
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const media = await withStaffActor(c, async (tx) => {
    const session = await requireRows(await tx`
      select id, patient_id, clinician_user_id, status, scheduled_at, media_room from telehealth_sessions where id = ${id} and tenant_id = ${auth.activeTenant!.id} for update
    `, "Telehealth session not found");
    const may = telehealthMayJoin(session.scheduledAt as Date, String(session.status), "staff");
    if (!may.ok) throw new JoinRefusedError(may.code, may.reason);
    const room = await ensureRoom(tx, id, (session.mediaRoom as string | null) ?? null);
    const rejoin = session.status === "in-progress";
    if (!rejoin) await tx`update telehealth_sessions set status = 'in-progress', version = version + 1, started_at = now() where id = ${id}`;
    const role = telehealthMediaRole({ kind: "staff", isAssignedClinician: String(session.clinicianUserId) === auth.user.id, roles: auth.activeTenant!.roles });
    const link = await joinLink(config, room, { userId: auth.user.id, displayName: auth.user.displayName ?? null, role });
    await writeAudit(tx, config, requestAudit(c, rejoin ? "telehealth.session.rejoin" : "telehealth.session.join", {
      subjectPatientId: String(session.patientId), resourceType: "TelehealthSession", resourceId: id, metadata: link.audit,
    }));
    return { configured: true, provider: "jitsi", mode: mediaAdapter(config).mode, joinUrl: link.joinUrl, auth: link.auth, role: link.role, tokenExpiresAt: link.tokenExpiresAt };
  });
  return c.json({ ok: true, media });
});

telehealthRoutes.post("/telehealth/sessions/:id/complete", async (c) => {
  requireStaff(c);
  assertWardAccess(requestActor(c));
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, telehealthCompleteSchema);
  await withStaffActor(c, async (tx) => {
    const session = await requireRows(await tx`
      select id, patient_id, status from telehealth_sessions where id = ${id} and tenant_id = ${auth.activeTenant!.id} for update
    `, "Telehealth session not found");
    if (!["in-progress", "consented"].includes(String(session.status))) throw new ConflictError("Only open sessions can be completed");
    if (session.status === "consented" && body.connectionStatus === "completed") {
      throw new ConflictError("A session that never joined cannot be marked completed");
    }
    await tx`
      update telehealth_sessions set status = ${body.connectionStatus}, version = version + 1,
        connection_status = ${body.connectionStatus}, notes = ${body.notes || null}, ended_at = now() where id = ${id}
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, `telehealth.session.${body.connectionStatus}`, {
      subjectPatientId: String(session.patientId), resourceType: "TelehealthSession", resourceId: id,
    }));
  });
  return c.json({ ok: true });
});

telehealthRoutes.get("/telehealth/sessions/:id/participants", async (c) => {
  requireStaff(c);
  assertWardAccess(requestActor(c));
  const auth = c.get("auth")!;
  const id = uuidSchema.parse(c.req.param("id"));
  const row = await withStaffActor(c, async (tx) => tx`
    select s.id, s.clinician_user_id, u.display_name as clinician_name, s.patient_id, p.public_id
      from telehealth_sessions s join users u on u.id = s.clinician_user_id join patients p on p.id = s.patient_id
     where s.id = ${id} and s.tenant_id = ${auth.activeTenant!.id}
  `);
  if (!row[0]) throw new NotFoundError("Telehealth session not found");
  return c.json({ participants: [
    { role: "clinician", userId: row[0].clinicianUserId, name: row[0].clinicianName },
    { role: "patient", publicId: row[0].publicId },
  ] });
});

// ---------------------------------------------------------------- patient portal

/** The patient's own video consultations, with whether each can be joined now. */
telehealthRoutes.get("/me/telehealth", async (c) => {
  const auth = requirePatient(c);
  const config = c.get("deps").config;
  const rows = await withActor(c, async (tx) => tx`
    select s.id, s.tenant_id, t.name as facility_name, s.scheduled_at, s.status
      from telehealth_sessions s join tenants t on t.id = s.tenant_id
     where s.patient_id = ${auth.patientId} order by s.scheduled_at desc limit 50
  `);
  const operational = isIntegrationOperational(config, "telemedicine");
  return c.json({
    available: operational,
    sessions: rows.map((row) => {
      const may = telehealthMayJoin(row.scheduledAt as Date, String(row.status), "patient");
      return { id: row.id, facilityName: row.facilityName, scheduledAt: row.scheduledAt, status: row.status, canJoin: operational && may.ok, reason: may.ok ? null : may.reason };
    }),
  });
});

/** The patient joins their own consultation, only inside the join window, once the room exists. */
telehealthRoutes.post("/me/telehealth/:id/join", async (c) => {
  const auth = requirePatient(c);
  const deps = c.get("deps");
  await assertAdapterOperational(deps.sql, deps.config, "telemedicine", "telehealth.session.join_self", "no media link was issued");
  const id = uuidSchema.parse(c.req.param("id"));
  const media = await withActor(c, async (tx) => {
    const [session] = await tx`select id, tenant_id, status, scheduled_at, media_room from telehealth_sessions where id = ${id} and patient_id = ${auth.patientId}`;
    if (!session) throw new NotFoundError("Video consultation not found");
    const may = telehealthMayJoin(session.scheduledAt as Date, String(session.status), "patient");
    if (!may.ok) throw new JoinRefusedError(may.code, may.reason);
    if (!session.mediaRoom) throw new JoinRefusedError("no_room", "The clinic has not opened the video room yet.");
    // Patients are never moderators: they cannot mute, remove or lock out the clinician.
    const link = await joinLink(deps.config, String(session.mediaRoom), { userId: auth.user.id, displayName: auth.user.displayName ?? null, role: telehealthMediaRole({ kind: "patient" }) });
    await writeAudit(tx, deps.config, {
      actorKind: "patient", actorUserId: auth.user.id, subjectPatientId: auth.patientId,
      action: "telehealth.session.join_self", resourceType: "TelehealthSession", resourceId: id, metadata: { facilityId: String(session.tenantId), ...link.audit },
    });
    return { provider: "jitsi", joinUrl: link.joinUrl, auth: link.auth, role: link.role, tokenExpiresAt: link.tokenExpiresAt };
  });
  return c.json({ ok: true, media });
});

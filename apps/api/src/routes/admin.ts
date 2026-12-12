import { Hono, type Context } from "hono";
import { randomToken, sha256Hex } from "@medveris/auth";
// z is imported locally from zod for schema validation
import { z } from "zod";
import { createInvitationSchema, dicomwebVerifySchema, updateMembershipSchema, uuidSchema } from "@medveris/contracts";
import { assertMembershipAdmin, type ActorContext, type Role } from "@medveris/authz";
import type { Tx } from "@medveris/db";
import { isPlatformOperator, requireStaff, withPlatformActor, withStaffActor } from "../auth/middleware.js";
import { requireRecentMfa } from "../lib/authorization.js";
import { auditMeta, parseJson } from "../lib/http.js";
import { writeAudit } from "../lib/audit.js";
import { AppError, ConflictError, ForbiddenError, NotFoundError, ValidationError, correlationId } from "../lib/errors.js";
import type { AppConfig } from "../config.js";
import { createPlatformRoleRequest, approvePlatformRoleRequest, denyPlatformRoleRequest, cancelPlatformRoleRequest, revokePlatformRoleGrant, legacyGrantPlatformRole, legacyRevokePlatformRole } from "../lib/platform-roles.js";
import { adminInvitationStatus, assertInvitable, INVITATION_TTL_MS, invitationEmail } from "../services/invitations.js";
import { assertStaffCapacity, staffSeatUsage, workspaceCapacity } from "../services/capacity.js";
import { integrationConfigurationProblems, integrationCapabilities, integrationLifecycle, integrationStatus, listIntegrations, requireIntegrationId, VERIFICATION_REQUIRED, type IntegrationId } from "../integrations/registry.js";
import { dicomwebClientFor } from "../integrations/dicomweb.js";
import { loadVerifications, recordVerification, runDicomwebVerification } from "../integrations/verification.js";
import { runNhfrVerification } from "../integrations/nhfr-verification.js";
import { ledgerConfigProblems, ledgerAnchorClientFor, checkpointAnchorDigest } from "../integrations/ledger-anchoring.js";
import { runAiVerification } from "../integrations/ai-verification.js";
import { UNAVAILABLE_LABEL } from "../terminology/unavailable.js";
import { createLiveOllamaClient } from "../integrations/ollama.js";
import type { AppEnv } from "../types.js";

export const adminRoutes = new Hono<AppEnv>();

/** Roles a department administrator may grant inside their own department. */
const DEPARTMENT_DELEGABLE: ReadonlySet<string> = new Set([
  "unit_lead", "staff", "report_viewer", "receptionist", "nurse", "midwife", "clinician", "specialist_clinician",
  "diagnostic_practitioner", "department_lead", "pharmacist", "laboratory", "lab_validator", "radiology", "radiographer",
  "radiologist", "ward_manager", "records", "theatre", "housekeeping", "porter", "mortuary", "cssd", "biomedical",
]);
const SCOPE_REQUIRED: ReadonlySet<string> = new Set(["department_admin", "unit_lead"]);

type Manager = { kind: "facility"; owner: boolean } | { kind: "department"; departmentId: string };

/** Facility administrators manage every membership; department administrators manage their own department only. */
function membershipManager(c: Parameters<typeof withStaffActor>[0]): Manager {
  const auth = requireStaff(c);
  const roles = auth.activeTenant!.roles as string[];
  if (roles.includes("facility_admin")) return { kind: "facility", owner: roles.includes("owner") };
  const departmentId = auth.activeTenant!.scope?.departmentId;
  if (roles.includes("department_admin") && departmentId) return { kind: "department", departmentId };
  throw new ForbiddenError("Facility or department administrator permission is required");
}

interface Scope { scopeDepartmentId?: string | null; scopeUnitId?: string | null }

/** Normalises and checks the department/unit scope for a role grant by this manager. */
async function checkedScope(tx: Tx, tenantId: string, manager: Manager, roles: string[], scope: Scope): Promise<{ departmentId: string | null; unitId: string | null }> {
  let departmentId = scope.scopeDepartmentId ?? null;
  const unitId = scope.scopeUnitId ?? null;
  if (unitId) {
    const [unit] = await tx`select department_id from units where id = ${unitId} and tenant_id = ${tenantId}`;
    if (!unit) throw new ValidationError("The unit does not belong to this facility");
    if (departmentId && departmentId !== unit.departmentId) throw new ValidationError("The unit does not belong to the selected department");
    departmentId = String(unit.departmentId);
  }
  if (departmentId) {
    const [department] = await tx`select 1 from departments where id = ${departmentId} and tenant_id = ${tenantId}`;
    if (!department) throw new ValidationError("The department does not belong to this facility");
  }
  if (manager.kind === "department") {
    const refused = roles.filter((role) => !DEPARTMENT_DELEGABLE.has(role));
    if (refused.length) throw new ForbiddenError(`A department administrator cannot grant ${refused.join(", ")}`);
    departmentId = departmentId ?? manager.departmentId;
    if (departmentId !== manager.departmentId) throw new ForbiddenError("You can only grant access within your own department");
  }
  if (roles.includes("unit_lead") && !unitId) throw new ValidationError("A unit lead needs the unit they lead");
  if (roles.some((role) => SCOPE_REQUIRED.has(role)) && !departmentId) throw new ValidationError("Department administrators need the department they administer");
  if (manager.kind === "facility" && roles.includes("owner") && !manager.owner) throw new ForbiddenError("Only an owner can grant ownership");
  return { departmentId, unitId };
}

async function ownerCount(tx: Tx, tenantId: string): Promise<number> {
  const [row] = await tx`select count(*)::int as n from memberships where tenant_id = ${tenantId} and status = 'active' and 'owner' = any(roles)`;
  return Number(row?.n ?? 0);
}

function actor(c: Parameters<typeof withStaffActor>[0]): ActorContext {
  const auth = requireStaff(c);
  return {
    userId: auth.user.id,
    roles: auth.activeTenant?.roles ?? [],
    tenantId: auth.activeTenant?.id ?? null,
    patientId: auth.patientId,
    mfaVerified: auth.mfaVerified,
    mfaEnrolled: Boolean(auth.user.mfaEnrolledAt),
    platformRoles: auth.platformRoles,
  };
}

adminRoutes.get("/memberships", async (c) => {
  const auth = c.get("auth")!;
  const manager = membershipManager(c);
  const departmentId = manager.kind === "department" ? manager.departmentId : null;
  const rows = await withStaffActor(c, async (tx) => tx`
    select m.id, m.roles, m.status, m.created_at, m.scope_department_id, m.scope_unit_id, d.name as scope_department_name, un.name as scope_unit_name,
           u.id as user_id, u.display_name, u.email, u.email_verified_at, u.mfa_enrolled_at
      from memberships m join users u on u.id = m.user_id
      left join departments d on d.id = m.scope_department_id
      left join units un on un.id = m.scope_unit_id
     where m.tenant_id = ${auth.activeTenant!.id}
       and (${departmentId}::uuid is null or m.scope_department_id = ${departmentId}::uuid)
     order by m.created_at
  `);
  return c.json({ memberships: rows, manager: manager.kind, delegableRoles: manager.kind === "department" ? [...DEPARTMENT_DELEGABLE] : null });
});

adminRoutes.post("/invitations", async (c) => {
  const auth = c.get("auth")!;
  const manager = membershipManager(c);
  const deps = c.get("deps");
  const body = await parseJson(c, createInvitationSchema);
  const refused = assertInvitable(body.roles);
  if (refused) throw new ValidationError(refused);
  const tenantId = auth.activeTenant!.id;
  const limits = await workspaceCapacity(deps.sql, tenantId);
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
  const facilityName = await withStaffActor(c, async (tx) => {
    const [facility] = await tx`select name, status from tenants where id = ${tenantId} for update`;
    if (facility?.status !== "active") throw new ValidationError("This facility is not active and cannot onboard staff");
    const seatUsage = await staffSeatUsage(tx, tenantId, limits.staffLimit, { excludeEmail: body.email });
    assertStaffCapacity(seatUsage, 1);
    const scope = await checkedScope(tx, tenantId, manager, body.roles, body);
    const member = await tx`
      select m.roles from memberships m join users u on u.id = m.user_id
       where m.tenant_id = ${tenantId} and m.status = 'active' and lower(u.email) = ${body.email}`;
    if (member[0] && body.roles.every((role) => (member[0]!.roles as string[]).includes(role))) {
      throw new ConflictError("This person is already an active member with these roles");
    }
    const superseded = await tx`
      update invitations set revoked_at = now(), revoked_by = ${auth.user.id}
       where tenant_id = ${tenantId} and lower(email) = ${body.email}
         and accepted_at is null and revoked_at is null and declined_at is null
       returning id`;
    await tx`
      insert into invitations (id, tenant_id, email, roles, token_hash, invited_by, expires_at, scope_department_id, scope_unit_id)
      values (${id}, ${tenantId}, ${body.email}, ${body.roles}, ${tokenHash}, ${auth.user.id}, ${expiresAt}, ${scope.departmentId}, ${scope.unitId})
    `;
    await writeAudit(tx, deps.config, {
      tenantId,
      actorKind: "staff",
      actorUserId: auth.user.id,
      actorRoles: auth.activeTenant!.roles,
      action: "membership.invite",
      resourceType: "Invitation",
      resourceId: id,
      ...auditMeta(c),
      metadata: { roles: body.roles, emailDomain: body.email.split("@")[1], supersedes: superseded.map((row) => row.id), scope },
    });
    return String(facility.name);
  });
  const delivery = await deps.email.send({ to: body.email, ...invitationEmail({ origin: deps.config.origin, facilityName, token, expiresAt }) });
  await withStaffActor(c, async (tx) => tx`update invitations set delivery_status = ${delivery.delivered ? "delivered" : "failed"} where id = ${id}`);
  return c.json({ ok: true, invitationId: id, delivery: { delivered: delivery.delivered, detail: delivery.detail } }, 201);
});

adminRoutes.get("/invitations", async (c) => {
  const auth = c.get("auth")!;
  const manager = membershipManager(c);
  const departmentId = manager.kind === "department" ? manager.departmentId : null;
  const rows = await withStaffActor(c, async (tx) => tx`
    select i.id, i.email, i.roles, i.created_at, i.expires_at, i.accepted_at, i.revoked_at, i.declined_at, i.delivery_status,
           i.scope_department_id, i.scope_unit_id,
           inviter.display_name as invited_by_name, accepter.display_name as accepted_by_name
      from invitations i
      join users inviter on inviter.id = i.invited_by
      left join users accepter on accepter.id = i.accepted_by
     where i.tenant_id = ${auth.activeTenant!.id}
       and (${departmentId}::uuid is null or i.scope_department_id = ${departmentId}::uuid)
     order by i.created_at desc
     limit 200
  `);
  return c.json({
    invitations: rows.map((row) => ({
      id: row.id,
      email: row.email,
      roles: row.roles,
      status: adminInvitationStatus({
        acceptedAt: row.acceptedAt as Date | null,
        revokedAt: row.revokedAt as Date | null,
        declinedAt: row.declinedAt as Date | null,
        expiresAt: row.expiresAt as Date,
      }),
      deliveryStatus: row.deliveryStatus,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      acceptedAt: row.acceptedAt,
      invitedByName: row.invitedByName,
      acceptedByName: row.acceptedByName,
      scopeDepartmentId: row.scopeDepartmentId,
      scopeUnitId: row.scopeUnitId,
    })),
  });
});

adminRoutes.post("/invitations/:id/revoke", async (c) => {
  const auth = c.get("auth")!;
  const manager = membershipManager(c);
  const departmentId = manager.kind === "department" ? manager.departmentId : null;
  const id = uuidSchema.parse(c.req.param("id"));
  await withStaffActor(c, async (tx) => {
    const rows = await tx`
      update invitations set revoked_at = now(), revoked_by = ${auth.user.id}
       where id = ${id} and tenant_id = ${auth.activeTenant!.id}
         and accepted_at is null and revoked_at is null and declined_at is null
         and (${departmentId}::uuid is null or scope_department_id = ${departmentId}::uuid)
       returning id`;
    if (!rows[0]) throw new NotFoundError("No pending invitation with this id in your facility");
    await writeAudit(tx, c.get("deps").config, {
      tenantId: auth.activeTenant!.id,
      actorKind: "staff",
      actorUserId: auth.user.id,
      actorRoles: auth.activeTenant!.roles,
      action: "membership.invitation.revoke",
      resourceType: "Invitation",
      resourceId: id,
      ...auditMeta(c),
    });
  });
  return c.json({ ok: true });
});

adminRoutes.patch("/memberships/:id", async (c) => {
  const auth = c.get("auth")!;
  const manager = membershipManager(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, updateMembershipSchema);
  if (body.roles.length === 0) throw new ValidationError("At least one role is required");
  const refused = assertInvitable(body.roles);
  if (refused) throw new ValidationError(refused);
  const tenantId = auth.activeTenant!.id;
  const updated = await withStaffActor(c, async (tx) => {
    const [target] = await tx`
      select id, user_id, roles, scope_department_id from memberships where id = ${id} and tenant_id = ${tenantId} and status = 'active' for update`;
    if (!target) throw new NotFoundError("Membership not found");
    const before = target.roles as string[];
    if (manager.kind === "department") {
      if (target.scopeDepartmentId !== manager.departmentId) throw new ForbiddenError("This member is outside your department");
      const outside = before.filter((role) => !DEPARTMENT_DELEGABLE.has(role));
      if (outside.length) throw new ForbiddenError(`This member holds ${outside.join(", ")}, which only a facility administrator can change`);
    }
    if (before.includes("owner") && !body.roles.includes("owner")) {
      if (manager.kind !== "facility" || !manager.owner) throw new ForbiddenError("Only an owner can remove ownership");
      if (await ownerCount(tx, tenantId) <= 1) throw new ValidationError("The workspace must keep at least one owner");
    }
    const roles: Role[] = body.roles.includes("owner") && !body.roles.includes("facility_admin") ? [...body.roles, "facility_admin"] : body.roles;
    const scope = await checkedScope(tx, tenantId, manager, roles, body);
    const rows = await tx`
      update memberships set roles = ${roles}, scope_department_id = ${scope.departmentId}, scope_unit_id = ${scope.unitId}, updated_at = now()
       where id = ${id} returning id, user_id, roles`;
    await tx`update sessions set revoked_at = now(), revoked_reason = 'role-change' where user_id = ${rows[0]!.userId} and active_tenant_id = ${tenantId} and revoked_at is null`;
    await writeAudit(tx, c.get("deps").config, {
      tenantId,
      actorKind: "staff",
      actorUserId: auth.user.id,
      actorRoles: auth.activeTenant!.roles,
      action: "membership.roles.change",
      resourceType: "Membership",
      resourceId: id,
      ...auditMeta(c),
      metadata: { roles, previousRoles: before, scope },
    });
    return rows[0];
  });
  return c.json({ ok: true, membership: updated });
});

adminRoutes.delete("/memberships/:id", async (c) => {
  const auth = c.get("auth")!;
  const manager = membershipManager(c);
  const id = uuidSchema.parse(c.req.param("id"));
  await withStaffActor(c, async (tx) => {
    const target = await tx`
      select m.id, m.user_id, m.roles, m.scope_department_id from memberships m
       where m.id = ${id} and m.tenant_id = ${auth.activeTenant!.id} and m.status = 'active'
    `;
    if (!target[0]) throw new NotFoundError("Membership not found");
    if (String(target[0].userId) === auth.user.id) throw new ValidationError("You cannot remove your own active membership");
    const roles = target[0].roles as string[];
    if (manager.kind === "department" && (target[0].scopeDepartmentId !== manager.departmentId || roles.some((role) => !DEPARTMENT_DELEGABLE.has(role)))) {
      throw new ForbiddenError("Only a facility administrator can remove this member");
    }
    if (roles.includes("owner")) {
      if (manager.kind !== "facility" || !manager.owner) throw new ForbiddenError("Only an owner can remove another owner");
      if (await ownerCount(tx, auth.activeTenant!.id) <= 1) throw new ValidationError("The workspace must keep at least one owner");
    }
    if (roles.includes("facility_admin")) {
      const admins = await tx`select count(*)::int as count from memberships where tenant_id = ${auth.activeTenant!.id} and status = 'active' and 'facility_admin' = any(roles)`;
      if (Number(admins[0]?.count ?? 0) <= 1) throw new ValidationError("The facility must retain at least one active administrator");
    }
    await tx`update memberships set status = 'removed', updated_at = now() where id = ${id}`;
    // Drop the removed facility from live sessions without ending the whole sign-in: the account may
    // still hold assignments elsewhere, and a contextless session is refused by every staff route.
    await tx`update sessions set active_tenant_id = null where user_id = ${target[0].userId} and active_tenant_id = ${auth.activeTenant!.id} and revoked_at is null`;
    await writeAudit(tx, c.get("deps").config, {
      tenantId: auth.activeTenant!.id,
      actorKind: "staff",
      actorUserId: auth.user.id,
      actorRoles: auth.activeTenant!.roles,
      action: "membership.remove",
      resourceType: "Membership",
      resourceId: id,
      ...auditMeta(c),
      metadata: { removedUserId: target[0].userId },
    });
  });
  return c.json({ ok: true });
});

adminRoutes.get("/facility", async (c) => {
  const auth = c.get("auth")!;
  assertMembershipAdmin(actor(c));
  const rows = await withStaffActor(c, async (tx) => tx`
    select id, name, slug, facility_type, city, country, email, phone, status, created_at
      from tenants where id = ${auth.activeTenant!.id}
  `);
  return c.json({ facility: rows[0] });
});

adminRoutes.get("/duplicate-candidates", async (c) => {
  const auth = c.get("auth")!;
  assertMembershipAdmin(actor(c));
  const rows = await withStaffActor(c, async (tx) => tx`
    select d.id, d.reason, d.status, d.created_at, d.primary_patient_id, d.candidate_patient_id,
           p.public_id as primary_public_id, p.given_name as primary_given_name, p.family_name as primary_family_name,
           c.public_id as candidate_public_id, c.given_name as candidate_given_name, c.family_name as candidate_family_name
      from patient_duplicate_candidates d
      join patients p on p.id = d.primary_patient_id
      join patients c on c.id = d.candidate_patient_id
     where d.tenant_id = ${auth.activeTenant!.id} and d.status = 'pending'
     order by d.created_at
  `);
  return c.json({ candidates: rows, automaticMerge: false });
});

adminRoutes.post("/duplicate-candidates/:id/review", async (c) => {
  const auth = c.get("auth")!;
  assertMembershipAdmin(actor(c));
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await c.req.json<{ status?: string; note?: string }>();
  if (body.status !== "reviewed-no-merge" && body.status !== "linked") throw new ValidationError("Invalid review status");
  if (!body.note || body.note.trim().length < 5) throw new ValidationError("A review note is required");
  const status = body.status;
  const note = body.note.trim();
  await withStaffActor(c, async (tx) => {
    const rows = await tx`
      update patient_duplicate_candidates
         set status = ${status}, reviewed_by = ${auth.user.id}, reviewed_at = now(), review_note = ${note}
       where id = ${id} and tenant_id = ${auth.activeTenant!.id} and status = 'pending' returning id
    `;
    if (!rows[0]) throw new NotFoundError("Candidate not found");
    await writeAudit(tx, c.get("deps").config, {
      tenantId: auth.activeTenant!.id,
      actorKind: "staff",
      actorUserId: auth.user.id,
      actorRoles: auth.activeTenant!.roles,
      action: "patient.duplicate.review",
      resourceType: "PatientDuplicateCandidate",
      resourceId: id,
      ...auditMeta(c),
      metadata: { status: body.status },
    });
  });
  return c.json({ ok: true, automaticMerge: false });
});

interface AdapterHistoryRow {
  id: string;
  outcome: string;
  finishedAt: Date;
  mode: string | null;
  checks: Array<{ name: string; passed: boolean; detail: string; durationMs: number }>;
  runByName: string | null;
}

async function adapterHistory(tx: Tx, appEnv: string, id: string, limit = 5): Promise<AdapterHistoryRow[]> {
  return await tx`
    select v.id, v.outcome, v.finished_at, v.mode, v.checks, u.display_name as run_by_name
      from integration_verifications v
      left join users u on u.id = v.run_by
     where v.integration_id = ${id} and v.app_env = ${appEnv}
     order by v.finished_at desc
     limit ${limit}
  ` as unknown as AdapterHistoryRow[];
}

function operatorActions(id: IntegrationId, lifecycleState: string, adapterImplemented: boolean, verificationRequired: boolean): string[] {
  const actions = ["validate-configuration", "view-logs"];
  if (adapterImplemented) actions.push("test-connectivity");
  if (adapterImplemented && verificationRequired) actions.push("run-conformance");
  actions.push(lifecycleState === "DISABLED" ? "enable" : "disable");
  actions.push("view-verification-history");
  return actions;
}

adminRoutes.get("/integrations", async (c) => {
  // Platform operators monitor adapter state without needing a facility membership.
  if (!isPlatformOperator(c)) assertMembershipAdmin(actor(c));
  const config = c.get("deps").config;
  const platform = isPlatformOperator(c);
  const load = async (tx: Tx) => {
    const verifications = await loadVerifications(tx, config);
    const overrides = await tx`select integration_id, enabled, reason, updated_at from integration_adapter_state`;
    const integrations = listIntegrations(config, verifications);
    const out = [];
    for (const integration of integrations) {
      const id = integration.id;
      const override = overrides.find((row) => row.integrationId === id);
      const history = await adapterHistory(tx, config.appEnv, id, 5);
      const latest = history[0];
      const hadPriorSuccess = history.some((row, index) => index > 0 && row.outcome === "passed");
      const lifecycle = integrationLifecycle(config, id, verifications[id], {
        disabledByOperator: override ? !Boolean(override.enabled) : false,
        hadPriorSuccess,
      });
      const failed = latest ? (latest.checks ?? []).filter((check) => !check.passed) : [];
      let exchangeSummary = { lastSuccessfulExchangeAt: null as string | null, pending: 0, failed: 0, deadLetter: 0 };
      try {
        const [summary] = await tx`
          select
            max(case when status in ('submitted','acknowledged','confirmed') then finished_at end) as last_successful_exchange_at,
            count(*) filter (where status in ('pending','submitted'))::int as pending,
            count(*) filter (where status = 'failed')::int as failed,
            count(*) filter (where status = 'dead-letter')::int as dead_letter
          from integration_exchanges where integration_id = ${id}
        `;
        if (summary) exchangeSummary = {
          lastSuccessfulExchangeAt: summary.lastSuccessfulExchangeAt ? new Date(String(summary.lastSuccessfulExchangeAt)).toISOString() : null,
          pending: Number(summary.pending ?? 0),
          failed: Number(summary.failed ?? 0),
          deadLetter: Number(summary.deadLetter ?? 0),
        };
      } catch {
        /* migration 206 may not be applied in every environment yet */
      }
      out.push({
        ...integration,
        enabled: integration.state === "available" && lifecycle.state !== "DISABLED",
        lifecycle,
        configurationProblems: integrationConfigurationProblems(config, id),
        capabilities: integrationCapabilities(id).map((capability) => ({ capability })),
        disabledByOperator: override ? !Boolean(override.enabled) : false,
        disableReason: override?.reason ?? null,
        disabledAt: override?.updatedAt ?? null,
        lastHealthCheckAt: latest?.finishedAt ?? null,
        lastConformanceAt: latest?.mode === "live" ? latest.finishedAt : null,
        lastVerificationMode: latest?.mode ?? null,
        failedChecks: failed,
        lastFailure: failed[0]?.detail ?? null,
        lastSuccessfulExchangeAt: exchangeSummary.lastSuccessfulExchangeAt,
        pendingEvents: exchangeSummary.pending,
        failedEvents: exchangeSummary.failed,
        deadLetterEvents: exchangeSummary.deadLetter,
        verificationHistory: history.map((row) => ({
          id: row.id,
          outcome: row.outcome,
          finishedAt: row.finishedAt,
          mode: row.mode,
          runByName: row.runByName,
          failedChecks: (row.checks ?? []).filter((check) => !check.passed).map((check) => ({ name: check.name, detail: check.detail })),
        })),
        operatorActions: operatorActions(id, lifecycle.state, integration.adapterImplemented, VERIFICATION_REQUIRED.has(id)),
      });
    }
    return out;
  };
  const integrations = platform
    ? await withPlatformActor(c, load)
    : await withStaffActor(c, load);
  return c.json({
    integrations,
    terminology: {
      mode: config.terminologyMode,
      label: config.terminologyMode === "synthetic"
        ? "Synthetic development terminology (not for production coding)"
        : config.terminologyMode === "local-reference"
          ? "Local reference terminology catalogue configured (not a licensed SNOMED CT/LOINC distribution)"
          : config.terminologyMode === "unavailable"
            ? UNAVAILABLE_LABEL
            : "Production terminology provider",
    },
  });
});

/** Read-only configuration validation. Never attempts a network connection. */
adminRoutes.post("/integrations/:id/validate", async (c) => {
  if (!isPlatformOperator(c)) throw new ForbiddenError("Platform operator permission is required");
  const id = requireIntegrationId(c.req.param("id"));
  const config = c.get("deps").config;
  const problems = integrationConfigurationProblems(config, id);
  const lifecycle = await withPlatformActor(c, async (tx) => {
    const verifications = await loadVerifications(tx, config);
    const [override] = await tx`select enabled from integration_adapter_state where integration_id = ${id}`;
    return integrationLifecycle(config, id, verifications[id], { disabledByOperator: override ? !Boolean(override.enabled) : false });
  });
  return c.json({
    integration: id,
    valid: problems.length === 0,
    problems,
    lifecycle,
    note: "Validation reads configuration only. It does not prove connectivity; run the connectivity test and, where required, conformance.",
  });
});

/** Connectivity test for adapters with a safe, non-transactional probe. No fabricated success. */
adminRoutes.post("/integrations/:id/test-connection", async (c) => {
  if (!isPlatformOperator(c)) throw new ForbiddenError("Platform operator permission is required");
  const id = requireIntegrationId(c.req.param("id"));
  const config = c.get("deps").config;
  const started = Date.now();
  const problems = integrationConfigurationProblems(config, id);
  if (problems.length) {
    return c.json({ integration: id, supported: true, outcome: "failed", durationMs: 0, checks: [{ name: "configuration", passed: false, detail: problems.join("; ") }] });
  }
  if (id === "dicomweb") {
    const client = dicomwebClientFor(config, c.get("deps").dicomweb);
    if (!client) return c.json({ integration: id, supported: true, outcome: "failed", durationMs: 0, checks: [{ name: "client", passed: false, detail: "No DICOMweb client could be created from the configuration" }] });
    try {
      const studies = await client.searchStudies({ limit: 1 });
      return c.json({ integration: id, supported: true, outcome: "passed", durationMs: Date.now() - started, checks: [{ name: "qido-rs-connectivity", passed: true, detail: `QIDO-RS answered; ${studies.length} study result(s) returned. No identifiers or demographics are logged.` }] });
    } catch (error) {
      return c.json({ integration: id, supported: true, outcome: "failed", durationMs: Date.now() - started, checks: [{ name: "qido-rs-connectivity", passed: false, detail: error instanceof Error ? error.message : "unexpected failure" }] });
    }
  }
  if (id === "ai") {
    if (!config.ai.baseUrl) return c.json({ integration: id, supported: true, outcome: "failed", durationMs: 0, checks: [{ name: "endpoint", passed: false, detail: "AI_BASE_URL is not configured" }] });
    const client = createLiveOllamaClient({
      baseUrl: config.ai.baseUrl, token: config.ai.token, ollamaUsername: config.ai.ollamaUsername,
      ollamaPassword: config.ai.ollamaPassword, model: config.aiModel.model, timeoutMs: config.aiModel.timeoutMs, provider: "ollama",
    });
    const status = await client.verifyConnection();
    const ok = status.lastVerifiedAt !== null;
    return c.json({ integration: id, supported: true, outcome: ok ? "passed" : "failed", durationMs: Date.now() - started, checks: [{ name: "ollama-connectivity", passed: ok, detail: ok ? "The configured Ollama endpoint answered; this proves connectivity only, not clinical validity." : "The configured Ollama endpoint did not answer the version probe." }] });
  }
  if (id === "telemedicine") {
    if (!config.telemedicine.baseUrl) return c.json({ integration: id, supported: true, outcome: "failed", durationMs: 0, checks: [{ name: "endpoint", passed: false, detail: "JITSI_BASE_URL is not configured" }] });
    try {
      const response = await fetch(`${config.telemedicine.baseUrl.replace(/\/+$/, "")}/config.js`, { signal: AbortSignal.timeout(10_000) });
      return c.json({ integration: id, supported: true, outcome: response.ok ? "passed" : "failed", durationMs: Date.now() - started, checks: [{ name: "jitsi-config", passed: response.ok, detail: response.ok ? "The Jitsi server served its config.js. This proves the web server is reachable, not that room tokens are accepted." : `The Jitsi server answered HTTP ${response.status}` }] });
    } catch (error) {
      return c.json({ integration: id, supported: true, outcome: "failed", durationMs: Date.now() - started, checks: [{ name: "jitsi-config", passed: false, detail: error instanceof Error ? error.message : "unexpected failure" }] });
    }
  }
  if (id === "payments") {
    return c.json({
      integration: id,
      supported: false,
      outcome: "not_supported",
      durationMs: Date.now() - started,
      checks: [{
        name: "provider-probe",
        passed: false,
        detail: config.payments.provider === "livepay"
          ? "LivePay has no non-transactional connectivity endpoint. Do not claim payment connectivity from configuration alone; use a genuinely non-transactional sandbox or a supervised low-value verification."
          : "The configured provider has no safe connectivity probe in this release.",
      }],
    });
  }
  return c.json({
    integration: id,
    supported: false,
    outcome: "not_supported",
    durationMs: Date.now() - started,
    checks: [{ name: "adapter", passed: false, detail: "No connectivity test is implemented for this adapter in this release; no success is inferred." }],
  });
});

/** Verification history for one adapter, for the dashboard's evidence panel. */
adminRoutes.get("/integrations/:id/verifications", async (c) => {
  if (!isPlatformOperator(c)) assertMembershipAdmin(actor(c));
  const id = requireIntegrationId(c.req.param("id"));
  const config = c.get("deps").config;
  const rows = isPlatformOperator(c)
    ? await withPlatformActor(c, async (tx) => adapterHistory(tx, config.appEnv, id, 20))
    : await withStaffActor(c, async (tx) => adapterHistory(tx, config.appEnv, id, 20));
  return c.json({
    integration: id,
    runs: rows.map((row) => ({
      id: row.id, outcome: row.outcome, finishedAt: row.finishedAt, mode: row.mode, runByName: row.runByName,
      checks: row.checks ?? [], failedChecks: (row.checks ?? []).filter((check) => !check.passed),
    })),
  });
});

const adapterDisableSchema = z.object({ reason: z.string().trim().min(5).max(500) });

/** Local disable. This never changes the environment flag and cannot enable an unconfigured adapter. */
adminRoutes.post("/integrations/:id/disable", async (c) => {
  if (!isPlatformOperator(c)) throw new ForbiddenError("Platform operator permission is required");
  const id = requireIntegrationId(c.req.param("id"));
  const body = await parseJson(c, adapterDisableSchema);
  const auth = c.get("auth")!;
  await withPlatformActor(c, async (tx) => {
    await tx`
      insert into integration_adapter_state (integration_id, enabled, reason, updated_by, updated_at)
      values (${id}, false, ${body.reason}, ${auth.user.id}, now())
      on conflict (integration_id) do update
        set enabled = false, reason = excluded.reason, updated_by = excluded.updated_by, updated_at = now()
    `;
    await writeAudit(tx, c.get("deps").config, {
      actorUserId: auth.user.id, actorKind: "staff", action: "integration.disable", resourceType: "IntegrationAdapter",
      resourceId: id, ...auditMeta(c), metadata: { reason: body.reason },
    });
  });
  return c.json({ ok: true, integration: id, disabled: true, note: "This is a local operator disable; the deployment environment flag is unchanged." });
});

/** Removes a local disable. A still-misconfigured adapter remains NOT_CONFIGURED. */
adminRoutes.post("/integrations/:id/enable", async (c) => {
  if (!isPlatformOperator(c)) throw new ForbiddenError("Platform operator permission is required");
  const id = requireIntegrationId(c.req.param("id"));
  const auth = c.get("auth")!;
  await withPlatformActor(c, async (tx) => {
    await tx`
      insert into integration_adapter_state (integration_id, enabled, reason, updated_by, updated_at)
      values (${id}, true, null, ${auth.user.id}, now())
      on conflict (integration_id) do update
        set enabled = true, reason = null, updated_by = excluded.updated_by, updated_at = now()
    `;
    await writeAudit(tx, c.get("deps").config, {
      actorUserId: auth.user.id, actorKind: "staff", action: "integration.enable", resourceType: "IntegrationAdapter",
      resourceId: id, ...auditMeta(c), metadata: {},
    });
  });
  return c.json({ ok: true, integration: id, disabled: false, note: "The environment flag and configured endpoint still decide whether the adapter is requested and reachable." });
});

/**
 * Conformance run against the configured PACS, from this runtime. The stored outcome is what makes
 * DICOMweb available; a failed run makes it unavailable until a later run passes.
 */
adminRoutes.post("/integrations/dicomweb/verify", async (c) => {
  if (!isPlatformOperator(c)) throw new ForbiddenError("Platform operator permission is required");
  const deps = c.get("deps");
  const body = await parseJson(c, dicomwebVerifySchema);
  const auth = c.get("auth")!;
  const startedAt = new Date();
  const run = await runDicomwebVerification(deps.config, dicomwebClientFor(deps.config, deps.dicomweb), body.sampleStudyInstanceUid);
  const id = await withPlatformActor(c, async (tx) => {
    const recordId = await recordVerification(tx, deps.config, "dicomweb", run, auth.user.id, startedAt);
    await writeAudit(tx, deps.config, {
      tenantId: null,
      actorKind: "staff",
      actorUserId: auth.user.id,
      actorRoles: [],
      action: "integration.verify",
      resourceType: "IntegrationVerification",
      resourceId: recordId,
      ...auditMeta(c),
      metadata: { integration: "dicomweb", outcome: run.outcome, failedCheck: run.checks.find((check) => !check.passed)?.name ?? null },
    });
    return recordId;
  });
  const status = integrationStatus(deps.config, "dicomweb", (await loadVerifications(deps.sql, deps.config)).dicomweb);
  return c.json({ id, outcome: run.outcome, checks: run.checks, status });
});

/**
 * Verification run against the configured live Ollama AI provider, from this runtime. The stored
 * outcome is what makes the AI integration available; a failed run makes it unavailable until a
 * later run passes. The run discovers the real model inventory from /api/version and /api/tags, so
 * availability is grounded in what the provider actually exposes, never in an assumption.
 */
const aiVerifySchema = z.object({
  model: z.string().min(1).optional(),
}).nullable();
adminRoutes.post("/integrations/ai/verify", async (c) => {
  if (!isPlatformOperator(c)) throw new ForbiddenError("Platform operator permission is required");
  const deps = c.get("deps");
  const body = await parseJson(c, aiVerifySchema);
  const auth = c.get("auth")!;
  const startedAt = new Date();
  if (deps.config.modes.ai === "sandbox") {
    return c.json({ error: { code: "ai_verification_sandbox", message: "AI verification is only supported for a live provider; the sandbox path is not a real connection" } }, 400);
  }
  if (!deps.config.ai.baseUrl) {
    return c.json({ error: { code: "ai_verification_no_endpoint", message: "AI_BASE_URL is not configured, so the AI provider cannot be verified" } }, 400);
  }
  const requestedModel = body?.model ?? deps.config.aiModel.model;
  const run = await runAiVerification(deps.sql, { ...deps.config, aiModel: { ...deps.config.aiModel, model: requestedModel } }, auth.user.id, startedAt);
  const recordId = await withPlatformActor(c, async (tx) => {
    const recordId = await recordVerification(tx, deps.config, "ai", run, auth.user.id, startedAt);
    await writeAudit(tx, deps.config, {
      tenantId: null,
      actorKind: "staff",
      actorUserId: auth.user.id,
      actorRoles: [],
      action: "integration.verify",
      resourceType: "IntegrationVerification",
      resourceId: recordId,
      ...auditMeta(c),
      metadata: { integration: "ai", outcome: run.outcome, requestedModel, failedCheck: run.checks.find((check) => !check.passed)?.name ?? null },
    });
    return recordId;
  });
  const verifications = await loadVerifications(deps.sql, deps.config);
  const status = integrationStatus(deps.config, "ai", verifications.ai);
  const client = createLiveOllamaClient({
    baseUrl: deps.config.ai.baseUrl,
    token: deps.config.ai.token,
    ollamaUsername: deps.config.ai.ollamaUsername,
    ollamaPassword: deps.config.ai.ollamaPassword,
    model: requestedModel,
    timeoutMs: deps.config.aiModel.timeoutMs,
    provider: "ollama",
  });
  const connectionStatus = await client.verifyConnection();
  return c.json({ id: recordId, outcome: run.outcome, checks: run.checks, status, connection: connectionStatus });
});

const nhfrVerifySchema = z.object({ facilityId: z.string().trim().min(1).max(120) });
adminRoutes.post("/integrations/nhfr/verify", async (c) => {
  if (!isPlatformOperator(c)) throw new ForbiddenError("Platform operator permission is required");
  const deps = c.get("deps");
  const auth = c.get("auth")!;
  const body = await parseJson(c, nhfrVerifySchema);
  const startedAt = new Date();
  const run = await runNhfrVerification(deps.config, body.facilityId);
  const id = await withPlatformActor(c, async (tx) => {
    const recordId = await recordVerification(tx, deps.config, "nhfr", run, auth.user.id, startedAt);
    await writeAudit(tx, deps.config, { tenantId: null, actorKind: "staff", actorUserId: auth.user.id, actorRoles: [], action: "integration.verify", resourceType: "IntegrationVerification", resourceId: recordId, ...auditMeta(c), metadata: { integration: "nhfr", outcome: run.outcome, facilityId: body.facilityId } });
    return recordId;
  });
  const status = integrationStatus(deps.config, "nhfr", (await loadVerifications(deps.sql, deps.config)).nhfr);
  return c.json({ id, outcome: run.outcome, checks: run.checks, status });
});

adminRoutes.post("/integrations/ledgerAnchoring/verify", async (c) => {
  if (!isPlatformOperator(c)) throw new ForbiddenError("Platform operator permission is required");
  const deps = c.get("deps");
  const auth = c.get("auth")!;
  const startedAt = new Date();
  const checks: Array<{ name: string; passed: boolean; detail: string; durationMs: number }> = [];
  const problems = ledgerConfigProblems(deps.config);
  checks.push({ name: "configuration", passed: problems.length === 0, detail: problems.length ? problems.join("; ") : "Ledger anchor configuration present", durationMs: 0 });
  let outcome: "passed" | "failed" = problems.length ? "failed" : "passed";
  if (problems.length === 0) {
    const t0 = Date.now();
    try {
      const client = ledgerAnchorClientFor(deps.config);
      const digest = checkpointAnchorDigest({ tenantId: "platform-verification", checkpointId: crypto.randomUUID(), merkleRoot: "0".repeat(64), signature: "verification", batchNumber: 0 });
      const receipt = await client.submit({ digest, checkpointId: "verification", tenantId: "platform-verification" });
      const passed = receipt.status === "submitted" || receipt.status === "confirmed";
      checks.push({ name: "digest-submission", passed, detail: receipt.detail, durationMs: Date.now() - t0 });
      outcome = passed ? "passed" : "failed";
    } catch (error) {
      checks.push({ name: "digest-submission", passed: false, detail: error instanceof Error ? error.message : "submission failed", durationMs: Date.now() - t0 });
      outcome = "failed";
    }
  }
  const run = { outcome, checks };
  const id = await withPlatformActor(c, async (tx) => {
    const recordId = await recordVerification(tx, deps.config, "ledgerAnchoring", run, auth.user.id, startedAt);
    await writeAudit(tx, deps.config, { tenantId: null, actorKind: "staff", actorUserId: auth.user.id, actorRoles: [], action: "integration.verify", resourceType: "IntegrationVerification", resourceId: recordId, ...auditMeta(c), metadata: { integration: "ledgerAnchoring", outcome: run.outcome } });
    return recordId;
  });
  const status = integrationStatus(deps.config, "ledgerAnchoring", (await loadVerifications(deps.sql, deps.config)).ledgerAnchoring);
  return c.json({ id, outcome: run.outcome, checks: run.checks, status });
});

/**
 * Legacy direct elevate/revoke are retired. They remain reachable only when the running
 * environment is explicitly listed in PLATFORM_ROLE_LEGACY_ELEVATE_ENVIRONMENTS (never
 * production), so existing synthetic tooling keeps working while the four-eyes workflow
 * is the only path everywhere else.
 */
function legacyElevateAllowed(config: AppConfig): boolean {
  if (config.appEnv === "production") return false;
  return config.platformRoles.legacyElevateEnvironments.includes(config.appEnv);
}

/** Privilege changes require a second factor verified within the last few minutes. */
function requireStepUp(c: Context<AppEnv>): void {
  requireRecentMfa(c, "Enrol two-step verification before managing platform access");
}

function platformMeta(c: Context<AppEnv>) {
  return {
    correlationId: correlationId(c),
    ipAddress: c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
  };
}

adminRoutes.post(
  "/platform-operator/elevate",
  async (c) => {
    const deps = c.get("deps");
    if (!legacyElevateAllowed(deps.config)) {
      throw new AppError(
        410,
        "legacy_elevate_disabled",
        "Direct elevation has been retired. Request platform access through the approval workflow.",
      );
    }
    requireStepUp(c);
    const auth = c.get("auth")!;
    const body = await parseJson(c, z.object({
      userId: z.string().uuid(),
      notes: z.string().max(500).optional(),
    }));
    if (auth.user.id === body.userId) {
      throw new ConflictError("Users may not elevate themselves to platform_operator");
    }
    await withPlatformActor(c, (tx) =>
      legacyGrantPlatformRole(tx, deps.config, platformMeta(c), body.userId, auth.user.id, body.notes ?? null));
    return c.json({
      ok: true,
      elevated: { userId: body.userId, role: "platform_operator", elevatedAt: new Date().toISOString() },
    });
  },
);

adminRoutes.post(
  "/platform-operator/revoke",
  async (c) => {
    const deps = c.get("deps");
    if (!legacyElevateAllowed(deps.config)) {
      throw new AppError(
        410,
        "legacy_elevate_disabled",
        "Direct revocation has been retired. Revoke platform access through the approval workflow.",
      );
    }
    requireStepUp(c);
    const auth = c.get("auth")!;
    const body = await parseJson(c, z.object({ userId: z.string().uuid() }));
    await withPlatformActor(c, (tx) =>
      legacyRevokePlatformRole(tx, deps.config, platformMeta(c), body.userId, auth.user.id));
    return c.json({
      ok: true,
      revoked: { userId: body.userId, role: null, revokedAt: new Date().toISOString() },
    });
  },
);

const requestIdParam = z.object({ id: z.string().uuid() });

adminRoutes.get("/platform-operator/requests", async (c) => {
  const requests = await withPlatformActor(c, async (tx) => tx`
    select id, target_user_id, requested_by, status, reason,
           created_at, expires_at, decided_by, decided_at, decision_note
      from platform_role_requests
     order by created_at desc
     limit 100
  `);
  return c.json({ requests });
});

adminRoutes.post("/platform-operator/requests", async (c) => {
  requireStepUp(c);
  const auth = c.get("auth")!;
  const deps = c.get("deps");
  const body = await parseJson(c, z.object({
    email: z.string().email().optional(),
    userId: z.string().uuid().optional(),
    reason: z.string().min(10).max(500),
    durationHours: z.number().int().min(1).max(24 * 30).nullable().optional(),
  }).refine((value) => Boolean(value.email || value.userId), { message: "email or userId is required" }));

  const result = await withPlatformActor(c, (tx) => createPlatformRoleRequest(tx, deps.config, platformMeta(c), {
    email: body.email ?? null,
    userId: body.userId ?? null,
    reason: body.reason,
    durationHours: body.durationHours ?? null,
    actorUserId: auth.user.id,
  }));
  return c.json(result, 201);
});

adminRoutes.post("/platform-operator/requests/:id/approve", async (c) => {
  requireStepUp(c);
  const auth = c.get("auth")!;
  const deps = c.get("deps");
  const { id } = requestIdParam.parse(c.req.param());
  const body = await parseJson(c, z.object({ note: z.string().max(500).optional() }));
  const result = await withPlatformActor(c, (tx) =>
    approvePlatformRoleRequest(tx, deps.config, platformMeta(c), id, auth.user.id, body.note ?? ""));
  return c.json(result);
});

adminRoutes.post("/platform-operator/requests/:id/deny", async (c) => {
  requireStepUp(c);
  const auth = c.get("auth")!;
  const deps = c.get("deps");
  const { id } = requestIdParam.parse(c.req.param());
  const body = await parseJson(c, z.object({ note: z.string().max(500).optional() }));
  await withPlatformActor(c, (tx) =>
    denyPlatformRoleRequest(tx, deps.config, platformMeta(c), id, auth.user.id, body.note ?? ""));
  return c.json({ ok: true });
});

adminRoutes.post("/platform-operator/requests/:id/cancel", async (c) => {
  const auth = c.get("auth")!;
  const deps = c.get("deps");
  const { id } = requestIdParam.parse(c.req.param());
  const body = await parseJson(c, z.object({ reason: z.string().min(10).max(500) }));
  await withPlatformActor(c, (tx) =>
    cancelPlatformRoleRequest(tx, deps.config, platformMeta(c), id, auth.user.id, body.reason));
  return c.json({ ok: true });
});

adminRoutes.post("/platform-operator/grants/:userId/revoke", async (c) => {
  requireStepUp(c);
  const auth = c.get("auth")!;
  const deps = c.get("deps");
  const { userId } = z.object({ userId: z.string().uuid() }).parse(c.req.param());
  const body = await parseJson(c, z.object({ reason: z.string().min(10).max(500) }));
  await withPlatformActor(c, (tx) =>
    revokePlatformRoleGrant(tx, deps.config, platformMeta(c), userId, auth.user.id, body.reason));
  return c.json({ ok: true });
});

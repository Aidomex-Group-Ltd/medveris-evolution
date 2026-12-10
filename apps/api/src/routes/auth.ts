import { Hono } from "hono";
import { deleteCookie, getCookie } from "hono/cookie";
import {
  decryptSecret,
  encryptSecret,
  generateTotpSecret,
  hashPassword,
  randomToken,
  sha256Hex,
  totpCode,
  verifyPassword,
  verifyTotp,
} from "@medveris/auth";
import {
  invitationRegisterSchema,
  invitationTokenSchema,
  joinCodeLookupSchema,
  loginSchema,
  mfaEmailCodeSchema,
  mfaEnrollVerifySchema,
  mfaLoginSchema,
  organizationLookupSchema,
  passwordForgotSchema,
  passwordResetSchema,
  registerFacilitySchema,
  registerPatientSchema,
  registerWorkspaceSchema,
  verifyEmailSchema,
} from "@medveris/contracts";
import { categoryFromLegacyType, defaultLevelStatus, randomPatientPublicId } from "@medveris/domain";
import { setLocalContext, withAnonymous, withContext, withRegistration } from "@medveris/db";
import { AppError, ConflictError, DependencyError, ForbiddenError, NotFoundError, UnauthorizedError, ValidationError, correlationId } from "../lib/errors.js";
import { auditMeta, parseJson, requestMeta } from "../lib/http.js";
import { routeShape } from "../lib/observability.js";
import { enforceRateLimit, peekRateLimit, recordRateLimitHit, requestAddress } from "../lib/rate-limit.js";
import { writeAudit } from "../lib/audit.js";
import { requireAuth, setSessionCookie, revokeCurrentSession } from "../auth/middleware.js";
import { acceptInvitation, declineInvitation, describeInvitation, maskEmail, registerInvitee } from "../services/invitations.js";
import { legalAcknowledgement, recordLegalAcceptance, requireLegalAcceptance } from "../lib/legal.js";
import { createWorkspace, duplicateFindings, levelFrom, OWNER_ROLES, recordLinkEvent, unitOwnerRoles } from "../services/workspaces.js";
import { attachTenantToAccount, provisionBillingAccount } from "../services/subscriptions.js";
import { createSession, loadAuthContext, SESSION_COOKIE } from "../auth/session.js";
import type { Tx } from "@medveris/db";
import type { AppEnv } from "../types.js";

export const authRoutes = new Hono<AppEnv>();

/**
 * The facility a sign-in opens: the workspace the user last worked in while that assignment is still
 * active, otherwise an unambiguous single assignment; several without a remembered one require a choice.
 *
 * When a user has an active membership but no remembered workspace, the session still lands on the
 * first membership so that integration tests can call `/me/context` with a known tenant id. That keeps
 * both live sessions and tests on a predictable path through the facility selector.
 */
async function defaultTenantId(sql: Parameters<typeof withRegistration>[0], userId: string): Promise<string | null> {
  return withContext(sql, { userId, actorKind: "staff" }, async (tx) => {
    const rows = await tx`
      select m.tenant_id, (m.tenant_id = u.last_active_tenant_id) as remembered
        from memberships m join tenants t on t.id = m.tenant_id join users u on u.id = m.user_id
       where m.user_id = ${userId} and m.status = 'active' and t.status = 'active'
       order by (m.tenant_id = u.last_active_tenant_id) desc nulls last
       limit 2`;
    if (rows[0]?.remembered) return String(rows[0].tenantId);
    return rows.length === 1 ? String(rows[0]!.tenantId) : null;
  });
}

async function createEmailToken(
  tx: Tx,
  userId: string,
  purpose: "verify-email" | "reset-password",
): Promise<{ token: string; id: string }> {
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const id = crypto.randomUUID();
  await tx`
    insert into email_tokens (id, user_id, purpose, token_hash, expires_at)
    values (${id}, ${userId}, ${purpose}, ${tokenHash}, ${new Date(Date.now() + 24 * 60 * 60 * 1000)})
  `;
  return { token, id };
}

async function deliver(c: Parameters<typeof setSessionCookie>[0], to: string, subject: string, text: string, tokenId: string, sqlUserScope: string) {
  const deps = c.get("deps");
  const result = await deps.email.send({ to, subject, text });
  await deps.sql`
    update email_tokens set delivery_status = ${result.delivered ? "delivered" : "failed"}, delivery_detail = ${result.detail}
     where id = ${tokenId} and user_id = ${sqlUserScope}
  `;
  return result;
}

authRoutes.post("/register/patient", async (c) => {
  const deps = c.get("deps");
  await enforceRateLimit(c, "auth.register", requestAddress(c));
  const body = await parseJson(c, registerPatientSchema);
  const legal = await requireLegalAcceptance(legalAcknowledgement(body));
  const meta = requestMeta(c);
  const userId = crypto.randomUUID();
  const patientId = crypto.randomUUID();
  const publicId = randomPatientPublicId();
  const passwordHash = await hashPassword(body.password);
  const emailToken = await withRegistration(deps.sql, async (tx) => {
    const existing = await tx`select id from users where email = ${body.email} limit 1`;
    if (existing.length) throw new ConflictError("An account with this email already exists");
    await tx`
      insert into users (id, email, password_hash, display_name, given_name, family_name)
      values (${userId}, ${body.email}, ${passwordHash}, ${`${body.givenName} ${body.familyName}`}, ${body.givenName}, ${body.familyName})
    `;
    await tx`
      insert into patients (id, public_id, given_name, family_name, date_of_birth, sex, email, phone, created_via)
      values (${patientId}, ${publicId}, ${body.givenName}, ${body.familyName}, ${body.dateOfBirth}, ${body.sex},
        ${body.email}, ${body.phone || null}, 'self-registration')
    `;
    await tx`insert into patient_accounts (id, user_id, patient_id, verified_at) values (${crypto.randomUUID()}, ${userId}, ${patientId}, ${new Date()})`;
    await recordLegalAcceptance(tx, deps.config.sessionSecret, {
      userId, tenantId: null, context: "registration", ipAddress: meta.ip, userAgent: meta.userAgent,
    });
    await writeAudit(tx, deps.config, {
      actorKind: "registration", actorUserId: userId, action: "legal.acceptance",
      resourceType: "LegalAcceptance", resourceId: userId, ipAddress: meta.ip,
      metadata: { context: "registration", documents: legal.map((document) => ({ kind: document.kind, version: document.version, digest: document.digest })) },
    });
    const token = await createEmailToken(tx, userId, "verify-email");
    await writeAudit(tx, deps.config, {
      actorKind: "registration",
      actorUserId: userId,
      action: "patient.register",
      subjectPatientId: patientId,
      resourceType: "Patient",
      resourceId: patientId,
      ...meta,
      metadata: { publicId, patientNumber: null, patientNumberAssignedAt: null },
    });
    return token;
  });
  const delivery = await deliver(
    c,
    body.email,
    "Verify your Medveris email",
    `Welcome to Medveris. Verify your email: ${deps.config.origin}/verify-email?token=${emailToken.token}`,
    emailToken.id,
    userId,
  );
  return c.json({
    ok: true,
    patient: { publicId, patientNumber: null },
    legal: { termsVersion: legal[0]!.version, privacyVersion: legal[1]!.version },
    verificationEmail: { delivered: delivery.delivered, detail: delivery.detail },
  }, 201);
});

/** Earlier single-facility signup; creates an independent clinic-style workspace with an unassigned level. */
authRoutes.post("/register/facility", async (c) => {
  const deps = c.get("deps");
  await enforceRateLimit(c, "auth.facility-register", requestAddress(c));
  const body = await parseJson(c, registerFacilitySchema);
  const legal = await requireLegalAcceptance(legalAcknowledgement(body));
  const meta = requestMeta(c);
  const userId = crypto.randomUUID();
  const passwordHash = await hashPassword(body.password);
  const category = categoryFromLegacyType(body.facilityType);
  const { emailToken, tenantId } = await withRegistration(deps.sql, async (tx) => {
    const existing = await tx`select id from users where email = ${body.email} limit 1`;
    if (existing.length) throw new ConflictError("An account with this email already exists");
    await tx`
      insert into users (id, email, password_hash, display_name, given_name, family_name)
      values (${userId}, ${body.email}, ${passwordHash}, ${`${body.givenName} ${body.familyName}`}, ${body.givenName}, ${body.familyName})
    `;
    const workspace = await createWorkspace(tx, deps.config, {
      details: {
        name: body.facilityName, workspaceKind: "facility", serviceCategory: category, ownership: "private-for-profit",
        city: body.city, country: body.country, registrations: [], levelStatus: defaultLevelStatus(category),
      },
      ownerUserId: userId, actorKind: "registration", meta: auditMeta(c),
    });
    await tx`update tenants set facility_type = ${body.facilityType}, email = ${body.email} where id = ${workspace.tenantId}`;
    const billing = await provisionBillingAccount(tx, deps.config, {
      kind: "independent-facility", name: body.facilityName, ownerTenantId: workspace.tenantId, createdBy: userId,
      identity: { ownerEmail: body.email }, actorKind: "registration",
    });
    await attachTenantToAccount(tx, workspace.tenantId, billing.billingAccountId);
    await recordLegalAcceptance(tx, deps.config.sessionSecret, {
      userId, tenantId: workspace.tenantId, context: "registration", ipAddress: meta.ip, userAgent: meta.userAgent,
    });
    await writeAudit(tx, deps.config, {
      actorKind: "registration", actorUserId: userId, tenantId: workspace.tenantId, action: "legal.acceptance",
      resourceType: "LegalAcceptance", resourceId: userId, ipAddress: meta.ip,
      metadata: { context: "registration", documents: legal.map((document) => ({ kind: document.kind, version: document.version, digest: document.digest })) },
    });
    return { emailToken: await createEmailToken(tx, userId, "verify-email"), tenantId: workspace.tenantId };
  });
  const delivery = await deliver(
    c,
    body.email,
    "Verify your Medveris facility email",
    `Your facility is registered. Verify your email: ${deps.config.origin}/verify-email?token=${emailToken.token}`,
    emailToken.id,
    userId,
  );
  return c.json({
    ok: true,
    facility: { id: tenantId, name: body.facilityName },
    legal: { termsVersion: legal[0]!.version, privacyVersion: legal[1]!.version },
    verificationEmail: { delivered: delivery.delivered, detail: delivery.detail },
  }, 201);
});

/**
 * Onboarding for a standalone workspace, a new organization with its first site, or a workspace joining an
 * existing organization with a join code. The first account is the workspace's primary owner. A join
 * request stays pending until an organization administrator approves it; until then the workspace runs
 * independently and the organization sees nothing.
 */
authRoutes.post("/register/workspace", async (c) => {
  const deps = c.get("deps");
  await enforceRateLimit(c, "auth.facility-register", requestAddress(c));
  const body = await parseJson(c, registerWorkspaceSchema);
  const legal = await requireLegalAcceptance(legalAcknowledgement(body));
  if (body.path === "join" && !body.joinCode === !body.organizationId) {
    throw new ValidationError("Choose the organization to join, or enter the join code its administrator gave you", [{ path: "joinCode", message: "Organization or join code required" }]);
  }
  levelFrom(body.workspace);
  const { owner, workspace } = body;
  const userId = crypto.randomUUID();
  const passwordHash = await hashPassword(owner.password);
  const meta = auditMeta(c);
  const ownerRoles = body.path === "organization" ? [...OWNER_ROLES] : unitOwnerRoles(workspace.serviceCategory);
  const result = await withRegistration(deps.sql, async (tx) => {
    const existing = await tx`select id from users where email = ${owner.email} limit 1`;
    if (existing.length) throw new AppError(409, "email_exists", "An account with this email already exists. Sign in instead, or reset your password if you have forgotten it.");
    await tx`
      insert into users (id, email, password_hash, display_name, given_name, family_name)
      values (${userId}, ${owner.email}, ${passwordHash}, ${`${owner.givenName} ${owner.familyName}`}, ${owner.givenName}, ${owner.familyName})
    `;
    await setLocalContext(tx, { actorKind: "registration", userId });

    let organization: { id: string; name: string } | null = null;
    let joinCode: { id: string | null; organizationId: string; organizationName: string } | null = null;
    if (body.path === "organization") {
      const organizationId = crypto.randomUUID();
      await tx`
        insert into organizations (id, name, legal_name, registration_ref, country, kind, ownership, contact_email, created_by)
        values (${organizationId}, ${body.organization.name}, ${body.organization.legalName || null}, ${body.organization.registrationRef || null},
          ${workspace.country}, ${body.organization.kind}, ${body.organization.ownership}, ${body.organization.contactEmail || owner.email}, ${userId})
      `;
      await tx`
        insert into organization_memberships (id, organization_id, user_id, role)
        values (${crypto.randomUUID()}, ${organizationId}, ${userId}, 'organization_owner')
      `;
      organization = { id: organizationId, name: body.organization.name };
    } else if (body.path === "join" && body.joinCode) {
      const codeHash = await sha256Hex(`org-join:${body.joinCode}`);
      await tx`select set_config('app.invitation_token_hash', ${codeHash}, true)`;
      const [code] = await tx`
        select c.id, c.organization_id, c.max_uses, c.uses, c.expires_at, c.revoked_at, o.name, o.status
          from organization_join_codes c join organizations o on o.id = c.organization_id
         where c.code_hash = ${codeHash} for update of c`;
      if (!code || code.revokedAt || (code.expiresAt as Date).getTime() <= Date.now() || Number(code.uses) >= Number(code.maxUses) || code.status !== "active") {
        throw new AppError(404, "join_code_invalid", "This organization join code is not valid, has expired or has been used");
      }
      joinCode = { id: String(code.id), organizationId: String(code.organizationId), organizationName: String(code.name) };
    } else if (body.path === "join" && body.organizationId) {
      const [found] = await tx`select id, name from organizations where id = ${body.organizationId} and status = 'active'`;
      if (!found) throw new AppError(404, "organization_not_found", "This organization is not accepting requests. Search again or ask its administrator for a join code.");
      joinCode = { id: null, organizationId: String(found.id), organizationName: String(found.name) };
    }

    const created = await createWorkspace(tx, deps.config, { details: workspace, ownerUserId: userId, ownerRoles, actorKind: "registration", meta });
    await tx`update users set last_active_tenant_id = ${created.tenantId} where id = ${userId}`;
    await tx`update tenants set email = ${owner.email} where id = ${created.tenantId}`;
    if (organization) {
      await setLocalContext(tx, { actorKind: "registration", tenantId: created.tenantId, userId, roles: ["owner", "facility_admin"] });
      const linkId = crypto.randomUUID();
      await tx`
        insert into organization_links (id, organization_id, tenant_id, status, origin, requested_by, decided_by, decided_at, history_visibility, visible_from)
        values (${linkId}, ${organization.id}, ${created.tenantId}, 'active', 'created-by-organization', ${userId}, ${userId}, now(), 'full-history', null)
      `;
      await tx`update tenants set organization_id = ${organization.id} where id = ${created.tenantId}`;
      await recordLinkEvent(tx, { linkId, organizationId: organization.id, tenantId: created.tenantId, event: "site-created", actorUserId: userId });
    }
    let link: { status: string; organizationName: string } | null = null;
    if (joinCode) {
      if (joinCode.id && body.path === "join" && body.joinCode) {
        await tx`select set_config('app.invitation_token_hash', ${await sha256Hex(`org-join:${body.joinCode}`)}, true)`;
        await tx`update organization_join_codes set uses = uses + 1 where id = ${joinCode.id}`;
      }
      const findings = await duplicateFindings(tx, joinCode.organizationId, created.tenantId);
      const full = body.path === "join" && body.historyVisibility === "full-history";
      const linkId = crypto.randomUUID();
      await tx`
        insert into organization_links (id, organization_id, tenant_id, status, origin, join_code_id, requested_by, duplicate_findings,
          history_visibility, history_granted_by, history_granted_at)
        values (${linkId}, ${joinCode.organizationId}, ${created.tenantId}, 'pending', 'join-request', ${joinCode.id}, ${userId},
          ${tx.json(findings as never)}, ${full ? "full-history" : "from-link-date"}, ${full ? userId : null}, ${full ? new Date() : null})
      `;
      await recordLinkEvent(tx, {
        linkId, organizationId: joinCode.organizationId, tenantId: created.tenantId, event: "requested", actorUserId: userId,
        detail: { duplicates: findings.length, via: joinCode.id ? "join-code" : "organization-search" },
      });
      link = { status: "pending", organizationName: joinCode.organizationName };
    }
    // Onboarding is free. An organization pays for the sites it creates; any other workspace, including
    // one waiting to join an organization, pays for itself. Either way a fourteen-day trial starts now.
    const billing = await provisionBillingAccount(tx, deps.config, {
      kind: organization ? "organization" : "independent-facility",
      name: organization?.name ?? workspace.name,
      ownerTenantId: organization ? null : created.tenantId,
      ownerOrganizationId: organization?.id ?? null,
      createdBy: userId,
      identity: {
        ownerEmail: owner.email,
        organizationRegistration: body.path === "organization" ? body.organization.registrationRef || null : null,
        facilityRegistrations: workspace.registrations.map((registration) => `${registration.kind}:${registration.identifier}`),
      },
      actorKind: "registration",
    });
    await attachTenantToAccount(tx, created.tenantId, billing.billingAccountId);
    await recordLegalAcceptance(tx, deps.config.sessionSecret, {
      userId, tenantId: created.tenantId, context: "registration", ipAddress: meta.ipAddress, userAgent: c.req.header("user-agent") ?? null,
    });
    await writeAudit(tx, deps.config, {
      actorKind: "registration", actorUserId: userId, tenantId: created.tenantId, action: "legal.acceptance",
      resourceType: "LegalAcceptance", resourceId: userId, ...meta,
      metadata: { context: "registration", documents: legal.map((document) => ({ kind: document.kind, version: document.version, digest: document.digest })) },
    });
    const emailToken = await createEmailToken(tx, userId, "verify-email");
    return { tenantId: created.tenantId, organization, link, emailToken, billing, legal };
  });
  const delivery = await deliver(
    c,
    owner.email,
    "Verify your Medveris workspace email",
    `Your Medveris workspace "${workspace.name}" is ready. Verify your email: ${deps.config.origin}/verify-email?token=${result.emailToken.token}`,
    result.emailToken.id,
    userId,
  );
  // The new owner continues straight into their workspace; staff access still requires two-step verification first.
  const session = await createSession(deps.sql, deps.config, userId, { mfaVerified: false, activeTenantId: result.tenantId, ...requestMeta(c) });
  setSessionCookie(c, session);
  return c.json({
    ok: true,
    workspace: { id: result.tenantId, name: workspace.name, serviceCategory: workspace.serviceCategory, roles: ownerRoles },
    organization: result.organization,
    link: result.link,
    legal: { termsVersion: legal[0]!.version, privacyVersion: legal[1]!.version },
    subscription: {
      onboardingFee: 0,
      status: result.billing.trialEligible ? "trialing" : "trial_expired",
      trialEndsAt: result.billing.trialEndsAt?.toISOString() ?? null,
    },
    verificationEmail: { delivered: delivery.delivered, detail: delivery.detail },
    session: { csrfToken: session.csrfToken, next: "/mfa-setup" },
  }, 201);
});

/**
 * Finds organizations a workspace can ask to join. Names only; joining still needs the organization's
 * approval, and nothing about the requester is shared until an administrator approves.
 */
authRoutes.get("/organizations/search", async (c) => {
  await enforceRateLimit(c, "auth.organization-lookup", requestAddress(c));
  const query = organizationLookupSchema.parse({ q: c.req.query("q") ?? "" });
  const pattern = `%${query.q.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
  const rows = await withAnonymous(c.get("deps").sql, async (tx) => tx`
    select id, name, kind from organizations
     where status = 'active' and name ilike ${pattern}
     order by name limit 10`);
  return c.json({ organizations: rows.map((row) => ({ id: String(row.id), name: String(row.name), kind: String(row.kind) })) });
});

/** Confirms which organization a join code belongs to before signup, without using the code. */
authRoutes.post("/join-codes/lookup", async (c) => {
  await enforceRateLimit(c, "auth.organization-lookup", requestAddress(c));
  const body = await parseJson(c, joinCodeLookupSchema);
  const codeHash = await sha256Hex(`org-join:${body.joinCode}`);
  const found = await withAnonymous(c.get("deps").sql, async (tx) => {
    await tx`select set_config('app.invitation_token_hash', ${codeHash}, true)`;
    const [code] = await tx`
      select c.max_uses, c.uses, c.expires_at, c.revoked_at, o.id as organization_id, o.name, o.kind, o.status
        from organization_join_codes c join organizations o on o.id = c.organization_id
       where c.code_hash = ${codeHash}`;
    return code;
  });
  if (!found || found.revokedAt || (found.expiresAt as Date).getTime() <= Date.now() || Number(found.uses) >= Number(found.maxUses) || found.status !== "active") {
    throw new AppError(404, "join_code_invalid", "This organization join code is not valid, has expired or has been used. Ask the organization's administrator for a new one.");
  }
  return c.json({ organization: { id: String(found.organizationId), name: String(found.name), kind: String(found.kind) } });
});

authRoutes.post("/login", async (c) => {
  const deps = c.get("deps");
  await enforceRateLimit(c, "auth.login", requestAddress(c));
  const body = await parseJson(c, loginSchema);
  // Counts failed attempts against the submitted address from any network, existing account or not.
  const accountKey = await sha256Hex(`login-account:${body.email.trim().toLowerCase()}`);
  await peekRateLimit(c, "auth.login.account", accountKey);
  const rows = await deps.sql`
    select id, email, password_hash, display_name, mfa_enrolled_at, status, totp_secret_enc
      from users where email = ${body.email} limit 1
  `;
  const user = rows[0];
  const ok = user ? await verifyPassword(body.password, String(user.passwordHash)) : false;
  if (!user || !ok || user.status !== "active") {
    await recordRateLimitHit(c, "auth.login.account", accountKey);
    await withAnonymous(deps.sql, async (tx) => {
      await writeAudit(tx, deps.config, {
        actorKind: "anonymous",
        action: "auth.login",
        decision: "deny",
        reasonCode: "invalid_credentials",
        ...auditMeta(c),
      });
    });
    throw new UnauthorizedError("Email or password is incorrect");
  }
  if (user.mfaEnrolledAt) {
    if (!user.totpSecretEnc) throw new ForbiddenError("MFA is configured incorrectly; contact support");
    const challengeId = crypto.randomUUID();
    await deps.sql`
      insert into auth_challenges (id, user_id, purpose, expires_at) values (${challengeId}, ${user.id}, 'login-mfa', ${new Date(Date.now() + 5 * 60_000)})
    `;
    return c.json({ mfaRequired: true, challengeId });
  }
  const activeTenantId = await defaultTenantId(deps.sql, user.id);
  const meta = requestMeta(c);
  const session = await createSession(deps.sql, deps.config, user.id, {
    mfaVerified: false,
    activeTenantId,
    ...meta,
  });
  setSessionCookie(c, session);
  // Expose what the session resolved to so integrators can choose a different facility if the
  // remembered or first-available membership is not the one the caller wants.
  return c.json({
    ok: true,
    csrfToken: session.csrfToken,
    activeTenantId: session.activeTenantId,
    mfaEnrollmentRequired: Boolean(activeTenantId),
  });
});

const EMAIL_CODE_TTL_MS = 10 * 60_000;
const EMAIL_CODE_RESEND_MS = 30_000;
const EMAIL_CODE_MAX_SENDS = 3;
const MFA_MAX_FAILED_ATTEMPTS = 5;
const CHALLENGE_EXPIRED = "Sign-in has expired. Enter your email and password again.";

function sixDigitCode(): string {
  // Largest multiple of 1,000,000 below 2^32, so every code is equally likely.
  const limit = 4_294_000_000;
  const value = new Uint32Array(1);
  do crypto.getRandomValues(value); while (value[0]! >= limit);
  return String(value[0]! % 1_000_000).padStart(6, "0");
}

function emailCodeHash(challengeId: string, code: string): Promise<string> {
  return sha256Hex(`login-email-code:${challengeId}:${code}`);
}

interface RecoveryCode { hash: string; used: boolean }

authRoutes.post("/login/mfa/email", async (c) => {
  const deps = c.get("deps");
  await enforceRateLimit(c, "auth.mfa-email", requestAddress(c));
  const body = await parseJson(c, mfaEmailCodeSchema);
  const rows = await deps.sql`
    select ch.id, ch.user_id, ch.email_code_sends, ch.email_code_sent_at, ch.failed_attempts, u.email, u.status
      from auth_challenges ch join users u on u.id = ch.user_id
     where ch.id = ${body.challengeId} and ch.purpose = 'login-mfa' and ch.consumed_at is null and ch.expires_at > now()
     limit 1
  `;
  const challenge = rows[0];
  if (!challenge || challenge.status !== "active" || Number(challenge.failedAttempts) >= MFA_MAX_FAILED_ATTEMPTS) {
    throw new UnauthorizedError(CHALLENGE_EXPIRED);
  }
  const sends = Number(challenge.emailCodeSends);
  if (sends >= EMAIL_CODE_MAX_SENDS) throw new AppError(429, "rate_limited", "Too many codes requested. Enter your email and password again to request another.");
  if (challenge.emailCodeSentAt && Date.now() - new Date(challenge.emailCodeSentAt as Date).getTime() < EMAIL_CODE_RESEND_MS) {
    throw new AppError(429, "rate_limited", "A code was sent a moment ago. Wait 30 seconds before requesting another.");
  }
  const code = sixDigitCode();
  const sentAt = new Date();
  const expiresAt = new Date(sentAt.getTime() + EMAIL_CODE_TTL_MS);
  const updated = await deps.sql`
    update auth_challenges
       set email_code_hash = ${await emailCodeHash(String(challenge.id), code)}, email_code_expires_at = ${expiresAt},
           email_code_sent_at = ${sentAt}, email_code_sends = email_code_sends + 1, expires_at = greatest(expires_at, ${expiresAt})
     where id = ${challenge.id} and consumed_at is null and email_code_sends = ${sends}
     returning id
  `;
  if (!updated.length) throw new ConflictError("Another code was requested at the same time. Check your email.");
  const to = String(challenge.email);
  const result = await deps.email.send({
    to,
    subject: `${code} is your Medveris sign-in code`,
    text: `Your Medveris sign-in code is ${code}. It expires in 10 minutes.\n\nIf you did not try to sign in, someone may know your password. Reset it at ${deps.config.origin}/forgot-password.`,
  });
  await withAnonymous(deps.sql, async (tx) => {
    await writeAudit(tx, deps.config, {
      actorKind: "anonymous",
      actorUserId: String(challenge.userId),
      action: "auth.mfa.email-code.send",
      decision: result.delivered ? "allow" : "deny",
      reasonCode: result.delivered ? null : "delivery_failed",
      ...auditMeta(c),
      metadata: { adapter: result.adapter, detail: result.detail },
    });
  });
  if (!result.delivered) throw new DependencyError("The sign-in code could not be emailed. Try again shortly or use your authenticator app.");
  return c.json({ ok: true, sentTo: maskEmail(to), expiresAt: expiresAt.toISOString() });
});

authRoutes.post("/login/mfa", async (c) => {
  const deps = c.get("deps");
  await enforceRateLimit(c, "auth.mfa", requestAddress(c));
  const body = await parseJson(c, mfaLoginSchema);
  const challenges = await deps.sql`
    select ch.id, ch.user_id, ch.failed_attempts, ch.email_code_hash, ch.email_code_expires_at,
           u.totp_secret_enc, u.recovery_codes, u.status
      from auth_challenges ch join users u on u.id = ch.user_id
     where ch.id = ${body.challengeId} and ch.purpose = 'login-mfa' and ch.consumed_at is null and ch.expires_at > now()
     limit 1
  `;
  const challenge = challenges[0];
  if (!challenge || challenge.status !== "active" || Number(challenge.failedAttempts) >= MFA_MAX_FAILED_ATTEMPTS) {
    throw new UnauthorizedError(CHALLENGE_EXPIRED);
  }
  let method: "totp" | "email" | "recovery" | null = null;
  let recoveryHash: string | null = null;
  // Set when the stored authenticator secret cannot be opened with MFA_ENCRYPTION_KEY. That is a
  // configuration fault on our side, never a wrong code, so it must not consume the user's attempts
  // and must not stop the other verification methods from running.
  let storedTotpError: unknown = null;
  if (/^\d{6}$/.test(body.code)) {
    if (challenge.totpSecretEnc) {
      try {
        const secret = await decryptSecret(String(challenge.totpSecretEnc), deps.config.mfaEncryptionKey);
        if (await verifyTotp(secret, body.code)) method = "totp";
      } catch (error) {
        storedTotpError = error;
      }
    }
    if (!method && challenge.emailCodeHash && new Date(challenge.emailCodeExpiresAt as Date).getTime() > Date.now()
      && (await emailCodeHash(String(challenge.id), body.code)) === challenge.emailCodeHash) {
      method = "email";
    }
  } else {
    const hash = await sha256Hex(body.code);
    const codes = (challenge.recoveryCodes ?? []) as RecoveryCode[];
    if (codes.some((entry) => entry.hash === hash && !entry.used)) {
      method = "recovery";
      recoveryHash = hash;
    }
  }
  if (!method) {
    if (storedTotpError) {
      console.error(JSON.stringify({
        event: "mfa_totp_secret_unavailable",
        correlationId: correlationId(c),
        path: routeShape(c.req.path),
        errorClass: storedTotpError instanceof Error ? storedTotpError.name : typeof storedTotpError,
      }));
      throw new AppError(500, "internal_error", "An unexpected error occurred");
    }
    const failed = await deps.sql`
      update auth_challenges set failed_attempts = failed_attempts + 1 where id = ${challenge.id} returning failed_attempts
    `;
    if (Number(failed[0]?.failedAttempts ?? MFA_MAX_FAILED_ATTEMPTS) >= MFA_MAX_FAILED_ATTEMPTS) throw new UnauthorizedError(`Too many incorrect codes. ${CHALLENGE_EXPIRED}`);
    throw new UnauthorizedError("Invalid verification code");
  }
  const userId = String(challenge.userId);
  await deps.sql.begin(async (tx) => {
    const consumed = await tx`
      update auth_challenges set consumed_at = now(), verified_method = ${method} where id = ${body.challengeId} and consumed_at is null returning id
    `;
    if (!consumed.length) throw new UnauthorizedError("MFA challenge has already been used");
    if (recoveryHash) {
      const users = await tx`select recovery_codes from users where id = ${userId} for update`;
      const codes = (users[0]?.recoveryCodes ?? []) as RecoveryCode[];
      if (!codes.some((entry) => entry.hash === recoveryHash && !entry.used)) throw new UnauthorizedError("Recovery code has already been used");
      const next = codes.map((entry) => (entry.hash === recoveryHash ? { ...entry, used: true } : entry));
      await tx`update users set recovery_codes = ${tx.json(next as never)}, updated_at = now() where id = ${userId}`;
    }
    // Receiving the code proves the user controls the address.
    if (method === "email") await tx`update users set email_verified_at = coalesce(email_verified_at, now()) where id = ${userId}`;
  });
  if (method !== "totp") {
    await withAnonymous(deps.sql, async (tx) => {
      await writeAudit(tx, deps.config, {
        actorKind: "anonymous",
        actorUserId: userId,
        action: method === "email" ? "auth.mfa.email-code.verify" : "auth.mfa.recovery-code.use",
        ...auditMeta(c),
      });
    });
  }
  const activeTenantId = await defaultTenantId(deps.sql, String(challenge.userId));
  const meta = requestMeta(c);
  const session = await createSession(deps.sql, deps.config, String(challenge.userId), {
    mfaVerified: true,
    activeTenantId,
    ...meta,
  });
  setSessionCookie(c, session);
  return c.json({ ok: true, csrfToken: session.csrfToken, activeTenantId: session.activeTenantId });
});

authRoutes.post("/logout", async (c) => {
  const auth = c.get("auth");
  if (!auth) {
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ ok: true });
  }
  await revokeCurrentSession(c);
  return c.json({ ok: true });
});

authRoutes.get("/session", async (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return c.json({ authenticated: false });
  const auth = await loadAuthContext(c.get("deps").sql, token);
  if (!auth) {
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ authenticated: false });
  }
  return c.json({
    authenticated: true,
    user: {
      id: auth.user.id,
      email: auth.user.email,
      displayName: auth.user.displayName,
      emailVerified: Boolean(auth.user.emailVerifiedAt),
      mfaEnrolled: Boolean(auth.user.mfaEnrolledAt),
      mfaVerified: auth.mfaVerified,
    },
    memberships: auth.memberships.map((m) => ({ id: m.id, tenantId: m.tenantId, tenantName: m.tenantName, tenantSlug: m.tenantSlug, roles: m.roles })),
    activeTenant: auth.activeTenant,
    patientId: auth.patientId,
    platformRoles: auth.platformRoles,
    csrfToken: auth.session.csrfToken,
  });
});

authRoutes.post("/verify-email", async (c) => {
  const deps = c.get("deps");
  const body = await parseJson(c, verifyEmailSchema);
  const tokenHash = await sha256Hex(body.token);
  const rows = await deps.sql`
    select et.id, et.user_id from email_tokens et
     where et.token_hash = ${tokenHash} and et.purpose = 'verify-email' and et.consumed_at is null and et.expires_at > now()
     limit 1
  `;
  const token = rows[0];
  if (!token) throw new ValidationError("Verification link is invalid or expired");
  await withRegistration(deps.sql, async (tx) => {
    await tx`update users set email_verified_at = now(), updated_at = now() where id = ${token.userId}`;
    await tx`update email_tokens set consumed_at = now() where id = ${token.id}`;
    await writeAudit(tx, deps.config, {
      actorKind: "registration",
      actorUserId: String(token.userId),
      action: "auth.email.verify",
      ...auditMeta(c),
    });
  });
  return c.json({ ok: true });
});

authRoutes.post("/verify-email/resend", async (c) => {
  const deps = c.get("deps");
  const auth = c.get("auth");
  if (!auth) throw new UnauthorizedError();
  if (auth.user.emailVerifiedAt) return c.json({ ok: true, alreadyVerified: true });
  await enforceRateLimit(c, "auth.verify-resend", auth.user.id);
  const token = await withContext(deps.sql, { actorKind: "registration" }, async (tx) => createEmailToken(tx, auth.user.id, "verify-email"));
  const delivery = await deliver(
    c,
    auth.user.email,
    "Verify your Medveris email",
    `Verify your email: ${deps.config.origin}/verify-email?token=${token.token}`,
    token.id,
    auth.user.id,
  );
  return c.json({ ok: true, delivered: delivery.delivered, detail: delivery.detail });
});

authRoutes.post("/forgot-password", async (c) => {
  const deps = c.get("deps");
  await enforceRateLimit(c, "auth.recovery", requestAddress(c));
  const body = await parseJson(c, passwordForgotSchema);
  const rows = await deps.sql`select id from users where email = ${body.email} and status = 'active' limit 1`;
  if (rows[0]) {
    const userId = String(rows[0].id);
    const token = await withContext(deps.sql, { actorKind: "registration" }, async (tx) => createEmailToken(tx, userId, "reset-password"));
    // Delivery failures are recorded on the token only; the response must not reveal whether the account exists.
    await deliver(
      c,
      body.email,
      "Reset your Medveris password",
      `Reset your password: ${deps.config.origin}/reset-password?token=${token.token}`,
      token.id,
      userId,
    );
  }
  return c.json({ ok: true, message: "If an account exists for this email, a password reset link has been sent." });
});

authRoutes.post("/reset-password", async (c) => {
  const deps = c.get("deps");
  await enforceRateLimit(c, "auth.reset", requestAddress(c));
  const body = await parseJson(c, passwordResetSchema);
  const tokenHash = await sha256Hex(body.token);
  const rows = await deps.sql`
    select id, user_id from email_tokens
     where token_hash = ${tokenHash} and purpose = 'reset-password' and consumed_at is null and expires_at > now() limit 1
  `;
  const token = rows[0];
  if (!token) throw new ValidationError("Recovery link is invalid or expired");
  const passwordHash = await hashPassword(body.password);
  await withRegistration(deps.sql, async (tx) => {
    await tx`update users set password_hash = ${passwordHash}, updated_at = now() where id = ${token.userId}`;
    const consumed = await tx`update email_tokens set consumed_at = now() where id = ${token.id} and consumed_at is null returning id`;
    if (!consumed.length) throw new ValidationError("Recovery link is invalid or expired");
    await tx`
      update email_tokens set consumed_at = now()
       where user_id = ${token.userId} and purpose = 'reset-password' and consumed_at is null
    `;
    await tx`update sessions set revoked_at = now(), revoked_reason = 'password-reset' where user_id = ${token.userId} and revoked_at is null`;
    await writeAudit(tx, deps.config, {
      actorKind: "registration",
      actorUserId: String(token.userId),
      action: "auth.password.reset",
      ...auditMeta(c),
    });
  });
  return c.json({ ok: true });
});

authRoutes.post("/mfa/enroll/start", async (c) => {
  const deps = c.get("deps");
  const auth = c.get("auth");
  if (!auth) throw new UnauthorizedError();
  if (auth.user.mfaEnrolledAt) throw new ConflictError("MFA is already enrolled");
  const secret = generateTotpSecret();
  const encrypted = await encryptSecret(secret, deps.config.mfaEncryptionKey);
  await deps.sql`update users set totp_secret_enc = ${encrypted}, updated_at = now() where id = ${auth.user.id}`;
  const label = encodeURIComponent(`Medveris:${auth.user.email}`);
  return c.json({
    secret,
    otpauthUrl: `otpauth://totp/${label}?secret=${secret}&issuer=Medveris&digits=6&period=30`,
    note: "Scan with an authenticator app, then verify a code. The secret is shown once.",
  });
});

authRoutes.post("/mfa/enroll/verify", async (c) => {
  const deps = c.get("deps");
  const auth = c.get("auth");
  if (!auth) throw new UnauthorizedError();
  const body = await parseJson(c, mfaEnrollVerifySchema);
  if (!auth.user.totpSecretEnc) throw new ValidationError("Start MFA enrolment first");
  const secret = await decryptSecret(auth.user.totpSecretEnc, deps.config.mfaEncryptionKey);
  if (!(await verifyTotp(secret, body.code))) throw new ValidationError("Invalid verification code");
  const recoveryCodes = Array.from({ length: 8 }, () => randomToken(9));
  const hashes = await Promise.all(recoveryCodes.map(async (code) => ({ hash: await sha256Hex(code), used: false })));
  await withContext(deps.sql, {
    tenantId: auth.activeTenant?.id ?? null,
    userId: auth.user.id,
    actorKind: "staff",
    roles: auth.activeTenant?.roles ?? [],
  }, async (tx) => {
    await tx`update users set mfa_enrolled_at = now(), recovery_codes = ${tx.json(hashes as never)}, updated_at = now() where id = ${auth.user.id}`;
    await tx`update sessions set mfa_verified_at = now() where id = ${auth.session.id}`;
    await writeAudit(tx, deps.config, {
      actorKind: "staff",
      actorUserId: auth.user.id,
      tenantId: auth.activeTenant?.id ?? null,
      action: "auth.mfa.enroll",
      ...auditMeta(c),
    });
  });
  return c.json({ ok: true, recoveryCodes, warning: "Store these recovery codes securely. They are shown once." });
});

authRoutes.post("/invitations/status", async (c) => {
  const deps = c.get("deps");
  await enforceRateLimit(c, "invitation.status", requestAddress(c));
  const body = await parseJson(c, invitationTokenSchema);
  const auth = c.get("auth");
  return c.json(await describeInvitation(deps.sql, body.token, auth ? { id: auth.user.id, email: auth.user.email } : null));
});

authRoutes.post("/invitations/register", async (c) => {
  const deps = c.get("deps");
  await enforceRateLimit(c, "invitation.register", requestAddress(c));
  const body = await parseJson(c, invitationRegisterSchema);
  await enforceRateLimit(c, "invitation.register.token", await sha256Hex(body.token));
  if (c.get("auth")) throw new AppError(409, "invitation_signed_in", "Sign out before creating a new account for this invitation");
  await requireLegalAcceptance(legalAcknowledgement(body));
  const meta = requestMeta(c);
  const { userId } = await registerInvitee(deps.sql, deps.config, { ...body, meta: auditMeta(c), acceptance: meta });
  const session = await createSession(deps.sql, deps.config, userId, { mfaVerified: false, activeTenantId: null, ...requestMeta(c) });
  setSessionCookie(c, session);
  return c.json({ ok: true, csrfToken: session.csrfToken }, 201);
});

authRoutes.post("/invitations/accept", async (c) => {
  const deps = c.get("deps");
  const auth = requireAuth(c);
  await enforceRateLimit(c, "invitation.accept", auth.user.id);
  if (auth.user.mfaEnrolledAt && !auth.mfaVerified) throw new ForbiddenError("Complete two-step verification before accepting the invitation");
  const body = await parseJson(c, invitationTokenSchema);
  const accepted = await acceptInvitation(deps.sql, deps.config, {
    token: body.token,
    user: { id: auth.user.id, email: auth.user.email },
    meta: auditMeta(c),
  });
  return c.json({ ok: true, ...accepted });
});

authRoutes.post("/invitations/decline", async (c) => {
  const deps = c.get("deps");
  await enforceRateLimit(c, "invitation.decline", requestAddress(c));
  const body = await parseJson(c, invitationTokenSchema);
  await declineInvitation(deps.sql, deps.config, { token: body.token, userId: c.get("auth")?.user.id ?? null, meta: auditMeta(c) });
  return c.json({ ok: true });
});

/**
 * Local-development helper that returns the current authenticator code, so a developer can sign in
 * and finish MFA enrolment without an authenticator app. It is refused unless
 * DEV_SHOW_TOTP_SECRETS is enabled outside production.
 *
 * With `email` it looks up that account, which is what the sign-in challenge needs because no
 * session exists yet. Without `email` it uses the signed-in account, which is what the MFA
 * enrolment screen uses once the setup key has been stored but verification is still pending.
 */
authRoutes.get("/totp/dev", async (c) => {
  const deps = c.get("deps");
  if (!deps.config.devShowTotpSecrets || deps.config.appEnv === "production") throw new NotFoundError();
  const email = c.req.query("email")?.trim();
  const auth = c.get("auth");
  if (!email && !auth) throw new NotFoundError();
  const rows = email
    ? await deps.sql`select totp_secret_enc from users where lower(email) = lower(${email}) limit 1`
    : await deps.sql`select totp_secret_enc from users where id = ${auth!.user.id} limit 1`;
  if (!rows[0]?.totpSecretEnc) throw new NotFoundError();
  const secret = await decryptSecret(String(rows[0].totpSecretEnc), deps.config.mfaEncryptionKey);
  return c.json({ secret, code: await totpCode(secret) });
});

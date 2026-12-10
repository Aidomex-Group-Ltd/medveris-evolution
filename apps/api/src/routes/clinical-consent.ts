import { Hono, type Context } from "hono";
import {
  consentDecisionSchema,
  consentDocumentActionSchema,
  consentDocumentSchema,
  consentExceptionReviewSchema,
  consentExceptionSchema,
  consentPresentSchema,
  consentReasonSchema,
  consentRepresentativeSchema,
  consentRequirementSchema,
  consentWithdrawalSchema,
  uuidSchema,
} from "@medveris/contracts";
import {
  canConsentTransition, checkConsentTemplateAction, consentEventCanonical, consentPlaceholders, consentRecordState, consentStatusAfterDecision,
  consentTemplateCanonical, evaluateConsentRequirement, INPATIENT_PILOT_CONSENT_RULES, sha256Hex, validateConsentDecision, validateConsentTemplate,
  validateConsentWithdrawal, type ConsentCategory, type ConsentRequirement,
} from "@medveris/domain";
import type { Tx } from "@medveris/db";
import { requireStaff, withStaffActor } from "../auth/middleware.js";
import { requestActor, requestAudit, requireRows } from "../lib/actor.js";
import { writeAudit } from "../lib/audit.js";
import { AppError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../lib/errors.js";
import { ensureMatch, parseJson } from "../lib/http.js";
import type { AppEnv } from "../types.js";

/**
 * Clinical consent (HMS parity): consent documents with four-eyes approval, requirements, the patient's
 * representatives, consent records with decisions, signatures, verification, withdrawal and voiding,
 * a hash-chained event log, the requirement check other workflows call, and emergency exceptions.
 */
export const clinicalConsentRoutes = new Hono<AppEnv>();

type Ctx = Context<AppEnv>;
const roles = (c: Ctx) => requestActor(c).roles;
const hasAny = (c: Ctx, allowed: readonly string[]) => roles(c).some((role) => allowed.includes(role));

/** Clinical staff who obtain consent (midwives and ward managers imply nurse; the medical director implies clinician). */
const OBTAINERS = ["clinician", "specialist_clinician", "nurse"];
const VERIFIERS = ["clinician", "specialist_clinician", "medical_director", "facility_admin", "records"];
const DOCUMENT_EDITORS = ["medical_director", "facility_admin"];
const READERS = [...OBTAINERS, ...VERIFIERS];

function require(c: Ctx, allowed: readonly string[], message: string) {
  requireStaff(c);
  if (!hasAny(c, allowed)) throw new ForbiddenError(message);
  return c.get("auth")!;
}

async function linkedPatient(tx: Tx, tenantId: string, patientId: string): Promise<void> {
  const [link] = await tx`select 1 from tenant_patient_links where tenant_id = ${tenantId} and patient_id = ${patientId}`;
  if (!link) throw new NotFoundError("Patient not found in this facility");
}

async function category(tx: Tx, code: string): Promise<ConsentCategory & { name: string }> {
  const [row] = await tx`select * from consent_categories where code = ${code}`;
  if (!row) throw new ValidationError("Unknown consent category");
  return {
    code: String(row.code), name: String(row.name), kind: row.kind === "clinical" ? "clinical" : "authorization",
    signatureRequired: Boolean(row.signatureRequired), witnessRequired: Boolean(row.witnessRequired),
    verificationRequired: Boolean(row.verificationRequired), defaultValidityDays: Number(row.defaultValidityDays),
  };
}

/** Appends a hash-chained event: each event's hash covers its fields and the previous event's hash. */
async function recordEvent(tx: Tx, input: { tenantId: string; consentId: string; action: string; fromStatus: string | null; toStatus: string | null; reason?: string | null; actorId: string }) {
  // Callers hold the consent row lock, so appends for one consent are serialised; (consent_id, seq) is unique.
  const [last] = await tx`select seq, hash from consent_events where consent_id = ${input.consentId} order by seq desc limit 1`;
  const seq = Number(last?.seq ?? 0) + 1;
  const createdAt = new Date().toISOString();
  const prevHash = (last?.hash as string | undefined) ?? null;
  const hash = await sha256Hex(consentEventCanonical({ consentId: input.consentId, seq, action: input.action, fromStatus: input.fromStatus, toStatus: input.toStatus, reason: input.reason ?? null, actorId: input.actorId, createdAt, prevHash }));
  await tx`
    insert into consent_events (id, tenant_id, consent_id, seq, action, from_status, to_status, reason, actor_id, created_at, prev_hash, hash)
    values (${crypto.randomUUID()}, ${input.tenantId}, ${input.consentId}, ${seq}, ${input.action}, ${input.fromStatus}, ${input.toStatus},
      ${input.reason ?? null}, ${input.actorId}, ${createdAt}, ${prevHash}, ${hash})
  `;
}

const reference = (prefix: string) => `${prefix}-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;

// ---------------------------------------------------------------- categories and documents

clinicalConsentRoutes.get("/consent/categories", async (c) => {
  require(c, [...READERS, ...DOCUMENT_EDITORS], "Consent is not available to this role");
  const rows = await withStaffActor(c, async (tx) => tx`select * from consent_categories order by sort`);
  return c.json({ categories: rows });
});

clinicalConsentRoutes.get("/consent/documents", async (c) => {
  const auth = require(c, [...READERS, ...DOCUMENT_EDITORS], "Consent documents are not available to this role");
  const rows = await withStaffActor(c, async (tx) => tx`
    select v.id, v.code, v.version, v.category_code, v.language, v.title, v.body, v.content_hash, v.status, v.author_id, v.submitted_by,
           v.decided_by, v.decided_at, v.decision_note, v.created_at, u.display_name as author_name
      from consent_document_versions v join users u on u.id = v.author_id
     where v.tenant_id = ${auth.activeTenant!.id}
     order by v.code, v.language, v.version desc
  `);
  return c.json({ documents: rows });
});

/** A new draft version of a consent document (the next version number for its code and language). */
clinicalConsentRoutes.post("/consent/documents", async (c) => {
  const auth = require(c, DOCUMENT_EDITORS, "Only the medical director or a facility administrator writes consent documents");
  const body = await parseJson(c, consentDocumentSchema);
  const checked = validateConsentTemplate({ title: body.title, language: body.language, body: { sections: body.sections } });
  if (!checked.ok) throw new ValidationError(checked.error, { field: checked.field });
  const id = crypto.randomUUID();
  const hash = await sha256Hex(consentTemplateCanonical(checked.value.title, checked.value.body));
  const version = await withStaffActor(c, async (tx) => {
    await category(tx, body.categoryCode);
    const [last] = await tx`
      select max(version)::int as version from consent_document_versions where tenant_id = ${auth.activeTenant!.id} and code = ${body.code} and language = ${checked.value.language}
    `;
    const next = Number(last?.version ?? 0) + 1;
    await tx`
      insert into consent_document_versions (id, tenant_id, code, version, category_code, language, title, body, content_hash, author_id)
      values (${id}, ${auth.activeTenant!.id}, ${body.code}, ${next}, ${body.categoryCode}, ${checked.value.language}, ${checked.value.title},
        ${tx.json(checked.value.body as never)}, ${hash}, ${auth.user.id})
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "consent.document.draft", { resourceType: "ConsentDocument", resourceId: id, metadata: { code: body.code, version: next, contentHash: hash } }));
    return next;
  });
  return c.json({ ok: true, document: { id, version, contentHash: hash, placeholders: consentPlaceholders(checked.value.body.sections) } }, 201);
});

clinicalConsentRoutes.post("/consent/documents/:id/actions", async (c) => {
  const auth = require(c, DOCUMENT_EDITORS, "Only the medical director or a facility administrator manages consent documents");
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, consentDocumentActionSchema);
  const to = await withStaffActor(c, async (tx) => {
    const [version] = await tx`
      select id, code, language, status, author_id, submitted_by, body from consent_document_versions
       where id = ${id} and tenant_id = ${auth.activeTenant!.id} for update
    `;
    const decision = checkConsentTemplateAction(
      version ? { status: String(version.status), authorId: String(version.authorId), submittedBy: (version.submittedBy as string | null) ?? null } : null,
      body.action, { id: auth.user.id, canEdit: true, canApprove: true },
    );
    if ("status" in decision) throw new AppError(decision.status, decision.status === 409 ? "conflict" : decision.status === 404 ? "not_found" : "forbidden", decision.error);
    if (body.action === "submit") {
      const left = consentPlaceholders(((version!.body as { sections: Array<{ key: string; heading: string; text: string }> }).sections) ?? []);
      if (left.length) throw new ValidationError(`Complete the placeholders before submitting: ${left.join(", ")}`, { placeholders: left });
    }
    if (decision.to === "published") {
      // Publishing retires the version it replaces.
      await tx`
        update consent_document_versions set status = 'retired', updated_at = now()
         where tenant_id = ${auth.activeTenant!.id} and code = ${version!.code} and language = ${version!.language} and status = 'published'
      `;
    }
    await tx`
      update consent_document_versions
         set status = ${decision.to},
             submitted_by = case when ${body.action === "submit"} then ${auth.user.id}::uuid else submitted_by end,
             decided_by = case when ${["approve", "reject"].includes(body.action)} then ${auth.user.id}::uuid else decided_by end,
             decided_at = case when ${["approve", "reject"].includes(body.action)} then now() else decided_at end,
             decision_note = coalesce(${body.note || null}, decision_note), updated_at = now()
       where id = ${id}
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, `consent.document.${body.action}`, { resourceType: "ConsentDocument", resourceId: id, metadata: { to: decision.to, note: body.note || null } }));
    return decision.to;
  });
  return c.json({ ok: true, status: to });
});

// ---------------------------------------------------------------- requirements

async function requirementsFor(tx: Tx, tenantId: string): Promise<ConsentRequirement[]> {
  const rows = await tx`select * from consent_requirements where tenant_id = ${tenantId}`;
  if (!rows.length) return [...INPATIENT_PILOT_CONSENT_RULES];
  return rows.map((row) => ({
    id: String(row.id), department: String(row.department), trigger: String(row.trigger), procedureCode: (row.procedureCode as string | null) ?? null,
    categoryCode: String(row.categoryCode), mode: row.mode as ConsentRequirement["mode"], emergencyException: Boolean(row.emergencyException), graceHours: Number(row.graceHours),
  }));
}

clinicalConsentRoutes.get("/consent/requirements", async (c) => {
  const auth = require(c, [...READERS, ...DOCUMENT_EDITORS], "Consent rules are not available to this role");
  const data = await withStaffActor(c, async (tx) => {
    const own = await tx`select count(*)::int as n from consent_requirements where tenant_id = ${auth.activeTenant!.id}`;
    return { requirements: await requirementsFor(tx, auth.activeTenant!.id), source: Number(own[0]?.n ?? 0) ? "facility" : "default-inpatient-pilot" };
  });
  return c.json(data);
});

/** Sets one rule. The first rule a facility sets copies the default policy, so nothing is silently dropped. */
clinicalConsentRoutes.post("/consent/requirements", async (c) => {
  const auth = require(c, DOCUMENT_EDITORS, "Only the medical director or a facility administrator sets consent rules");
  const body = await parseJson(c, consentRequirementSchema);
  await withStaffActor(c, async (tx) => {
    await category(tx, body.categoryCode);
    const [own] = await tx`select count(*)::int as n from consent_requirements where tenant_id = ${auth.activeTenant!.id}`;
    if (!Number(own?.n ?? 0)) {
      for (const rule of INPATIENT_PILOT_CONSENT_RULES) {
        await tx`
          insert into consent_requirements (id, tenant_id, department, trigger, procedure_code, category_code, mode, emergency_exception, grace_hours, created_by)
          values (${crypto.randomUUID()}, ${auth.activeTenant!.id}, ${rule.department}, ${rule.trigger}, ${rule.procedureCode}, ${rule.categoryCode}, ${rule.mode},
            ${rule.emergencyException}, ${rule.graceHours}, ${auth.user.id})
        `;
      }
    }
    await tx`
      insert into consent_requirements (id, tenant_id, department, trigger, procedure_code, category_code, mode, emergency_exception, grace_hours, note, created_by)
      values (${crypto.randomUUID()}, ${auth.activeTenant!.id}, ${body.department}, ${body.trigger}, ${body.procedureCode ?? null}, ${body.categoryCode}, ${body.mode},
        ${body.emergencyException}, ${body.graceHours}, ${body.note || null}, ${auth.user.id})
      on conflict (tenant_id, department, trigger, coalesce(procedure_code, '')) do update
        set category_code = excluded.category_code, mode = excluded.mode, emergency_exception = excluded.emergency_exception,
            grace_hours = excluded.grace_hours, note = excluded.note
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "consent.requirement.set", { resourceType: "ConsentRequirement", resourceId: null, metadata: body as Record<string, unknown> }));
  });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- representatives

clinicalConsentRoutes.get("/patients/:id/consent-representatives", async (c) => {
  const auth = require(c, READERS, "Consent is not available to this role");
  const patientId = uuidSchema.parse(c.req.param("id"));
  const rows = await withStaffActor(c, async (tx) => {
    await linkedPatient(tx, auth.activeTenant!.id, patientId);
    return tx`select * from consent_representatives where tenant_id = ${auth.activeTenant!.id} and patient_id = ${patientId} order by created_at desc`;
  });
  return c.json({ representatives: rows });
});

clinicalConsentRoutes.post("/patients/:id/consent-representatives", async (c) => {
  const auth = require(c, [...OBTAINERS, "records"], "Only clinical or records staff record a representative");
  const patientId = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, consentRepresentativeSchema);
  const id = crypto.randomUUID();
  await withStaffActor(c, async (tx) => {
    await linkedPatient(tx, auth.activeTenant!.id, patientId);
    await tx`
      insert into consent_representatives (id, tenant_id, patient_id, name, relationship, authority_basis, verification_method, id_number, phone, document_id, effective_from, expires_at, created_by)
      values (${id}, ${auth.activeTenant!.id}, ${patientId}, ${body.name}, ${body.relationship}, ${body.authorityBasis}, ${body.verificationMethod}, ${body.idNumber || null},
        ${body.phone || null}, ${body.documentId ?? null}, ${body.effectiveFrom ? new Date(body.effectiveFrom) : new Date()}, ${body.expiresAt ? new Date(body.expiresAt) : null}, ${auth.user.id})
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "consent.representative.record", { subjectPatientId: patientId, resourceType: "ConsentRepresentative", resourceId: id, metadata: { authorityBasis: body.authorityBasis } }));
  });
  return c.json({ ok: true, representative: { id } }, 201);
});

clinicalConsentRoutes.post("/consent-representatives/:id/revoke", async (c) => {
  const auth = require(c, [...OBTAINERS, "records"], "Only clinical or records staff revoke a representative");
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, consentReasonSchema);
  await withStaffActor(c, async (tx) => {
    const updated = await tx`
      update consent_representatives set status = 'revoked', revoked_reason = ${body.reason}
       where id = ${id} and tenant_id = ${auth.activeTenant!.id} and status = 'active' returning patient_id
    `;
    if (!updated[0]) throw new ConflictError("The representative was not found or is already revoked");
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "consent.representative.revoke", { subjectPatientId: String(updated[0].patientId), resourceType: "ConsentRepresentative", resourceId: id, metadata: { reason: body.reason } }));
  });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- consent records

const RECORD_COLUMNS = (tx: Tx) => tx`
  r.id, r.reference, r.patient_id, r.category_code, cat.name as category_name, r.document_version_id, r.content_hash, r.procedure_code,
  r.procedure_id, r.admission_id, r.status, r.decision, r.signer_type, r.representative_id, r.capacity, r.method, r.risks_explained,
  r.benefits_explained, r.alternatives_explained, r.questions, r.interpreter, r.witness_name, r.decision_note, r.valid_from, r.expires_at,
  r.obtained_by, u.display_name as obtained_by_name, r.decided_at, r.verified_by, r.verified_at, r.status_reason, r.version, r.created_at
`;

clinicalConsentRoutes.get("/patients/:id/clinical-consents", async (c) => {
  const auth = require(c, READERS, "Consent is not available to this role");
  const patientId = uuidSchema.parse(c.req.param("id"));
  const rows = await withStaffActor(c, async (tx) => {
    await linkedPatient(tx, auth.activeTenant!.id, patientId);
    return tx`
      select ${RECORD_COLUMNS(tx)} from consent_records r join consent_categories cat on cat.code = r.category_code join users u on u.id = r.obtained_by
       where r.tenant_id = ${auth.activeTenant!.id} and r.patient_id = ${patientId} order by r.created_at desc
    `;
  });
  await withStaffActor(c, async (tx) => writeAudit(tx, c.get("deps").config, requestAudit(c, "consent.records.read", { subjectPatientId: patientId, resourceType: "ConsentRecord", resourceId: patientId })));
  const now = new Date();
  return c.json({ consents: rows.map((row) => ({ ...row, state: consentRecordState({ status: String(row.status), validFrom: row.validFrom as string | null, expiresAt: row.expiresAt as string | null }, now) })) });
});

clinicalConsentRoutes.get("/clinical-consents/:id", async (c) => {
  const auth = require(c, READERS, "Consent is not available to this role");
  const id = uuidSchema.parse(c.req.param("id"));
  const data = await withStaffActor(c, async (tx) => {
    const record = await requireRows(await tx`
      select ${RECORD_COLUMNS(tx)} from consent_records r join consent_categories cat on cat.code = r.category_code join users u on u.id = r.obtained_by
       where r.id = ${id} and r.tenant_id = ${auth.activeTenant!.id}
    `, "Consent not found");
    const events = await tx`select seq, action, from_status, to_status, reason, actor_id, created_at, hash from consent_events where consent_id = ${id} order by seq`;
    const signatures = await tx`select role, name, sha256, created_at from consent_signatures where consent_id = ${id}`;
    const withdrawals = await tx`select scope, scope_text, requested_by, requester_name, verification_method, reason, created_at from consent_withdrawals where consent_id = ${id}`;
    return { record, events, signatures, withdrawals };
  });
  await withStaffActor(c, async (tx) => writeAudit(tx, c.get("deps").config, requestAudit(c, "consent.record.read", { subjectPatientId: String(data.record.patientId), resourceType: "ConsentRecord", resourceId: id })));
  return c.json(data);
});

/** Presents a consent to the patient: the document version (if any) is fixed by its content hash. */
clinicalConsentRoutes.post("/patients/:id/clinical-consents", async (c) => {
  const auth = require(c, OBTAINERS, "Only clinical staff obtain consent");
  const patientId = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, consentPresentSchema);
  const id = crypto.randomUUID();
  const ref = reference("CON");
  await withStaffActor(c, async (tx) => {
    await linkedPatient(tx, auth.activeTenant!.id, patientId);
    await category(tx, body.categoryCode);
    let contentHash: string | null = null;
    if (body.documentVersionId) {
      const document = await requireRows(await tx`
        select id, category_code, status, content_hash from consent_document_versions where id = ${body.documentVersionId} and tenant_id = ${auth.activeTenant!.id}
      `, "Consent document not found");
      if (document.status !== "published") throw new ConflictError("Only an approved (published) consent document can be presented");
      if (document.categoryCode !== body.categoryCode) throw new ValidationError("The document is for another kind of consent");
      contentHash = String(document.contentHash);
    }
    if (body.admissionId) {
      const [admission] = await tx`select patient_id from admissions where id = ${body.admissionId} and tenant_id = ${auth.activeTenant!.id}`;
      if (!admission || String(admission.patientId) !== patientId) throw new ValidationError("The admission belongs to another patient");
    }
    await tx`
      insert into consent_records (id, tenant_id, reference, patient_id, category_code, document_version_id, content_hash, procedure_code, procedure_id, admission_id, status, obtained_by)
      values (${id}, ${auth.activeTenant!.id}, ${ref}, ${patientId}, ${body.categoryCode}, ${body.documentVersionId ?? null}, ${contentHash},
        ${body.procedureCode ?? null}, ${body.procedureId ?? null}, ${body.admissionId ?? null}, 'presented', ${auth.user.id})
    `;
    await recordEvent(tx, { tenantId: auth.activeTenant!.id, consentId: id, action: "present", fromStatus: null, toStatus: "presented", actorId: auth.user.id });
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "consent.present", { subjectPatientId: patientId, resourceType: "ConsentRecord", resourceId: id, metadata: { category: body.categoryCode, procedureCode: body.procedureCode ?? null } }));
  });
  return c.json({ ok: true, consent: { id, reference: ref, status: "presented" } }, 201);
});

clinicalConsentRoutes.post("/clinical-consents/:id/decision", async (c) => {
  const auth = require(c, OBTAINERS, "Only clinical staff record a consent decision");
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, consentDecisionSchema);
  const status = await withStaffActor(c, async (tx) => {
    const record = await requireRows(await tx`
      select id, patient_id, category_code, status, version from consent_records where id = ${id} and tenant_id = ${auth.activeTenant!.id} for update
    `, "Consent not found");
    ensureMatch(body.expectedVersion, Number(record.version));
    if (!["presented", "pending_signature"].includes(String(record.status))) throw new ConflictError(`This consent is ${record.status}; a decision can no longer be recorded`);
    const kind = await category(tx, String(record.categoryCode));
    const representative = body.representativeId
      ? (await tx`select status, authority_basis, expires_at from consent_representatives where id = ${body.representativeId} and tenant_id = ${auth.activeTenant!.id} and patient_id = ${record.patientId}`)[0]
      : null;
    if (body.signerType === "representative" && body.representativeId && !representative) throw new ValidationError("The representative belongs to another patient");
    const checked = validateConsentDecision(body, kind, representative ? { status: String(representative.status), authorityBasis: String(representative.authorityBasis), expiresAt: representative.expiresAt as string | null } : null);
    if (!checked.ok) throw new ValidationError(checked.error, { field: checked.field });
    const value = checked.value;
    const next = consentStatusAfterDecision(value.decision, kind);
    if (!canConsentTransition(String(record.status), next)) throw new ConflictError(`A ${record.status} consent cannot become ${next}`);
    const now = new Date();
    const expiresAt = value.decision === "agree" ? new Date(now.getTime() + value.validDays * 86_400_000) : null;
    await tx`
      update consent_records
         set status = ${next}, decision = ${value.decision}, signer_type = ${value.signerType}, representative_id = ${body.representativeId ?? null},
             capacity = ${value.capacity}, method = ${value.method}, scan_document_id = ${value.scanDocumentId}, risks_explained = ${value.risks},
             benefits_explained = ${value.benefits}, alternatives_explained = ${value.alternatives}, questions = ${value.questions}, interpreter = ${value.interpreter},
             witness_name = ${value.witnessName}, decision_note = ${value.decisionNote}, valid_from = ${value.decision === "agree" ? now : null}, expires_at = ${expiresAt},
             decided_at = ${now}, version = version + 1, updated_at = now()
       where id = ${id}
    `;
    for (const [role, signature, name] of [["signer", value.signature, body.signerName || (value.signerType === "patient" ? "Patient" : "Representative")], ["witness", value.witnessSignature, value.witnessName ?? "Witness"]] as const) {
      if (!signature) continue;
      const image = Buffer.from(signature.base64, "base64");
      await tx`
        insert into consent_signatures (id, tenant_id, consent_id, role, name, image_png, sha256)
        values (${crypto.randomUUID()}, ${auth.activeTenant!.id}, ${id}, ${role}, ${name}, ${image}, ${await sha256Hex(new Uint8Array(image))})
      `;
    }
    await recordEvent(tx, { tenantId: auth.activeTenant!.id, consentId: id, action: `decision.${value.decision}`, fromStatus: String(record.status), toStatus: next, reason: value.decisionNote, actorId: auth.user.id });
    await writeAudit(tx, c.get("deps").config, requestAudit(c, `consent.decision.${value.decision}`, {
      subjectPatientId: String(record.patientId), resourceType: "ConsentRecord", resourceId: id, metadata: { method: value.method, signerType: value.signerType, status: next },
    }));
    return next;
  });
  return c.json({ ok: true, status });
});

/** Verification (for categories that need it): someone other than the clinician who obtained it. */
clinicalConsentRoutes.post("/clinical-consents/:id/verify", async (c) => {
  const auth = require(c, VERIFIERS, "Only a clinician, the medical director, records or a facility administrator verifies consent");
  const id = uuidSchema.parse(c.req.param("id"));
  await withStaffActor(c, async (tx) => {
    const record = await requireRows(await tx`select id, patient_id, status, obtained_by from consent_records where id = ${id} and tenant_id = ${auth.activeTenant!.id} for update`, "Consent not found");
    if (record.status !== "signed") throw new ConflictError("Only a signed consent awaiting verification can be verified");
    if (String(record.obtainedBy) === auth.user.id) throw new ForbiddenError("Consent is verified by someone other than the person who obtained it");
    await tx`update consent_records set status = 'verified', verified_by = ${auth.user.id}, verified_at = now(), version = version + 1, updated_at = now() where id = ${id}`;
    await recordEvent(tx, { tenantId: auth.activeTenant!.id, consentId: id, action: "verify", fromStatus: "signed", toStatus: "verified", actorId: auth.user.id });
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "consent.verify", { subjectPatientId: String(record.patientId), resourceType: "ConsentRecord", resourceId: id }));
  });
  return c.json({ ok: true });
});

clinicalConsentRoutes.post("/clinical-consents/:id/withdraw", async (c) => {
  const auth = require(c, [...OBTAINERS, "records"], "Only clinical or records staff record a withdrawal");
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, consentWithdrawalSchema);
  await withStaffActor(c, async (tx) => {
    const [record] = await tx`select id, patient_id, status from consent_records where id = ${id} and tenant_id = ${auth.activeTenant!.id} for update`;
    const checked = validateConsentWithdrawal(body, record ? { status: String(record.status) } : null);
    if (!checked.ok) {
      if (checked.status === 404) throw new NotFoundError(checked.error);
      if (checked.status === 409) throw new ConflictError(checked.error);
      throw new ValidationError(checked.error, { field: checked.field });
    }
    const value = checked.value;
    await tx`
      insert into consent_withdrawals (id, tenant_id, consent_id, scope, scope_text, requested_by, requester_name, verification_method, reason, recorded_by)
      values (${crypto.randomUUID()}, ${auth.activeTenant!.id}, ${id}, ${value.scope}, ${value.scopeText}, ${value.requestedBy}, ${value.requesterName}, ${value.verification}, ${value.reason}, ${auth.user.id})
    `;
    // A partial withdrawal is recorded against the consent, which stays in force for the rest.
    if (value.scope === "full") {
      await tx`update consent_records set status = 'withdrawn', status_reason = ${value.reason}, version = version + 1, updated_at = now() where id = ${id}`;
    }
    await recordEvent(tx, { tenantId: auth.activeTenant!.id, consentId: id, action: `withdraw.${value.scope}`, fromStatus: String(record!.status), toStatus: value.scope === "full" ? "withdrawn" : String(record!.status), reason: value.reason ?? value.scopeText, actorId: auth.user.id });
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "consent.withdraw", { subjectPatientId: String(record!.patientId), resourceType: "ConsentRecord", resourceId: id, metadata: { scope: value.scope } }));
  });
  return c.json({ ok: true });
});

/** Voiding corrects a record made in error: by the clinician who obtained it, or the medical director. */
clinicalConsentRoutes.post("/clinical-consents/:id/void", async (c) => {
  const auth = require(c, [...OBTAINERS, "medical_director"], "Only clinical staff void a consent record");
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, consentReasonSchema);
  await withStaffActor(c, async (tx) => {
    const record = await requireRows(await tx`select id, patient_id, status, obtained_by from consent_records where id = ${id} and tenant_id = ${auth.activeTenant!.id} for update`, "Consent not found");
    if (String(record.obtainedBy) !== auth.user.id && !roles(c).includes("medical_director")) throw new ForbiddenError("Only the clinician who obtained it, or the medical director, voids a consent record");
    if (!canConsentTransition(String(record.status), "voided")) throw new ConflictError(`A ${record.status} consent cannot be voided`);
    await tx`update consent_records set status = 'voided', status_reason = ${body.reason}, version = version + 1, updated_at = now() where id = ${id}`;
    await recordEvent(tx, { tenantId: auth.activeTenant!.id, consentId: id, action: "void", fromStatus: String(record.status), toStatus: "voided", reason: body.reason, actorId: auth.user.id });
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "consent.void", { subjectPatientId: String(record.patientId), resourceType: "ConsentRecord", resourceId: id, metadata: { reason: body.reason } }));
  });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- requirement check

/** Whether a patient's consents satisfy the rule for a trigger; other workflows call this before acting. */
export async function checkConsent(tx: Tx, input: { tenantId: string; patientId: string; department: string; trigger: string; procedureCode?: string | null; procedureId?: string | null; admissionId?: string | null; admittedAt?: string | Date | null }) {
  const requirements = await requirementsFor(tx, input.tenantId);
  const consents = await tx`
    select category_code, procedure_code, procedure_id, admission_id, status, valid_from, expires_at, reference
      from consent_records where tenant_id = ${input.tenantId} and patient_id = ${input.patientId} and status in ('active', 'verified')
  `;
  const exceptions = await tx`
    select reference, trigger, procedure_code, expires_at from consent_exceptions
     where tenant_id = ${input.tenantId} and patient_id = ${input.patientId} and expires_at > now()
  `;
  return evaluateConsentRequirement({
    requirements,
    consents: consents.map((row) => ({ categoryCode: String(row.categoryCode), procedureCode: (row.procedureCode as string | null) ?? null, procedureId: (row.procedureId as string | null) ?? null, admissionId: (row.admissionId as string | null) ?? null, status: String(row.status), validFrom: row.validFrom as string | null, expiresAt: row.expiresAt as string | null })),
    exceptions: exceptions.map((row) => ({ reference: String(row.reference), trigger: String(row.trigger), procedureCode: (row.procedureCode as string | null) ?? null, expiresAt: row.expiresAt as string })),
    department: input.department, trigger: input.trigger, procedureCode: input.procedureCode ?? null, procedureId: input.procedureId ?? null,
    admissionId: input.admissionId ?? null, admittedAt: input.admittedAt ?? null,
  });
}

clinicalConsentRoutes.get("/patients/:id/consent-check", async (c) => {
  const auth = require(c, READERS, "Consent is not available to this role");
  const patientId = uuidSchema.parse(c.req.param("id"));
  const trigger = String(c.req.query("trigger") ?? "");
  if (!["admission", "procedure", "transfusion", "photography", "research", "disclosure"].includes(trigger)) throw new ValidationError("Choose the trigger to check");
  const result = await withStaffActor(c, async (tx) => {
    await linkedPatient(tx, auth.activeTenant!.id, patientId);
    return checkConsent(tx, {
      tenantId: auth.activeTenant!.id, patientId, department: String(c.req.query("department") ?? "inpatient"), trigger,
      procedureCode: c.req.query("procedureCode") ?? null, procedureId: c.req.query("procedureId") ? uuidSchema.parse(c.req.query("procedureId")) : null,
      admissionId: c.req.query("admissionId") ? uuidSchema.parse(c.req.query("admissionId")) : null,
    });
  });
  return c.json(result);
});

// ---------------------------------------------------------------- emergency exceptions

clinicalConsentRoutes.post("/patients/:id/consent-exceptions", async (c) => {
  const auth = require(c, ["clinician", "specialist_clinician"], "Only a clinician records an emergency consent exception");
  const patientId = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, consentExceptionSchema);
  const id = crypto.randomUUID();
  const ref = reference("CEX");
  await withStaffActor(c, async (tx) => {
    await linkedPatient(tx, auth.activeTenant!.id, patientId);
    const check = await checkConsent(tx, { tenantId: auth.activeTenant!.id, patientId, department: body.department, trigger: body.trigger, procedureCode: body.procedureCode ?? null });
    if (!check.applies) throw new ValidationError("No consent rule applies here, so no exception is needed");
    if (!check.emergencyAllowed) throw new ForbiddenError("This consent can never be replaced by an emergency exception");
    const expiresAt = new Date(Date.now() + body.hours * 3_600_000);
    await tx`
      insert into consent_exceptions (id, tenant_id, reference, patient_id, trigger, procedure_code, admission_id, emergency, intervention, reason_no_consent, justification, hours, expires_at, created_by)
      values (${id}, ${auth.activeTenant!.id}, ${ref}, ${patientId}, ${body.trigger}, ${body.procedureCode ?? null}, ${body.admissionId ?? null}, ${body.emergency},
        ${body.intervention}, ${body.reasonNoConsent}, ${body.justification}, ${body.hours}, ${expiresAt}, ${auth.user.id})
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "consent.exception.record", { subjectPatientId: patientId, resourceType: "ConsentException", resourceId: id, metadata: { trigger: body.trigger, procedureCode: body.procedureCode ?? null, hours: body.hours } }));
  });
  return c.json({ ok: true, exception: { id, reference: ref } }, 201);
});

clinicalConsentRoutes.get("/consent-exceptions", async (c) => {
  const auth = require(c, ["medical_director", "facility_admin", ...OBTAINERS], "Consent exceptions are not available to this role");
  const pending = c.req.query("review") === "pending";
  const rows = await withStaffActor(c, async (tx) => tx`
    select e.*, p.given_name, p.family_name, u.display_name as created_by_name
      from consent_exceptions e join patients p on p.id = e.patient_id join users u on u.id = e.created_by
     where e.tenant_id = ${auth.activeTenant!.id} ${pending ? tx`and e.reviewed_at is null` : tx``}
     order by e.created_at desc limit 100
  `);
  return c.json({ exceptions: rows });
});

clinicalConsentRoutes.post("/consent-exceptions/:id/review", async (c) => {
  const auth = require(c, ["medical_director"], "Only the medical director reviews emergency consent exceptions");
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, consentExceptionReviewSchema);
  await withStaffActor(c, async (tx) => {
    const exception = await requireRows(await tx`select id, patient_id, created_by, reviewed_at from consent_exceptions where id = ${id} and tenant_id = ${auth.activeTenant!.id} for update`, "Exception not found");
    if (exception.reviewedAt) throw new ConflictError("This exception has already been reviewed");
    if (String(exception.createdBy) === auth.user.id) throw new ForbiddenError("An exception is reviewed by someone other than the clinician who recorded it");
    await tx`update consent_exceptions set reviewed_by = ${auth.user.id}, reviewed_at = now(), review_outcome = ${body.outcome}, review_note = ${body.note} where id = ${id}`;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "consent.exception.review", { subjectPatientId: String(exception.patientId), resourceType: "ConsentException", resourceId: id, metadata: { outcome: body.outcome } }));
  });
  return c.json({ ok: true });
});

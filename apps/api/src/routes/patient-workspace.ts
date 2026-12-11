import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  DISCOVERY_PURPOSES,
  PHONE_MATCH_SUFFIX_DIGITS,
  discoveryEncounterKey,
  discoveryPhoneDigits,
  discoveryPurposeAllowed,
  discoveryPurposesFor,
  patientWorkspaceKey,
  projectDiscoveryRow,
  workspaceSectionsFor,
  type DiscoveryPurpose,
  type DiscoveryRow,
} from "@medveris/domain";
import type { Tx } from "@medveris/db";
import { requireStaff, withStaffActor } from "../auth/middleware.js";
import { requestActor, requestAudit } from "../lib/actor.js";
import { writeAudit } from "../lib/audit.js";
import { ForbiddenError, NotFoundError, ValidationError } from "../lib/errors.js";
import { enforceRateLimit } from "../lib/rate-limit.js";
import type { AppEnv } from "../types.js";

/**
 * Patient workspace and purpose-bound discovery (ENHANCEMENTS Phase 3).
 *
 * Keys are the internal UUID or the immutable `public_id` (DEC-04 C, DEC-08 A). A merged identity
 * never opens a workspace: it answers with the survivor so bookmarks, encounter, queue and invoice
 * links land on the surviving record. Only patients linked to the active facility are visible.
 */
export const patientWorkspaceRoutes = new Hono<AppEnv>();

const discoverSchema = z.object({
  q: z.string().trim().min(2).max(120),
  purpose: z.enum(DISCOVERY_PURPOSES),
  dateOfBirth: z.string().date().optional().or(z.literal("").transform(() => undefined)),
  limit: z.coerce.number().int().min(1).max(25).default(10),
});

interface ResolvedPatient {
  id: string;
  publicId: string;
  mergedFrom: string | null;
}

/** Resolves a key to the surviving, facility-linked patient. Unlinked and unknown keys are indistinguishable. */
async function resolvePatient(tx: Tx, tenantId: string, rawKey: string): Promise<ResolvedPatient> {
  const key = patientWorkspaceKey(rawKey);
  if (!key) throw new ValidationError("A patient ID or record key is required");
  const [row] = key.kind === "uuid"
    ? await tx`select id, public_id, merged_into from patients where id = ${key.value}::uuid`
    : await tx`select id, public_id, merged_into from patients where public_id = ${key.value}`;
  if (!row) throw new NotFoundError("Patient is not linked to this facility");
  let current = { id: String(row.id), publicId: String(row.publicId), mergedInto: row.mergedInto ? String(row.mergedInto) : null };
  const origin = current.publicId;
  // Follow the merge chain to its survivor; a chain longer than a handful is a data fault, not a patient.
  for (let hops = 0; current.mergedInto && hops < 8; hops++) {
    const [next] = await tx`select id, public_id, merged_into from patients where id = ${current.mergedInto}::uuid`;
    if (!next) break;
    current = { id: String(next.id), publicId: String(next.publicId), mergedInto: next.mergedInto ? String(next.mergedInto) : null };
  }
  if (current.mergedInto) throw new NotFoundError("Patient is not linked to this facility");
  const [linked] = await tx`select 1 from tenant_patient_links where tenant_id = ${tenantId} and patient_id = ${current.id}::uuid`;
  if (!linked) throw new NotFoundError("Patient is not linked to this facility");
  return { id: current.id, publicId: current.publicId, mergedFrom: origin === current.publicId ? null : origin };
}

function rolesOf(c: Context<AppEnv>): string[] {
  return requestActor(c).roles as string[];
}

patientWorkspaceRoutes.get("/patients/discover/purposes", (c) => {
  requireStaff(c);
  return c.json({ purposes: discoveryPurposesFor(rolesOf(c)) });
});

patientWorkspaceRoutes.get("/patients/discover", async (c) => {
  requireStaff(c);
  const auth = c.get("auth")!;
  const parsed = discoverSchema.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
  if (!parsed.success) throw new ValidationError("A search term of at least two characters and a valid purpose are required");
  const query = parsed.data;
  const purpose: DiscoveryPurpose = query.purpose;
  const roles = rolesOf(c);
  const tenantId = auth.activeTenant!.id;
  if (!discoveryPurposeAllowed(roles, purpose)) {
    await withStaffActor(c, (tx) => writeAudit(tx, c.get("deps").config, requestAudit(c, "patient.discover", {
      decision: "deny", reasonCode: "purpose-not-permitted", metadata: { purpose },
    })));
    throw new ForbiddenError("Your role may not search for patients for this purpose");
  }
  await enforceRateLimit(c, "patient.discover", auth.user.id);
  const term = `${query.q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
  // A phone number or an encounter ID is matched as such; the phone itself is never returned.
  const phoneDigits = discoveryPhoneDigits(query.q);
  const phoneSuffix = phoneDigits && phoneDigits.length >= PHONE_MATCH_SUFFIX_DIGITS ? phoneDigits.slice(-PHONE_MATCH_SUFFIX_DIGITS) : null;
  const phonePrefix = phoneDigits && !phoneSuffix ? `${phoneDigits}%` : null;
  const encounterKey = discoveryEncounterKey(query.q);
  const rows = await withStaffActor(c, async (tx) => {
    const found = await tx`
      select p.id, p.public_id, p.patient_number, p.given_name, p.family_name, to_char(p.date_of_birth, 'YYYY-MM-DD') as date_of_birth,
             p.sex, p.identity_confidence, l.local_mrn,
             active.id as active_encounter_id, active.state as active_encounter_state, active.opened_at as active_encounter_opened_at
        from tenant_patient_links l join patients p on p.id = l.patient_id
        left join lateral (
          select e.id, e.state, e.opened_at from encounters e
           where e.tenant_id = l.tenant_id and e.patient_id = p.id and e.state in ('planned', 'arrived', 'triaged', 'in-progress')
           order by e.opened_at desc limit 1
        ) active on true
       where l.tenant_id = ${tenantId} and p.merged_into is null
         and (p.family_name ilike ${term} or p.given_name ilike ${term} or p.public_id ilike ${term}
              or p.patient_number ilike ${term} or l.local_mrn ilike ${term}
              or (${phoneSuffix}::text is not null and right(regexp_replace(coalesce(p.phone, ''), '[^0-9]', '', 'g'), ${PHONE_MATCH_SUFFIX_DIGITS}) = ${phoneSuffix}::text)
              or (${phonePrefix}::text is not null and regexp_replace(coalesce(p.phone, ''), '[^0-9]', '', 'g') like ${phonePrefix}::text)
              or (${encounterKey}::uuid is not null and exists (
                    select 1 from encounters e where e.id = ${encounterKey}::uuid and e.tenant_id = l.tenant_id and e.patient_id = p.id)))
         and (${query.dateOfBirth ?? null}::date is null or p.date_of_birth = ${query.dateOfBirth ?? null}::date)
       order by lower(p.family_name), lower(p.given_name), p.public_id
       limit ${query.limit}
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "patient.discover", {
      metadata: {
        purpose, scope: "facility-linked", results: found.length, withDateOfBirth: Boolean(query.dateOfBirth),
        matchKind: encounterKey ? "encounter" : phoneDigits ? "phone" : "identity",
      },
    }));
    return found;
  });
  const patients = rows.map((row) => projectDiscoveryRow({
    id: String(row.id),
    publicId: String(row.publicId),
    patientNumber: row.patientNumber ? String(row.patientNumber) : null,
    givenName: String(row.givenName),
    familyName: String(row.familyName),
    dateOfBirth: row.dateOfBirth ? String(row.dateOfBirth) : null,
    sex: row.sex ? String(row.sex) : null,
    localMrn: row.localMrn ? String(row.localMrn) : null,
    identityConfidence: row.identityConfidence ? String(row.identityConfidence) : null,
    activeEncounter: row.activeEncounterId ? {
      id: String(row.activeEncounterId),
      state: String(row.activeEncounterState),
      openedAt: new Date(row.activeEncounterOpenedAt as string).toISOString(),
    } : null,
  } satisfies DiscoveryRow, purpose));
  return c.json({ purpose, patients });
});

/** Resolves any accepted key (UUID or public ID) to the surviving patient; used by legacy links and bookmarks. */
patientWorkspaceRoutes.get("/patients/:key/resolve", async (c) => {
  requireStaff(c);
  const auth = c.get("auth")!;
  if (!workspaceSectionsFor(rolesOf(c)).includes("demographics")) throw new ForbiddenError("Patient access is required");
  const resolved = await withStaffActor(c, (tx) => resolvePatient(tx, auth.activeTenant!.id, c.req.param("key")));
  return c.json({ patient: { id: resolved.id, publicId: resolved.publicId }, mergedFrom: resolved.mergedFrom });
});

/**
 * Encounters for one facility-linked patient, newest first, for encounter pickers.
 *
 * Unlike the clinical worklist this includes completed and cancelled encounters, because billing
 * attaches invoices to finished visits. Roles that see the workspace "encounters" section, or that may
 * search for patients for billing, may list them. Merged identities resolve to the survivor and include
 * the encounters recorded against the merged identities.
 */
patientWorkspaceRoutes.get("/patients/:key/encounters", async (c) => {
  requireStaff(c);
  const auth = c.get("auth")!;
  const tenantId = auth.activeTenant!.id;
  const roles = rolesOf(c);
  if (!workspaceSectionsFor(roles).includes("encounters") && !discoveryPurposeAllowed(roles, "billing")) {
    throw new ForbiddenError("Encounter access is required");
  }
  const encounters = await withStaffActor(c, async (tx) => {
    const resolved = await resolvePatient(tx, tenantId, c.req.param("key"));
    const merged = await tx`
      select s.id from patients s join tenant_patient_links l on l.patient_id = s.id and l.tenant_id = ${tenantId}
       where s.merged_into = ${resolved.id}::uuid
    `;
    const identityIds = [resolved.id, ...merged.map((row) => String(row.id))];
    const rows = await tx`
      select e.id, e.patient_id, e.type, e.state, e.reason, e.opened_at, e.closed_at, e.department_id
        from encounters e where e.tenant_id = ${tenantId} and e.patient_id = any(${identityIds}::uuid[])
       order by e.opened_at desc limit 50
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "patient.encounters.list", {
      subjectPatientId: resolved.id, resourceType: "Patient", resourceId: resolved.id, metadata: { results: rows.length },
    }));
    return rows;
  });
  return c.json({ encounters });
});

patientWorkspaceRoutes.get("/patients/:key/workspace", async (c) => {
  requireStaff(c);
  const auth = c.get("auth")!;
  const tenantId = auth.activeTenant!.id;
  const sections = workspaceSectionsFor(rolesOf(c));
  if (!sections.includes("demographics")) throw new ForbiddenError("Patient access is required");
  const data = await withStaffActor(c, async (tx) => {
    const resolved = await resolvePatient(tx, tenantId, c.req.param("key"));
    if (resolved.mergedFrom) {
      await writeAudit(tx, c.get("deps").config, requestAudit(c, "patient.workspace.redirect", {
        subjectPatientId: resolved.id, resourceType: "Patient", resourceId: resolved.id, metadata: { mergedFrom: resolved.mergedFrom },
      }));
      return { redirect: { publicId: resolved.publicId, id: resolved.id }, mergedFrom: resolved.mergedFrom };
    }
    const [patient] = await tx`
      select p.id, p.public_id, p.patient_number, p.given_name, p.family_name, to_char(p.date_of_birth, 'YYYY-MM-DD') as date_of_birth,
             p.sex, p.identity_confidence, l.local_mrn, l.created_at as linked_at
        from patients p join tenant_patient_links l on l.patient_id = p.id and l.tenant_id = ${tenantId}
       where p.id = ${resolved.id}::uuid
    `;
    const merged = await tx`
      select s.id, s.public_id, s.patient_number from patients s
        join tenant_patient_links l on l.patient_id = s.id and l.tenant_id = ${tenantId}
       where s.merged_into = ${resolved.id}::uuid order by s.public_id
    `;
    const identityIds = [resolved.id, ...merged.map((row) => String(row.id))];
    const workspace: Record<string, unknown> = { sections, patient };
    if (sections.includes("identity")) workspace.mergedIdentities = merged;
    if (sections.includes("encounters")) {
      workspace.encounters = await tx`
        select e.id, e.patient_id, e.type, e.state, e.reason, e.opened_at, e.closed_at, e.department_id
          from encounters e where e.tenant_id = ${tenantId} and e.patient_id = any(${identityIds}::uuid[])
         order by e.opened_at desc limit 50
      `;
    }
    if (sections.includes("departmentRequests")) {
      workspace.departmentRequests = await tx`
        select r.id, r.routing_code, r.request_kind, r.description, r.priority, r.status, r.due_at, r.department_id, r.encounter_id, r.created_at
          from department_requests r where r.tenant_id = ${tenantId} and r.patient_id = any(${identityIds}::uuid[])
         order by r.created_at desc limit 50
      `;
    }
    if (sections.includes("invoices")) {
      workspace.invoices = await tx`
        select i.id, i.number, i.status, i.currency, i.created_at, i.encounter_id,
               coalesce((select sum(ii.amount) from invoice_items ii where ii.invoice_id = i.id and ii.released_at is null), 0) as total,
               app.invoice_net_paid(i.id) as paid
          from invoices i where i.tenant_id = ${tenantId} and i.patient_id = any(${identityIds}::uuid[])
         order by i.created_at desc limit 50
      `;
    }
    if (sections.includes("consents")) {
      workspace.emergencyOverrides = await tx`
        select id, encounter_id, reason, started_at, expires_at, revoked_at, review_status
          from emergency_overrides where tenant_id = ${tenantId} and patient_id = any(${identityIds}::uuid[])
         order by started_at desc limit 20
      `;
    }
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "patient.workspace.read", {
      subjectPatientId: resolved.id, resourceType: "Patient", resourceId: resolved.id, metadata: { sections },
    }));
    return workspace;
  });
  return c.json(data);
});

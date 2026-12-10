import { Hono } from "hono";
import {
  nursingCarePlanReviewSchema,
  nursingCarePlanSchema,
  nursingNoteSchema,
  nursingObservationSchema,
  uuidSchema,
  wardRecordErrorSchema,
} from "@medveris/contracts";
import { assertWardAccess } from "@medveris/authz";
import { carePlanStatusAfterReview, NEWS2_RISK, obsDue, validateObservation, type News2Risk } from "@medveris/domain";
import type { Tx } from "@medveris/db";
import { requireStaff, withStaffActor } from "../auth/middleware.js";
import { requestActor, requestAudit, requireRows } from "../lib/actor.js";
import { ensureMatch, parseJson } from "../lib/http.js";
import { writeAudit, writeOutbox } from "../lib/audit.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../lib/errors.js";
import type { AppEnv } from "../types.js";

/**
 * Ward nursing (HMS parity): observations with NEWS2, nursing notes, ward care plans with reviews,
 * handover acknowledgement, entered-in-error corrections and the ward census. Every route is ward
 * access (clinicians, nurses and roles implying them) in the admission's facility.
 */
export const nursingRoutes = new Hono<AppEnv>();

type Admission = { id: string; patientId: string; status: string };

async function loadAdmission(tx: Tx, tenantId: string, id: string, requireActive: string | null): Promise<Admission> {
  const row = await requireRows(await tx`
    select id, patient_id, status from admissions where id = ${id} and tenant_id = ${tenantId}
  `, "Admission not found");
  if (requireActive && row.status !== "admitted") throw new ConflictError(`${requireActive} requires an active admission`);
  return { id: String(row.id), patientId: String(row.patientId), status: String(row.status) };
}

function guard(c: Parameters<typeof requireStaff>[0]) {
  requireStaff(c);
  assertWardAccess(requestActor(c));
  return c.get("auth")!;
}

// ---------------------------------------------------------------- observations

nursingRoutes.get("/admissions/:id/observations", async (c) => {
  const auth = guard(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const data = await withStaffActor(c, async (tx) => {
    const admission = await loadAdmission(tx, auth.activeTenant!.id, id, null);
    const observations = await tx`
      select o.*, u.display_name as recorded_by_name
        from nursing_observations o join users u on u.id = o.recorded_by
       where o.admission_id = ${id} and o.tenant_id = ${auth.activeTenant!.id}
       order by o.taken_at desc limit 200
    `;
    const latest = observations.find((row) => row.status === "recorded") ?? null;
    const due = latest ? obsDue(new Date(String(latest.takenAt)), Number(latest.intervalMinutes)) : obsDue(null, 240);
    return { patientId: admission.patientId, observations, latest, due };
  });
  await withStaffActor(c, async (tx) => writeAudit(tx, c.get("deps").config, requestAudit(c, "nursing.observation.read", {
    subjectPatientId: data.patientId, resourceType: "NursingObservation", resourceId: id,
  })));
  return c.json({ observations: data.observations, latest: data.latest, due: data.due });
});

nursingRoutes.post("/admissions/:id/observations", async (c) => {
  const auth = guard(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, nursingObservationSchema);
  const checked = validateObservation(body);
  if (!checked.ok) throw new ValidationError(checked.error, { field: checked.field });
  const takenAt = body.takenAt ? new Date(body.takenAt) : new Date();
  if (takenAt.getTime() > Date.now() + 5 * 60_000) throw new ValidationError("Observations cannot be recorded in the future", { field: "takenAt" });
  const observationId = crypto.randomUUID();
  const { value, score } = checked;
  await withStaffActor(c, async (tx) => {
    const admission = await loadAdmission(tx, auth.activeTenant!.id, id, "Recording observations");
    await tx`
      insert into nursing_observations (id, tenant_id, admission_id, patient_id, taken_at, respiratory_rate, spo2, spo2_scale,
        on_oxygen, oxygen_flow, oxygen_device, bp_systolic, bp_diastolic, pulse_bpm, consciousness, temperature_c, pain_score,
        blood_glucose, notes, news2_total, news2_risk, news2_complete, interval_minutes, recorded_by)
      values (${observationId}, ${auth.activeTenant!.id}, ${id}, ${admission.patientId}, ${takenAt}, ${value.respiratoryRate}, ${value.spo2},
        ${value.spo2Scale}, ${value.onOxygen}, ${value.oxygenFlow}, ${value.oxygenDevice}, ${value.bpSystolic}, ${value.bpDiastolic},
        ${value.pulseBpm}, ${value.consciousness}, ${value.temperatureC}, ${value.painScore}, ${value.bloodGlucose},
        ${body.notes || null}, ${score.total}, ${score.risk}, ${score.complete}, ${score.intervalMinutes}, ${auth.user.id})
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "nursing.observation.record", {
      subjectPatientId: admission.patientId, resourceType: "NursingObservation", resourceId: observationId,
      metadata: { news2: score.total, risk: score.risk, complete: score.complete },
    }));
    // A medium or high score needs a clinician now: publish it for the escalation and notification consumers.
    if (score.risk === "medium" || score.risk === "high") {
      await writeOutbox(tx, {
        tenantId: auth.activeTenant!.id, eventType: "nursing.news2.escalation", aggregateId: id,
        payload: { admissionId: id, observationId, news2: score.total, risk: score.risk },
      });
    }
  });
  return c.json({ ok: true, observation: { id: observationId }, score }, 201);
});

nursingRoutes.post("/admissions/:id/observations/:observationId/error", async (c) => {
  const auth = guard(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const observationId = uuidSchema.parse(c.req.param("observationId"));
  const body = await parseJson(c, wardRecordErrorSchema);
  await withStaffActor(c, async (tx) => {
    const admission = await loadAdmission(tx, auth.activeTenant!.id, id, null);
    const updated = await tx`
      update nursing_observations set status = 'entered-in-error', error_reason = ${body.reason}, error_by = ${auth.user.id}, error_at = now()
       where id = ${observationId} and admission_id = ${id} and tenant_id = ${auth.activeTenant!.id} and status = 'recorded'
       returning id
    `;
    if (!updated[0]) throw new ConflictError("Only a recorded observation of this admission can be marked in error");
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "nursing.observation.entered_in_error", {
      subjectPatientId: admission.patientId, resourceType: "NursingObservation", resourceId: observationId, metadata: { reason: body.reason },
    }));
  });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- nursing notes

nursingRoutes.get("/admissions/:id/nursing-notes", async (c) => {
  const auth = guard(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const data = await withStaffActor(c, async (tx) => {
    const admission = await loadAdmission(tx, auth.activeTenant!.id, id, null);
    const notes = await tx`
      select n.*, u.display_name as author_name from nursing_notes n join users u on u.id = n.author_id
       where n.admission_id = ${id} and n.tenant_id = ${auth.activeTenant!.id}
       order by n.created_at desc limit 200
    `;
    return { patientId: admission.patientId, notes };
  });
  await withStaffActor(c, async (tx) => writeAudit(tx, c.get("deps").config, requestAudit(c, "nursing.note.read", {
    subjectPatientId: data.patientId, resourceType: "NursingNote", resourceId: id,
  })));
  return c.json({ notes: data.notes });
});

nursingRoutes.post("/admissions/:id/nursing-notes", async (c) => {
  const auth = guard(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, nursingNoteSchema);
  const noteId = crypto.randomUUID();
  await withStaffActor(c, async (tx) => {
    const admission = await loadAdmission(tx, auth.activeTenant!.id, id, "Writing nursing notes");
    await tx`
      insert into nursing_notes (id, tenant_id, admission_id, patient_id, note_type, shift, body, author_id)
      values (${noteId}, ${auth.activeTenant!.id}, ${id}, ${admission.patientId}, ${body.noteType}, ${body.shift}, ${body.body}, ${auth.user.id})
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "nursing.note.create", {
      subjectPatientId: admission.patientId, resourceType: "NursingNote", resourceId: noteId, metadata: { noteType: body.noteType, shift: body.shift },
    }));
  });
  return c.json({ ok: true, note: { id: noteId } }, 201);
});

nursingRoutes.post("/admissions/:id/nursing-notes/:noteId/error", async (c) => {
  const auth = guard(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const noteId = uuidSchema.parse(c.req.param("noteId"));
  const body = await parseJson(c, wardRecordErrorSchema);
  await withStaffActor(c, async (tx) => {
    const admission = await loadAdmission(tx, auth.activeTenant!.id, id, null);
    const [note] = await tx`
      select id, author_id, status from nursing_notes where id = ${noteId} and admission_id = ${id} and tenant_id = ${auth.activeTenant!.id} for update
    `;
    if (!note) throw new NotFoundError("Nursing note not found");
    if (note.status !== "recorded") throw new ConflictError("This note is already marked in error");
    // A note is corrected by its author; anyone else adds a new note instead.
    if (String(note.authorId) !== auth.user.id) throw new ForbiddenError("Only the author can mark a nursing note in error");
    await tx`update nursing_notes set status = 'entered-in-error', error_reason = ${body.reason}, error_by = ${auth.user.id}, error_at = now() where id = ${noteId}`;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "nursing.note.entered_in_error", {
      subjectPatientId: admission.patientId, resourceType: "NursingNote", resourceId: noteId, metadata: { reason: body.reason },
    }));
  });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- care plans

nursingRoutes.get("/admissions/:id/care-plans", async (c) => {
  const auth = guard(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const data = await withStaffActor(c, async (tx) => {
    const admission = await loadAdmission(tx, auth.activeTenant!.id, id, null);
    const plans = await tx`
      select p.*, u.display_name as created_by_name, (p.status = 'active' and p.review_due < current_date) as review_overdue
        from nursing_care_plans p join users u on u.id = p.created_by
       where p.admission_id = ${id} and p.tenant_id = ${auth.activeTenant!.id}
       order by case p.status when 'active' then 0 else 1 end, case p.priority when 'high' then 0 when 'medium' then 1 else 2 end, p.created_at desc
    `;
    const reviews = plans.length ? await tx`
      select r.*, u.display_name as reviewed_by_name from nursing_care_plan_reviews r join users u on u.id = r.reviewed_by
       where r.care_plan_id in ${tx(plans.map((plan) => String(plan.id)))} order by r.created_at desc
    ` : [];
    return {
      patientId: admission.patientId,
      carePlans: plans.map((plan) => ({
        ...plan,
        reviews: reviews.filter((review) => String(review.carePlanId) === String(plan.id)),
      })),
    };
  });
  await withStaffActor(c, async (tx) => writeAudit(tx, c.get("deps").config, requestAudit(c, "nursing.care_plan.read", {
    subjectPatientId: data.patientId, resourceType: "NursingCarePlan", resourceId: id,
  })));
  return c.json({ carePlans: data.carePlans });
});

nursingRoutes.post("/admissions/:id/care-plans", async (c) => {
  const auth = guard(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const body = await parseJson(c, nursingCarePlanSchema);
  const planId = crypto.randomUUID();
  await withStaffActor(c, async (tx) => {
    const admission = await loadAdmission(tx, auth.activeTenant!.id, id, "A care plan");
    await tx`
      insert into nursing_care_plans (id, tenant_id, admission_id, patient_id, problem, goal, interventions, priority, review_due, created_by)
      values (${planId}, ${auth.activeTenant!.id}, ${id}, ${admission.patientId}, ${body.problem}, ${body.goal}, ${body.interventions},
        ${body.priority}, ${body.reviewDue ?? null}, ${auth.user.id})
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "nursing.care_plan.create", {
      subjectPatientId: admission.patientId, resourceType: "NursingCarePlan", resourceId: planId, metadata: { problem: body.problem, priority: body.priority },
    }));
  });
  return c.json({ ok: true, carePlan: { id: planId } }, 201);
});

nursingRoutes.post("/admissions/:id/care-plans/:planId/reviews", async (c) => {
  const auth = guard(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const planId = uuidSchema.parse(c.req.param("planId"));
  const body = await parseJson(c, nursingCarePlanReviewSchema);
  const reviewId = crypto.randomUUID();
  const status = carePlanStatusAfterReview(body.progress, body.status ?? null);
  await withStaffActor(c, async (tx) => {
    const admission = await loadAdmission(tx, auth.activeTenant!.id, id, null);
    const [plan] = await tx`
      select id, status, version from nursing_care_plans where id = ${planId} and admission_id = ${id} and tenant_id = ${auth.activeTenant!.id} for update
    `;
    if (!plan) throw new NotFoundError("Care plan not found");
    if (plan.status !== "active") throw new ConflictError("Only an active care plan can be reviewed");
    ensureMatch(body.expectedVersion, Number(plan.version));
    await tx`
      insert into nursing_care_plan_reviews (id, tenant_id, care_plan_id, progress, evaluation, interventions, status, next_review, reviewed_by)
      values (${reviewId}, ${auth.activeTenant!.id}, ${planId}, ${body.progress}, ${body.evaluation}, ${body.interventions || null},
        ${status}, ${body.nextReview ?? null}, ${auth.user.id})
    `;
    await tx`
      update nursing_care_plans
         set status = ${status}, review_due = ${body.nextReview ?? null},
             interventions = coalesce(${body.interventions || null}, interventions), version = version + 1, updated_at = now()
       where id = ${planId}
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "nursing.care_plan.review", {
      subjectPatientId: admission.patientId, resourceType: "NursingCarePlan", resourceId: planId, metadata: { progress: body.progress, status },
    }));
  });
  return c.json({ ok: true, review: { id: reviewId }, status }, 201);
});

// ---------------------------------------------------------------- handover acknowledgement

nursingRoutes.post("/admissions/:id/handoffs/:handoffId/acknowledge", async (c) => {
  const auth = guard(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const handoffId = uuidSchema.parse(c.req.param("handoffId"));
  await withStaffActor(c, async (tx) => {
    const admission = await loadAdmission(tx, auth.activeTenant!.id, id, null);
    const [handoff] = await tx`
      select id, to_user_id, acknowledged_at from nursing_handoffs
       where id = ${handoffId} and admission_id = ${id} and tenant_id = ${auth.activeTenant!.id} for update
    `;
    if (!handoff) throw new NotFoundError("Handover not found");
    if (String(handoff.toUserId) !== auth.user.id) throw new ForbiddenError("Only the member of staff receiving the handover can acknowledge it");
    if (handoff.acknowledgedAt) throw new ConflictError("This handover is already acknowledged");
    await tx`update nursing_handoffs set acknowledged_at = now(), acknowledged_by = ${auth.user.id} where id = ${handoffId}`;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "nursing.handoff.acknowledge", {
      subjectPatientId: admission.patientId, resourceType: "NursingHandoff", resourceId: handoffId,
    }));
  });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- fluid balance correction

nursingRoutes.post("/admissions/:id/fluid-balance/:entryId/error", async (c) => {
  const auth = guard(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const entryId = uuidSchema.parse(c.req.param("entryId"));
  const body = await parseJson(c, wardRecordErrorSchema);
  await withStaffActor(c, async (tx) => {
    const admission = await loadAdmission(tx, auth.activeTenant!.id, id, null);
    const updated = await tx`
      update fluid_balance_entries set status = 'entered-in-error', error_reason = ${body.reason}, error_by = ${auth.user.id}, error_at = now()
       where id = ${entryId} and admission_id = ${id} and tenant_id = ${auth.activeTenant!.id} and status = 'recorded'
       returning id
    `;
    if (!updated[0]) throw new ConflictError("Only a recorded fluid entry of this admission can be marked in error");
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "nursing.fluid_balance.entered_in_error", {
      subjectPatientId: admission.patientId, resourceType: "FluidBalanceEntry", resourceId: entryId, metadata: { reason: body.reason },
    }));
  });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- ward census

/**
 * Every admitted patient (optionally on one ward) with what the nurse in charge needs at a glance:
 * latest NEWS2 and whether observations are overdue, 24-hour fluid balance, open tasks, care plans
 * due for review, and handovers waiting for the caller's acknowledgement.
 */
nursingRoutes.get("/nursing/census", async (c) => {
  const auth = guard(c);
  const wardId = c.req.query("wardId") ? uuidSchema.parse(c.req.query("wardId")) : null;
  const rows = await withStaffActor(c, async (tx) => tx`
    select a.id as admission_id, a.patient_id, a.admitted_at, a.reason, p.given_name, p.family_name, p.public_id, p.patient_number,
           w.id as ward_id, w.name as ward_name, b.label as bed_label,
           o.taken_at as last_obs_at, o.news2_total, o.news2_risk, o.news2_complete, o.interval_minutes,
           coalesce(f.intake, 0) as intake_24h, coalesce(f.output, 0) as output_24h,
           (select count(*) from nursing_tasks t where t.admission_id = a.id and t.status = 'pending')::int as open_tasks,
           (select count(*) from nursing_care_plans cp where cp.admission_id = a.id and cp.status = 'active')::int as active_care_plans,
           (select count(*) from nursing_care_plans cp where cp.admission_id = a.id and cp.status = 'active' and cp.review_due < current_date)::int as care_plans_overdue,
           (select count(*) from nursing_handoffs h where h.admission_id = a.id and h.to_user_id = ${auth.user.id} and h.acknowledged_at is null)::int as handoffs_for_me
      from admissions a
      join patients p on p.id = a.patient_id
      left join wards w on w.id = a.ward_id
      left join lateral (
        select bd.label from bed_assignments ba join beds bd on bd.id = ba.bed_id
         where ba.admission_id = a.id and ba.released_at is null order by ba.assigned_at desc limit 1
      ) b on true
      left join lateral (
        select taken_at, news2_total, news2_risk, news2_complete, interval_minutes from nursing_observations
         where admission_id = a.id and status = 'recorded' order by taken_at desc limit 1
      ) o on true
      left join lateral (
        select sum(intake_ml) as intake, sum(output_ml) as output from fluid_balance_entries
         where admission_id = a.id and status = 'recorded' and occurred_at >= now() - interval '24 hours'
      ) f on true
     where a.tenant_id = ${auth.activeTenant!.id} and a.status = 'admitted'
       ${wardId ? tx`and a.ward_id = ${wardId}` : tx``}
     order by coalesce(o.news2_total, -1) desc, w.name nulls last, b.label nulls last
  `);
  const now = new Date();
  const patients = rows.map((row) => {
    const due = row.lastObsAt ? obsDue(new Date(String(row.lastObsAt)), Number(row.intervalMinutes), now) : obsDue(null, 240, now);
    return {
      admissionId: String(row.admissionId),
      patient: { id: String(row.patientId), givenName: row.givenName, familyName: row.familyName, publicId: row.publicId, patientNumber: row.patientNumber },
      ward: row.wardId ? { id: String(row.wardId), name: row.wardName } : null,
      bedLabel: row.bedLabel ?? null,
      admittedAt: row.admittedAt,
      reason: row.reason,
      news2: row.news2Total === null || row.news2Total === undefined ? null : {
        total: Number(row.news2Total), risk: row.news2Risk, complete: Boolean(row.news2Complete), takenAt: row.lastObsAt,
        ...NEWS2_RISK[row.news2Risk as News2Risk],
      },
      observationsDue: due,
      fluid24h: { intakeMl: Number(row.intake24h), outputMl: Number(row.output24h), balanceMl: Number(row.intake24h) - Number(row.output24h) },
      openTasks: Number(row.openTasks),
      activeCarePlans: Number(row.activeCarePlans),
      carePlansOverdue: Number(row.carePlansOverdue),
      handoffsForMe: Number(row.handoffsForMe),
    };
  });
  await withStaffActor(c, async (tx) => writeAudit(tx, c.get("deps").config, requestAudit(c, "nursing.census.read", {
    resourceType: "NursingCensus", resourceId: wardId, metadata: { patients: patients.length },
  })));
  return c.json({
    patients,
    summary: {
      admitted: patients.length,
      highRisk: patients.filter((row) => row.news2 && (row.news2.risk === "high" || row.news2.risk === "medium")).length,
      observationsOverdue: patients.filter((row) => row.observationsDue.overdue).length,
      handoffsForMe: patients.reduce((sum, row) => sum + row.handoffsForMe, 0),
    },
  });
});

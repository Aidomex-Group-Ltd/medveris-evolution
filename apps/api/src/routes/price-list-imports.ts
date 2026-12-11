import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  PRICE_IMPORT_FIELDS,
  PRICE_IMPORT_MODES,
  PRICING_CLASSES,
  codeKey,
  isCurrencyCode,
  normalizePriceListStatus,
  planPriceImport,
  priceListIsEditable,
  toCsv,
  type ExistingPriceLine,
  type PlannedImportRow,
  type PriceImportMode,
  type PriceImportRawRow,
  type PriceImportSummary,
  type PricingClass,
} from "@medveris/domain";
import { canFacilityPrice, type FacilityPricePermission } from "@medveris/authz";
import type { Tx } from "@medveris/db";
import { requireStaff, withStaffActor } from "../auth/middleware.js";
import { requestActor, requestAudit, requireRows } from "../lib/actor.js";
import { writeAudit } from "../lib/audit.js";
import { ConflictError, ForbiddenError, ValidationError } from "../lib/errors.js";
import { parseJson } from "../lib/http.js";
import { uniqueViolation } from "../lib/idempotency.js";
import type { AppEnv } from "../types.js";

/**
 * Bulk price-list import (migration 203).
 *
 * The browser reads the workbook and sends mapped rows in chunks; nothing executable and no file
 * ever reaches the server. A batch moves uploading → validated → committed (or cancelled):
 *  - rows are upserted by row number, so a retried chunk never duplicates a row;
 *  - validate re-checks every row with the shared domain rules and matches it against the target
 *    list by code only, storing each row's outcome;
 *  - commit re-plans inside one transaction and writes into a DRAFT list only. A published list is
 *    never changed in place: "new version" copies it into a new draft that supersedes it. Nothing is
 *    billable until the list goes through the existing approve → publish steps, and lines without a
 *    price stay reference lines that publishing does not approve.
 */
export const priceListImportRoutes = new Hono<AppEnv>();

const MAX_ROWS = 20_000;
const MAX_CHUNK = 1_000;
const WRITE_CHUNK = 1_000;
const ISSUE_PREVIEW = 200;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a YYYY-MM-DD date");
const codeSchema = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{1,49}$/, "Use 2-50 letters, digits, dots, dashes or underscores");

const startInput = z
  .object({
    mode: z.enum(PRICE_IMPORT_MODES),
    targetPriceListId: z.string().uuid().nullish(),
    listCode: codeSchema.nullish(),
    listName: z.string().trim().min(2).max(255).nullish(),
    effectiveFrom: isoDate,
    currency: z.string().trim().toUpperCase().refine(isCurrencyCode, "Unsupported currency").default("UGX"),
    pricingClass: z.enum(PRICING_CLASSES).default("approved_operational"),
    defaultCategory: z.string().trim().min(2).max(50).nullish(),
    fileName: z.string().trim().max(255).nullish(),
    sheetName: z.string().trim().max(120).nullish(),
    sourceLabel: z.string().trim().max(255).nullish(),
    expectedRows: z.number().int().min(1).max(MAX_ROWS),
    idempotencyKey: z.string().trim().min(8).max(120),
  })
  .superRefine((value, ctx) => {
    if (value.mode !== "create" && !value.targetPriceListId) {
      ctx.addIssue({ code: "custom", path: ["targetPriceListId"], message: "Choose the price list to import into" });
    }
    if ((value.mode === "create" || value.mode === "new_version") && (!value.listCode || !value.listName)) {
      ctx.addIssue({ code: "custom", path: ["listCode"], message: "Give the new price list a code and a name" });
    }
  });

const cell = z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]).optional();
const rowsInput = z.object({
  rows: z
    .array(
      z.object({
        rowNumber: z.number().int().min(1).max(1_000_000),
        values: z.object(Object.fromEntries(PRICE_IMPORT_FIELDS.map((field) => [field, cell])) as Record<(typeof PRICE_IMPORT_FIELDS)[number], typeof cell>),
      }),
    )
    .min(1)
    .max(MAX_CHUNK),
});

const commitInput = z.object({
  /** Required when the batch still has invalid or duplicate rows: they are left out and reported. */
  skipProblemRows: z.boolean().default(false),
});

function requireImporter(c: Context<AppEnv>, permission: FacilityPricePermission): { tenantId: string; userId: string } {
  requireStaff(c);
  const auth = c.get("auth");
  if (!auth?.activeTenant) throw new ForbiddenError("An active facility is required to import a price list");
  const roles = requestActor(c).roles;
  if (!canFacilityPrice(roles, permission) || !roles.some((role) => role === "facility_admin" || role === "finance")) {
    throw new ForbiddenError("Price lists are imported by facility administrators and finance");
  }
  return { tenantId: auth.activeTenant.id, userId: auth.user.id };
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

async function loadBatch(tx: Tx, tenantId: string, id: string, lock = false) {
  return requireRows(
    await tx`
      select * from price_list_import_batches
       where id = ${id} and tenant_id = ${tenantId}
       ${lock ? tx`for update` : tx``}
    `,
    "Import not found",
  );
}

function batchView(batch: Record<string, unknown>) {
  return {
    id: batch.id,
    mode: batch.mode,
    status: batch.status,
    targetPriceListId: batch.targetPriceListId ?? null,
    resultPriceListId: batch.resultPriceListId ?? null,
    listCode: batch.listCode ?? null,
    listName: batch.listName ?? null,
    effectiveFrom: batch.effectiveFrom instanceof Date ? batch.effectiveFrom.toISOString().slice(0, 10) : batch.effectiveFrom,
    currency: batch.currency,
    pricingClass: batch.pricingClass,
    fileName: batch.fileName ?? null,
    sheetName: batch.sheetName ?? null,
    sourceLabel: batch.sourceLabel ?? null,
    expectedRows: batch.expectedRows,
    receivedRows: batch.receivedRows,
    summary: batch.summary ?? {},
    createdBy: batch.createdBy,
    createdAt: batch.createdAt,
    validatedAt: batch.validatedAt ?? null,
    committedAt: batch.committedAt ?? null,
  };
}

async function targetList(tx: Tx, tenantId: string, id: string) {
  return requireRows(
    await tx`
      select id, code, name, status, effective_from, effective_to, source_type
        from price_lists where id = ${id} and (facility_id = ${tenantId} or tenant_id = ${tenantId})
       for update
    `,
    "The target price list was not found in this facility",
  );
}

async function existingLines(tx: Tx, listId: string): Promise<ExistingPriceLine[]> {
  const rows = await tx`
    select id, source_item_code, master_price_code, name, category, unit_of_measure, price::float8 as price, pricing_class
      from price_list_prices where price_list_id = ${listId} and is_active
  `;
  return rows.map((row) => ({
    id: String(row.id),
    sourceItemCode: (row.sourceItemCode as string | null) ?? null,
    masterPriceCode: (row.masterPriceCode as string | null) ?? null,
    name: String(row.name),
    category: String(row.category),
    unit: (row.unitOfMeasure as string | null) ?? null,
    price: Number(row.price),
    pricingClass: String(row.pricingClass) as PricingClass,
  }));
}

/** Plan the batch against its target, as it stands now. */
async function planBatch(tx: Tx, batch: Record<string, unknown>) {
  const rows = await tx`
    select row_number, data from price_list_import_rows where batch_id = ${String(batch.id)} order by row_number
  `;
  const mode = String(batch.mode) as PriceImportMode;
  let lines: ExistingPriceLine[] = [];
  if (mode !== "create") {
    const list = await targetList(tx, String(batch.tenantId), String(batch.targetPriceListId));
    const status = normalizePriceListStatus(String(list.status));
    if (mode !== "new_version" && !priceListIsEditable(status)) {
      throw new ConflictError(`A ${status.toLowerCase()} price list cannot be changed by an import; choose "Create a new version" instead`);
    }
    if (mode === "new_version" && status === "ARCHIVED") throw new ConflictError("An archived price list cannot get a new version");
    lines = await existingLines(tx, String(list.id));
  }
  const summary = (batch.summary ?? {}) as { defaultCategory?: string | null };
  return planPriceImport(
    rows.map((row) => ({ rowNumber: Number(row.rowNumber), raw: row.data as PriceImportRawRow })),
    lines,
    {
      mode,
      context: { currency: String(batch.currency), defaultCategory: summary.defaultCategory ?? null },
      pricingClass: String(batch.pricingClass) as PricingClass,
    },
  );
}

async function storeOutcomes(tx: Tx, batchId: string, planned: readonly PlannedImportRow[]) {
  for (const part of chunks(planned, WRITE_CHUNK)) {
    const payload = part.map((row) => ({
      n: row.rowNumber,
      o: row.outcome,
      m: row.matchedLineId,
      t: row.messages.join("; ").slice(0, 2000) || null,
    }));
    await tx`
      update price_list_import_rows r
         set outcome = x.o, matched_price_id = x.m::uuid, message = x.t
        from jsonb_to_recordset(${tx.json(payload as never)}::jsonb) as x(n int, o text, m text, t text)
       where r.batch_id = ${batchId} and r.row_number = x.n
    `;
  }
}

function issuePreview(planned: readonly PlannedImportRow[]) {
  return planned
    .filter((row) => row.outcome === "invalid" || row.outcome === "duplicate" || row.outcome === "skip" || row.messages.length)
    .slice(0, ISSUE_PREVIEW)
    .map((row) => ({ rowNumber: row.rowNumber, outcome: row.outcome, name: row.row.name, code: row.row.code, messages: row.messages }));
}

const NON_SERVICE = /medicine|drug|product|supply|supplies|consumable|stock/i;

// ------------------------------------------------------------------ routes

priceListImportRoutes.get("/global-catalogue/imports", async (c) => {
  const { tenantId } = requireImporter(c, "facility_prices.read");
  const batches = await withStaffActor(c, async (tx) => tx`
    select b.*, l.code as result_list_code, l.name as result_list_name
      from price_list_import_batches b
      left join price_lists l on l.id = b.result_price_list_id
     where b.tenant_id = ${tenantId}
     order by b.created_at desc
     limit 100
  `);
  return c.json({
    imports: batches.map((batch) => ({ ...batchView(batch), resultListCode: batch.resultListCode ?? null, resultListName: batch.resultListName ?? null })),
  });
});

priceListImportRoutes.post("/global-catalogue/imports", async (c) => {
  const body = await parseJson(c, startInput);
  const { tenantId, userId } = requireImporter(c, body.mode === "create" || body.mode === "new_version" ? "facility_prices.create" : "facility_prices.update");
  const result = await withStaffActor(c, async (tx) => {
    const existing = await tx`
      select * from price_list_import_batches where tenant_id = ${tenantId} and idempotency_key = ${body.idempotencyKey}
    `;
    if (existing[0]) return { batch: existing[0], created: false };
    if (body.targetPriceListId) await targetList(tx, tenantId, body.targetPriceListId);
    if (body.listCode) {
      const taken = await tx`select 1 from price_lists where code = ${body.listCode}`;
      if (taken[0]) throw new ConflictError("That price-list code is already in use");
    }
    const rows = await tx`
      insert into price_list_import_batches (tenant_id, mode, target_price_list_id, list_code, list_name, effective_from,
                                             currency, pricing_class, file_name, sheet_name, source_label, expected_rows,
                                             summary, idempotency_key, created_by)
      values (${tenantId}, ${body.mode}, ${body.targetPriceListId ?? null}, ${body.listCode ?? null}, ${body.listName ?? null},
              ${body.effectiveFrom}, ${body.currency}, ${body.pricingClass}, ${body.fileName ?? null}, ${body.sheetName ?? null},
              ${body.sourceLabel ?? null}, ${body.expectedRows}, ${tx.json({ defaultCategory: body.defaultCategory ?? null } as never)},
              ${body.idempotencyKey}, ${userId})
      returning *
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price.import.start", {
      resourceType: "PriceListImport",
      resourceId: String(rows[0]!.id),
      metadata: { mode: body.mode, expectedRows: body.expectedRows, fileName: body.fileName ?? null, targetPriceListId: body.targetPriceListId ?? null },
    }));
    return { batch: rows[0]!, created: true };
  });
  return c.json({ ok: true, import: batchView(result.batch) }, result.created ? 201 : 200);
});

priceListImportRoutes.get("/global-catalogue/imports/:id", async (c) => {
  const { tenantId } = requireImporter(c, "facility_prices.read");
  const id = z.string().uuid().parse(c.req.param("id"));
  const batch = await withStaffActor(c, (tx) => loadBatch(tx, tenantId, id));
  return c.json({ import: batchView(batch) });
});

priceListImportRoutes.post("/global-catalogue/imports/:id/rows", async (c) => {
  const { tenantId } = requireImporter(c, "facility_prices.update");
  const id = z.string().uuid().parse(c.req.param("id"));
  const body = await parseJson(c, rowsInput);
  const batch = await withStaffActor(c, async (tx) => {
    const current = await loadBatch(tx, tenantId, id, true);
    if (current.status !== "uploading" && current.status !== "validated") {
      throw new ConflictError(`This import is ${String(current.status)} and no longer accepts rows`);
    }
    const payload = body.rows.map((row) => ({ n: row.rowNumber, d: row.values }));
    await tx`
      insert into price_list_import_rows (batch_id, row_number, tenant_id, data)
      select ${id}, x.n, ${tenantId}, x.d
        from jsonb_to_recordset(${tx.json(payload as never)}::jsonb) as x(n int, d jsonb)
      on conflict (batch_id, row_number) do update set data = excluded.data, outcome = null, matched_price_id = null, message = null
    `;
    const [count] = await tx`select count(*)::int as n from price_list_import_rows where batch_id = ${id}`;
    if (Number(count!.n) > Number(current.expectedRows)) {
      throw new ValidationError(`This import was started for ${String(current.expectedRows)} rows; more were sent`);
    }
    return (await tx`
      update price_list_import_batches set received_rows = ${Number(count!.n)}, status = 'uploading', validated_at = null
       where id = ${id} returning *
    `)[0]!;
  });
  return c.json({ ok: true, import: batchView(batch) });
});

priceListImportRoutes.post("/global-catalogue/imports/:id/validate", async (c) => {
  const { tenantId } = requireImporter(c, "facility_prices.update");
  const id = z.string().uuid().parse(c.req.param("id"));
  const result = await withStaffActor(c, async (tx) => {
    const batch = await loadBatch(tx, tenantId, id, true);
    if (batch.status !== "uploading" && batch.status !== "validated") {
      throw new ConflictError(`This import is already ${String(batch.status)}`);
    }
    if (Number(batch.receivedRows) !== Number(batch.expectedRows)) {
      throw new ConflictError(`Only ${String(batch.receivedRows)} of ${String(batch.expectedRows)} rows have arrived; send the rest first`);
    }
    const plan = await planBatch(tx, batch);
    await storeOutcomes(tx, id, plan.rows);
    const summary = { ...(batch.summary as object), ...plan.summary };
    const updated = (await tx`
      update price_list_import_batches set status = 'validated', validated_at = now(), summary = ${tx.json(summary as never)}
       where id = ${id} returning *
    `)[0]!;
    return { batch: updated, issues: issuePreview(plan.rows) };
  });
  return c.json({ ok: true, import: batchView(result.batch), issues: result.issues });
});

priceListImportRoutes.post("/global-catalogue/imports/:id/commit", async (c) => {
  const { tenantId, userId } = requireImporter(c, "facility_prices.update");
  const id = z.string().uuid().parse(c.req.param("id"));
  const body = await parseJson(c, commitInput);
  const started = Date.now();
  const result = await withStaffActor(c, async (tx) => {
    const batch = await loadBatch(tx, tenantId, id, true);
    if (batch.status === "committed") return { batch, replay: true };
    if (batch.status !== "validated") throw new ConflictError("Preview the import before committing it");
    const mode = String(batch.mode) as PriceImportMode;
    if ((mode === "create" || mode === "new_version") && !canFacilityPrice(requestActor(c).roles, "facility_prices.create")) {
      throw new ForbiddenError("Your role cannot create a price list");
    }
    // Re-plan now: the target list may have changed since the preview.
    const plan = await planBatch(tx, batch);
    const problems = plan.summary.invalid + plan.summary.duplicates;
    if (problems && !body.skipProblemRows) {
      throw new ValidationError(`${problems} row(s) are invalid or duplicated. Fix the file, or confirm that they are left out.`, {
        summary: plan.summary,
        issues: issuePreview(plan.rows),
      });
    }

    let listId: string;
    const idMap = new Map<string, string>();
    const effectiveFrom = batch.effectiveFrom instanceof Date ? batch.effectiveFrom.toISOString().slice(0, 10) : String(batch.effectiveFrom);
    if (mode === "create" || mode === "new_version") {
      listId = crypto.randomUUID();
      const source = mode === "new_version" ? await targetList(tx, tenantId, String(batch.targetPriceListId)) : null;
      await tx`
        insert into price_lists (id, code, name, description, facility_id, tenant_id, source_type, source_reference, status,
                                 effective_from, effective_to, active, created_by, supersedes_price_list_id)
        values (${listId}, ${String(batch.listCode)}, ${String(batch.listName)},
                ${source ? `New version of ${String(source.code)}` : (batch.sourceLabel as string | null) ?? null},
                ${tenantId}, ${tenantId}, 'import',
                ${String(batch.fileName ?? batch.sourceLabel ?? "import").slice(0, 255)}, 'DRAFT',
                ${effectiveFrom}, null, true, ${userId}, ${source ? String(source.id) : null})
      `;
      if (source) {
        // Copy the current version: every line stays unless the file changes it.
        const copied = await tx`
          insert into price_list_prices (id, price_list_id, master_price_code, source_item_code, source_price_list_id, name,
                                         description, category, subcategory, unit_type, unit_of_measure, is_service, price,
                                         currency, pricing_class, is_active, requires_approval, approval_status,
                                         effective_from, effective_to, created_by)
          select gen_random_uuid(), ${listId}, p.master_price_code, p.source_item_code, p.price_list_id, p.name,
                 p.description, p.category, p.subcategory, p.unit_type, p.unit_of_measure, p.is_service, p.price,
                 p.currency, p.pricing_class, true, true, 'pending', greatest(p.effective_from, ${effectiveFrom}::date),
                 p.effective_to, ${userId}
            from price_list_prices p
           where p.price_list_id = ${String(source.id)} and p.is_active
          returning id, source_item_code, master_price_code
        `;
        const oldLines = await tx`
          select id, source_item_code, master_price_code from price_list_prices where price_list_id = ${String(source.id)} and is_active
        `;
        const newByKey = new Map(copied.map((row) => [`${String(row.sourceItemCode ?? "")}|${String(row.masterPriceCode ?? "")}`, String(row.id)]));
        for (const old of oldLines) {
          const target = newByKey.get(`${String(old.sourceItemCode ?? "")}|${String(old.masterPriceCode ?? "")}`);
          if (target) idMap.set(String(old.id), target);
        }
      }
    } else {
      listId = String(batch.targetPriceListId);
    }

    // Link codes that are global catalogue codes, so the POS and billing can find the line.
    const codes = [...new Set(plan.rows.filter((row) => row.row.code).map((row) => codeKey(row.row.code)))];
    const globalCodes = new Map<string, string>();
    for (const part of chunks(codes, WRITE_CHUNK)) {
      const rows = await tx`select code from master_prices where upper(code) = any(${part}::text[])`;
      for (const row of rows) globalCodes.set(String(row.code).toUpperCase(), String(row.code));
    }

    const inserts = plan.rows
      .filter((row) => row.outcome === "new")
      .map((row) => ({
        id: crypto.randomUUID(),
        mc: row.row.code ? (globalCodes.get(codeKey(row.row.code)) ?? null) : null,
        sc: row.row.code,
        nm: row.row.name,
        ct: row.row.category,
        sb: row.row.subcategory,
        un: row.row.unit,
        sv: !(row.row.itemType && NON_SERVICE.test(row.row.itemType)),
        pr: row.row.price ?? 0,
        pc: row.pricingClass,
        ds: row.row.source,
      }));
    for (const part of chunks(inserts, WRITE_CHUNK)) {
      await tx`
        insert into price_list_prices (id, price_list_id, master_price_code, source_item_code, name, description, category,
                                       subcategory, unit_type, unit_of_measure, is_service, price, currency, pricing_class,
                                       is_active, requires_approval, approval_status, effective_from, created_by)
        select x.id, ${listId}, x.mc, x.sc, x.nm, x.ds, x.ct, x.sb, 'clinical', x.un, x.sv, x.pr, ${String(batch.currency)},
               x.pc, true, true, 'pending', ${effectiveFrom}::date, ${userId}
          from jsonb_to_recordset(${tx.json(part as never)}::jsonb)
            as x(id uuid, mc text, sc text, nm text, ct text, sb text, un text, sv boolean, pr numeric, pc text, ds text)
      `;
    }

    const updates = plan.rows
      .filter((row) => row.outcome === "update" && row.matchedLineId)
      .map((row) => ({
        id: idMap.get(row.matchedLineId!) ?? row.matchedLineId!,
        nm: row.row.name,
        ct: row.row.category,
        sb: row.row.subcategory,
        un: row.row.unit,
        pr: row.row.price,
        pc: row.row.price === null ? null : row.pricingClass,
        sc: row.row.code,
      }));
    for (const part of chunks(updates, WRITE_CHUNK)) {
      await tx`
        update price_list_prices p
           set name = x.nm, category = x.ct, subcategory = coalesce(x.sb, p.subcategory), unit_of_measure = x.un,
               price = coalesce(x.pr, p.price), pricing_class = coalesce(x.pc, p.pricing_class),
               source_item_code = coalesce(p.source_item_code, x.sc),
               approval_status = 'pending', approved_by = null, approved_at = null,
               updated_by = ${userId}, updated_at = now()
          from jsonb_to_recordset(${tx.json(part as never)}::jsonb)
            as x(id uuid, nm text, ct text, sb text, un text, pr numeric, pc text, sc text)
         where p.id = x.id and p.price_list_id = ${listId}
      `;
    }

    await storeOutcomes(tx, id, plan.rows);
    const summary: PriceImportSummary & Record<string, unknown> = {
      ...(batch.summary as object),
      ...plan.summary,
      durationMs: Date.now() - started,
      problemRowsSkipped: problems,
    };
    const updated = (await tx`
      update price_list_import_batches
         set status = 'committed', committed_at = now(), committed_by = ${userId}, result_price_list_id = ${listId},
             summary = ${tx.json(summary as never)}
       where id = ${id} returning *
    `)[0]!;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price.import.commit", {
      resourceType: "PriceList",
      resourceId: listId,
      metadata: { importId: id, mode, ...plan.summary },
    }));
    return { batch: updated, replay: false };
  }).catch((error: unknown) => {
    if (uniqueViolation(error)) throw new ConflictError("That price-list code is already in use");
    throw error;
  });
  return c.json({ ok: true, replay: result.replay, import: batchView(result.batch) });
});

priceListImportRoutes.post("/global-catalogue/imports/:id/cancel", async (c) => {
  const { tenantId } = requireImporter(c, "facility_prices.update");
  const id = z.string().uuid().parse(c.req.param("id"));
  const batch = await withStaffActor(c, async (tx) => {
    const current = await loadBatch(tx, tenantId, id, true);
    if (current.status === "committed") throw new ConflictError("A committed import cannot be cancelled; edit or archive the draft list instead");
    const rows = await tx`update price_list_import_batches set status = 'cancelled' where id = ${id} returning *`;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price.import.cancel", { resourceType: "PriceListImport", resourceId: id }));
    return rows[0]!;
  });
  return c.json({ ok: true, import: batchView(batch) });
});

const OUTCOMES = ["new", "update", "unchanged", "duplicate", "invalid", "skip"] as const;

async function batchRows(tx: Tx, id: string, outcome: string | undefined, limit: number, offset: number) {
  return tx`
    select row_number, outcome, message, data from price_list_import_rows
     where batch_id = ${id} ${outcome ? tx`and outcome = ${outcome}` : tx``}
     order by row_number
     limit ${limit} offset ${offset}
  `;
}

priceListImportRoutes.get("/global-catalogue/imports/:id/rows", async (c) => {
  const { tenantId } = requireImporter(c, "facility_prices.read");
  const id = z.string().uuid().parse(c.req.param("id"));
  const outcome = z.enum(OUTCOMES).optional().parse(c.req.query("outcome") || undefined);
  const limit = Math.min(500, Math.max(1, Number(c.req.query("limit") ?? 100) || 100));
  const offset = Math.max(0, Number(c.req.query("offset") ?? 0) || 0);
  const rows = await withStaffActor(c, async (tx) => {
    await loadBatch(tx, tenantId, id);
    return batchRows(tx, id, outcome, limit, offset);
  });
  return c.json({ rows, limit, offset });
});

priceListImportRoutes.get("/global-catalogue/imports/:id/report", async (c) => {
  const { tenantId } = requireImporter(c, "facility_prices.read");
  const id = z.string().uuid().parse(c.req.param("id"));
  const outcome = z.enum(OUTCOMES).optional().parse(c.req.query("outcome") || undefined);
  const rows = await withStaffActor(c, async (tx) => {
    await loadBatch(tx, tenantId, id);
    return batchRows(tx, id, outcome, MAX_ROWS, 0);
  });
  const header = ["Row", "Outcome", "Item code", "Item name", "Category", "Unit", "Price", "Currency", "Messages"];
  const body = rows.map((row) => {
    const data = (row.data ?? {}) as PriceImportRawRow;
    return [row.rowNumber, row.outcome ?? "", data.code ?? "", data.name ?? "", data.category ?? "", data.unit ?? "", data.price ?? "", data.currency ?? "", row.message ?? ""];
  });
  return new Response(`﻿${toCsv([header, ...body])}`, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="price-import-${id.slice(0, 8)}.csv"`,
      "cache-control": "no-store",
    },
  });
});

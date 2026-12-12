import { Hono } from "hono";
import { z } from "zod";
import { PRICE_BOOK_CATEGORIES,
  kindForCategory,
  grossProfitPerUnit,
  profitMargin,
  priceBookSaleTotals,
  priceBookSellability,
  reviewFlags,
  unitCostFromPack,
} from "@medveris/domain";
import { canFacilityPrice, facilityPricePermissionsFor, type FacilityPricePermission } from "@medveris/authz";
import type { Tx } from "@medveris/db";
import { requireStaff, withStaffActor } from "../auth/middleware.js";
import { requestActor, requestAudit, requireRows } from "../lib/actor.js";
import { parseJson, parseQuery } from "../lib/http.js";
import { writeAudit, writeOutbox } from "../lib/audit.js";
import { idempotencyKey, uniqueViolation } from "../lib/idempotency.js";
import { ConflictError, ForbiddenError, ValidationError } from "../lib/errors.js";
import { postMovement } from "./inventory.js";
import type { AppEnv } from "../types.js";
import { readXlsx } from "../lib/xlsx.js";
import { normalizeWorkbook } from "../services/price-book-workbook-import.js";

/**
 * A facility's own product and service price book, and the till that sells from it.
 *
 * The global catalogue (`catalog_item`) is mapped in as reference data. It is never treated as an
 * approved selling price: a mapped row arrives priced at NULL and cannot be sold until an
 * authorised person enters the facility's own approved price.
 *
 * Every query is tenant-scoped by `auth.activeTenant.id`, and the database row policies repeat
 * that scoping. A facility can never read or write another facility's prices, costs or stock.
 */
export const priceBookRoutes = new Hono<AppEnv>();

type HandlerContext = Parameters<typeof requireStaff>[0];

/** Roles the database policy accepts for a facility price-book write. */
const PRICE_BOOK_WRITE_ROLES = ["facility_admin", "finance", "facility_finance_manager", "owner"] as const;
/** Roles that may take money at the till. */
const POS_SELL_ROLES = ["pharmacist", "finance", "facility_admin", "owner", "billing_officer"] as const;
/** Roles that may override a price, discount or leave an authorised outstanding balance. */
const POS_ELEVATED_ROLES = ["finance", "facility_admin", "owner"] as const;
const POS_VOID_ROLES = ["pharmacist", "finance", "facility_admin", "owner"] as const;

function hasRole(c: HandlerContext, roles: readonly string[]): boolean {
  return requestActor(c).roles.some((role) => roles.includes(role));
}

function requireRole(c: HandlerContext, roles: readonly string[], message: string): void {
  if (!hasRole(c, roles)) throw new ForbiddenError(message);
}

function requirePriceBookPermission(c: HandlerContext, permission: FacilityPricePermission): void {
  requireStaff(c);
  if (!c.get("auth")?.activeTenant) throw new ForbiddenError("An active facility is required for a price book");
  if (!canFacilityPrice(requestActor(c).roles, permission)) {
    throw new ForbiddenError("Your role does not permit this price-book action");
  }
}

function requirePriceBookWriter(c: HandlerContext, permission: FacilityPricePermission = "facility_prices.update"): void {
  requirePriceBookPermission(c, permission);
  requireRole(c, PRICE_BOOK_WRITE_ROLES, "The facility price book is maintained by facility administrators and finance");
}

function escapeLike(value: string): string {
  return value.replace(/[%_\\]/g, (match) => `\\${match}`);
}

function money(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function optionalUuid(value: string | undefined): string | null {
  if (!value) return null;
  const parsed = z.string().uuid().safeParse(value);
  return parsed.success ? parsed.data : null;
}

// ------------------------------------------------------------------ schemas

const itemInput = z.object({
  sku: z.string().trim().min(2).max(60),
  name: z.string().trim().min(2).max(300),
  genericName: z.string().trim().max(300).nullish(),
  brandName: z.string().trim().max(300).nullish(),
  category: z.string().trim().min(2).max(80),
  subcategory: z.string().trim().max(120).nullish(),
  strength: z.string().trim().max(120).nullish(),
  dosageForm: z.string().trim().max(120).nullish(),
  specification: z.string().trim().max(500).nullish(),
  dispensingUnit: z.string().trim().max(60).nullish(),
  packSize: z.string().trim().max(120).nullish(),
  saleableUnitsPerPack: z.number().finite().positive().max(1_000_000).nullish(),
  packCost: z.number().finite().min(0).max(999_999_999).nullish(),
  unitAcquisitionCost: z.number().finite().min(0).max(99_999_999).nullish(),
  marketReferencePrice: z.number().finite().min(0).max(99_999_999).nullish(),
  sellingPrice: z.number().finite().min(0).max(99_999_999).nullish(),
  currency: z.string().trim().length(3).toUpperCase().optional(),
  taxRate: z.number().finite().min(0).max(100).optional(),
  trackStock: z.boolean().optional(),
  inventoryItemId: z.string().uuid().nullish(),
  stockLocationId: z.string().uuid().nullish(),
  openingStock: z.number().finite().min(0).max(9_999_999).optional(),
  reorderLevel: z.number().finite().min(0).max(9_999_999).nullish(),
  status: z.enum(["draft", "active", "inactive"]).optional(),
  sourceItemCode: z.string().trim().max(80).nullish(),
  catalogItemId: z.string().uuid().nullish(),
  sourceScope: z.enum(["GLOBAL", "FACILITY"]).nullish(),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  effectiveTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
});

const itemPatch = itemInput.partial();

const listQuery = z.object({
  q: z.string().trim().max(120).optional(),
  category: z.string().trim().max(80).optional(),
  status: z.enum(["all", "draft", "active", "inactive"]).optional(),
  priceStatus: z.enum(["all", "priced", "unpriced", "needs-review"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(100_000).optional(),
});

const categoryInput = z.object({
  name: z.string().trim().min(2).max(80),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
});

const bulkPriceInput = z.object({
  reason: z.string().trim().min(3).max(500),
  items: z.array(z.object({
    id: z.string().uuid(),
    sellingPrice: z.number().finite().min(0).max(99_999_999),
    effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  })).min(1).max(500),
});

const importInput = z.object({
  q: z.string().trim().max(120).optional(),
  category: z.string().trim().max(80).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

const saleLineInput = z.object({
  itemId: z.string().uuid(),
  quantity: z.number().finite().positive().max(9_999_999),
  discount: z.number().finite().min(0).max(99_999_999).optional(),
  unitPrice: z.number().finite().min(0).max(99_999_999).optional(),
});

const saleInput = z.object({
  patientId: z.string().uuid().nullish(),
  encounterId: z.string().uuid().nullish(),
  locationId: z.string().uuid().nullish(),
  currency: z.string().trim().length(3).toUpperCase().optional(),
  lines: z.array(saleLineInput).min(1).max(100),
  discount: z.number().finite().min(0).max(99_999_999).optional(),
  paymentMethod: z.enum(["cash", "mobile-money", "bank-transfer", "card", "credit"]),
  paymentReference: z.string().trim().max(120).nullish(),
  amountPaid: z.number().finite().min(0).max(999_999_999).optional(),
});

const voidInput = z.object({ reason: z.string().trim().min(3).max(500) });

// ------------------------------------------------------------------ helpers

function itemShape(row: Record<string, unknown>) {
  return {
    name: String(row.name ?? ""),
    category: String(row.category ?? ""),
    strength: (row.strength as string | null) ?? null,
    dosageForm: (row.dosageForm as string | null) ?? null,
    specification: (row.specification as string | null) ?? null,
    dispensingUnit: (row.dispensingUnit as string | null) ?? null,
    saleableUnitsPerPack: row.saleableUnitsPerPack == null ? null : Number(row.saleableUnitsPerPack),
    unitAcquisitionCost: row.unitAcquisitionCost == null ? null : Number(row.unitAcquisitionCost),
    marketReferencePrice: row.marketReferencePrice == null ? null : Number(row.marketReferencePrice),
    sellingPrice: row.sellingPrice == null ? null : Number(row.sellingPrice),
    trackStock: Boolean(row.trackStock),
    inventoryItemId: (row.inventoryItemId as string | null) ?? null,
    status: String(row.status ?? "draft") as "draft" | "active" | "inactive",
  };
}

/** Adds the derived commercial figures the screen shows. Nothing here is stored. */
function mapItem(row: Record<string, unknown>) {
  const shape = itemShape(row);
  const grossProfit = grossProfitPerUnit(shape.sellingPrice, shape.unitAcquisitionCost);
  const issues = priceBookSellability(shape);
  return {
    id: String(row.id),
    sku: String(row.sku),
    name: String(row.name),
    genericName: (row.genericName as string | null) ?? null,
    brandName: (row.brandName as string | null) ?? null,
    category: String(row.category),
    subcategory: (row.subcategory as string | null) ?? null,
    kind: kindForCategory(shape.category),
    strength: shape.strength,
    dosageForm: shape.dosageForm,
    specification: shape.specification,
    dispensingUnit: shape.dispensingUnit,
    packSize: (row.packSize as string | null) ?? null,
    saleableUnitsPerPack: shape.saleableUnitsPerPack,
    unitAcquisitionCost: shape.unitAcquisitionCost,
    marketReferencePrice: shape.marketReferencePrice,
    sellingPrice: shape.sellingPrice,
    currency: String(row.currency ?? "UGX"),
    taxRate: Number(row.taxRate ?? 0),
    grossProfit,
    profitMargin: profitMargin(shape.sellingPrice, shape.unitAcquisitionCost),
    trackStock: shape.trackStock,
    inventoryItemId: shape.inventoryItemId,
    stockLocationId: (row.stockLocationId as string | null) ?? null,
    openingStock: Number(row.openingStock ?? 0),
    stockReceived: Number(row.stockReceived ?? 0),
    quantitySold: Number(row.quantitySold ?? 0),
    availableStock: row.availableStock == null ? null : Number(row.availableStock),
    reorderLevel: row.reorderLevel == null ? null : Number(row.reorderLevel),
    lowStock: row.reorderLevel != null && row.availableStock != null
      ? Number(row.availableStock) <= Number(row.reorderLevel)
      : false,
    status: shape.status,
    reviewStatus: String(row.reviewStatus ?? "needs-review"),
    reviewFlags: (row.reviewFlags as string[] | null) ?? [],
    sourceScope: (row.sourceScope as string | null) ?? null,
    sourceItemCode: (row.sourceItemCode as string | null) ?? null,
    catalogItemId: (row.catalogItemId as string | null) ?? null,
    effectiveFrom: String(row.effectiveFrom ?? "").slice(0, 10),
    effectiveTo: (row.effectiveTo as string | null) ?? null,
    approvedAt: (row.approvedAt as string | null) ?? null,
    createdAt: String(row.createdAt ?? ""),
    updatedAt: (row.updatedAt as string | null) ?? null,
    sellable: issues.length === 0,
    issues,
  };
}

const ITEM_COLUMNS = (tx: Tx, locationId: string | null) => tx`
  select i.id, i.sku, i.name, i.generic_name, i.brand_name, i.category, i.subcategory,
         i.strength, i.dosage_form, i.specification, i.dispensing_unit, i.pack_size,
         i.saleable_units_per_pack, i.unit_acquisition_cost, i.market_reference_price,
         i.selling_price, i.currency, i.tax_rate, i.track_stock, i.inventory_item_id,
         i.stock_location_id, i.opening_stock, i.stock_received,
         coalesce((
           select sum(l.quantity)
             from pos_sale_lines l
             join pos_sales s on s.id = l.sale_id
            where l.tenant_id = i.tenant_id and l.price_book_item_id = i.id and s.status = 'completed'
         ), 0)::float8 as quantity_sold,
         i.reorder_level, i.status, i.review_status, i.review_flags, i.source_scope,
         i.source_item_code, i.catalog_item_id, i.effective_from, i.effective_to,
         i.approved_at, i.created_at, i.updated_at,
         coalesce((
           select sum(b.on_hand - b.reserved - b.quarantined)
             from inventory_balances b
            where b.tenant_id = i.tenant_id and b.item_id = i.inventory_item_id
              and (${locationId}::uuid is null or b.location_id = ${locationId}::uuid)
         ), 0)::float8 as available_stock
    from facility_price_book_items i
`;

async function loadItem(tx: Tx, tenantId: string, id: string, lock = false) {
  const rows = await tx`
    ${ITEM_COLUMNS(tx, null)}
   where i.tenant_id = ${tenantId} and i.id = ${id}
   ${lock ? tx`for update of i` : tx``}
  `;
  return requireRows(rows, "Price-book item not found");
}

/** Inserts one row, deriving the unit cost from pack cost when both are supplied. */
async function insertItem(
  tx: Tx,
  tenantId: string,
  userId: string,
  body: z.infer<typeof itemInput>,
  defaults: {
    catalogItemId?: string | null;
    sourceItemCode?: string | null;
    sourceScope?: "GLOBAL" | "FACILITY" | null;
    marketReferencePrice?: number | null;
  } = {},
): Promise<string> {
  const id = crypto.randomUUID();
  const currency = body.currency ?? "UGX";
  const unitCost = body.packCost != null
    ? unitCostFromPack(body.packCost, body.saleableUnitsPerPack ?? null)
    : (body.unitAcquisitionCost ?? null);
  const shape = itemShape({
    name: body.name,
    category: body.category,
    strength: body.strength,
    dosageForm: body.dosageForm,
    specification: body.specification,
    dispensingUnit: body.dispensingUnit,
    saleableUnitsPerPack: body.saleableUnitsPerPack ?? null,
    unitAcquisitionCost: unitCost,
    marketReferencePrice: body.marketReferencePrice ?? defaults.marketReferencePrice ?? null,
    sellingPrice: body.sellingPrice ?? null,
    trackStock: body.trackStock ?? false,
    inventoryItemId: body.inventoryItemId ?? null,
    status: body.status ?? "draft",
  });
  const flags = reviewFlags(shape);
  await tx`
    insert into facility_price_book_items (
      id, tenant_id, sku, name, generic_name, brand_name, category, subcategory, strength,
      dosage_form, specification, dispensing_unit, pack_size, saleable_units_per_pack,
      unit_acquisition_cost, market_reference_price, selling_price, currency, tax_rate,
      track_stock, inventory_item_id, stock_location_id, opening_stock, reorder_level,
      status, review_status, review_flags, source_scope, source_item_code, catalog_item_id,
      effective_from, effective_to, created_by
    ) values (
      ${id}, ${tenantId}, ${body.sku}, ${body.name}, ${body.genericName ?? null}, ${body.brandName ?? null},
      ${body.category}, ${body.subcategory ?? null}, ${body.strength ?? null},
      ${body.dosageForm ?? null}, ${body.specification ?? null}, ${body.dispensingUnit ?? null},
      ${body.packSize ?? null}, ${body.saleableUnitsPerPack ?? null},
      ${unitCost}, ${body.marketReferencePrice ?? defaults.marketReferencePrice ?? null},
      ${body.sellingPrice ?? null}, ${currency}, ${body.taxRate ?? 0},
      ${body.trackStock ?? false}, ${body.inventoryItemId ?? null}, ${body.stockLocationId ?? null},
      ${body.openingStock ?? 0}, ${body.reorderLevel ?? null},
      ${body.status ?? "draft"}, ${flags.length ? "needs-review" : "ready"}, ${flags},
      ${body.sourceScope ?? defaults.sourceScope ?? (body.catalogItemId ?? defaults.catalogItemId ? "GLOBAL" : null)},
      ${body.sourceItemCode ?? defaults.sourceItemCode ?? null},
      ${body.catalogItemId ?? defaults.catalogItemId ?? null},
      ${body.effectiveFrom ?? new Date().toISOString().slice(0, 10)}, ${body.effectiveTo ?? null}, ${userId}
    )
  `;
  return id;
}

// ------------------------------------------------------------------ categories

priceBookRoutes.get("/price-book/categories", async (c) => {
  requirePriceBookPermission(c, "facility_prices.read");
  const auth = c.get("auth")!;
  const rows = await withStaffActor(c, async (tx) => tx`
    select id, name, sort_order, is_active from price_book_categories
     where tenant_id = ${auth.activeTenant!.id} and is_active
     order by sort_order, name
  `);
  return c.json({
    categories: rows.map((row) => ({ id: String(row.id), name: String(row.name), sortOrder: Number(row.sortOrder) })),
    defaults: PRICE_BOOK_CATEGORIES,
    canManage: hasRole(c, PRICE_BOOK_WRITE_ROLES),
  });
});

priceBookRoutes.post("/price-book/categories", async (c) => {
  requirePriceBookWriter(c, "facility_prices.create");
  const auth = c.get("auth")!;
  const body = await parseJson(c, categoryInput);
  const id = crypto.randomUUID();
  await withStaffActor(c, async (tx) => {
    await tx`
      insert into price_book_categories (id, tenant_id, name, sort_order, created_by)
      values (${id}, ${auth.activeTenant!.id}, ${body.name}, ${body.sortOrder ?? 100}, ${auth.user.id})
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price_book.category.create", {
      resourceType: "PriceBookCategory", resourceId: id, metadata: { name: body.name },
    }));
  }).catch((error: unknown) => {
    if (uniqueViolation(error)) throw new ConflictError("That category already exists in this facility");
    throw error;
  });
  return c.json({ ok: true, category: { id, name: body.name } }, 201);
});

// ------------------------------------------------------------------ items

priceBookRoutes.get("/price-book", async (c) => {
  requirePriceBookPermission(c, "facility_prices.read");
  const auth = c.get("auth")!;
  const query = parseQuery(c, listQuery);
  const limit = query.limit ?? 50;
  const offset = query.offset ?? 0;
  const status = query.status ?? "all";
  const priceStatus = query.priceStatus ?? "all";
  const term = query.q ? `%${escapeLike(query.q)}%` : null;
  const tenantId = auth.activeTenant!.id;

  const result = await withStaffActor(c, async (tx) => {
    const rows = await tx`
      ${ITEM_COLUMNS(tx, null)}
     where i.tenant_id = ${tenantId}
       ${term ? tx`and (i.name ilike ${term} or i.sku ilike ${term} or coalesce(i.generic_name, '') ilike ${term} or coalesce(i.brand_name, '') ilike ${term})` : tx``}
       ${query.category ? tx`and i.category = ${query.category}` : tx``}
       ${status !== "all" ? tx`and i.status = ${status}` : tx``}
       ${priceStatus === "priced" ? tx`and i.selling_price is not null` : tx``}
       ${priceStatus === "unpriced" ? tx`and i.selling_price is null` : tx``}
       ${priceStatus === "needs-review" ? tx`and i.review_status = 'needs-review'` : tx``}
     order by i.category, i.name
     limit ${limit} offset ${offset}
    `;
    const totals = await tx`
      select count(*)::int as total from facility_price_book_items i
       where i.tenant_id = ${tenantId}
         ${term ? tx`and (i.name ilike ${term} or i.sku ilike ${term} or coalesce(i.generic_name, '') ilike ${term} or coalesce(i.brand_name, '') ilike ${term})` : tx``}
         ${query.category ? tx`and i.category = ${query.category}` : tx``}
         ${status !== "all" ? tx`and i.status = ${status}` : tx``}
         ${priceStatus === "priced" ? tx`and i.selling_price is not null` : tx``}
         ${priceStatus === "unpriced" ? tx`and i.selling_price is null` : tx``}
         ${priceStatus === "needs-review" ? tx`and i.review_status = 'needs-review'` : tx``}
    `;
    const categories = await tx`
      select category, count(*)::int as count,
             count(*) filter (where selling_price is null)::int as unpriced
        from facility_price_book_items where tenant_id = ${tenantId}
       group by category order by category
    `;
    return { rows, total: Number(totals[0]?.total ?? 0), categories };
  });

  return c.json({
    items: result.rows.map(mapItem),
    total: result.total,
    limit,
    offset,
    categories: result.categories,
    canManage: hasRole(c, PRICE_BOOK_WRITE_ROLES),
    permissions: [...facilityPricePermissionsFor(requestActor(c).roles)],
  });
});

priceBookRoutes.post("/price-book/items", async (c) => {
  requirePriceBookWriter(c, "facility_prices.create");
  const auth = c.get("auth")!;
  const body = await parseJson(c, itemInput);
  const tracking = body.trackStock ?? false;
  if (tracking && !body.inventoryItemId) {
    throw new ValidationError("A stock-controlled item must be linked to an inventory item");
  }
  const id = await withStaffActor(c, async (tx) => {
    const created = await insertItem(tx, auth.activeTenant!.id, auth.user.id, body);
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price_book.item.create", {
      resourceType: "FacilityPriceBookItem", resourceId: created,
      metadata: { sku: body.sku, category: body.category, sellingPrice: body.sellingPrice ?? null },
    }));
    return created;
  }).catch((error: unknown) => {
    if (uniqueViolation(error)) throw new ConflictError("That SKU is already used in this facility's price book");
    if (/foreign key|violates foreign key constraint/i.test(String((error as Error)?.message))) {
      throw new ValidationError("The linked inventory item or location does not belong to this facility");
    }
    throw error;
  });
  return c.json({ ok: true, item: { id } }, 201);
});

priceBookRoutes.get("/price-book/items/:id", async (c) => {
  requirePriceBookPermission(c, "facility_prices.read");
  const auth = c.get("auth")!;
  const id = z.string().uuid().parse(c.req.param("id"));
  const row = await withStaffActor(c, (tx) => loadItem(tx, auth.activeTenant!.id, id));
  return c.json({ item: mapItem(row) });
});

priceBookRoutes.patch("/price-book/items/:id", async (c) => {
  requirePriceBookWriter(c, "facility_prices.update");
  const auth = c.get("auth")!;
  const id = z.string().uuid().parse(c.req.param("id"));
  const body = await parseJson(c, itemPatch);
  await withStaffActor(c, async (tx) => {
    const current = await loadItem(tx, auth.activeTenant!.id, id, true);
    const merged = {
      ...itemShape(current),
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.category !== undefined ? { category: body.category } : {}),
      ...(body.strength !== undefined ? { strength: body.strength } : {}),
      ...(body.dosageForm !== undefined ? { dosageForm: body.dosageForm } : {}),
      ...(body.specification !== undefined ? { specification: body.specification } : {}),
      ...(body.dispensingUnit !== undefined ? { dispensingUnit: body.dispensingUnit } : {}),
      ...(body.saleableUnitsPerPack !== undefined ? { saleableUnitsPerPack: body.saleableUnitsPerPack } : {}),
      ...(body.sellingPrice !== undefined ? { sellingPrice: body.sellingPrice } : {}),
      ...(body.trackStock !== undefined ? { trackStock: body.trackStock } : {}),
      ...(body.inventoryItemId !== undefined ? { inventoryItemId: body.inventoryItemId } : {}),
      status: (body.status ?? String(current.status)) as "draft" | "active" | "inactive",
    };
    if (merged.trackStock && !merged.inventoryItemId) {
      throw new ValidationError("A stock-controlled item must be linked to an inventory item");
    }
    if (merged.status === "active") {
      const issues = priceBookSellability(merged);
      if (issues.length) throw new ValidationError(issues[0]!.message);
    }
    const unitCost = body.packCost != null
      ? unitCostFromPack(body.packCost, merged.saleableUnitsPerPack)
      : (body.unitAcquisitionCost !== undefined ? body.unitAcquisitionCost : Number(current.unitAcquisitionCost ?? 0) || null);
    const flags = reviewFlags({ ...merged, unitAcquisitionCost: unitCost });
    const effectiveFrom = body.effectiveFrom ?? String(current.effectiveFrom).slice(0, 10);
    const effectiveTo = body.effectiveTo === undefined
      ? (current.effectiveTo ? String(current.effectiveTo).slice(0, 10) : null)
      : body.effectiveTo;
    if (effectiveTo && effectiveTo < effectiveFrom) {
      throw new ValidationError("The end date must not be before the start date");
    }
    await tx`
      update facility_price_book_items
         set sku = ${body.sku ?? String(current.sku)},
             name = ${merged.name},
             generic_name = ${body.genericName === undefined ? current.genericName : body.genericName},
             brand_name = ${body.brandName === undefined ? current.brandName : body.brandName},
             category = ${merged.category},
             subcategory = ${body.subcategory === undefined ? current.subcategory : body.subcategory},
             strength = ${merged.strength},
             dosage_form = ${merged.dosageForm},
             specification = ${merged.specification},
             dispensing_unit = ${merged.dispensingUnit},
             pack_size = ${body.packSize === undefined ? current.packSize : body.packSize},
             saleable_units_per_pack = ${merged.saleableUnitsPerPack},
             unit_acquisition_cost = ${unitCost},
             market_reference_price = ${body.marketReferencePrice === undefined
               ? (current.marketReferencePrice == null ? null : Number(current.marketReferencePrice))
               : body.marketReferencePrice},
             selling_price = ${merged.sellingPrice},
             currency = ${body.currency ?? String(current.currency)},
             tax_rate = ${body.taxRate ?? Number(current.taxRate ?? 0)},
             track_stock = ${merged.trackStock},
             inventory_item_id = ${merged.inventoryItemId},
             stock_location_id = ${body.stockLocationId === undefined ? current.stockLocationId : body.stockLocationId},
             opening_stock = ${body.openingStock ?? Number(current.openingStock ?? 0)},
             reorder_level = ${body.reorderLevel === undefined
               ? (current.reorderLevel == null ? null : Number(current.reorderLevel))
               : body.reorderLevel},
             status = ${merged.status},
             review_status = ${flags.length ? "needs-review" : "ready"},
             review_flags = ${flags},
             effective_from = ${effectiveFrom},
             effective_to = ${effectiveTo},
             updated_by = ${auth.user.id},
             updated_at = now()
       where id = ${id} and tenant_id = ${auth.activeTenant!.id}
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price_book.item.update", {
      resourceType: "FacilityPriceBookItem", resourceId: id,
      metadata: { sku: body.sku ?? current.sku, sellingPrice: merged.sellingPrice, status: merged.status },
    }));
  }).catch((error: unknown) => {
    if (uniqueViolation(error)) throw new ConflictError("That SKU is already used in this facility's price book");
    throw error;
  });
  return c.json({ ok: true });
});

priceBookRoutes.post("/price-book/items/:id/approve", async (c) => {
  requirePriceBookWriter(c, "facility_prices.approve");
  const auth = c.get("auth")!;
  const id = z.string().uuid().parse(c.req.param("id"));
  await withStaffActor(c, async (tx) => {
    const current = await loadItem(tx, auth.activeTenant!.id, id, true);
    const shape = { ...itemShape(current), status: "active" as const };
    const issues = priceBookSellability(shape);
    if (issues.length) {
      throw new ValidationError(issues.map((issue) => issue.message).join(" "));
    }
    await tx`
      update facility_price_book_items
         set status = 'active', review_status = 'ready', review_flags = ${reviewFlags(shape)},
             approved_by = ${auth.user.id}, approved_at = now(), updated_by = ${auth.user.id}, updated_at = now()
       where id = ${id} and tenant_id = ${auth.activeTenant!.id}
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price_book.item.approve", {
      resourceType: "FacilityPriceBookItem", resourceId: id,
      metadata: { sku: current.sku, sellingPrice: shape.sellingPrice },
    }));
  });
  return c.json({ ok: true });
});

priceBookRoutes.get("/price-book/items/:id/history", async (c) => {
  requirePriceBookPermission(c, "facility_prices.history.read");
  const auth = c.get("auth")!;
  const id = z.string().uuid().parse(c.req.param("id"));
  const history = await withStaffActor(c, async (tx) => tx`
    select h.id, h.previous_price, h.new_price, h.previous_cost, h.new_cost,
           h.previous_reference, h.new_reference, h.currency, h.changed_at, h.effective_from, h.reason,
           u.display_name as changed_by_name
      from facility_price_book_price_history h
      left join users u on u.id = h.changed_by
     where h.tenant_id = ${auth.activeTenant!.id} and h.item_id = ${id}
     order by h.changed_at desc
     limit 200
  `);
  return c.json({ history });
});

priceBookRoutes.post("/price-book/prices", async (c) => {
  requirePriceBookWriter(c, "facility_prices.update");
  const auth = c.get("auth")!;
  const body = await parseJson(c, bulkPriceInput);
  const changed = await withStaffActor(c, async (tx) => {
    let count = 0;
    for (const update of body.items) {
      const current = await tx`
        select id from facility_price_book_items
         where id = ${update.id} and tenant_id = ${auth.activeTenant!.id} for update
      `;
      if (!current[0]) continue;
      await tx`
        update facility_price_book_items
           set selling_price = ${update.sellingPrice},
               effective_from = ${update.effectiveFrom ?? new Date().toISOString().slice(0, 10)},
               updated_by = ${auth.user.id}, updated_at = now()
         where id = ${update.id} and tenant_id = ${auth.activeTenant!.id}
      `;
      count += 1;
    }
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price_book.prices.bulk_update", {
      resourceType: "FacilityPriceBook", resourceId: auth.activeTenant!.id,
      metadata: { reason: body.reason, requested: body.items.length, changed: count },
    }));
    return count;
  });
  return c.json({ ok: true, changed });
});

/**
 * Map items from the global catalogue into this facility's price book.
 *
 * A mapped row is created as a draft with NO selling price. The global figure is not an approved
 * facility price and is never copied into `selling_price`; it is kept only as a reference where
 * the source supplies one. Existing mappings are skipped, never overwritten.
 */
priceBookRoutes.post("/price-book/import", async (c) => {
  requirePriceBookWriter(c, "facility_prices.create");
  const auth = c.get("auth")!;
  const body = await parseJson(c, importInput);
  const limit = body.limit ?? 200;
  const term = body.q ? `%${escapeLike(body.q)}%` : null;
  const tenantId = auth.activeTenant!.id;

  const result = await withStaffActor(c, async (tx) => {
    const rows = await tx`
      select ci.id, ci.item_code, ci.name, ci.item_type, ci.category, ci.strength, ci.dosage_form,
             ci.dispensing_unit, ci.pack_presentation, ci.selling_price, ci.pricing_basis,
             (select cb.brand_name from catalog_brand cb
               where cb.catalog_item_id = ci.id order by cb.brand_name limit 1) as brand_name
        from catalog_item ci
       where ci.scope = 'GLOBAL' and ci.is_active
         and not exists (
           select 1 from facility_price_book_items f
            where f.tenant_id = ${tenantId} and f.catalog_item_id = ci.id
         )
         ${term ? tx`and (ci.name ilike ${term} or ci.item_code ilike ${term} or coalesce(ci.category, '') ilike ${term})` : tx``}
       order by ci.name
       limit ${limit}
    `;
    let created = 0;
    for (const row of rows) {
      const type = String(row.itemType ?? "SERVICE");
      const category = type === "MEDICINE"
        ? "Medicines"
        : type === "SUPPLY" ? "General Hospital Supplies" : "Other Facility Services";
      const reference = row.sellingPrice == null ? null : Number(row.sellingPrice);
      await insertItem(tx, tenantId, auth.user.id, {
        sku: String(row.itemCode),
        name: String(row.name),
        genericName: type === "MEDICINE" ? String(row.name) : null,
        brandName: (row.brandName as string | null) ?? null,
        category,
        subcategory: (row.category as string | null) ?? null,
        strength: (row.strength as string | null) ?? null,
        dosageForm: (row.dosageForm as string | null) ?? null,
        dispensingUnit: (row.dispensingUnit as string | null) ?? null,
        packSize: (row.packPresentation as string | null) ?? null,
        saleableUnitsPerPack: null,
        unitAcquisitionCost: null,
        marketReferencePrice: reference !== null && reference > 0 ? reference : null,
        sellingPrice: null,
        trackStock: false,
        catalogItemId: String(row.id),
        sourceItemCode: String(row.itemCode),
        status: "draft",
      }, { sourceScope: "GLOBAL" });
      created += 1;
    }
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price_book.import", {
      resourceType: "FacilityPriceBook", resourceId: tenantId,
      metadata: { imported: created, scanned: rows.length, query: body.q ?? null },
    }));
    return { created, scanned: rows.length };
  });

  return c.json({
    ok: true,
    imported: result.created,
    scanned: result.scanned,
    note: "Imported rows are drafts with no selling price. Enter and approve this facility's own price before they can be sold.",
  });
});

// ------------------------------------------------------------------ till

priceBookRoutes.get("/price-book/pos/items", async (c) => {
  requireStaff(c);
  requireRole(c, POS_SELL_ROLES, "Point-of-sale access is required");
  const auth = c.get("auth")!;
  const q = (c.req.query("q") ?? "").trim().toLowerCase();
  const term = q ? `%${escapeLike(q)}%` : null;
  const category = c.req.query("category")?.trim() || null;
  const locationId = optionalUuid(c.req.query("locationId"));
  const tenantId = auth.activeTenant!.id;

  const rows = await withStaffActor(c, async (tx) => tx`
    ${ITEM_COLUMNS(tx, locationId)}
   where i.tenant_id = ${tenantId}
     and i.status = 'active'
     and i.selling_price is not null
     and i.dispensing_unit is not null
     ${term ? tx`and (lower(i.name) like ${term} or lower(i.sku) like ${term}
        or lower(coalesce(i.generic_name, '')) like ${term} or lower(coalesce(i.brand_name, '')) like ${term})` : tx``}
     ${category ? tx`and i.category = ${category}` : tx``}
   order by i.category, i.name
   limit 200
  `);
  const items = rows.map(mapItem).filter((item) => item.sellable);
  return c.json({ items, excluded: rows.length - items.length });
});

priceBookRoutes.post("/price-book/sales", async (c) => {
  requireStaff(c);
  requireRole(c, POS_SELL_ROLES, "Point-of-sale access is required");
  const auth = c.get("auth")!;
  const tenantId = auth.activeTenant!.id;
  const body = await parseJson(c, saleInput);
  const key = idempotencyKey(c);

  const replay = async () => {
    if (!key) return null;
    const [existing] = await withStaffActor(c, (tx) => tx`
      select id, receipt_number, total::float8 as total, status from pos_sales
       where tenant_id = ${tenantId} and idempotency_key = ${key}
    `);
    if (!existing) return null;
    return c.json({ ok: true, sale: existing, replayed: true }, 200);
  };
  const replayed = await replay();
  if (replayed) return replayed;

  const saleDiscount = body.discount ?? 0;
  if (saleDiscount > 0) {
    requireRole(c, POS_ELEVATED_ROLES, "Only finance or a facility administrator may apply a discount");
  }
  if (body.paymentMethod === "credit") {
    requireRole(c, POS_ELEVATED_ROLES, "Only finance or a facility administrator may leave an outstanding balance");
  }

  const seen = new Set<string>();
  for (const line of body.lines) {
    if (seen.has(line.itemId)) throw new ValidationError("The same item appears more than once on this sale");
    seen.add(line.itemId);
  }

  const saleId = crypto.randomUUID();
  try {
    const result = await withStaffActor(c, async (tx) => {
      if (body.locationId) {
        const location = await tx`
          select id, name from inventory_locations
           where id = ${body.locationId} and tenant_id = ${tenantId} and status = 'active'
        `;
        if (!location[0]) throw new ValidationError("The selling location was not found in this facility");
      }
      if (body.patientId) {
        const linked = await tx`
          select 1 from tenant_patient_links l join patients p on p.id = l.patient_id
           where l.tenant_id = ${tenantId} and l.patient_id = ${body.patientId} and p.merged_into is null
        `;
        if (!linked[0]) throw new ValidationError("Patient is not linked to this facility");
      }
      if (body.encounterId) {
        const rows = await tx`
          select id, patient_id from encounters
           where id = ${body.encounterId} and tenant_id = ${tenantId}
        `;
        const encounter = await requireRows(rows, "The consultation was not found in this facility");
        if (body.patientId && String(encounter.patientId) !== body.patientId) {
          throw new ValidationError("The consultation does not belong to the selected patient");
        }
        if (!body.patientId) body.patientId = String(encounter.patientId);
      }

      const prepared: Array<{
        lineId: string;
        item: Record<string, unknown>;
        quantity: number;
        unitPrice: number;
        discount: number;
        tax: number;
        total: number;
        taxRate: number;
      }> = [];
      let currency: string | null = body.currency ?? null;

      for (const line of body.lines) {
        const row = await loadItem(tx, tenantId, line.itemId);
        const mapped = mapItem(row);
        const issues = priceBookSellability({
          ...itemShape(row),
          status: "active",
        });
        if (issues.length) throw new ValidationError(`${mapped.name}: ${issues[0]!.message}`);
        if (body.currency && String(row.currency) !== body.currency) {
          throw new ValidationError(`${mapped.name} is priced in ${String(row.currency)}; one sale uses one currency`);
        }
        if (currency && String(row.currency) !== currency) {
          throw new ValidationError("A sale uses one currency; remove items priced in another currency");
        }
        currency = String(row.currency);
        const approved = Number(row.sellingPrice);
        if (line.unitPrice !== undefined && Math.abs(line.unitPrice - approved) > 0.00005) {
          requireRole(c, POS_ELEVATED_ROLES, `Only finance or a facility administrator may override the price of ${mapped.name}`);
        }
        const unitPrice = line.unitPrice ?? approved;
        const taxRate = Number(row.taxRate ?? 0);
        const lineBase = money(unitPrice * line.quantity - (line.discount ?? 0));
        if (lineBase < 0) throw new ValidationError(`The discount for ${mapped.name} exceeds its price`);
        const lineTax = money((lineBase * taxRate) / 100);
        prepared.push({
          lineId: crypto.randomUUID(),
          item: row,
          quantity: line.quantity,
          unitPrice,
          discount: line.discount ?? 0,
          tax: lineTax,
          total: money(lineBase + lineTax),
          taxRate,
        });
      }

      const totals = priceBookSaleTotals(
        prepared.map((line) => ({ unitPrice: line.unitPrice, quantity: line.quantity, discount: line.discount, taxRate: line.taxRate })),
        saleDiscount,
      );
      const amountPaid = body.amountPaid ?? (body.paymentMethod === "credit" ? 0 : totals.total);
      if (amountPaid > totals.total + 0.00005) {
        throw new ValidationError("The amount paid cannot exceed the invoice total");
      }
      if (body.paymentMethod !== "credit" && amountPaid < totals.total - 0.00005) {
        throw new ValidationError("Only an authorised outstanding balance may leave part of this sale unpaid");
      }
      if (body.paymentMethod !== "cash" && body.paymentMethod !== "credit" && !body.paymentReference) {
        throw new ValidationError("A payment reference is required for this payment method");
      }
      const balanceDue = money(totals.total - amountPaid);

      const year = new Date().getUTCFullYear();
      await tx`select pg_advisory_xact_lock(hashtext(${`pos:receipt:${tenantId}:${year}`}))`;
      const [counter] = await tx`
        select count(*)::int as n from pos_sales
         where tenant_id = ${tenantId} and receipt_number like ${`RCPT-${year}-%`}
      `;
      const receiptNumber = `RCPT-${year}-${String(Number(counter?.n ?? 0) + 1).padStart(5, "0")}`;

      await tx`
        insert into pos_sales (id, tenant_id, receipt_number, patient_id, encounter_id, cashier_id, currency,
          subtotal, discount, tax, total, amount_paid, balance_due, payment_method, payment_reference, idempotency_key)
        values (${saleId}, ${tenantId}, ${receiptNumber}, ${body.patientId ?? null}, ${body.encounterId ?? null},
          ${auth.user.id}, ${currency ?? "UGX"}, ${totals.subtotal}, ${totals.discount}, ${totals.tax},
          ${totals.total}, ${amountPaid}, ${balanceDue}, ${body.paymentMethod}, ${body.paymentReference || null}, ${key})
      `;

      for (const line of prepared) {
        const row = line.item;
        const itemId = String(row.id);
        const inventoryItemId = row.inventoryItemId ? String(row.inventoryItemId) : null;
        const trackStock = Boolean(row.trackStock);
        let stockDeducted = false;
        let movementId: string | null = null;

        if (trackStock) {
          if (!inventoryItemId) throw new ValidationError(`${String(row.name)} has no linked inventory item`);
          if (!body.locationId) throw new ValidationError("A stock location is required to sell stock-controlled items");
          const stock = await tx`
            select id, item_code, base_unit, lot_tracked, expiry_tracked
              from inventory_items where id = ${inventoryItemId} and tenant_id = ${tenantId} and status = 'active'
          `;
          if (!stock[0]) throw new ValidationError(`${String(row.name)} is not available in inventory`);
          const lotTracked = Boolean(stock[0].lotTracked);
          const allocations = lotTracked
            ? await tx`
                select b.id, b.lot_id, lt.expires_on, (b.on_hand - b.reserved - b.quarantined)::float8 as available
                  from inventory_balances b
                  join inventory_lots lt on lt.id = b.lot_id
                 where b.tenant_id = ${tenantId} and b.location_id = ${body.locationId} and b.item_id = ${inventoryItemId}
                   and lt.status = 'available'
                   and (lt.expires_on is null or lt.expires_on >= current_date)
                   and (b.on_hand - b.reserved - b.quarantined) > 0
                 order by lt.expires_on asc nulls last, b.updated_at asc
                 for update of b
              `
            : await tx`
                select b.id, b.lot_id, null::date as expires_on, (b.on_hand - b.reserved - b.quarantined)::float8 as available
                  from inventory_balances b
                 where b.tenant_id = ${tenantId} and b.location_id = ${body.locationId} and b.item_id = ${inventoryItemId}
                   and b.lot_id is null and (b.on_hand - b.reserved - b.quarantined) > 0
                 order by b.updated_at asc
                 for update of b
              `;
          let remaining = line.quantity;
          let slice = 0;
          for (const allocation of allocations) {
            if (remaining <= 0.00005) break;
            const take = Math.min(remaining, Number(allocation.available));
            if (take <= 0.00005) continue;
            const movement = await postMovement(tx, tenantId, auth.user.id, {
              itemId: inventoryItemId,
              lotId: allocation.lotId ? String(allocation.lotId) : null,
              sourceLocationId: body.locationId,
              quantity: take,
              unit: String(stock[0].baseUnit),
              movementType: "issue",
              reason: `POS sale ${receiptNumber}`,
              referenceType: "pos-sale",
              referenceId: receiptNumber,
              idempotencyKey: `${receiptNumber}:${itemId}:${slice}`,
            });
            movementId = String(movement.id);
            slice += 1;
            remaining = Math.round((remaining - take) * 10000) / 10000;
          }
          if (remaining > 0.00005) {
            throw new ConflictError(`Insufficient available stock for ${String(row.name)}`);
          }
          stockDeducted = true;
        }

        await tx`
          insert into pos_sale_lines (id, tenant_id, sale_id, price_book_item_id, inventory_item_id, description,
            quantity, unit_price, discount, tax, line_total, stock_deducted, stock_movement_id)
          values (${line.lineId}, ${tenantId}, ${saleId}, ${itemId}, ${inventoryItemId}, ${String(row.name)},
            ${line.quantity}, ${line.unitPrice}, ${line.discount}, ${line.tax}, ${line.total}, ${stockDeducted}, ${movementId})
        `;
        // `quantity_sold` is derived from completed sale lines on read, so a till role does not need
        // write access to the price-book row.
      }

      await writeAudit(tx, c.get("deps").config, requestAudit(c, "price_book.sale.complete", {
        subjectPatientId: body.patientId ?? null,
        resourceType: "PosSale",
        resourceId: saleId,
        metadata: {
          receiptNumber, lines: prepared.length, total: totals.total, currency,
          paymentMethod: body.paymentMethod, balanceDue,
        },
      }));
      await writeOutbox(tx, {
        tenantId, eventType: "pos.sale.completed", aggregateId: saleId,
        payload: { receiptNumber, patientId: body.patientId ?? null, total: totals.total, currency },
      });

      return { receiptNumber, ...totals, amountPaid, balanceDue, currency: currency ?? "UGX", lines: prepared.length };
    });
    return c.json({ ok: true, sale: { id: saleId, status: "completed", ...result } }, 201);
  } catch (error) {
    if (uniqueViolation(error) === "pos_sales_idempotency") {
      const raced = await replay();
      if (raced) return raced;
    }
    throw error;
  }
});

priceBookRoutes.get("/price-book/sales/:id", async (c) => {
  requireStaff(c);
  requireRole(c, [...POS_SELL_ROLES, "auditor"], "Sales access is not permitted for this role");
  const auth = c.get("auth")!;
  const id = z.string().uuid().parse(c.req.param("id"));
  const sale = await withStaffActor(c, async (tx) => {
    const rows = await tx`
      select s.id, s.receipt_number, s.status, s.currency, s.subtotal::float8 as subtotal,
             s.discount::float8 as discount, s.tax::float8 as tax, s.total::float8 as total,
             s.amount_paid::float8 as amount_paid, s.balance_due::float8 as balance_due,
             s.payment_method, s.payment_reference, s.created_at, s.voided_at, s.void_reason,
             p.patient_number, p.given_name, p.family_name, u.display_name as cashier_name
        from pos_sales s
        left join patients p on p.id = s.patient_id
        join users u on u.id = s.cashier_id
       where s.id = ${id} and s.tenant_id = ${auth.activeTenant!.id}
    `;
    const loaded = await requireRows(rows, "Sale not found");
    const lines = await tx`
      select id, description, quantity::float8 as quantity, unit_price::float8 as unit_price,
             discount::float8 as discount, tax::float8 as tax, line_total::float8 as line_total,
             stock_deducted
        from pos_sale_lines where sale_id = ${id} and tenant_id = ${auth.activeTenant!.id}
       order by created_at, id
    `;
    return { ...loaded, lines };
  });
  return c.json({ sale });
});

priceBookRoutes.post("/price-book/sales/:id/void", async (c) => {
  requireStaff(c);
  requireRole(c, POS_VOID_ROLES, "Only finance, a facility administrator or a pharmacist may void a sale");
  const auth = c.get("auth")!;
  const tenantId = auth.activeTenant!.id;
  const id = z.string().uuid().parse(c.req.param("id"));
  const body = await parseJson(c, voidInput);
  await withStaffActor(c, async (tx) => {
    const sale = await requireRows(await tx`
      select id, receipt_number, status, patient_id from pos_sales
       where id = ${id} and tenant_id = ${tenantId} for update
    `, "Sale not found");
    if (String(sale.status) === "voided") throw new ConflictError("This sale has already been voided");
    const lines = await tx`
      select l.id, l.inventory_item_id, l.quantity::float8 as quantity, l.stock_deducted,
             i.base_unit
        from pos_sale_lines l
        left join inventory_items i on i.id = l.inventory_item_id
       where l.sale_id = ${id} and l.tenant_id = ${tenantId} and l.stock_deducted
    `;
    const location = await tx`
      select id from inventory_locations
       where tenant_id = ${tenantId} and status = 'active' order by created_at limit 1
    `;
    for (const line of lines) {
      if (!line.inventoryItemId || !location[0]) continue;
      const original = await tx`
        select lot_id, quantity::float8 as quantity
          from inventory_movements
         where tenant_id = ${tenantId} and reference_type = 'pos-sale' and reference_id = ${String(sale.receiptNumber)}
           and item_id = ${String(line.inventoryItemId)}
      `;
      for (const piece of original) {
        await postMovement(tx, tenantId, auth.user.id, {
          itemId: String(line.inventoryItemId),
          lotId: piece.lotId ? String(piece.lotId) : null,
          destinationLocationId: String(location[0].id),
          quantity: Number(piece.quantity),
          unit: String(line.baseUnit),
          movementType: "return",
          reason: `Void POS sale ${String(sale.receiptNumber)}: ${body.reason}`,
          referenceType: "pos-sale-void",
          referenceId: String(sale.receiptNumber),
          allowIneligible: true,
        });
      }
    }
    await tx`
      update pos_sales set status = 'voided', voided_by = ${auth.user.id}, voided_at = now(),
        void_reason = ${body.reason}, updated_at = now()
       where id = ${id} and tenant_id = ${tenantId}
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price_book.sale.void", {
      subjectPatientId: sale.patientId ? String(sale.patientId) : null,
      resourceType: "PosSale", resourceId: id,
      metadata: { receiptNumber: sale.receiptNumber, reason: body.reason },
    }));
    await writeOutbox(tx, {
      tenantId, eventType: "pos.sale.voided", aggregateId: id,
      payload: { receiptNumber: sale.receiptNumber },
    });
  });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Workbook price-list import (POS Catalogue + Price Review sheets).
//
// The workbook is a master price-list export. Importing it maps reference data
// into the facility price book. Every imported row is a draft and never carries
// an approved selling price: the workbook's "POS Unit Price" is stored as a
// market reference value only when it is present and positive, and a blank or
// zero value is never treated as a price. A person must still review and
// approve the facility's own price before the row can be sold.
// ---------------------------------------------------------------------------

const workbookImportSchema = z.object({
  dataBase64: z.string().min(1).max(20_000_000),
  filename: z.string().trim().max(255).optional(),
  declaredType: z.string().trim().max(100).optional(),
  /** Preview parses and validates without writing. Commit requires confirm: true. */
  confirm: z.boolean().optional(),
  /** When true, rows already present in this tenant are skipped instead of reported as duplicates. */
  skipDuplicates: z.boolean().optional(),
});

const MAX_WORKBOOK_BYTES = 5 * 1024 * 1024;

function isZip(bytes: Uint8Array): boolean {
  // xlsx is a ZIP container: "PK\x03\x04".
  return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

function decodeBase64Strict(value: string): Uint8Array {
  const cleaned = value.replace(/\s+/g, "");
  if (cleaned.length % 4 !== 0) throw new ValidationError("Workbook content is not valid base64");
  const bin = atob(cleaned);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

interface ExistingLookup {
  byCatalogItem: Map<string, { id: string }>;
  bySourceCode: Map<string, { id: string }>;
  catalogIdBySku: Map<string, string>;
}

async function loadExistingLookups(tx: Tx, tenantId: string, skus: string[]): Promise<ExistingLookup> {
  const byCatalogItem = new Map<string, { id: string }>();
  const bySourceCode = new Map<string, { id: string }>();
  if (skus.length === 0) return { byCatalogItem, bySourceCode, catalogIdBySku: new Map<string, string>() };

  // Global catalogue items matching the workbook SKUs (the stable identifier).
  const catalogMatches = await tx<Array<{ id: string; item_code: string }>>`
    select id, item_code from catalog_item
     where scope = 'GLOBAL' and item_code = any(${skus})
  `;
  const catalogIdBySku = new Map<string, string>();
  for (const row of catalogMatches) catalogIdBySku.set(row.item_code.toLowerCase(), row.id);

  // Existing facility rows for these catalogue items and source codes.
  const catalogIds = Array.from(catalogIdBySku.values());
  // Always query: facility-only rows (no catalogue item) must still be found by
  // their source code. `any('{}')` is false, so an empty catalogue id list is safe.
  const existing = await tx<Array<{ id: string; catalog_item_id: string | null; source_item_code: string | null }>>`
    select id, catalog_item_id, source_item_code
      from facility_price_book_items
     where tenant_id = ${tenantId}
       and (catalog_item_id = any(${catalogIds}) or source_item_code = any(${skus}))
  `;
  for (const row of existing) {
    if (row.catalog_item_id) byCatalogItem.set(row.catalog_item_id, { id: row.id });
    if (row.source_item_code) bySourceCode.set(row.source_item_code.toLowerCase(), { id: row.id });
  }

  // Fallback for any SKU the bulk query missed (e.g. different casing), keyed lowercase.
  for (const sku of skus) {
    const key = sku.toLowerCase();
    if (bySourceCode.has(key)) continue;
    const byCode = await tx<Array<{ id: string; source_item_code: string | null }>>`
      select id, source_item_code from facility_price_book_items
       where tenant_id = ${tenantId} and source_item_code = ${sku}
    `;
    if (byCode[0]) bySourceCode.set(key, { id: byCode[0].id });
  }

  return { byCatalogItem, bySourceCode, catalogIdBySku };
}

priceBookRoutes.post("/price-book/import/workbook", async (c) => {
  requirePriceBookWriter(c, "facility_prices.create");
  const auth = c.get("auth")!;
  const tenantId = auth.activeTenant!.id;
  const body = await parseJson(c, workbookImportSchema);
  const mode = body.confirm ? "commit" : "preview";

  const bytes = decodeBase64Strict(body.dataBase64);
  if (bytes.length === 0) throw new ValidationError("The workbook is empty");
  if (bytes.length > MAX_WORKBOOK_BYTES) {
    throw new ValidationError(`The workbook must be at most ${MAX_WORKBOOK_BYTES} bytes`);
  }
  if (body.declaredType && body.declaredType !== "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" && !body.filename?.toLowerCase().endsWith(".xlsx")) {
    throw new ValidationError("The uploaded file must be an .xlsx workbook");
  }
  if (!isZip(bytes)) throw new ValidationError("The uploaded file is not a valid .xlsx workbook (missing ZIP signature)");

  let workbook;
  try {
    workbook = await readXlsx(bytes);
  } catch (error) {
    throw new ValidationError(`The workbook could not be read: ${(error as Error).message}`);
  }

  const { rows, structuralError } = normalizeWorkbook(workbook.sheets);
  if (structuralError) throw new ValidationError(structuralError);

  const allSkus = rows.map((row) => row.sku);
  const result = await withStaffActor(c, async (tx) => {
    const lookup = await loadExistingLookups(tx, tenantId, allSkus);
    const { byCatalogItem, bySourceCode, catalogIdBySku } = lookup;

    const classified = rows.map((row) => {
      const issues = [...row.issues];
      const skuKey = row.sku.toLowerCase();
      const existingId =
        byCatalogItem.get(catalogIdBySku.get(skuKey) ?? "")?.id
        ?? bySourceCode.get(skuKey)?.id
        ?? null;
      if (existingId && !row.issues.some((issue) => issue.code === "duplicate-in-workbook")) {
        issues.push({
          code: "duplicate-in-workbook",
          message: "This item is already in the facility price book",
          field: "sku",
        });
      }
      // Structural problems (no SKU/name/unit) make a row invalid. A row that
      // already exists is a duplicate. Otherwise a blank or zero price is a
      // review item: it is imported as a draft but cannot be sold.
      const structural = row.sku === "" || row.name.trim() === "" || (row.unit ?? "") === "";
      const status = row.statusOverride === "duplicate"
        ? "duplicate"
        : structural
          ? "invalid"
          : existingId
            ? "duplicate"
            : row.priceIsBlankOrZero
              ? "review"
              : "valid";
      return { row, existingId, issues, status: status as "valid" | "review" | "duplicate" | "invalid" };
    });

    type ImportStatus = "valid" | "review" | "duplicate" | "invalid";
    const counts: Record<ImportStatus, number> = { valid: 0, review: 0, duplicate: 0, invalid: 0 };
    for (const entry of classified) counts[entry.status] += 1;

    // Only genuinely new rows (valid or review) are written. Duplicates and
    // invalid rows are never inserted.
    const toImport = classified.filter(
      (entry) => entry.status === "valid" || entry.status === "review",
    );

    if (mode === "preview") {
      return {
        mode,
        filename: body.filename ?? null,
        totals: {
          rows: rows.length,
          valid: counts.valid,
          review: counts.review,
          duplicate: counts.duplicate,
          invalid: counts.invalid,
          toImport: toImport.length,
        },
        preview: classified.map((entry) => ({
          rowNumber: entry.row.rowNumber,
          sheet: entry.row.sheet,
          sku: entry.row.sku,
          name: entry.row.name,
          unit: entry.row.unit,
          sellingPrice: entry.row.sellingPrice,
          priceIsBlankOrZero: entry.row.priceIsBlankOrZero,
          referenceMin: entry.row.referenceMin,
          referenceMax: entry.row.referenceMax,
          status: entry.status,
          issues: entry.issues,
          alreadyInPriceBook: Boolean(entry.existingId),
        })),
        note: "Imported rows are drafts with no approved selling price. Review and approve each facility price before sale.",
      };
    }

    // Commit: write in a single transaction. Rows with structural errors are
    // skipped; duplicates are skipped (or reported) and never duplicated.
    let imported = 0;
    let skippedDuplicate = 0;
    let skippedInvalid = 0;
    const importedSkus: string[] = [];

    for (const entry of toImport) {
      // toImport already excludes duplicates and invalid rows, so every entry
      // here is new. Kept as an explicit guard against future refactors.
      if (entry.status === "duplicate" || entry.status === "invalid") {
        if (entry.status === "duplicate") skippedDuplicate += 1;
        else skippedInvalid += 1;
        continue;
      }
      const catalogItemId = catalogIdBySku.get(entry.row.sku.toLowerCase()) ?? null;
      const sourceScope: "GLOBAL" | "FACILITY" = catalogItemId ? "GLOBAL" : "FACILITY";
      const marketReference = entry.row.priceIsBlankOrZero ? null : entry.row.sellingPrice;
      await insertItem(
        tx,
        tenantId,
        auth.user.id,
        {
          sku: entry.row.sku,
          name: entry.row.name,
          category: entry.row.category ?? "Other Facility Services",
          dispensingUnit: entry.row.unit ?? undefined,
          marketReferencePrice: marketReference,
          sellingPrice: null,
          trackStock: false,
          status: "draft",
          catalogItemId,
          sourceItemCode: entry.row.sku,
          sourceScope,
          effectiveFrom: new Date().toISOString().slice(0, 10),
        },
        { sourceScope, catalogItemId, sourceItemCode: entry.row.sku, marketReferencePrice: marketReference },
      );
      imported += 1;
      importedSkus.push(entry.row.sku);
    }

    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price_book.workbook_import", {
      resourceType: "PriceBookImport",
      metadata: {
        mode: "commit",
        filename: body.filename ?? null,
        rows: rows.length,
        imported,
        skippedDuplicate,
        skippedInvalid,
        reviewRows: counts.review,
        invalidRows: counts.invalid,
        duplicateRows: counts.duplicate,
      },
    }));

    return {
      mode,
      filename: body.filename ?? null,
      totals: {
        rows: rows.length,
        valid: counts.valid,
        review: counts.review,
        duplicate: counts.duplicate,
        invalid: counts.invalid,
        imported,
        skippedDuplicate,
        skippedInvalid,
      },
      importedSkus: importedSkus.slice(0, 100),
      note: "Imported rows are drafts with no approved selling price. Review and approve each facility price before sale.",
    };
  });

  return c.json(result, 200);
});

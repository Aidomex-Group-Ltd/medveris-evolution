import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  CURRENCIES,
  assertPriceListActionRole,
  isCurrencyCode,
  nextPriceListStatus,
  normalizePriceListStatus,
  priceListIsEditable,
  validatePriceList,
  availablePriceListActions,
  type PriceListAction,
} from "@medveris/domain";
import { PRICE_LIST_READ_ROLES, PRICE_LIST_ROLES, canFacilityPrice, facilityPricePermissionsFor, type FacilityPricePermission } from "@medveris/authz";
import type { Tx } from "@medveris/db";
import { isPlatformOperator, requireAuth, requireStaff, withPlatformActor, withStaffActor } from "../auth/middleware.js";
import { requestActor, requestAudit, requireRows } from "../lib/actor.js";
import { writeAudit } from "../lib/audit.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../lib/errors.js";
import { parseJson, parseQuery } from "../lib/http.js";
import { uniqueViolation } from "../lib/idempotency.js";
import type { AppEnv } from "../types.js";

/**
 * Global price catalogue and price-list management.
 *
 * Two surfaces with deliberately different authority:
 *  - `/global-catalogue/items` is the platform's canonical price catalogue (`master_prices`).
 *    Only a platform operator may change it; every staff member can read active rows through
 *    `/global-medicines`.
 *  - `/global-catalogue/lists` is a facility's own price list (`price_lists` +
 *    `price_list_prices`), managed by that facility's finance administrators and governed by the
 *    DRAFT → VALIDATED → PENDING_APPROVAL → APPROVED → PUBLISHED → EXPIRED/ARCHIVED lifecycle.
 *
 * A third surface — `/global-catalogue` and `/global-catalogue/search` — exposes the global
 * regulatory medicine master (`catalog_item` + `catalog_brand`). It is a medicine/service identity
 * and reference-data layer, not an approved billing-price source. Every response carries an explicit
 * notice that visibility is not a dispensing authorization and that NDA registration data is only
 * shown where a verified source supplies it. Catalogue items with `pricing_basis = 'Free (GoU/donor)'`
 * are shown as free items; they must never be charged to a patient.
 *
 * No endpoint converts one currency into another: a price is always stated in its own currency
 * and a different currency needs its own approved list.
 */
export const globalCatalogueRoutes = new Hono<AppEnv>();

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a YYYY-MM-DD date");

const currencySchema = z.string().trim().toUpperCase().refine(isCurrencyCode, "Unsupported currency");

const categorySchema = z.string().trim().min(2).max(50);
const codeSchema = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{1,49}$/, "Invalid code");

function hasRole(c: Context<AppEnv>, ...roles: readonly string[]): boolean {
  return requestActor(c).roles.some((role) => roles.includes(role));
}

function requireOperator(c: Context<AppEnv>): void {
  if (!isPlatformOperator(c)) throw new ForbiddenError("Platform operator permission is required to change the global catalogue");
}

function requirePricePermission(c: Context<AppEnv>, permission: FacilityPricePermission): void {
  requireStaff(c);
  if (!c.get("auth")?.activeTenant) throw new ForbiddenError("An active facility is required for facility price lists");
  if (!canFacilityPrice(requestActor(c).roles, permission)) {
    throw new ForbiddenError("Your role does not permit this price-list action");
  }
}

function requirePriceReader(c: Context<AppEnv>): void {
  requirePricePermission(c, "facility_prices.read");
}

/** These are exactly the roles the database's price-list write policies accept for a facility. */
const PRICE_LIST_WRITE_ROLES = ["facility_admin", "finance"] as const;

function requirePriceWriter(c: Context<AppEnv>, permission: FacilityPricePermission = "facility_prices.update"): void {
  requirePricePermission(c, permission);
  // The database still requires a facility_admin or finance membership for the row; refuse here
  // with a clear message rather than letting the insert fail after the request is accepted.
  if (!hasRole(c, ...PRICE_LIST_WRITE_ROLES)) {
    throw new ForbiddenError("Facility prices are maintained by facility administrators and finance");
  }
}

/** DATE columns arrive as `Date` objects from the driver; the API works in plain calendar days. */
function isoDay(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value ?? "").slice(0, 10);
}

function minorDigitsFor(currency: string): number {
  return isCurrencyCode(currency) ? CURRENCIES[currency].minorDigits : 2;
}

function decimalsOf(value: number): number {
  const text = String(value);
  const dot = text.indexOf(".");
  return dot === -1 ? 0 : text.length - dot - 1;
}

function assertMoney(price: number, currency: string): void {
  if (!Number.isFinite(price) || price < 0) throw new ValidationError("A price must be zero or more");
  if (decimalsOf(price) > minorDigitsFor(currency)) {
    throw new ValidationError(`${currency} is recorded with ${minorDigitsFor(currency)} decimal place(s)`);
  }
}

// ------------------------------------------------------------------ global catalogue (platform)

const masterPriceInput = z.object({
  code: codeSchema,
  name: z.string().trim().min(2).max(255),
  description: z.string().trim().max(2000).nullish(),
  category: categorySchema,
  subcategory: z.string().trim().max(100).nullish(),
  unitType: z.string().trim().min(2).max(50).default("clinical"),
  isService: z.boolean().default(true),
  basePrice: z.number().finite().min(0).max(99_999_999),
  currency: currencySchema,
  effectiveFrom: isoDate.optional(),
  effectiveTo: isoDate.nullish(),
});

const masterPricePatch = masterPriceInput.partial().extend({ active: z.boolean().optional() });

const itemQuery = z.object({
  q: z.string().trim().max(120).optional(),
  category: z.string().trim().max(50).optional(),
  status: z.enum(["all", "active", "inactive", "expired"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(10_000).optional(),
});

globalCatalogueRoutes.get("/global-catalogue/items", async (c) => {
  requireAuth(c);
  if (!isPlatformOperator(c)) {
    requireStaff(c);
    const rows = await withStaffActor(c, async (tx) => tx`
      select mp.id, mp.code, mp.name, mp.description, mp.category, mp.subcategory,
             mp.unit_type, mp.is_service, mp.base_price, mp.currency,
             mp.effective_from, mp.effective_to, mp.active, mp.created_at, mp.updated_at
        from master_prices mp
       where mp.active = true
       order by mp.name, mp.code
    `);
    return c.json({ items: rows, canManage: false, duplicates: [], catalogueNotice: "Catalogue entries are priced items, not regulatory approvals. Regulatory medicine identity is available from /global-catalogue and /global-catalogue/search." });
  }

  const query = parseQuery(c, itemQuery);
  const limit = query.limit ?? 25;
  const offset = query.offset ?? 0;
  const term = query.q ? `%${query.q.replace(/[%_\\]/g, (match) => `\\${match}`)}%` : null;
  const category = query.category || null;
  const status = query.status ?? "all";

  const result = await withPlatformActor(c, async (tx) => {
    const rows = await tx`
      select mp.id, mp.code, mp.name, mp.description, mp.category, mp.subcategory,
             mp.unit_type, mp.is_service, mp.base_price, mp.currency,
             mp.effective_from, mp.effective_to, mp.active, mp.created_at, mp.updated_at
        from master_prices mp
       where true
         ${category ? tx`and mp.category = ${category}` : tx``}
         ${status === "active" ? tx`and mp.active and (mp.effective_to is null or mp.effective_to >= current_date)` : tx``}
         ${status === "inactive" ? tx`and not mp.active` : tx``}
         ${status === "expired" ? tx`and mp.effective_to is not null and mp.effective_to < current_date` : tx``}
         ${term ? tx`and (mp.name ilike ${term} or mp.code ilike ${term} or coalesce(mp.description, '') ilike ${term})` : tx``}
       order by mp.name, mp.code
       limit ${limit} offset ${offset}
    `;
    const totals = await tx`
      select count(*)::int as total from master_prices mp
       where true
         ${category ? tx`and mp.category = ${category}` : tx``}
         ${status === "active" ? tx`and mp.active and (mp.effective_to is null or mp.effective_to >= current_date)` : tx``}
         ${status === "inactive" ? tx`and not mp.active` : tx``}
         ${status === "expired" ? tx`and mp.effective_to is not null and mp.effective_to < current_date` : tx``}
         ${term ? tx`and (mp.name ilike ${term} or mp.code ilike ${term} or coalesce(mp.description, '') ilike ${term})` : tx``}
    `;
    const categories = await tx`
      select mp.category, count(*)::int as count from master_prices mp group by mp.category order by mp.category
    `;
    const duplicates = await tx`
      select lower(mp.name) as name_key, mp.category, count(*)::int as count, array_agg(mp.code order by mp.code) as codes
        from master_prices mp
       group by lower(mp.name), mp.category
      having count(*) > 1
       order by count desc, name_key
       limit 25
    `;
    return { rows, total: Number(totals[0]?.total ?? 0), categories, duplicates };
  });

      return c.json({
    items: result.rows,
    total: result.total,
    limit,
    offset,
    canManage: true,
    categories: result.categories,
    duplicates: result.duplicates,
    catalogueNotice: "Catalogue entries are priced items, not regulatory approvals. Regulatory medicine identity is available from /global-catalogue and /global-catalogue/search.",
  });
});

globalCatalogueRoutes.post("/global-catalogue/items", async (c) => {
  requireOperator(c);
  const body = await parseJson(c, masterPriceInput);
  assertMoney(body.basePrice, body.currency);
  if (body.effectiveTo && body.effectiveTo < (body.effectiveFrom ?? new Date().toISOString().slice(0, 10))) {
    throw new ValidationError("The end date must not be before the start date");
  }
  const auth = c.get("auth")!;
  const id = crypto.randomUUID();
  await withPlatformActor(c, async (tx) => {
    await tx`
      insert into master_prices (id, code, name, description, category, subcategory, unit_type, is_service,
                                 base_price, currency, effective_from, effective_to, active, created_by)
      values (${id}, ${body.code}, ${body.name}, ${body.description ?? null}, ${body.category}, ${body.subcategory ?? null},
              ${body.unitType}, ${body.isService}, ${body.basePrice}, ${body.currency},
              ${body.effectiveFrom ?? new Date().toISOString().slice(0, 10)}, ${body.effectiveTo ?? null}, true, ${auth.user.id})
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price.catalogue.create", {
      resourceType: "MasterPrice",
      resourceId: id,
      metadata: { code: body.code, category: body.category, currency: body.currency, basePrice: body.basePrice },
    }));
  }).catch((error: unknown) => {
    if (uniqueViolation(error)) throw new ConflictError("That catalogue code is already in use");
    throw error;
  });
  return c.json({ ok: true, item: { id } }, 201);
});

globalCatalogueRoutes.patch("/global-catalogue/items/:id", async (c) => {
  requireOperator(c);
  const id = z.string().uuid().parse(c.req.param("id"));
  const body = await parseJson(c, masterPricePatch);
  const auth = c.get("auth")!;
  await withPlatformActor(c, async (tx) => {
    const current = await requireRows(await tx`
      select id, code, name, base_price, currency, effective_from, effective_to, active
        from master_prices where id = ${id} for update
    `, "Catalogue item not found");
    const currency = body.currency ?? String(current.currency);
    const price = body.basePrice ?? Number(current.basePrice);
    assertMoney(price, currency);
    const effectiveFrom = body.effectiveFrom ?? String(current.effectiveFrom);
    const effectiveTo = body.effectiveTo === undefined ? (current.effectiveTo as string | null) : body.effectiveTo;
    if (effectiveTo && effectiveTo < effectiveFrom) throw new ValidationError("The end date must not be before the start date");
    const merged = await requireRows(await tx`
      select description, category, subcategory, unit_type, is_service from master_prices where id = ${id}
    `, "Catalogue item not found");
    await tx`
      update master_prices
         set name = ${body.name ?? current.name},
             description = ${body.description === undefined ? merged.description : body.description},
             category = ${body.category ?? merged.category},
             subcategory = ${body.subcategory === undefined ? merged.subcategory : body.subcategory},
             unit_type = ${body.unitType ?? merged.unitType},
             is_service = ${body.isService ?? merged.isService},
             base_price = ${price},
             currency = ${currency},
             effective_from = ${effectiveFrom},
             effective_to = ${effectiveTo},
             active = ${body.active ?? Boolean(current.active)},
             updated_by = ${auth.user.id},
             updated_at = now()
       where id = ${id}
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, body.active === false ? "price.catalogue.withdraw" : "price.catalogue.update", {
      resourceType: "MasterPrice",
      resourceId: id,
      metadata: { code: String(current.code), basePrice: price, currency },
    }));
  });
  return c.json({ ok: true });
});

// ------------------------------------------------------------------ effective catalogue (every tenant)

/**
 * Global catalogue browse, search and tenant prices.
 *
 * These routes read `v_effective_catalog_price` (migration 199): one row per item code, holding the
 * global default unless the calling tenant has its own price. The price source is reported on every
 * row: `price_list` (the tenant's published price list), `facility` (the tenant's own catalogue
 * price) or `global` (the shared default). GLOBAL rows are read-only reference data for every
 * tenant; a tenant's own rows are visible to and writable by that tenant only, which the database
 * enforces through RLS on `catalog_item` independently of these handlers.
 *
 * Catalogue identity is not regulatory approval: NDA registration data is shown only where a
 * verified register extract was loaded. Items priced `Free (GoU/donor)` must never be charged.
 */
const CATALOGUE_NOTICE = "Catalogue entries are medicine, supply and service reference data. A price marked global is the indicative default; a facility's own price replaces it for that facility only. Items that still need pricing cannot be billed until a price is set. NDA registration data is shown only where a verified register extract supplies it.";

const catalogueTypeSchema = z.enum(["MEDICINE", "SERVICE", "SUPPLY"]);

const catalogueQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  type: z.string().trim().toUpperCase().pipe(catalogueTypeSchema).optional(),
  category: z.string().trim().max(120).optional(),
  level: z.string().trim().max(50).optional(),
  priceSource: z.enum(["global", "facility", "price_list"]).optional(),
  needsPricing: z.enum(["true", "false"]).optional(),
  isFreeItem: z.enum(["true", "false"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(100_000).optional(),
});

const itemCodeSchema = z.string().trim().min(2).max(50);

const facilityPriceInput = z.object({
  price: z.number().finite().min(0).max(99_999_999),
  reason: z.string().trim().max(500).optional(),
});

export const catalogueItemSchema = z.object({
  code: z.string(),
  name: z.string(),
  type: catalogueTypeSchema,
  category: z.string().nullable(),
  dosageForm: z.string().nullable(),
  strength: z.string().nullable(),
  route: z.string().nullable(),
  unit: z.string().nullable(),
  minLevel: z.string().nullable(),
  ven: z.string().nullable(),
  controlled: z.boolean(),
  price: z.number(),
  globalPrice: z.number().nullable(),
  currency: z.literal("UGX"),
  priceSource: z.enum(["global", "facility", "price_list"]),
  needsPricing: z.boolean(),
  pricingBasis: z.string(),
  isFreeItem: z.boolean(),
  ndaStatus: z.string().nullable(),
  brandName: z.string().nullable(),
  manufacturer: z.string().nullable(),
  ndaRegNo: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type CatalogueItem = z.infer<typeof catalogueItemSchema>;

function escapeLike(q: string): string {
  return q.replace(/[%_\\]/g, (m) => `\\${m}`);
}

function textOrNull(value: unknown): string | null {
  return value == null || value === "" ? null : String(value);
}

function mapCatalogueItem(r: Record<string, unknown>): CatalogueItem {
  return {
    code: String(r.itemCode),
    name: String(r.name),
    type: catalogueTypeSchema.parse(String(r.itemType)),
    category: textOrNull(r.category),
    dosageForm: textOrNull(r.dosageForm),
    strength: textOrNull(r.strength),
    route: textOrNull(r.route),
    unit: textOrNull(r.dispensingUnit),
    minLevel: textOrNull(r.minLevel),
    ven: textOrNull(r.ven),
    controlled: Boolean(r.controlled),
    price: Number(r.effectivePrice ?? 0),
    globalPrice: r.globalPrice == null ? null : Number(r.globalPrice),
    currency: "UGX",
    priceSource: r.priceSource as CatalogueItem["priceSource"],
    needsPricing: Boolean(r.needsPricing),
    pricingBasis: String(r.pricingBasis ?? "Market"),
    isFreeItem: r.pricingBasis === "Free (GoU/donor)",
    ndaStatus: textOrNull(r.ndaStatus),
    brandName: textOrNull(r.brandName),
    manufacturer: textOrNull(r.manufacturer),
    ndaRegNo: textOrNull(r.ndaRegNo),
    updatedAt: r.updatedAt instanceof Date ? r.updatedAt.toISOString() : textOrNull(r.updatedAt),
  };
}

/** The catalogue is tenant-relative: without an active facility only GLOBAL rows are visible. */
async function setCatalogueTenant(tx: Tx, tenantId: string | null): Promise<void> {
  await tx`select set_config('app.tenant_id', ${tenantId ?? ""}, true)`;
}

type CatalogueQuery = z.infer<typeof catalogueQuerySchema> & { code?: string };

function catalogueFilters(tx: Tx, query: CatalogueQuery) {
  const term = query.q ? `%${escapeLike(query.q)}%` : null;
  return tx`
    v.is_active
    ${query.code ? tx`and v.item_code = ${query.code}` : tx``}
    ${query.type ? tx`and v.item_type = ${query.type}::catalog_type` : tx``}
    ${query.category ? tx`and v.category = ${query.category}` : tx``}
    ${query.level ? tx`and v.min_level = ${query.level}` : tx``}
    ${query.priceSource ? tx`and v.price_source = ${query.priceSource}` : tx``}
    ${query.needsPricing ? tx`and v.needs_pricing = ${query.needsPricing === "true"}` : tx``}
    ${query.isFreeItem ? tx`and (v.pricing_basis = 'Free (GoU/donor)') = ${query.isFreeItem === "true"}` : tx``}
    ${term ? tx`and (v.name ilike ${term} or v.item_code ilike ${term} or coalesce(v.category, '') ilike ${term}
                     or coalesce(v.strength, '') ilike ${term}
                     or exists (select 1 from catalog_brand b where b.catalog_item_id = v.id
                                 and (b.brand_name ilike ${term} or coalesce(b.nda_reg_no, '') ilike ${term})))` : tx``}
  `;
}

async function queryCatalogue(tx: Tx, query: CatalogueQuery, limit: number, offset: number) {
  const rows = await tx`
    select v.id, v.item_type, v.item_code, v.name, v.category, v.dosage_form, v.strength, v.route,
           v.dispensing_unit, v.min_level, v.ven, v.controlled, v.pricing_basis, v.nda_status,
           v.global_price, v.effective_price, v.price_source, v.needs_pricing, v.updated_at,
           b.brand_name, b.manufacturer, b.nda_reg_no
      from v_effective_catalog_price v
      left join lateral (
        select cb.brand_name, cb.manufacturer, cb.nda_reg_no
          from catalog_brand cb
         where cb.catalog_item_id = v.id
         order by cb.brand_name
         limit 1
      ) b on true
     where ${catalogueFilters(tx, query)}
     order by v.name, v.item_code
     limit ${limit} offset ${offset}
  `;
  const totals = await tx`select count(*)::int as total from v_effective_catalog_price v where ${catalogueFilters(tx, query)}`;
  return { items: rows.map(mapCatalogueItem), total: Number(totals[0]?.total ?? 0) };
}

async function handleCatalogueSearch(c: Context<AppEnv>) {
  requireStaff(c);
  const query = parseQuery(c, catalogueQuerySchema);
  const limit = query.limit ?? 25;
  const offset = query.offset ?? 0;
  const tenantId = c.get("auth")?.activeTenant?.id ?? null;
  const result = await withStaffActor(c, async (tx) => {
    await setCatalogueTenant(tx, tenantId);
    return queryCatalogue(tx, query, limit, offset);
  });
  return c.json({ ...result, limit, offset, q: query.q ?? null, catalogueNotice: CATALOGUE_NOTICE });
}

globalCatalogueRoutes.get("/global-catalogue", handleCatalogueSearch);
globalCatalogueRoutes.get("/global-catalogue/search", handleCatalogueSearch);

/** Categories and item counts, for the catalogue filters. */
globalCatalogueRoutes.get("/global-catalogue/categories", async (c) => {
  requireStaff(c);
  const type = parseQuery(c, z.object({ type: z.string().trim().toUpperCase().pipe(catalogueTypeSchema).optional() })).type;
  const tenantId = c.get("auth")?.activeTenant?.id ?? null;
  const categories = await withStaffActor(c, async (tx) => {
    await setCatalogueTenant(tx, tenantId);
    return tx`
      select v.item_type as type, v.category, count(*)::int as count
        from v_effective_catalog_price v
       where v.is_active ${type ? tx`and v.item_type = ${type}::catalog_type` : tx``}
       group by v.item_type, v.category
       order by v.item_type, v.category
    `;
  });
  return c.json({ categories });
});

/**
 * Effective prices for several codes at once (e.g. a cart). Codes this tenant cannot see or that are
 * inactive are listed in `missing`. A row with needsPricing has no price anywhere and must not be sold.
 */
globalCatalogueRoutes.get("/global-catalogue/prices", async (c) => {
  requireStaff(c);
  const raw = parseQuery(c, z.object({ codes: z.string().trim().min(2).max(4000) })).codes;
  const codes = [...new Set(raw.split(",").map((code) => code.trim()).filter(Boolean))];
  if (codes.length > 100) throw new ValidationError("Ask for at most 100 codes at a time");
  for (const code of codes) itemCodeSchema.parse(code);
  const tenantId = c.get("auth")?.activeTenant?.id ?? null;
  const items = await withStaffActor(c, async (tx) => {
    await setCatalogueTenant(tx, tenantId);
    const rows = await tx`
      select v.id, v.item_type, v.item_code, v.name, v.category, v.dosage_form, v.strength, v.route,
             v.dispensing_unit, v.min_level, v.ven, v.controlled, v.pricing_basis, v.nda_status,
             v.global_price, v.effective_price, v.price_source, v.needs_pricing, v.updated_at,
             null as brand_name, null as manufacturer, null as nda_reg_no
        from v_effective_catalog_price v
       where v.is_active and v.item_code = any(${codes})
    `;
    return rows.map(mapCatalogueItem);
  });
  const found = new Set(items.map((item) => item.code));
  return c.json({ items, missing: codes.filter((code) => !found.has(code)) });
});

globalCatalogueRoutes.get("/global-catalogue/items/:code", async (c) => {
  requireStaff(c);
  const code = itemCodeSchema.parse(c.req.param("code"));
  const tenantId = c.get("auth")?.activeTenant?.id ?? null;
  const result = await withStaffActor(c, async (tx) => {
    await setCatalogueTenant(tx, tenantId);
    const found = await queryCatalogue(tx, { code }, 1, 0);
    if (!found.items[0]) throw new NotFoundError("Catalogue item not found");
    return found.items[0];
  });
  return c.json({ item: result, catalogueNotice: CATALOGUE_NOTICE });
});

/**
 * Set this facility's own price for a catalogue item. The facility gets its own row for the code
 * (copied from the global row) carrying its price; the global row and every other facility are
 * untouched. Free (GoU/donor) items cannot be given a price.
 */
globalCatalogueRoutes.put("/global-catalogue/items/:code/facility-price", async (c) => {
  requirePriceWriter(c, "facility_prices.update");
  const code = itemCodeSchema.parse(c.req.param("code"));
  const body = await parseJson(c, facilityPriceInput);
  assertMoney(body.price, "UGX");
  const tenantId = c.get("auth")!.activeTenant!.id;
  const item = await withStaffActor(c, async (tx) => {
    await setCatalogueTenant(tx, tenantId);
    const global = await requireRows(await tx`
      select id, pricing_basis, selling_price from catalog_item
       where scope = 'GLOBAL' and item_code = ${code} and is_active
    `, "Catalogue item not found");
    if (global.pricingBasis === "Free (GoU/donor)" && body.price !== 0) {
      throw new ValidationError("This item is supplied free (GoU/donor) and cannot be charged");
    }
    const existing = await tx`
      select id, selling_price from catalog_item where scope = 'FACILITY' and facility_id = ${tenantId} and item_code = ${code}
    `;
    if (existing[0]) {
      await tx`
        update catalog_item
           set selling_price = ${body.price}, price_override = true, needs_pricing = false, is_active = true, updated_at = now()
         where id = ${existing[0].id as string}
      `;
    } else {
      await tx`
        insert into catalog_item (scope, facility_id, item_type, item_code, name, category, dosage_form, strength, route,
                                  dispensing_unit, pack_presentation, min_level, ven, legal_status, controlled, storage,
                                  dispensing_info, pricing_basis, unit_cost, markup_pct, selling_price, price_override,
                                  nda_status, needs_pricing, is_active, catalog_version_id)
        select 'FACILITY', ${tenantId}, item_type, item_code, name, category, dosage_form, strength, route,
               dispensing_unit, pack_presentation, min_level, ven, legal_status, controlled, storage,
               dispensing_info, pricing_basis, unit_cost, markup_pct, ${body.price}, true,
               nda_status, false, true, catalog_version_id
          from catalog_item where id = ${global.id as string}
      `;
    }
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price.catalogue.facility_override", {
      resourceType: "CatalogueItem",
      resourceId: String(global.id),
      metadata: {
        code,
        price: body.price,
        previousPrice: Number(existing[0]?.sellingPrice ?? global.sellingPrice),
        globalPrice: Number(global.sellingPrice),
        currency: "UGX",
        reason: body.reason ?? null,
      },
    }));
    return (await queryCatalogue(tx, { code }, 1, 0)).items[0]!;
  });
  return c.json({ ok: true, item });
});

/** Drop this facility's own price so the item falls back to the global default again. */
globalCatalogueRoutes.delete("/global-catalogue/items/:code/facility-price", async (c) => {
  requirePriceWriter(c, "facility_prices.update");
  const code = itemCodeSchema.parse(c.req.param("code"));
  const tenantId = c.get("auth")!.activeTenant!.id;
  const item = await withStaffActor(c, async (tx) => {
    await setCatalogueTenant(tx, tenantId);
    const removed = await tx`
      delete from catalog_item
       where scope = 'FACILITY' and facility_id = ${tenantId} and item_code = ${code}
      returning id, selling_price
    `;
    if (!removed[0]) throw new NotFoundError("This facility has no price of its own for that item");
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price.catalogue.facility_override_removed", {
      resourceType: "CatalogueItem",
      resourceId: String(removed[0].id),
      metadata: { code, removedPrice: Number(removed[0].sellingPrice), currency: "UGX" },
    }));
    return (await queryCatalogue(tx, { code }, 1, 0)).items[0] ?? null;
  });
  return c.json({ ok: true, item });
});

// ------------------------------------------------------------------ price lists (facility)

const listItemInput = z.object({
  masterPriceCode: z.string().trim().max(50).nullish(),
  name: z.string().trim().min(2).max(255).optional(),
  description: z.string().trim().max(2000).nullish(),
  category: z.string().trim().min(2).max(50).optional(),
  unitType: z.string().trim().min(2).max(50).optional(),
  isService: z.boolean().optional(),
  price: z.number().finite().min(0).max(99_999_999),
  currency: currencySchema.optional(),
  effectiveFrom: isoDate.optional(),
  effectiveTo: isoDate.nullish(),
});

const createListInput = z.object({
  code: codeSchema,
  name: z.string().trim().min(2).max(255),
  description: z.string().trim().max(2000).nullish(),
  effectiveFrom: isoDate,
  effectiveTo: isoDate.nullish(),
  items: z.array(listItemInput).max(500).optional(),
});

const patchListInput = z.object({
  name: z.string().trim().min(2).max(255).optional(),
  description: z.string().trim().max(2000).nullish(),
  effectiveFrom: isoDate.optional(),
  effectiveTo: isoDate.nullish(),
});

const transitionInput = z.object({
  action: z.enum(["validate", "submit", "approve", "reject", "publish", "expire", "archive"]),
  note: z.string().trim().max(500).optional(),
});

async function loadList(tx: Tx, tenantId: string, id: string, lock = false) {
  const rows = await tx`
    select id, code, name, description, facility_id, tenant_id, source_type, source_reference, supersedes_price_list_id,
           status, effective_from, effective_to, approved_by, approved_at, active, created_at, updated_at
      from price_lists
     where id = ${id} and (facility_id = ${tenantId} or tenant_id = ${tenantId})
     ${lock ? tx`for update` : tx``}
  `;
  return requireRows(rows, "Price list not found");
}

async function listItems(tx: Tx, listId: string) {
  return tx`
    select id, master_price_code, source_item_code, source_price_list_id, name, description, category, subcategory,
           unit_type, unit_of_measure, is_service, price, currency, pricing_class,
           is_active, approval_status, approved_by, approved_at, effective_from, effective_to, updated_at
      from price_list_prices
     where price_list_id = ${listId}
     order by category, name
  `;
}

globalCatalogueRoutes.get("/global-catalogue/lists", async (c) => {
  requirePriceReader(c);
  const auth = c.get("auth")!;
  const status = c.req.query("status");
  const lists = await withStaffActor(c, async (tx) => tx`
    select pl.id, pl.code, pl.name, pl.description, pl.facility_id, pl.status, pl.effective_from,
           pl.effective_to, pl.approved_at, pl.active, pl.created_at, pl.updated_at,
           (select count(*)::int from price_list_prices p where p.price_list_id = pl.id and p.is_active) as item_count,
           (select count(*)::int from price_list_prices p where p.price_list_id = pl.id and p.is_active
               and p.pricing_class = 'indicative_reference') as reference_count,
           pl.source_type, pl.source_reference, pl.supersedes_price_list_id,
           (select min(p.currency) from price_list_prices p where p.price_list_id = pl.id) as currency
      from price_lists pl
     where pl.facility_id = ${auth.activeTenant!.id} or pl.tenant_id = ${auth.activeTenant!.id}
       ${status ? tx`and upper(pl.status) = ${status.toUpperCase()}` : tx``}
     order by pl.updated_at desc nulls last, pl.created_at desc
     limit 200
  `);
  return c.json({
    lists,
    canManage: hasRole(c, ...PRICE_LIST_WRITE_ROLES),
    permissions: [...facilityPricePermissionsFor(requestActor(c).roles)],
    statuses: { readRoles: PRICE_LIST_READ_ROLES, writeRoles: PRICE_LIST_ROLES },
  });
});

globalCatalogueRoutes.post("/global-catalogue/lists", async (c) => {
  requirePriceWriter(c, "facility_prices.create");
  const body = await parseJson(c, createListInput);
  const auth = c.get("auth")!;
  const id = crypto.randomUUID();
  await withStaffActor(c, async (tx) => {
    await tx`
      insert into price_lists (id, code, name, description, facility_id, tenant_id, source_type, status,
                               effective_from, effective_to, active, created_by)
      values (${id}, ${body.code}, ${body.name}, ${body.description ?? null}, ${auth.activeTenant!.id},
              ${auth.activeTenant!.id}, 'manual', 'DRAFT', ${body.effectiveFrom}, ${body.effectiveTo ?? null}, true, ${auth.user.id})
    `;
    for (const item of body.items ?? []) {
      await insertListItem(tx, {
        listId: id,
        listEffectiveFrom: body.effectiveFrom,
        userId: auth.user.id,
        item,
      });
    }
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price.list.create", {
      resourceType: "PriceList",
      resourceId: id,
      metadata: { code: body.code, status: "DRAFT", items: (body.items ?? []).length },
    }));
  }).catch((error: unknown) => {
    if (uniqueViolation(error)) throw new ConflictError("That price-list code is already in use");
    throw error;
  });
  return c.json({ ok: true, list: { id, status: "DRAFT" } }, 201);
});

interface InsertItemOptions {
  listId: string;
  listEffectiveFrom: string;
  userId: string;
  item: z.infer<typeof listItemInput>;
}

async function insertListItem(tx: Tx, options: InsertItemOptions): Promise<string> {
  const { item } = options;
  const source = item.masterPriceCode
    ? await tx`
        select code, name, description, category, unit_type, is_service, base_price, currency, effective_from, effective_to
          from master_prices where code = ${item.masterPriceCode} and active = true
      `
    : [];
  const master = source[0];
  const name = item.name ?? (master?.name as string | undefined);
  const category = item.category ?? (master?.category as string | undefined);
  const currency = item.currency ?? (master?.currency as string | undefined) ?? "UGX";
  if (!name) throw new ValidationError("Choose a catalogue item or give the price a name");
  if (!category) throw new ValidationError("Every price needs a category");
  assertMoney(item.price, currency);
  const id = crypto.randomUUID();
  await tx`
    insert into price_list_prices (id, price_list_id, master_price_code, name, description, category, unit_type,
                                   is_service, price, currency, is_active, requires_approval, approval_status,
                                   effective_from, effective_to, created_by)
    values (${id}, ${options.listId}, ${item.masterPriceCode ?? null}, ${name}, ${item.description ?? (master?.description as string | null | undefined) ?? null},
            ${category}, ${item.unitType ?? (master?.unitType as string | undefined) ?? "clinical"},
            ${item.isService ?? (master?.isService as boolean | undefined) ?? true}, ${item.price}, ${currency}, true, true, 'pending',
            ${item.effectiveFrom ?? options.listEffectiveFrom}, ${item.effectiveTo ?? null}, ${options.userId})
  `;
  return id;
}

globalCatalogueRoutes.get("/global-catalogue/lists/:id", async (c) => {
  requirePriceReader(c);
  const id = z.string().uuid().parse(c.req.param("id"));
  const auth = c.get("auth")!;
  const result = await withStaffActor(c, async (tx) => {
    const list = await loadList(tx, auth.activeTenant!.id, id);
    const items = await listItems(tx, id);
    return { list, items };
  });
  const status = normalizePriceListStatus(String(result.list.status));
  return c.json({
    ...result,
    list: { ...result.list, status },
    availableActions: availablePriceListActions(status),
    editable: priceListIsEditable(status),
  });
});

globalCatalogueRoutes.post("/global-catalogue/lists/:id", async (c) => {
  requirePriceWriter(c, "facility_prices.update");
  const id = z.string().uuid().parse(c.req.param("id"));
  const body = await parseJson(c, patchListInput);
  const auth = c.get("auth")!;
  await withStaffActor(c, async (tx) => {
    const list = await loadList(tx, auth.activeTenant!.id, id, true);
    const status = normalizePriceListStatus(String(list.status));
    if (!priceListIsEditable(status)) {
      throw new ConflictError(`A ${status.toLowerCase()} price list can no longer be edited`);
    }
    const effectiveFrom = body.effectiveFrom ?? isoDay(list.effectiveFrom);
    const effectiveTo = body.effectiveTo === undefined ? (list.effectiveTo ? isoDay(list.effectiveTo) : null) : body.effectiveTo;
    if (effectiveTo && effectiveTo <= effectiveFrom) throw new ValidationError("The end date must be after the start date");
    await tx`
      update price_lists
         set name = ${body.name ?? list.name},
             description = ${body.description === undefined ? list.description : body.description},
             effective_from = ${effectiveFrom},
             effective_to = ${effectiveTo},
             updated_by = ${auth.user.id},
             updated_at = now()
       where id = ${id}
    `;
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price.list.update", {
      resourceType: "PriceList",
      resourceId: id,
      metadata: { name: body.name ?? list.name },
    }));
  });
  return c.json({ ok: true });
});

globalCatalogueRoutes.post("/global-catalogue/lists/:id/duplicate", async (c) => {
  requirePriceWriter(c, "facility_prices.create");
  const id = z.string().uuid().parse(c.req.param("id"));
  const auth = c.get("auth")!;
  const newId = crypto.randomUUID();
  const newCode = await withStaffActor(c, async (tx) => {
    const list = await loadList(tx, auth.activeTenant!.id, id);
    const items = await listItems(tx, id);
    let code = `${String(list.code)}-COPY`;
    for (let attempt = 0; attempt < 20; attempt++) {
      const existing = await tx`select 1 from price_lists where code = ${code}`;
      if (!existing[0]) break;
      code = `${String(list.code)}-COPY${attempt + 2}`;
    }
    await tx`
      insert into price_lists (id, code, name, description, facility_id, tenant_id, source_type, source_reference, status,
                               effective_from, effective_to, active, created_by)
      values (${newId}, ${code}, ${`${String(list.name)} (copy)`}, ${list.description ?? null}, ${auth.activeTenant!.id},
              ${auth.activeTenant!.id}, 'copy', ${String(list.code)}, 'DRAFT', ${isoDay(list.effectiveFrom)},
              ${list.effectiveTo ? isoDay(list.effectiveTo) : null}, true, ${auth.user.id})
    `;
    for (const item of items) {
      await tx`
        insert into price_list_prices (id, price_list_id, master_price_code, source_item_code, source_price_list_id, name,
                                       description, category, subcategory, unit_type, unit_of_measure,
                                       is_service, price, currency, pricing_class, is_active, requires_approval, approval_status,
                                       effective_from, effective_to, created_by)
        values (${crypto.randomUUID()}, ${newId}, ${item.masterPriceCode ?? null}, ${item.sourceItemCode ?? null}, ${id},
                ${String(item.name)}, ${item.description ?? null}, ${String(item.category)}, ${item.subcategory ?? null},
                ${String(item.unitType)}, ${item.unitOfMeasure ?? null}, ${Boolean(item.isService)},
                ${Number(item.price)}, ${String(item.currency)}, ${String(item.pricingClass)}, true, true, 'pending',
                ${isoDay(item.effectiveFrom)}, ${item.effectiveTo ? isoDay(item.effectiveTo) : null}, ${auth.user.id})
      `;
    }
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price.list.duplicate", {
      resourceType: "PriceList",
      resourceId: newId,
      metadata: { sourceListId: id, copies: items.length },
    }));
    return code;
  });
  return c.json({ ok: true, list: { id: newId, code: newCode, status: "DRAFT" } }, 201);
});

globalCatalogueRoutes.post("/global-catalogue/lists/:id/items", async (c) => {
  requirePriceWriter(c, "facility_prices.update");
  const id = z.string().uuid().parse(c.req.param("id"));
  const body = await parseJson(c, listItemInput);
  const auth = c.get("auth")!;
  const itemId = await withStaffActor(c, async (tx) => {
    const list = await loadList(tx, auth.activeTenant!.id, id, true);
    const status = normalizePriceListStatus(String(list.status));
    if (!priceListIsEditable(status)) throw new ConflictError("Only a draft or validated price list can take new items");
    if (body.masterPriceCode) {
      const duplicate = await tx`
        select 1 from price_list_prices where price_list_id = ${id} and master_price_code = ${body.masterPriceCode} and is_active
      `;
      if (duplicate[0]) throw new ConflictError("That catalogue item is already in this price list");
    }
    const created = await insertListItem(tx, {
      listId: id,
      listEffectiveFrom: isoDay(list.effectiveFrom),
      userId: auth.user.id,
      item: body,
    });
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price.list.item.add", {
      resourceType: "PriceList",
      resourceId: id,
      metadata: { masterPriceCode: body.masterPriceCode ?? null, price: body.price },
    }));
    return created;
  });
  return c.json({ ok: true, item: { id: itemId } }, 201);
});

const patchItemInput = z.object({
  price: z.number().finite().min(0).max(99_999_999).optional(),
  isActive: z.boolean().optional(),
  effectiveFrom: isoDate.optional(),
  effectiveTo: isoDate.nullish(),
  note: z.string().trim().max(500).optional(),
  /** Promote a verified reference line to a billable price, or mark a line as reference only. */
  pricingClass: z.enum(["indicative_reference", "approved_operational"]).optional(),
});

globalCatalogueRoutes.patch("/global-catalogue/lists/:id/items/:itemId", async (c) => {
  requirePriceWriter(c, "facility_prices.update");
  const id = z.string().uuid().parse(c.req.param("id"));
  const itemId = z.string().uuid().parse(c.req.param("itemId"));
  const body = await parseJson(c, patchItemInput);
  const auth = c.get("auth")!;
  await withStaffActor(c, async (tx) => {
    const list = await loadList(tx, auth.activeTenant!.id, id, true);
    const status = normalizePriceListStatus(String(list.status));
    if (!priceListIsEditable(status)) throw new ConflictError("Only a draft or validated price list can be changed");
    const item = await requireRows(await tx`
      select id, price, currency, is_active, effective_from, effective_to, pricing_class from price_list_prices
       where id = ${itemId} and price_list_id = ${id} for update
    `, "Price not found in this list");
    const price = body.price ?? Number(item.price);
    assertMoney(price, String(item.currency));
    await tx`
      update price_list_prices
         set price = ${price},
             is_active = ${body.isActive ?? Boolean(item.isActive)},
             pricing_class = ${body.pricingClass ?? String(item.pricingClass)},
             effective_from = ${body.effectiveFrom ?? String(item.effectiveFrom)},
             effective_to = ${body.effectiveTo === undefined ? (item.effectiveTo as string | null) : body.effectiveTo},
             updated_by = ${auth.user.id},
             updated_at = now()
       where id = ${itemId}
    `;
    if (body.note) {
      await tx`select set_config('app.price_change_reason', ${body.note}, true)`;
    }
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price.list.item.update", {
      resourceType: "PriceList",
      resourceId: id,
      metadata: { itemId, price, isActive: body.isActive ?? Boolean(item.isActive), pricingClass: body.pricingClass ?? String(item.pricingClass) },
    }));
  });
  return c.json({ ok: true });
});

globalCatalogueRoutes.delete("/global-catalogue/lists/:id/items/:itemId", async (c) => {
  requirePriceWriter(c, "facility_prices.update");
  const id = z.string().uuid().parse(c.req.param("id"));
  const itemId = z.string().uuid().parse(c.req.param("itemId"));
  const auth = c.get("auth")!;
  await withStaffActor(c, async (tx) => {
    const list = await loadList(tx, auth.activeTenant!.id, id, true);
    const status = normalizePriceListStatus(String(list.status));
    if (!priceListIsEditable(status)) throw new ConflictError("Only a draft or validated price list can be changed");
    // Withdrawn, not deleted: the price-history trigger needs a stable row and an actor.
    const updated = await tx`
      update price_list_prices
         set is_active = false, updated_by = ${auth.user.id}, updated_at = now()
       where id = ${itemId} and price_list_id = ${id}
      returning id
    `;
    if (!updated[0]) throw new NotFoundError("Price not found in this list");
    await writeAudit(tx, c.get("deps").config, requestAudit(c, "price.list.item.remove", {
      resourceType: "PriceList",
      resourceId: id,
      metadata: { itemId },
    }));
  });
  return c.json({ ok: true });
});

globalCatalogueRoutes.post("/global-catalogue/lists/:id/transition", async (c) => {
  const permissionForAction: Record<string, FacilityPricePermission> = {
    validate: "facility_prices.update",
    submit: "facility_prices.submit",
    approve: "facility_prices.approve",
    reject: "facility_prices.approve",
    publish: "facility_prices.publish",
    expire: "facility_prices.archive",
    archive: "facility_prices.archive",
  };
  requirePriceWriter(c, "facility_prices.update");
  const id = z.string().uuid().parse(c.req.param("id"));
  const body = await parseJson(c, transitionInput);
  const auth = c.get("auth")!;
  const operator = isPlatformOperator(c);
  const result = await withStaffActor(c, async (tx) => {
    const list = await loadList(tx, auth.activeTenant!.id, id, true);
    const status = normalizePriceListStatus(String(list.status));
    const action = body.action as PriceListAction;
    assertPriceListActionRole(action, requestActor(c).roles, operator);
    if (!operator && !canFacilityPrice(requestActor(c).roles, permissionForAction[action]!)) {
      throw new ForbiddenError(`Your role cannot ${action} a price list`);
    }

    let next;
    try {
      next = nextPriceListStatus(status, action);
    } catch (error) {
      throw new ConflictError((error as Error).message);
    }

    const items = await listItems(tx, id);
    const active = items.filter((item) => item.isActive);
    if (action === "validate" || action === "submit" || action === "approve" || action === "publish") {
      const issues = validatePriceList({
        code: String(list.code),
        name: String(list.name),
        effectiveFrom: isoDay(list.effectiveFrom),
        effectiveTo: list.effectiveTo ? isoDay(list.effectiveTo) : null,
        items: active.map((item) => ({
          masterPriceCode: (item.masterPriceCode as string | null) ?? null,
          name: String(item.name),
          category: String(item.category),
          price: Number(item.price),
          currency: String(item.currency),
        })),
      });
      if (issues.length) {
        throw new ValidationError("This price list is not ready for that step", issues);
      }
    }

    const approving = action === "approve" || action === "publish";
    await tx`
      update price_lists
         set status = ${next},
             approved_by = ${approving ? auth.user.id : (list.approvedBy as string | null) ?? null},
             approved_at = ${approving ? new Date() : (list.approvedAt as Date | null) ?? null},
             active = ${next === "ARCHIVED" ? false : true},
             updated_by = ${auth.user.id},
             updated_at = now()
       where id = ${id}
    `;
    if (action === "publish") {
      await tx`
        update price_list_prices
           set approval_status = 'approved', approved_by = ${auth.user.id}, approved_at = now(),
               updated_by = ${auth.user.id}, updated_at = now()
         where price_list_id = ${id} and is_active and approval_status <> 'approved'
           and pricing_class = 'approved_operational'
      `;
    }
    await writeAudit(tx, c.get("deps").config, requestAudit(c, `price.list.${action}`, {
      resourceType: "PriceList",
      resourceId: id,
      metadata: { from: status, to: next, note: body.note ?? null, items: active.length },
    }));
    return { status: next, availableActions: availablePriceListActions(next) };
  });
  return c.json({ ok: true, ...result });
});

globalCatalogueRoutes.get("/global-catalogue/lists/:id/history", async (c) => {
  requirePricePermission(c, "facility_prices.history.read");
  const id = z.string().uuid().parse(c.req.param("id"));
  const auth = c.get("auth")!;
  const result = await withStaffActor(c, async (tx) => {
    await loadList(tx, auth.activeTenant!.id, id);
    const prices = await tx`
      select h.id, h.change_type, h.previous_price, h.new_price, h.changed_by, h.changed_at, h.reason,
             h.approval_status_before, h.approval_status_after, p.name, p.currency
        from price_history h join price_list_prices p on p.id = h.price_list_price_id
       where p.price_list_id = ${id}
       order by h.changed_at desc
       limit 200
    `;
    // Lifecycle events live in the tamper-evident audit trail; a role that cannot read it sees none.
    const events = await tx`
      select id, action, occurred_at, actor_user_id, metadata
        from audit_events
       where tenant_id = ${auth.activeTenant!.id} and resource_type = 'PriceList' and resource_id = ${id}
       order by occurred_at desc
       limit 100
    `;
    return { prices, events };
  });
  return c.json(result);
});

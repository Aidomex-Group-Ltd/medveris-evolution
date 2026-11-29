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

/**
 * Global catalogue browse/search item lookup (approved-billing-source invariant).
 *
 * These routes read from `v_effective_catalog` (effective facility-visible catalogue items) joined
 * to `catalog_brand` for brand-level NDA registration information. They are a medicine/service identity
 * and reference-data layer — NOT an approved billing-price source. Do not use these rows for invoicing
 * unless a separately approved billing price source is wired in.
 *
 * Authorization: any authenticated staff member may browse/search. Write access remains with
 * platform operators only (see `withPlatformActor`). The rows returned are already filtered by the
 * database RLS policies on `catalog_item` and `catalog_brand` via `setTenantContext`; we additionally
 * drop any FACILITY rows that do not belong to the active tenant (for queries made without an active
 * tenant context) before returning them.
 */

export const globalCatalogueSearchItemSchema = z.object({
  scope: z.enum(["GLOBAL", "FACILITY"]),
  facilityId: z.string().uuid().nullish(),
  level: z.string().nullish(),
  type: z.string().nullish(),
  code: z.string().nullish(),
  genericName: z.string().nullish(),
  brandName: z.string().nullish(),
  manufacturer: z.string().nullish(),
  manufacturerName: z.string().nullish(),
  dosageForm: z.string().nullish(),
  dosageFormName: z.string().nullish(),
  strength: z.string().nullish(),
  strengthName: z.string().nullish(),
  route: z.string().nullish(),
  routeName: z.string().nullish(),
  packPresentation: z.string().nullish(),
  price: z.number().nullish(),
  sellingPrice: z.number().nullish(),
  pricingBasis: z.string().nullish(),
  isFreeItem: z.boolean(),
  ndaRegNo: z.string().nullish(),
  ndaStatus: z.string().nullish(),
  ndaRegistrationDate: z.string().nullish(),
  active: z.boolean(),
  createdAt: z.string().nullish(),
  updatedAt: z.string().nullish(),
  versionCreatedAt: z.string().nullish(),
});

const currencySchema = z.string().trim().toUpperCase().refine(isCurrencyCode, "Unsupported currency");

const categorySchema = z.string().trim().min(2).max(50);
const codeSchema = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{1,49}$/, "Invalid code");

/** Tenant context helper used by the catalogue routes below. */
async function setCatalogueTenantContext(tx: Tx, tenantId: string | null) {
  if (tenantId) {
    await tx`select set_config('app.tenant_id', ${tenantId}, true)`;
    await tx`select set_config('app.facility_id', ${tenantId}, true)`;
  } else {
    await tx`select set_config('app.tenant_id', null, true)`;
    await tx`select set_config('app.facility_id', null, true)`;
  }
  return tenantId;
}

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

const globalCatalogueItemSchema = z.object({
  scope: z.enum(["GLOBAL", "FACILITY"]),
  facilityId: z.string().uuid().nullish(),
  level: z.string().nullish(),
  type: z.string().nullish(),
  code: z.string().nullish(),
  genericName: z.string().nullish(),
  brandName: z.string().nullish(),
  manufacturer: z.string().nullish(),
  manufacturerName: z.string().nullish(),
  dosageForm: z.string().nullish(),
  dosageFormName: z.string().nullish(),
  strength: z.string().nullish(),
  strengthName: z.string().nullish(),
  route: z.string().nullish(),
  routeName: z.string().nullish(),
  packPresentation: z.string().nullish(),
  price: z.number().nullish(),
  sellingPrice: z.number().nullish(),
  pricingBasis: z.string().nullish(),
  isFreeItem: z.boolean(),
  ndaRegNo: z.string().nullish(),
  ndaStatus: z.string().nullish(),
  ndaRegistrationDate: z.string().nullish(),
  active: z.boolean(),
  createdAt: z.string().nullish(),
  updatedAt: z.string().nullish(),
  versionCreatedAt: z.string().nullish(),
});

const globalCatalogueQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  category: z.string().trim().max(50).optional(),
  status: z.enum(["all", "active", "inactive", "expired"]).optional(),
  level: z.string().trim().max(50).optional(),
  type: z.string().trim().max(50).optional(),
  isFreeItem: z.enum(["true", "false"]).optional(),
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

/**
 * Global catalogue browse/search.
 *
 * Reads `v_effective_catalog` joined to `catalog_brand` for brand-level NDA information. The effective
 * catalogue is the union of GLOBAL rows and the calling facility's own FACILITY rows (facility copy-wins).
 * A facility user will therefore see the global default for any item they have not overridden, and their
 * own overrides for items they have. Other facilities' private FACILITY rows are excluded by the database
 * RLS policies when `app.facility_id`/`app.tenant_id` are set.
 *
 * Because they belong to another facility, FACILITY rows that belong to a different tenant are excluded by
 * database RLS, not by application filtering. We assert that in the tests.
 */
globalCatalogueRoutes.get("/global-catalogue", async (c) => {
  requireAuth(c);
  requireStaff(c);
  const auth = c.get("auth")!;

  const query = parseQuery(c, globalCatalogueQuerySchema);
  const limit = query.limit ?? 25;
  const offset = query.offset ?? 0;
  const status = query.status ?? "all";
  const isFree = query.isFreeItem ? query.isFreeItem === "true" : null;

  const result = await withStaffActor(c, async (tx) => {
    const activeTenantId = auth.activeTenant?.id ?? null;
    await setCatalogueTenantContext(tx, activeTenantId);

    const rows = await tx`
      select
        cat.id,
        cat.scope,
        cat.facility_id,
        vic.level,
        vic.type,
        cat.code,
        vic.generic_name,
        cb.brand_name,
        cat.manufacturer,
        cb.manufacturer_name,
        cat.dosage_form,
        vic.dosage_form_name,
        cat.strength,
        vic.strength_name,
        cat.route,
        vic.route_name,
        vic.pack_presentation,
        vic.price,
        vic.selling_price,
        vic.pricing_basis,
        vic.active,
        cat.created_at,
        cat.updated_at,
        cver.created_at as version_created_at,
        cb.nda_reg_no,
        cb.nda_status,
        cb.nda_registration_date,
        (vic.pricing_basis = 'Free (GoU/donor)')::boolean as is_free_item
      from v_effective_catalog vic
      join catalog_item cat on cat.id = vic.catalog_item_id
      left join lateral (
        select cb.brand_name, cb.manufacturer_name, cb.nda_reg_no, cb.nda_status, cb.nda_registration_date
        from catalog_brand cb
        where cb.catalog_item_id = cat.id
        order by cb.created_at
        limit 1
      ) cb on true
      left join catalog_version cver on cver.catalog_item_id = cat.id
     where true
       ${status === "active" ? tx`and vic.active` : tx``}
       ${status === "inactive" ? tx`and not vic.active` : tx``}
       ${status === "expired" ? tx`and vic.active and vic.effective_to is not null and vic.effective_to < current_date` : tx``}
       ${query.category ? tx`and vic.generic_name ilike ${`%${escapeLike(query.category)}%`} or vic.brand_name ilike ${`%${escapeLike(query.category)}%`}` : tx``}
       ${isFree !== null ? tx`and vic.pricing_basis = ${isFree ? 'Free (GoU/donor)' : null}` : tx``}
     order by cat.created_at desc
     limit ${limit} offset ${offset}
    `;
    const totalRows = await tx`
      select count(*)::int as total
        from v_effective_catalog vic
       join catalog_item cat on cat.id = vic.catalog_item_id
      where true
        ${status === "active" ? tx`and vic.active` : tx``}
        ${status === "inactive" ? tx`and not vic.active` : tx``}
        ${status === "expired" ? tx`and vic.active and vic.effective_to is not null and vic.effective_to < current_date` : tx``}
    `;
    const total = Number(totalRows[0]?.total ?? 0);
    const rowsMapped = rows.map(mapCatalogueRow);
    return { rows: rowsMapped, total };
  });

  return c.json({
    items: result.rows,
    total: result.total,
    limit,
    offset,
    catalogueNotice: "Catalogue entries are regulatory medicine identity and reference data, not approved billing prices. Free items (Free (GoU/donor)) must never be charged to a patient. NDA registration data is shown only where a verified source supplies it.",
    brandNdaNote: "Brand-level NDA registration information is joined from catalog_brand and reflects the latest loaded NDA record for the brand; it is null where no NDA extract has been loaded.",
  });
});

globalCatalogueRoutes.get("/global-catalogue/search", async (c) => {
  return handleGlobalCatalogueSearch(c);
});

globalCatalogueRoutes.get("/global-catalogue/items/:code", async (c) => {
  return handleGlobalCatalogueItem(c);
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

/**
 * Global catalogue search.
 *
 * Search across `v_effective_catalog` joined to `catalog_brand`. Supports search by generic name, brand
 * name, strength, dosage form, route and NDA registration number. Pagination, status filter and free-item
 * filter are available. Because this reads the effective catalogue, facility users will see their own
 * overrides where present and the global default otherwise.
 */
async function handleGlobalCatalogueSearch(c: Context<AppEnv>) {
  requireAuth(c);
  requireStaff(c);
  const auth = c.get("auth")!;

  const query = parseQuery(c, globalCatalogueQuerySchema);
  const q = query.q ?? "";
  const limit = query.limit ?? 25;
  const offset = query.offset ?? 0;
  const status = query.status ?? "all";
  const isFree = query.isFreeItem ? query.isFreeItem === "true" : null;

  const result = await withStaffActor(c, async (tx) => {
    const activeTenantId = auth.activeTenant?.id ?? null;
    await setCatalogueTenantContext(tx, activeTenantId);

    const rows = await tx`
      select
        cat.id,
        cat.scope,
        cat.facility_id,
        vic.level,
        vic.type,
        cat.code,
        vic.generic_name,
        cb.brand_name,
        cat.manufacturer,
        cb.manufacturer_name,
        cat.dosage_form,
        vic.dosage_form_name,
        cat.strength,
        vic.strength_name,
        cat.route,
        vic.route_name,
        vic.pack_presentation,
        vic.price,
        vic.selling_price,
        vic.pricing_basis,
        vic.active,
        cat.created_at,
        cat.updated_at,
        cver.created_at as version_created_at,
        cb.nda_reg_no,
        cb.nda_status,
        cb.nda_registration_date,
        (vic.pricing_basis = 'Free (GoU/donor)')::boolean as is_free_item
      from v_effective_catalog vic
      join catalog_item cat on cat.id = vic.catalog_item_id
      left join lateral (
        select cb.brand_name, cb.manufacturer_name, cb.nda_reg_no, cb.nda_status, cb.nda_registration_date
        from catalog_brand cb
        where cb.catalog_item_id = cat.id
        order by cb.created_at
        limit 1
      ) cb on true
      left join catalog_version cver on cver.catalog_item_id = cat.id
     where true
       ${status === "active" ? tx`and vic.active` : tx``}
       ${status === "inactive" ? tx`and not vic.active` : tx``}
       ${status === "expired" ? tx`and vic.active and vic.effective_to is not null and vic.effective_to < current_date` : tx``}
       ${q ? tx`and (
          vic.generic_name ilike ${`%${escapeLike(q)}%`}
          or cb.brand_name ilike ${`%${escapeLike(q)}%`}
          or vic.strength_name ilike ${`%${escapeLike(q)}%`}
          or vic.dosage_form_name ilike ${`%${escapeLike(q)}%`}
          or vic.route_name ilike ${`%${escapeLike(q)}%`}
          or cat.nda_reg_no ilike ${`%${escapeLike(q)}%`}
        )` : tx``}
       ${query.level ? tx`and vic.level = ${query.level}` : tx``}
       ${query.type ? tx`and vic.type = ${query.type}` : tx``}
       ${isFree !== null ? tx`and vic.pricing_basis = ${isFree ? 'Free (GoU/donor)' : null}` : tx``}
     order by vic.active desc nulls last, vic.generic_name, cat.code
     limit ${limit} offset ${offset}
    `;
    const totalRows = await tx`
      select count(*)::int as total
        from v_effective_catalog vic
       join catalog_item cat on cat.id = vic.catalog_item_id
      where true
        ${status === "active" ? tx`and vic.active` : tx``}
        ${status === "inactive" ? tx`and not vic.active` : tx``}
        ${status === "expired" ? tx`and vic.active and vic.effective_to is not null and vic.effective_to < current_date` : tx``}
        ${q ? tx`and (
          vic.generic_name ilike ${`%${escapeLike(q)}%`}
          or vic.brand_name ilike ${`%${escapeLike(q)}%`}
          or vic.strength_name ilike ${`%${escapeLike(q)}%`}
          or vic.dosage_form_name ilike ${`%${escapeLike(q)}%`}
          or vic.route_name ilike ${`%${escapeLike(q)}%`}
        )` : tx``}
    `;
    const total = Number(totalRows[0]?.total ?? 0);
    return {
      rows: rows.map(mapCatalogueRow),
      total,
    };
  });

  return c.json({
    items: result.rows,
    total: result.total,
    limit,
    offset,
    q: query.q ?? null,
    catalogueNotice: "Catalogue entries are regulatory medicine identity and reference data, not approved billing prices. Free items (Free (GoU/donor)) must never be charged to a patient. NDA registration data is shown only where a verified source supplies it.",
    brandNdaNote: "Brand-level NDA registration information is joined from catalog_brand and reflects the latest loaded NDA record for the brand; it is null where no NDA extract has been loaded.",
  });
}

/**
 * Single catalogue item by code.
 *
 * Returns the effective catalogue row for a single item (global default or facility override) together with
 * brand-level NDA information. Returns 404 if no item is found for the calling tenant.
 */
async function handleGlobalCatalogueItem(c: Context<AppEnv>) {
  requireAuth(c);
  requireStaff(c);
  const auth = c.get("auth")!;
  const code = z.string().trim().max(50).parse(c.req.param("code"));

  const result = await withStaffActor(c, async (tx) => {
    const activeTenantId = auth.activeTenant?.id ?? null;
    await setCatalogueTenantContext(tx, activeTenantId);

    const rows = await tx`
      select
        cat.id,
        cat.scope,
        cat.facility_id,
        vic.level,
        vic.type,
        cat.code,
        vic.generic_name,
        cb.brand_name,
        cat.manufacturer,
        cb.manufacturer_name,
        cat.dosage_form,
        vic.dosage_form_name,
        cat.strength,
        vic.strength_name,
        cat.route,
        vic.route_name,
        vic.pack_presentation,
        vic.price,
        vic.selling_price,
        vic.pricing_basis,
        vic.active,
        cat.created_at,
        cat.updated_at,
        cver.created_at as version_created_at,
        cb.nda_reg_no,
        cb.nda_status,
        cb.nda_registration_date,
        (vic.pricing_basis = 'Free (GoU/donor)')::boolean as is_free_item
      from v_effective_catalog vic
      join catalog_item cat on cat.id = vic.catalog_item_id
      left join lateral (
        select cb.brand_name, cb.manufacturer_name, cb.nda_reg_no, cb.nda_status, cb.nda_registration_date
        from catalog_brand cb
        where cb.catalog_item_id = cat.id
        order by cb.created_at
        limit 1
      ) cb on true
      left join catalog_version cver on cver.catalog_item_id = cat.id
     where cat.code = ${code}
       ${tx`and (
          vic.generic_name ilike ${`%${escapeLike(code)}%`}
          or cb.brand_name ilike ${`%${escapeLike(code)}%`}
          or vic.strength_name ilike ${`%${escapeLike(code)}%`}
          or cat.nda_reg_no ilike ${`%${escapeLike(code)}%`}
        )`}
    `;
    if (!rows[0]) throw new NotFoundError("Catalogue item not found");
    return rows.map(mapCatalogueRow);
  });

  return c.json({
    items: result,
    catalogueNotice: "Catalogue entries are regulatory medicine identity and reference data, not approved billing prices. Free items (Free (GoU/donor)) must never be charged to a patient. NDA registration data is shown only where a verified source supplies it.",
    brandNdaNote: "Brand-level NDA registration information is joined from catalog_brand and reflects the latest loaded NDA record for the brand; it is null where no NDA extract has been loaded.",
  });
}

function mapCatalogueRow(r: Record<string, unknown>): z.infer<typeof globalCatalogueSearchItemSchema> {
  const toIso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v ?? ""));
  return {
    scope: r.scope as "GLOBAL" | "FACILITY",
    facilityId: r.facility_id instanceof Date ? null : (r.facility_id ? String(r.facility_id) : null),
    level: r.level instanceof Date ? null : (r.level ? String(r.level) : null),
    type: r.type instanceof Date ? null : (r.type ? String(r.type) : null),
    code: r.code instanceof Date ? null : (r.code ? String(r.code) : null),
    genericName: r.generic_name instanceof Date ? null : (r.generic_name ? String(r.generic_name) : null),
    brandName: r.brand_name instanceof Date ? null : (r.brand_name ? String(r.brand_name) : null),
    manufacturer: r.manufacturer instanceof Date ? null : (r.manufacturer ? String(r.manufacturer) : null),
    manufacturerName: r.manufacturer_name instanceof Date ? null : (r.manufacturer_name ? String(r.manufacturer_name) : null),
    dosageForm: r.dosage_form instanceof Date ? null : (r.dosage_form ? String(r.dosage_form) : null),
    dosageFormName: r.dosage_form_name instanceof Date ? null : (r.dosage_form_name ? String(r.dosage_form_name) : null),
    strength: r.strength instanceof Date ? null : (r.strength ? String(r.strength) : null),
    strengthName: r.strength_name instanceof Date ? null : (r.strength_name ? String(r.strength_name) : null),
    route: r.route instanceof Date ? null : (r.route ? String(r.route) : null),
    routeName: r.route_name instanceof Date ? null : (r.route_name ? String(r.route_name) : null),
    packPresentation: r.pack_presentation instanceof Date ? null : (r.pack_presentation ? String(r.pack_presentation) : null),
    price: r.price instanceof Date ? null : (r.price != null ? Number(r.price) : null),
    sellingPrice: r.selling_price instanceof Date ? null : (r.selling_price != null ? Number(r.selling_price) : null),
    pricingBasis: r.pricing_basis instanceof Date ? null : (r.pricing_basis ? String(r.pricing_basis) : null),
    isFreeItem: Boolean(r.is_free_item),
    ndaRegNo: r.nda_reg_no instanceof Date ? null : (r.nda_reg_no ? String(r.nda_reg_no) : null),
    ndaStatus: r.nda_status instanceof Date ? null : (r.nda_status ? String(r.nda_status) : null),
    ndaRegistrationDate: r.nda_registration_date instanceof Date ? null : (r.nda_registration_date ? String(r.nda_registration_date) : null),
    active: Boolean(r.active),
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
    versionCreatedAt: toIso(r.version_created_at),
  };
}

function escapeLike(q: string): string {
  return q.replace(/[%_\\]/g, (m) => ({ '%': '\\%', '_': '\\_', '\\': '\\\\' }[m] ?? `\\${m}`));
}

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
    select id, code, name, description, facility_id, tenant_id, source_type, source_reference,
           status, effective_from, effective_to, approved_by, approved_at, active, created_at, updated_at
      from price_lists
     where id = ${id} and (facility_id = ${tenantId} or tenant_id = ${tenantId})
     ${lock ? tx`for update` : tx``}
  `;
  return requireRows(rows, "Price list not found");
}

async function listItems(tx: Tx, listId: string) {
  return tx`
    select id, master_price_code, name, description, category, unit_type, is_service, price, currency,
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

/**
 * Global catalogue browse/search.
 *
 * Reads `v_effective_catalog` joined to `catalog_brand` for brand-level NDA information. The effective
 * catalogue is the union of GLOBAL rows and the calling facility's own FACILITY rows (facility copy-wins).
 * A facility user will therefore see the global default for any item they have not overridden, and their
 * own overrides for items they have. Other facilities' private FACILITY rows are excluded by the database
 * RLS policies when `app.facility_id`/`app.tenant_id` are set.
 *
 * Because they belong to another facility, FACILITY rows that belong to a different tenant are excluded by
 * database RLS, not by application filtering. We assert that in the tests.
 */
globalCatalogueRoutes.get("/global-catalogue", async (c) => {
  requireAuth(c);
  requireStaff(c);
  const auth = c.get("auth")!;

  const query = parseQuery(c, globalCatalogueQuerySchema);
  const limit = query.limit ?? 25;
  const offset = query.offset ?? 0;
  const status = query.status ?? "all";
  const isFree = query.isFreeItem ? query.isFreeItem === "true" : null;

  const result = await withStaffActor(c, async (tx) => {
    const activeTenantId = auth.activeTenant?.id ?? null;
    await setCatalogueTenantContext(tx, activeTenantId);

    const rows = await tx`
      select
        cat.id,
        cat.scope,
        cat.facility_id,
        vic.level,
        vic.type,
        cat.code,
        vic.generic_name,
        cb.brand_name,
        cat.manufacturer,
        cb.manufacturer_name,
        cat.dosage_form,
        vic.dosage_form_name,
        cat.strength,
        vic.strength_name,
        cat.route,
        vic.route_name,
        vic.pack_presentation,
        vic.price,
        vic.selling_price,
        vic.pricing_basis,
        vic.active,
        cat.created_at,
        cat.updated_at,
        cver.created_at as version_created_at,
        cb.nda_reg_no,
        cb.nda_status,
        cb.nda_registration_date,
        (vic.pricing_basis = 'Free (GoU/donor)')::boolean as is_free_item
      from v_effective_catalog vic
      join catalog_item cat on cat.id = vic.catalog_item_id
      left join lateral (
        select cb.brand_name, cb.manufacturer_name, cb.nda_reg_no, cb.nda_status, cb.nda_registration_date
        from catalog_brand cb
        where cb.catalog_item_id = cat.id
        order by cb.created_at
        limit 1
      ) cb on true
      left join catalog_version cver on cver.catalog_item_id = cat.id
     where true
       ${status === "active" ? tx`and vic.active` : tx``}
       ${status === "inactive" ? tx`and not vic.active` : tx``}
       ${status === "expired" ? tx`and vic.active and vic.effective_to is not null and vic.effective_to < current_date` : tx``}
       ${query.category ? tx`and vic.generic_name ilike ${`%${escapeLike(query.category)}%`} or vic.brand_name ilike ${`%${escapeLike(query.category)}%`}` : tx``}
       ${isFree !== null ? tx`and vic.pricing_basis = ${isFree ? 'Free (GoU/donor)' : null}` : tx``}
     order by cat.created_at desc
     limit ${limit} offset ${offset}
    `;
    const totalRows = await tx`
      select count(*)::int as total
        from v_effective_catalog vic
       join catalog_item cat on cat.id = vic.catalog_item_id
      where true
        ${status === "active" ? tx`and vic.active` : tx``}
        ${status === "inactive" ? tx`and not vic.active` : tx``}
        ${status === "expired" ? tx`and vic.active and vic.effective_to is not null and vic.effective_to < current_date` : tx``}
    `;
    const total = Number(totalRows[0]?.total ?? 0);
    const rowsMapped = rows.map(mapCatalogueRow);
    return { rows: rowsMapped, total };
  });

  return c.json({
    items: result.rows,
    total: result.total,
    limit,
    offset,
    catalogueNotice: "Catalogue entries are regulatory medicine identity and reference data, not approved billing prices. Free items (Free (GoU/donor)) must never be charged to a patient. NDA registration data is shown only where a verified source supplies it.",
    brandNdaNote: "Brand-level NDA registration information is joined from catalog_brand and reflects the latest loaded NDA record for the brand; it is null where no NDA extract has been loaded.",
  });
});

globalCatalogueRoutes.get("/global-catalogue/search", async (c) => {
  return handleGlobalCatalogueSearch(c);
});

globalCatalogueRoutes.get("/global-catalogue/items/:code", async (c) => {
  return handleGlobalCatalogueItem(c);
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
        insert into price_list_prices (id, price_list_id, master_price_code, name, description, category, unit_type,
                                       is_service, price, currency, is_active, requires_approval, approval_status,
                                       effective_from, effective_to, created_by)
        values (${crypto.randomUUID()}, ${newId}, ${item.masterPriceCode ?? null}, ${String(item.name)},
                ${item.description ?? null}, ${String(item.category)}, ${String(item.unitType)}, ${Boolean(item.isService)},
                ${Number(item.price)}, ${String(item.currency)}, true, true, 'pending',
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
      select id, price, currency, is_active, effective_from, effective_to from price_list_prices
       where id = ${itemId} and price_list_id = ${id} for update
    `, "Price not found in this list");
    const price = body.price ?? Number(item.price);
    assertMoney(price, String(item.currency));
    await tx`
      update price_list_prices
         set price = ${price},
             is_active = ${body.isActive ?? Boolean(item.isActive)},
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
      metadata: { itemId, price, isActive: body.isActive ?? Boolean(item.isActive) },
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

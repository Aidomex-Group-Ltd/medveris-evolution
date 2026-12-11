import type { Tx } from "@medveris/db";
import { ValidationError } from "../lib/errors.js";

/**
 * Selling-price resolution for the point of sale.
 *
 * The operator chooses one price source for the whole sale, and it is the only authority for a line's
 * price:
 *   - "item":   the stock item's own selling price (the shop's retail price);
 *   - "global": the global price catalogue (`master_prices`), matched by the item's catalogue code;
 *   - "list":   a published, in-date facility price list (`price_list_prices`), matched the same way.
 *
 * A missing price is reported as missing, never invented: a zero or absent price is not a price, and
 * the purchase cost is never used. Facility overrides of the global catalogue (price-list session, migration 199: v_effective_catalog_price) slot
 * into the "global" branch when that work lands; until then the global branch reads `master_prices`.
 */
export type PosPriceBasis = "item" | "global" | "list";
export type PosPriceSource = "item" | "global" | "facility" | "list";

export interface PosPriceList {
  basis: PosPriceBasis;
  id: string | null;
  name: string;
  description: string;
  effectiveFrom: string | null;
  effectiveTo: string | null;
}

export interface ResolvedPosPrice {
  itemId: string;
  unitPrice: number | null;
  source: PosPriceSource | null;
  catalogueCode: string | null;
  priceListId: string | null;
  /** Why there is no price, in words an operator can act on. */
  missingReason: string | null;
}

const ITEM_LIST: PosPriceList = {
  basis: "item",
  id: null,
  name: "Shop retail price",
  description: "Each product's own selling price, set in Stock.",
  effectiveFrom: null,
  effectiveTo: null,
};

const GLOBAL_LIST: PosPriceList = {
  basis: "global",
  id: null,
  name: "Global price catalogue",
  description: "Medveris global catalogue prices, matched by each product's catalogue code.",
  effectiveFrom: null,
  effectiveTo: null,
};

function isoDay(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

/** Price sources an operator may choose today: the two built-in bases and every published, in-date facility list. */
export async function posPriceLists(tx: Tx, tenantId: string): Promise<PosPriceList[]> {
  const rows = await tx`
    select id, name, description, effective_from, effective_to
      from price_lists
     where (facility_id = ${tenantId} or tenant_id = ${tenantId})
       and upper(status) = 'PUBLISHED' and active
       and effective_from <= current_date and (effective_to is null or effective_to >= current_date)
     order by name
  `;
  return [
    ITEM_LIST,
    GLOBAL_LIST,
    ...rows.map((row) => ({
      basis: "list" as const,
      id: String(row.id),
      name: String(row.name),
      description: row.description ? String(row.description) : "Facility price list",
      effectiveFrom: isoDay(row.effectiveFrom),
      effectiveTo: isoDay(row.effectiveTo),
    })),
  ];
}

/** The chosen price source, checked to be one this facility may sell from today. */
export async function requirePosPriceList(tx: Tx, tenantId: string, basis: PosPriceBasis, priceListId: string | null | undefined): Promise<PosPriceList> {
  if (basis === "item") return ITEM_LIST;
  if (basis === "global") return GLOBAL_LIST;
  if (!priceListId) throw new ValidationError("Choose the price list");
  const lists = await posPriceLists(tx, tenantId);
  const list = lists.find((candidate) => candidate.id === priceListId);
  if (!list) throw new ValidationError("This price list is not published for this facility, or is outside its effective dates");
  return list;
}

/** Resolves the selling price of each item under one price source. Items not found in this tenant are omitted. */
export async function resolvePosPrices(
  tx: Tx,
  tenantId: string,
  list: PosPriceList,
  itemIds: readonly string[],
  currency: string,
): Promise<Map<string, ResolvedPosPrice>> {
  const result = new Map<string, ResolvedPosPrice>();
  if (!itemIds.length) return result;
  const items = await tx`
    select id, catalogue_code, selling_price::float8 as selling_price, currency
      from inventory_items where tenant_id = ${tenantId} and id = any(${itemIds as string[]}::uuid[])
  `;
  const codes = [...new Set(items.map((item) => item.catalogueCode).filter(Boolean).map(String))];

  const byCode = new Map<string, { price: number; currency: string }>();
  if (list.basis === "global" && codes.length) {
    const rows = await tx`
      select distinct on (code) code, base_price::float8 as price, currency
        from master_prices
       where code = any(${codes}::text[]) and active
         and effective_from <= current_date and (effective_to is null or effective_to >= current_date)
       order by code, effective_from desc
    `;
    for (const row of rows) byCode.set(String(row.code), { price: Number(row.price), currency: String(row.currency) });
  } else if (list.basis === "list" && codes.length) {
    const rows = await tx`
      select distinct on (master_price_code) master_price_code as code, price::float8 as price, currency
        from price_list_prices
       where price_list_id = ${list.id} and master_price_code = any(${codes}::text[])
         and is_active and approval_status = 'approved' and pricing_class = 'approved_operational'
         and effective_from <= current_date and (effective_to is null or effective_to >= current_date)
       order by master_price_code, effective_from desc
    `;
    for (const row of rows) byCode.set(String(row.code), { price: Number(row.price), currency: String(row.currency) });
  }

  for (const item of items) {
    const itemId = String(item.id);
    const code = item.catalogueCode ? String(item.catalogueCode) : null;
    const base = { itemId, catalogueCode: code, priceListId: list.id };
    if (list.basis === "item") {
      const price = Number(item.sellingPrice);
      if (String(item.currency) !== currency) {
        result.set(itemId, { ...base, unitPrice: null, source: null, missingReason: `Priced in ${String(item.currency)}, not ${currency}` });
      } else if (price > 0) {
        result.set(itemId, { ...base, unitPrice: price, source: "item", missingReason: null });
      } else {
        result.set(itemId, { ...base, unitPrice: null, source: null, missingReason: "No selling price set for this product" });
      }
      continue;
    }
    if (!code) {
      result.set(itemId, { ...base, unitPrice: null, source: null, missingReason: "This product has no catalogue code, so it cannot be priced from a price list" });
      continue;
    }
    const entry = byCode.get(code);
    if (!entry) {
      result.set(itemId, { ...base, unitPrice: null, source: null, missingReason: `No price for ${code} in ${list.name}` });
    } else if (entry.currency !== currency) {
      result.set(itemId, { ...base, unitPrice: null, source: null, missingReason: `${list.name} prices ${code} in ${entry.currency}, not ${currency}` });
    } else if (!(entry.price > 0)) {
      result.set(itemId, { ...base, unitPrice: null, source: null, missingReason: `${list.name} has no selling price for ${code}` });
    } else {
      result.set(itemId, { ...base, unitPrice: entry.price, source: list.basis === "global" ? "global" : "list", missingReason: null });
    }
  }
  return result;
}

import { DomainError } from "./errors.js";

/**
 * Facility product and service price-book rules, shared by the API and the web client.
 *
 * A facility's price book is the only approved source of a POS selling price. Three money values
 * are kept apart on purpose:
 *   - unit acquisition cost: what the facility paid per saleable unit,
 *   - market reference price: a comparison figure, never billed,
 *   - selling price: the only value the till may charge.
 *
 * Nothing here invents a price, a pack size or a unit. A value the source did not supply stays
 * missing and the item is flagged for review.
 */

export const PRICE_BOOK_CATEGORIES = [
  "Medicines",
  "Medical Consumables",
  "Laboratory Tests",
  "Laboratory Supplies",
  "Radiology and Imaging",
  "Consultations",
  "Clinical Procedures",
  "Surgical Procedures",
  "Pharmacy Services",
  "General Hospital Supplies",
  "Admissions and Bed Charges",
  "Other Facility Services",
] as const;

export type PriceBookCategory = (typeof PRICE_BOOK_CATEGORIES)[number];

/** Broad shape of an item. Controls which descriptive fields are required before it can be sold. */
export const PRICE_BOOK_KINDS = ["medicine", "supply", "service"] as const;
export type PriceBookKind = (typeof PRICE_BOOK_KINDS)[number];

export const PRICE_BOOK_STATUSES = ["draft", "active", "inactive"] as const;
export type PriceBookStatus = (typeof PRICE_BOOK_STATUSES)[number];

export const PRICE_BOOK_PAYMENT_METHODS = ["cash", "mobile-money", "bank-transfer", "card", "credit"] as const;
export type PriceBookPaymentMethod = (typeof PRICE_BOOK_PAYMENT_METHODS)[number];

export interface PriceBookItemShape {
  name: string;
  category: string;
  strength?: string | null;
  dosageForm?: string | null;
  specification?: string | null;
  dispensingUnit?: string | null;
  saleableUnitsPerPack?: number | null;
  unitAcquisitionCost?: number | null;
  marketReferencePrice?: number | null;
  sellingPrice?: number | null;
  trackStock?: boolean;
  inventoryItemId?: string | null;
  status?: PriceBookStatus;
}

/** Category → kind, so a service is never asked for a strength and a medicine is never billed per hour. */
export const CATEGORY_KIND: Readonly<Record<string, PriceBookKind>> = Object.freeze({
  Medicines: "medicine",
  "Pharmacy Services": "service",
  "Medical Consumables": "supply",
  "Laboratory Supplies": "supply",
  "General Hospital Supplies": "supply",
  "Laboratory Tests": "service",
  "Radiology and Imaging": "service",
  Consultations: "service",
  "Clinical Procedures": "service",
  "Surgical Procedures": "service",
  "Admissions and Bed Charges": "service",
  "Other Facility Services": "service",
});

export function kindForCategory(category: string): PriceBookKind {
  return CATEGORY_KIND[category] ?? "service";
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function round4(value: number): number {
  return Math.round((value + Number.EPSILON) * 10000) / 10000;
}

function isPositive(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * Convert a supplier pack cost into a cost per saleable unit.
 *
 * Returns null when either side of the conversion is missing: a pack cost with no verified
 * saleable-unit count must not be turned into a guessed unit cost.
 */
export function unitCostFromPack(
  packCost: number | null | undefined,
  saleableUnitsPerPack: number | null | undefined,
): number | null {
  if (packCost === null || packCost === undefined) return null;
  if (!Number.isFinite(packCost) || packCost < 0) throw new DomainError("The supplier pack cost must be zero or more.");
  if (!isPositive(saleableUnitsPerPack)) return null;
  return round4(packCost / saleableUnitsPerPack);
}

/** Stock value at cost, for the price-book screen. */
export function stockValue(quantity: number | null | undefined, unitCost: number | null | undefined): number | null {
  if (quantity === null || quantity === undefined) return null;
  if (unitCost === null || unitCost === undefined) return null;
  return round2(quantity * unitCost);
}

/** Gross profit per saleable unit. Null when either value is unknown. */
export function grossProfitPerUnit(
  sellingPrice: number | null | undefined,
  unitCost: number | null | undefined,
): number | null {
  if (sellingPrice === null || sellingPrice === undefined) return null;
  if (unitCost === null || unitCost === undefined) return null;
  return round2(sellingPrice - unitCost);
}

/** Gross margin as a percentage of the selling price. Null when it cannot be computed. */
export function profitMargin(
  sellingPrice: number | null | undefined,
  unitCost: number | null | undefined,
): number | null {
  const profit = grossProfitPerUnit(sellingPrice, unitCost);
  if (profit === null) return null;
  if (sellingPrice === null || sellingPrice === undefined || sellingPrice <= 0) return null;
  return round2((profit / sellingPrice) * 100);
}

/** Description gaps that must be fixed before the item is offered for sale. */
export function reviewFlags(item: PriceBookItemShape): string[] {
  const flags: string[] = [];
  const kind = kindForCategory(item.category);
  if (!item.name?.trim() || item.name.trim().length < 2) flags.push("name-missing");
  if (!item.dispensingUnit?.trim()) flags.push("unit-missing");
  if (kind === "medicine") {
    if (!item.strength?.trim()) flags.push("strength-missing");
    if (!item.dosageForm?.trim()) flags.push("dosage-form-missing");
  }
  if (kind === "supply" && !item.specification?.trim()) flags.push("specification-missing");
  if (item.saleableUnitsPerPack !== null && item.saleableUnitsPerPack !== undefined && item.saleableUnitsPerPack <= 0) {
    flags.push("pack-quantity-invalid");
  }
  if (item.trackStock && !item.inventoryItemId) flags.push("inventory-item-missing");
  if (item.sellingPrice === null || item.sellingPrice === undefined) flags.push("price-missing");
  return flags;
}

export interface SellabilityIssue {
  field: string;
  message: string;
}

/**
 * Whether an item may be sold right now.
 *
 * Deliberately strict: an incomplete draft, an unpriced row, a service with no billing unit or a
 * stock-controlled item with no inventory record is refused rather than billed on a guess.
 */
export function priceBookSellability(item: PriceBookItemShape): SellabilityIssue[] {
  const issues: SellabilityIssue[] = [];
  const kind = kindForCategory(item.category);
  const status = item.status ?? "draft";
  if (status !== "active") {
    issues.push({ field: "status", message: "This item is not active in the facility price book." });
  }
  if (!item.name?.trim() || item.name.trim().length < 2) {
    issues.push({ field: "name", message: "The item needs a name staff can recognise." });
  }
  if (!item.dispensingUnit?.trim()) {
    issues.push({ field: "dispensingUnit", message: "A saleable unit is required before billing." });
  }
  if (item.sellingPrice === null || item.sellingPrice === undefined) {
    issues.push({ field: "sellingPrice", message: "This item has no approved facility selling price." });
  } else if (!Number.isFinite(item.sellingPrice) || item.sellingPrice <= 0) {
    issues.push({ field: "sellingPrice", message: "The approved selling price must be greater than zero." });
  }
  if (kind === "medicine") {
    if (!item.strength?.trim()) issues.push({ field: "strength", message: "A medicine needs a strength (for example 500 mg)." });
    if (!item.dosageForm?.trim()) issues.push({ field: "dosageForm", message: "A medicine needs a dosage form (for example tablet)." });
  }
  if (kind === "supply" && !item.specification?.trim()) {
    issues.push({ field: "specification", message: "A supply item needs a specification staff can match." });
  }
  if (item.trackStock && !item.inventoryItemId) {
    issues.push({ field: "inventoryItemId", message: "A stock-controlled item must be linked to an inventory item." });
  }
  return issues;
}

export function isPriceBookSellable(item: PriceBookItemShape): boolean {
  return priceBookSellability(item).length === 0;
}

export interface SaleLineInput {
  unitPrice: number;
  quantity: number;
  discount?: number;
  taxRate?: number;
}

export interface SaleTotals {
  subtotal: number;
  tax: number;
  discount: number;
  total: number;
}

/**
 * Line and invoice totals for a price-book sale.
 *
 * Tax is calculated on the discounted line base, rounded per line, exactly as billed.
 */
export function priceBookSaleTotals(lines: readonly SaleLineInput[], saleDiscount = 0): SaleTotals {
  if (!Number.isFinite(saleDiscount) || saleDiscount < 0) {
    throw new DomainError("The sale discount must be zero or more.");
  }
  let subtotal = 0;
  let tax = 0;
  for (const line of lines) {
    if (!Number.isFinite(line.quantity) || line.quantity <= 0) {
      throw new DomainError("Every sale line needs a quantity greater than zero.");
    }
    if (!Number.isFinite(line.unitPrice) || line.unitPrice < 0) {
      throw new DomainError("A sale line price must be zero or more.");
    }
    const lineDiscount = line.discount ?? 0;
    if (!Number.isFinite(lineDiscount) || lineDiscount < 0) {
      throw new DomainError("A line discount must be zero or more.");
    }
    const base = round2(line.unitPrice * line.quantity - lineDiscount);
    if (base < 0) throw new DomainError("A line discount cannot exceed its price.");
    const rate = line.taxRate ?? 0;
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      throw new DomainError("A tax rate must be between 0 and 100.");
    }
    subtotal = round2(subtotal + base);
    tax = round2(tax + round2((base * rate) / 100));
  }
  const discount = round2(saleDiscount);
  if (discount > round2(subtotal + tax)) {
    throw new DomainError("The sale discount cannot exceed the invoice total.");
  }
  return { subtotal, tax, discount, total: round2(subtotal + tax - discount) };
}

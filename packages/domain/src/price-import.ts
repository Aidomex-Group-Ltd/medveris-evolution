import { CURRENCIES, isCurrencyCode } from "./currency.js";

/**
 * Bulk price-list import: pure rules shared by the browser wizard and the API.
 *
 * The browser reads a workbook (values only, never formulas or macros), finds the header row,
 * proposes a column mapping and normalises each row. The API re-validates every row with the same
 * functions and matches it against the target list. Matching is deliberately strict: a row matches
 * an existing line only by code (the code as written in the source, or the catalogue code). A
 * similar name never merges two items; it is reported as a possible match for a person to check,
 * because different strengths, pack sizes and units are different items.
 */

export const PRICE_IMPORT_FIELDS = [
  "code",
  "name",
  "category",
  "subcategory",
  "unit",
  "price",
  "currency",
  "source",
  "itemType",
  "effectiveFrom",
] as const;
export type PriceImportField = (typeof PRICE_IMPORT_FIELDS)[number];

export const PRICE_IMPORT_FIELD_LABELS: Readonly<Record<PriceImportField, string>> = Object.freeze({
  code: "Item code",
  name: "Item name",
  category: "Category",
  subcategory: "Subcategory",
  unit: "Unit",
  price: "Price",
  currency: "Currency",
  source: "Source",
  itemType: "Item type",
  effectiveFrom: "Effective from",
});

/** Headings seen in real price lists, already normalised (see normalizeHeader). */
const HEADER_SYNONYMS: Readonly<Record<PriceImportField, readonly string[]>> = Object.freeze({
  code: ["code", "item code", "service code", "tariff code", "sku", "product id", "product code", "item id", "catalogue code", "catalog code", "ref code"],
  name: ["name", "item name", "item", "description", "particulars", "service name", "service", "product name", "product", "procedure", "test name", "item description"],
  category: ["category", "department", "classification", "group", "section", "dept", "service category"],
  subcategory: ["subcategory", "sub category", "subgroup", "sub group", "sub department"],
  unit: ["unit", "uom", "unit of measure", "units", "unit of issue", "pack"],
  price: ["price", "rate", "amount", "unit price", "charge", "fee", "cost", "selling price", "tariff", "price ugx", "unit price ugx", "amount ugx", "rate ugx"],
  currency: ["currency", "ccy", "cur"],
  source: ["source", "reference", "source document", "ref"],
  itemType: ["item type", "type", "kind"],
  effectiveFrom: ["effective date", "effective from", "start date", "valid from"],
});

export function normalizeText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).normalize("NFC").replace(/[ \s]+/g, " ").trim();
}

export function normalizeHeader(value: unknown): string {
  return normalizeText(value)
    .toLowerCase()
    .replace(/[()[\]{}:#*._/\\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Which field a heading means, or null. "Unit price" is a price, not a unit. */
export function fieldForHeader(header: unknown): PriceImportField | null {
  const text = normalizeHeader(header);
  if (!text) return null;
  for (const field of PRICE_IMPORT_FIELDS) {
    if (HEADER_SYNONYMS[field].includes(text)) return field;
  }
  return null;
}

/**
 * The first row, among the first `scan` rows, with at least two recognised headings including a
 * name or a price. Returns -1 when none is found (the user then picks the header row).
 */
export function detectHeaderRow(rows: readonly (readonly unknown[])[], scan = 15): number {
  for (let index = 0; index < Math.min(rows.length, scan); index++) {
    const fields = new Set(rows[index]!.map(fieldForHeader).filter((field): field is PriceImportField => field !== null));
    if (fields.size >= 2 && (fields.has("name") || fields.has("price"))) return index;
  }
  return -1;
}

export type PriceImportMapping = Partial<Record<PriceImportField, number>>;

/** Proposed column for each field; a repeated heading keeps its first column. */
export function guessColumnMapping(headers: readonly unknown[]): PriceImportMapping {
  const mapping: PriceImportMapping = {};
  headers.forEach((header, index) => {
    const field = fieldForHeader(header);
    if (field && mapping[field] === undefined) mapping[field] = index;
  });
  return mapping;
}

/** Headings made unique ("Price", "Price (2)") so a repeated heading stays selectable. */
export function uniqueHeaders(headers: readonly unknown[]): string[] {
  const seen = new Map<string, number>();
  return headers.map((header, index) => {
    const text = normalizeText(header) || `Column ${index + 1}`;
    const count = (seen.get(text.toLowerCase()) ?? 0) + 1;
    seen.set(text.toLowerCase(), count);
    return count === 1 ? text : `${text} (${count})`;
  });
}

export type ParsedPrice =
  | { ok: true; value: number | null }
  | { ok: false; reason: string };

/**
 * A price cell. Blank is "no price" (null), never zero. Accepted: numbers, "12000", "12,000",
 * "12,000.50", "UGX 12,000", "12 000". Refused as ambiguous: a lone comma that is not a thousands
 * separator ("12,5"), or more than one decimal separator.
 */
export function parsePriceCell(value: unknown): ParsedPrice {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value === "number") {
    return Number.isFinite(value) ? { ok: true, value } : { ok: false, reason: "The price is not a number" };
  }
  let text = normalizeText(value);
  if (!text || text === "-" || /^n\/?a$/i.test(text)) return { ok: true, value: null };
  text = text.replace(/^[A-Za-z]{3}\s*/, "").replace(/\s*[A-Za-z]{3}$/, "").replace(/\/=?$/, "").replace(/=$/, "");
  const negative = /^-/.test(text) || /^\(.*\)$/.test(text);
  text = text.replace(/^[-(]+|\)+$/g, "").replace(/[\s']/g, "");
  if (!/^[0-9.,]+$/.test(text)) return { ok: false, reason: `"${normalizeText(value)}" is not a price` };
  const commas = (text.match(/,/g) ?? []).length;
  const dots = (text.match(/\./g) ?? []).length;
  if (dots > 1) return { ok: false, reason: `"${normalizeText(value)}" has more than one decimal point` };
  if (commas) {
    const integerPart = dots ? text.slice(0, text.indexOf(".")) : text;
    if (dots && text.lastIndexOf(",") > text.indexOf(".")) {
      return { ok: false, reason: `"${normalizeText(value)}" mixes decimal separators; write it as 12000.50` };
    }
    if (!/^\d{1,3}(,\d{3})+$/.test(integerPart)) {
      return { ok: false, reason: `"${normalizeText(value)}" is ambiguous: is the comma a decimal point?` };
    }
    text = text.replace(/,/g, "");
  }
  const parsed = Number(text);
  if (!Number.isFinite(parsed)) return { ok: false, reason: `"${normalizeText(value)}" is not a price` };
  return { ok: true, value: negative ? -parsed : parsed };
}

function decimalsOf(value: number): number {
  const text = String(value);
  const dot = text.indexOf(".");
  return dot === -1 ? 0 : text.length - dot - 1;
}

/** Comparison key for a code: spacing and case never make two codes different. */
export function codeKey(code: unknown): string {
  return normalizeText(code).replace(/\s+/g, "").toUpperCase();
}

function nameKey(name: unknown, category: unknown, unit: unknown): string {
  return [name, category, unit].map((part) => normalizeText(part).toLowerCase()).join("|");
}

export const PRICING_CLASSES = ["indicative_reference", "approved_operational"] as const;
export type PricingClass = (typeof PRICING_CLASSES)[number];

/** One row after the browser's mapping step: raw cell values keyed by field. */
export type PriceImportRawRow = Partial<Record<PriceImportField, unknown>>;

export interface PriceImportRow {
  code: string | null;
  name: string;
  category: string;
  subcategory: string | null;
  unit: string | null;
  price: number | null;
  currency: string;
  source: string | null;
  itemType: string | null;
}

export interface PriceImportRowResult {
  ok: boolean;
  row: PriceImportRow;
  issues: string[];
  warnings: string[];
}

export interface PriceImportContext {
  currency: string;
  /** Used when a row has no category of its own (chosen by the user, never guessed). */
  defaultCategory?: string | null;
}

export const PRICE_IMPORT_MAX_PRICE = 99_999_999;

/** Validate and normalise one row. Nothing ambiguous is transformed; it is reported instead. */
export function validatePriceImportRow(raw: PriceImportRawRow, context: PriceImportContext): PriceImportRowResult {
  const issues: string[] = [];
  const warnings: string[] = [];
  const code = normalizeText(raw.code) || null;
  const name = normalizeText(raw.name);
  const category = normalizeText(raw.category) || normalizeText(context.defaultCategory) || "";
  const currency = (normalizeText(raw.currency) || context.currency).toUpperCase();

  if (code && code.length > 50) issues.push("The item code is longer than 50 characters");
  if (name.length < 2) issues.push("Missing item name");
  else if (name.length > 255) issues.push("The item name is longer than 255 characters");
  if (!category) issues.push("Missing category");
  else if (category.length > 50) issues.push("The category is longer than 50 characters");
  if (!isCurrencyCode(currency)) issues.push(`"${currency}" is not a supported currency`);
  else if (currency !== context.currency.toUpperCase()) {
    issues.push(`The row is in ${currency} but this list is in ${context.currency.toUpperCase()}; a list holds one currency`);
  }

  const parsed = parsePriceCell(raw.price);
  let price: number | null = null;
  if (!parsed.ok) issues.push(parsed.reason);
  else if (parsed.value !== null) {
    if (parsed.value < 0) issues.push("A price cannot be negative");
    else if (parsed.value > PRICE_IMPORT_MAX_PRICE) issues.push("The price is too large");
    else if (isCurrencyCode(currency) && decimalsOf(parsed.value) > CURRENCIES[currency].minorDigits) {
      issues.push(`${currency} prices have ${CURRENCIES[currency].minorDigits} decimal place(s)`);
    } else {
      price = parsed.value;
      if (price === 0) warnings.push("The price is zero: it will be billed free of charge once approved");
    }
  } else {
    warnings.push("No price: imported as a reference line that cannot be billed until priced");
  }

  return {
    ok: issues.length === 0,
    issues,
    warnings,
    row: {
      code,
      name,
      category,
      subcategory: normalizeText(raw.subcategory).slice(0, 100) || null,
      unit: normalizeText(raw.unit).slice(0, 50) || null,
      price,
      currency,
      source: normalizeText(raw.source).slice(0, 255) || null,
      itemType: normalizeText(raw.itemType).slice(0, 50) || null,
    },
  };
}

export const PRICE_IMPORT_MODES = ["create", "add_missing", "update_matching", "new_version"] as const;
export type PriceImportMode = (typeof PRICE_IMPORT_MODES)[number];

export const PRICE_IMPORT_MODE_LABELS: Readonly<Record<PriceImportMode, string>> = Object.freeze({
  create: "Create a new price list",
  add_missing: "Add missing items to a draft list",
  update_matching: "Update matching items in a draft list",
  new_version: "Create a new version of a list",
});

/** An existing line of the target list. */
export interface ExistingPriceLine {
  id: string;
  sourceItemCode: string | null;
  masterPriceCode: string | null;
  name: string;
  category: string;
  unit: string | null;
  price: number;
  pricingClass: PricingClass;
}

export type PriceImportOutcome = "new" | "update" | "unchanged" | "duplicate" | "invalid" | "skip";

export interface PlannedImportRow {
  rowNumber: number;
  outcome: PriceImportOutcome;
  row: PriceImportRow;
  pricingClass: PricingClass;
  matchedLineId: string | null;
  messages: string[];
}

export interface PriceImportSummary {
  total: number;
  valid: number;
  invalid: number;
  duplicates: number;
  missingPrice: number;
  new: number;
  updated: number;
  unchanged: number;
  skipped: number;
  possibleMatches: number;
}

/**
 * Decide what happens to each row. Rows are matched by code only: first the code as written in the
 * source of an earlier import, then the catalogue code. Without a code match a row is new; a line
 * with the same name, category and unit is reported as a possible match and is not merged.
 */
export function planPriceImport(
  rows: readonly { rowNumber: number; raw: PriceImportRawRow }[],
  existing: readonly ExistingPriceLine[],
  options: { mode: PriceImportMode; context: PriceImportContext; pricingClass: PricingClass },
): { rows: PlannedImportRow[]; summary: PriceImportSummary } {
  const bySource = new Map<string, ExistingPriceLine>();
  const byMaster = new Map<string, ExistingPriceLine>();
  const byName = new Map<string, ExistingPriceLine>();
  for (const line of existing) {
    if (line.sourceItemCode) bySource.set(codeKey(line.sourceItemCode), line);
    if (line.masterPriceCode) byMaster.set(codeKey(line.masterPriceCode), line);
    byName.set(nameKey(line.name, line.category, line.unit), line);
  }
  const seenCodes = new Map<string, number>();
  const seenNames = new Map<string, number>();
  const summary: PriceImportSummary = {
    total: rows.length, valid: 0, invalid: 0, duplicates: 0, missingPrice: 0,
    new: 0, updated: 0, unchanged: 0, skipped: 0, possibleMatches: 0,
  };
  const planned: PlannedImportRow[] = [];

  for (const { rowNumber, raw } of [...rows].sort((a, b) => a.rowNumber - b.rowNumber)) {
    const result = validatePriceImportRow(raw, options.context);
    const messages = [...result.issues, ...result.warnings];
    const pricingClass: PricingClass = result.row.price === null ? "indicative_reference" : options.pricingClass;
    const plan = (outcome: PriceImportOutcome, matchedLineId: string | null = null) => {
      planned.push({ rowNumber, outcome, row: result.row, pricingClass, matchedLineId, messages });
    };
    if (!result.ok) {
      summary.invalid++;
      plan("invalid");
      continue;
    }
    const key = result.row.code ? codeKey(result.row.code) : null;
    const nKey = nameKey(result.row.name, result.row.category, result.row.unit);
    const firstSeen = key ? seenCodes.get(key) : seenNames.get(nKey);
    if (firstSeen !== undefined) {
      summary.duplicates++;
      messages.unshift(key ? `Duplicate of row ${firstSeen}: same item code` : `Duplicate of row ${firstSeen}: same name, category and unit, and no code`);
      plan("duplicate");
      continue;
    }
    if (key) seenCodes.set(key, rowNumber);
    else seenNames.set(nKey, rowNumber);
    summary.valid++;
    if (result.row.price === null) summary.missingPrice++;

    const match = key ? (bySource.get(key) ?? byMaster.get(key) ?? null) : null;
    if (!match) {
      const similar = byName.get(nKey);
      if (similar && options.mode !== "create") {
        summary.possibleMatches++;
        messages.push(`Possible match with "${similar.name}"${similar.masterPriceCode || similar.sourceItemCode ? ` (${similar.sourceItemCode ?? similar.masterPriceCode})` : ""}: not merged, check before publishing`);
      }
      if (options.mode === "update_matching") {
        summary.skipped++;
        messages.unshift("Not in the list: use \"Add missing items\" to add it");
        plan("skip");
      } else {
        summary.new++;
        plan("new");
      }
      continue;
    }
    if (options.mode === "add_missing") {
      summary.skipped++;
      messages.unshift("Already in the list");
      plan("skip", match.id);
      continue;
    }
    const nextPrice = result.row.price ?? match.price;
    if (result.row.price === null) messages.push("No price in the file: the current price is kept");
    const changed =
      nextPrice !== match.price ||
      result.row.name !== match.name ||
      result.row.category !== match.category ||
      (result.row.unit ?? null) !== (match.unit ?? null) ||
      (result.row.price !== null && pricingClass !== match.pricingClass);
    if (changed) {
      summary.updated++;
      if (nextPrice !== match.price) messages.push(`Price ${match.price} → ${nextPrice}`);
      plan("update", match.id);
    } else {
      summary.unchanged++;
      plan("unchanged", match.id);
    }
  }
  return { rows: planned, summary };
}

/** Text cells that a spreadsheet would run as a formula are prefixed so they stay text. */
export function spreadsheetSafe(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

export function toCsv(rows: readonly (readonly unknown[])[]): string {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          const text = spreadsheetSafe(cell);
          return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
        })
        .join(","),
    )
    .join("\r\n");
}

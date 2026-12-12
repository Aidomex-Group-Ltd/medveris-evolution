import { cellText, type XlsxRow } from "../lib/xlsx.js";

/**
 * Workbook import pipeline for the Medveris POS price list.
 *
 * The workbook is a human-facing export of a master price list. It is not a
 * source of approved facility prices: imported rows are always drafts, and a
 * blank or zero "POS Unit Price" never becomes a sellable price. Reference
 * min/max and any cost columns are kept separate from the selling price.
 *
 * This module turns raw sheet rows into normalized, validated records. It has
 * no database or HTTP dependency so it can be unit-tested directly.
 */

export type WorkbookSheet = "POS Catalogue" | "Price Review";

export interface WorkbookRowInput {
  sheet: WorkbookSheet;
  /** 1-based spreadsheet row number, for error reporting. */
  rowNumber: number;
  /** SKU / source identifier from the workbook. */
  sku: string;
  name: string;
  department: string | null;
  category: string | null;
  unit: string | null;
  /** The "POS Unit Price" column. Blank or zero means no approved price. */
  sellingPrice: number | null;
  /** Reference Min column — guidance only, never the selling price. */
  referenceMin: number | null;
  /** Reference Max column — guidance only, never the selling price. */
  referenceMax: number | null;
  pricingStatus: string | null;
  practitionerLevel: string | null;
  notes: string | null;
  source: string | null;
}

export type ImportIssueCode =
  | "missing-sku"
  | "missing-name"
  | "missing-unit"
  | "invalid-number"
  | "negative-price"
  | "zero-price"
  | "blank-price"
  | "duplicate-in-workbook";

export interface ImportIssue {
  code: ImportIssueCode;
  message: string;
  field?: string;
}

export interface NormalizedWorkbookRow {
  sheet: WorkbookSheet;
  /** Set when this row lost a same-SKU row on another sheet; the importer skips it. */
  statusOverride?: "duplicate";
  rowNumber: number;
  sku: string;
  name: string;
  department: string | null;
  category: string | null;
  unit: string | null;
  /** null when blank or zero: the caller must never store 0 as an approved price. */
  sellingPrice: number | null;
  priceIsBlankOrZero: boolean;
  referenceMin: number | null;
  referenceMax: number | null;
  pricingStatus: string | null;
  practitionerLevel: string | null;
  notes: string | null;
  source: string | null;
  issues: ImportIssue[];
}

export interface WorkbookParseResult {
  rows: NormalizedWorkbookRow[];
  /** True when a required sheet was missing or malformed. */
  structuralError: string | null;
}

const POS_CATALOGUE_HEADERS = [
  "SKU",
  "Source",
  "Department",
  "Category",
  "Item / Service",
  "Unit",
  "POS Unit Price (UGX)",
  "Reference Min (UGX)",
  "Reference Max (UGX)",
  "Pricing Status",
  "Practitioner Level",
  "Notes",
];

const PRICE_REVIEW_HEADERS = [
  "SKU",
  "Department",
  "Category",
  "Item / Service",
  "Unit",
  "Reference Min (UGX)",
  "Reference Max (UGX)",
  "POS Unit Price (UGX)",
  "Pricing Status",
  "Source",
];

/** Find the header row (the first row containing a SKU header) and the column map. */
function locateTable(rows: XlsxRow[], requiredHeaders: string[]): { headerRowIndex: number; columns: Map<string, number> } | null {
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    const values = new Map<string, number>();
    for (const [col, cell] of row.cells) {
      const text = cell.value?.trim();
      if (text) values.set(text.toLowerCase(), col);
    }
    if (!values.has("sku")) continue;
    const columns = new Map<string, number>();
    for (const header of requiredHeaders) {
      const col = values.get(header.toLowerCase());
      if (col !== undefined) columns.set(header, col);
    }
    // The SKU column is mandatory; the rest are optional so partial sheets still import.
    if (!columns.has("SKU")) continue;
    return { headerRowIndex: i, columns };
  }
  return null;
}

function pick(columns: Map<string, number>, row: XlsxRow, header: string): string | null {
  const col = columns.get(header);
  if (col === undefined) return null;
  return cellText(row, col);
}

function pickNumber(columns: Map<string, number>, row: XlsxRow, header: string): number | null {
  const col = columns.get(header);
  if (col === undefined) return null;
  const cell = row.cells.get(col);
  if (!cell) return null;
  if (cell.number !== null) return cell.number;
  // Some writers store numbers as text; parse them when they are plain numeric.
  const raw = cell.value?.trim() ?? "";
  if (raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function buildRows(sheet: WorkbookSheet, rows: XlsxRow[], headers: string[]): NormalizedWorkbookRow[] {
  const table = locateTable(rows, headers);
  if (!table) return [];

  const result: NormalizedWorkbookRow[] = [];
  for (let i = table.headerRowIndex + 1; i < rows.length; i += 1) {
    const row = rows[i]!;
    const sku = pick(table.columns, row, "SKU") ?? "";
    if (sku === "") continue;

    const name = pick(table.columns, row, "Item / Service") ?? pick(table.columns, row, "Item/Service") ?? "";
    const unit = pick(table.columns, row, "Unit") ?? null;
    const sellingPrice = pickNumber(table.columns, row, "POS Unit Price (UGX)");
    const referenceMin = pickNumber(table.columns, row, "Reference Min (UGX)");
    const referenceMax = pickNumber(table.columns, row, "Reference Max (UGX)");

    const issues: ImportIssue[] = [];
    if (sku === "") issues.push({ code: "missing-sku", message: "SKU is required", field: "sku" });
    if (name.trim() === "") issues.push({ code: "missing-name", message: "Item / Service is required", field: "name" });
    if (unit === null || unit === "") issues.push({ code: "missing-unit", message: "Unit is required", field: "unit" });

    if (sellingPrice === null) {
      // Blank price: not an error for a price-review row, but it must not be sold.
      issues.push({ code: "blank-price", message: "No POS Unit Price; needs a facility price before it can be sold", field: "sellingPrice" });
    } else if (sellingPrice === 0) {
      issues.push({ code: "zero-price", message: "POS Unit Price is zero; treated as no price", field: "sellingPrice" });
    } else if (sellingPrice < 0) {
      issues.push({ code: "negative-price", message: "POS Unit Price cannot be negative", field: "sellingPrice" });
    }

    // Duplicate SKU within the workbook.
    if (result.some((existing) => existing.sku.toLowerCase() === sku.toLowerCase())) {
      issues.push({ code: "duplicate-in-workbook", message: `SKU ${sku} appears more than once in this workbook`, field: "sku" });
    }

    result.push({
      sheet,
      rowNumber: row.number,
      sku,
      name,
      department: pick(table.columns, row, "Department"),
      category: pick(table.columns, row, "Category"),
      unit,
      sellingPrice: sellingPrice !== null && sellingPrice > 0 ? sellingPrice : null,
      priceIsBlankOrZero: sellingPrice === null || sellingPrice === 0,
      referenceMin,
      referenceMax,
      pricingStatus: pick(table.columns, row, "Pricing Status"),
      practitionerLevel: pick(table.columns, row, "Practitioner Level"),
      notes: pick(table.columns, row, "Notes"),
      source: pick(table.columns, row, "Source"),
      issues,
    });
  }
  return result;
}

/**
 * Read and normalize the workbook. Returns rows for every data row in the two
 * import sheets, plus a structural error when a required sheet is unreadable.
 */
export function normalizeWorkbook(
  sheets: Array<{ name: string; rows: XlsxRow[] }>,
): WorkbookParseResult {
  const catalogue = sheets.find((s) => s.name.trim().toLowerCase() === "pos catalogue");
  const review = sheets.find((s) => s.name.trim().toLowerCase() === "price review");

  const structuralError = !catalogue
    ? "The workbook must contain a 'POS Catalogue' sheet."
    : !review
      ? "The workbook must contain a 'Price Review' sheet."
      : null;

  const rows: NormalizedWorkbookRow[] = dedupeBySku([
    ...(catalogue ? buildRows("POS Catalogue", catalogue.rows, POS_CATALOGUE_HEADERS) : []),
    ...(review ? buildRows("Price Review", review.rows, PRICE_REVIEW_HEADERS) : []),
  ]);

  return { rows, structuralError };
}

/**
 * The Price Review sheet is a subset of the POS Catalogue: many SKUs appear in
 * both. One price-book row per SKU keeps the import idempotent and avoids a
 * unique-constraint collision. When a SKU appears more than once, the row with a
 * usable price wins; the others are marked as duplicates inside the workbook.
 */
function dedupeBySku(rows: NormalizedWorkbookRow[]): NormalizedWorkbookRow[] {
  const bySku = new Map<string, NormalizedWorkbookRow[]>();
  for (const row of rows) {
    const key = row.sku.toLowerCase();
    const list = bySku.get(key) ?? [];
    list.push(row);
    bySku.set(key, list);
  }

  const result: NormalizedWorkbookRow[] = [];
  for (const list of bySku.values()) {
    if (list.length === 1) {
      result.push(list[0]!);
      continue;
    }
    // Prefer the row that has a price; otherwise the first row.
    // Rows with a usable price (false) sort before blank/zero rows (true).
    const [winner, ...rest] = [...list].sort(
      (a, b) => Number(a.priceIsBlankOrZero) - Number(b.priceIsBlankOrZero) || a.rowNumber - b.rowNumber,
    );
    result.push(winner!);
    for (const duplicate of rest) {
      duplicate.issues.push({
        code: "duplicate-in-workbook",
        message: `SKU ${duplicate.sku} also appears on another sheet; the first usable row was imported`,
        field: "sku",
      });
      duplicate.statusOverride = "duplicate";
    }
  }
  return result;
}
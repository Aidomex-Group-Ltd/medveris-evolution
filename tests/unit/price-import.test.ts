import { describe, expect, it } from "vitest";
import {
  detectHeaderRow,
  guessColumnMapping,
  parsePriceCell,
  planPriceImport,
  spreadsheetSafe,
  toCsv,
  uniqueHeaders,
  validatePriceImportRow,
  type ExistingPriceLine,
} from "@medveris/domain";

const UGX = { currency: "UGX" };

describe("header detection and mapping", () => {
  it("finds the header row below a title block and maps common headings", () => {
    const rows = [
      ["Facility tariff 2026"],
      [],
      ["Service Code", "Particulars", "Department", "UOM", "Unit Price (UGX)"],
      ["SRV-1", "Consultation", "OPD", "Visit", 20000],
    ];
    expect(detectHeaderRow(rows)).toBe(2);
    expect(guessColumnMapping(rows[2]!)).toEqual({ code: 0, name: 1, category: 2, unit: 3, price: 4 });
  });

  it("treats 'Unit price' as a price and keeps the first of a repeated heading", () => {
    expect(guessColumnMapping(["Description", "Unit", "Unit price", "Rate"])).toEqual({ name: 0, unit: 1, price: 2 });
    expect(uniqueHeaders(["Price", "price", ""])).toEqual(["Price", "price (2)", "Column 3"]);
  });

  it("returns -1 when no row looks like a header", () => {
    expect(detectHeaderRow([["a", "b"], [1, 2]])).toBe(-1);
  });
});

describe("price cells", () => {
  it.each([
    [12000, 12000],
    ["12000", 12000],
    ["12,000", 12000],
    ["1,234,567.50", 1234567.5],
    ["UGX 15,000", 15000],
    ["15,000/=", 15000],
    ["12 000", 12000],
    ["", null],
    [null, null],
    ["N/A", null],
  ])("reads %j as %j", (input, expected) => {
    expect(parsePriceCell(input)).toEqual({ ok: true, value: expected });
  });

  it.each(["12,5", "1.234,56", "1.2.3", "about 500", "abc"])("refuses ambiguous or non-numeric %j", (input) => {
    expect(parsePriceCell(input).ok).toBe(false);
  });
});

describe("row validation", () => {
  it("normalises spacing and keeps a blank price as no price, never zero", () => {
    const result = validatePriceImportRow({ code: "  LAB-01 ", name: "Full  blood count", category: "Lab", price: "" }, UGX);
    expect(result.ok).toBe(true);
    expect(result.row).toMatchObject({ code: "LAB-01", name: "Full blood count", price: null, currency: "UGX" });
    expect(result.warnings.join()).toMatch(/No price/);
  });

  it("rejects negative prices, a second currency, missing names and too many decimals", () => {
    expect(validatePriceImportRow({ name: "X ray", category: "Imaging", price: -1 }, UGX).issues).toContain("A price cannot be negative");
    expect(validatePriceImportRow({ name: "X ray", category: "Imaging", price: 1, currency: "KES" }, UGX).ok).toBe(false);
    expect(validatePriceImportRow({ name: "", category: "Imaging", price: 1 }, UGX).issues).toContain("Missing item name");
    expect(validatePriceImportRow({ name: "X ray", category: "Imaging", price: 10.5 }, UGX).ok).toBe(false);
  });

  it("uses the chosen default category only when the row has none", () => {
    expect(validatePriceImportRow({ name: "X ray", price: 1 }, UGX).issues).toContain("Missing category");
    expect(validatePriceImportRow({ name: "X ray", price: 1 }, { ...UGX, defaultCategory: "Imaging" }).row.category).toBe("Imaging");
  });
});

describe("import planning", () => {
  const existing: ExistingPriceLine[] = [
    { id: "a", sourceItemCode: "OPD-1", masterPriceCode: null, name: "Consultation", category: "OPD", unit: "Visit", price: 20000, pricingClass: "approved_operational" },
    { id: "b", sourceItemCode: null, masterPriceCode: "PHM-0036", name: "Paracetamol 500 mg tablet", category: "Pharmacy", unit: "Tablet", price: 100, pricingClass: "approved_operational" },
    { id: "c", sourceItemCode: null, masterPriceCode: null, name: "Dressing", category: "Nursing", unit: null, price: 5000, pricingClass: "approved_operational" },
  ];
  const rows = [
    { rowNumber: 2, raw: { code: "opd-1", name: "Consultation", category: "OPD", unit: "Visit", price: 25000 } },
    { rowNumber: 3, raw: { code: "PHM-0036", name: "Paracetamol 500 mg tablet", category: "Pharmacy", unit: "Tablet", price: 100 } },
    { rowNumber: 4, raw: { code: "LAB-9", name: "Malaria RDT", category: "Lab", price: "" } },
    { rowNumber: 5, raw: { code: "LAB-9", name: "Malaria RDT again", category: "Lab", price: 3000 } },
    { rowNumber: 6, raw: { name: "Dressing", category: "Nursing", price: 6000 } },
    { rowNumber: 7, raw: { name: "", category: "Lab", price: 1 } },
  ];
  const plan = (mode: "create" | "add_missing" | "update_matching" | "new_version") =>
    planPriceImport(rows, mode === "create" ? [] : existing, { mode, context: UGX, pricingClass: "approved_operational" });

  it("matches by code case-insensitively, flags duplicates and invalid rows", () => {
    const { rows: out, summary } = plan("new_version");
    expect(out.map((row) => row.outcome)).toEqual(["update", "unchanged", "new", "duplicate", "new", "invalid"]);
    expect(out[0]!.matchedLineId).toBe("a");
    expect(summary).toMatchObject({ total: 6, valid: 4, invalid: 1, duplicates: 1, missingPrice: 1, new: 2, updated: 1, unchanged: 1, possibleMatches: 1 });
  });

  it("never merges by name: a same-named line without a code match is new, with a possible-match note", () => {
    const dressing = plan("new_version").rows.find((row) => row.rowNumber === 6)!;
    expect(dressing.outcome).toBe("new");
    expect(dressing.messages.join()).toMatch(/Possible match with "Dressing"/);
  });

  it("puts unpriced rows in the reference class", () => {
    const rdt = plan("create").rows.find((row) => row.rowNumber === 4)!;
    expect(rdt).toMatchObject({ outcome: "new", pricingClass: "indicative_reference" });
  });

  it("add_missing skips matches; update_matching skips rows not in the list", () => {
    expect(plan("add_missing").rows.map((row) => row.outcome)).toEqual(["skip", "skip", "new", "duplicate", "new", "invalid"]);
    expect(plan("update_matching").rows.map((row) => row.outcome)).toEqual(["update", "unchanged", "skip", "duplicate", "skip", "invalid"]);
  });
});

describe("report export", () => {
  it("neutralises cells a spreadsheet would run as formulas", () => {
    expect(spreadsheetSafe("=HYPERLINK(\"x\")")).toBe("'=HYPERLINK(\"x\")");
    expect(spreadsheetSafe("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(toCsv([["a,b", "=1+1"], [1, null]])).toBe('"a,b",\'=1+1\r\n1,');
  });
});

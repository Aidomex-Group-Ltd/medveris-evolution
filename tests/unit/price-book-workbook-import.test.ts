import { describe, expect, it } from "vitest";
import { readXlsx, cellText, cellNumber } from "../../apps/api/src/lib/xlsx.js";
import { normalizeWorkbook } from "../../apps/api/src/services/price-book-workbook-import.js";

/**
 * Unit tests for the workbook reader and the row normalizer. They build small
 * in-memory workbooks with the same stored-ZIP writer used by the integration
 * tests, so they exercise the real parser without needing the asset file.
 */

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function colLetter(n: number): string {
  let s = "";
  let x = n;
  while (x > 0) {
    const r = (x - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s;
}

function esc(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function sheetXml(rows: (string | number | null)[][]): string {
  let out = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>';
  rows.forEach((row, rIdx) => {
    const cells = row.map((value, cIdx) => {
      const ref = `${colLetter(cIdx + 1)}${rIdx + 1}`;
      if (value === null || value === "") return "";
      if (typeof value === "number") return `<c r="${ref}"><v>${value}</v></c>`;
      return `<c r="${ref}" t="inlineStr"><is><t>${esc(value)}</t></is></c>`;
    }).join("");
    out += `<row r="${rIdx + 1}">${cells}</row>`;
  });
  return `${out}</sheetData></worksheet>`;
}

function buildXlsx(sheets: Array<{ name: string; rows: (string | number | null)[][] }>): Uint8Array {
  const entries: Array<[string, Uint8Array]> = [];
  const ct = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
  ];
  sheets.forEach((_, i) => ct.push(`<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`));
  ct.push("</Types>");
  entries.push(["[Content_Types].xml", new TextEncoder().encode(ct.join(""))]);
  entries.push(["_rels/.rels", new TextEncoder().encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')]);
  const sheetEls = sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("");
  entries.push(["xl/workbook.xml", new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetEls}</sheets></workbook>`)]);
  const relEls = sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("");
  entries.push(["xl/_rels/workbook.xml.rels", new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relEls}</Relationships>`)]);
  sheets.forEach((s, i) => entries.push([`xl/worksheets/sheet${i + 1}.xml`, new TextEncoder().encode(sheetXml(s.rows))]));

  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const enc = new TextEncoder();
  for (const [name, data] of entries) {
    const nameBytes = enc.encode(name);
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const view = new DataView(local.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 0x0800, true);
    view.setUint16(8, 0, true); // stored
    view.setUint32(14, crc32(data), true);
    view.setUint32(18, data.length, true);
    view.setUint32(22, data.length, true);
    view.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    chunks.push(local);

    const cen = new Uint8Array(46 + nameBytes.length);
    const cview = new DataView(cen.buffer);
    cview.setUint32(0, 0x02014b50, true);
    cview.setUint16(4, 20, true);
    cview.setUint16(6, 20, true);
    cview.setUint16(8, 0x0800, true);
    cview.setUint32(16, crc32(data), true);
    cview.setUint32(20, data.length, true);
    cview.setUint32(24, data.length, true);
    cview.setUint16(28, nameBytes.length, true);
    cview.setUint32(42, offset, true);
    cen.set(nameBytes, 46);
    central.push(cen);
    offset += local.length;
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const eview = new DataView(eocd.buffer);
  eview.setUint32(0, 0x06054b50, true);
  eview.setUint16(8, entries.length, true);
  eview.setUint16(10, entries.length, true);
  eview.setUint32(12, centralSize, true);
  eview.setUint32(16, offset, true);
  const all = new Uint8Array(offset + centralSize + eocd.length);
  let pos = 0;
  for (const c of chunks) { all.set(c, pos); pos += c.length; }
  for (const c of central) { all.set(c, pos); pos += c.length; }
  all.set(eocd, pos);
  return all;
}

const CAT_HEADERS = ["SKU", "Source", "Department", "Category", "Item / Service", "Unit", "POS Unit Price (UGX)", "Reference Min (UGX)", "Reference Max (UGX)", "Pricing Status", "Practitioner Level", "Notes"];
const REVIEW_HEADERS = ["SKU", "Department", "Category", "Item / Service", "Unit", "Reference Min (UGX)", "Reference Max (UGX)", "POS Unit Price (UGX)", "Pricing Status", "Source"];

function workbook(catalogueRows: (string | number | null)[][], reviewRows: (string | number | null)[][]) {
  return buildXlsx([
    { name: "POS Catalogue", rows: [CAT_HEADERS, ...catalogueRows] },
    { name: "Price Review", rows: [REVIEW_HEADERS, ...reviewRows] },
    { name: "POS Sales Entry", rows: [["Date", "Receipt / Invoice No."]] },
    { name: "Read Me", rows: [["note"]] },
  ]);
}

describe("xlsx reader", () => {
  it("reads inline strings and numbers from a generated workbook", async () => {
    const buf = buildXlsx([
      { name: "POS Catalogue", rows: [["SKU", "Item / Service", "Unit", "POS Unit Price (UGX)"], ["X1", "Widget", "tablet", 1234]] },
    ]);
    const wb = await readXlsx(buf);
    const sheet = wb.sheets.find((s) => s.name === "POS Catalogue")!;
    const row = sheet.rows.find((r) => cellText(r, 1) === "X1")!;
    expect(cellText(row, 2)).toBe("Widget");
    expect(cellNumber(row, 4)).toBe(1234);
  });

  it("rejects a non-zip buffer", async () => {
    await expect(readXlsx(new TextEncoder().encode("not a zip"))).rejects.toThrow(/not a valid \.xlsx|end-of-central/);
  });
});

describe("workbook normalizer", () => {
  it("maps a priced catalogue row and a blank review row", async () => {
    const wb = await readXlsx(workbook(
      [["P1", "Test", "Pharmacy", "Medicines", "Priced item", "tablet", 2500, 1000, 3000, "Active", null, null]],
      [["R1", "Pharmacy", "Medicines", "Review item", "tablet", 500, 1500, null, "Review price", "Test"]],
    ));
    const { rows, structuralError } = normalizeWorkbook(wb.sheets);
    expect(structuralError).toBeNull();
    expect(rows).toHaveLength(2);

    const priced = rows.find((r) => r.sku === "P1")!;
    expect(priced.sellingPrice).toBe(2500);
    expect(priced.priceIsBlankOrZero).toBe(false);
    expect(priced.referenceMin).toBe(1000);
    expect(priced.issues).toHaveLength(0);

    const review = rows.find((r) => r.sku === "R1")!;
    expect(review.sellingPrice).toBeNull();
    expect(review.priceIsBlankOrZero).toBe(true);
    expect(review.issues.some((i) => i.code === "blank-price")).toBe(true);
  });

  it("treats a zero price as blank, never as a price", async () => {
    const wb = await readXlsx(workbook(
      [["Z1", "Test", "Pharmacy", "Medicines", "Zero item", "tablet", 0, 100, 200, "Active", null, null]],
      [],
    ));
    const { rows } = normalizeWorkbook(wb.sheets);
    const zero = rows.find((r) => r.sku === "Z1")!;
    expect(zero.sellingPrice).toBeNull();
    expect(zero.priceIsBlankOrZero).toBe(true);
    expect(zero.issues.some((i) => i.code === "zero-price")).toBe(true);
  });

  it("flags a missing unit as invalid", async () => {
    const wb = await readXlsx(workbook(
      [["N1", "Test", "Pharmacy", "Medicines", "No unit", "", 1000, 100, 200, "Active", null, null]],
      [],
    ));
    const { rows } = normalizeWorkbook(wb.sheets);
    const noUnit = rows.find((r) => r.sku === "N1")!;
    expect(noUnit.issues.some((i) => i.code === "missing-unit")).toBe(true);
  });

  it("deduplicates SKUs across sheets, preferring the row with a price", async () => {
    const wb = await readXlsx(workbook(
      [["D1", "Test", "Pharmacy", "Medicines", "Catalogue priced", "tablet", 3000, 1000, 2000, "Active", null, null]],
      [["D1", "Pharmacy", "Medicines", "Review row", "tablet", 500, 1500, null, "Review price", "Test"]],
    ));
    const { rows } = normalizeWorkbook(wb.sheets);
    expect(rows).toHaveLength(1); // one row per SKU
    const d1 = rows[0]!;
    expect(d1.sellingPrice).toBe(3000); // the priced row wins
  });

  it("requires both sheets", async () => {
    const wb = await readXlsx(buildXlsx([
      { name: "POS Catalogue", rows: [CAT_HEADERS, ["X1", "Test", "Pharmacy", "Medicines", "Item", "tablet", 100, 1, 2, "Active", null, null]] },
      { name: "Read Me", rows: [["note"]] },
    ]));
    const { structuralError } = normalizeWorkbook(wb.sheets);
    expect(structuralError).toMatch(/Price Review/);
  });
});

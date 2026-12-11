import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { detectHeaderRow, guessColumnMapping } from "@medveris/domain";
import { parseCsv, readSpreadsheet, readXlsx, SpreadsheetError } from "../spreadsheet";
import { mappedRows } from "../../components/price-import/PriceImportWizard";

/** A minimal zip writer: stored or deflated entries, enough to build a real .xlsx in memory. */
function zip(files: Record<string, string>, deflate = true): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const raw = encoder.encode(text);
    const data = deflate ? new Uint8Array(deflateRawSync(raw)) : raw;
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, deflate ? 8 : 0, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, deflate ? 8 : 0, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, centrals.length, true);
  ev.setUint16(10, centrals.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + 22);
  let at = 0;
  for (const part of [...locals, ...centrals, end]) { out.set(part, at); at += part.length; }
  return out;
}

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

function workbook(deflate = true) {
  return zip({
    "xl/workbook.xml": `<workbook ${NS}><sheets><sheet name="ReadMe" sheetId="1" r:id="rId1"/><sheet name="Prices" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>`,
    "xl/sharedStrings.xml": `<sst ${NS}><si><t>Service Code</t></si><si><t>Particulars</t></si><si><t>Department</t></si><si><r><t>Unit </t></r><r><t>Price</t></r></si><si><t>Consultation</t></si><si><t>OPD</t></si></sst>`,
    "xl/worksheets/sheet1.xml": `<worksheet ${NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Read me first</t></is></c></row></sheetData></worksheet>`,
    "xl/worksheets/sheet2.xml": `<worksheet ${NS}><sheetData>
      <row r="1"><c r="A1" t="inlineStr"><is><t>Tariff 2026</t></is></c></row>
      <row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="s"><v>1</v></c><c r="C3" t="s"><v>2</v></c><c r="E3" t="s"><v>3</v></c></row>
      <row r="4"><c r="A4" t="str"><f>"OPD-"&amp;1</f><v>OPD-1</v></c><c r="B4" t="s"><v>4</v></c><c r="C4" t="s"><v>5</v></c><c r="E4"><f>10000*2</f><v>20000</v></c></row>
      <row r="5"></row>
      <row r="6"><c r="B6" t="inlineStr"><is><t>Dressing</t></is></c><c r="C6" t="inlineStr"><is><t>Nursing</t></is></c></row>
    </sheetData></worksheet>`,
  }, deflate);
}

describe("readXlsx", () => {
  it.each([true, false])("reads sheets, shared and inline strings, and cached formula values (deflate=%s)", async (deflate) => {
    const sheets = await readXlsx(workbook(deflate));
    expect(sheets.map((sheet) => sheet.name)).toEqual(["ReadMe", "Prices"]);
    const prices = sheets[1]!;
    // Row positions match the workbook: index 3 is sheet row 4.
    expect(prices.rows[2]).toEqual(["Service Code", "Particulars", "Department", null, "Unit Price"]);
    expect(prices.rows[3]).toEqual(["OPD-1", "Consultation", "OPD", null, 20000]);
    expect(detectHeaderRow(prices.rows)).toBe(2);
    const mapping = guessColumnMapping(prices.rows[2]!);
    expect(mapping).toEqual({ code: 0, name: 1, category: 2, price: 4 });
    expect(mappedRows(prices, 2, mapping)).toEqual([
      { rowNumber: 4, values: { code: "OPD-1", name: "Consultation", category: "OPD", price: 20000 } },
      { rowNumber: 6, values: { code: null, name: "Dressing", category: "Nursing", price: null } },
    ]);
  });

  it("refuses damaged, empty and old-format files with a clear message", async () => {
    await expect(readXlsx(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]))).rejects.toBeInstanceOf(SpreadsheetError);
    await expect(readSpreadsheet(Object.assign(new Blob([]), { name: "empty.csv" }))).rejects.toThrow(/empty/);
    await expect(readSpreadsheet(Object.assign(new Blob(["abc"]), { name: "old.xls" }))).rejects.toThrow(/\.xls/);
  });
});

describe("parseCsv", () => {
  it("handles quotes, embedded commas and newlines, semicolons, and keeps blank rows for numbering", () => {
    expect(parseCsv('Code,Name,Price\r\nA1,"Dressing, large",1000\r\n\r\nA2,"Two\nlines","5,000"')).toEqual([
      ["Code", "Name", "Price"], ["A1", "Dressing, large", "1000"], [""], ["A2", "Two\nlines", "5,000"],
    ]);
    expect(parseCsv("Code;Name;Price\nA1;X;12,5")).toEqual([["Code", "Name", "Price"], ["A1", "X", "12,5"]]);
  });
});

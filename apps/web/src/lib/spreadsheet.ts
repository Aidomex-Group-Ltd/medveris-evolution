/**
 * Read a price-list workbook in the browser: .xlsx or .csv, values only.
 *
 * An .xlsx file is a zip of XML parts. This reader unpacks it with the browser's own
 * DecompressionStream and takes each cell's stored value: formulas are never evaluated (their cached
 * result is used), and macros, links and embedded objects are ignored. Nothing is uploaded: the
 * caller maps the rows and sends them to the API as JSON.
 */

export type CellValue = string | number | boolean | null;

export interface Sheet {
  name: string;
  rows: CellValue[][];
}

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_PART_BYTES = 120 * 1024 * 1024;
export const MAX_SHEET_ROWS = 20_001;

export class SpreadsheetError extends Error {}

export async function readSpreadsheet(file: Blob & { name?: string }): Promise<Sheet[]> {
  if (file.size === 0) throw new SpreadsheetError("The file is empty.");
  if (file.size > MAX_FILE_BYTES) throw new SpreadsheetError("The file is larger than 20 MB. Split it, or save only the price sheet.");
  const name = (file.name ?? "").toLowerCase();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (name.endsWith(".xlsx") || isZip) {
    if (!isZip) throw new SpreadsheetError("This is not a valid .xlsx workbook. Save it again from Excel, or export it as CSV.");
    return readXlsx(bytes);
  }
  if (name.endsWith(".xls")) throw new SpreadsheetError("Old .xls workbooks are not supported. Save the file as .xlsx or CSV.");
  const text = new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, "");
  return [{ name: "CSV", rows: parseCsv(text) }];
}

// ------------------------------------------------------------------ CSV

/** RFC 4180 CSV with quoted fields; a semicolon or tab separator is detected from the first line. */
export function parseCsv(text: string): CellValue[][] {
  const firstLine = text.slice(0, text.search(/\r?\n/) === -1 ? text.length : text.search(/\r?\n/));
  const counts = [",", ";", "\t"].map((sep) => firstLine.split(sep).length);
  const separator = [",", ";", "\t"][counts.indexOf(Math.max(...counts))]!;
  const rows: CellValue[][] = [];
  let row: CellValue[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') { field += '"'; index++; } else quoted = false;
      } else field += char;
    } else if (char === '"' && field === "") quoted = true;
    else if (char === separator) { row.push(field); field = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      if (rows.length > MAX_SHEET_ROWS) throw new SpreadsheetError("The file has more than 20,000 rows. Split it into smaller files.");
    } else field += char;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  // Blank rows are kept so row numbers in reports match the file; the importer skips them.
  return rows;
}

// ------------------------------------------------------------------ zip

interface ZipEntry { name: string; method: number; compressedSize: number; size: number; offset: number }

function u16(view: DataView, at: number) { return view.getUint16(at, true); }
function u32(view: DataView, at: number) { return view.getUint32(at, true); }

function zipEntries(bytes: Uint8Array): Map<string, ZipEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 65_535); at--) {
    if (u32(view, at) === 0x06054b50) { end = at; break; }
  }
  if (end < 0) throw new SpreadsheetError("This workbook is damaged or not an .xlsx file.");
  const count = u16(view, end + 10);
  let at = u32(view, end + 16);
  const entries = new Map<string, ZipEntry>();
  const decoder = new TextDecoder();
  for (let index = 0; index < count; index++) {
    if (at + 46 > bytes.length || u32(view, at) !== 0x02014b50) throw new SpreadsheetError("This workbook is damaged.");
    const nameLength = u16(view, at + 28);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    entries.set(name, {
      name,
      method: u16(view, at + 10),
      compressedSize: u32(view, at + 20),
      size: u32(view, at + 24),
      offset: u32(view, at + 42),
    });
    at += 46 + nameLength + u16(view, at + 30) + u16(view, at + 32);
  }
  return entries;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Response(data as unknown as BodyInit).body!.pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function zipText(bytes: Uint8Array, entries: Map<string, ZipEntry>, name: string): Promise<string | null> {
  const entry = entries.get(name);
  if (!entry) return null;
  if (entry.size > MAX_PART_BYTES) throw new SpreadsheetError("A sheet in this workbook is too large to read in the browser.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (u32(view, entry.offset) !== 0x04034b50) throw new SpreadsheetError("This workbook is damaged.");
  const start = entry.offset + 30 + u16(view, entry.offset + 26) + u16(view, entry.offset + 28);
  const raw = bytes.subarray(start, start + entry.compressedSize);
  let data: Uint8Array;
  if (entry.method === 0) data = raw;
  else if (entry.method === 8) data = await inflateRaw(raw);
  else throw new SpreadsheetError("This workbook uses a compression Medveris cannot read. Save it again from Excel.");
  return new TextDecoder("utf-8").decode(data);
}

// ------------------------------------------------------------------ xlsx

function parseXml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new SpreadsheetError("This workbook is damaged.");
  return doc;
}

function byLocalName(parent: Document | Element, name: string): Element[] {
  return Array.from(parent.getElementsByTagNameNS("*", name));
}

function textOf(element: Element): string {
  return byLocalName(element, "t").map((node) => node.textContent ?? "").join("");
}

function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref.toUpperCase())?.[0] ?? "";
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

function relationshipId(sheet: Element): string | null {
  for (const attribute of Array.from(sheet.attributes)) {
    if (attribute.localName === "id" && attribute.name !== "sheetId") return attribute.value;
  }
  return null;
}

function resolveTarget(target: string): string {
  const clean = target.replace(/^\/+/, "");
  return clean.startsWith("xl/") ? clean : `xl/${clean.replace(/^\.\//, "")}`;
}

export async function readXlsx(bytes: Uint8Array): Promise<Sheet[]> {
  const entries = zipEntries(bytes);
  const workbookXml = await zipText(bytes, entries, "xl/workbook.xml");
  if (!workbookXml) throw new SpreadsheetError("This file is not an Excel workbook.");
  const relsXml = await zipText(bytes, entries, "xl/_rels/workbook.xml.rels");
  const targets = new Map<string, string>();
  if (relsXml) {
    for (const rel of byLocalName(parseXml(relsXml), "Relationship")) {
      targets.set(rel.getAttribute("Id") ?? "", resolveTarget(rel.getAttribute("Target") ?? ""));
    }
  }
  const sharedXml = await zipText(bytes, entries, "xl/sharedStrings.xml");
  const shared = sharedXml ? byLocalName(parseXml(sharedXml), "si").map(textOf) : [];

  const sheets: Sheet[] = [];
  for (const sheet of byLocalName(parseXml(workbookXml), "sheet")) {
    const name = sheet.getAttribute("name") ?? `Sheet ${sheets.length + 1}`;
    const target = targets.get(relationshipId(sheet) ?? "") ?? `xl/worksheets/sheet${sheets.length + 1}.xml`;
    const xml = await zipText(bytes, entries, target);
    if (!xml) continue;
    const rows: CellValue[][] = [];
    for (const rowElement of byLocalName(parseXml(xml), "row")) {
      const rowNumber = Number(rowElement.getAttribute("r") ?? rows.length + 1);
      const cells: CellValue[] = [];
      for (const cell of byLocalName(rowElement, "c")) {
        const ref = cell.getAttribute("r");
        const column = ref ? columnIndex(ref) : cells.length;
        const type = cell.getAttribute("t");
        const stored = byLocalName(cell, "v")[0]?.textContent ?? null;
        let value: CellValue = null;
        if (type === "s") value = stored === null ? null : (shared[Number(stored)] ?? null);
        else if (type === "inlineStr") value = textOf(cell);
        else if (type === "str" || type === "e") value = stored;
        else if (type === "b") value = stored === "1";
        else if (stored !== null && stored !== "") value = Number.isFinite(Number(stored)) ? Number(stored) : stored;
        cells[column] = value;
      }
      for (let index = 0; index < cells.length; index++) if (cells[index] === undefined) cells[index] = null;
      // Keep blank rows' positions so row numbers in reports match the workbook.
      while (rows.length < rowNumber - 1) rows.push([]);
      rows.push(cells);
      if (rows.length > MAX_SHEET_ROWS) throw new SpreadsheetError(`Sheet "${name}" has more than 20,000 rows. Split it into smaller files.`);
    }
    sheets.push({ name, rows });
  }
  if (!sheets.length) throw new SpreadsheetError("No worksheets were found in this workbook.");
  return sheets;
}

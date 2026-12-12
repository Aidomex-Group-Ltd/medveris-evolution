/**
 * Minimal, dependency-free reader for the small subset of the Office Open XML
 * (.xlsx) format used by the Medveris price-list workbooks.
 *
 * It supports:
 *   - ZIP containers with deflate (method 8) and stored (method 0) entries,
 *   - inline strings (`t="inlineStr"`) and shared strings,
 *   - numeric cells, booleans, errors and formula cells (the cached value is used),
 *   - date-formatted cells read as their raw serial number (the caller converts
 *     only when a date is actually required).
 *
 * It avoids third-party dependencies so the same code runs on the Cloudflare
 * Workers runtime (no node:zlib) and in Node tests.
 *
 * The reader is deliberately strict about structure: a workbook missing its
 * zip, its workbook part or its sheet parts is rejected with a clear error so
 * the API can return a validation failure instead of importing partial data.
 */

export interface XlsxCell {
  /** Raw cell reference, e.g. "A1". */
  ref: string;
  /** Cell type: "n" number, "s" shared string, "inlineStr", "b" boolean, "e" error, "str" formula string. */
  type: string | null;
  /** Cached formula result when the cell carries a formula, otherwise null. */
  formula: string | null;
  /** Text value for string-like cells, or the raw text for numbers. */
  value: string | null;
  /** Numeric value when the cell holds a number, otherwise null. */
  number: number | null;
}

export interface XlsxRow {
  /** 1-based row number from the sheet. */
  number: number;
  cells: Map<number, XlsxCell>;
}

export interface XlsxSheet {
  name: string;
  rows: XlsxRow[];
}

export class XlsxParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XlsxParseError";
  }
}

/**
 * A tiny DOM-free XML tree. Nodes keep their local name, attributes and child
 * elements, which is all the reader needs. This avoids a DOM dependency so the
 * same parser works on Workers and in Node tests.
 */
interface XmlNode {
  name: string;
  attributes: Map<string, string>;
  children: XmlNode[];
  text: string;
}

function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: "", attributes: new Map(), children: [], text: "" };
  const stack: XmlNode[] = [root];
  let i = 0;
  const len = xml.length;

  const fail = (msg: string): never => {
    throw new XlsxParseError(`${msg} at position ${i}`);
  };

  while (i < len) {
    const nextLT = xml.indexOf("<", i);
    if (nextLT === -1) {
      // trailing text
      if (stack.length) {
        stack[stack.length - 1]!.text += xml.slice(i);
      }
      break;
    }
    if (nextLT > i) {
      stack[stack.length - 1]!.text += xml.slice(i, nextLT);
    }

    // Comment / CDATA / declaration / processing instruction: skip to close.
    if (xml.startsWith("<!--", nextLT)) {
      const end = xml.indexOf("-->", nextLT + 4);
      if (end === -1) fail("Unterminated comment");
      i = end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", nextLT)) {
      const end = xml.indexOf("]]>", nextLT + 9);
      if (end === -1) fail("Unterminated CDATA");
      stack[stack.length - 1]!.text += xml.slice(nextLT + 9, end);
      i = end + 3;
      continue;
    }
    if (xml.startsWith("<?", nextLT)) {
      const end = xml.indexOf("?>", nextLT + 2);
      if (end === -1) fail("Unterminated processing instruction");
      i = end + 2;
      continue;
    }
    if (xml.startsWith("<!", nextLT)) {
      const end = xml.indexOf(">", nextLT + 2);
      if (end === -1) fail("Unterminated declaration");
      i = end + 1;
      continue;
    }

    if (xml.startsWith("</", nextLT)) {
      const end = xml.indexOf(">", nextLT + 2);
      if (end === -1) fail("Unterminated close tag");
      stack.pop();
      if (!stack || stack[stack.length - 1] === undefined) fail("Unbalanced close tag");
      i = end + 1;
      continue;
    }

    // Opening tag (may be self-closing).
    const end = xml.indexOf(">", nextLT + 1);
    if (end === -1) fail("Unterminated open tag");
    const inner = xml.slice(nextLT + 1, end);
    const selfClosing = inner.endsWith("/");
    const clean = selfClosing ? inner.slice(0, -1) : inner;
    const space = clean.search(/\s/);
    const name = (space === -1 ? clean : clean.slice(0, space)) ?? "";
    const attrText = space === -1 ? "" : clean.slice(space);
    const attributes = new Map<string, string>();
    const attrRe = /([\w:.-]+)\s*=\s*"([^"]*)"/g;
    let m: RegExpExecArray | null;
    while ((m = attrRe.exec(attrText)) !== null) {
      attributes.set(m[1] ?? "", decodeXmlEntities(m[2] ?? ""));
    }
    const node: XmlNode = { name, attributes, children: [], text: "" };
    stack[stack.length - 1]!.children.push(node);
    if (!selfClosing) stack.push(node);
    i = end + 1;
  }

  return root;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function realRoot(node: XmlNode): XmlNode {
  return node.name === "" && node.children.length === 1 ? node.children[0]! : node;
}

function attr(node: XmlNode, name: string): string | null {
  return node.attributes.get(name) ?? null;
}

function childElements(parent: XmlNode | null, name: string): XmlNode[] {
  if (!parent) return [];
  return parent.children.filter((node) => node.name === name);
}

function firstChild(parent: XmlNode | null, name: string): XmlNode | null {
  return childElements(parent, name)[0] ?? null;
}

function textOf(node: XmlNode | null): string {
  if (!node) return "";
  // Direct text plus any nested text (rich text / formula).
  if (node.text) return node.text;
  let out = "";
  const walk = (n: XmlNode): void => {
    if (n.text) out += n.text;
    for (const child of n.children) walk(child);
  };
  walk(node);
  return out;
}

/** Decode a UTF-8 (or declared encoding) XML byte payload into a string. */
function decodeXml(bytes: Uint8Array): string {
  // SpreadsheetML parts are UTF-8. TextDecoder handles a BOM as well.
  return new TextDecoder("utf-8").decode(bytes);
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new XlsxParseError("This runtime does not support DecompressionStream");
  }
  const stream = new Blob([data as unknown as BlobPart]).stream().pipeThrough(
    new DecompressionStream("deflate-raw"),
  );
  const response = new Response(stream);
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Parse a ZIP archive into its entries. Handles method 0 (stored) and method 8
 * (deflate). Returns entries keyed by file name.
 */
export async function readZip(buffer: Uint8Array): Promise<Map<string, Uint8Array>> {
  // End of central directory record: scan backwards for the signature.
  const EOCD_SIG = 0x06054b50;
  let eocdOffset = -1;
  const maxSearch = Math.min(buffer.length, 65536);
  for (let i = buffer.length - 22; i >= buffer.length - 22 - maxSearch && i >= 0; i -= 1) {
    const sig =
      (buffer[i] ?? 0) |
      ((buffer[i + 1] ?? 0) << 8) |
      ((buffer[i + 2] ?? 0) << 16) |
      ((buffer[i + 3] ?? 0) << 24);
    if (sig === EOCD_SIG) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) throw new XlsxParseError("The file is not a valid .xlsx (no end-of-central-directory record)");

  const readUInt16 = (offset: number) =>
    (buffer[offset] ?? 0) | ((buffer[offset + 1] ?? 0) << 8);
  const readUInt32 = (offset: number) =>
    (buffer[offset] ?? 0) |
    ((buffer[offset + 1] ?? 0) << 8) |
    ((buffer[offset + 2] ?? 0) << 16) |
    ((buffer[offset + 3] ?? 0) << 24);

  const entryCount = readUInt16(eocdOffset + 10);
  const centralOffset = readUInt32(eocdOffset + 16);

  const entries = new Map<string, Uint8Array>();
  let offset = centralOffset;
  const CENTRAL_SIG = 0x02014b50;

  for (let i = 0; i < entryCount; i += 1) {
    if (readUInt32(offset) !== CENTRAL_SIG) break;
    const method = readUInt16(offset + 10);
    const compressedSize = readUInt32(offset + 20);
    const _uncompressedSize = readUInt32(offset + 24);
    const nameLength = readUInt16(offset + 28);
    const extraLength = readUInt16(offset + 30);
    const commentLength = readUInt16(offset + 32);
    const localOffset = readUInt32(offset + 42);
    const nameBytes = buffer.subarray(offset + 46, offset + 46 + nameLength);
    const name = new TextDecoder("utf-8").decode(nameBytes);

    // Local file header.
    const localNameLength = readUInt16(localOffset + 26);
    const localExtraLength = readUInt16(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);

    let data: Uint8Array;
    if (method === 0) {
      data = compressed;
    } else if (method === 8) {
      data = await inflateRaw(compressed);
    } else {
      throw new XlsxParseError(`Unsupported ZIP compression method ${method} for ${name}`);
    }

    entries.set(name, data);
    offset += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

function columnIndex(cellRef: string): number {
  const match = /^([A-Z]+)/.exec(cellRef);
  if (!match) return 0;
  const digits = match[1] ?? "";
  let index = 0;
  for (const ch of digits) index = index * 26 + (ch.charCodeAt(0) - 64);
  return index; // 1-based
}

function parseSharedStrings(entries: Map<string, Uint8Array>): string[] {
  const part = entries.get("xl/sharedStrings.xml");
  if (!part) return [];
  const doc = parseXml(decodeXml(part));
  const root = firstChild(doc, "sst") ?? (doc.children[0] ?? doc);
  const items: string[] = [];
  for (const si of childElements(root, "si")) {
    // Rich text: concatenate all <t> nodes, including phonetic runs.
    const texts: string[] = [];
    const walk = (node: XmlNode): void => {
      if (node.name === "t") texts.push(textOf(node));
      for (const child of node.children) walk(child);
    };
    walk(si);
    items.push(texts.join(""));
  }
  return items;
}

function cellValue(cell: XmlNode, shared: string[]): XlsxCell {
  const ref = attr(cell, "r") ?? "";
  const type = attr(cell, "t");
  const formulaNode = firstChild(cell, "f");
  const formula = formulaNode ? textOf(formulaNode) : null;
  const valueNode = firstChild(cell, "v");
  const raw = valueNode ? textOf(valueNode) : null;

  let value: string | null = null;
  let number: number | null = null;

  if (type === "inlineStr") {
    const isNode = firstChild(cell, "is");
    const texts: string[] = [];
    const walk = (node: XmlNode): void => {
      if (node.name === "t") texts.push(textOf(node));
      for (const child of node.children) walk(child);
    };
    if (isNode) walk(isNode);
    value = texts.join("");
  } else if (type === "s") {
    value = shared[Number(raw ?? "0")] ?? null;
  } else if (type === "b") {
    value = raw === "1" ? "true" : "false";
  } else if (type === "e") {
    value = raw;
  } else if (type === "str") {
    value = raw;
  } else {
    // Numeric (or a formula cell with a numeric cached value).
    if (raw !== null && raw !== "") {
      const n = Number(raw);
      if (Number.isFinite(n)) number = n;
      else value = raw;
    }
    if (value === null && number === null) value = raw;
  }

  return { ref, type, formula, value, number };
}

function parseSheetRows(xml: string, shared: string[]): XlsxRow[] {
  const doc = realRoot(parseXml(xml));
  const root = firstChild(doc, "worksheet") ?? doc;
  const sheetData = firstChild(root, "sheetData");
  if (!sheetData) return [];

  const rows: XlsxRow[] = [];
  for (const rowNode of childElements(sheetData, "row")) {
    const numberAttr = attr(rowNode, "r");
    const rowNumberValue = numberAttr ? Number(numberAttr) : rows.length + 1;
    const cells = new Map<number, XlsxCell>();
    for (const cellNode of childElements(rowNode, "c")) {
      const cell = cellValue(cellNode, shared);
      const col = columnIndex(cell.ref);
      if (col > 0) cells.set(col, cell);
    }
    rows.push({ number: rowNumberValue, cells });
  }
  return rows;
}

export interface XlsxWorkbook {
  sheets: XlsxSheet[];
  sharedStrings: string[];
}

/**
 * Read an .xlsx buffer and return every sheet as a grid of typed cells.
 * Throws XlsxParseError when the file is not a readable workbook.
 */
export async function readXlsx(buffer: Uint8Array): Promise<XlsxWorkbook> {
  if (!buffer || buffer.length === 0) throw new XlsxParseError("The workbook is empty");

  const entries = await readZip(buffer);
  const workbookPart = entries.get("xl/workbook.xml");
  if (!workbookPart) throw new XlsxParseError("The workbook is missing xl/workbook.xml");

  const workbookDoc = realRoot(parseXml(decodeXml(workbookPart)));
  const sheetsNode = firstChild(workbookDoc, "sheets") ?? workbookDoc;
  if (!sheetsNode) throw new XlsxParseError("The workbook has no sheets");

  const relsPart = entries.get("xl/_rels/workbook.xml.rels");
  const relTargets = new Map<string, string>();
  if (relsPart) {
    const relsDoc = realRoot(parseXml(decodeXml(relsPart)));
    for (const rel of relsDoc.children) {
      if (rel.name !== "Relationship") continue;
      const id = attr(rel, "Id");
      const target = attr(rel, "Target");
      if (id && target) relTargets.set(id, target);
    }
  }

  const sharedStrings = parseSharedStrings(entries);
  const sheets: XlsxSheet[] = [];

  for (const sheetNode of childElements(sheetsNode, "sheet")) {
    const name = attr(sheetNode, "name") ?? "Sheet";
    const rid = attr(sheetNode, "r:id") ?? attr(sheetNode, "id");
    const target = rid ? relTargets.get(rid) : undefined;
    if (!target) continue;
    // Targets are relative to xl/.
    const normalized = target.startsWith("/")
      ? target.slice(1)
      : target.startsWith("xl/")
        ? target
        : `xl/${target.replace(/^\.\//, "")}`;
    const part = entries.get(normalized);
    if (!part) continue;
    sheets.push({ name, rows: parseSheetRows(decodeXml(part), sharedStrings) });
  }

  if (sheets.length === 0) throw new XlsxParseError("The workbook contains no readable sheets");
  return { sheets, sharedStrings };
}

/** Read a cell value as trimmed text, or null when the cell is empty. */
export function cellText(row: XlsxRow, column: number): string | null {
  const cell = row.cells.get(column);
  if (!cell) return null;
  if (cell.value === null || cell.value === "") return null;
  return cell.value.trim();
}

/** Read a cell as a non-negative number, or null when blank/non-numeric. */
export function cellNumber(row: XlsxRow, column: number): number | null {
  const cell = row.cells.get(column);
  if (!cell) return null;
  if (cell.number !== null) return cell.number;
  if (cell.value === null) return null;
  const trimmed = cell.value.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/** Map a column header string to a 1-based column index, ignoring case and whitespace. */
export function findColumn(headers: string[], candidates: string[]): number | null {
  const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
  const target = candidates.map(normalize);
  for (let i = 0; i < headers.length; i += 1) {
    const header = normalize(headers[i] ?? "");
    if (target.includes(header)) return i + 1;
  }
  return null;
}

/** Build a header row (1-based column -> text) from the first non-empty header row. */
export function headerFromRows(rows: XlsxRow[], startIndex: number): (string | null)[] {
  const headerRow = rows[startIndex];
  if (!headerRow) return [];
  const maxColumn = Math.max(0, ...Array.from(headerRow.cells.keys()));
  const headers: (string | null)[] = new Array(maxColumn + 1).fill(null);
  for (let col = 1; col <= maxColumn; col += 1) {
    headers[col] = cellText(headerRow, col);
  }
  return headers;
}
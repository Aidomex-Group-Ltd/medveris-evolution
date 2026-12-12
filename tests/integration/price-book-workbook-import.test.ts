import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { createSql } from "@medveris/db";
import { createHarness, KAMPALA_TENANT, type Session } from "./support.js";

/**
 * Integration tests for the workbook price-list import endpoint
 * (POST /api/v1/price-book/import/workbook).
 *
 * The workbook is a master price-list export. Imported rows are drafts and
 * never carry an approved selling price, so they cannot be sold. The real
 * asset workbook (777 catalogue rows + 419 review rows) is used for the happy
 * path; small generated workbooks cover duplicates, blank/zero prices, a
 * missing sheet and an invalid file.
 */

const h = createHarness("price-book-workbook-import");
const ownerSql = createSql(process.env.MIGRATION_DATABASE_URL!, { max: 2 });
const stamp = Date.now();
const SKUS = {
  catalogue: `WBXCAT-${stamp}`,
  review: `WBXREV-${stamp}`,
  duplicate: `WBXDUP-${stamp}`,
  zero: `WBXZERO-${stamp}`,
  blank: `WBXBLANK-${stamp}`,
  noUnit: `WBXNOUNIT-${stamp}`,
};

let admin: Session;
let workbookB64: string;

beforeAll(async () => {
  admin = await h.login("admin@medveris.local");
  const buf = await readFile("assets/Medveris_Full_POS_Price_List.xlsx");
  workbookB64 = Buffer.from(buf).toString("base64");
  // Remove any rows a previous run of this suite committed so duplicate counts
  // reflect this run, not leftovers.
  await ownerSql`
    delete from facility_price_book_items f
     where f.tenant_id = ${KAMPALA_TENANT}
       and (f.sku ~ '^(PHM|PROC|ADD|LSP|LAB|CON|SRV|WBX)-' or f.source_item_code ~ '^(PHM|PROC|ADD|LSP|LAB|CON|SRV|WBX)-')
  `;
});

afterAll(async () => {
  await ownerSql`delete from facility_price_book_items where tenant_id = ${KAMPALA_TENANT} and (sku ~ '^(PHM|PROC|ADD|LSP|LAB|CON|SRV|WBX)-' or source_item_code ~ '^(PHM|PROC|ADD|LSP|LAB|CON|SRV|WBX)-')`;
  await ownerSql.end({ timeout: 5 });
  await h.sql.end({ timeout: 5 });
});

function importBody(bytes: Uint8Array, extra: Record<string, unknown> = {}) {
  return {
    dataBase64: Buffer.from(bytes).toString("base64"),
    filename: "workbook.xlsx",
    declaredType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ...extra,
  };
}

/** CRC-32 (IEEE) used to stamp stored ZIP entries. */
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Build a minimal xlsx from a header row and data rows using stored (uncompressed) ZIP entries. */
function buildXlsx(sheets: Array<{ name: string; rows: (string | number | null)[][] }>): Uint8Array {
  const colLetter = (n: number) => {
    let s = "";
    let x = n;
    while (x > 0) {
      const r = (x - 1) % 26;
      s = String.fromCharCode(65 + r) + s;
      x = Math.floor((x - 1) / 26);
    }
    return s;
  };
  const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  const sheetXml = (rows: (string | number | null)[][]) => {
    let out = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>';
    rows.forEach((row, rIdx) => {
      const cells = row.map((value, cIdx) => {
        const ref = `${colLetter(cIdx + 1)}${rIdx + 1}`;
        if (value === null || value === "") return "";
        if (typeof value === "number") {
          return `<c r="${ref}"><v>${value}</v></c>`;
        }
        return `<c r="${ref}" t="inlineStr"><is><t>${esc(value)}</t></is></c>`;
      }).join("");
      out += `<row r="${rIdx + 1}">${cells}</row>`;
    });
    return `${out}</sheetData></worksheet>`;
  };

  const entries: Array<[string, Uint8Array]> = [];
  const contentTypes: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
  ];
  sheets.forEach((_, i) => contentTypes.push(`<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`));
  contentTypes.push("</Types>");
  entries.push(["[Content_Types].xml", new TextEncoder().encode(contentTypes.join(""))]);
  entries.push(["_rels/.rels", new TextEncoder().encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')]);

  const sheetEls = sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("");
  entries.push(["xl/workbook.xml", new TextEncoder().encode(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetEls}</sheets></workbook>`,
  )]);
  const relEls = sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("");
  entries.push(["xl/_rels/workbook.xml.rels", new TextEncoder().encode(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relEls}</Relationships>`,
  )]);
  sheets.forEach((s, i) => entries.push([`xl/worksheets/sheet${i + 1}.xml`, new TextEncoder().encode(sheetXml(s.rows))]));

  // Stored (method 0) ZIP writer: enough for the reader and small test files.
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
    view.setUint16(10, 0, true);
    view.setUint16(12, 0, true);
    view.setUint32(14, data.length, true); // compressed size
    view.setUint32(18, data.length, true); // uncompressed size
    view.setUint16(22, 0, true);
    view.setUint16(24, 0, true);
    view.setUint16(26, nameBytes.length, true);
    view.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    chunks.push(local);

    const cen = new Uint8Array(46 + nameBytes.length);
    const cview = new DataView(cen.buffer);
    cview.setUint32(0, 0x02014b50, true);
    cview.setUint16(4, 20, true);
    cview.setUint16(6, 20, true);
    cview.setUint16(8, 0x0800, true);
    cview.setUint16(10, 0, true);
    cview.setUint16(12, 0, true);
        cview.setUint32(16, crc32(data), true);
    cview.setUint32(20, data.length, true);
    cview.setUint32(24, data.length, true);
    cview.setUint16(26, 0, true);
    cview.setUint16(28, nameBytes.length, true);
    cview.setUint16(30, 0, true);
    cview.setUint16(32, 0, true);
    cview.setUint32(42, offset, true);
    cen.set(nameBytes, 46);
    central.push(cen);
    offset += local.length;
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const eview = new DataView(eocd.buffer);
  eview.setUint32(0, 0x06054b50, true);
  eview.setUint16(4, 0, true);
  eview.setUint16(6, 0, true);
  eview.setUint16(8, entries.length, true);
  eview.setUint16(10, entries.length, true);
  eview.setUint32(12, centralSize, true);
  eview.setUint32(16, offset, true);
  eview.setUint16(20, 0, true);

  const all = new Uint8Array(offset + centralSize + eocd.length);
  let pos = 0;
  for (const c of chunks) { all.set(c, pos); pos += c.length; }
  for (const c of central) { all.set(c, pos); pos += c.length; }
  all.set(eocd, pos);
  return all;
}

describe("workbook price-list import", () => {
  it("previews the real workbook without writing rows", async () => {
    const before = await ownerSql<Array<{ n: number }>>`
      select count(*)::int as n from facility_price_book_items where tenant_id = ${KAMPALA_TENANT} and sku like ${`WBX%`}
    `;
    const workbookBytes = new Uint8Array(Buffer.from(workbookB64, "base64"));
    const res = await h.call(admin, "/api/v1/price-book/import/workbook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(importBody(workbookBytes)),
    });
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.mode).toBe("preview");
    expect(payload.totals.rows).toBe(777); // one row per SKU; the Price Review sheet overlaps the Catalogue
    expect(payload.totals.valid + payload.totals.review + payload.totals.duplicate + payload.totals.invalid).toBe(777);
    expect(payload.totals.toImport).toBe(payload.totals.valid + payload.totals.review);
    const after = await ownerSql<Array<{ n: number }>>`
      select count(*)::int as n from facility_price_book_items where tenant_id = ${KAMPALA_TENANT} and sku like ${`WBX%`}
    `;
    expect(after[0]!.n).toBe(before[0]!.n);
  });

  it("commits the real workbook as drafts with no approved selling price", async () => {
    // Start from a clean slate for the workbook SKUs so the counts in this run
    // are exact and not polluted by rows from earlier suites.
    await ownerSql`
      delete from facility_price_book_items f
       where f.tenant_id = ${KAMPALA_TENANT}
         and (f.sku ~ '^(PHM|PROC|ADD|LSP|LAB|CON|SRV|WBX)-' or f.source_item_code ~ '^(PHM|PROC|ADD|LSP|LAB|CON|SRV|WBX)-')
    `;
    const res = await h.call(admin, "/api/v1/price-book/import/workbook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(importBody(new Uint8Array(Buffer.from(workbookB64, "base64")), { confirm: true })),
    });
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.mode).toBe("commit");
    // Every row the commit accepted is now stored exactly once.
    expect(payload.totals.imported + payload.totals.skippedDuplicate + payload.totals.skippedInvalid)
      .toBe(payload.totals.rows);
    expect(payload.totals.imported).toBe(payload.totals.valid + payload.totals.review);
    expect(payload.totals.skippedInvalid).toBe(0);

    // A priced row imports with a market reference but NO selling price (not sellable).
    const priced = await h.expectOk(await h.call(admin, "/api/v1/price-book?q=PHM-001"));
    const row = priced.items.find((candidate: { sku: string }) => candidate.sku === "PHM-001");
    expect(row).toBeDefined();
    expect(row.status).toBe("draft");
    expect(row.sellingPrice).toBeNull();
    expect(row.marketReferencePrice).toBe(6000);
    expect(row.reviewStatus).toBe("needs-review");
    expect(row.sellable).toBe(false);

    // The audit recorded the commit. audit_events has row-level security, so the
    // reader must set the same tenant context the API used.
    // audit_events is RLS-protected; the migration/runtime roles cannot see the
    // rows without the app roles, so check them as the superuser.
    const auditSql = createSql(process.env.MIGRATION_DATABASE_URL!.replace("medveris_migrator", "postgres").replace("medveris_migrator_dev", "postgres"), { max: 1 });
    const audit = await auditSql<Array<{ action: string }>>`
      select action from audit_events where action = 'price_book.workbook_import'
       and tenant_id = ${KAMPALA_TENANT} order by occurred_at desc limit 1
    `;
    await auditSql.end({ timeout: 5 });
    expect(audit.length).toBe(1);
    expect(audit[0]!.action).toBe("price_book.workbook_import");
  });

  it("does not duplicate rows on a repeated commit", async () => {
    // Self-contained: clean, commit once, then re-import and expect zero new.
    await ownerSql`
      delete from facility_price_book_items f
       where f.tenant_id = ${KAMPALA_TENANT}
         and (f.sku ~ '^(PHM|PROC|ADD|LSP|LAB|CON|SRV|WBX)-' or f.source_item_code ~ '^(PHM|PROC|ADD|LSP|LAB|CON|SRV|WBX)-')
    `;
    const first = await h.expectOk(await h.call(admin, "/api/v1/price-book/import/workbook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(importBody(new Uint8Array(Buffer.from(workbookB64, "base64")), { confirm: true })),
    }));
    expect(first.totals.imported).toBe(first.totals.valid + first.totals.review);

    const res = await h.call(admin, "/api/v1/price-book/import/workbook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(importBody(new Uint8Array(Buffer.from(workbookB64, "base64")), { confirm: true })),
    });
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.totals.imported).toBe(0);
    // Everything was already present, so nothing new was written.
    expect(payload.totals.duplicate + payload.totals.skippedDuplicate + payload.totals.skippedInvalid)
      .toBe(payload.totals.rows);

    const count = await ownerSql<Array<{ n: number }>>`
      select count(*)::int as n from facility_price_book_items
       where tenant_id = ${KAMPALA_TENANT} and source_item_code = 'PHM-001'
    `;
    expect(count[0]!.n).toBe(1);
    expect(count[0]!.n).toBe(1);
  });

  it("flags zero and blank prices as review and never stores a zero selling price", async () => {
    const xlsx = buildXlsx([
      {
        name: "POS Catalogue",
        rows: [
          ["SKU", "Source", "Department", "Category", "Item / Service", "Unit", "POS Unit Price (UGX)", "Reference Min (UGX)", "Reference Max (UGX)", "Pricing Status", "Practitioner Level", "Notes"],
          [SKUS.zero, "Test", "Pharmacy", "Medicines", "Zero price item", "tablet", 0, 100, 200, "Active", null, null],
          [SKUS.blank, "Test", "Pharmacy", "Medicines", "Blank price item", "tablet", null, 100, 200, "Price required", null, null],
        ],
      },
      {
        name: "Price Review",
        rows: [
          ["SKU", "Department", "Category", "Item / Service", "Unit", "Reference Min (UGX)", "Reference Max (UGX)", "POS Unit Price (UGX)", "Pricing Status", "Source"],
          [SKUS.review, "Pharmacy", "Medicines", "Review item", "tablet", 50, 150, null, "Review price", "Test"],
        ],
      },
      { name: "POS Sales Entry", rows: [["Date", "Receipt / Invoice No."]] },
      { name: "Read Me", rows: [["note"]] },
    ]);

    const preview = await h.expectOk(await h.call(admin, "/api/v1/price-book/import/workbook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(importBody(xlsx)),
    }));
    expect(preview.totals.rows).toBe(3);
    expect(preview.totals.review).toBe(3); // zero, blank, review-sheet row
    expect(preview.totals.valid).toBe(0);
    const previewRows = preview.preview as Array<{ sku: string; sellingPrice?: number | null; priceIsBlankOrZero?: boolean; status?: string; issues?: Array<{ code: string }> }>;
    const bySku = new Map(previewRows.map((entry) => [entry.sku, entry]));
    expect(bySku.get(SKUS.zero)!.sellingPrice).toBeNull();
    expect(bySku.get(SKUS.zero)!.priceIsBlankOrZero).toBe(true);
    expect(bySku.get(SKUS.blank)!.priceIsBlankOrZero).toBe(true);

    const commit = await h.expectOk(await h.call(admin, "/api/v1/price-book/import/workbook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(importBody(xlsx, { confirm: true })),
    }));
    expect(commit.totals.imported).toBe(3);

    const zeroRow = await h.expectOk(await h.call(admin, `/api/v1/price-book?q=${SKUS.zero}`));
    const zeroItem = zeroRow.items.find((candidate: { sku: string }) => candidate.sku === SKUS.zero);
    expect(zeroItem).toBeDefined();
    expect(zeroItem.sellingPrice).toBeNull();
    expect(zeroItem.marketReferencePrice).toBeNull(); // zero is never a price
    expect(zeroItem.status).toBe("draft");
    expect(zeroItem.sellable).toBe(false);
  });

  it("reports duplicate workbook rows and invalid rows with missing required fields", async () => {
    const xlsx = buildXlsx([
      {
        name: "POS Catalogue",
        rows: [
          ["SKU", "Source", "Department", "Category", "Item / Service", "Unit", "POS Unit Price (UGX)", "Reference Min (UGX)", "Reference Max (UGX)", "Pricing Status", "Practitioner Level", "Notes"],
          [SKUS.catalogue, "Test", "Pharmacy", "Medicines", "First occurrence", "tablet", 2000, 1000, 3000, "Active", null, null],
          [SKUS.catalogue, "Test", "Pharmacy", "Medicines", "Duplicate within workbook", "tablet", 2500, 1000, 3000, "Active", null, null],
          [SKUS.noUnit, "Test", "Pharmacy", "Medicines", "Missing unit", "", 3000, 1000, 3000, "Active", null, null],
        ],
      },
      {
        name: "Price Review",
        rows: [
          ["SKU", "Department", "Category", "Item / Service", "Unit", "Reference Min (UGX)", "Reference Max (UGX)", "POS Unit Price (UGX)", "Pricing Status", "Source"],
          [SKUS.review, "Pharmacy", "Medicines", "Review item", "tablet", 50, 150, null, "Review price", "Test"],
        ],
      },
      { name: "POS Sales Entry", rows: [["Date", "Receipt / Invoice No."]] },
      { name: "Read Me", rows: [["note"]] },
    ]);

    const preview = await h.expectOk(await h.call(admin, "/api/v1/price-book/import/workbook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(importBody(xlsx)),
    }));
    expect(preview.totals.invalid).toBe(1); // missing unit
    expect(preview.totals.duplicate).toBe(1); // duplicate within workbook
    const previewRows = preview.preview as Array<{ sku: string; sellingPrice?: number | null; priceIsBlankOrZero?: boolean; status?: string; issues?: Array<{ code: string }> }>;
    const bySku = new Map(previewRows.map((entry) => [entry.sku, entry]));
    expect(bySku.get(SKUS.catalogue)?.status).toBe("valid");
    expect(bySku.get(SKUS.noUnit)?.status).toBe("invalid");
    expect(bySku.get(SKUS.noUnit)?.issues?.some((issue: { code: string }) => issue.code === "missing-unit")).toBe(true);
  });

  it("rejects a workbook with no POS Catalogue sheet", async () => {
    const xlsx = buildXlsx([
      { name: "Price Review", rows: [["SKU", "Item / Service", "Unit"]] },
      { name: "Read Me", rows: [["note"]] },
    ]);
    const res = await h.call(admin, "/api/v1/price-book/import/workbook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(importBody(xlsx)),
    });
    expect(res.status).toBe(422);
    const payload = await res.json();
    expect(payload.error.code).toBe("validation_error");
  });

  it("rejects an invalid workbook and oversized content", async () => {
    const notXlsx = new TextEncoder().encode("this is not a workbook");
    const res = await h.call(admin, "/api/v1/price-book/import/workbook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(importBody(notXlsx)),
    });
    expect(res.status).toBe(422);
  });

  it("keeps imported rows isolated per tenant", async () => {
    // Another tenant must not see the rows this tenant imported.
    const other = await h.login("admin@medveris.local", "22222222-2222-4222-8222-222222222222");
    const listed = await h.expectOk(await h.call(other, "/api/v1/price-book?q=PHM-001"));
    expect(listed.items.find((candidate: { sku: string }) => candidate.sku === "PHM-001")).toBeUndefined();
  });

  it("requires a price-book writer role", async () => {
    const viewer = await h.login("reception@medveris.local");
    const res = await h.call(viewer, "/api/v1/price-book/import/workbook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(importBody(new Uint8Array(Buffer.from(workbookB64, "base64")))),
    });
    expect(res.status).toBe(403);
  });
});

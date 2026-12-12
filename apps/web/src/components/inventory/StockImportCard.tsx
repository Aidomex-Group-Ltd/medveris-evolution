import { useState, type ChangeEvent } from "react";
import { Button, Card, ErrorState, Field, Notice, Select, Table } from "@medveris/ui";
import { api, ApiError } from "../../lib/api";
import { useQuery } from "../../lib/useQuery";

interface Location { id: string; code: string; name: string }
interface ImportRow {
  catalogueCode?: string; itemCode?: string; name?: string; category?: string; baseUnit?: string;
  sellingPrice?: number; unitCost?: number; openingQuantity?: number;
}
interface ImportSummary {
  requested: number; toCreate: number; skippedExisting: number; withOpeningStock: number; unpriced: number;
  created: number; errorCount: number; errors: { row: number; message: string }[]; dryRun: boolean;
}

const TEMPLATE_COLUMNS = ["catalogueCode", "itemCode", "name", "category", "baseUnit", "sellingPrice", "unitCost", "openingQuantity"];
const NUMBER_COLUMNS = new Set(["sellingPrice", "unitCost", "openingQuantity"]);

/** Parses CSV text (quoted fields, commas and newlines inside quotes) into rows of cells. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(cell); cell = "";
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((value) => value.trim())) rows.push(row);
  return rows;
}

/** Maps a parsed CSV (first row: column names from the template) to import rows. */
export function csvToImportRows(text: string): { rows: ImportRow[]; unknownColumns: string[] } {
  const [header, ...body] = parseCsv(text.replace(/^﻿/, ""));
  if (!header) return { rows: [], unknownColumns: [] };
  const columns = header.map((name) => name.trim());
  const known = new Map(TEMPLATE_COLUMNS.map((name) => [name.toLowerCase(), name]));
  const unknownColumns = columns.filter((name) => name && !known.has(name.toLowerCase()));
  const rows = body.map((cells) => {
    const row: Record<string, string | number> = {};
    columns.forEach((name, index) => {
      const key = known.get(name.toLowerCase());
      const value = (cells[index] ?? "").trim();
      if (!key || !value) return;
      row[key] = NUMBER_COLUMNS.has(key) ? Number(value.replace(/,/g, "")) : value;
    });
    return row as ImportRow;
  });
  return { rows, unknownColumns };
}

function downloadTemplate() {
  const sample = [
    TEMPLATE_COLUMNS.join(","),
    "PHM-0036,,,,,,,100",
    ",OWN-001,Gauze roll 10cm,Dressings,roll,2500,1800,40",
  ].join("\n");
  const url = URL.createObjectURL(new Blob([sample], { type: "text/csv" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "stock-import-template.csv";
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Bulk stock import: add the whole global catalogue (or part of it) to this facility's stock items in
 * one step, or upload a CSV with optional opening quantities. Always previews first; items the facility
 * already holds are skipped, and nothing is saved if any row is invalid.
 */
export function StockImportCard({ canReceive, onImported }: { canReceive: boolean; onImported: () => void }) {
  const locations = useQuery<{ locations: Location[] }>("/inventory/locations");
  const [source, setSource] = useState<"catalogue" | "rows">("catalogue");
  const [types, setTypes] = useState({ MEDICINE: true, SUPPLY: true });
  const [pricedOnly, setPricedOnly] = useState(false);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [fileNote, setFileNote] = useState<string | null>(null);
  const [locationId, setLocationId] = useState("");
  const [preview, setPreview] = useState<ImportSummary | null>(null);
  const [done, setDone] = useState<ImportSummary | null>(null);
  const [busy, setBusy] = useState<"preview" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const selectedTypes = (Object.keys(types) as (keyof typeof types)[]).filter((type) => types[type]);
  const hasOpening = source === "rows" && rows.some((row) => (row.openingQuantity ?? 0) > 0);

  function body(dryRun: boolean) {
    return {
      source, dryRun, locationId: locationId || null,
      ...(source === "catalogue" ? { catalogue: { types: selectedTypes, pricedOnly } } : { rows }),
    };
  }

  async function submit(dryRun: boolean) {
    setBusy(dryRun ? "preview" : "import");
    setError(null);
    try {
      const result = await api<ImportSummary>("/inventory/items/import", { method: "POST", body: body(dryRun) });
      if (dryRun) setPreview(result);
      else { setDone(result); setPreview(null); onImported(); }
    } catch (cause) {
      if (cause instanceof ApiError && cause.details && typeof cause.details === "object") setPreview(cause.details as ImportSummary);
      setError(cause instanceof Error ? cause.message : "The import failed");
    } finally {
      setBusy(null);
    }
  }

  async function readFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    setPreview(null); setDone(null);
    if (!file) { setRows([]); setFileNote(null); return; }
    const parsed = csvToImportRows(await file.text());
    setRows(parsed.rows);
    setFileNote(`${parsed.rows.length} row(s) read from ${file.name}` + (parsed.unknownColumns.length ? `; ignored columns: ${parsed.unknownColumns.join(", ")}` : ""));
  }

  const ready = source === "catalogue" ? selectedTypes.length > 0 : rows.length > 0 && (!hasOpening || Boolean(locationId));
  return (
    <Card title="Import a stock list" description="Add many items at once instead of one at a time. Items you already hold are skipped, so running an import twice never creates duplicates.">
      <div className="mv-stack">
        {error ? <ErrorState message={error} /> : null}
        {done ? <Notice tone="success">{`Imported ${done.created} item(s)` + (done.withOpeningStock ? `, ${done.withOpeningStock} with opening stock` : "") + (done.skippedExisting ? `; ${done.skippedExisting} already held were skipped` : "") + "."}</Notice> : null}
        <div className="mv-form-grid">
          <Field label="What to import">
            <Select value={source} onChange={(event) => { setSource(event.target.value as "catalogue" | "rows"); setPreview(null); setDone(null); }}>
              <option value="catalogue">The global catalogue (medicines and supplies)</option>
              <option value="rows">My own list (CSV file)</option>
            </Select>
          </Field>
          {source === "rows" ? (
            <Field label="CSV file" hint="Columns: catalogueCode or itemCode + name + category; optional baseUnit, sellingPrice, unitCost, openingQuantity.">
              <input type="file" accept=".csv,text/csv" onChange={(event) => void readFile(event)} />
            </Field>
          ) : null}
          {source === "rows" && canReceive ? (
            <Field label="Receive opening quantities into" hint="Needed only when the file has openingQuantity values.">
              <Select value={locationId} onChange={(event) => setLocationId(event.target.value)}>
                <option value="">Choose a location</option>
                {(locations.data?.locations ?? []).map((location) => <option key={location.id} value={location.id}>{location.name} ({location.code})</option>)}
              </Select>
            </Field>
          ) : null}
        </div>
        {source === "catalogue" ? (
          <div className="mv-row">
            <label><input type="checkbox" checked={types.MEDICINE} onChange={(event) => setTypes({ ...types, MEDICINE: event.target.checked })} /> Medicines</label>
            <label><input type="checkbox" checked={types.SUPPLY} onChange={(event) => setTypes({ ...types, SUPPLY: event.target.checked })} /> Supplies and consumables</label>
            <label><input type="checkbox" checked={pricedOnly} onChange={(event) => setPricedOnly(event.target.checked)} /> Only items that already have a price</label>
          </div>
        ) : (
          <div className="mv-row">
            <Button variant="secondary" onClick={downloadTemplate}>Download CSV template</Button>
            {fileNote ? <span className="mv-small mv-muted">{fileNote}</span> : null}
          </div>
        )}
        {hasOpening && !canReceive ? <Notice tone="warning">Your role can create items but not receive stock, so opening quantities can't be imported.</Notice> : null}
        {preview ? (
          <Notice tone={preview.errorCount ? "warning" : "info"}>
            {`${preview.toCreate} new item(s) will be created` +
              (preview.skippedExisting ? `, ${preview.skippedExisting} already held will be skipped` : "") +
              (preview.withOpeningStock ? `, ${preview.withOpeningStock} with opening stock` : "") +
              (preview.unpriced ? `. ${preview.unpriced} have no price yet: set it under Billing → Price lists → Catalogue prices before selling them` : "") +
              (preview.errorCount ? `. ${preview.errorCount} row(s) need fixing first; nothing is saved until they are` : "") + "."}
          </Notice>
        ) : null}
        {preview?.errors.length ? (
          <Table head={["Row", "Problem"]}>
            {preview.errors.slice(0, 50).map((row) => <tr key={`${row.row}-${row.message}`}><td>{row.row}</td><td>{row.message}</td></tr>)}
          </Table>
        ) : null}
        <div className="mv-row">
          <Button variant="secondary" disabled={!ready || busy !== null} onClick={() => void submit(true)}>{busy === "preview" ? "Checking…" : "Preview"}</Button>
          <Button disabled={!ready || busy !== null || !preview || preview.errorCount > 0 || preview.toCreate === 0} onClick={() => void submit(false)}>
            {busy === "import" ? "Importing…" : preview ? `Import ${preview.toCreate} item(s)` : "Import"}
          </Button>
        </div>
      </div>
    </Card>
  );
}

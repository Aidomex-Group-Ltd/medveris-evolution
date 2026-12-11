import { useEffect, useMemo, useState, type ChangeEvent } from "react";
import {
  CURRENCIES,
  PRICE_IMPORT_FIELDS,
  PRICE_IMPORT_FIELD_LABELS,
  PRICE_IMPORT_MODE_LABELS,
  PRICE_IMPORT_MODES,
  detectHeaderRow,
  guessColumnMapping,
  normalizeText,
  toCsv,
  uniqueHeaders,
  validatePriceImportRow,
  type PriceImportField,
  type PriceImportMapping,
  type PriceImportMode,
  type PriceImportRawRow,
  type PricingClass,
} from "@medveris/domain";
import { Badge, Button, Card, ErrorState, Field, Input, Notice, Select, Table } from "@medveris/ui";
import { api, apiDownload } from "../../lib/api";
import { formatDateTime, todayInput } from "../../lib/format";
import { useAction } from "../../lib/useAction";
import { useQuery } from "../../lib/useQuery";
import { readSpreadsheet, type CellValue, type Sheet } from "../../lib/spreadsheet";

export interface ImportTargetList {
  id: string;
  code: string;
  name: string;
  status: string;
}

interface ImportBatch {
  id: string;
  mode: PriceImportMode;
  status: string;
  resultPriceListId: string | null;
  expectedRows: number;
  receivedRows: number;
  summary: Record<string, number | string | null>;
  fileName: string | null;
  committedAt: string | null;
}

interface ImportIssue {
  rowNumber: number;
  outcome: string;
  name: string;
  code: string | null;
  messages: string[];
}

const CHUNK = 500;
const EDITABLE = new Set(["DRAFT", "VALIDATED"]);

/** A ready-to-fill template with the headings the importer recognises. */
export function priceImportTemplate(): string {
  return toCsv([
    ["Item code", "Item name", "Category", "Subcategory", "Unit", "Price", "Currency", "Item type"],
    ["OPD-001", "General consultation", "Outpatient", "", "Visit", "20000", "UGX", "Service"],
    ["LAB-014", "Malaria RDT", "Laboratory", "Parasitology", "Test", "5000", "UGX", "Service"],
    ["PHM-0036", "Paracetamol 500 mg tablet", "Pharmacy", "Analgesics", "Tablet", "", "UGX", "Medicine"],
  ]);
}

function downloadText(text: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([`﻿${text}`], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/** Rows below the header with at least one mapped value, as raw values keyed by field. */
export function mappedRows(sheet: Sheet, headerRow: number, mapping: PriceImportMapping): { rowNumber: number; values: PriceImportRawRow }[] {
  const out: { rowNumber: number; values: PriceImportRawRow }[] = [];
  sheet.rows.forEach((cells, index) => {
    if (index <= headerRow) return;
    const values: PriceImportRawRow = {};
    let any = false;
    for (const field of PRICE_IMPORT_FIELDS) {
      const column = mapping[field];
      if (column === undefined) continue;
      const value = cells[column] ?? null;
      values[field] = typeof value === "string" ? value.slice(0, 2000) : value;
      if (normalizeText(value) !== "") any = true;
    }
    if (any) out.push({ rowNumber: index + 1, values });
  });
  return out;
}

/**
 * Import a prepared price list: choose the file and sheet, confirm the columns, preview what will
 * happen, then commit into a draft list. Publishing stays a separate, approved step.
 */
export function PriceImportWizard({ lists, onCommitted }: { lists: ImportTargetList[]; onCommitted: (listId: string, message: string) => void }) {
  const action = useAction();
  const [fileName, setFileName] = useState<string | null>(null);
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [headerRow, setHeaderRow] = useState(0);
  const [mapping, setMapping] = useState<PriceImportMapping>({});
  const [mode, setMode] = useState<PriceImportMode>("create");
  const [targetId, setTargetId] = useState("");
  const [listCode, setListCode] = useState("");
  const [listName, setListName] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState(todayInput());
  const [currency, setCurrency] = useState("UGX");
  const [pricingClass, setPricingClass] = useState<PricingClass>("approved_operational");
  const [defaultCategory, setDefaultCategory] = useState("");
  const [progress, setProgress] = useState<string | null>(null);
  const [batch, setBatch] = useState<ImportBatch | null>(null);
  const [issues, setIssues] = useState<ImportIssue[]>([]);
  const [skipProblems, setSkipProblems] = useState(false);

  const sheet = sheets[sheetIndex];
  const headers = useMemo(() => uniqueHeaders(sheet?.rows[headerRow] ?? []), [sheet, headerRow]);
  const rows = useMemo(() => (sheet ? mappedRows(sheet, headerRow, mapping) : []), [sheet, headerRow, mapping]);
  const localCheck = useMemo(() => {
    let invalid = 0;
    let missingPrice = 0;
    for (const row of rows) {
      const result = validatePriceImportRow(row.values, { currency, defaultCategory: defaultCategory || null });
      if (!result.ok) invalid++;
      else if (result.row.price === null) missingPrice++;
    }
    return { invalid, missingPrice };
  }, [rows, currency, defaultCategory]);
  const targets = lists.filter((list) => mode === "new_version" ? list.status.toUpperCase() !== "ARCHIVED" : EDITABLE.has(list.status.toUpperCase()));
  const needsNewList = mode === "create" || mode === "new_version";
  const ready =
    rows.length > 0 && mapping.name !== undefined && (mapping.category !== undefined || defaultCategory.trim().length >= 2) &&
    (!needsNewList || (listCode.trim().length >= 2 && listName.trim().length >= 2)) && (mode === "create" || targetId);

  function chooseSheet(index: number, loaded = sheets) {
    const next = loaded[index];
    setSheetIndex(index);
    const detected = next ? detectHeaderRow(next.rows) : -1;
    const header = detected < 0 ? 0 : detected;
    setHeaderRow(header);
    setMapping(guessColumnMapping(next?.rows[header] ?? []));
    setBatch(null);
    setIssues([]);
  }

  async function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    await action.run("read", async () => {
      const loaded = await readSpreadsheet(file);
      setSheets(loaded);
      setFileName(file.name);
      const base = file.name.replace(/\.[^.]+$/, "");
      if (!listName) setListName(base.slice(0, 255));
      if (!listCode) setListCode(base.toUpperCase().replace(/[^A-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "IMPORTED-LIST");
      // Prefer the first sheet that looks like a price list.
      const best = loaded.findIndex((candidate) => detectHeaderRow(candidate.rows) >= 0);
      chooseSheet(best < 0 ? 0 : best, loaded);
      return `${file.name}: ${loaded.length} sheet(s) read. Check the columns below.`;
    });
  }

  function setColumn(field: PriceImportField, value: string) {
    setMapping((current) => {
      const next = { ...current };
      if (value === "") delete next[field];
      else next[field] = Number(value);
      return next;
    });
    setBatch(null);
  }

  async function uploadAndPreview() {
    await action.run("preview", async () => {
      setIssues([]);
      const started = await api<{ import: ImportBatch }>("/global-catalogue/imports", {
        method: "POST",
        body: {
          mode,
          targetPriceListId: mode === "create" ? null : targetId,
          listCode: needsNewList ? listCode.trim() : null,
          listName: needsNewList ? listName.trim() : null,
          effectiveFrom,
          currency,
          pricingClass,
          defaultCategory: defaultCategory.trim() || null,
          fileName,
          sheetName: sheet?.name ?? null,
          expectedRows: rows.length,
          idempotencyKey: `import-${crypto.randomUUID()}`,
        },
      });
      for (let index = 0; index < rows.length; index += CHUNK) {
        setProgress(`Sending rows ${index + 1}-${Math.min(index + CHUNK, rows.length)} of ${rows.length}…`);
        await api(`/global-catalogue/imports/${started.import.id}/rows`, { method: "POST", body: { rows: rows.slice(index, index + CHUNK) } });
      }
      setProgress("Checking every row…");
      const preview = await api<{ import: ImportBatch; issues: ImportIssue[] }>(`/global-catalogue/imports/${started.import.id}/validate`, { method: "POST", body: {} });
      setBatch(preview.import);
      setIssues(preview.issues);
      setSkipProblems(false);
      return "Preview ready. Nothing has been saved to a price list yet.";
    });
    setProgress(null);
  }

  async function commit() {
    if (!batch) return;
    await action.run("commit", async () => {
      const done = await api<{ import: ImportBatch }>(`/global-catalogue/imports/${batch.id}/commit`, { method: "POST", body: { skipProblemRows: skipProblems } });
      setBatch(done.import);
      onCommitted(done.import.resultPriceListId!, "Import saved as a draft price list. Review it, then validate, submit and publish.");
      return "Import complete.";
    });
  }

  async function cancel() {
    if (!batch) return;
    await action.run("cancel", async () => {
      await api(`/global-catalogue/imports/${batch.id}/cancel`, { method: "POST", body: {} });
      setBatch(null);
      setIssues([]);
      return "Import cancelled. Nothing was saved.";
    });
  }

  const summary = batch?.summary ?? {};
  const problems = Number(summary.invalid ?? 0) + Number(summary.duplicates ?? 0);
  const preview = sheet ? sheet.rows.slice(headerRow + 1, headerRow + 6) : [];

  return (
    <Card
      title="Import a price list"
      description="Upload a prepared Excel (.xlsx) or CSV price list, check the columns, preview, then save it as a draft. Nothing is billed until the list is approved and published."
      actions={<Button size="sm" variant="ghost" onClick={() => downloadText(priceImportTemplate(), "medveris-price-list-template.csv")}>Download template</Button>}
    >
      <div className="mv-stack">
        {action.error ? <ErrorState message={action.error} /> : null}
        {action.message ? <Notice tone="success">{action.message}</Notice> : null}
        {progress ? <Notice tone="info">{progress}</Notice> : null}

        <Field label="1. Choose the file" htmlFor="price-import-file" hint="Excel .xlsx or .csv, up to 20 MB and 20,000 rows. Only cell values are read: formulas and macros never run.">
          <input id="price-import-file" type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={chooseFile} disabled={action.busy !== null} />
        </Field>

        {sheet ? (
          <>
            <div className="mv-form-grid">
              {sheets.length > 1 ? (
                <Field label="2. Worksheet" htmlFor="price-import-sheet">
                  <Select id="price-import-sheet" value={sheetIndex} onChange={(event) => chooseSheet(Number(event.target.value))}>
                    {sheets.map((candidate, index) => <option key={candidate.name} value={index}>{candidate.name} ({candidate.rows.length} rows)</option>)}
                  </Select>
                </Field>
              ) : null}
              <Field label="Header row" htmlFor="price-import-header" hint="The row with the column headings.">
                <Input id="price-import-header" type="number" min={1} max={Math.max(1, sheet.rows.length)} value={headerRow + 1}
                  onChange={(event) => { const next = Math.max(0, Number(event.target.value) - 1); setHeaderRow(next); setMapping(guessColumnMapping(sheet.rows[next] ?? [])); setBatch(null); }} />
              </Field>
            </div>

            <div>
              <strong>3. Columns</strong>
              <p className="mv-small mv-muted">Medveris matched the headings it recognised. Item name is required; Category is required unless you set a default below. Leave a field as "Not in this file" if the file has no such column.</p>
              <div className="mv-form-grid">
                {PRICE_IMPORT_FIELDS.map((field) => (
                  <Field key={field} label={PRICE_IMPORT_FIELD_LABELS[field]} htmlFor={`map-${field}`}>
                    <Select id={`map-${field}`} value={mapping[field] ?? ""} onChange={(event) => setColumn(field, event.target.value)}>
                      <option value="">Not in this file</option>
                      {headers.map((header, index) => <option key={`${header}-${index}`} value={index}>{header}</option>)}
                    </Select>
                  </Field>
                ))}
              </div>
            </div>

            {preview.length ? (
              <Table head={headers} caption="First rows of the selected sheet">
                {preview.map((cells: CellValue[], index) => (
                  <tr key={index}>{headers.map((_, column) => <td key={column} className="mv-small">{String(cells[column] ?? "")}</td>)}</tr>
                ))}
              </Table>
            ) : null}

            <div>
              <strong>4. Where the prices go</strong>
              <div className="mv-form-grid">
                <Field label="Import mode" htmlFor="price-import-mode">
                  <Select id="price-import-mode" value={mode} onChange={(event) => { setMode(event.target.value as PriceImportMode); setTargetId(""); setBatch(null); }}>
                    {PRICE_IMPORT_MODES.map((value) => <option key={value} value={value}>{PRICE_IMPORT_MODE_LABELS[value]}</option>)}
                  </Select>
                </Field>
                {mode !== "create" ? (
                  <Field label={mode === "new_version" ? "List to replace" : "Draft list to change"} htmlFor="price-import-target"
                    hint={mode === "new_version" ? "Its lines are copied into a new draft; the current list stays live until the new one is published." : "Only draft or validated lists can be changed."}>
                    <Select id="price-import-target" value={targetId} onChange={(event) => { setTargetId(event.target.value); setBatch(null); }}>
                      <option value="">Choose a list</option>
                      {targets.map((list) => <option key={list.id} value={list.id}>{list.name} ({list.code}, {list.status.toLowerCase()})</option>)}
                    </Select>
                  </Field>
                ) : null}
                {needsNewList ? (
                  <>
                    <Field label="New list code" htmlFor="price-import-code"><Input id="price-import-code" value={listCode} maxLength={50} onChange={(event) => setListCode(event.target.value.toUpperCase())} /></Field>
                    <Field label="New list name" htmlFor="price-import-name"><Input id="price-import-name" value={listName} maxLength={255} onChange={(event) => setListName(event.target.value)} /></Field>
                  </>
                ) : null}
                <Field label="Effective from" htmlFor="price-import-from"><Input id="price-import-from" type="date" value={effectiveFrom} onChange={(event) => setEffectiveFrom(event.target.value)} /></Field>
                <Field label="Currency" htmlFor="price-import-currency" hint="Rows in another currency are refused, never converted.">
                  <Select id="price-import-currency" value={currency} onChange={(event) => setCurrency(event.target.value)}>
                    {Object.keys(CURRENCIES).map((code) => <option key={code} value={code}>{code}</option>)}
                  </Select>
                </Field>
                <Field label="These prices are" htmlFor="price-import-class" hint="Reference prices are kept for information and are never billed.">
                  <Select id="price-import-class" value={pricingClass} onChange={(event) => setPricingClass(event.target.value as PricingClass)}>
                    <option value="approved_operational">This facility's prices, to bill once approved</option>
                    <option value="indicative_reference">Indicative reference prices, to verify first</option>
                  </Select>
                </Field>
                <Field label="Default category" htmlFor="price-import-category" hint="Used only for rows with no category.">
                  <Input id="price-import-category" value={defaultCategory} maxLength={50} onChange={(event) => setDefaultCategory(event.target.value)} />
                </Field>
              </div>
            </div>

            <p className="mv-small mv-muted">
              {rows.length} row(s) with values below the header{localCheck.invalid ? `, ${localCheck.invalid} with problems` : ""}{localCheck.missingPrice ? `, ${localCheck.missingPrice} without a price (imported as reference lines)` : ""}.
            </p>
            <div className="mv-row">
              <Button onClick={uploadAndPreview} disabled={!ready || action.busy !== null || batch?.status === "committed"} busy={action.busy === "preview"}>Upload and preview</Button>
            </div>
          </>
        ) : null}

        {batch ? (
          <div className="mv-stack">
            <strong>{batch.status === "committed" ? "Import complete" : "5. Preview"}</strong>
            <div className="mv-row">
              <Badge tone="neutral">{String(summary.total ?? batch.expectedRows)} rows</Badge>
              <Badge tone="success">{String(summary.new ?? 0)} new</Badge>
              <Badge tone="info">{String(summary.updated ?? 0)} updated</Badge>
              <Badge tone="neutral">{String(summary.unchanged ?? 0)} unchanged</Badge>
              <Badge tone="neutral">{String(summary.skipped ?? 0)} skipped</Badge>
              <Badge tone={Number(summary.missingPrice) ? "warning" : "neutral"}>{String(summary.missingPrice ?? 0)} without a price</Badge>
              <Badge tone={Number(summary.duplicates) ? "warning" : "neutral"}>{String(summary.duplicates ?? 0)} duplicates</Badge>
              <Badge tone={Number(summary.invalid) ? "danger" : "neutral"}>{String(summary.invalid ?? 0)} invalid</Badge>
              {Number(summary.possibleMatches) ? <Badge tone="warning">{String(summary.possibleMatches)} possible matches to check</Badge> : null}
            </div>
            {batch.status === "committed" ? (
              <p className="mv-small">
                Saved {batch.committedAt ? formatDateTime(batch.committedAt) : ""} in {Math.round(Number(summary.durationMs ?? 0) / 100) / 10} s. Import reference <span className="mv-id">{batch.id.slice(0, 8)}</span>.
              </p>
            ) : null}
            {issues.length ? (
              <Table head={["Row", "Outcome", "Item", "Notes"]} caption="Rows that need attention (first 200)">
                {issues.map((issue) => (
                  <tr key={issue.rowNumber}>
                    <td className="mv-small">{issue.rowNumber}</td>
                    <td><Badge tone={issue.outcome === "invalid" ? "danger" : issue.outcome === "duplicate" || issue.outcome === "skip" ? "warning" : "neutral"}>{issue.outcome}</Badge></td>
                    <td className="mv-small">{issue.name}{issue.code ? <div className="mv-muted mv-id">{issue.code}</div> : null}</td>
                    <td className="mv-small">{issue.messages.join("; ")}</td>
                  </tr>
                ))}
              </Table>
            ) : null}
            <div className="mv-row">
              <Button size="sm" variant="ghost" onClick={() => void action.run("report", async () => { await apiDownload(`/global-catalogue/imports/${batch.id}/report`, `price-import-${batch.id.slice(0, 8)}.csv`); })}>Download full report</Button>
              {batch.status === "validated" ? (
                <>
                  {problems ? (
                    <label className="mv-small">
                      <input type="checkbox" checked={skipProblems} onChange={(event) => setSkipProblems(event.target.checked)} /> Leave out the {problems} invalid or duplicate row(s)
                    </label>
                  ) : null}
                  <Button onClick={commit} disabled={(problems > 0 && !skipProblems) || action.busy !== null} busy={action.busy === "commit"}>Save as draft price list</Button>
                  <Button variant="ghost" onClick={cancel} disabled={action.busy !== null}>Cancel import</Button>
                </>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

interface HistoryRow extends ImportBatch {
  createdAt: string;
  resultListCode: string | null;
  resultListName: string | null;
  sheetName: string | null;
}

/** Recent imports for this facility, with their outcome counts and reports. */
export function PriceImportHistory({ refreshKey }: { refreshKey: number }) {
  const history = useQuery<{ imports: HistoryRow[] }>("/global-catalogue/imports");
  const [error, setError] = useState<string | null>(null);
  const { reload } = history;
  useEffect(() => { if (refreshKey) reload(); }, [refreshKey, reload]);
  const rows = history.data?.imports ?? null;
  return (
    <Card title="Import history" description="Every import, its file and what it did. Reports list each row's outcome.">
      {error || history.error ? <ErrorState message={(error ?? history.error)!} /> : !rows ? null : !rows.length ? <p className="mv-small mv-muted">No imports yet.</p> : (
        <Table head={["When", "File", "Mode", "Status", "Rows", "Result", ""]} caption="Price-list imports">
          {rows.map((row) => (
            <tr key={row.id}>
              <td className="mv-small">{formatDateTime(row.createdAt)}</td>
              <td className="mv-small">{row.fileName ?? "-"}{row.sheetName ? <div className="mv-muted">{row.sheetName}</div> : null}</td>
              <td className="mv-small">{PRICE_IMPORT_MODE_LABELS[row.mode]}</td>
              <td><Badge tone={row.status === "committed" ? "success" : row.status === "cancelled" ? "neutral" : "warning"}>{row.status}</Badge></td>
              <td className="mv-small">{String(row.summary.total ?? row.expectedRows)} ({String(row.summary.new ?? 0)} new, {String(row.summary.updated ?? 0)} updated, {String(Number(row.summary.invalid ?? 0) + Number(row.summary.duplicates ?? 0))} left out)</td>
              <td className="mv-small">{row.resultListName ? <>{row.resultListName}<div className="mv-muted mv-id">{row.resultListCode}</div></> : "-"}</td>
              <td><Button size="sm" variant="ghost" onClick={() => void apiDownload(`/global-catalogue/imports/${row.id}/report`, `price-import-${row.id.slice(0, 8)}.csv`).catch((cause: Error) => setError(cause.message))}>Report</Button></td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

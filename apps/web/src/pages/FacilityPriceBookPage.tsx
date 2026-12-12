import { useMemo, useState, type FormEvent } from "react";
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, LoadingState, Notice, PageHeader, Select, Table } from "@medveris/ui";
import { api } from "../lib/api";
import { formatDateTime, formatMoney, todayInput } from "../lib/format";
import { useAction } from "../lib/useAction";
import { useQuery } from "../lib/useQuery";

interface PriceBookItem {
  id: string;
  sku: string;
  name: string;
  genericName: string | null;
  brandName: string | null;
  category: string;
  subcategory: string | null;
  kind: "medicine" | "supply" | "service";
  strength: string | null;
  dosageForm: string | null;
  specification: string | null;
  dispensingUnit: string | null;
  packSize: string | null;
  saleableUnitsPerPack: number | null;
  unitAcquisitionCost: number | null;
  marketReferencePrice: number | null;
  sellingPrice: number | null;
  currency: string;
  taxRate: number;
  grossProfit: number | null;
  profitMargin: number | null;
  trackStock: boolean;
  inventoryItemId: string | null;
  availableStock: number | null;
  reorderLevel: number | null;
  lowStock: boolean;
  status: "draft" | "active" | "inactive";
  reviewStatus: string;
  reviewFlags: string[];
  sourceItemCode: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  approvedAt: string | null;
  sellable: boolean;
  issues: Array<{ field: string; message: string }>;
}

interface PriceBookResponse {
  items: PriceBookItem[];
  total: number;
  categories: Array<{ category: string; count: number; unpriced: number }>;
  canManage: boolean;
}

interface HistoryRow {
  id: string;
  previousPrice: number | string | null;
  newPrice: number | string | null;
  previousCost: number | string | null;
  newCost: number | string | null;
  currency: string;
  changedAt: string;
  changedByName: string | null;
}

const STATUS_LABELS: Record<string, string> = { draft: "Draft", active: "Active", inactive: "Inactive" };

function statusTone(status: string): "success" | "warning" | "neutral" {
  return status === "active" ? "success" : status === "draft" ? "warning" : "neutral";
}

/** `5.5 cm × 10 cm`, `500 mg`, whatever the source supplied — never invented. */
function descriptionLine(item: PriceBookItem): string {
  if (item.kind === "medicine") {
    return [item.strength, item.dosageForm].filter(Boolean).join(" · ") || "Strength and form not recorded";
  }
  if (item.kind === "supply") return item.specification || "Specification not recorded";
  return item.specification || "Service";
}

/**
 * The facility's product and service price book.
 *
 * The compact table is what staff work from: SKU, item, category, strength or specification,
 * unit, pack, cost, approved selling price, stock and status. Global catalogue identifiers,
 * classification and care-level columns belong to the platform catalogue, not here.
 */
export function FacilityPriceBookPage() {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState("all");
  const [priceStatus, setPriceStatus] = useState("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const [bulkPrice, setBulkPrice] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const action = useAction();

  const query = useMemo(() => {
    const params = new URLSearchParams({ limit: "100" });
    if (search.trim()) params.set("q", search.trim());
    if (category) params.set("category", category);
    if (status !== "all") params.set("status", status);
    if (priceStatus !== "all") params.set("priceStatus", priceStatus);
    return `/price-book?${params.toString()}`;
  }, [search, category, status, priceStatus]);
  const book = useQuery<PriceBookResponse>(query);
  const canManage = book.data?.canManage ?? false;
  const items = book.data?.items ?? [];

  function toggle(id: string) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function applyBulkPrice() {
    const price = Number(bulkPrice);
    if (!bulkPrice || !Number.isFinite(price) || price < 0) {
      action.setError("Enter the approved selling price to apply.");
      return;
    }
    if (!selected.size) {
      action.setError("Select the items to reprice.");
      return;
    }
    const reason = window.prompt("Why are these prices changing? This is recorded in the price history.");
    if (reason === null) return;
    if (reason.trim().length < 3) {
      action.setError("Give a reason of at least 3 characters.");
      return;
    }
    await action.run("bulk", async () => {
      const result = await api<{ changed: number }>("/price-book/prices", {
        method: "POST",
        body: { reason: reason.trim(), items: [...selected].map((id) => ({ id, sellingPrice: price })) },
      });
      setSelected(new Set());
      setBulkPrice("");
      book.reload();
      return `${result.changed} item(s) repriced to ${formatMoney(price)}.`;
    });
  }

  async function approve(item: PriceBookItem) {
    await action.run(item.id, async () => {
      await api(`/price-book/items/${item.id}/approve`, { method: "POST" });
      book.reload();
      return `${item.name} is approved for sale.`;
    });
  }

  return (
    <div className="mv-stack">
      <PageHeader
        eyebrow="Billing"
        title="Product and service price book"
        description="This facility's approved selling prices for medicines, supplies and services. Only an approved price here can be billed at the till."
      />
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      <Notice tone="info" title="Only the approved selling price is billed">
        Supplier costs and market reference prices are kept for comparison. Neither is ever charged. An item with no approved price, no saleable unit or an incomplete description cannot be sold.
      </Notice>

      {canManage ? (
        <div className="mv-row">
          <Button onClick={() => setShowAdd((value) => !value)}>{showAdd ? "Close new item" : "Add a product or service"}</Button>
          <ImportCatalogue onImported={(message) => { action.setMessage(message); book.reload(); }} />
          <WorkbookImporter onImported={(message) => { action.setMessage(message); book.reload(); }} />
        </div>
      ) : null}

      {showAdd && canManage ? (
        <ItemForm
          mode="create"
          categories={(book.data?.categories ?? []).map((row) => row.category)}
          onDone={(message) => { setShowAdd(false); action.setMessage(message ?? null); book.reload(); }}
        />
      ) : null}

      <Card
        title="Price book"
        description={`${book.data?.total ?? 0} item(s) in this facility`}
        actions={
          <div className="mv-row">
            <Input aria-label="Search the price book" placeholder="Search name, SKU or brand" value={search} onChange={(event) => setSearch(event.target.value)} />
            <Select aria-label="Filter by category" value={category} onChange={(event) => setCategory(event.target.value)}>
              <option value="">All categories</option>
              {(book.data?.categories ?? []).map((row) => (
                <option key={row.category} value={row.category}>{row.category} ({row.count})</option>
              ))}
            </Select>
            <Select aria-label="Filter by status" value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="all">All statuses</option>
              <option value="draft">Draft</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </Select>
            <Select aria-label="Filter by price" value={priceStatus} onChange={(event) => setPriceStatus(event.target.value)}>
              <option value="all">Any price</option>
              <option value="priced">Priced</option>
              <option value="unpriced">Needs a price</option>
              <option value="needs-review">Needs review</option>
            </Select>
          </div>
        }
      >
        {selected.size && canManage ? (
          <div className="mv-note mv-row" style={{ marginBottom: 12 }}>
            <span className="mv-small">{selected.size} selected</span>
            <Field label="New approved price" htmlFor="bulk-price">
              <Input id="bulk-price" type="number" min={0} step="0.01" value={bulkPrice} onChange={(event) => setBulkPrice(event.target.value)} />
            </Field>
            <Button size="sm" onClick={() => void applyBulkPrice()} disabled={action.busy !== null}>
              {action.busy === "bulk" ? "Applying…" : "Apply price"}
            </Button>
          </div>
        ) : null}

        {book.loading && !book.data ? <LoadingState /> : book.error ? <ErrorState message={book.error} onRetry={book.reload} /> : !items.length ? (
          <EmptyState
            title={book.data?.total ? "No items match" : "No products or services yet"}
            description={book.data?.total ? "Change the search or filters." : "Add an item, or import standard items from the global catalogue and set this facility's prices."}
          />
        ) : (
          <Table head={[
            canManage ? "" : "SKU",
            "Product / service", "Category", "Strength / specification", "Unit", "Pack",
            "Unit cost", "Selling price", "Stock", "Status", "Actions",
          ]} caption="Facility price book">
            {items.map((item) => (
              <tr key={item.id}>
                {canManage ? (
                  <td><input type="checkbox" aria-label={`Select ${item.name}`} checked={selected.has(item.id)} onChange={() => toggle(item.id)} /></td>
                ) : <td className="mv-small mv-id">{item.sku}</td>}
                <td>
                  <strong>{item.name}</strong>
                  <div className="mv-small mv-muted mv-id">{item.sku}{item.sourceItemCode ? ` · catalogue ${item.sourceItemCode}` : ""}</div>
                  {item.genericName && item.genericName !== item.name ? <div className="mv-small mv-muted">{item.genericName}</div> : null}
                  {item.brandName ? <div className="mv-small mv-muted">{item.brandName}</div> : null}
                  {item.reviewFlags.length ? <div className="mv-small" style={{ color: "var(--mv-warning)" }}>{item.reviewFlags.join(", ")}</div> : null}
                </td>
                <td className="mv-small">{item.category}{item.subcategory ? <div className="mv-muted">{item.subcategory}</div> : null}</td>
                <td className="mv-small">{descriptionLine(item)}</td>
                <td className="mv-small">{item.dispensingUnit ?? <span style={{ color: "var(--mv-warning)" }}>not set</span>}</td>
                <td className="mv-small">{item.packSize ?? "—"}{item.saleableUnitsPerPack != null ? <div className="mv-muted">{item.saleableUnitsPerPack} saleable / pack</div> : null}</td>
                <td className="mv-money">{item.unitAcquisitionCost == null ? "—" : formatMoney(item.unitAcquisitionCost, item.currency)}</td>
                <td className="mv-money">
                  <strong>{item.sellingPrice == null ? "Needs a price" : formatMoney(item.sellingPrice, item.currency)}</strong>
                  {item.grossProfit != null ? (
                    <div className="mv-small mv-muted">GP {formatMoney(item.grossProfit, item.currency)}{item.profitMargin != null ? ` · ${item.profitMargin}%` : ""}</div>
                  ) : null}
                  {item.taxRate > 0 ? <div className="mv-small mv-muted">tax {item.taxRate}%</div> : null}
                </td>
                <td className="mv-small">
                  {item.trackStock ? (
                    <>
                      <strong>{item.availableStock ?? 0}</strong>
                      {item.lowStock ? <div style={{ color: "var(--mv-warning)" }}>reorder at {item.reorderLevel}</div> : null}
                    </>
                  ) : <span className="mv-muted">service</span>}
                </td>
                <td>
                  <Badge tone={statusTone(item.status)}>{STATUS_LABELS[item.status] ?? item.status}</Badge>
                  {item.sellable ? null : <div className="mv-small mv-muted">{item.issues[0]?.message}</div>}
                </td>
                <td>
                  <div className="mv-row">
                    {canManage ? <Button size="sm" variant="secondary" onClick={() => setEditing(editing === item.id ? null : item.id)}>{editing === item.id ? "Close" : "Edit"}</Button> : null}
                    {canManage && item.status !== "active" ? (
                      <Button size="sm" onClick={() => void approve(item)} disabled={action.busy !== null || !item.sellable}>Approve</Button>
                    ) : null}
                    <Button size="sm" variant="ghost" onClick={() => setHistoryFor(historyFor === item.id ? null : item.id)}>{historyFor === item.id ? "Hide history" : "History"}</Button>
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        )}
        {items.length ? <div className="mv-small mv-muted">Showing {items.length} of {book.data?.total ?? items.length} items</div> : null}
      </Card>

      {editing && canManage ? (
        <ItemForm
          key={editing}
          mode="edit"
          item={items.find((row) => row.id === editing) ?? null}
          categories={(book.data?.categories ?? []).map((row) => row.category)}
          onDone={(message) => { setEditing(null); if (message) action.setMessage(message); book.reload(); }}
        />
      ) : null}

      {historyFor ? <PriceHistory itemId={historyFor} onClose={() => setHistoryFor(null)} /> : null}
    </div>
  );
}

function ImportCatalogue({ onImported }: { onImported: (message: string) => void }) {
  const action = useAction();
  return (
    <div className="mv-row">
      <Button
        variant="secondary"
        disabled={action.busy !== null}
        onClick={() => void action.run("import", async () => {
          const result = await api<{ imported: number; scanned: number }>("/price-book/import", { method: "POST", body: {} });
          onImported(`${result.imported} item(s) imported as drafts with no price. Set and approve this facility's own prices before selling them.`);
          return "Import finished.";
        })}
      >
        {action.busy === "import" ? "Importing…" : "Import from global catalogue"}
      </Button>
      {action.error ? <span className="mv-small" style={{ color: "var(--mv-danger)" }}>{action.error}</span> : null}
    </div>
  );
}

interface WorkbookPreviewRow {
  rowNumber: number;
  sheet: string;
  sku: string;
  name: string;
  unit: string | null;
  sellingPrice: number | null;
  priceIsBlankOrZero: boolean;
  referenceMin: number | null;
  referenceMax: number | null;
  status: "valid" | "review" | "duplicate" | "invalid";
  issues: Array<{ code: string; message: string; field?: string }>;
  alreadyInPriceBook: boolean;
}

interface WorkbookPreview {
  mode: string;
  totals: Record<string, number>;
  preview: WorkbookPreviewRow[];
  note?: string;
}

/**
 * Import a Medveris POS price-list workbook (.xlsx). The workbook is a master
 * price-list export: rows are imported as drafts and never receive an approved
 * selling price. A blank or zero price is never treated as a price; the file's
 * positive price is kept as a market reference only.
 */
function WorkbookImporter({ onImported }: { onImported: (message: string) => void }) {
  const action = useAction();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<WorkbookPreview | null>(null);
  const [busyPreview, setBusyPreview] = useState(false);
  const [busyCommit, setBusyCommit] = useState(false);

  const toBase64 = (bytes: Uint8Array) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? "").split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the file"));
    reader.readAsDataURL(new Blob([bytes as unknown as BlobPart]));
  });

  const runPreview = async () => {
    if (!file) return;
    setBusyPreview(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const result = await api<WorkbookPreview>("/price-book/import/workbook", {
        method: "POST",
        body: {
          dataBase64: await toBase64(bytes),
          filename: file.name,
          declaredType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        },
      });
      setPreview(result);
    } catch (error) {
      action.setMessage(error instanceof Error ? error.message : "The workbook could not be read");
    } finally {
      setBusyPreview(false);
    }
  };

  const runCommit = async () => {
    if (!file) return;
    setBusyCommit(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const result = await api<WorkbookPreview>("/price-book/import/workbook", {
        method: "POST",
        body: {
          dataBase64: await toBase64(bytes),
          filename: file.name,
          declaredType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          confirm: true,
        },
      });
      setPreview(result);
      onImported(`${result.totals.imported ?? 0} item(s) imported as drafts with no price. Review and approve this facility's own prices before selling them.`);
    } catch (error) {
      action.setMessage(error instanceof Error ? error.message : "The import could not be finished");
    } finally {
      setBusyCommit(false);
    }
  };

  return (
    <Card
      title="Import a price-list workbook (.xlsx)"
      description="Upload the Medveris POS price list. Rows arrive as drafts with no approved price. Review each price and approve it before the item can be sold."
    >
      <div className="mv-row">
        <Input
          type="file"
          accept=".xlsx"
          aria-label="Price-list workbook"
          onChange={(event) => { setFile(event.target.files?.[0] ?? null); setPreview(null); }}
        />
        <Button variant="secondary" disabled={!file || busyPreview} onClick={() => void runPreview()}>
          {busyPreview ? "Reading workbook…" : "Preview workbook"}
        </Button>
        <Button
          variant="primary"
          disabled={!preview || busyCommit}
          onClick={() => void runCommit()}
        >
          {busyCommit ? "Importing…" : "Confirm import"}
        </Button>
      </div>

      {preview ? (
        <div className="mv-stack">
          <div className="mv-row">
            <Badge tone="neutral">{preview.totals.rows ?? 0} rows</Badge>
            <Badge tone="success">{preview.totals.valid ?? 0} ready</Badge>
            <Badge tone="warning">{preview.totals.review ?? 0} need review</Badge>
            <Badge tone="neutral">{preview.totals.duplicate ?? 0} duplicates</Badge>
            <Badge tone="danger">{preview.totals.invalid ?? 0} invalid</Badge>
          </div>
          <Table
            head={["Row", "Sheet", "SKU", "Item", "Unit", "Price", "Status", "Issues"]}
            caption="Workbook import preview"
          >
            {(preview.preview ?? []).map((row) => (
              <tr key={`${row.sheet}-${row.rowNumber}`}>
                <td className="mv-small">{String(row.rowNumber)}</td>
                <td className="mv-small">{row.sheet}</td>
                <td className="mv-small">{row.sku}</td>
                <td>{row.name}</td>
                <td className="mv-small">{row.unit ?? "—"}</td>
                <td className="mv-small">{row.sellingPrice != null ? formatMoney(row.sellingPrice) : "—"}</td>
                <td className="mv-small">{row.status}</td>
                <td className="mv-small">{row.issues?.length ? row.issues.map((issue) => issue.message).join("; ") : "—"}</td>
              </tr>
            ))}
          </Table>
          <Notice tone="info">{preview.note ?? "Imported rows are drafts with no approved selling price."}</Notice>
        </div>
      ) : null}
    </Card>
  );
}

interface ItemFormProps {
  mode: "create" | "edit";
  item?: PriceBookItem | null;
  categories: string[];
  onDone: (message?: string) => void;
}

function ItemForm({ mode, item, categories, onDone }: ItemFormProps) {
  const action = useAction();
  const [form, setForm] = useState({
    sku: item?.sku ?? "",
    name: item?.name ?? "",
    genericName: item?.genericName ?? "",
    brandName: item?.brandName ?? "",
    category: item?.category ?? "Medicines",
    subcategory: item?.subcategory ?? "",
    strength: item?.strength ?? "",
    dosageForm: item?.dosageForm ?? "",
    specification: item?.specification ?? "",
    dispensingUnit: item?.dispensingUnit ?? "",
    packSize: item?.packSize ?? "",
    saleableUnitsPerPack: item?.saleableUnitsPerPack != null ? String(item.saleableUnitsPerPack) : "",
    packCost: "",
    unitAcquisitionCost: item?.unitAcquisitionCost != null ? String(item.unitAcquisitionCost) : "",
    marketReferencePrice: item?.marketReferencePrice != null ? String(item.marketReferencePrice) : "",
    sellingPrice: item?.sellingPrice != null ? String(item.sellingPrice) : "",
    taxRate: item ? String(item.taxRate) : "0",
    trackStock: item?.trackStock ?? false,
    reorderLevel: item?.reorderLevel != null ? String(item.reorderLevel) : "",
    inventoryItemId: item?.inventoryItemId ?? "",
    effectiveFrom: item?.effectiveFrom || todayInput(),
    effectiveTo: item?.effectiveTo ?? "",
  });
  const kind = form.category === "Medicines"
    ? "medicine"
    : ["Medical Consumables", "Laboratory Supplies", "General Hospital Supplies"].includes(form.category) ? "supply" : "service";
  const derivedUnitCost = form.packCost && form.saleableUnitsPerPack
    ? Number(form.packCost) / Number(form.saleableUnitsPerPack)
    : null;

  function update<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((previous) => ({ ...previous, [key]: value }));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const body = {
      sku: form.sku.trim(),
      name: form.name.trim(),
      genericName: form.genericName.trim() || null,
      brandName: form.brandName.trim() || null,
      category: form.category.trim(),
      subcategory: form.subcategory.trim() || null,
      strength: form.strength.trim() || null,
      dosageForm: form.dosageForm.trim() || null,
      specification: form.specification.trim() || null,
      dispensingUnit: form.dispensingUnit.trim() || null,
      packSize: form.packSize.trim() || null,
      saleableUnitsPerPack: form.saleableUnitsPerPack ? Number(form.saleableUnitsPerPack) : null,
      packCost: form.packCost ? Number(form.packCost) : null,
      unitAcquisitionCost: form.packCost ? undefined : form.unitAcquisitionCost ? Number(form.unitAcquisitionCost) : null,
      marketReferencePrice: form.marketReferencePrice ? Number(form.marketReferencePrice) : null,
      sellingPrice: form.sellingPrice === "" ? null : Number(form.sellingPrice),
      taxRate: Number(form.taxRate || 0),
      trackStock: form.trackStock,
      inventoryItemId: form.inventoryItemId || null,
      reorderLevel: form.reorderLevel ? Number(form.reorderLevel) : null,
      effectiveFrom: form.effectiveFrom,
      effectiveTo: form.effectiveTo || null,
    };
    const ok = await action.run("save", async () => {
      if (mode === "create") {
        await api("/price-book/items", { method: "POST", body });
      } else if (item) {
        await api(`/price-book/items/${item.id}`, { method: "PATCH", body });
      }
    });
    if (ok) onDone(`${form.name.trim()} ${mode === "create" ? "added to" : "updated in"} the price book.`);
  }

  return (
    <Card
      title={mode === "create" ? "Add a product or service" : `Edit ${item?.name ?? "item"}`}
      description={mode === "create"
        ? "Enter what the facility sells. Leave a value blank rather than guessing — an incomplete item is flagged for review and cannot be sold."
        : "Changes are recorded in the price history. Bills already issued keep the price they were issued at."}
    >
      {action.error ? <ErrorState message={action.error} /> : null}
      <form className="mv-stack" onSubmit={submit}>
        <div className="mv-form-grid">
          <Field label="SKU / item code" htmlFor="pb-sku"><Input id="pb-sku" value={form.sku} onChange={(event) => update("sku", event.target.value)} required maxLength={60} /></Field>
          <Field label="Item name" htmlFor="pb-name"><Input id="pb-name" value={form.name} onChange={(event) => update("name", event.target.value)} required maxLength={300} /></Field>
          <Field label="Category" htmlFor="pb-category">
            <Select id="pb-category" value={form.category} onChange={(event) => update("category", event.target.value)}>
              {[...new Set([form.category, ...categories])].filter(Boolean).map((name) => <option key={name} value={name}>{name}</option>)}
            </Select>
          </Field>
          <Field label="Subcategory" htmlFor="pb-subcategory"><Input id="pb-subcategory" value={form.subcategory} onChange={(event) => update("subcategory", event.target.value)} /></Field>
          {kind === "medicine" ? (
            <>
              <Field label="Generic name" htmlFor="pb-generic"><Input id="pb-generic" value={form.genericName} onChange={(event) => update("genericName", event.target.value)} /></Field>
              <Field label="Brand name" htmlFor="pb-brand"><Input id="pb-brand" value={form.brandName} onChange={(event) => update("brandName", event.target.value)} /></Field>
              <Field label="Strength" htmlFor="pb-strength" hint="e.g. 500 mg"><Input id="pb-strength" value={form.strength} onChange={(event) => update("strength", event.target.value)} /></Field>
              <Field label="Dosage form" htmlFor="pb-form" hint="e.g. tablet, syrup"><Input id="pb-form" value={form.dosageForm} onChange={(event) => update("dosageForm", event.target.value)} /></Field>
            </>
          ) : null}
          {kind === "supply" ? (
            <Field label="Specification" htmlFor="pb-spec" hint="Material, size and dimensions"><Input id="pb-spec" value={form.specification} onChange={(event) => update("specification", event.target.value)} /></Field>
          ) : null}
          <Field label="Saleable / billing unit" htmlFor="pb-unit" hint={kind === "service" ? "e.g. test, session, day" : "e.g. tablet, vial, piece"}>
            <Input id="pb-unit" value={form.dispensingUnit} onChange={(event) => update("dispensingUnit", event.target.value)} required />
          </Field>
          <Field label="Supplier pack size" htmlFor="pb-pack" hint="e.g. box of 100"><Input id="pb-pack" value={form.packSize} onChange={(event) => update("packSize", event.target.value)} /></Field>
          <Field label="Saleable units per pack" htmlFor="pb-per-pack"><Input id="pb-per-pack" type="number" min={1} step="1" value={form.saleableUnitsPerPack} onChange={(event) => update("saleableUnitsPerPack", event.target.value)} /></Field>
          <Field label="Supplier pack cost" htmlFor="pb-pack-cost" hint="Per pack, not per unit">
            <Input id="pb-pack-cost" type="number" min={0} step="0.01" value={form.packCost} onChange={(event) => update("packCost", event.target.value)} placeholder="Optional" />
          </Field>
          <Field label="Unit acquisition cost" htmlFor="pb-cost" hint={derivedUnitCost != null ? `Calculated: ${formatMoney(derivedUnitCost)} per unit` : "Cost per saleable unit"}>
            <Input
              id="pb-cost"
              type="number"
              min={0}
              step="0.01"
              value={derivedUnitCost != null ? derivedUnitCost.toFixed(2) : form.unitAcquisitionCost}
              onChange={(event) => update("unitAcquisitionCost", event.target.value)}
              disabled={derivedUnitCost != null}
            />
          </Field>
          <Field label="Market reference price" htmlFor="pb-market" hint="Comparison only — never billed">
            <Input id="pb-market" type="number" min={0} step="0.01" value={form.marketReferencePrice} onChange={(event) => update("marketReferencePrice", event.target.value)} />
          </Field>
          <Field label="Approved selling price" htmlFor="pb-price" hint="The only price the till may charge">
            <Input id="pb-price" type="number" min={0} step="0.01" value={form.sellingPrice} onChange={(event) => update("sellingPrice", event.target.value)} />
          </Field>
          <Field label="Tax rate (%)" htmlFor="pb-tax"><Input id="pb-tax" type="number" min={0} max={100} step="0.01" value={form.taxRate} onChange={(event) => update("taxRate", event.target.value)} /></Field>
          <Field label="Reorder level" htmlFor="pb-reorder"><Input id="pb-reorder" type="number" min={0} step="1" value={form.reorderLevel} onChange={(event) => update("reorderLevel", event.target.value)} /></Field>
          <Field label="Effective from" htmlFor="pb-from"><Input id="pb-from" type="date" value={form.effectiveFrom} onChange={(event) => update("effectiveFrom", event.target.value)} /></Field>
          <Field label="Effective to" htmlFor="pb-to"><Input id="pb-to" type="date" value={form.effectiveTo} onChange={(event) => update("effectiveTo", event.target.value)} /></Field>
        </div>
        <label className="mv-check">
          <input type="checkbox" checked={form.trackStock} onChange={(event) => update("trackStock", event.target.checked)} />
          <span>Stock-controlled: a completed sale reduces inventory stock exactly once</span>
        </label>
        {form.trackStock ? (
          <Field label="Linked inventory item" htmlFor="pb-inventory" hint="Required for stock-controlled items">
            <Input id="pb-inventory" value={form.inventoryItemId} onChange={(event) => update("inventoryItemId", event.target.value)} placeholder="Inventory item identifier" />
          </Field>
        ) : null}
        <div className="mv-row">
          <Button type="submit" disabled={action.busy !== null}>{action.busy === "save" ? "Saving…" : mode === "create" ? "Add to price book" : "Save changes"}</Button>
          <Button type="button" variant="ghost" onClick={() => onDone()}>Cancel</Button>
        </div>
        <div className="mv-small mv-muted">
          A service item never moves stock. A medicine or supply without a strength/specification, saleable unit or approved price stays a draft until it is complete.
        </div>
      </form>
    </Card>
  );
}

function PriceHistory({ itemId, onClose }: { itemId: string; onClose: () => void }) {
  const history = useQuery<{ history: HistoryRow[] }>(`/price-book/items/${itemId}/history`);
  return (
    <Card title="Price change history" description="Every approved price and cost change, with who made it and when." actions={<Button size="sm" variant="ghost" onClick={onClose}>Close</Button>}>
      {history.loading ? <LoadingState /> : history.error ? <ErrorState message={history.error} onRetry={history.reload} /> : !history.data?.history.length ? (
        <EmptyState title="No changes yet" description="Changes to this item's price or cost will appear here." />
      ) : (
        <Table head={["When", "Selling price", "Unit cost", "By"]} caption="Price history">
          {history.data.history.map((row) => (
            <tr key={row.id}>
              <td className="mv-small">{formatDateTime(row.changedAt)}</td>
              <td className="mv-small">{row.previousPrice == null ? "—" : formatMoney(row.previousPrice, row.currency)} → {row.newPrice == null ? "—" : formatMoney(row.newPrice, row.currency)}</td>
              <td className="mv-small">{row.previousCost == null ? "—" : formatMoney(row.previousCost, row.currency)} → {row.newCost == null ? "—" : formatMoney(row.newCost, row.currency)}</td>
              <td className="mv-small">{row.changedByName ?? "system"}</td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

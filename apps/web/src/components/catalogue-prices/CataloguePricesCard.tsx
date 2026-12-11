import { useState } from "react";
import { Badge, Button, Card, EmptyState, ErrorState, Input, LoadingState, Notice, Select, Table } from "@medveris/ui";
import { api } from "../../lib/api";
import { formatMoney } from "../../lib/format";
import { useAction } from "../../lib/useAction";
import { useQuery } from "../../lib/useQuery";

/** One row of `/global-catalogue/search`: the global item with the price this facility charges. */
export interface CatalogueItemRow {
  code: string;
  name: string;
  type: "MEDICINE" | "SERVICE" | "SUPPLY";
  category: string | null;
  dosageForm: string | null;
  strength: string | null;
  unit: string | null;
  minLevel: string | null;
  price: number;
  globalPrice: number | null;
  currency: "UGX";
  priceSource: "global" | "facility" | "price_list";
  needsPricing: boolean;
  isFreeItem: boolean;
}

interface SearchResponse {
  items: CatalogueItemRow[];
  total: number;
  limit: number;
  offset: number;
  catalogueNotice: string;
}

const TYPE_LABEL: Record<CatalogueItemRow["type"], string> = { MEDICINE: "Medicine", SERVICE: "Service", SUPPLY: "Supply" };
const PAGE = 25;

function sourceBadge(row: CatalogueItemRow) {
  if (row.priceSource === "price_list") return <Badge tone="info">Published price list</Badge>;
  if (row.priceSource === "facility") return <Badge tone="success">Facility price</Badge>;
  if (row.needsPricing) return <Badge tone="warning">Needs a price</Badge>;
  return <Badge tone="neutral">Global default</Badge>;
}

/**
 * The global catalogue as this facility sees it. Every facility starts from the global default;
 * facility administrators and finance can set the facility's own price for an item, which applies to
 * this facility only, or drop it to fall back to the global default again. A price on a published
 * price list takes precedence over both.
 */
export function CataloguePricesCard({ canManage }: { canManage: boolean }) {
  const [q, setQ] = useState("");
  const [type, setType] = useState<"" | CatalogueItemRow["type"]>("");
  const [source, setSource] = useState<"" | "global" | "facility" | "price_list" | "needs">("");
  const [offset, setOffset] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [reason, setReason] = useState("");
  const action = useAction();

  const params = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
  if (q.trim().length >= 2) params.set("q", q.trim());
  if (type) params.set("type", type);
  if (source === "needs") params.set("needsPricing", "true");
  else if (source) params.set("priceSource", source);
  const search = useQuery<SearchResponse>(`/global-catalogue/search?${params.toString()}`);
  const total = search.data?.total ?? 0;

  function startEdit(row: CatalogueItemRow) {
    setEditing(row.code);
    setDraft(String(row.price || ""));
    setReason("");
  }

  async function save(row: CatalogueItemRow) {
    const price = Number(draft);
    await action.run(row.code, async () => {
      if (!Number.isFinite(price) || price < 0 || draft.trim() === "") throw new Error("Enter a price of zero or more");
      await api(`/global-catalogue/items/${encodeURIComponent(row.code)}/facility-price`, {
        method: "PUT",
        body: { price, reason: reason.trim() || undefined },
      });
      setEditing(null);
      search.reload();
      return `${row.name} now costs ${formatMoney(price, row.currency)} at this facility.`;
    });
  }

  async function revert(row: CatalogueItemRow) {
    if (!window.confirm(`Use the global default for ${row.name} again? This facility's own price will be removed.`)) return;
    await action.run(row.code, async () => {
      await api(`/global-catalogue/items/${encodeURIComponent(row.code)}/facility-price`, { method: "DELETE" });
      search.reload();
      return `${row.name} uses the global default price again.`;
    });
  }

  return (
    <Card
      title="Catalogue prices"
      actions={
        <div className="mv-row">
          <Input aria-label="Search the catalogue" placeholder="Search name, code or strength" value={q} onChange={(event) => { setQ(event.target.value); setOffset(0); }} />
          <Select aria-label="Item type" value={type} onChange={(event) => { setType(event.target.value as typeof type); setOffset(0); }}>
            <option value="">All types</option>
            <option value="MEDICINE">Medicines</option>
            <option value="SUPPLY">Supplies</option>
            <option value="SERVICE">Services</option>
          </Select>
          <Select aria-label="Price source" value={source} onChange={(event) => { setSource(event.target.value as typeof source); setOffset(0); }}>
            <option value="">Any price</option>
            <option value="global">Global default</option>
            <option value="facility">Facility price</option>
            <option value="price_list">Published price list</option>
            <option value="needs">Needs a price</option>
          </Select>
        </div>
      }
    >
      <Notice tone="info" title="Global default, facility price">
        Every facility starts from the global default list. A price you set here applies to this facility only and never changes the global list or any other facility.
        {canManage ? null : " Facility administrators and finance can set prices."}
      </Notice>
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      {search.loading && !search.data ? <LoadingState /> : search.error ? <ErrorState message={search.error} onRetry={search.reload} /> : !search.data?.items.length ? (
        <EmptyState title="No catalogue items match" description="Change the search or filters." />
      ) : (
        <>
          <Table head={["Item", "Type", "Global default", "This facility", "Source", ""]} caption="Catalogue prices">
            {search.data.items.map((row) => (
              <tr key={row.code}>
                <td>
                  <strong>{row.name}</strong>
                  <div className="mv-small mv-muted mv-id">{row.code}</div>
                  <div className="mv-small">{[row.dosageForm, row.strength, row.unit !== row.strength ? row.unit : null].filter(Boolean).join(" · ") || row.category}</div>
                </td>
                <td className="mv-small">{TYPE_LABEL[row.type]}{row.minLevel ? <div className="mv-muted">{row.minLevel}</div> : null}</td>
                <td className="mv-small">{row.globalPrice ? formatMoney(row.globalPrice, row.currency) : <span className="mv-muted">not set</span>}</td>
                <td>
                  {editing === row.code ? (
                    <div className="mv-stack">
                      <Input aria-label={`Price for ${row.name}`} inputMode="numeric" value={draft} onChange={(event) => setDraft(event.target.value)} />
                      <Input aria-label={`Reason for ${row.name}`} placeholder="Reason (optional)" value={reason} onChange={(event) => setReason(event.target.value)} />
                    </div>
                  ) : row.needsPricing ? <span className="mv-muted">needs a price</span> : formatMoney(row.price, row.currency)}
                </td>
                <td>{sourceBadge(row)}</td>
                <td>
                  {!canManage || row.isFreeItem ? null : editing === row.code ? (
                    <div className="mv-row">
                      <Button size="sm" onClick={() => save(row)} disabled={action.busy === row.code}>Save</Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
                    </div>
                  ) : (
                    <div className="mv-row">
                      <Button size="sm" variant="secondary" onClick={() => startEdit(row)}>Set price</Button>
                      {row.priceSource === "facility" ? (
                        <Button size="sm" variant="ghost" onClick={() => revert(row)} disabled={action.busy === row.code}>Use global</Button>
                      ) : null}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </Table>
          <div className="mv-row">
            <span className="mv-small mv-muted">{offset + 1}–{Math.min(offset + PAGE, total)} of {total.toLocaleString("en-UG")}</span>
            <Button size="sm" variant="ghost" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</Button>
            <Button size="sm" variant="ghost" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>Next</Button>
          </div>
        </>
      )}
    </Card>
  );
}

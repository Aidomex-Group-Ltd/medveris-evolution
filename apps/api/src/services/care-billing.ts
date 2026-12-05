import type { Tx } from "@medveris/db";
import { careInvoiceStatus, dueDateFor, formatDocumentNumber, roundToCurrency, type DocumentKind, type InvoiceSourceKind } from "@medveris/domain";
import { invoiceTotals } from "./billing.js";

/**
 * Canonical care billing engine (ENHANCEMENTS Phase 4). Every billable source — care, pharmacy POS,
 * standalone diagnostics and recurring-care agreements — goes through these helpers so numbering,
 * terms and receipt snapshots are identical whatever created the invoice.
 */

export async function allocateDocumentNumber(tx: Tx, kind: DocumentKind, now = new Date()): Promise<string> {
  const year = now.getUTCFullYear();
  const [row] = await tx`select app.next_document_number(${kind}, ${year}) as value`;
  return formatDocumentNumber(kind, year, Number(row!.value));
}

/** Stable JSON: keys sorted at every level so the hash is reproducible from the stored snapshot. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function dateOnly(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

async function invoiceDocument(tx: Tx, tenantId: string, invoiceId: string) {
  const [invoice] = await tx`
    select i.id, i.number, i.currency, i.status, i.created_at, i.due_date, i.payment_terms_days,
           i.service_period_start, i.service_period_end, i.source_kind, i.patient_id,
           p.public_id, p.patient_number, p.given_name, p.family_name, t.name as facility_name
      from invoices i join patients p on p.id = i.patient_id join tenants t on t.id = i.tenant_id
     where i.id = ${invoiceId} and i.tenant_id = ${tenantId}
  `;
  if (!invoice) throw new Error("Invoice not found for snapshot");
  const items = await tx`
    select description, quantity::float8 as quantity, unit_price::float8 as unit_price, amount::float8 as amount
      from invoice_items where invoice_id = ${invoiceId} and released_at is null order by created_at nulls first, description
  `;
  const totals = await invoiceTotals(tx, tenantId, invoiceId);
  return {
    invoice,
    body: {
      facility: String(invoice.facilityName),
      invoice: {
        number: String(invoice.number),
        currency: String(invoice.currency),
        issuedAt: new Date(invoice.createdAt as string).toISOString(),
        dueDate: dateOnly(invoice.dueDate),
        paymentTermsDays: invoice.paymentTermsDays == null ? null : Number(invoice.paymentTermsDays),
        servicePeriod: invoice.servicePeriodStart ? { start: dateOnly(invoice.servicePeriodStart)!, end: dateOnly(invoice.servicePeriodEnd)! } : null,
        sourceKind: String(invoice.sourceKind),
      },
      patient: {
        publicId: String(invoice.publicId),
        patientNumber: invoice.patientNumber ? String(invoice.patientNumber) : null,
        name: `${invoice.givenName} ${invoice.familyName}`,
      },
      items: items.map((item) => ({ description: String(item.description), quantity: Number(item.quantity), unitPrice: Number(item.unitPrice), amount: Number(item.amount) })),
      totals: totals ? { total: totals.total, paid: totals.paid, refunded: totals.refunded, balance: totals.balance, status: totals.status } : null,
    },
  };
}

export interface SnapshotRef {
  id: string;
  number: string;
  version: number;
  sha256: string;
}

/** Immutable receipt snapshot for a payment: the issued totals, lines and terms at the moment of payment. */
export async function snapshotReceipt(tx: Tx, tenantId: string, paymentId: string, actorUserId: string | null): Promise<SnapshotRef> {
  const [existing] = await tx`
    select id, number, version, snapshot_sha256 from billing_document_snapshots
     where tenant_id = ${tenantId} and document_kind = 'receipt' and document_id = ${paymentId} and version = 1
  `;
  if (existing) return { id: String(existing.id), number: String(existing.number), version: 1, sha256: String(existing.snapshotSha256) };
  const [payment] = await tx`
    select id, invoice_id, amount::float8 as amount, method, reference, receipt_number, received_at, coalesce(currency, '') as currency
      from payments where id = ${paymentId} and tenant_id = ${tenantId}
  `;
  if (!payment) throw new Error("Payment not found for receipt snapshot");
  const doc = await invoiceDocument(tx, tenantId, String(payment.invoiceId));
  const body = {
    kind: "receipt",
    receiptNumber: String(payment.receiptNumber),
    payment: {
      amount: Number(payment.amount),
      currency: String(payment.currency || doc.body.invoice.currency),
      method: String(payment.method),
      reference: payment.reference ? String(payment.reference) : null,
      receivedAt: new Date(payment.receivedAt as string).toISOString(),
    },
    ...doc.body,
  };
  const sha = await sha256Hex(canonicalJson(body));
  const id = crypto.randomUUID();
  await tx`
    insert into billing_document_snapshots (id, tenant_id, document_kind, document_id, invoice_id, patient_id, number, version, snapshot, snapshot_sha256, created_by)
    values (${id}, ${tenantId}, 'receipt', ${paymentId}, ${String(payment.invoiceId)}, ${String(doc.invoice.patientId)}, ${String(payment.receiptNumber)}, 1,
      ${tx.json(body as never)}, ${sha}, ${actorUserId})
  `;
  return { id, number: String(payment.receiptNumber), version: 1, sha256: sha };
}

/** A new immutable version of an invoice document (taken when it is shared or reissued). */
export async function snapshotInvoice(tx: Tx, tenantId: string, invoiceId: string, actorUserId: string | null): Promise<SnapshotRef> {
  const doc = await invoiceDocument(tx, tenantId, invoiceId);
  const body = { kind: "invoice", ...doc.body };
  const sha = await sha256Hex(canonicalJson(body));
  const [latest] = await tx`
    select id, version, snapshot_sha256 from billing_document_snapshots
     where tenant_id = ${tenantId} and document_kind = 'invoice' and document_id = ${invoiceId}
     order by version desc limit 1
  `;
  if (latest && String(latest.snapshotSha256) === sha) {
    return { id: String(latest.id), number: body.invoice.number, version: Number(latest.version), sha256: sha };
  }
  const version = latest ? Number(latest.version) + 1 : 1;
  const id = crypto.randomUUID();
  await tx`
    insert into billing_document_snapshots (id, tenant_id, document_kind, document_id, invoice_id, patient_id, number, version, snapshot, snapshot_sha256, created_by)
    values (${id}, ${tenantId}, 'invoice', ${invoiceId}, ${invoiceId}, ${String(doc.invoice.patientId)}, ${body.invoice.number}, ${version},
      ${tx.json(body as never)}, ${sha}, ${actorUserId})
  `;
  return { id, number: body.invoice.number, version, sha256: sha };
}

export interface CanonicalInvoiceLine {
  serviceId?: string | null;
  description: string;
  quantity: number;
  unitPrice: number;
  amount?: number;
}

export interface CanonicalInvoiceInput {
  tenantId: string;
  patientId: string;
  encounterId?: string | null;
  currency: string;
  sourceKind: InvoiceSourceKind;
  sourceId?: string | null;
  issuedBy: string;
  paymentTermsDays?: number | null;
  servicePeriod?: { start: string; end: string } | null;
  departmentId?: string | null;
  unitId?: string | null;
  notes?: string | null;
  lines: CanonicalInvoiceLine[];
  now?: Date;
}

/**
 * Creates one canonical invoice with a sequence number, terms and due date. A source can produce at
 * most one invoice (unique source index); the caller handles replays by reading the existing row.
 */
export async function createCanonicalInvoice(tx: Tx, input: CanonicalInvoiceInput): Promise<{ id: string; number: string; dueDate: string | null; total: number }> {
  const now = input.now ?? new Date();
  const id = crypto.randomUUID();
  const number = await allocateDocumentNumber(tx, "invoice", now);
  const terms = input.paymentTermsDays ?? null;
  const dueDate = terms == null ? null : dueDateFor(now, terms);
  await tx`
    insert into invoices (id, tenant_id, patient_id, encounter_id, number, currency, notes, issued_by, department_id, unit_id,
      payment_terms_days, due_date, service_period_start, service_period_end, source_kind, source_id)
    values (${id}, ${input.tenantId}, ${input.patientId}, ${input.encounterId ?? null}, ${number}, ${input.currency}, ${input.notes ?? null},
      ${input.issuedBy}, ${input.departmentId ?? null}, ${input.unitId ?? null}, ${terms}, ${dueDate},
      ${input.servicePeriod?.start ?? null}, ${input.servicePeriod?.end ?? null}, ${input.sourceKind}, ${input.sourceId ?? null})
  `;
  let total = 0;
  for (const line of input.lines) {
    const amount = roundToCurrency(line.amount ?? line.quantity * line.unitPrice, input.currency);
    total = roundToCurrency(total + amount, input.currency);
    await tx`
      insert into invoice_items (id, tenant_id, invoice_id, service_id, description, quantity, unit_price, amount)
      values (${crypto.randomUUID()}, ${input.tenantId}, ${id}, ${line.serviceId ?? null}, ${line.description},
        ${line.quantity}, ${line.unitPrice}, ${amount})
    `;
  }
  return { id, number, dueDate, total };
}

/** Recomputes status without touching linked care work; for sources (POS, agreements) that have none. */
export async function refreshCanonicalStatus(tx: Tx, tenantId: string, invoiceId: string): Promise<void> {
  const totals = await invoiceTotals(tx, tenantId, invoiceId);
  if (!totals || totals.status === "void") return;
  const status = careInvoiceStatus(totals.total, totals.paid);
  if (status !== totals.status) await tx`update invoices set status = ${status} where id = ${invoiceId} and tenant_id = ${tenantId}`;
}

export function newShareToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

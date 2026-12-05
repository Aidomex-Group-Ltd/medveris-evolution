import type { Sql, Tx } from "@medveris/db";
import { withContext } from "@medveris/db";
import {
  agreementPeriod,
  ageingBucket,
  dueDateFor,
  formatDocumentNumber,
  isoDate,
  nextAgreementPeriodStart,
  roundToCurrency,
  type AgreementInterval,
} from "@medveris/domain";
import { errorFields, logEvent, metric } from "@medveris/platform";

/**
 * Scheduled facility-care billing (ENHANCEMENTS Phase 4).
 *
 * - Recurring-care agreements (DEC-05 A) bill each due service period exactly once: the invoice's
 *   (source_kind = 'agreement', source_id = agreement period key) is unique, and the agreement's
 *   next_period_start only advances in the same transaction that creates the invoice.
 * - Overdue reminders record one row per invoice and ageing bucket and publish an
 *   `invoice.overdue` outbox event, so redelivery or a rerun cannot remind twice.
 *
 * Self-contained (no apps/api import) so the jobs package stays dependency-light; the API's manual
 * trigger imports these functions.
 */

export interface CareBillingResult {
  agreementInvoices: number;
  reminders: number;
  tenants: number;
  error: string | null;
}

const CARE_BILLING_INTERVAL_MS = 15 * 60_000;
let lastRun = 0;

/** Deterministic UUID-shaped key for one agreement period, so the unique source index dedupes it. */
async function periodSourceId(agreementId: string, periodStart: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${agreementId}:${periodStart}`)));
  const hex = [...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
}

/** Bills every agreement period that has started on or before `asOf`. Returns the invoices created. */
export async function billDueAgreements(tx: Tx, tenantId: string, asOf: Date, issuedBy: string | null): Promise<number> {
  const today = isoDate(asOf);
  const agreements = await tx`
    select a.id, a.patient_id, a.service_id, a.description, a.billing_interval, a.quantity::float8 as quantity,
           a.payment_terms_days, a.next_period_start, a.ends_on, a.created_by,
           s.price::float8 as price, s.currency, s.active, s.price_status
      from care_billing_agreements a join service_catalog s on s.id = a.service_id
     where a.tenant_id = ${tenantId} and a.status = 'active' and a.next_period_start <= ${today}::date
     order by a.next_period_start
     for update of a
     limit 200
  `;
  let created = 0;
  for (const agreement of agreements) {
    let start = isoDate(new Date(agreement.nextPeriodStart as string));
    const endsOn = agreement.endsOn ? isoDate(new Date(agreement.endsOn as string)) : null;
    const interval = String(agreement.billingInterval) as AgreementInterval;
    // Catch up at most 12 periods per run so a long-paused agreement cannot flood one cycle.
    for (let guard = 0; guard < 12 && start <= today && (!endsOn || start <= endsOn); guard++) {
      if (!agreement.active || agreement.priceStatus !== "approved") break;
      const period = agreementPeriod(start, interval);
      const sourceId = await periodSourceId(String(agreement.id), start);
      const [exists] = await tx`select 1 from invoices where tenant_id = ${tenantId} and source_kind = 'agreement' and source_id = ${sourceId}`;
      if (!exists) {
        const currency = String(agreement.currency);
        const [seq] = await tx`select app.next_document_number('invoice', ${asOf.getUTCFullYear()}) as value`;
        const number = formatDocumentNumber("invoice", asOf.getUTCFullYear(), Number(seq!.value));
        const invoiceId = crypto.randomUUID();
        const terms = Number(agreement.paymentTermsDays);
        await tx`
          insert into invoices (id, tenant_id, patient_id, number, currency, notes, issued_by, payment_terms_days, due_date,
            service_period_start, service_period_end, source_kind, source_id)
          values (${invoiceId}, ${tenantId}, ${agreement.patientId}, ${number}, ${currency},
            ${`Recurring care: ${agreement.description}`}, ${issuedBy ?? agreement.createdBy}, ${terms}, ${dueDateFor(asOf, terms)},
            ${period.start}, ${endsOn && period.end > endsOn ? endsOn : period.end}, 'agreement', ${sourceId})
        `;
        const quantity = Number(agreement.quantity);
        const unitPrice = Number(agreement.price);
        await tx`
          insert into invoice_items (id, tenant_id, invoice_id, service_id, description, quantity, unit_price, amount)
          values (${crypto.randomUUID()}, ${tenantId}, ${invoiceId}, ${agreement.serviceId}, ${String(agreement.description)},
            ${quantity}, ${unitPrice}, ${roundToCurrency(quantity * unitPrice, currency)})
        `;
        await tx`
          insert into outbox_events (id, tenant_id, event_type, aggregate_id, payload, occurred_at, idempotency_key)
          values (${crypto.randomUUID()}, ${tenantId}, 'invoice.created', ${invoiceId},
            ${tx.json({ number, source: "agreement", agreementId: String(agreement.id), periodStart: period.start })}, now(),
            ${`agreement-invoice-${sourceId}`})
          on conflict do nothing
        `;
        created++;
      }
      start = nextAgreementPeriodStart(start, interval);
    }
    const ended = endsOn !== null && start > endsOn;
    await tx`
      update care_billing_agreements
         set next_period_start = ${start}::date, status = ${ended ? "ended" : "active"}, updated_at = now(), version = version + 1
       where id = ${agreement.id}
    `;
  }
  return created;
}

/** Records one reminder per overdue invoice and ageing bucket. Returns the reminders created. */
export async function recordOverdueReminders(tx: Tx, tenantId: string, asOf: Date): Promise<number> {
  const rows = await tx`
    select i.id, i.number, i.due_date, i.patient_id,
           coalesce((select sum(ii.amount) from invoice_items ii where ii.invoice_id = i.id and ii.released_at is null), 0)::float8 as total,
           coalesce((select sum(p.amount) from payments p where p.invoice_id = i.id and p.reversed_at is null), 0)::float8
             - coalesce((select sum(r.amount) from payment_refunds r where r.invoice_id = i.id), 0)::float8 as paid
      from invoices i
     where i.tenant_id = ${tenantId} and i.status in ('open','part-paid') and i.due_date is not null and i.due_date < ${isoDate(asOf)}::date
     order by i.due_date limit 500
  `;
  let created = 0;
  for (const row of rows) {
    const balance = Number(row.total) - Number(row.paid);
    if (balance <= 0) continue;
    const bucket = ageingBucket(new Date(row.dueDate as string), asOf);
    if (bucket === "current") continue;
    const inserted = await tx`
      insert into invoice_reminders (id, tenant_id, invoice_id, ageing_bucket, balance)
      values (${crypto.randomUUID()}, ${tenantId}, ${row.id}, ${bucket}, ${balance})
      on conflict (invoice_id, ageing_bucket) do nothing
      returning id
    `;
    if (!inserted.length) continue;
    await tx`
      insert into outbox_events (id, tenant_id, event_type, aggregate_id, payload, occurred_at, idempotency_key)
      values (${crypto.randomUUID()}, ${tenantId}, 'invoice.overdue', ${row.id},
        ${tx.json({ number: String(row.number), bucket, balance })}, now(), ${`invoice-overdue-${row.id}-${bucket}`})
      on conflict do nothing
    `;
    created++;
  }
  return created;
}

export async function runCareBilling(sql: Sql, asOf = new Date()): Promise<CareBillingResult> {
  const tenants = await sql`select id from tenants where status = 'active'`;
  let agreementInvoices = 0;
  let reminders = 0;
  for (const tenant of tenants) {
    const tenantId = String(tenant.id);
    const result = await withContext(sql, { tenantId, actorKind: "system" }, async (tx) => ({
      agreementInvoices: await billDueAgreements(tx, tenantId, asOf, null),
      reminders: await recordOverdueReminders(tx, tenantId, asOf),
    }));
    agreementInvoices += result.agreementInvoices;
    reminders += result.reminders;
  }
  return { agreementInvoices, reminders, tenants: tenants.length, error: null };
}

export async function maybeRunCareBilling(sql: Sql, enabled: boolean): Promise<CareBillingResult | null> {
  if (!enabled || Date.now() - lastRun < CARE_BILLING_INTERVAL_MS) return null;
  lastRun = Date.now();
  try {
    const result = await runCareBilling(sql);
    if (result.agreementInvoices || result.reminders) metric("jobs.care_billing", 1, result as unknown as Record<string, unknown>);
    return result;
  } catch (error) {
    logEvent("error", "care_billing_failed", errorFields(error, false));
    return { agreementInvoices: 0, reminders: 0, tenants: 0, error: (error as Error).message };
  }
}

-- 181: department stages, invoice links and pay-before-service clearance for department requests.
--
-- Spec §5 and §7, with owner decisions recorded on 2026-12-06:
--   * Payment before service is chosen per department (prepayment_routing_codes) and uses the
--     existing facility deposit percentage (100 = full payment). An empty list keeps today's
--     behaviour: no department waits for payment.
--   * Urgent and emergency requests always proceed. The bypass is recorded on the request and
--     audited.
--   * Finance staff, facility administrators and owners may override a routine request, with a
--     reason.
--   * A request may link the invoice that pays for it (spec §7.4). The composite foreign key keeps
--     the invoice in the same facility without changing the exchange-owned scope guard. The patient
--     match is enforced by the API.
--   * `stage` holds the department's operational step. Clinical facts (report or results verified)
--     are never stored here; they are read from the canonical records.
--
--   * Department staff (laboratory, imaging, pharmacy) cannot read invoices under RLS (migration
--     123), and this migration does not widen that. app.department_request_payment_facts() is a
--     SECURITY DEFINER function bound to one request in the caller's facility. It returns only the
--     linked invoice's total, net paid, currency and status: no line items, payers or methods.
--     It is owned by medveris_exchange, which already holds SELECT on every table it reads.
--
-- Additive and backward compatible: every new column is nullable or defaulted, and existing rows
-- and callers are unchanged.

BEGIN;

alter table public.facility_billing_settings
  add column if not exists prepayment_routing_codes text[] not null default array[]::text[];

alter table public.facility_billing_settings drop constraint if exists facility_billing_settings_prepayment_codes_check;
alter table public.facility_billing_settings add constraint facility_billing_settings_prepayment_codes_check
  check (prepayment_routing_codes <@ array[
    'nursing','maternity','laboratory','imaging','pharmacy','theatre','procedure','finance','records','other'
  ]::text[]);

-- id is already the primary key, so this index is trivially unique; it exists for the composite FK.
create unique index if not exists invoices_tenant_id_id_key on public.invoices (tenant_id, id);

alter table public.department_requests
  add column if not exists invoice_id uuid,
  add column if not exists stage text,
  add column if not exists payment_clearance text,
  add column if not exists payment_clearance_note text,
  add column if not exists payment_cleared_by uuid references public.users(id) on delete restrict,
  add column if not exists payment_cleared_at timestamptz;

alter table public.department_requests drop constraint if exists department_requests_invoice_fk;
alter table public.department_requests add constraint department_requests_invoice_fk
  foreign key (tenant_id, invoice_id) references public.invoices (tenant_id, id) on delete restrict;

alter table public.department_requests drop constraint if exists department_requests_stage_check;
alter table public.department_requests add constraint department_requests_stage_check
  check (stage is null or stage ~ '^[a-z][a-z-]{1,40}$');

alter table public.department_requests drop constraint if exists department_requests_payment_clearance_check;
alter table public.department_requests add constraint department_requests_payment_clearance_check
  check (
    payment_clearance is null
    or (payment_clearance in ('overridden', 'urgent-bypass')
        and payment_cleared_at is not null
        and (payment_clearance <> 'overridden'
             or (payment_cleared_by is not null and length(btrim(coalesce(payment_clearance_note, ''))) >= 3)))
  );

create index if not exists department_requests_invoice_idx
  on public.department_requests (tenant_id, invoice_id) where invoice_id is not null;

alter table public.department_request_events drop constraint if exists department_request_events_event_check;
alter table public.department_request_events add constraint department_request_events_event_check
  check (event in (
    'created','status-changed','assigned','reassigned','priority-changed','due-date-changed','note','escalated',
    'stage-changed','invoice-linked','payment-overridden','payment-bypassed'
  ));

-- Payment facts for one request's linked invoice, without exposing the invoice itself ----------
SET LOCAL ROLE medveris_exchange;

CREATE OR REPLACE FUNCTION app.department_request_payment_facts(p_request uuid)
RETURNS TABLE (invoice_total numeric, invoice_paid numeric, currency text, invoice_status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce((SELECT sum(ii.amount) FROM public.invoice_items ii
                    WHERE ii.invoice_id = i.id AND ii.released_at IS NULL), 0),
         app.invoice_net_paid(i.id),
         i.currency,
         i.status
    FROM public.department_requests r
    JOIN public.invoices i ON i.id = r.invoice_id AND i.tenant_id = r.tenant_id AND i.patient_id = r.patient_id
   WHERE r.id = p_request
     AND r.tenant_id = app.current_tenant();
$$;

REVOKE ALL ON FUNCTION app.department_request_payment_facts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.department_request_payment_facts(uuid) TO medveris_runtime;

RESET ROLE;

COMMIT;

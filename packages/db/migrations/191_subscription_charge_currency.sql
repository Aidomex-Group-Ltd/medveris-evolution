-- Explicit transaction currency for subscription commitments.
--
-- Before this migration a plan change disclosed the package price in UGX but recorded the consent,
-- invoice and payment only in the plan's internal USD reference amount. A customer could therefore
-- approve "UGX 50,000 per month" while the ledger stored "USD 50.00". This migration makes the money
-- that is actually charged explicit and additive:
--
--   * `charge_currency` / `charge_amount_minor` hold the amount the customer is charged, in that
--     currency's own minor units (UGX has no decimal places, so 50,000 is stored as 50000).
--   * The legacy `monthly_price_minor` / `proration_minor` / `total_minor` / `amount_minor` columns
--     keep their USD reference values untouched, so historical records are never reinterpreted.
--   * Historical rows are backfilled with charge = reference and currency = USD.
--
-- Nothing is deleted and existing invoice numbers, periods, consents and payment receipts are kept.

BEGIN;

-- ---------------------------------------------------------------- consents
-- Consents are immutable after acceptance (see app.reject_immutable_mutation), so the new columns are
-- added with a USD default and legacy rows are read through `coalesce(charge_amount_minor, ...)`; no
-- UPDATE is attempted against the immutable history.
ALTER TABLE subscription_consents
  ADD COLUMN charge_currency text NOT NULL DEFAULT 'USD'
    CHECK (charge_currency IN ('USD', 'UGX')),
  ADD COLUMN charge_amount_minor bigint
    CHECK (charge_amount_minor IS NULL OR charge_amount_minor >= 0),
  ADD COLUMN charge_proration_minor bigint
    CHECK (charge_proration_minor IS NULL OR charge_proration_minor >= 0);

-- ---------------------------------------------------------------- invoices and lines
ALTER TABLE subscription_invoices
  ADD COLUMN charge_currency text NOT NULL DEFAULT 'USD'
    CHECK (charge_currency IN ('USD', 'UGX')),
  ADD COLUMN charge_amount_minor bigint
    CHECK (charge_amount_minor IS NULL OR charge_amount_minor >= 0);

ALTER TABLE subscription_invoice_lines
  ADD COLUMN charge_amount_minor bigint
    CHECK (charge_amount_minor IS NULL OR charge_amount_minor >= 0);

ALTER TABLE subscription_payments
  ADD COLUMN charge_currency text NOT NULL DEFAULT 'USD'
    CHECK (charge_currency IN ('USD', 'UGX')),
  ADD COLUMN charge_amount_minor bigint
    CHECK (charge_amount_minor IS NULL OR charge_amount_minor >= 0),
  ADD COLUMN charge_refunded_minor bigint NOT NULL DEFAULT 0
    CHECK (charge_refunded_minor >= 0);

-- One-time backfill of historical rows: the amount actually charged equalled the USD reference.
-- FORCE ROW LEVEL SECURITY is lifted for this transaction only, following migration 189's pattern.
ALTER TABLE subscription_invoices NO FORCE ROW LEVEL SECURITY;
ALTER TABLE subscription_invoice_lines NO FORCE ROW LEVEL SECURITY;
ALTER TABLE subscription_payments NO FORCE ROW LEVEL SECURITY;
ALTER TABLE subscription_consents NO FORCE ROW LEVEL SECURITY;

-- Invoice lines carry an immutability trigger. It is disabled only for this one-time backfill, so no
-- line amount or description is changed; the new column is filled with the line's existing amount.
ALTER TABLE subscription_invoice_lines DISABLE TRIGGER subscription_invoice_lines_immutable;
UPDATE subscription_invoices SET charge_amount_minor = total_minor WHERE charge_amount_minor IS NULL;
UPDATE subscription_invoice_lines SET charge_amount_minor = amount_minor WHERE charge_amount_minor IS NULL;
ALTER TABLE subscription_invoice_lines ENABLE TRIGGER subscription_invoice_lines_immutable;
UPDATE subscription_payments SET charge_amount_minor = amount_minor, charge_refunded_minor = refunded_minor
 WHERE charge_amount_minor IS NULL;

ALTER TABLE subscription_invoices ADD CONSTRAINT subscription_invoices_charge_amount_present
  CHECK (charge_amount_minor IS NOT NULL);
ALTER TABLE subscription_invoice_lines ADD CONSTRAINT subscription_invoice_lines_charge_amount_present
  CHECK (charge_amount_minor IS NOT NULL);

ALTER TABLE subscription_invoices FORCE ROW LEVEL SECURITY;
ALTER TABLE subscription_invoice_lines FORCE ROW LEVEL SECURITY;
ALTER TABLE subscription_payments FORCE ROW LEVEL SECURITY;
ALTER TABLE subscription_consents FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------- published price integrity
-- The three commercial catalogue rows always carry a published fixed price (migration 190 sets it on
-- every existing basic/standard/advanced row). No NOT NULL constraint is added because operators may
-- create additional versioned plan rows with negotiated USD pricing; those keep the documented FX
-- fallback, while a catalogue package always prices from its published UGX amount. Migration and
-- catalogue tests assert that the three package rows are populated.

COMMIT;

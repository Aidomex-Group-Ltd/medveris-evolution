-- Phase 1 finance integrity: append-only invoices/payments, released invoice lines, and
-- auditor/billing read access. Additive and backward compatible: no existing row is rewritten,
-- and every application query that reads a bill total excludes released lines in the same release.
--
-- Numbering: 196 is the highest migration on origin/master (2026-12-11). 197-200 are claimed by
-- open PRs #47 (drugshop POS, 198) and #48 (price lists, 199-200), so this file is 201. Never
-- reuse a number. Rollback: packages/db/rollbacks/201_finance_integrity_rollback.sql.
--
-- facility_finance_manager reaches these tables through the role implication
-- facility_finance_manager -> finance (packages/authz IMPLIED_ROLES), which the session expands
-- into app.roles, so the existing finance policies cover it without being rewritten.

BEGIN;

-- ---------------------------------------------------------------- released invoice lines

-- A bill line is released, not deleted. The unique indexes from 036 already exclude released
-- lines, so a released recommendation/supply can be billed again.
ALTER TABLE invoice_items
  ADD COLUMN IF NOT EXISTS released_by uuid REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS release_reason text;

COMMENT ON COLUMN invoice_items.released_at IS
  'Set when a line is taken off a bill. Money queries must filter released_at IS NULL.';
COMMENT ON COLUMN invoice_items.release_reason IS
  'Why the line was released; the row is retained as financial history.';

-- ---------------------------------------------------------------- delete is not a finance operation

-- The runtime role may add and correct, but never erase a bill, its lines or a payment.
REVOKE DELETE ON invoices, invoice_items, payments FROM medveris_runtime;

-- ---------------------------------------------------------------- immutable posted rows

-- Invoices may still move between payment states and be voided, but their identity and money
-- facts are fixed. Corrections go through void, release, refund or reversal.
CREATE OR REPLACE FUNCTION app.invoice_immutable_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.patient_id IS DISTINCT FROM OLD.patient_id
     OR NEW.number IS DISTINCT FROM OLD.number
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.issued_by IS DISTINCT FROM OLD.issued_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'invoice_identity_immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS invoices_identity_immutable ON invoices;
CREATE TRIGGER invoices_identity_immutable BEFORE UPDATE ON invoices
FOR EACH ROW EXECUTE FUNCTION app.invoice_immutable_guard();

-- A line's money and identity facts never change; a release is one-way. The protected columns
-- are named, not "everything except", because catalog_item_id (155) is ON DELETE SET NULL: when a
-- catalogue row is deleted Postgres nulls the link on the line, and that must keep working. A new
-- column is unprotected until it is added here.
CREATE OR REPLACE FUNCTION app.invoice_item_immutable_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.tenant_id, NEW.invoice_id, NEW.service_id, NEW.description, NEW.quantity, NEW.unit_price,
      NEW.amount, NEW.source, NEW.recommendation_id, NEW.supply_usage_id, NEW.created_by, NEW.created_at,
      NEW.catalog_version)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.invoice_id, OLD.service_id, OLD.description, OLD.quantity, OLD.unit_price,
      OLD.amount, OLD.source, OLD.recommendation_id, OLD.supply_usage_id, OLD.created_by, OLD.created_at,
      OLD.catalog_version) THEN
    RAISE EXCEPTION 'invoice_item_immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.released_at IS NOT NULL AND NEW.released_at IS DISTINCT FROM OLD.released_at THEN
    RAISE EXCEPTION 'invoice_item_release_is_final' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS invoice_items_immutable ON invoice_items;
CREATE TRIGGER invoice_items_immutable BEFORE UPDATE ON invoice_items
FOR EACH ROW EXECUTE FUNCTION app.invoice_item_immutable_guard();

-- A payment's money and identity facts never change; the reversal columns may be set once. This
-- mirrors the append-only refund table. Protected columns are named for the same reason as above.
CREATE OR REPLACE FUNCTION app.payment_immutable_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.tenant_id, NEW.invoice_id, NEW.amount, NEW.currency, NEW.method, NEW.reference, NEW.notes,
      NEW.received_by, NEW.received_at, NEW.receipt_number, NEW.amount_tendered, NEW.change_due,
      NEW.mobile_money_request_id, NEW.idempotency_key)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.invoice_id, OLD.amount, OLD.currency, OLD.method, OLD.reference, OLD.notes,
      OLD.received_by, OLD.received_at, OLD.receipt_number, OLD.amount_tendered, OLD.change_due,
      OLD.mobile_money_request_id, OLD.idempotency_key) THEN
    RAISE EXCEPTION 'payment_immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.reversed_at IS NOT NULL AND NEW.reversed_at IS DISTINCT FROM OLD.reversed_at THEN
    RAISE EXCEPTION 'payment_reversal_is_final' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS payments_immutable ON payments;
CREATE TRIGGER payments_immutable BEFORE UPDATE ON payments
FOR EACH ROW EXECUTE FUNCTION app.payment_immutable_guard();

-- ---------------------------------------------------------------- facility finance roles

-- auditor and billing_officer read money records; neither holds a write policy.
DROP POLICY IF EXISTS invoices_finance_read ON invoices;
CREATE POLICY invoices_finance_read ON invoices FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['auditor','billing_officer'])
);
DROP POLICY IF EXISTS invoice_items_finance_read ON invoice_items;
CREATE POLICY invoice_items_finance_read ON invoice_items FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['auditor','billing_officer'])
);
DROP POLICY IF EXISTS payments_finance_read ON payments;
CREATE POLICY payments_finance_read ON payments FOR SELECT USING (
  tenant_id = app.current_tenant() AND app.has_any_role(ARRAY['auditor','billing_officer'])
);

COMMIT;

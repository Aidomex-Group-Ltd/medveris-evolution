-- Reverses 201. Released lines and their release columns are kept: dropping them would erase
-- financial history, and every reader already filters released_at IS NULL (column from 036).

BEGIN;

DROP POLICY IF EXISTS payments_finance_read ON payments;
DROP POLICY IF EXISTS invoice_items_finance_read ON invoice_items;
DROP POLICY IF EXISTS invoices_finance_read ON invoices;

DROP TRIGGER IF EXISTS payments_immutable ON payments;
DROP FUNCTION IF EXISTS app.payment_immutable_guard();
DROP TRIGGER IF EXISTS invoice_items_immutable ON invoice_items;
DROP FUNCTION IF EXISTS app.invoice_item_immutable_guard();
DROP TRIGGER IF EXISTS invoices_identity_immutable ON invoices;
DROP FUNCTION IF EXISTS app.invoice_immutable_guard();

GRANT DELETE ON invoices, invoice_items, payments TO medveris_runtime;

COMMIT;

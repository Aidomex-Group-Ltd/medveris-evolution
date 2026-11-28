-- Remove default PUBLIC access from security-definer helpers.

BEGIN;

REVOKE ALL ON FUNCTION app.subscription_receipts_for_account(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.subscription_receipt_for_checkout(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.memberships_tenant_has_any(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.memberships_tenant_has_any(uuid) TO medveris_runtime;
REVOKE ALL ON FUNCTION app.memberships_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.memberships_last_admin_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.integration_tokens_tenant_sync() FROM PUBLIC;

COMMIT;

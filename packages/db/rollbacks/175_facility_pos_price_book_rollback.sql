-- Rollback for migration 175 (facility POS product and service price book).
--
-- This removes the facility price book and the till's own sale records. It does not touch the
-- global catalogue, inventory, patients, encounters or any existing invoice: those were never
-- rewritten by the forward migration.
--
-- A POS sale is financial evidence. Export `pos_sales` and `pos_sale_lines` before running this.

BEGIN;

DROP TABLE IF EXISTS pos_sale_lines;
DROP TABLE IF EXISTS pos_sales;
DROP TABLE IF EXISTS facility_price_book_price_history;
DROP FUNCTION IF EXISTS facility_price_book_record_history();
DROP TABLE IF EXISTS facility_price_book_items;
DROP FUNCTION IF EXISTS price_book_touch_updated_at();
DROP TABLE IF EXISTS price_book_categories;

COMMIT;

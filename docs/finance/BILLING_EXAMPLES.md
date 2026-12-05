# BILL-EX-01 – BILL-EX-15: facility-care billing examples

**Status:** Engineering-drafted normative examples for Phase 4 (DEC-05 A, DEC-09 B, DEC-10 A, approved by the project owner 2026-12-05). They are executable: `tests/unit/care-billing-examples.test.ts` asserts every row against `packages/domain/src/care-billing.ts`. Finance/accounting sign-off of the figures is still required before production enablement.

Rules: amounts are in the currency's major unit (UGX has no minor unit; USD has two decimals); rounding is half away from zero; splits put the remainder on the last part; deposits round **up**; dates are UTC calendar days.

| ID | Scenario | Input | Expected |
|---|---|---|---|
| BILL-EX-01 | Cash visit, terms 0 | Issued 2026-03-10, terms 0, total 50,000 UGX, paid 50,000 | Due 2026-03-10; status `paid` |
| BILL-EX-02 | Net-30 terms | Issued 2026-01-15, terms 30 | Due 2026-02-14 |
| BILL-EX-03 | Partial payment | Total 120,000 UGX, paid 50,000 | Status `part-paid`; balance 70,000 |
| BILL-EX-04 | Facility deposit | 30% of 250,000 UGX | Deposit 75,000 |
| BILL-EX-05 | Deposit rounds up | 33% of 100,001 UGX (33,000.33) | Deposit 33,001 |
| BILL-EX-06 | UGX instalments | 100,000 UGX in 3 | 33,333 / 33,333 / 33,334 |
| BILL-EX-07 | USD instalments | 100.00 USD in 3 | 33.33 / 33.33 / 33.34 |
| BILL-EX-08 | Proration | 300,000 UGX for 2026-04-01..30, used 2026-04-11..30 (20 of 30 days) | 200,000 |
| BILL-EX-09 | Proration clipped to the period | 300,000 UGX for 2026-04-01..30, used 2026-03-15..2026-05-15 | 300,000 |
| BILL-EX-10 | Ageing buckets | Due 2026-03-01; as of 2026-03-31 / 2026-05-01 | `1-30` (30 days) / `61-90` (61 days) |
| BILL-EX-11 | Not yet due | Due 2026-03-01; as of 2026-02-20 | `current`, 0 days past due |
| BILL-EX-12 | Month-end agreement | Monthly agreement from 2026-01-31 | Period 2026-01-31..2026-02-27; next start 2026-02-28 |
| BILL-EX-13 | Refund after payment | Total 50,000; paid 50,000; refunded 20,000 (net 30,000) | Status `part-paid` |
| BILL-EX-14 | Reversed payment | Total 50,000; only payment reversed (net 0) | Status `open` |
| BILL-EX-15 | POS document | 42nd invoice of 2026; POS method `card` | Number `INV-2026-000042`; canonical payment method `manual` |

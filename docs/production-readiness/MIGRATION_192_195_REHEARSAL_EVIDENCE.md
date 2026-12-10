# Migrations 192-195 rehearsal evidence

These migrations were first written as 189-192. Master has since used 189 (procedures), 190 (telehealth
media room) and 191 (offline sync), so the package migrations were renumbered to 192-195 and rehearsed again
on top of master's schema (baseline: 141 migrations up to 191).

Isolated rehearsal run with `npx tsx scripts/rehearse-192-195.ts` against a throwaway database
`medveris_rehearsal192_2946232` (created, migrated to 191, seeded, then 192-195 applied as `medveris_migrator`, reconciled, dropped).

Seed before 192: 3 billing accounts, 3 subscriptions (active Standard USD 30.00, active Basic USD 15.00, 7-day trial),
2 USD consents, paid USD invoice 3000 + succeeded payment, open USD invoice 1500 + partially refunded payment (500 refunded),
1 historical USD checkout, and an active divergent UGX 999,999 administrator local price on Standard.

## Reconciliation

| Item | Before 192 | After 195 |
|---|---:|---:|
| count: billing_accounts | 3 | 3 |
| count: subscriptions | 3 | 3 |
| count: consents | 2 | 2 |
| count: invoices | 2 | 2 |
| count: invoice_lines | 2 | 2 |
| count: payments | 2 | 2 |
| count: checkouts | 1 | 1 |
| count: events | 0 | 3 |
| count: notifications | 0 | 3 |
| USD sum: inv_usd | 4500 | 4500 |
| USD sum: lines_usd | 4500 | 4500 |
| USD sum: pay_usd | 4500 | 4500 |
| USD sum: refunded_usd | 500 | 500 |
| USD sum: consent_usd | 4500 | 4500 |
| hash: invoiceHash | 893193f6395cbc24 | 893193f6395cbc24 (unchanged) |
| hash: lineHash | defad01cebcfa07a | defad01cebcfa07a (unchanged) |
| hash: paymentHash | 4748dc7e167dfbdd | 4748dc7e167dfbdd (unchanged) |
| hash: consentHash | 5622868c47eff75e | 5622868c47eff75e (unchanged) |
| hash: checkoutHash | 85ed834e0da3ca22 | 85ed834e0da3ca22 (unchanged) |

- Trial: 2026-11-20T00:00:00.000Z -> 2026-11-27T00:00:00.000Z becomes 2026-12-04T00:00:00.000Z (14 days, start preserved, version 1->2).
- Trial plan: trial_days 7 -> 14; enterprise draft retired (row retained).
- Approved package UGX prices after 195: basic=20000, standard=50000, advanced=100000 (verified by script PASS lines).
- Local prices after 195: 20000, 100000, 999999 all inactive; divergent row retained for audit.
- Seat limits after 192: basic=4, standard=10, advanced=30.
- 194 backfill: all historical charge_currency='USD' and charge amounts equal the USD reference amounts; refunds preserved (charge_refunded_minor = refunded_minor).
- 195 CHECK: update to UGX 999,999 on standard was rejected and the price remained 50,000 (probe rolled back).
- Schema integrity after 192-195: clean.

Result: **PASS (19/19 checks)**, re-run 2026-12-10 after the renumbering. Re-run: `npx tsx scripts/rehearse-192-195.ts` (uses a fresh `medveris_rehearsal192_<pid>` database, never medveris_test/staging/production).

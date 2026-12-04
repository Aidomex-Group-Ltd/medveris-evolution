# Phase 4 finance policy decision note

- **Status:** Design only; DEC-05, DEC-09, and DEC-10 are unapproved.
- **Branch:** `fix/ci-plan-name-test`
- **Date:** 2026-12-04

## Decisions required

- DEC-05: facility invoice terms and service periods; patient service agreements only for repeated care; do not reuse SaaS billing
- DEC-09: customer/payer account types: patient, corporate, and insurer
- DEC-10: anonymous pharmacy sale policy

## Required policy definitions

- invoice versus platform subscription boundary
- customer versus payer
- account ownership and scope
- mandatory anonymous-sale policy
- deposit, minimum payment, and grace rules
- rounding and proration
- void, refund, reversal, and reconciliation states
- numbering authority and uniqueness

## Canonical engine requirement

Patient care, POS, diagnostics, and other supported billable transactions must use one canonical invoice/payment/receipt engine. Separate POS and diagnostics billing implementations are prohibited unless a temporary compatibility adapter produces the same canonical records.

## Required evidence

- finance-approved policy
- reconciliation examples
- BILL-EX-01 through BILL-EX-15 reconciliation
- idempotency and concurrency tests
- receipt snapshot immutability tests

## Current repository foundation

- service catalog and price lists
- invoices and invoice items
- payments, refunds, and manual/mobile-money records
- pharmacy POS sales
- claims and registration billing
- platform SaaS subscriptions as a separate subsystem

## Blockers

- DEC-05, DEC-09, and DEC-10 are unapproved.
- No customer/payer account model exists in the active checkout.
- No universal receipt snapshot or document-numbering model exists in the active checkout.
- No finance E2E exists for the enhancement scope.

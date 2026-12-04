# Phase 5 six-area route inventory draft

- **Status:** Design only; DEC-06 is unapproved.
- **Branch:** `fix/ci-plan-name-test`
- **Date:** 2026-12-04

## Target areas

1. Home
2. Patients
3. Care
4. Departments
5. Finance
6. Administration

## Inventory requirements

- Map every current route from `apps/web/src/lib/nav.ts` to one of the six areas or a documented retirement.
- Preserve legacy URL behavior until parity is demonstrated.
- Define redirect targets for all prior routes.
- Define role and capability visibility for each area.
- Define empty, loading, error, and no-access states.

## Required surfaces

- composed role-aware home
- patient workspace
- department workspace
- finance workspace
- administration workspace
- legacy URL redirect matrix
- navigation parity tests

## Responsive and accessibility requirements

- core tasks at 360 px, 768 px, and 1280 px
- automated accessibility checks
- manual keyboard and screen-reader review
- no critical or serious accessibility issue remaining

## Current model

- React SPA with `@medveris/ui`
- one navigation model in `apps/web/src/lib/nav.ts`
- 14 desktop sections and 5 mobile tabs
- role/module filtering and legacy route inventory

## Blockers

- DEC-06 is unapproved.
- Phases 2-4 are not stable.
- No six-area navigation implementation exists in the active checkout.
- No navigation parity tests exist in the active checkout.

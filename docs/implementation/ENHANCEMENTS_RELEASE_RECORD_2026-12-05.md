# Enhancements release-readiness record: 2026-12-05

- **Branch:** `feat/enhancements-implementation`
- **Scope:** Phase 0 owner record, then Phases 3–6 (engineering) and Phase 7 (readiness documentation only)
- **Authorization:** the project owner approved the DEC-01–06 and DEC-08–10 recommendations on 2026-12-05; DEC-07 stays deferred. Shipping is limited to **pull request only**: no merge, no deploy, no hosted migration.
- **Release decision:** **not released.** Staging and production need separate, recorded authorization.

## Commits

| Commit | Step |
|---|---|
| `d564476` | Phase 0: owner decision record (DEC-07 deferred) |
| `143c609` | Phase 3: patient workspace, purpose-bound discovery, merge redirects |
| `00f17b4` | Phase 4: universal facility-care billing (migration 175) |
| `837ebb6` | Phase 5: six-area navigation, step 1 |
| `18fac2f` | Phase 6: canonical authorization decision point |
| this commit | Phase 7: readiness record, roadmap and log |

## Runtime switches (all default off)

| Variable | Effect when on | Safe default |
|---|---|---|
| `FEATURE_UNIVERSAL_BILLING` | Sequence numbering, terms/due dates, receipt snapshots, share links, recurring-care agreements and the jobs billing sweep | `false`: legacy numbering; terms rejected; write endpoints 403 |
| `FEATURE_SIX_AREA_NAVIGATION` | Six-area shell over the unchanged routes | `false`: 14-section/5-tab model |
| `AUTHZ_ENFORCEMENT` | `shadow` logs divergences; `enforce` refuses unregistered actions and canonical-entry denials | `off`: middleware is a no-op |

Phase 3 endpoints (`/patients/discover`, `/patients/:key/workspace`) are additive and not flag-gated. They stay behind existing staff authentication, role checks, audit and rate limiting.

## Schema

- **Migration `175_universal_care_billing.sql`:**
  - Additive only: new nullable invoice columns, new tables, new functions, and RLS policies for the new tables and the POS-cashier path.
  - Applied **only** to the local synthetic `medveris_test` database.
- No other migration was added.
- Migration 161 is unchanged, and no identifier schema, generator, backfill or alias migration exists (DEC-07 deferred).

**Rollback.**
1. Set every switch above to its default. This restores previous behaviour without a schema change.
2. Migration 175 does not need reversing for rollback: legacy code paths ignore its columns and tables.
3. If a schema reversal is ever required, drop in this order:
   1. the new tables;
   2. the `pharmacy_sales.invoice_id` column;
   3. the new invoice columns and constraints;
   4. the two functions.
4. Only do this after confirming no `source_kind <> 'care'` invoices exist.

## Verification evidence (local, 2026-12-05)

| Check | Result |
|---|---|
| `npm test` on a freshly reset synthetic DB | 143 files, 1,247 tests passed, exit 0 |
| `npm run typecheck` | exit 0 |
| `npm run lint` (`--max-warnings=0`) | exit 0 |
| `npm run build:web` | passed (Phase 5) |
| Playwright `tests/e2e/enhancement-surfaces.spec.ts`, Chromium | 3 passed (360/768/1280 px, no overflow, keyboard activation) |
| `tests/unit/authz-route-coverage.test.ts` | every one of 805 unique live routes resolves to a matrix action or exemption |
| `git diff --check` | clean |

**Note on the first full run.** It failed 11 tests across 3 files (invitations, workspaces, sign-in-verification), all with `No unique facility prefix is available`. This is the long-lived-database exhaustion of the migration 161 prefix space already recorded in DEPT-006. The guarded `npm run db:reset:synthetic -- --yes` (local `medveris_test` only) cleared it, and the rerun is the one recorded above. It is a test-isolation limit, not a regression, and is tracked under DEC-07.

## Not evidenced, so release is blocked

1. A hosted CI run of this branch.
2. Synthetic staging deployment, including migration 175 on staging, after a backup and restore rehearsal.
3. Monitoring for `authz.shadow_divergence` and `jobs.care_billing`, plus alert routing.
4. A shadow-mode soak (`AUTHZ_ENFORCEMENT=shadow`) with every divergence explained before any entry is promoted to `canonical`.
5. Finance sign-off of `docs/finance/BILLING_EXAMPLES.md` before `FEATURE_UNIVERSAL_BILLING` is enabled for any facility.
6. Named Clinical/Operations/Security/Finance/Legal sign-offs. The owner record approves direction, but the roadmap's role-specific evidence fields remain open.
7. DEC-07: no identifier work until it is decided.

## Known limitations

- Billing documents are immutable JSON snapshots with printable views. A server-rendered **PDF** is not implemented.
- The snapshot immutability test proves the runtime role lacks `UPDATE`, and a trigger also blocks changes. A superuser could still alter rows, as with every table.
- Mobile bottom tabs are unchanged in six-area step 1. Step 2 (retiring the 14-section model) has not started.
- Shadow authorization uses route-level context only. Expect `canonical-looser` divergences on care-team, ownership and separation-of-duties checks that need the row, until per-domain resource resolvers exist.
- Deferred until the first RLS policy needs them: `app.has_permission` and `app.in_scope`.

# Production Backup and Recovery Evidence

Date: 2026-11-23
Repo: `/home/aidomex/medveris`
Safety: read-only evidence; no backup, pgBackRest, systemd, secret, or database change was made.

## 1. Evidence

| Evidence | Path |
|---|---|
| Read-only host/unit capture | `/tmp/ready/recovery-readonly.out` |
| Read-only DB/WAL capture | `/tmp/ready/recovery-readonly-db.out` |
| Archiver capture | `/tmp/ready/recovery-archiver.out` |
| Root diagnostic attempt | `/tmp/ready/change1.out` |
| Proposed changes | `/tmp/ready/STEP2_PROPOSED_CHANGES.md` |
| Staging-only PITR plan | `/tmp/ready/STEP2_STAGING_PITR_PLAN.md` |
| Aggregate-only PITR verifier | `/tmp/ready/verify-pitr-staging.sh` |
| Audit report | `docs/audit/PRODUCTION_BACKUP_DISASTER_RECOVERY_REVIEW.md` |

## 2. Current production archive facts

| Check | Evidence |
|---|---|
| `archive_mode` | `on` |
| `archive_command` | `pgbackrest --stanza=medveris archive-push %p` |
| `archive_timeout` | `1min` |
| `last_archived_wal` | `000000010000000300000079` |
| `last_archived_time` | `2026-11-23 10:51:20.900253+00` |
| `last_failed_wal` | `00000001000000010000007D` |
| `last_failed_time` | `2026-11-22 15:01:23.032371+00` |
| `archived_count` | `896` |
| `failed_count` | `141` |
| Recent failure check | `PASS` |
| Archive lag at capture | `00:03:15.769834` |
| Repository free space | `107G` free, `25%` used |
| Repository path | `/var/lib/pgbackrest`, owner `postgres:pgbackrest`, mode `750` |

WAL archiving is currently recent, but this is not proof of recoverability.

## 3. Blocking facts

| ID | Evidence | Disposition |
|---|---|---|
| `DR-CRIT-01` | `PRODUCTION_BACKUP_INVENTORY` absent; no valid `backup-inventory.json`; `backupLabel=""` | `APPLICATION BLOCKED` |
| `DR-CRIT-02` | `pgbackrest.service` observed `activating (start-post)`, `NRestarts=17417` in latest capture; earlier audit snapshot `16221`; exit `37`; `/usr/bin/pgbackrest server` fails with `ERROR: [037]: server command requires option: tls-server-auth` | Critical, operator blocked |
| `DR-CRIT-03` | Existing attestation has `result="pass"` but empty `backupLabel`; provider text mismatch exists in older docs | Not acceptable evidence |
| `DR-HIGH-01` | No post-incident isolated restore/PITR drill accepted | Critical, operator blocked |
| `DR-HIGH-02` | `sudo -n` diagnostics fail with `sudo: interactive authentication is required`; `/etc/pgbackrest/pgbackrest.conf` unreadable by `deploy`; config `stat` blocked by permissions | Operator blocked |
| `INF-MED-01` | No scoped audited sudo diagnostic path | Should-fix |
| `DR-MED-01` | `scripts/ops/medveris-verify-pitr-fixed.sh` is untracked and unsafe as-is | Must not execute as evidence |

## 4. Alerting gaps

- `/etc/medveris/backup-alert-webhook` exists but is empty (`0` bytes).
- `/etc/medveris/healthchecks-ping-url` is non-empty but was not printed.
- No `medveris-health-monitor` unit was found.
- URL reachability is not proof of alert delivery.

## 5. Required operator sequence

No command below was executed in this session.

1. Review and correct the root-run pgBackRest server invocation or disable the unintended server mode with operator approval.
2. Provide a narrowly scoped audited sudo path for `pgbackrest info/check` and config stat.
3. Stop the restart storm and confirm `NRestarts` is stable over a watch window.
4. Capture real inventory: `pgbackrest info --stanza=medveris --output=json`.
5. Store inventory as production secret `PRODUCTION_BACKUP_INVENTORY`.
6. Run an isolated restore/PITR drill using a separate data directory, socket, and port; production remains on `/var/lib/postgresql/18/main`, port `5432`.
7. Record a new attestation with a real full-backup label, target time, checksums, actor, timestamp, RTO, and RPO.
8. Verify `npm run deploy:production:check` passes with the real inventory.

## 6. PITR safety boundary

`scripts/ops/medveris-verify-pitr-fixed.sh` must not be used as evidence. It mutates production pgBackRest config, installs a wrapper/cron, runs `pg_switch_wal()`, writes an attestation, and requires non-empty patient/organization tables.

The reviewed staging plan is `/tmp/ready/STEP2_STAGING_PITR_PLAN.md`; the verifier `/tmp/ready/verify-pitr-staging.sh` compares aggregate counts and catalog state only, and does not read or write PHI.

## 7. Decision

- Observed in production: archival recency only.
- `VERIFIED IN PRODUCTION` for backup/PITR: none.
- Recovery approval is withheld until inventory, service stability, named full-backup label, and isolated PITR evidence pass.

## 8. Isolated PITR drill, 2026-12-05 (accepted evidence)

The owner ran this drill on `medveris-hapi` with the reviewed script `~/medveris-drill.sh`. The script and its remote output were shredded afterwards. The operator's copy of the output is kept off-repo at `~/medveris-drill-output.txt` (mode 0600). Nothing in `/var/lib/postgresql/18/main` or `/etc/postgresql` was changed.

| Item | Value |
|---|---|
| Full backup restored | `20261205-140212F` (14:02:12–14:02:16 UTC; WAL `00000001000000180000006B`). It is the newest full; retention-full=2 expired `20261122-150349F` |
| Recovery target | `--type=time --target="2026-12-05 14:32:36+00" --target-action=promote --archive-mode=off` |
| Marker commit | `txid_current()` → 59922 (assigns an xid only, writes no table data), then `pg_switch_wal()` → `18/77000068` |
| Restore | pgBackRest 2.58.0, 93.1 MB / 5,766 files, completed successfully in 2.7 s |
| Scratch instance | `/var/tmp/pitr-drill`, port 55439, `listen_addresses=''` (unix socket only), `archive_mode=off`, max_* settings copied from live |
| Log | `consistent recovery state reached at 18/6B000158`; `recovery stopping before commit of transaction 59922, time 2026-12-05 14:33:15.167156+00`; `ready to accept connections`; no `FATAL` |
| Promoted | `pg_is_in_recovery() = f` |
| Migrations drill / live | 124 / 124, latest `174_department_escalation_notifications.sql` (by numeric prefix), last applied_at 2026-12-04 20:21:27 UTC on both |
| Counts drill / live | patients 11/11, encounters 5/5, invoices 0/0, payments 0/0 (aggregates only, no PHI read) |
| Cleanup | scratch stopped (`-m fast`) and `/var/tmp/pitr-drill` removed (`ls`: no such file) |
| restoreDrillAt | `2026-12-05T14:33:49Z` |
| restoreDrillBy | `Aidomex-Group-Ltd owner (deploy@medveris-hapi)`, following the operator-account convention of the previous attestation |

**Failed attempt, not evidence.** An earlier attempt on 2026-12-05 failed and was cleaned up. Its `max_connections` was lower than live, so the standby refused to start, and its target time was in the future. It is listed here only as a failed attempt.

**Secrets and gate files.**
- `PRODUCTION_BACKUP_INVENTORY` is set from the fresh `pgbackrest info --stanza=medveris --output=json` capture, taken after `20261205-140212F`: stanza `medveris`, status `0:ok`, cipher aes-256-cbc.
- `PRODUCTION_BACKUP_ATTESTATION` is set from a file that the gate's own `checkBackupAttestation` passed. Fields: provider, targetDatabase, pointInTimeRecovery, encryptedBackups, restoreDrillBy, restoreDrillAt, result, backupLabel, targetTime, recoveryStop, restoreTarget, comparison.
- The local gate files `backup-inventory.json` and `backup-verification.json` now match the secrets. The previous versions are kept as `.bak` (0600).
- The gate reads real pgBackRest JSON since commit `1eeb7ff`. The stanza is read from `name` or `stanza.name`, and the checks are otherwise unchanged.

**pgBackRest service (DR-CRIT-02 / IND-02 service part).**
- `pgbackrest.service` is an unused TLS server-mode unit. It is `disabled`, and `NRestarts` has stayed at 19,371 since 2026-11-23 13:08 UTC, so the restart storm has stopped.
- Backups run from `/etc/cron.d/pgbackrest-medveris`: a daily diff at 02:30, a Sunday full at 03:30 (paused for this release), and a daily `check` at 04:15. The inventory shows the full and diff backups succeeding.
- Follow-up: run `systemctl reset-failed` or `mask` on the unit to clear its failed state.

**Decision.** Backup inventory, named full-backup label and isolated PITR are now **VERIFIED IN PRODUCTION**. The pre-migration dry run passes under the recorded owner exception, with migration 175 as its only problem. The release record has the details.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { applyMigration, loadMigrations, type Migration } from "../../scripts/migrations.js";

/**
 * Migration 196 gives every trial account a fresh fourteen-day trial on the 2026 packages: 192 only
 * extended trials that were still running, so accounts whose seven-day trial had lapsed stayed
 * "Trial ended". These tests put subscriptions in each state, run 196's real body through the real
 * runner as the migrator, check exactly which rows change, and always roll back.
 */

const VERSION = "196_restart_trials_on_new_packages.sql";
const DAY_MS = 86_400_000;

const migrator = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
let migration: Migration;

interface Fixture { id: string; billingAccountId: string }
const fixtures: Record<"expired" | "running" | "cancelled" | "paid", Fixture> = {} as never;

beforeAll(async () => {
  migration = (await loadMigrations()).find((m) => m.version === VERSION)!;
  expect(migration, `${VERSION} must exist`).toBeTruthy();
  await migrator.connect();
});

afterAll(async () => {
  await migrator.end();
});

async function inRolledBackMigration(check: (now: Date) => Promise<void>): Promise<void> {
  await migrator.query("begin");
  try {
    await migrator.query("alter table subscriptions no force row level security");
    await migrator.query("alter table subscription_events no force row level security");
    await migrator.query("alter table billing_notifications no force row level security");
    const rows = (await migrator.query<{ id: string; billing_account_id: string }>(
      `select s.id, s.billing_account_id from subscriptions s join subscription_plans p on p.id = s.plan_id
        where p.code = 'trial' and s.status = 'trialing' order by s.created_at limit 3`,
    )).rows;
    expect(rows.length, "the seeded test database has trial subscriptions").toBe(3);
    const [expired, running, cancelled] = rows.map((r) => ({ id: r.id, billingAccountId: r.billing_account_id }));
    Object.assign(fixtures, { expired, running, cancelled });

    // A seven-day trial that lapsed before 192 could extend it.
    await migrator.query(
      `update subscriptions set status = 'trial_expired', trial_started_at = now() - interval '20 days',
         trial_ends_at = now() - interval '13 days', status_reason = 'Trial ended without a chosen plan' where id = $1`,
      [expired!.id],
    );
    // A trial still running, three days in.
    await migrator.query(
      `update subscriptions set trial_started_at = now() - interval '3 days', trial_ends_at = now() + interval '11 days' where id = $1`,
      [running!.id],
    );
    await migrator.query(`update subscriptions set status = 'cancelled', cancelled_at = now() where id = $1`, [cancelled!.id]);
    // A subscription on a paid package must never be touched, even if its trial dates are old.
    const paid = (await migrator.query<{ id: string; billing_account_id: string }>(
      `select s.id, s.billing_account_id from subscriptions s join subscription_plans p on p.id = s.plan_id
        where p.code = 'trial' and s.status = 'trialing' and s.id <> all($1::uuid[]) order by s.created_at limit 1`,
      [rows.map((r) => r.id)],
    )).rows[0]!;
    fixtures.paid = { id: paid.id, billingAccountId: paid.billing_account_id };
    // Only the fixture skips the consent guard (a paid plan needs a consent row); it is rolled back.
    await migrator.query("alter table subscriptions disable trigger subscriptions_consent_guard");
    await migrator.query(
      `update subscriptions set plan_id = (select id from subscription_plans where code = 'basic' and status = 'approved' order by version desc limit 1),
         status = 'trial_expired', trial_started_at = now() - interval '30 days', trial_ends_at = now() - interval '23 days' where id = $1`,
      [paid.id],
    );
    await migrator.query("alter table subscriptions enable trigger subscriptions_consent_guard");

    await migrator.query("delete from schema_migrations where version = $1", [VERSION]);
    await applyMigration(migrator, migration);
    const now = (await migrator.query<{ now: Date }>("select now()")).rows[0]!.now;
    await check(now);
  } finally {
    await migrator.query("rollback");
  }
}

/** 196 re-forces row-level security as it finishes; lift it again (still inside the rolled-back transaction) to read what it wrote. */
async function readWithoutRls(): Promise<void> {
  for (const table of ["subscriptions", "subscription_events", "billing_notifications"]) {
    await migrator.query(`alter table ${table} no force row level security`);
  }
}

async function subscription(id: string) {
  return (await migrator.query(
    "select status, trial_started_at, trial_ends_at, status_reason, version from subscriptions where id = $1",
    [id],
  )).rows[0];
}

describe("migration 196: fresh fourteen-day trials", () => {
  it("restarts lapsed and running trials at fourteen days from now, and leaves every other subscription alone", async () => {
    await inRolledBackMigration(async (now) => {
      await readWithoutRls();
      for (const key of ["expired", "running"] as const) {
        const row = await subscription(fixtures[key].id);
        expect(row.status, key).toBe("trialing");
        expect(row.trial_started_at.getTime(), key).toBe(now.getTime());
        expect(row.trial_ends_at.getTime() - now.getTime(), key).toBe(14 * DAY_MS);
        expect(row.status_reason, key).toBe("Fresh 14-day trial on the 2026 Medveris packages");
      }
      expect((await subscription(fixtures.cancelled.id)).status).toBe("cancelled");
      const paid = await subscription(fixtures.paid.id);
      expect(paid.status).toBe("trial_expired");
      expect(now.getTime() - paid.trial_ends_at.getTime()).toBeGreaterThan(20 * DAY_MS);
    });
  });

  it("records the previous dates as an immutable event and tells each account once", async () => {
    await inRolledBackMigration(async () => {
      await readWithoutRls();
      const events = (await migrator.query(
        "select from_status, to_status, detail, actor_kind from subscription_events where subscription_id = $1 and event = 'trial-restarted' and occurred_at = now()",
        [fixtures.expired.id],
      )).rows;
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ from_status: "trial_expired", to_status: "trialing", actor_kind: "system" });
      expect(events[0].detail.previousTrialEndsAt).toBeTruthy();
      expect(events[0].detail.trialEndsAt).toBeTruthy();
      const none = await migrator.query("select 1 from subscription_events where subscription_id = any($1::uuid[]) and event = 'trial-restarted' and occurred_at = now()", [[fixtures.cancelled.id, fixtures.paid.id]]);
      expect(none.rowCount).toBe(0);
      const notices = await migrator.query(
        "select title from billing_notifications where dedupe_key = $1",
        [`trial-restart-2026-12:${fixtures.expired.billingAccountId}`],
      );
      expect(notices.rows).toEqual([{ title: "Your free 14-day trial has started again" }]);
    });
  });

  it("leaves forced row-level security on every table it touched", async () => {
    await inRolledBackMigration(async () => {
      const forced = (await migrator.query<{ relname: string; relforcerowsecurity: boolean }>(
        "select relname, relforcerowsecurity from pg_class where relname in ('subscriptions', 'subscription_events', 'billing_notifications') order by relname",
      )).rows;
      expect(forced.every((row) => row.relforcerowsecurity)).toBe(true);
    });
  });
});

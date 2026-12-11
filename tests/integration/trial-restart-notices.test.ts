import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, withContext } from "@medveris/db";
import { runBillingCycle } from "../../apps/jobs/src/billing.js";
import { KAMPALA_TENANT, snapshotSeededSubscription } from "./support.js";

/**
 * A restarted trial (migration 196) is a new trial: its reminder and expiry notices must be sent
 * again. They were deduplicated per subscription only, so an account whose first trial had already
 * been reminded and expired would have heard nothing the second time.
 */

const DAY_MS = 86_400_000;
const jobsSql = createSql(process.env.JOBS_DATABASE_URL!, { max: 2 });
let restore: () => Promise<void>;
let subscriptionId: string;
let billingAccountId: string;

async function setTrial(start: Date, end: Date): Promise<void> {
  await withContext(jobsSql, { actorKind: "system", tenantId: KAMPALA_TENANT }, (tx) => tx`
    update subscriptions set status = 'trialing', trial_started_at = ${start}, trial_ends_at = ${end},
      pending_plan_id = null, pending_consent_id = null, status_changed_at = now(), version = version + 1, updated_at = now()
     where id = ${subscriptionId}`);
}

async function noticeCount(kind: string, since: Date): Promise<number> {
  const [row] = await jobsSql`
    select count(*)::int as n from billing_notifications
     where billing_account_id = ${billingAccountId} and kind = ${kind} and created_at >= ${since}`;
  return Number(row?.n ?? 0);
}

beforeAll(async () => {
  restore = await snapshotSeededSubscription(jobsSql);
  const [row] = await withContext(jobsSql, { actorKind: "system", tenantId: KAMPALA_TENANT }, (tx) => tx`
    select s.id, s.billing_account_id from subscriptions s join tenants t on t.billing_account_id = s.billing_account_id
     where t.id = ${KAMPALA_TENANT} and s.status <> 'cancelled' order by s.created_at limit 1`);
  subscriptionId = String(row!.id);
  billingAccountId = String(row!.billingAccountId);
});

afterAll(async () => {
  await restore();
  await jobsSql.end();
});

describe("trial notices after a trial restart", () => {
  it("reminds and expires the restarted trial again, once each", async () => {
    const testStart = new Date();
    const t0 = new Date(Date.now() - 1000);
    const scope = { accountIds: [billingAccountId] };

    // First trial: reminded three days before the end, then expired.
    await setTrial(new Date(t0.getTime() - 12 * DAY_MS), new Date(t0.getTime() + 2 * DAY_MS));
    await runBillingCycle(jobsSql, { ...scope, now: t0 });
    await runBillingCycle(jobsSql, { ...scope, now: new Date(t0.getTime() + 3 * DAY_MS) });
    expect(await noticeCount("trial-reminder", testStart)).toBe(1);
    expect(await noticeCount("trial-expired", testStart)).toBe(1);

    // Restarted as migration 196 does: a fresh fourteen-day window.
    const restartedAt = new Date(t0.getTime() + 4 * DAY_MS);
    await setTrial(restartedAt, new Date(restartedAt.getTime() + 14 * DAY_MS));
    const nearEnd = new Date(restartedAt.getTime() + 12 * DAY_MS);
    await runBillingCycle(jobsSql, { ...scope, now: nearEnd });
    await runBillingCycle(jobsSql, { ...scope, now: nearEnd });
    expect(await noticeCount("trial-reminder", testStart)).toBe(2);
    const afterEnd = new Date(restartedAt.getTime() + 15 * DAY_MS);
    await runBillingCycle(jobsSql, { ...scope, now: afterEnd });
    await runBillingCycle(jobsSql, { ...scope, now: afterEnd });
    expect(await noticeCount("trial-expired", testStart)).toBe(2);
  });
});

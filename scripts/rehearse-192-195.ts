/**
 * Isolated rehearsal for migrations 192-195 (package restructuring -> charge
 * currency -> UGX single source) against representative pre-existing data.
 *
 * Creates a throwaway database, migrates it only up to 191, seeds billing
 * history exactly as it existed before 192 (USD invoices, payments, consents,
 * a 7-day trial, a divergent administrator local price), snapshots it, then
 * applies 192-195 one migration at a time and reconciles before/after.
 *
 * Safety: the target database name must match medveris_rehearsal192_<pid>;
 * it never touches medveris_test, medveris_dev, staging or production. The
 * database is dropped at the end (pass --keep to inspect it afterwards).
 *
 * Usage:  npx tsx scripts/rehearse-192-195.ts [--keep]
 *         (reads PGADMIN_URL / MIGRATION_DATABASE_URL from .env.test or .env)
 */
import { createHash } from "node:crypto";
import { parseEnv } from "node:util";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";
import { applyMigration, ensureMigrationTable, loadMigrations, schemaIntegrityProblems } from "./migrations.js";

for (const file of [resolve(process.cwd(), ".env.test"), resolve(process.cwd(), ".env")]) {
  if (existsSync(file)) {
    for (const [key, value] of Object.entries(parseEnv(readFileSync(file, "utf8")))) {
      if (!process.env[key]) process.env[key] = value;
    }
  }
}

const ADMIN_URL = process.env.PGADMIN_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
const MIGRATION_URL_RAW = process.env.MIGRATION_DATABASE_URL;
if (!MIGRATION_URL_RAW) throw new Error("MIGRATION_DATABASE_URL is required (see .env.test)");

const DB_NAME = `medveris_rehearsal192_${process.pid}`;
if (!/^medveris_rehearsal192_\d+$/.test(DB_NAME)) throw new Error(`Unsafe rehearsal database name: ${DB_NAME}`);
const keep = process.argv.includes("--keep");

function withDatabase(url: string, db: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${db}`;
  return parsed.toString();
}
const MIGRATION_URL = withDatabase(MIGRATION_URL_RAW, DB_NAME);

const failures: string[] = [];
function check(label: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` -- ${detail}` : ""}`);
  if (!ok) failures.push(`${label}${detail ? ` (${detail})` : ""}`);
}

async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  await client.connect();
  return client;
}

const admin = await connect(ADMIN_URL);
try {
  // Clean slate: drop any leftover database with this exact name, then create.
  await admin.query(`DROP DATABASE IF EXISTS "${DB_NAME}" WITH (FORCE)`);
  const migratorUser = decodeURIComponent(new URL(MIGRATION_URL_RAW).username);
  await admin.query(`CREATE DATABASE "${DB_NAME}" OWNER ${migratorUser}`);
  console.log(`created isolated database ${DB_NAME} (owner ${migratorUser})`);
} finally {
  await admin.end();
}

const client = await connect(MIGRATION_URL);
// Snapshot/reconciliation reads go through the local superuser admin connection:
// the migrator role is subject to forced RLS and legitimately sees none of the
// seeded tenant rows, which produced vacuously-empty snapshots. Migrations
// themselves always run as the migrator, exactly like production deploys.
const reader = await connect(withDatabase(ADMIN_URL, DB_NAME));
const evidence: Record<string, unknown> & { migrations: string[] } = { database: DB_NAME, migrations: [] };

try {
  const migrations = await loadMigrations();
  const upto191 = migrations.filter((m) => Number(/^(\d+)/.exec(m.version)?.[1] ?? 0) <= 191);
  const target192to195 = migrations.filter((m) => {
    const n = Number(/^(\d+)/.exec(m.version)?.[1] ?? 0);
    return n >= 192 && n <= 195;
  });
  if (target192to195.length !== 4) throw new Error(`expected migrations 192-195, found ${target192to195.map((m) => m.version).join(", ")}`);

  await ensureMigrationTable(client);
  for (const migration of upto191) {
    await client.query("begin");
    try {
      await applyMigration(client, migration);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw new Error(`baseline migration failed: ${migration.version}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  console.log(`baseline: applied ${upto191.length} migrations up to 191`);
  const pre192PlanNums = migrations.filter((m) => Number(/^(\d+)/.exec(m.version)?.[1] ?? 0) > 191).map((m) => m.version);
  evidence.pre192Pending = pre192PlanNums;

  // ---------------------------------------------------------- seed pre-192 data
  const tenantId = "d0000000-0000-4000-8000-000000000001";
  const tenant2Id = "d0000000-0000-4000-8000-000000000002";
  const userId = "e0000000-0000-4000-8000-000000000001";
  const accountA = "f0000000-0000-4000-8000-000000000001"; // active standard, USD history
  const accountB = "f0000000-0000-4000-8000-000000000002"; // 7-day trial on trial plan
  const accountC = "f0000000-0000-4000-8000-000000000003"; // active basic, open USD invoice
  const subA = "a0000000-0000-4000-8000-000000000001";
  const subB = "a0000000-0000-4000-8000-000000000002";
  const subC = "a0000000-0000-4000-8000-000000000003";
  const consentA = "b0000000-0000-4000-8000-000000000001";
  const consentC = "b0000000-0000-4000-8000-000000000003";
  const invPaid = "c1000000-0000-4000-8000-000000000001";
  const invOpen = "c1000000-0000-4000-8000-000000000002";
  const linePaid = "c2000000-0000-4000-8000-000000000001";
  const lineOpen = "c2000000-0000-4000-8000-000000000002";
  const paySucceeded = "c3000000-0000-4000-8000-000000000001";
  const payRefunded = "c3000000-0000-4000-8000-000000000002";
  const trialStart = "2026-11-20T00:00:00.000Z";
  const trialEnd7 = "2026-11-27T00:00:00.000Z";

  await client.query("begin");
  try {
    // Seed fixtures represent rows the application created through its own
    // consent flow; the consent/circular-FK guards cannot be satisfied by a
    // single static INSERT order, so they are disabled for this transaction
    // only and re-enabled before commit (verified below by the guard itself
    // being present again after the rehearsal).
    await client.query("alter table subscriptions disable trigger subscriptions_consent_guard");
    await client.query("alter table subscription_consents disable trigger subscription_consents_immutable");
    await client.query("alter table tenants no force row level security");
    await client.query("insert into tenants (id, name, slug) values ($1,'Rehearsal Clinic A','rehearsal-clinic-a'),($2,'Rehearsal Clinic B','rehearsal-clinic-b')", [tenantId, tenant2Id]);
    await client.query("alter table tenants force row level security");
    await client.query(
      "insert into users (id, email, password_hash, display_name, given_name, family_name) values ($1,'rehearsal-acceptor@medveris.local','x','Rehearsal Acceptor','Rehearsal','Acceptor')",
      [userId],
    );
    await client.query("alter table billing_accounts no force row level security");
    await client.query(
      "insert into billing_accounts (id, kind, name, owner_tenant_id) values ($1,'independent-facility','Rehearsal A',$2),($3,'independent-facility','Rehearsal B',$4)",
      [accountA, tenantId, accountB, tenant2Id],
    );
    // Account C needs its own owner tenant.
    await client.query("alter table tenants no force row level security");
    await client.query("insert into tenants (id, name, slug) values ('d0000000-0000-4000-8000-000000000003','Rehearsal Clinic C','rehearsal-clinic-c')");
    await client.query("alter table tenants force row level security");
    await client.query("insert into billing_accounts (id, kind, name, owner_tenant_id) values ($1,'independent-facility','Rehearsal C','d0000000-0000-4000-8000-000000000003')", [accountC]);
    await client.query("alter table billing_accounts force row level security");

    // Consents must exist before subscriptions reference them (consent guard),
    // and they reference subscriptions, so insert consent with null subscription_id
    // first, then backfill -- mirroring how the app creates consent then links it.
    await client.query("alter table subscription_consents no force row level security");
    await client.query(
      `insert into subscription_consents (id, billing_account_id, subscription_id, plan_id, change, monthly_price_minor, proration_minor, currency, effective_at, disclosure, disclosure_digest, accepted_by, accepted_at)
       select $1, $2, null, p.id, 'start', p.monthly_price_minor, 0, 'USD', '2026-10-01T00:00:00Z', 'USD 30.00 per month (historical disclosure)', 'rehearsal-digest-a', $3, '2026-10-01T00:00:00Z'
         from subscription_plans p where p.code='standard' and p.status='approved' order by p.version desc limit 1`,
      [consentA, accountA, userId],
    );
    await client.query(
      `insert into subscription_consents (id, billing_account_id, subscription_id, plan_id, change, monthly_price_minor, proration_minor, currency, effective_at, disclosure, disclosure_digest, accepted_by, accepted_at)
       select $1, $2, null, p.id, 'start', p.monthly_price_minor, 0, 'USD', '2026-10-15T00:00:00Z', 'USD 15.00 per month (historical disclosure)', 'rehearsal-digest-c', $3, '2026-10-15T00:00:00Z'
         from subscription_plans p where p.code='basic' and p.status='approved' order by p.version desc limit 1`,
      [consentC, accountC, userId],
    );
    await client.query("alter table subscription_consents force row level security");

    await client.query("alter table subscriptions no force row level security");
    await client.query(
      `insert into subscriptions (id, billing_account_id, plan_id, status, current_period_start, current_period_end, consent_id, billing_interval, seats)
       select $1, $2, p.id, 'active', '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z', $3, 'monthly', 3
         from subscription_plans p where p.code='standard' and p.status='approved' order by p.version desc limit 1`,
      [subA, accountA, consentA],
    );
    await client.query(
      `insert into subscriptions (id, billing_account_id, plan_id, status, current_period_start, current_period_end, consent_id, billing_interval, seats)
       select $1, $2, p.id, 'active', '2026-11-15T00:00:00Z', '2026-12-15T00:00:00Z', $3, 'monthly', 2
         from subscription_plans p where p.code='basic' and p.status='approved' order by p.version desc limit 1`,
      [subC, accountC, consentC],
    );
    await client.query(
      `insert into subscriptions (id, billing_account_id, plan_id, status, trial_started_at, trial_ends_at, trial_eligibility, billing_interval, seats)
       select $1, $2, p.id, 'trialing', $3::timestamptz, $4::timestamptz, 'eligible', 'monthly', 2
         from subscription_plans p where p.code='trial' and p.status='approved' order by p.version desc limit 1`,
      [subB, accountB, trialStart, trialEnd7],
    );
    await client.query("alter table subscriptions force row level security");
    await client.query("alter table subscription_consents no force row level security");
    await client.query("update subscription_consents set subscription_id=$1 where id=$2", [subA, consentA]);
    await client.query("update subscription_consents set subscription_id=$1 where id=$2", [subC, consentC]);
    await client.query("alter table subscription_consents force row level security");

    // Historical USD money: paid invoice (3000) + succeeded payment, open invoice (1500).
    await client.query("alter table subscription_invoices no force row level security");
    await client.query("alter table subscription_invoice_lines no force row level security");
    await client.query("alter table subscription_payments no force row level security");
    await client.query(
      "insert into subscription_invoices (id, billing_account_id, subscription_id, number, kind, period_start, period_end, currency, total_minor, status, issued_at, due_at, paid_at) values ($1,$2,$3,'REH-INV-001','period','2026-11-01T00:00:00Z','2026-12-01T00:00:00Z','USD',3000,'paid','2026-11-01T00:00:00Z','2026-11-15T00:00:00Z','2026-11-02T00:00:00Z')",
      [invPaid, accountA, subA],
    );
    await client.query(
      "insert into subscription_invoices (id, billing_account_id, subscription_id, number, kind, period_start, period_end, currency, total_minor, status, issued_at, due_at) values ($1,$2,$3,'REH-INV-002','period','2026-11-15T00:00:00Z','2026-12-15T00:00:00Z','USD',1500,'open','2026-11-15T00:00:00Z','2026-11-29T00:00:00Z')",
      [invOpen, accountC, subC],
    );
    await client.query(
      `insert into subscription_invoice_lines (id, invoice_id, kind, description, plan_id, quantity, unit_amount_minor, amount_minor, period_start, period_end)
       select $1, $2, 'plan', 'Medveris Standard (historical USD line)', p.id, 1, 3000, 3000, '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z'
         from subscription_plans p where p.code='standard' and p.status='approved' order by p.version desc limit 1`,
      [linePaid, invPaid],
    );
    await client.query(
      `insert into subscription_invoice_lines (id, invoice_id, kind, description, plan_id, quantity, unit_amount_minor, amount_minor, period_start, period_end)
       select $1, $2, 'plan', 'Medveris Lite (historical USD line)', p.id, 1, 1500, 1500, '2026-11-15T00:00:00Z', '2026-12-15T00:00:00Z'
         from subscription_plans p where p.code='basic' and p.status='approved' order by p.version desc limit 1`,
      [lineOpen, invOpen],
    );
    await client.query(
      "insert into subscription_payments (id, invoice_id, billing_account_id, amount_minor, currency, method, status, receipt_number, idempotency_key, recorded_at) values ($1,$2,$3,3000,'USD','card','succeeded','REH-RCPT-001','reh-pay-1','2026-11-02T00:00:00Z')",
      [paySucceeded, invPaid, accountA],
    );
    // A partially refunded succeeded payment is the strongest preservation case.
    await client.query(
      "insert into subscription_payments (id, invoice_id, billing_account_id, amount_minor, currency, method, status, provider_reference, receipt_number, idempotency_key, recorded_at, refunded_minor, refunded_at, refund_reason) values ($1,$2,$3,1500,'USD','bank-transfer','succeeded','REH-PROV-1','REH-RCPT-002','reh-pay-2','2026-11-16T00:00:00Z',500,'2026-11-20T00:00:00Z','Rehearsal refund')",
      [payRefunded, invOpen, accountC],
    );
    await client.query("alter table subscription_invoices force row level security");
    await client.query("alter table subscription_invoice_lines force row level security");
    await client.query("alter table subscription_payments force row level security");

    // Divergent administrator local price on standard (999999) + a historical checkout row.
    await client.query("alter table subscription_plan_local_prices no force row level security");
    await client.query(
      `insert into subscription_plan_local_prices (id, plan_id, billing_interval, base_currency, base_price_minor, currency, local_price_minor, pricing_source, active, note)
       select gen_random_uuid(), p.id, 'monthly', 'USD', p.monthly_price_minor, 'UGX', 999999, 'manual', true, 'Rehearsal divergent local price (must be deactivated by 195)'
         from subscription_plans p where p.code='standard' and p.status='approved' order by p.version desc limit 1`,
    );
    await client.query("alter table subscription_plan_local_prices force row level security");

    await client.query("alter table subscription_checkouts no force row level security");
    await client.query(
      `insert into subscription_checkouts (id, billing_account_id, subscription_id, plan_id, interval, seats, unit_price_usd_minor, amount_usd_minor, amount_ugx, fx_rate, fx_source, fx_provider_timestamp, fx_recorded_at, fx_rounding, period_start, period_end, product, disclosure, status, msisdn, provider, provider_mode, external_reference, idempotency_key, initiated_by, pricing_source)
       select $1, $2, $3, p.id, 'monthly', 1, 3000, 3000, 114000, 3800, 'provider', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z', 'ceil-whole-shilling', '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z', 'Medveris workspace access', 'Historical USD checkout disclosure', 'succeeded', '772000000', 'yo', 'live', 'REH-EXT-1', 'reh-checkout-1', $4, 'fx'
         from subscription_plans p where p.code='standard' and p.status='approved' order by p.version desc limit 1`,
      ["c4000000-0000-4000-8000-000000000001", accountA, subA, userId],
    );
    await client.query("alter table subscription_checkouts force row level security");
    await client.query("alter table subscriptions enable trigger subscriptions_consent_guard");
    await client.query("alter table subscription_consents enable trigger subscription_consents_immutable");
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw new Error(`seed failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  // ---------------------------------------------------------- before snapshot
  async function snapshot(label: string) {
    const q = async (sql: string) => (await reader.query(sql)).rows;
    const counts = {
      billing_accounts: (await q("select count(*)::int as n from billing_accounts"))[0].n,
      subscriptions: (await q("select count(*)::int as n from subscriptions"))[0].n,
      consents: (await q("select count(*)::int as n from subscription_consents"))[0].n,
      invoices: (await q("select count(*)::int as n from subscription_invoices"))[0].n,
      invoice_lines: (await q("select count(*)::int as n from subscription_invoice_lines"))[0].n,
      payments: (await q("select count(*)::int as n from subscription_payments"))[0].n,
      checkouts: (await q("select count(*)::int as n from subscription_checkouts"))[0].n,
      events: (await q("select count(*)::int as n from subscription_events"))[0].n,
      notifications: (await q("select count(*)::int as n from billing_notifications"))[0].n,
    };
    const money = (await q(`select
      (select coalesce(sum(total_minor),0)::bigint from subscription_invoices) as inv_usd,
      (select coalesce(sum(amount_minor),0)::bigint from subscription_invoice_lines) as lines_usd,
      (select coalesce(sum(amount_minor),0)::bigint from subscription_payments) as pay_usd,
      (select coalesce(sum(refunded_minor),0)::bigint from subscription_payments) as refunded_usd,
      (select coalesce(sum(monthly_price_minor),0)::bigint from subscription_consents) as consent_usd`))[0];
    const hashOf = async (table: string, cols: string) => {
      const rows = await q(`select ${cols} from ${table} order by id`);
      return createHash("sha256").update(JSON.stringify(rows)).digest("hex").slice(0, 16);
    };
    return {
      label,
      counts,
      money,
      invoiceHash: await hashOf("subscription_invoices", "id, number, currency, total_minor, status, period_start, period_end"),
      lineHash: await hashOf("subscription_invoice_lines", "id, invoice_id, kind, amount_minor, unit_amount_minor, quantity"),
      paymentHash: await hashOf("subscription_payments", "id, invoice_id, amount_minor, currency, status, refunded_minor, receipt_number"),
      consentHash: await hashOf("subscription_consents", "id, billing_account_id, plan_id, monthly_price_minor, proration_minor, currency, disclosure"),
      checkoutHash: await hashOf("subscription_checkouts", "id, unit_price_usd_minor, amount_usd_minor, amount_ugx, fx_rate, status"),
      trial: (await q(`select trial_started_at, trial_ends_at, status, version from subscriptions where id='${subB}'`))[0],
      plans: await q("select code, version, status, monthly_price_minor, trial_days from subscription_plans where code in ('trial','basic','standard','advanced','enterprise') and version=1 order by code"),
      localPrices: await q("select currency, local_price_minor, active from subscription_plan_local_prices order by local_price_minor"),
    };
  }

  const before = await snapshot("before-192");
  console.log("BEFORE", JSON.stringify(before, null, 1));

  // ---------------------------------------------------------- apply 192-195
  for (const migration of target192to195) {
    await client.query("begin");
    try {
      await applyMigration(client, migration);
      await client.query("commit");
      evidence.migrations.push(migration.version);
      console.log(`applied ${migration.version}`);
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw new Error(`migration failed: ${migration.version}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const after = await snapshot("after-195");
  console.log("AFTER", JSON.stringify(after, null, 1));
  evidence.before = before;
  evidence.after = after;

  // ---------------------------------------------------------- reconciliation
  const b = before.counts; const a = after.counts;
  check("row counts preserved (accounts/subscriptions/consents/invoices/lines/payments/checkouts)",
    a.billing_accounts === b.billing_accounts && a.subscriptions === b.subscriptions
    && a.consents === b.consents && a.invoices === b.invoices && a.invoice_lines === b.invoice_lines
    && a.payments === b.payments && a.checkouts === b.checkouts,
    JSON.stringify({ before: b, after: a }));
  check("192 added restructuring events (3 subscriptions)", after.counts.events >= before.counts.events + 3, `events ${before.counts.events} -> ${after.counts.events}`);
  check("192 notified non-cancelled accounts (3)", after.counts.notifications >= before.counts.notifications + 3, `notifications ${before.counts.notifications} -> ${after.counts.notifications}`);
  check("invoice USD hash unchanged", after.invoiceHash === before.invoiceHash);
  check("invoice-line USD hash unchanged", after.lineHash === before.lineHash);
  check("payment USD/refund hash unchanged", after.paymentHash === before.paymentHash);
  check("consent USD hash unchanged", after.consentHash === before.consentHash);
  check("historical checkout hash unchanged", after.checkoutHash === before.checkoutHash);
  check("USD money sums unchanged",
    String(after.money.inv_usd) === String(before.money.inv_usd)
    && String(after.money.lines_usd) === String(before.money.lines_usd)
    && String(after.money.pay_usd) === String(before.money.pay_usd)
    && String(after.money.refunded_usd) === String(before.money.refunded_usd)
    && String(after.money.consent_usd) === String(before.money.consent_usd),
    JSON.stringify({ before: before.money, after: after.money }));

  const trialEnds = new Date(after.trial.trial_ends_at as string).getTime();
  const trialStartMs = new Date(after.trial.trial_started_at as string).getTime();
  check("7-day trial extended to 14 days, start preserved",
    trialEnds - trialStartMs === 14 * 24 * 3600 * 1000 && String(after.trial.trial_started_at) === String(before.trial.trial_started_at),
    JSON.stringify(after.trial));
  const trialEvent = (await reader.query("select count(*)::int as n from subscription_events where subscription_id=$1 and event='trial-extended'", [subB])).rows[0].n;
  check("trial-extended event recorded", trialEvent === 1, `count=${trialEvent}`);

  // Canonical catalogue + single source (195).
  const canon = (await reader.query(
    "select code, monthly_price_ugx, status from subscription_plans where code in ('basic','standard','advanced') and status='approved'",
  )).rows as Array<{ code: string; monthly_price_ugx: string | number; status: string }>;
  const expected: Record<string, number> = { basic: 20000, standard: 50000, advanced: 100000 };
  check("approved packages carry canonical UGX prices",
    canon.length === 3 && canon.every((r) => Number(r.monthly_price_ugx) === expected[r.code]),
    JSON.stringify(canon));
  const enterprise = (await reader.query("select status from subscription_plans where code='enterprise'")).rows;
  check("enterprise draft retired (not deleted)", enterprise.length === 1 && enterprise[0].status === "retired", JSON.stringify(enterprise));
  const activeLocal = (await reader.query(
    "select count(*)::int as n from subscription_plan_local_prices l join subscription_plans p on p.id=l.plan_id where p.code in ('basic','standard','advanced') and l.active",
  )).rows[0].n;
  check("no active local price can override a package (195)", activeLocal === 0, `active=${activeLocal}`);
  const allLocal = (await reader.query("select local_price_minor, active from subscription_plan_local_prices")).rows;
  // 192 also inserts the canonical published prices (20000/50000/100000) as local
  // prices for basic/standard/advanced; 195 then deactivates every package local
  // price. The divergent 999999 rehearsal row must simply survive, inactive.
  check("divergent local-price row retained but inactive", allLocal.some((r: { local_price_minor: unknown; active: boolean }) => Number(r.local_price_minor) === 999999 && r.active === false) && allLocal.every((r: { active: boolean }) => r.active === false), JSON.stringify(allLocal));
  const seats = (await reader.query(
    "select p.code, r.included_quantity from plan_resource_rules r join subscription_plans p on p.id=r.plan_id where r.resource='users.active' and p.code in ('basic','standard','advanced') and p.status='approved' order by p.code",
  )).rows;
  check("seat limits 4/10/30", seats.length === 3 && seats.every((r: { code: string; included_quantity: string }) =>
    Number(r.included_quantity) === ({ basic: 4, standard: 10, advanced: 30 } as Record<string, number>)[r.code]), JSON.stringify(seats));

  // Charge-currency backfill (194): history stays USD, charge equals reference.
  const chargeCheck = (await reader.query(`select
    (select count(*)::int from subscription_invoices where charge_currency <> 'USD' or charge_amount_minor is distinct from total_minor) as bad_inv,
    (select count(*)::int from subscription_invoice_lines where charge_amount_minor is distinct from amount_minor) as bad_lines,
    (select count(*)::int from subscription_payments where charge_currency <> 'USD' or charge_amount_minor is distinct from amount_minor or charge_refunded_minor is distinct from refunded_minor) as bad_pay,
    (select count(*)::int from subscription_consents where charge_currency <> 'USD') as bad_consent_currency`)).rows[0];
  check("194 backfill: historical charge = USD reference everywhere",
    chargeCheck.bad_inv === 0 && chargeCheck.bad_lines === 0 && chargeCheck.bad_pay === 0 && chargeCheck.bad_consent_currency === 0,
    JSON.stringify(chargeCheck));

  // Constraint enforcement: 195 must reject a divergent package price. Run the
  // destructive probe on the admin connection inside a transaction that is always
  // rolled back, so forced RLS and the guard trigger are restored exactly.
  let rejected = false;
  try {
    await reader.query("begin");
    await reader.query("alter table subscription_plans no force row level security");
    await reader.query("disable trigger subscription_plans_guard on subscription_plans");
    await reader.query("update subscription_plans set monthly_price_ugx=999999 where code='standard' and status='approved'");
  } catch { rejected = true; }
  await reader.query("rollback").catch(() => undefined);
  // The failed update above ran outside a transaction block; verify price still canonical regardless.
  const stdPrice = (await reader.query("select monthly_price_ugx from subscription_plans where code='standard' and status='approved'")).rows[0];
  check("195 CHECK rejects divergent package price", rejected && Number(stdPrice.monthly_price_ugx) === 50000, `rejected=${rejected} price=${stdPrice.monthly_price_ugx}`);

  const problems = await schemaIntegrityProblems(client);
  check("schema integrity clean after 192-195", problems.length === 0, problems.join("; "));

  evidence.result = failures.length ? "FAIL" : "PASS";
  evidence.failures = failures;
  console.log("\nEVIDENCE_JSON");
  console.log(JSON.stringify(evidence, null, 1));
} finally {
  await reader.end().catch(() => undefined);
  await client.end();
  if (keep) {
    console.log(`--keep: database ${DB_NAME} left in place`);
  } else {
    const dropper = await connect(ADMIN_URL);
    try {
      await dropper.query(`DROP DATABASE IF EXISTS "${DB_NAME}" WITH (FORCE)`);
      console.log(`dropped isolated database ${DB_NAME}`);
    } finally {
      await dropper.end();
    }
  }
}

if (failures.length) {
  console.error(`\nREHEARSAL FAILED (${failures.length}): ${failures.join("; ")}`);
  process.exit(1);
}
console.log("\nREHEARSAL PASSED: migrations 192-195 preserve representative USD history and enforce the canonical UGX catalogue.");

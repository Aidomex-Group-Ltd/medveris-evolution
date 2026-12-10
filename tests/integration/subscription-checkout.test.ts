import { createSign, generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql } from "@medveris/db";
import { planAmountUgx, usdMinorToUgx } from "@medveris/domain";
import { reconcileStuckCheckouts, type BillingCycleResult } from "../../apps/jobs/src/billing.js";
import { FxUnavailableError } from "../../apps/api/src/integrations/fx.js";
import { KAMPALA_TENANT, createHarness, type Session } from "./support.js";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const yoPublicKey = keys.publicKey.export({ type: "spki", format: "pem" }).toString();

function sign(data: string): string {
  const signer = createSign("RSA-SHA1");
  signer.update(data);
  return signer.sign(keys.privateKey).toString("base64");
}

const FX_RATE = 3800;
/** Mutable so a test can change the provider rate after a checkout was created. */
let fxRate = FX_RATE;
/** Set to simulate the provider being unreachable, which is when the manual fallback applies. */
let fxDown = false;
let transactions = 0;
const deposits: string[] = [];

/** Fake Yo! gateway: a deposit answers PENDING with a transaction reference, as the sandbox does. */
async function fakeYo(_url: string, init?: RequestInit): Promise<Response> {
  const body = String(init?.body ?? "");
  deposits.push(body);
  const reference = /<ExternalReference>([^<]+)</.exec(body)?.[1] ?? "";
  if (body.includes("<Method>acdepositfunds</Method>")) {
    transactions += 1;
    return new Response(`<?xml version="1.0" encoding="UTF-8"?><AutoCreate><Response><Status>OK</Status><StatusCode>1</StatusCode><TransactionStatus>PENDING</TransactionStatus><TransactionReference>YOSUB-${transactions}-${reference.slice(-6)}</TransactionReference></Response></AutoCreate>`);
  }
  return new Response(`<AutoCreate><Response><Status>OK</Status><StatusCode>1</StatusCode><TransactionStatus>PENDING</TransactionStatus><TransactionReference>YOSUB-${transactions}</TransactionReference></Response></AutoCreate>`);
}

const h = createHarness("subscription-checkout", {
  env: {
    FEATURE_PAYMENTS: "true", YO_MODE: "sandbox",
    YO_API_USERNAME: "synthetic-yo-user", YO_API_PASSWORD: "synthetic-yo-password", YO_PUBLIC_KEY: yoPublicKey,
  },
  deps: () => ({
    yoTransport: fakeYo,
    fxProvider: {
      name: "test-fx",
      async rate() {
        if (fxDown) throw new FxUnavailableError("The exchange rate provider could not be reached");
        return { base: "USD", quote: "UGX", rate: fxRate, provider: "test-fx", providerTimestamp: new Date(Date.now() - 60_000) };
      },
    },
  }),
});

let admin: Session;
let operator: Session;

beforeAll(async () => {
  admin = await h.login("admin@medveris.local");
  operator = await h.login("reviewer@medveris.local");
  // A previous interrupted run can leave an unresolved prompt, which correctly blocks a new one.
  // Clear only this account's unresolved test checkouts so each run starts from the same state.
  const { withContext } = await import("@medveris/db");
  await withContext(h.sql, { actorKind: "system", tenantId: KAMPALA_TENANT }, async (tx) => {
    await tx`
      update subscription_checkouts set status = 'cancelled', status_detail = 'Cancelled by the test setup', completed_at = now(), updated_at = now()
       where status in ('pending','indeterminate')
         and billing_account_id in (select billing_account_id from tenants where id = ${KAMPALA_TENANT})
    `;
  });
});

afterAll(async () => {
  await h.sql.end({ timeout: 5 });
});

interface Quote {
  interval: string;
  seats: number;
  unitPriceUsdMinor: number;
  amountUsdMinor: number;
  amountUgx: number;
  fx: { rate: number; source: string; providerTimestamp: string | null };
  periodStart: string;
  periodEnd: string;
  nextRenewalAt: string;
  renewalMode: string;
  disclosure: string;
  plan: { id: string; code: string; name: string; monthlyPriceMinor: number } | null;
  pricingSource: string;
}

interface Checkout {
  id: string;
  status: string;
  amountUgx: number;
  amountUsdMinor: number;
  periodEnd: string;
  nextRenewalAt: string;
  externalReference: string;
  canCancel: boolean;
  success?: boolean;
}

async function quote(interval: string, planCode?: string): Promise<Quote> {
  const suffix = planCode ? `&planCode=${planCode}` : "";
  const body = await h.expectOk(await h.call(admin, `/api/v1/billing/subscription-checkout/quote?interval=${interval}${suffix}`));
  return body.quote as Quote;
}

async function startCheckout(interval = "monthly"): Promise<Checkout> {
  const body = await h.post(admin, "/api/v1/billing/subscription-checkout", {
    interval, msisdn: "0772 123456", consent: true,
  }, 201, crypto.randomUUID());
  return body.checkout as Checkout;
}

async function overview(): Promise<any> {
  return h.expectOk(await h.call(admin, "/api/v1/billing/overview"));
}

async function paymentNotification(externalRef: string, amount: number, networkRef: string): Promise<Response> {
  const fields = {
    date_time: "2026-10-30 12:00:00", amount: String(amount), narrative: "Subscription", network_ref: networkRef,
    external_ref: externalRef, msisdn: "256772123456",
  };
  return h.app.fetch(new Request("http://localhost/api/v1/public/payments/yo/subscriptions", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      ...fields,
      signature: sign(fields.date_time + fields.amount + fields.narrative + fields.network_ref + fields.external_ref + fields.msisdn),
    }).toString(),
  }));
}

async function failureNotification(reference: string): Promise<Response> {
  const fields = { failed_transaction_reference: reference, transaction_init_date: "2026-10-30 12:00:00" };
  return h.app.fetch(new Request("http://localhost/api/v1/public/payments/yo/subscriptions/failures", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...fields, verification: sign(fields.failed_transaction_reference + fields.transaction_init_date) }).toString(),
  }));
}

describe("subscription checkout", () => {
  it("quotes every interval at USD 0.50 per active user in UGX", async () => {
    for (const interval of ["daily", "weekly", "monthly", "quarterly", "annually"]) {
      const result = await quote(interval);
      expect(result.interval).toBe(interval);
      expect(result.seats).toBeGreaterThan(0);
      expect(result.unitPriceUsdMinor).toBe(50);
      expect(result.amountUsdMinor).toBe(result.seats * 50);
      expect(result.amountUgx).toBe(usdMinorToUgx(result.amountUsdMinor, FX_RATE));
      expect(result.fx.rate).toBe(FX_RATE);
      expect(result.fx.source).toBe("test-fx");
      expect(new Date(result.periodEnd).getTime()).toBeGreaterThan(new Date(result.periodStart).getTime());
      expect(result.nextRenewalAt).toBe(result.periodEnd);
      expect(result.renewalMode).toBe("manual");
      expect(result.disclosure).toContain("Renewal is manual");
      expect(result.disclosure).toContain(`UGX ${result.amountUgx.toLocaleString("en-UG")}`);
    }
  });

  it("records one checkout, confirms it once from a signed Yo! notification, and extends the paid period", async () => {
    const price = await quote("monthly");
    const key = crypto.randomUUID();
    const created = await h.post(admin, "/api/v1/billing/subscription-checkout", {
      interval: "monthly", msisdn: "0772 123456", consent: true,
    }, 201, key) as { checkout: Checkout };
    expect(created.checkout.status).toBe("pending");
    expect(created.checkout.externalReference).toMatch(/^MS-/);
    expect(created.checkout.amountUgx).toBe(price.amountUgx);

    const replay = await h.post(admin, "/api/v1/billing/subscription-checkout", {
      interval: "monthly", msisdn: "0772 123456", consent: true,
    }, 200, key) as { checkout: Checkout; replayed: boolean };
    expect(replay.replayed).toBe(true);
    expect(replay.checkout.id).toBe(created.checkout.id);
    expect(deposits.filter((body) => body.includes(created.checkout.externalReference))).toHaveLength(1);

    const networkRef = `NET-${crypto.randomUUID()}`;
    const confirmed = await h.expectOk(await paymentNotification(created.checkout.externalReference, created.checkout.amountUgx, networkRef));
    expect(confirmed.status).toBe("succeeded");
    expect(confirmed.applied).toBe(true);

    const duplicate = await h.expectOk(await paymentNotification(created.checkout.externalReference, created.checkout.amountUgx, networkRef));
    expect(duplicate.duplicate).toBe(true);

    const data = await overview();
    expect(data.subscription.status).toBe("active");
    expect(new Date(data.subscription.currentPeriodEnd).toISOString()).toBe(new Date(created.checkout.periodEnd).toISOString());
    expect(data.notifications.some((row: { kind: string }) => row.kind === "payment-received")).toBe(true);
  });

  it("never treats a mismatched amount as payment", async () => {
    const before = await overview();
    const created = await startCheckout("weekly");
    const mismatched = await h.expectOk(await paymentNotification(created.externalReference, created.amountUgx + 1, `NET-${crypto.randomUUID()}`));
    expect(mismatched.status).toBe("indeterminate");
    expect(mismatched.applied).toBe(false);

    const status = await h.expectOk(await h.call(admin, `/api/v1/billing/subscription-checkout/${created.id}`));
    expect(status.checkout.status).toBe("indeterminate");
    expect(status.checkout.statusDetail).toContain("not applied");

    const after = await overview();
    expect(after.subscription.currentPeriodEnd).toBe(before.subscription.currentPeriodEnd);
    await h.post(admin, `/api/v1/billing/subscription-checkout/${created.id}/cancel`, { reason: "Mismatched amount, no charge confirmed" }, 200);
  });

  it("marks a declined prompt failed and keeps the paid period unchanged", async () => {
    const before = await overview();
    const created = await startCheckout("daily");
    const failed = await h.expectOk(await failureNotification(created.externalReference));
    expect(failed.status).toBe("failed");
    const status = await h.expectOk(await h.call(admin, `/api/v1/billing/subscription-checkout/${created.id}`));
    expect(status.checkout.status).toBe("failed");
    const after = await overview();
    expect(after.subscription.currentPeriodEnd).toBe(before.subscription.currentPeriodEnd);
  });

  it("cancels an unresolved prompt without changing access", async () => {
    const created = await startCheckout("quarterly");
    expect(created.canCancel).toBe(true);
    const cancelled = await h.post(admin, `/api/v1/billing/subscription-checkout/${created.id}/cancel`, { reason: "Payer changed their mind" }, 200);
    expect(cancelled.checkout.status).toBe("cancelled");
    const again = await h.call(admin, `/api/v1/billing/subscription-checkout/${created.id}/cancel`, { method: "POST", body: JSON.stringify({ reason: "Second attempt" }) });
    expect(again.status).toBe(409);
  });

  it("reports manual renewal with no automatic charge", async () => {
    const body = await h.expectOk(await h.call(admin, "/api/v1/billing/subscription-renewal"));
    expect(body.renewal.renewalMode).toBe("manual");
    expect(body.renewal.automaticCharge).toBe(false);
    expect(body.renewal.amountUgx).toBeGreaterThan(0);
    expect(body.renewal.disclosure).toContain("Renewal is manual");
  });

  it("keeps displayed and charged UGX amount equal (single rounding, quote lock)", async () => {
    const { withContext } = await import("@medveris/db");
    const price = await quote("monthly");
    const created = await startCheckout("monthly");
    expect(created.amountUgx).toBe(price.amountUgx);
    // Change provider rate after checkout is created; stored quote/amount must remain unchanged.
    fxRate = FX_RATE + 777;
    const [row] = await withContext(h.sql, { actorKind: "system", tenantId: KAMPALA_TENANT }, (tx) =>
      tx`select amount_ugx, fx_rate from subscription_checkouts where id = ${created.id}`);
    expect(Number(row?.amountUgx)).toBe(price.amountUgx);
    expect(Number(row?.fxRate)).toBe(FX_RATE);
    fxRate = FX_RATE;
    await h.post(admin, `/api/v1/billing/subscription-checkout/${created.id}/cancel`, { reason: "quote lock verification cleanup" }, 200);
  });

  it("refreshes the shared rate cache as the system actor, not the requesting staff actor", async () => {
    const { withContext } = await import("@medveris/db");
    // A staff member asking for a quote triggers the provider fetch and the cache write.
    const result = await quote("monthly");
    expect(result.fx.source).toBe("test-fx");
    const [cached] = await withContext(h.sql, { actorKind: "system", tenantId: KAMPALA_TENANT }, (tx) =>
      tx`select rate, provider from subscription_fx_rates where base = 'USD' and quote = 'UGX'`);
    expect(cached, "the quote should have persisted the provider rate").toBeDefined();
    expect(Number(cached?.rate)).toBe(FX_RATE);
    expect(cached?.provider).toBe("test-fx");
    // The same table refuses the write when it is attempted as the requesting staff actor,
    // because the rate is shared pricing state rather than tenant data (migration 136).
    await expect(withContext(h.sql, { actorKind: "staff", tenantId: KAMPALA_TENANT }, (tx) =>
      tx`insert into subscription_fx_rates (base, quote, rate, provider, provider_timestamp, fetched_at)
         values ('EUR', 'UGX', 1, 'test-eur', now(), now())`,
    )).rejects.toThrow(/row-level security|permission denied/i);
  });

  it("uses the most recently set manual rate when more than one is valid", async () => {
    const { withContext } = await import("@medveris/db");
    // Manual rates only apply when the provider is unreachable and the cached rate is stale.
    fxDown = true;
    await withContext(h.sql, { actorKind: "system", tenantId: KAMPALA_TENANT }, async (tx) => {
      await tx`update subscription_fx_rates set provider_timestamp = now() - interval '30 days', fetched_at = now() - interval '30 days'
                where base = 'USD' and quote = 'UGX'`;
      // Rows are retired by expiry, not deletion: migration 136 grants no DELETE policy on either
      // table (a break-glass rate lapses; it is never removed).
      await tx`update subscription_fx_manual_rates set expires_at = now() - interval '1 second'
                where base = 'USD' and quote = 'UGX'`;
      // Both rows are valid (non-expired, set within FX_MAX_AGE_HOURS), but the older rate has the
      // longer window. The operator's latest correction must win, not the longest expiry.
      await tx`insert into subscription_fx_manual_rates (id, base, quote, rate, set_at, expires_at, note) values
        (gen_random_uuid(), 'USD', 'UGX', 3900, now() - interval '20 hours', now() + interval '8 days', 'older rate, longer window'),
        (gen_random_uuid(), 'USD', 'UGX', 3950, now() - interval '1 hour',  now() + interval '2 hours', 'newer correction, shorter window')`;
    });
    try {
      const result = await quote("monthly");
      expect(result.fx.source).toBe("manual");
      expect(result.fx.rate).toBe(3950);
    } finally {
      fxDown = false;
      await withContext(h.sql, { actorKind: "system", tenantId: KAMPALA_TENANT }, async (tx) => {
        await tx`update subscription_fx_manual_rates
                    set set_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'
                  where base = 'USD' and quote = 'UGX' and expires_at > now()`;
        await tx`update subscription_fx_rates set rate = ${FX_RATE}, provider = 'test-fx', provider_timestamp = now(), fetched_at = now()
                  where base = 'USD' and quote = 'UGX'`;
      });
    }
  });

  it("quotes an approved plan at its published UGX price and records the plan on the checkout", async () => {
    const standard = await quote("monthly", "standard");
    expect(standard.plan?.code).toBe("standard");
    expect(standard.plan?.name).toBe("Medveris Standard");
    expect(standard.amountUsdMinor).toBe(3000);
    // Standard carries the fixed published monthly price: UGX 50,000, ahead of any FX conversion.
    expect(standard.amountUgx).toBe(50_000);
    expect(["plan-local-price", "plan-published-price"]).toContain(standard.pricingSource);

    const professional = await quote("monthly", "professional");
    expect(professional.plan?.code).toBe("advanced");
    // A prior suite may approve a newer `advanced` version under its synthetic name; either the
    // published Medveris Pro catalogue row or that approved version is valid.
    expect(["Medveris Pro", "Professional"]).toContain(professional.plan?.name);
    expect(professional.amountUsdMinor).toBe(professional.plan?.monthlyPriceMinor);

    const created = await h.post(admin, "/api/v1/billing/subscription-checkout", {
      interval: "monthly", msisdn: "0772 123456", planCode: "standard", consent: true,
    }, 201, crypto.randomUUID()) as { checkout: Checkout & { planId: string | null; pricingSource: string } };
    expect(created.checkout.planId).toBe(standard.plan?.id);
    expect(["plan-local-price", "plan-published-price"]).toContain(created.checkout.pricingSource);
    expect(created.checkout.amountUsdMinor).toBe(3000);
    expect(created.checkout.amountUgx).toBe(50_000);
    await h.post(admin, `/api/v1/billing/subscription-checkout/${created.checkout.id}/cancel`, { reason: "plan checkout verification cleanup" }, 200);
  });

  it("prices N intervals as the unit rate times N and records the duration and pricing basis", async () => {
    const one = await quote("daily", "standard");
    const ten = await h.expectOk(await h.call(admin, "/api/v1/billing/subscription-checkout/quote?interval=daily&count=10&planCode=standard"));
    const tenDays = ten.quote as Quote & { count: number; durationLabel: string; pricingBasis: Record<string, unknown> };
    expect(tenDays.count).toBe(10);
    expect(tenDays.durationLabel).toBe("10 days");
    expect(tenDays.amountUsdMinor).toBe(one.amountUsdMinor * 10);
    // The fixed published package price is derived for the chosen interval; one rounding, never per day.
    expect(tenDays.amountUgx).toBe(planAmountUgx(50_000, "daily") * 10);
    expect(tenDays.pricingSource).toBe("plan-published-price");
    expect(new Date(tenDays.periodEnd).getTime() - new Date(tenDays.periodStart).getTime()).toBe(10 * 24 * 60 * 60 * 1000);
    expect(tenDays.disclosure).toContain("for 10 days");
    expect(tenDays.pricingBasis).toMatchObject({ rule: "unit-rate-times-count", interval: "daily", count: 10, unitAmountUsdMinor: one.amountUsdMinor });

    // Paying a plan needs a recorded plan consent (database guard), so the paid flow uses the per-seat product.
    const seatDay = await quote("daily");
    const created = await h.post(admin, "/api/v1/billing/subscription-checkout", {
      interval: "daily", count: 10, msisdn: "0772 123456", consent: true,
    }, 201, crypto.randomUUID()) as { checkout: Checkout & { count: number; pricingBasis: Record<string, unknown> } };
    expect(created.checkout.count).toBe(10);
    expect(created.checkout.amountUsdMinor).toBe(seatDay.amountUsdMinor * 10);
    expect(created.checkout.amountUgx).toBe(usdMinorToUgx(seatDay.amountUsdMinor * 10, FX_RATE));
    expect(created.checkout.pricingBasis).toMatchObject({ count: 10, unitAmountUsdMinor: seatDay.amountUsdMinor, seats: seatDay.seats });

    const confirmed = await h.expectOk(await paymentNotification(created.checkout.externalReference, created.checkout.amountUgx, `NET-${crypto.randomUUID()}`));
    expect(confirmed.status).toBe("succeeded");
    const data = await overview();
    expect(new Date(data.subscription.currentPeriodEnd).toISOString()).toBe(new Date(created.checkout.periodEnd).toISOString());

    // The next renewal is quoted for the same duration the customer last paid for.
    const renewal = await h.expectOk(await h.call(admin, "/api/v1/billing/subscription-renewal"));
    expect(renewal.renewal.interval).toBe("daily");
    expect(renewal.renewal.count).toBe(10);
    expect(renewal.renewal.durationLabel).toBe("10 days");
  });

  it("multiplies an administrator local price by the count", async () => {
    const planId = "c0000000-0000-4000-8000-000000000003";
    await h.post(operator, `/api/v1/platform/billing/plans/${planId}/local-price`, {
      billingInterval: "monthly", currency: "UGX", localPriceUgx: 110000,
    }, 201);
    try {
      const body = await h.expectOk(await h.call(admin, "/api/v1/billing/subscription-checkout/quote?interval=monthly&count=3&planCode=standard"));
      expect(body.quote.amountUgx).toBe(330000);
      expect(body.quote.amountUsdMinor).toBe(9000);
      expect(body.quote.pricingSource).toBe("plan-local-price");
      expect(body.quote.pricingBasis).toMatchObject({ unitAmountUgx: 110000, count: 3 });
      expect(body.quote.disclosure).toContain("UGX 110,000 per month × 3");
    } finally {
      const { withContext } = await import("@medveris/db");
      await withContext(h.sql, { actorKind: "system", tenantId: KAMPALA_TENANT }, async (tx) => {
        await tx`update subscription_plan_local_prices set active = false, updated_at = now() where plan_id = ${planId} and active = true`;
      });
    }
  });

  it("rejects a count outside the interval's range before any prompt is sent", async () => {
    const before = deposits.length;
    const tooMany = await h.call(admin, "/api/v1/billing/subscription-checkout/quote?interval=annually&count=6&planCode=standard");
    expect(tooMany.status).toBe(422);
    const zero = await h.call(admin, "/api/v1/billing/subscription-checkout/quote?interval=daily&count=0");
    expect([400, 422]).toContain(zero.status);
    await h.post(admin, "/api/v1/billing/subscription-checkout", {
      interval: "monthly", count: 37, msisdn: "0772 123456", planCode: "standard", consent: true,
    }, 422, crypto.randomUUID());
    expect(deposits.length).toBe(before);
  });

  it("lets only a platform operator read and change pricing controls", async () => {
    const denied = await h.call(admin, "/api/v1/platform/billing/pricing");
    expect(denied.status).toBe(403);
    const allowed = await h.expectOk(await h.call(operator, "/api/v1/platform/billing/pricing"));
    expect(allowed.settings).toBeDefined();
    expect(Array.isArray(allowed.localPrices)).toBe(true);
  });

  it("uses an administrator local price ahead of automatic conversion, then falls back when retired", async () => {
    const planId = "c0000000-0000-4000-8000-000000000003";
    const created = await h.post(operator, `/api/v1/platform/billing/plans/${planId}/local-price`, {
      billingInterval: "monthly", currency: "UGX", localPriceUgx: 120000,
    }, 201) as { id: string };
    try {
      const local = await quote("monthly", "standard");
      expect(local.amountUgx).toBe(120000);
      expect(local.amountUsdMinor).toBe(3000);
      expect(local.pricingSource).toBe("plan-local-price");
      expect(local.fx.source).toBe("plan-local-price");

      await h.post(operator, `/api/v1/platform/billing/plans/${planId}/local-price/${created.id}/deactivate`, {}, 200);
      const automatic = await quote("monthly", "standard");
      // With no administrator override the fixed published package price applies, not FX conversion.
      expect(automatic.amountUgx).toBe(50_000);
      expect(automatic.pricingSource).toBe("plan-published-price");
    } finally {
      const { withContext } = await import("@medveris/db");
      await withContext(h.sql, { actorKind: "system", tenantId: KAMPALA_TENANT }, async (tx) => {
        await tx`update subscription_plan_local_prices set active = false, updated_at = now()
                  where plan_id = ${planId} and active = true`;
      });
    }
  });

  it("records an operator fallback rate and uses it only when provider and cache are unavailable", async () => {
    const { withContext } = await import("@medveris/db");
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const saved = await h.post(operator, "/api/v1/platform/billing/pricing/fx/manual-rate", {
      rate: 4100, expiresAt, note: "integration fallback verification",
    }, 201) as { id: string };
    expect(saved.id).toBeTruthy();
    fxDown = true;
    try {
      await withContext(h.sql, { actorKind: "system", tenantId: KAMPALA_TENANT }, async (tx) => {
        await tx`update subscription_fx_rates set provider_timestamp = now() - interval '30 days', fetched_at = now() - interval '30 days'
                  where base = 'USD' and quote = 'UGX'`;
        await tx`update subscription_fx_manual_rates set expires_at = now() - interval '1 second'
                  where base = 'USD' and quote = 'UGX' and id <> ${saved.id} and expires_at > now()`;
      });
      const fallback = await quote("monthly");
      expect(fallback.fx.source).toBe("manual");
      expect(fallback.fx.rate).toBe(4100);
      expect(fallback.amountUgx).toBe(usdMinorToUgx(fallback.amountUsdMinor, 4100));
    } finally {
      fxDown = false;
      await withContext(h.sql, { actorKind: "system", tenantId: KAMPALA_TENANT }, async (tx) => {
        await tx`update subscription_fx_manual_rates
                    set set_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'
                  where base = 'USD' and quote = 'UGX' and expires_at > now()`;
        await tx`update subscription_fx_rates set rate = ${FX_RATE}, provider = 'test-fx', provider_timestamp = now(), fetched_at = now()
                  where base = 'USD' and quote = 'UGX'`;
      });
    }
  });

  it("fails closed and records the failure when automatic conversion is disabled without a manual rate", async () => {
    const { withContext } = await import("@medveris/db");
    await h.post(operator, "/api/v1/platform/billing/pricing/settings", {
      automaticConversionEnabled: false, cacheValidityHours: 24, note: "integration fail-closed verification",
    }, 200);
    fxDown = true;
    try {
      await withContext(h.sql, { actorKind: "system", tenantId: KAMPALA_TENANT }, async (tx) => {
        await tx`update subscription_fx_rates set provider_timestamp = now() - interval '30 days', fetched_at = now() - interval '30 days'
                  where base = 'USD' and quote = 'UGX'`;
        await tx`update subscription_fx_manual_rates
                    set set_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'
                  where base = 'USD' and quote = 'UGX' and expires_at > now()`;
      });
      // The legacy per-seat product is still converted from USD and must fail closed without a rate.
      const response = await h.call(admin, "/api/v1/billing/subscription-checkout/quote?interval=monthly");
      const body = await h.json(response);
      expect(response.status).toBe(503);
      expect(body.error.code).toBe("exchange_rate_unavailable");
      const [failure] = await withContext(h.sql, { actorKind: "system", tenantId: KAMPALA_TENANT }, (tx) =>
        tx`select outcome, reason from subscription_fx_failures order by occurred_at desc limit 1`);
      expect(failure?.outcome).toBe("unavailable");
      expect(String(failure?.reason)).toContain("automatic conversion is disabled");
    } finally {
      fxDown = false;
      await h.post(operator, "/api/v1/platform/billing/pricing/settings", {
        automaticConversionEnabled: true, cacheValidityHours: 24, note: "integration cleanup",
      }, 200);
      await withContext(h.sql, { actorKind: "system", tenantId: KAMPALA_TENANT }, async (tx) => {
        await tx`update subscription_fx_rates set rate = ${FX_RATE}, provider = 'test-fx', provider_timestamp = now(), fetched_at = now()
                  where base = 'USD' and quote = 'UGX'`;
      });
    }
  });

  it("refuses an implausible provider jump and keeps the last accepted rate", async () => {
    const { withContext } = await import("@medveris/db");
    const baseline = await quote("monthly");
    expect(baseline.fx.rate).toBe(FX_RATE);
    fxRate = FX_RATE * 2;
    try {
      const result = await quote("monthly");
      // The doubling is more than the default 25% band, so the fresh cache wins and the jump is recorded.
      expect(result.fx.rate).toBe(FX_RATE);
      const [failure] = await withContext(h.sql, { actorKind: "system", tenantId: KAMPALA_TENANT }, (tx) =>
        tx`select outcome from subscription_fx_failures order by occurred_at desc limit 1`);
      expect(failure?.outcome).toBe("provider_implausible");
    } finally {
      fxRate = FX_RATE;
    }
  });

  it("flags a long-unresolved checkout without changing its money state", async () => {
    const { withContext } = await import("@medveris/db");
    const created = await startCheckout("monthly");
    await withContext(h.sql, { actorKind: "system", tenantId: KAMPALA_TENANT }, (tx) =>
      tx`update subscription_checkouts set updated_at = now() - interval '25 hours' where id = ${created.id}`);
    const jobsSql = createSql(process.env.JOBS_DATABASE_URL!, { max: 2 });
    try {
      const result: BillingCycleResult = {
        trialsExpired: 0, trialsConverted: 0, remindersSent: 0, renewals: 0, cancellations: 0,
        pastDue: 0, restricted: 0, snapshots: 0, thresholdNotices: 0, evaluations: 0, staleCheckouts: 0, checkoutNotices: 0,
      };
      await reconcileStuckCheckouts(jobsSql, new Date(), result);
      expect(result.staleCheckouts).toBeGreaterThanOrEqual(1);
      const [notice] = await jobsSql`select kind from billing_notifications where dedupe_key = ${`checkout-unresolved:${created.id}`}`;
      expect(notice?.kind).toBe("checkout-unresolved");
      const [row] = await jobsSql`select status from subscription_checkouts where id = ${created.id}`;
      expect(row?.status).toBe("pending");
    } finally {
      await jobsSql.end({ timeout: 5 });
      await h.post(admin, `/api/v1/billing/subscription-checkout/${created.id}/cancel`, { reason: "reconciliation test cleanup" }, 200);
    }
  });
});

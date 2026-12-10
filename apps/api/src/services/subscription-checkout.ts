import { withContext, type Tx } from "@medveris/db";
import {
  assertIntervalCount,
  billingDurationLabel,
  billingDurationPeriod,
  canonicalJson,
  canonicalPackage,
  exchangeRateIsStaleHours,
  maskMsisdn,
  packageAmountUgx,
  packageCheckoutDisclosure,
  sha256Hex,
  type BillingInterval,
  type DurationPricingBasis,
} from "@medveris/domain";
import { notifyAccount, recordSubscriptionEvent } from "../../../jobs/src/billing.js";
import type { AppConfig } from "../config.js";
import { createFxProvider, FxUnavailableError, maskFxSecrets } from "../integrations/fx.js";
import { writeAudit } from "../lib/audit.js";
import { AppError, ConflictError, NotFoundError, ValidationError } from "../lib/errors.js";
import type { AppDeps } from "../types.js";

export interface SubscriptionFx {
  base: "USD";
  quote: "UGX";
  rate: number;
  source: string;
  providerTimestamp: Date | null;
  recordedAt: Date;
  fallback: boolean;
}

export interface CheckoutQuote {
  interval: BillingInterval;
  /** How many intervals this quote pays for (1 unless the customer chose a longer duration). */
  count: number;
  /** "10 days", "1 month": the duration in words, for confirmation screens. */
  durationLabel: string;
  seats: number;
  /** The published package price is always charged in UGX; there is no USD alternative. */
  chargeCurrency: "UGX";
  /** Whole shillings for one interval and for the whole quoted duration. */
  unitChargeMinor: number;
  monthlyChargeMinor: number;
  amountUgx: number;
  /** Legacy USD reference retained only inside the platform ledger; never a customer price. */
  unitPriceUsdMinor: number;
  amountUsdMinor: number;
  fx: SubscriptionFx;
  periodStart: Date;
  periodEnd: Date;
  nextRenewalAt: Date;
  renewalMode: "manual";
  product: string;
  disclosure: string;
  minUgx: number;
  /** The approved plan chosen for this checkout, or null for the legacy per-seat product. */
  plan: { id: string; code: string; name: string; monthlyPriceMinor: number; monthlyPriceUgx: number | null } | null;
  /** `plan-local-price`, the provider name, `manual` or the cache source that priced this quote. */
  pricingSource: string;
  /** Human wording for the rounding applied to `amountUgx` (e.g. "up to the nearest UGX 100"). */
  roundingLabel: string;
  /** The recorded pricing basis: one-interval amounts times the count. */
  pricingBasis: DurationPricingBasis;
}

export interface PricingSettings {
  automaticConversionEnabled: boolean;
  cacheValidityHours: number;
}

export interface PlanLocalPrice {
  id: string;
  localPriceMinor: number;
  currency: string;
  effectiveFrom: Date;
  note: string | null;
}

export interface CheckoutActor {
  kind: "system" | "staff";
  userId: string | null;
  tenantId: string;
}

export interface FxResolutionContext {
  billingAccountId?: string | null;
  correlationId?: string | null;
  tenantId?: string | null;
  planId?: string | null;
}

const FX_EVENT = "subscription_fx_rate";

function fxLog(level: "info" | "warn" | "error", event: string, detail: Record<string, unknown>) {
  const payload = { event, level, ...detail };
  if (level === "error") console.error(JSON.stringify(payload));
  else if (level === "warn") console.warn(JSON.stringify(payload));
  else console.log(JSON.stringify(payload));
}

function stale(maxAgeHours: number, when: Date | null, now: Date): boolean {
  if (!when) return true;
  return exchangeRateIsStaleHours(when, now, maxAgeHours);
}

/** The platform pricing controls, with environment values as the safe default. */
export async function loadPricingSettings(tx: Tx, config: AppConfig): Promise<PricingSettings> {
  const [row] = await tx`
    select automatic_conversion_enabled, cache_validity_hours from subscription_pricing_settings where id = 'default'
  `;
  return {
    automaticConversionEnabled: row ? Boolean(row.automaticConversionEnabled) : true,
    cacheValidityHours: row ? Number(row.cacheValidityHours) : config.subscription.fxMaxAgeHours,
  };
}

/** An administrator-configured local price is valid only while active and inside its window. */
export async function planLocalPrice(
  tx: Tx,
  planId: string,
  interval: BillingInterval,
  currency = "UGX",
  now = new Date(),
): Promise<PlanLocalPrice | null> {
  const [row] = await tx`
    select id, local_price_minor, currency, effective_from, note
      from subscription_plan_local_prices
     where plan_id = ${planId} and billing_interval = ${interval} and currency = ${currency}
       and active = true and effective_from <= ${now}
       and (effective_to is null or effective_to > ${now})
     order by effective_from desc limit 1
  `;
  return row ? {
    id: String(row.id), localPriceMinor: Number(row.localPriceMinor), currency: String(row.currency),
    effectiveFrom: new Date(row.effectiveFrom as Date), note: row.note == null ? null : String(row.note),
  } : null;
}

async function recordFxFailure(
  deps: Pick<AppDeps, "sql">,
  ctx: FxResolutionContext,
  detail: { outcome: string; reason: string; provider?: string | null; planId?: string | null },
): Promise<void> {
  try {
    await withContext(deps.sql, { actorKind: "system", tenantId: ctx.tenantId ?? null }, (tx) => tx`
      insert into subscription_fx_failures (id, base, quote, outcome, reason, provider, correlation_id, billing_account_id, plan_id)
      values (${crypto.randomUUID()}, 'USD', 'UGX', ${detail.outcome}, ${detail.reason.slice(0, 500)},
        ${detail.provider ?? null}, ${ctx.correlationId ?? null}, ${ctx.billingAccountId ?? null}, ${detail.planId ?? null})
    `);
  } catch (error) {
    fxLog("warn", "subscription_fx_failure_record", { reason: maskFxSecrets((error as Error)?.message || "write_failed") });
  }
}

/**
 * Resolves an approved commercial package by its public code. The canonical catalogue is the only
 * pricing authority: the stored plan row must carry the catalogue's exact UGX price, otherwise
 * checkout fails closed rather than charging a stale or renegotiated amount. `professional` is
 * accepted as an input alias for Pro (`advanced`).
 */
async function resolveCheckoutPlan(tx: Tx, planCode: string): Promise<Record<string, unknown>> {
  const pkg = canonicalPackage(planCode);
  if (!pkg) throw new ValidationError(`${planCode} is not a Medveris commercial package. Choose Lite, Standard or Pro.`);
  const [plan] = await tx`
    select id, code, name, status, monthly_price_minor, monthly_price_ugx, contract_required
      from subscription_plans where code = ${pkg.code} and status = 'approved' order by version desc limit 1
  `;
  if (!plan) throw new AppError(422, "plan_not_approved", `${pkg.name} is not available for checkout yet.`);
  if (plan.contractRequired) throw new AppError(422, "plan_requires_contract", `${plan.name} needs a signed agreement with Medveris and cannot be paid for here.`);
  if (plan.monthlyPriceUgx == null || Number(plan.monthlyPriceUgx) !== pkg.monthlyPriceUgx) {
    throw new AppError(503, "package_catalogue_inconsistent", `${pkg.name} is temporarily unavailable because its published UGX price does not match the Medveris catalogue. No payment was taken.`);
  }
  return plan as Record<string, unknown>;
}

/**
 * Resolves a USD/UGX rate: fresh provider fetch (cached in DB), then cached provider rate, then an
 * operator-set manual DB rate (non-expired) as fallback. Any rate older than FX_MAX_AGE_HOURS is
 * refused. If no valid rate exists, pricing fails closed and a structured alerting event is logged.
 */
export async function subscriptionExchangeRate(
  tx: Tx,
  config: AppConfig,
  deps: Pick<AppDeps, "fxProvider" | "sql">,
  now = new Date(),
  ctx: FxResolutionContext = {},
): Promise<SubscriptionFx> {
  const settings = await loadPricingSettings(tx, config);
  const maxAgeHours = settings.cacheValidityHours;
  const meta = { correlationId: ctx.correlationId ?? null, billingAccountId: ctx.billingAccountId ?? null, base: "USD", quote: "UGX" };
  const provider = deps.fxProvider ?? createFxProvider(config.fx);

  // Read the last accepted rate up front: it is both the fallback and the sanity reference for a
  // new provider rate. A provider that suddenly reports a wildly different rate is more likely to
  // be wrong (or misconfigured) than to be a real market move, and must not reprice every account.
  const [cached] = await tx`
    select rate, provider, provider_timestamp, fetched_at from subscription_fx_rates
     where base = 'USD' and quote = 'UGX' limit 1
  `;

  if (provider && !settings.automaticConversionEnabled) {
    fxLog("info", FX_EVENT, { ...meta, outcome: "provider_disabled_by_operator" });
  } else if (provider) {
    try {
      const quote = await provider.rate("USD", "UGX");
      if (stale(maxAgeHours, quote.providerTimestamp, now)) {
        fxLog("warn", FX_EVENT, { ...meta, outcome: "provider_stale", provider: quote.provider, providerTimestamp: quote.providerTimestamp.toISOString(), maxAgeHours });
        await recordFxFailure(deps, ctx, { outcome: "provider_stale", reason: `provider rate older than ${maxAgeHours}h`, provider: quote.provider, planId: ctx.planId });
      } else if (cached && Number(cached.rate) > 0 && Math.abs(quote.rate - Number(cached.rate)) / Number(cached.rate) * 100 > config.fx.maxDeviationPct) {
        const reason = `provider rate ${quote.rate} deviates more than ${config.fx.maxDeviationPct}% from the last accepted rate ${Number(cached.rate)}`;
        fxLog("warn", FX_EVENT, { ...meta, outcome: "provider_implausible", provider: quote.provider, rate: quote.rate, lastAcceptedRate: Number(cached.rate), maxDeviationPct: config.fx.maxDeviationPct });
        await recordFxFailure(deps, ctx, { outcome: "provider_implausible", reason, provider: quote.provider, planId: ctx.planId });
        // fall through to the last accepted cached rate rather than trust the jump
      } else {
        // The cached rate is shared pricing state, not the caller's data: the table is keyed by
        // currency pair with no tenant column, and a wrong rate reprices every account. The
        // write policy therefore permits only actor_kind() = 'system' (migration 136), so it runs
        // in its own short system transaction instead of the staff transaction that is pricing
        // this request. Widening the policy to staff would let any facility administrator
        // overwrite the platform's USD/UGX rate.
        await withContext(deps.sql, { actorKind: "system", tenantId: ctx.tenantId ?? null }, (sysTx) => sysTx`
          insert into subscription_fx_rates (base, quote, rate, provider, provider_timestamp, fetched_at)
          values ('USD', 'UGX', ${quote.rate}, ${quote.provider}, ${quote.providerTimestamp}, ${now})
          on conflict (base, quote) do update set
            rate = excluded.rate,
            provider = excluded.provider,
            provider_timestamp = excluded.provider_timestamp,
            fetched_at = excluded.fetched_at
        `);
        fxLog("info", FX_EVENT, { ...meta, outcome: "provider_fresh", provider: quote.provider, providerTimestamp: quote.providerTimestamp.toISOString() });
        return { base: "USD", quote: "UGX", rate: quote.rate, source: quote.provider, providerTimestamp: quote.providerTimestamp, recordedAt: now, fallback: false };
      }
    } catch (error) {
      const message = error instanceof FxUnavailableError ? error.message : maskFxSecrets((error as Error)?.message || "provider_error");
      fxLog("warn", FX_EVENT, { ...meta, outcome: "provider_failed", reason: message });
      await recordFxFailure(deps, ctx, { outcome: "provider_failed", reason: message, provider: provider.name, planId: ctx.planId });
      // fall through to cached/manual
    }
  } else {
    fxLog("warn", FX_EVENT, { ...meta, outcome: "provider_unconfigured" });
  }

  if (cached && !stale(maxAgeHours, new Date(cached.providerTimestamp as Date), now)) {
    fxLog("info", FX_EVENT, { ...meta, outcome: "cache_used", provider: String(cached.provider), providerTimestamp: new Date(cached.providerTimestamp as Date).toISOString() });
    return {
      base: "USD", quote: "UGX", rate: Number(cached.rate), source: String(cached.provider),
      providerTimestamp: new Date(cached.providerTimestamp as Date), recordedAt: new Date(cached.fetchedAt as Date), fallback: false,
    };
  }
  if (cached) {
    fxLog("warn", FX_EVENT, { ...meta, outcome: "cache_stale", provider: String(cached.provider), providerTimestamp: new Date(cached.providerTimestamp as Date).toISOString(), maxAgeHours });
  }

  // Ordering is by set_at, not expiry: when an operator corrects a rate the newest row must win,
  // even if an earlier row was given a longer window. Ordering by expires_at first let a stale
  // rate keep overriding the correction until its window elapsed (docs: "latest non-expired row").
  const [manual] = await tx`
    select rate, expires_at, set_at from subscription_fx_manual_rates
     where base = 'USD' and quote = 'UGX' and expires_at > ${now}
     order by set_at desc, expires_at desc limit 1
  `;
  if (manual && !stale(maxAgeHours, new Date(manual.setAt as Date), now)) {
    fxLog("warn", FX_EVENT, { ...meta, outcome: "manual_fallback", expiresAt: new Date(manual.expiresAt as Date).toISOString() });
    return {
      base: "USD", quote: "UGX", rate: Number(manual.rate), source: "manual",
      providerTimestamp: new Date(manual.setAt as Date), recordedAt: now, fallback: true,
    };
  }
  if (manual) {
    fxLog("warn", FX_EVENT, { ...meta, outcome: "manual_expired_or_stale", expiresAt: new Date(manual.expiresAt as Date).toISOString(), maxAgeHours });
  } else {
    fxLog("warn", FX_EVENT, { ...meta, outcome: "manual_missing" });
  }

  fxLog("error", FX_EVENT, { ...meta, outcome: "unavailable", reason: "no_valid_rate", maxAgeHours });
  await recordFxFailure(deps, ctx, {
    outcome: "unavailable",
    reason: settings.automaticConversionEnabled ? "no fresh provider, cached or manual rate" : "automatic conversion is disabled and no valid manual rate exists",
    provider: provider?.name ?? null,
    planId: ctx.planId,
  });
  throw new AppError(
    503,
    "exchange_rate_unavailable",
    "We are temporarily unable to retrieve the latest exchange rate. Please try again shortly or contact support and share the reference shown.",
    { correlationId: ctx.correlationId ?? null },
  );
}

/** Active distinct users across every workspace paid for by this billing account. */
export async function billingSeats(tx: Tx, billingAccountId: string): Promise<number> {
  const [row] = await tx`
    select count(distinct m.user_id)::int as seats
      from memberships m join tenants t on t.id = m.tenant_id
     where t.billing_account_id = ${billingAccountId} and m.status = 'active'
  `;
  return Math.max(1, Number(row?.seats ?? 0));
}

/**
 * The price, period and terms for `count` intervals (default one). A paid period starts when the
 * current paid period ends (or now, when nothing is paid), so an early renewal extends access instead
 * of discarding it. The price is the one-interval amount times the count; the UGX amount is computed
 * once here from the resolved rate on the total (single rounding point), and an administrator local
 * price is multiplied as configured.
 */
export async function quoteCheckout(
  tx: Tx,
  config: AppConfig,
  deps: Pick<AppDeps, "fxProvider" | "sql">,
  billingAccountId: string,
  interval: BillingInterval,
  now = new Date(),
  ctx: FxResolutionContext = {},
  planCode: string | null = null,
  count = 1,
): Promise<CheckoutQuote> {
  assertIntervalCount(interval, count);
  const [subscription] = await tx`
    select id, status, current_period_end from subscriptions
     where billing_account_id = ${billingAccountId} order by (status <> 'cancelled') desc, created_at desc limit 1
  `;
  if (!subscription) throw new AppError(404, "billing_account_missing", "This account has no subscription yet. Contact Medveris support.");
  if (String(subscription.status) === "cancelled") {
    throw new ConflictError("This subscription was cancelled. Contact Medveris support to restart billing before paying for a new period.");
  }
  const seats = await billingSeats(tx, billingAccountId);
  if (!planCode) {
    throw new AppError(422, "package_required", "Choose Medveris Lite, Standard or Pro to see the UGX price. Medveris sells only those three commercial packages.");
  }
  const plan = await resolveCheckoutPlan(tx, planCode);
  const pkg = canonicalPackage(planCode)!;
  // The canonical catalogue is the only pricing authority. Integer whole-shilling arithmetic only.
  const unitAmountUgx = packageAmountUgx(pkg.code, interval, 1);
  const amountUgx = unitAmountUgx * count;
  if (!Number.isSafeInteger(amountUgx) || amountUgx <= 0) {
    throw new AppError(422, "plan_not_approved", `${pkg.name} does not have a payable UGX price.`);
  }

  // The checkout ledger's legacy USD columns must stay populated for historical schema reasons,
  // but they are an internal reference only and are never disclosed or used to price the sale.
  const referenceMonthly = plan.monthlyPriceMinor == null ? null : Number(plan.monthlyPriceMinor);
  const intervalScale = unitAmountUgx / pkg.monthlyPriceUgx;
  const unitAmountUsdMinor = referenceMonthly != null && referenceMonthly > 0
    ? Math.max(1, Math.round(referenceMonthly * intervalScale))
    : Math.max(1, Math.round(unitAmountUgx / 100));
  const amountUsdMinor = unitAmountUsdMinor * count;
  const fx: SubscriptionFx = {
    base: "USD", quote: "UGX",
    rate: Number((amountUgx / (amountUsdMinor / 100)).toPrecision(12)),
    source: "plan-published-price", providerTimestamp: now, recordedAt: now, fallback: false,
  };
  const planId = String(plan.id);
  const pricingSource = "plan-published-price";
  const roundingLabel = "published fixed Medveris package price";
  fxLog("info", FX_EVENT, {
    correlationId: ctx.correlationId ?? null, billingAccountId, planId, base: "USD", quote: "UGX",
    outcome: "plan_published_price", packageCode: pkg.code, amountUgx,
  });

  if (amountUgx < config.subscription.minUgx) {
    throw new AppError(422, "amount_below_minimum", `The UGX amount for ${pkg.name} is below the UGX ${config.subscription.minUgx.toLocaleString("en-UG")} minimum for a mobile-money collection. Choose a longer duration.`, {
      seats, count, amountUgx, minUgx: config.subscription.minUgx,
    });
  }
  const paidUntil = subscription.currentPeriodEnd ? new Date(subscription.currentPeriodEnd as Date) : null;
  const start = paidUntil && paidUntil > now && ["active", "past_due", "restricted"].includes(String(subscription.status)) ? paidUntil : now;
  const period = billingDurationPeriod(start, interval, count);
  const disclosure = packageCheckoutDisclosure({
    product: config.subscription.productDescription,
    planName: pkg.name,
    interval,
    count,
    unitAmountUgx,
    amountUgx,
    periodStart: period.start,
    periodEnd: period.end,
    minUgx: config.subscription.minUgx,
  });
  const pricingBasis: DurationPricingBasis = {
    rule: "unit-rate-times-count", interval, count, unitAmountUsdMinor,
    unitAmountUgx, localPriceId: null, seats,
  };
  return {
    interval, count, durationLabel: billingDurationLabel(interval, count), seats,
    chargeCurrency: "UGX", unitChargeMinor: unitAmountUgx, monthlyChargeMinor: pkg.monthlyPriceUgx,
    unitPriceUsdMinor: unitAmountUsdMinor, amountUsdMinor, amountUgx, fx,
    periodStart: period.start, periodEnd: period.end, nextRenewalAt: period.end,
    renewalMode: "manual", product: config.subscription.productDescription, disclosure, minUgx: config.subscription.minUgx,
    plan: {
      id: String(plan.id), code: String(plan.code), name: pkg.name,
      monthlyPriceMinor: referenceMonthly ?? 0,
      monthlyPriceUgx: pkg.monthlyPriceUgx,
    },
    pricingSource, roundingLabel, pricingBasis,
  };
}

export interface CreatedCheckout {
  checkoutId: string;
  externalReference: string;
  quote: CheckoutQuote;
}

/**
 * Locks the priced quote to a payment record: the rate, its timestamp/source and the UGX amount are
 * stored and the provider is charged that stored amount. A later rate change does not affect it.
 */
export async function createCheckout(tx: Tx, config: AppConfig, deps: Pick<AppDeps, "fxProvider" | "sql">, input: {
  billingAccountId: string;
  interval: BillingInterval;
  msisdn: string;
  idempotencyKey: string;
  initiatedBy: string;
  actor: CheckoutActor;
  now?: Date;
  correlationId?: string | null;
  planCode?: string | null;
  /** Number of intervals to pay for; defaults to one. */
  count?: number;
}): Promise<CreatedCheckout> {
  const quote = await quoteCheckout(tx, config, deps, input.billingAccountId, input.interval, input.now ?? new Date(), {
    billingAccountId: input.billingAccountId, correlationId: input.correlationId ?? null, tenantId: input.actor.tenantId,
  }, input.planCode ?? null, input.count ?? 1);
  const [subscription] = await tx`select id from subscriptions where billing_account_id = ${input.billingAccountId} order by (status <> 'cancelled') desc, created_at desc limit 1`;
  const checkoutId = crypto.randomUUID();
  const provider = config.payments.provider;
  // LivePay refuses references longer than 30 characters; the Yo! reference keeps its existing shape
  // so in-flight sandbox checkouts and notifications remain reconcilable.
  const externalReference = provider === "livepay"
    ? `MS${checkoutId.replace(/-/g, "").slice(0, 20).toUpperCase()}`
    : `MS-${checkoutId.replace(/-/g, "").toUpperCase()}`;
  const providerMode = provider === "livepay" ? "live" : config.yo.mode;
  const providerLabel = provider === "livepay" ? "LivePay" : "Yo!";
  // Store a machine token, not the human label: the label is derived for display, while the token
  // records exactly how the locked amount was produced.
  const roundingToken = quote.pricingSource === "plan-local-price" || quote.pricingSource === "plan-published-price"
    ? quote.pricingSource
    : `${config.subscription.rounding.mode}-${config.subscription.rounding.step}`;
  await tx`
    insert into subscription_checkouts (
      id, billing_account_id, subscription_id, plan_id, pricing_source, interval, interval_count, pricing_basis, seats, unit_price_usd_minor, amount_usd_minor, amount_ugx,
      fx_base, fx_quote, fx_rate, fx_source, fx_provider_timestamp, fx_recorded_at, fx_rounding,
      period_start, period_end, product, disclosure, msisdn, provider, provider_mode, external_reference,
      idempotency_key, initiated_by, status_detail
    ) values (
      ${checkoutId}, ${input.billingAccountId}, ${subscription ? String(subscription.id) : null}, ${quote.plan?.id ?? null}, ${quote.pricingSource},
      ${quote.interval}, ${quote.count}, ${tx.json(quote.pricingBasis as never)}, ${quote.seats},
      ${quote.unitPriceUsdMinor}, ${quote.amountUsdMinor}, ${quote.amountUgx},
      ${quote.fx.base}, ${quote.fx.quote}, ${quote.fx.rate}, ${quote.fx.source}, ${quote.fx.providerTimestamp}, ${quote.fx.recordedAt}, ${roundingToken},
      ${quote.periodStart}, ${quote.periodEnd}, ${quote.product}, ${quote.disclosure}, ${input.msisdn}, ${provider}, ${providerMode},
      ${externalReference}, ${input.idempotencyKey}, ${input.initiatedBy}, ${`Sending the payment prompt to ${providerLabel}`}
    )
  `;
  await writeAudit(tx, config, {
    tenantId: input.actor.tenantId, actorKind: input.actor.kind, actorUserId: input.actor.userId, actorRoles: [],
    action: "subscription.checkout.request", resourceType: "SubscriptionCheckout", resourceId: checkoutId,
    correlationId: input.correlationId ?? null,
    metadata: { interval: quote.interval, count: quote.count, seats: quote.seats, planId: quote.plan?.id ?? null, pricingSource: quote.pricingSource, amountUsdMinor: quote.amountUsdMinor, amountUgx: quote.amountUgx, rate: quote.fx.rate, rateSource: quote.fx.source, msisdn: maskMsisdn(input.msisdn), provider, mode: providerMode },
  });
  return { checkoutId, externalReference, quote };
}

export interface CheckoutEvidence {
  kind: "initiate" | "ipn" | "failure-notification" | "status-check";
  dedupeKey: string;
  outcome: "succeeded" | "failed" | "pending" | "indeterminate";
  providerStatus: string | null;
  providerReference?: string | null;
  networkReference?: string | null;
  confirmedAmount?: number | null;
  statusMessage?: string | null;
  payloadDigest?: string | null;
  detail?: Record<string, unknown>;
}

export interface CheckoutOutcome {
  status: string;
  applied: boolean;
  duplicate: boolean;
}

/**
 * Applies one piece of provider evidence to a checkout. Success requires the provider's amount to
 * match the UGX amount disclosed at checkout; a mismatch is never treated as payment. Only this
 * function moves money state, and each dedupe key applies once.
 */
export async function applyCheckoutEvidence(tx: Tx, config: AppConfig, checkoutId: string, evidence: CheckoutEvidence, actor: CheckoutActor): Promise<CheckoutOutcome> {
  const [checkout] = await tx`select * from subscription_checkouts where id = ${checkoutId} for update`;
  if (!checkout) throw new NotFoundError("Subscription checkout not found");
  const current = String(checkout.status);
  const provider = String(checkout.provider) === "livepay" ? "LivePay" : "Yo!";
  const [seen] = await tx`
    insert into subscription_checkout_events (id, checkout_id, kind, dedupe_key, outcome, provider_status, payload_digest, detail)
    values (${crypto.randomUUID()}, ${checkoutId}, ${evidence.kind}, ${evidence.dedupeKey}, 'ignored', ${evidence.providerStatus},
      ${evidence.payloadDigest ?? null}, ${tx.json((evidence.detail ?? {}) as never)})
    on conflict (checkout_id, dedupe_key) do nothing
    returning id
  `;
  if (!seen) return { status: current, applied: false, duplicate: true };

  let next = current;
  let detail = checkout.statusDetail as string | null;
  let applied = false;
  const amount = Number(checkout.amountUgx);

  if (evidence.outcome === "succeeded" && current !== "succeeded") {
    const confirmed = evidence.confirmedAmount == null ? null : Math.round(evidence.confirmedAmount);
    if (confirmed == null || !Number.isFinite(confirmed)) {
      next = current === "pending" ? "indeterminate" : current;
      detail = `${provider} reported success without an amount; nothing was applied. Check the status again to reconcile.`;
      await writeAudit(tx, config, {
        tenantId: actor.tenantId, actorKind: actor.kind, actorUserId: actor.userId, actorRoles: [],
        action: "subscription.checkout.amount-missing", resourceType: "SubscriptionCheckout", resourceId: checkoutId,
        metadata: { requestedUgx: amount, evidence: evidence.kind },
      });
    } else if (confirmed !== amount) {
      next = current === "pending" ? "indeterminate" : current;
      detail = `${provider} confirmed ${confirmed.toLocaleString("en-UG")} UGX but ${amount.toLocaleString("en-UG")} UGX was requested; not applied. Reconcile with ${provider} before taking another payment.`;
      await writeAudit(tx, config, {
        tenantId: actor.tenantId, actorKind: actor.kind, actorUserId: actor.userId, actorRoles: [],
        action: "subscription.checkout.amount-mismatch", resourceType: "SubscriptionCheckout", resourceId: checkoutId,
        metadata: { requestedUgx: amount, confirmedUgx: confirmed, evidence: evidence.kind },
      });
    } else {
      next = "succeeded";
      applied = true;
      detail = `Payment confirmed by ${provider}`;
      await tx`
        update subscription_checkouts set status = 'succeeded', completed_at = now(), updated_at = now(),
          provider_reference = coalesce(provider_reference, ${evidence.providerReference ?? null}),
          network_reference = coalesce(${evidence.networkReference ?? null}, network_reference),
          status_detail = ${detail}
         where id = ${checkoutId}
      `;
      const paidCount = Number(checkout.intervalCount ?? 1);
      const paidDuration = billingDurationLabel(String(checkout.interval) as BillingInterval, paidCount);
      const subscription = checkout.subscriptionId ? await tx`select * from subscriptions where id = ${checkout.subscriptionId} for update` : [];
      if (!subscription[0]) throw new ConflictError("The subscription for this checkout no longer exists; the payment needs operator reconciliation.");
      if (String(subscription[0].status) === "cancelled") throw new ConflictError("The subscription was cancelled before this payment was confirmed; the payment needs operator reconciliation.");
      // A paid package only applies with a recorded consent to that plan version at that price. The
      // customer consented to the locked disclosure when the checkout was created, so confirmation
      // records it here, in the amount and currency actually charged (UGX).
      const targetPlanId = checkout.planId ? String(checkout.planId) : null;
      let consentId = subscription[0].consentId ? String(subscription[0].consentId) : null;
      if (targetPlanId && targetPlanId !== String(subscription[0].planId)) {
        const [targetPlan] = await tx`select id, code, name, version, monthly_price_minor, monthly_price_ugx from subscription_plans where id = ${targetPlanId}`;
        const pkg = canonicalPackage(targetPlan?.code == null ? null : String(targetPlan.code));
        if (!targetPlan || !pkg || targetPlan.monthlyPriceUgx == null || Number(targetPlan.monthlyPriceUgx) !== pkg.monthlyPriceUgx) {
          throw new ConflictError("The package price changed before this payment was confirmed; the payment needs operator reconciliation.");
        }
        const disclosure = String(checkout.disclosure);
        const digest = await sha256Hex(canonicalJson({
          checkoutId, planId: targetPlanId, planVersion: Number(targetPlan.version),
          monthlyPriceUgx: pkg.monthlyPriceUgx, amountUgx: amount, disclosure,
        }));
        consentId = crypto.randomUUID();
        await tx`
          insert into subscription_consents (id, billing_account_id, subscription_id, plan_id, change, monthly_price_minor, proration_minor, currency,
            charge_currency, charge_amount_minor, charge_proration_minor, effective_at, disclosure, disclosure_digest, accepted_by)
          values (${consentId}, ${String(checkout.billingAccountId)}, ${String(checkout.subscriptionId)}, ${targetPlanId}, 'start',
            ${Number(targetPlan.monthlyPriceMinor)}, 0, 'USD', 'UGX', ${pkg.monthlyPriceUgx}, 0, ${new Date()}, ${disclosure}, ${digest}, ${String(checkout.initiatedBy)})
        `;
      }
      await tx`
        update subscriptions set status = 'active',
          plan_id = coalesce(${targetPlanId}, plan_id),
          consent_id = coalesce(${consentId}, consent_id),
          current_period_start = ${checkout.periodStart}, current_period_end = ${checkout.periodEnd},
          billing_interval = ${checkout.interval}, billing_interval_count = ${paidCount}, seats = ${Number(checkout.seats)}, renewal_mode = 'manual',
          next_renewal_at = ${checkout.periodEnd}, status_reason = ${`Paid for ${paidDuration} with ${provider === "LivePay" ? "LivePay" : "Yo!"} mobile money`},
          status_changed_at = now(), version = version + 1, updated_at = now()
         where id = ${checkout.subscriptionId}
      `;
      await recordSubscriptionEvent(tx, {
        subscriptionId: String(checkout.subscriptionId), billingAccountId: String(checkout.billingAccountId), event: "checkout-paid",
        fromStatus: String(subscription[0].status) as never, toStatus: "active",
        detail: { checkoutId, interval: String(checkout.interval), count: paidCount, seats: Number(checkout.seats), planId: targetPlanId, pricingSource: String(checkout.pricingSource), chargeCurrency: "UGX", amountUgx: amount, periodEnd: new Date(checkout.periodEnd as Date).toISOString(), renewalMode: "manual", provider: String(checkout.provider) },
        actorKind: actor.kind === "system" ? "system" : "staff", actorUserId: actor.userId,
      });
      await notifyAccount(tx, {
        billingAccountId: String(checkout.billingAccountId), kind: "payment-received",
        title: "Subscription paid with mobile money",
        body: `UGX ${amount.toLocaleString("en-UG")} was confirmed by ${provider} for ${paidDuration}. Access runs to ${new Date(checkout.periodEnd as Date).toISOString().slice(0, 10)}. Renewal is manual: you will be reminded before that date.`,
        dedupeKey: `subscription-checkout-paid:${checkoutId}`,
      });
      await writeAudit(tx, config, {
        tenantId: actor.tenantId, actorKind: actor.kind, actorUserId: actor.userId, actorRoles: [],
        action: "subscription.checkout.paid", resourceType: "SubscriptionCheckout", resourceId: checkoutId,
        metadata: { amountUgx: amount, amountUsdMinor: Number(checkout.amountUsdMinor), interval: String(checkout.interval), count: paidCount, seats: Number(checkout.seats), periodEnd: new Date(checkout.periodEnd as Date).toISOString(), renewalMode: "manual", evidence: evidence.kind },
      });
    }
  } else if (evidence.outcome === "failed" && ["pending", "indeterminate"].includes(current)) {
    next = "failed";
    applied = true;
    detail = evidence.statusMessage || "The payer declined, cancelled or did not approve the prompt in time.";
    await writeAudit(tx, config, {
      tenantId: actor.tenantId, actorKind: actor.kind, actorUserId: actor.userId, actorRoles: [],
      action: "subscription.checkout.failed", resourceType: "SubscriptionCheckout", resourceId: checkoutId,
      metadata: { reason: detail, evidence: evidence.kind },
    });
  } else if (evidence.outcome === "pending" && current === "pending") {
    applied = true;
    detail = "Waiting for the payer to approve the prompt on their phone.";
  } else if (evidence.outcome === "indeterminate" && current === "pending") {
    next = "indeterminate";
    applied = true;
    detail = evidence.statusMessage || `${provider} has not resolved this transaction yet; check again before paying.`;
  }

  await tx`
    update subscription_checkout_events set outcome = ${applied ? "applied" : "ignored"},
      detail = ${tx.json({ ...(evidence.detail ?? {}), from: current, to: next } as never)}
     where checkout_id = ${checkoutId} and dedupe_key = ${evidence.dedupeKey}
  `;
  await tx`
    update subscription_checkouts set status = ${next}, status_detail = ${detail}, updated_at = now(),
      failure_reason = case when ${next}::text = 'failed' then ${detail} else failure_reason end,
      completed_at = case when ${next}::text in ('failed','cancelled') and completed_at is null then now() else completed_at end,
      provider_reference = coalesce(provider_reference, ${evidence.providerReference ?? null}),
      network_reference = coalesce(${evidence.networkReference ?? null}, network_reference)
     where id = ${checkoutId}
  `;
  return { status: next, applied, duplicate: false };
}

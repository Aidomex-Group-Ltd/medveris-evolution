import { useEffect, useState } from "react";
import { Badge, Button, Card, ErrorState, Field, Input, Notice, Select } from "@medveris/ui";
import { api, errorMessage } from "../lib/api";
import { formatDate } from "../lib/format";
import { useAction } from "../lib/useAction";
import { BILLING_INTERVAL_LABELS, MAX_INTERVAL_COUNT, PACKAGE_TIERS, billingDurationLabel, ugandaMobileNetwork } from "@medveris/domain";

type Interval = "daily" | "weekly" | "monthly" | "quarterly" | "annually";
type PackageCode = keyof typeof PACKAGE_TIERS;
type Network = "mtn" | "airtel";

/** Units a customer can choose; any whole number of them is priced as the unit rate times the count. */
const UNITS: Array<{ value: Interval; label: string }> = [
  { value: "daily", label: "Days" },
  { value: "weekly", label: "Weeks" },
  { value: "monthly", label: "Months" },
  { value: "annually", label: "Years" },
];

const PACKAGE_CODES: PackageCode[] = ["basic", "standard", "professional", "enterprise"];

/** The database plan code for a package card. Professional is stored as `advanced`. */
function planCodeFor(code: PackageCode): "basic" | "standard" | "advanced" | "professional" | "enterprise" {
  return code === "professional" ? "advanced" : code;
}

const NETWORK_LABEL: Record<Network, string> = { mtn: "MTN", airtel: "Airtel" };

interface Quote {
  interval: Interval;
  count?: number;
  durationLabel?: string;
  seats: number;
  unitPriceUsdMinor: number;
  amountUsdMinor: number;
  amountUgx: number;
  fx: { base: string; quote: string; rate: number; source: string; providerTimestamp: string | null; recordedAt: string; rounding: string };
  periodStart: string;
  periodEnd: string;
  nextRenewalAt: string;
  renewalMode: "manual";
  product: string;
  disclosure: string;
  minUgx: number;
  plan: { id: string; code: string; name: string; monthlyPriceMinor: number } | null;
  pricingSource: string;
  roundingLabel?: string;
  pricingBasis?: { unitAmountUsdMinor: number; unitAmountUgx: number | null; count: number } | null;
}

interface Checkout {
  id: string;
  status: "pending" | "succeeded" | "failed" | "cancelled" | "indeterminate" | "expired" | "refunded";
  planId: string | null;
  pricingSource: string;
  interval: Interval;
  seats: number;
  amountUgx: number;
  amountUsdMinor: number;
  periodStart: string;
  periodEnd: string;
  nextRenewalAt: string;
  msisdn: string;
  statusDetail: string | null;
  failureReason: string | null;
  canCancel: boolean;
  disclosure: string;
  provider: string;
  providerMode: string;
}

const tone = (status: Checkout["status"]) =>
  status === "succeeded" ? "success" : status === "failed" || status === "expired" ? "danger" : status === "cancelled" || status === "refunded" ? "neutral" : status === "indeterminate" ? "warning" : "info";

/** Strips a country code or leading zero so the field holds the nine national digits. */
function localDigits(input: string): string {
  return input.replace(/\D/g, "").replace(/^256/, "").replace(/^0/, "").slice(0, 9);
}

/**
 * Pays for one or more subscription periods (N days, weeks, months or years) with a mobile-money prompt. The amount, period, exchange rate
 * and manual-renewal terms are shown before the prompt is sent. Nothing renews automatically, and
 * a browser redirect is never treated as proof of payment.
 */
export function SubscriptionCheckoutPanel() {
  const [interval, setInterval] = useState<Interval>("monthly");
  // Kept as text so the field can be cleared while typing; validated before any quote is requested.
  const [countText, setCountText] = useState("1");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [msisdn, setMsisdn] = useState("");
  const [network, setNetwork] = useState<Network>("mtn");
  const [consent, setConsent] = useState(false);
  const [checkout, setCheckout] = useState<Checkout | null>(null);
  const [selectedPackage, setSelectedPackage] = useState<PackageCode>("standard");
  const action = useAction();

  const maxCount = MAX_INTERVAL_COUNT[interval];
  const count = /^\d+$/.test(countText) ? Number(countText) : NaN;
  const countValid = Number.isInteger(count) && count >= 1 && count <= maxCount;

  useEffect(() => {
    if (!countValid) {
      setQuote(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setQuoteError(null);
    const planCode = planCodeFor(selectedPackage);
    // A short pause so typing "12" does not price "1" first.
    const timer = window.setTimeout(() => {
      api<{ quote: Quote }>(`/billing/subscription-checkout/quote?interval=${interval}&count=${count}&planCode=${planCode}`)
        .then((result) => { if (!cancelled) setQuote(result.quote); })
        .catch((error) => { if (!cancelled) { setQuote(null); setQuoteError(errorMessage(error)); } })
        .finally(() => { if (!cancelled) setLoading(false); });
    }, 250);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [interval, count, countValid, selectedPackage]);

  /** Any change to what is being bought clears the consent given for the previous amount. */
  function changeTerms(update: () => void): void {
    update();
    setCheckout(null);
    setConsent(false);
  }

  useEffect(() => {
    if (!checkout || !["pending", "indeterminate"].includes(checkout.status)) return;
    const timer = window.setInterval(() => {
      api<{ checkout: Checkout }>(`/billing/subscription-checkout/${checkout.id}`)
        .then((result) => setCheckout(result.checkout))
        .catch(() => undefined);
    }, 8000);
    return () => window.clearInterval(timer);
  }, [checkout?.id, checkout?.status]);

  const detected = ugandaMobileNetwork(msisdn);
  const numberReady = msisdn.length === 9 && detected !== null;

  function changeNumber(value: string): void {
    const next = localDigits(value);
    setMsisdn(next);
    const found = ugandaMobileNetwork(next);
    if (found) setNetwork(found);
  }

  async function pay(): Promise<void> {
    if (!consent) {
      action.setError("Read the amount, period and renewal terms, then tick the box before paying.");
      return;
    }
    if (!numberReady) {
      action.setError("Enter a 9-digit MTN or Airtel number, for example 772 123456.");
      return;
    }
    await action.run("pay", async () => {
      const result = await api<{ checkout: Checkout }>("/billing/subscription-checkout", {
        method: "POST",
        headers: { "idempotency-key": crypto.randomUUID() },
        body: { interval, count, msisdn, network, planCode: planCodeFor(selectedPackage), consent: true },
      });
      setCheckout(result.checkout);
      return "Approve the payment prompt on your phone. Nothing is marked paid until the provider confirms it.";
    });
  }

  async function check(): Promise<void> {
    if (!checkout) return;
    await action.run("check", async () => {
      const result = await api<{ checkout: Checkout }>(`/billing/subscription-checkout/${checkout.id}/check`, { method: "POST" });
      setCheckout(result.checkout);
      return result.checkout.status === "succeeded"
        ? `Payment confirmed by ${result.checkout.provider === "livepay" ? "LivePay" : "the payment provider"}.`
        : `Status: ${result.checkout.status}.`;
    });
  }

  async function cancel(): Promise<void> {
    if (!checkout) return;
    const reason = window.prompt("Why are you cancelling this payment prompt? (at least 3 characters)");
    if (reason === null) return;
    if (reason.trim().length < 3) {
      action.setError("Give a reason of at least 3 characters.");
      return;
    }
    await action.run("cancel", async () => {
      const result = await api<{ checkout: Checkout }>(`/billing/subscription-checkout/${checkout.id}/cancel`, {
        method: "POST", body: { reason: reason.trim() },
      });
      setCheckout(result.checkout);
      return "Prompt cancelled. You can start a new payment when you are ready.";
    });
  }

  const ugx = (value: number) => `UGX ${value.toLocaleString("en-UG")}`;
  const usd = (minor: number) => `USD ${(minor / 100).toFixed(2)}`;
  const durationOf = (value: Quote) => value.durationLabel ?? billingDurationLabel(value.interval, value.count ?? 1);

  const planName = quote?.plan?.name ?? PACKAGE_TIERS[selectedPackage].name;

  return (
    <Card
      title="Checkout"
      description="Choose a plan and period, then pay with MTN or Airtel Mobile Money. The UGX amount is calculated on the server before any prompt is sent."
    >
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="info">{action.message}</Notice> : null}

      <div className="mv-form-grid">
        <Field label="Plan" htmlFor="checkout-package">
          <Select id="checkout-package" value={selectedPackage} onChange={(event) => changeTerms(() => setSelectedPackage(event.target.value as PackageCode))}>
            {PACKAGE_CODES.map((code) => (
              <option key={code} value={code}>{PACKAGE_TIERS[code].name}</option>
            ))}
          </Select>
        </Field>
        <Field
          label="Length"
          htmlFor="checkout-count"
          hint={countValid ? undefined : `Enter a whole number from 1 to ${maxCount}.`}
        >
          <Input
            id="checkout-count"
            type="number"
            inputMode="numeric"
            min={1}
            max={maxCount}
            step={1}
            value={countText}
            aria-invalid={!countValid}
            onChange={(event) => changeTerms(() => setCountText(event.target.value.replace(/[^\d]/g, "").slice(0, 3)))}
          />
        </Field>
        <Field label="Unit" htmlFor="checkout-interval">
          <Select id="checkout-interval" value={interval} onChange={(event) => changeTerms(() => setInterval(event.target.value as Interval))}>
            {UNITS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </Select>
        </Field>
      </div>

      {loading ? <p className="mv-small mv-muted">Checking the current UGX price…</p> : null}
      {quoteError ? (
        <Notice tone="warning" title="The UGX price cannot be shown right now">
          {quoteError} No payment prompt has been sent. Try again later or contact support.
        </Notice>
      ) : null}

      {quote ? (
        <>
          <div className="mv-note">
            <div className="mv-spread">
              <span><strong>{planName}</strong> · {durationOf(quote)}</span>
              <strong style={{ fontSize: "1.5rem" }}>{ugx(quote.amountUgx)}</strong>
            </div>
            {(quote.count ?? 1) > 1 && quote.pricingBasis ? (
              <p className="mv-small">
                {quote.pricingBasis.unitAmountUgx
                  ? `${ugx(quote.pricingBasis.unitAmountUgx)}`
                  : `${usd(quote.pricingBasis.unitAmountUsdMinor)}`} {BILLING_INTERVAL_LABELS[quote.interval].per} × {quote.count}
              </p>
            ) : null}
            <p className="mv-small mv-muted">
              {quote.pricingSource === "plan-local-price"
                ? `Administrator-configured local price. USD list price ${usd(quote.amountUsdMinor)}.`
                : `${usd(quote.amountUsdMinor)} at ${quote.fx.rate.toLocaleString("en-US", { maximumFractionDigits: 4 })} UGX per USD, ${quote.roundingLabel ?? "rounded up to the nearest UGX 100"}.`}
            </p>
            <p className="mv-small">
              {formatDate(quote.periodStart)} – {formatDate(quote.periodEnd)}. Renewal is manual on {formatDate(quote.nextRenewalAt)}; nothing is charged automatically.
            </p>
          </div>

          <div className="mv-stack">
            <div>
              <p className="mv-small mv-muted" style={{ marginBottom: 6 }}>Pay from</p>
              <div className="mv-row">
                {(["mtn", "airtel"] as const).map((option) => (
                  <Button
                    key={option}
                    size="sm"
                    variant={network === option ? "primary" : "secondary"}
                    onClick={() => setNetwork(option)}
                    disabled={action.busy !== null}
                  >
                    {NETWORK_LABEL[option]}
                  </Button>
                ))}
              </div>
            </div>
            <Field label="Mobile money number" htmlFor="checkout-msisdn" hint="Nine digits after +256. The number must match the network selected.">
              <div className="mv-row" style={{ alignItems: "center", gap: 8 }}>
                <span className="mv-small mv-muted">+256</span>
                <Input
                  id="checkout-msisdn"
                  inputMode="tel"
                  autoComplete="tel-national"
                  placeholder="772 123456"
                  value={msisdn}
                  onChange={(event) => changeNumber(event.target.value)}
                />
              </div>
            </Field>
            {msisdn.length === 9 && !detected ? <p className="mv-small mv-muted">That number is not an MTN or Airtel number.</p> : null}
            {detected && detected !== network ? <p className="mv-small mv-muted">This looks like an {NETWORK_LABEL[detected]} number; the {NETWORK_LABEL[detected]} option has been selected.</p> : null}
          </div>

          <p className="mv-checkout-terms">{quote.disclosure}</p>
          <label className="mv-consent">
            <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
            <span>
              I have read the amount, the period and the renewal terms. I agree to be prompted to pay {ugx(quote.amountUgx)} for {durationOf(quote)} now.
            </span>
          </label>
          <div className="mv-row">
            <Button onClick={() => void pay()} disabled={!consent || !numberReady || action.busy !== null}>
              {action.busy === "pay" ? "Sending prompt…" : `Pay ${ugx(quote.amountUgx)}`}
            </Button>
            <span className="mv-small mv-muted">You approve the charge on your phone. A browser redirect is never treated as payment.</span>
          </div>
        </>
      ) : null}

      {checkout ? (
        <div className="mv-note mv-stack">
          <div className="mv-spread">
            <strong>Payment status</strong>
            <Badge tone={tone(checkout.status)}>{checkout.status}</Badge>
          </div>
          <p className="mv-small">
            {checkout.msisdn} · {ugx(checkout.amountUgx)} · {checkout.statusDetail ?? checkout.failureReason ?? `Access to ${formatDate(checkout.periodEnd)} once confirmed.`}
          </p>
          <div className="mv-row">
            {["pending", "indeterminate"].includes(checkout.status) ? (
              <>
                <Button size="sm" variant="secondary" onClick={() => void check()} disabled={action.busy !== null}>
                  {action.busy === "check" ? "Checking…" : "Check status"}
                </Button>
                {checkout.canCancel ? (
                  <Button size="sm" variant="ghost" onClick={() => void cancel()} disabled={action.busy !== null}>Cancel</Button>
                ) : null}
              </>
            ) : null}
            {checkout.status === "failed" || checkout.status === "cancelled" || checkout.status === "expired" ? (
              <Button size="sm" variant="ghost" onClick={() => { setCheckout(null); setConsent(false); }}>Start again</Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </Card>
  );
}

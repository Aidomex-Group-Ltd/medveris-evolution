import type { FetchLike } from "./dhis2.js";

/** A conversion rate: 1 unit of `base` buys `rate` units of `quote`, as published by the provider at `providerTimestamp`. */
export interface FxQuote {
  base: string;
  quote: string;
  rate: number;
  provider: string;
  providerTimestamp: Date;
}

export interface FxProvider {
  readonly name: string;
  rate(base: string, quote: string): Promise<FxQuote>;
}

/** Redacts secrets (e.g. app_id/api key values) so they never reach logs or error messages. */
export function maskFxSecrets(message: string): string {
  return String(message)
    .replace(/([?&]app_id=)[^&\s]+/gi, "$1[redacted]")
    .replace(/(^|[?&\s,;])((?:api[_-]?key|key|token|secret)=)[^&\s,;]+/gi, "$1$2[redacted]")
    .replace(/\b(re_[A-Za-z0-9_-]{8,}|sk_[A-Za-z0-9_-]{8,})\b/g, "[redacted]");
}

export class FxUnavailableError extends Error {
  constructor(message: string) {
    super(maskFxSecrets(message));
    this.name = "FxUnavailableError";
  }
}

export interface FxConfig {
  /**
   * `auto` uses Open Exchange Rates when a key is configured and the keyless ExchangeRate-API
   * endpoint otherwise. `none` disables provider fetches entirely (cached/manual rates still work).
   */
  provider: "none" | "openexchangerates" | "exchangerate-api" | "auto";
  apiKey: string | null;
  /** How long a fetched rate stays locked for the administrator to confirm. */
  lockMinutes: number;
  /** Reject a provider rate that moves more than this percentage from the last accepted rate. */
  maxDeviationPct: number;
  timeoutMs: number;
}

/** Retries a transient provider fetch a few times with a short backoff. Never logs the key. */
async function withRetries<T>(fn: () => Promise<T>, attempts = 3, delayMs = 200): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fn();
    } catch (error) {
      last = error;
      if (i < attempts - 1) await new Promise((resolve) => setTimeout(resolve, delayMs * (i + 1)));
    }
  }
  throw last;
}

/**
 * Open Exchange Rates `latest.json` (https://docs.openexchangerates.org/reference/latest-json). Rates are
 * relative to USD, the only base available on every plan, so a cross rate is quote/base. The key is sent
 * as the documented `app_id` query parameter and never logged or stored.
 */
export function openExchangeRates(apiKey: string, timeoutMs: number, transport: FetchLike = fetch): FxProvider {
  return {
    name: "openexchangerates",
    async rate(base, quote) {
      const url = new URL("https://openexchangerates.org/api/latest.json");
      url.searchParams.set("app_id", apiKey);
      url.searchParams.set("symbols", [...new Set([base, quote, "USD"])].join(","));
      try {
        return await withRetries(async () => {
          let response: Response;
          try {
            response = await transport(url.toString(), { method: "GET", headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
          } catch {
            throw new FxUnavailableError("The exchange rate provider could not be reached");
          }
          if (!response.ok) throw new FxUnavailableError(`The exchange rate provider answered ${response.status}`);
          const body = await response.json().catch(() => null) as { timestamp?: number; base?: string; rates?: Record<string, number> } | null;
          const rates = body?.rates ?? {};
          const baseRate = base === body?.base ? 1 : rates[base];
          const quoteRate = quote === body?.base ? 1 : rates[quote];
          if (!body?.timestamp || body.base !== "USD" || !baseRate || !quoteRate || baseRate <= 0 || quoteRate <= 0) {
            throw new FxUnavailableError(`The exchange rate provider has no ${base}/${quote} rate`);
          }
          return { base, quote, rate: Number((quoteRate / baseRate).toPrecision(12)), provider: "openexchangerates", providerTimestamp: new Date(body.timestamp * 1000) };
        });
      } catch (error) {
        if (error instanceof FxUnavailableError) throw error;
        throw new FxUnavailableError((error as Error)?.message || "The exchange rate provider is unavailable");
      }
    },
  };
}

/**
 * ExchangeRate-API's keyless open endpoint (https://www.exchangerate-api.com/docs/free). It is
 * used when no Open Exchange Rates key is configured, so USD/UGX pricing keeps working without a
 * secret. The response is still validated and the market timestamp is required: an unparseable or
 * stale payload is a provider failure, never a silently invented rate.
 */
export function exchangeRateApi(timeoutMs: number, transport: FetchLike = fetch): FxProvider {
  return {
    name: "exchangerate-api",
    async rate(base, quote) {
      if (!/^[A-Z]{3}$/.test(base) || !/^[A-Z]{3}$/.test(quote)) throw new FxUnavailableError("The exchange rate pair is invalid");
      const url = new URL(`https://open.er-api.com/v6/latest/${encodeURIComponent(base)}`);
      try {
        return await withRetries(async () => {
          let response: Response;
          try {
            response = await transport(url.toString(), { method: "GET", headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
          } catch {
            throw new FxUnavailableError("The exchange rate provider could not be reached");
          }
          if (!response.ok) throw new FxUnavailableError(`The exchange rate provider answered ${response.status}`);
          const body = await response.json().catch(() => null) as {
            result?: string; base_code?: string; time_last_update_unix?: number; rates?: Record<string, number>;
          } | null;
          const rate = body?.rates?.[quote];
          if (body?.result !== "success" || body.base_code !== base || !body.time_last_update_unix || !rate || rate <= 0) {
            throw new FxUnavailableError(`The exchange rate provider has no ${base}/${quote} rate`);
          }
          return {
            base, quote, rate: Number(rate.toPrecision(12)), provider: "exchangerate-api",
            providerTimestamp: new Date(body.time_last_update_unix * 1000),
          };
        });
      } catch (error) {
        if (error instanceof FxUnavailableError) throw error;
        throw new FxUnavailableError((error as Error)?.message || "The exchange rate provider is unavailable");
      }
    },
  };
}

export function createFxProvider(config: FxConfig, transport?: FetchLike): FxProvider | null {
  if (config.provider === "none") return null;
  if (config.provider === "openexchangerates") return config.apiKey ? openExchangeRates(config.apiKey, config.timeoutMs, transport) : null;
  if (config.provider === "exchangerate-api") return exchangeRateApi(config.timeoutMs, transport);
  // auto: prefer the keyed provider when available, otherwise the keyless endpoint.
  return config.apiKey ? openExchangeRates(config.apiKey, config.timeoutMs, transport) : exchangeRateApi(config.timeoutMs, transport);
}

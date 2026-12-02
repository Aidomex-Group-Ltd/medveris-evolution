import { describe, expect, it } from "vitest";
import { createFxProvider, exchangeRateApi, FxUnavailableError } from "../../apps/api/src/integrations/fx.js";

const config = (provider: "auto" | "exchangerate-api" | "openexchangerates" | "none", apiKey: string | null = null) => ({
  provider, apiKey, lockMinutes: 15, maxDeviationPct: 25, timeoutMs: 5_000,
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("ExchangeRate-API keyless provider", () => {
  it("returns the market rate and timestamp when the payload is valid", async () => {
    const urls: string[] = [];
    const provider = exchangeRateApi(5_000, async (url) => {
      urls.push(String(url));
      return json({ result: "success", base_code: "USD", time_last_update_unix: 1_800_000_000, rates: { UGX: 3800.25 } });
    });
    const quote = await provider.rate("USD", "UGX");
    expect(urls[0]).toBe("https://open.er-api.com/v6/latest/USD");
    expect(quote).toMatchObject({ base: "USD", quote: "UGX", rate: 3800.25, provider: "exchangerate-api" });
    expect(quote.providerTimestamp.getTime()).toBe(1_800_000_000_000);
  });

  it("rejects a payload without a successful result or the requested quote", async () => {
    const unsuccessful = exchangeRateApi(5_000, async () => json({ result: "error", base_code: "USD", time_last_update_unix: 1_800_000_000, rates: { UGX: 3800 } }));
    await expect(unsuccessful.rate("USD", "UGX")).rejects.toBeInstanceOf(FxUnavailableError);
    const missing = exchangeRateApi(5_000, async () => json({ result: "success", base_code: "USD", time_last_update_unix: 1_800_000_000, rates: { KES: 129 } }));
    await expect(missing.rate("USD", "UGX")).rejects.toBeInstanceOf(FxUnavailableError);
  });

  it("auto selects the keyed provider when a key exists and the keyless one otherwise", () => {
    expect(createFxProvider(config("auto", null))?.name).toBe("exchangerate-api");
    expect(createFxProvider(config("auto", "test-key"))?.name).toBe("openexchangerates");
    expect(createFxProvider(config("none"))).toBeNull();
    expect(createFxProvider(config("openexchangerates", null))).toBeNull();
  });
});

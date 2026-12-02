import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { SubscriptionCheckoutPanel } from "../SubscriptionCheckoutPanel";
import * as apiModule from "../../lib/api";

vi.mock("../../lib/api", () => ({
  api: vi.fn(),
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));

const api = vi.mocked(apiModule.api);

const quote = {
  interval: "monthly" as const,
  seats: 1,
  unitPriceUsdMinor: 3000,
  amountUsdMinor: 3000,
  amountUgx: 120000,
  fx: {
    base: "USD",
    quote: "UGX",
    rate: 3800,
    source: "provider",
    providerTimestamp: null,
    recordedAt: "2026-12-02T06:00:00.000Z",
    rounding: "up-100",
  },
  periodStart: "2026-12-02T00:00:00.000Z",
  periodEnd: "2027-01-01T00:00:00.000Z",
  nextRenewalAt: "2027-01-01T00:00:00.000Z",
  renewalMode: "manual" as const,
  product: "Medveris workspace access",
  disclosure: "You will be prompted to pay UGX 120,000 for one month. Renewal is manual.",
  minUgx: 500,
  plan: { id: "plan-standard", code: "standard", name: "Standard", monthlyPriceMinor: 3000 },
  pricingSource: "fx",
  roundingLabel: "rounded up to the nearest UGX 100",
};

function checkout(status: string) {
  return {
    id: "checkout-1",
    status,
    planId: "plan-standard",
    pricingSource: "fx",
    interval: "monthly" as const,
    seats: 1,
    amountUgx: 120000,
    amountUsdMinor: 3000,
    periodStart: "2026-12-02T00:00:00.000Z",
    periodEnd: "2027-01-01T00:00:00.000Z",
    nextRenewalAt: "2027-01-01T00:00:00.000Z",
    msisdn: "772123456",
    statusDetail: null,
    failureReason: null,
    canCancel: true,
    disclosure: quote.disclosure,
    provider: "livepay",
    providerMode: "live",
  };
}

function mockCheckoutFlow(status: string): void {
  api.mockImplementation((path: string, options: { method?: string } = {}) => {
    if (path.startsWith("/billing/subscription-checkout/quote")) return Promise.resolve({ quote });
    if (path === "/billing/subscription-checkout" && options.method === "POST") {
      return Promise.resolve({ checkout: checkout(status) });
    }
    return Promise.reject(new Error(`unexpected request ${options.method ?? "GET"} ${path}`));
  });
}

async function submitPayment(): Promise<void> {
  render(<SubscriptionCheckoutPanel />);
  const payButton = await screen.findByRole("button", { name: /^Pay UGX/ });
  const input = screen.getByLabelText("Mobile money number");
  fireEvent.change(input, { target: { value: "772123456" } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(payButton);
  await screen.findByText("Payment status");
}

describe("SubscriptionCheckoutPanel", () => {
  beforeEach(() => {
    api.mockReset();
    if (typeof globalThis.crypto?.randomUUID !== "function") {
      Object.defineProperty(globalThis.crypto, "randomUUID", {
        value: () => "00000000-0000-4000-8000-000000000000",
        configurable: true,
      });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows a loading price while the server computes the UGX amount", async () => {
    api.mockImplementation(() => new Promise(() => undefined));
    render(<SubscriptionCheckoutPanel />);
    expect(await screen.findByText("Checking the current UGX price…")).toBeInTheDocument();
  });

  it("fails closed and offers no payment when the UGX price is unavailable", async () => {
    api.mockRejectedValue(new Error("The exchange rate provider could not be reached"));
    render(<SubscriptionCheckoutPanel />);
    expect(await screen.findByText("The UGX price cannot be shown right now")).toBeInTheDocument();
    expect(screen.getByText(/No payment prompt has been sent/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Pay UGX/ })).not.toBeInTheDocument();
  });

  it("discloses the server-computed amount, period and manual renewal for a quote", async () => {
    api.mockResolvedValue({ quote });
    render(<SubscriptionCheckoutPanel />);
    expect(await screen.findByRole("button", { name: "Pay UGX 120,000" })).toBeInTheDocument();
    expect(screen.getByText("USD 30.00 at 3,800 UGX per USD, rounded up to the nearest UGX 100.")).toBeInTheDocument();
    expect(screen.getByText(quote.disclosure)).toBeInTheDocument();
    expect(screen.getByText(/Renewal is manual on/i)).toBeInTheDocument();
  });

  it("marks a sent prompt as pending and never as paid", async () => {
    mockCheckoutFlow("pending");
    await submitPayment();
    expect(screen.getByText("pending")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check status" })).toBeInTheDocument();
    expect(screen.queryByText("succeeded")).not.toBeInTheDocument();
  });

  it("shows a failed prompt with a start-again action", async () => {
    mockCheckoutFlow("failed");
    await submitPayment();
    expect(screen.getByText("failed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start again" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Check status" })).not.toBeInTheDocument();
  });

  it("shows a confirmed prompt only after the provider reports success", async () => {
    mockCheckoutFlow("succeeded");
    await submitPayment();
    expect(screen.getByText("succeeded")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Check status" })).not.toBeInTheDocument();
    expect(screen.queryByText("pending")).not.toBeInTheDocument();
  });
});

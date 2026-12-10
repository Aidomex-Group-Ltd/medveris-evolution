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
  chargeCurrency: "UGX" as const,
  unitChargeMinor: 50000,
  monthlyChargeMinor: 50000,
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
  plan: { id: "plan-standard", code: "standard", name: "Medveris Standard", monthlyPriceMinor: 3000 },
  pricingSource: "plan-published-price",
  roundingLabel: "published fixed Medveris package price",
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
    expect(screen.getByText(/Published fixed Medveris package price, calculated on the server/)).toBeInTheDocument();
    expect(screen.queryByText(/USD/)).not.toBeInTheDocument();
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

  it("asks the server for N units and states the duration, unit rate and total before payment", async () => {
    const tenDays = {
      ...quote, interval: "daily" as const, count: 10, durationLabel: "10 days",
      unitChargeMinor: 3770, amountUgx: 37700,
      disclosure: "You will be prompted to pay UGX 37,700 for 10 days. Renewal is manual.",
    };
    const paths: string[] = [];
    api.mockImplementation((path: string) => {
      paths.push(path);
      return Promise.resolve({ quote: path.includes("interval=daily") && path.includes("count=10") ? tenDays : quote });
    });
    render(<SubscriptionCheckoutPanel />);
    await screen.findByRole("button", { name: /^Pay UGX/ });
    fireEvent.change(screen.getByLabelText("Unit"), { target: { value: "daily" } });
    fireEvent.change(screen.getByLabelText("Length"), { target: { value: "10" } });
    expect(await screen.findByText(/UGX 3,770 per day × 10/)).toBeInTheDocument();
    expect(screen.getByText(/· 10 days/)).toBeInTheDocument();
    expect(screen.getByText(/pay UGX 37,700 for 10 days now/)).toBeInTheDocument();
    expect(paths.some((path) => path.includes("interval=daily&count=10"))).toBe(true);
  });

  it("does not quote or offer payment for a length outside the unit's range", async () => {
    const paths: string[] = [];
    api.mockImplementation((path: string) => { paths.push(path); return Promise.resolve({ quote }); });
    render(<SubscriptionCheckoutPanel />);
    await screen.findByRole("button", { name: /^Pay UGX/ });
    fireEvent.change(screen.getByLabelText("Unit"), { target: { value: "annually" } });
    fireEvent.change(screen.getByLabelText("Length"), { target: { value: "6" } });
    expect(await screen.findByText("Enter a whole number from 1 to 5.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Pay UGX/ })).not.toBeInTheDocument();
    expect(paths.some((path) => path.includes("count=6"))).toBe(false);
  });

  it("clears consent when the duration changes, so consent never carries to a new amount", async () => {
    api.mockImplementation(() => Promise.resolve({ quote }));
    render(<SubscriptionCheckoutPanel />);
    await screen.findByRole("button", { name: /^Pay UGX/ });
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("checkbox")).toBeChecked();
    fireEvent.change(screen.getByLabelText("Length"), { target: { value: "2" } });
    expect(await screen.findByRole("checkbox")).not.toBeChecked();
  });

  it("sends the chosen count with the payment request", async () => {
    const bodies: unknown[] = [];
    api.mockImplementation((path: string, options: { method?: string; body?: unknown } = {}) => {
      if (path.startsWith("/billing/subscription-checkout/quote")) return Promise.resolve({ quote });
      if (options.method === "POST") { bodies.push(options.body); return Promise.resolve({ checkout: checkout("pending") }); }
      return Promise.reject(new Error("unexpected"));
    });
    render(<SubscriptionCheckoutPanel />);
    await screen.findByRole("button", { name: /^Pay UGX/ });
    fireEvent.change(screen.getByLabelText("Length"), { target: { value: "3" } });
    await screen.findByRole("button", { name: /^Pay UGX/ });
    fireEvent.change(screen.getByLabelText("Mobile money number"), { target: { value: "772123456" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /^Pay UGX/ }));
    await screen.findByText("Payment status");
    expect(bodies[0]).toMatchObject({ interval: "monthly", count: 3 });
  });
});

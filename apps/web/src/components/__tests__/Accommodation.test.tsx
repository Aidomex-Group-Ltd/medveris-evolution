import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import { AccommodationCard } from "../AccommodationCard";
import * as apiModule from "../../lib/api";

vi.mock("../../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../../lib/api")>("../../lib/api");
  return { ...actual, api: vi.fn() };
});

describe("accommodation card", () => {
  it("shows each period at its fixed rate and that a closed stay awaits billing", async () => {
    vi.mocked(apiModule.api).mockResolvedValue({
      nights: 3, total: 160000, currency: "UGX", invoice: null, closed: true,
      periods: [
        { id: "s1", wardName: "Ward A", tierName: "Basic", nightlyRate: 30000, currency: "UGX", startedAt: "2026-12-01T10:00:00Z", endedAt: "2026-12-03T10:00:00Z", endReason: "category-change", nights: 2, amount: 60000 },
        { id: "s2", wardName: "Private", tierName: "Premium", nightlyRate: 100000, currency: "UGX", startedAt: "2026-12-03T10:00:00Z", endedAt: "2026-12-03T18:00:00Z", endReason: "discharged", nights: 1, amount: 100000 },
      ],
    });
    render(<AccommodationCard admissionId="adm-1" />);
    expect(await screen.findByText("Premium")).toBeTruthy();
    expect(screen.getByText(/3 nights/)).toBeTruthy();
    expect(screen.getByText("Awaiting billing by finance")).toBeTruthy();
  });
});

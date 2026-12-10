import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ClearancePanel } from "../finance/ClearancePanel";
import * as apiModule from "../../lib/api";

vi.mock("../Pickers", () => ({
  PatientPicker: ({ onChange }: { onChange: (value: string) => void }) => <button type="button" onClick={() => onChange("p-1")}>Pick patient</button>,
}));
vi.mock("../../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../../lib/api")>("../../lib/api");
  return { ...actual, api: vi.fn() };
});

const api = vi.mocked(apiModule.api);

const overview = {
  insurance: [{ id: "a-1", payerName: "Synthetic Insurer", memberNumber: null, authorizationNumber: null, status: "requested", currency: "UGX", coverageLimit: "0", usedAmount: "0", scope: ["laboratory"], validUntil: null, version: 1, createdAt: "2026-12-10T08:00:00Z" }],
  plans: [{
    id: "pl-1", mode: "installment", status: "active", currency: "UGX", total: "60000", deposit: "10000", creditLimit: "0", usedAmount: "0", scope: [],
    reason: "Hardship plan", version: 1, createdAt: "2026-12-10T08:00:00Z",
    standing: { onTrack: false, arrears: 25000, completed: false, installments: [{ sequence: 1, dueOn: "2026-12-01", amount: 25000, paid: 0, status: "overdue" }] },
  }],
  exceptions: [],
};

describe("financial clearance panel", () => {
  beforeEach(() => api.mockReset());

  it("shows authorizations and plan arrears, and records an insurer decision", async () => {
    api.mockImplementation((path?: string, options?: { method?: string }) => {
      if (options?.method === "POST") return Promise.resolve({ ok: true });
      if (String(path).startsWith("/invoices")) return Promise.resolve({ invoices: [] });
      return Promise.resolve(overview);
    });
    vi.spyOn(window, "prompt").mockReturnValue("50000");
    render(<ClearancePanel />);
    fireEvent.click(screen.getByRole("button", { name: "Pick patient" }));
    expect(await screen.findByText("Synthetic Insurer")).toBeTruthy();
    expect(screen.getByText(/arrears/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Authorize" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/insurance-authorizations/a-1/decision", expect.objectContaining({ method: "POST", body: { status: "authorized", coverageLimit: 50000, expectedVersion: 1 } })));
  });
});

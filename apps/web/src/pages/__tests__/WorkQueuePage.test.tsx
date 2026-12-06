import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

import { WorkQueuePage } from "../WorkQueuePage";
import * as apiModule from "../../lib/api";

vi.mock("../../lib/api", () => ({
  api: vi.fn(),
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));

const api = vi.mocked(apiModule.api);

const stages = [
  { code: "sample-collected", label: "Sample collected", status: "in-progress" },
  { code: "processing", label: "Processing", status: "in-progress" },
];

function request(overrides: Record<string, unknown>) {
  return {
    id: "req-1", routingCode: "laboratory", requestKind: "administrative", description: "Full blood count",
    priority: "routine", status: "accepted", dueAt: null, overdue: false, assignedTo: null, version: 3,
    createdAt: "2026-12-06T08:00:00.000Z",
    patient: { id: "p-1", publicId: "MV-1", patientNumber: "KLA-000001", givenName: "Amina", familyName: "Nakato" },
    stage: null, stageLabel: "Accepted", stages, payment: null,
    ...overrides,
  };
}

function renderQueue(item: Record<string, unknown>) {
  api.mockImplementation((path?: string) => {
    if (String(path ?? "").startsWith("/work-queues/laboratory")) {
      return Promise.resolve({ department: "laboratory", canWork: true, items: [], requests: [request(item)] });
    }
    return Promise.resolve({ ok: true, request: {} });
  });
  render(
    <MemoryRouter initialEntries={["/queues/laboratory"]}>
      <Routes><Route path="/queues/:department" element={<WorkQueuePage />} /></Routes>
    </MemoryRouter>,
  );
}

describe("WorkQueuePage department requests", () => {
  beforeEach(() => api.mockReset());

  it("does not offer to start or stage work that is awaiting payment, and says why", async () => {
    renderQueue({ payment: { clearance: "no-invoice", blocksStart: true, note: null, clearedAt: null } });
    expect(await screen.findByText(/Awaiting payment: no invoice linked yet/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Complete" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sample collected" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Decline" })).toBeInTheDocument();
  });

  it("offers the department's stages once payment is cleared, and records the chosen stage", async () => {
    renderQueue({ payment: { clearance: "cleared", blocksStart: false, note: null, clearedAt: null } });
    const button = await screen.findByRole("button", { name: "Sample collected" });
    expect(screen.getByRole("button", { name: "Start" })).toBeInTheDocument();
    fireEvent.click(button);
    await screen.findByText(/sample collected\./i);
    expect(api).toHaveBeenCalledWith("/department-requests/req-1/stage", { method: "POST", body: { stage: "sample-collected", expectedVersion: 3 } });
  });

  it("shows the stage label and never offers the current or an earlier stage", async () => {
    renderQueue({ status: "in-progress", stage: "processing", stageLabel: "Processing" });
    expect(await screen.findByText("Processing", { selector: "div" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Processing" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sample collected" })).toBeInTheDocument();
  });

  it("does not repeat the status badge as a stage line", async () => {
    renderQueue({ status: "accepted", stageLabel: "Accepted", payment: null });
    await screen.findByText("Full blood count");
    expect(screen.getAllByText("Accepted")).toHaveLength(1);
    expect(screen.queryByText("Stage:")).not.toBeInTheDocument();
  });

  it("marks an urgent request that went ahead before payment", async () => {
    renderQueue({ priority: "urgent", status: "in-progress", payment: { clearance: "urgent-bypass", blocksStart: false, note: null, clearedAt: "2026-12-06T09:00:00.000Z" } });
    expect(await screen.findByText("Started before payment (urgent)")).toBeInTheDocument();
  });
});

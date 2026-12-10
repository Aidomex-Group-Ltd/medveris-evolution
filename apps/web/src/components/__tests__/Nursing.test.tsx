import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import { ObservationsPanel } from "../nursing/ObservationsPanel";
import { NursingCensusPage } from "../../pages/NursingCensusPage";
import * as apiModule from "../../lib/api";

vi.mock("../../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../../lib/api")>("../../lib/api");
  return { ...actual, api: vi.fn() };
});

const api = vi.mocked(apiModule.api);

describe("observations panel", () => {
  beforeEach(() => api.mockReset());

  it("scores NEWS2 as the nurse types and sends the observations", async () => {
    api.mockImplementation((path?: string, options?: { method?: string }) => {
      if (options?.method === "POST") return Promise.resolve({ ok: true, score: { total: 8, label: "High", response: "Emergency response" } });
      return Promise.resolve({ observations: [], latest: null, due: { dueAt: null, overdue: true, minutesOverdue: null } });
    });
    render(<ObservationsPanel admissionId="adm-1" active />);
    const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    set("Respiratory rate (/min)", "22");
    set("SpO₂ (%)", "95");
    set("Systolic BP", "105");
    set("Diastolic BP", "70");
    set("Pulse (/min)", "105");
    set("Temperature (°C)", "38.5");
    fireEvent.change(screen.getByLabelText("Consciousness (ACVPU)"), { target: { value: "A" } });
    fireEvent.change(screen.getByLabelText("Supplemental oxygen"), { target: { value: "yes" } });
    expect(screen.getByText(/NEWS2 8 — High/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Record observations" }));
    await waitFor(() => expect(api.mock.calls.some(([, options]) => (options as { method?: string } | undefined)?.method === "POST")).toBe(true));
    const post = api.mock.calls.find(([, options]) => (options as { method?: string } | undefined)?.method === "POST")!;
    expect(post[0]).toBe("/admissions/adm-1/observations");
    expect((post[1] as { body: Record<string, unknown> }).body).toMatchObject({ respiratoryRate: 22, spo2: 95, onOxygen: true, consciousness: "A" });
  });

  it("blocks an unpaired blood pressure", () => {
    api.mockResolvedValue({ observations: [], latest: null, due: { dueAt: null, overdue: true, minutesOverdue: null } });
    render(<ObservationsPanel admissionId="adm-1" active />);
    fireEvent.change(screen.getByLabelText("Systolic BP"), { target: { value: "120" } });
    expect(screen.getByText("Record both systolic and diastolic, or neither.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Record observations" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("nursing census", () => {
  it("lists patients with their NEWS2 and what is overdue", async () => {
    api.mockImplementation((path?: string) => {
      if (String(path).startsWith("/wards")) return Promise.resolve({ wards: [{ id: "w1", name: "General Ward A" }] });
      return Promise.resolve({
        summary: { admitted: 1, highRisk: 1, observationsOverdue: 1, handoffsForMe: 1 },
        patients: [{
          admissionId: "adm-1", patient: { id: "p1", givenName: "Amina", familyName: "Nakato", publicId: "MV-1", patientNumber: "KLA-1" },
          ward: { id: "w1", name: "General Ward A" }, bedLabel: "A1", admittedAt: "2026-12-09T08:00:00Z",
          news2: { total: 7, risk: "high", complete: true, takenAt: "2026-12-10T06:00:00Z", label: "High", response: "Emergency response" },
          observationsDue: { dueAt: "2026-12-10T06:15:00Z", overdue: true, minutesOverdue: 45 },
          fluid24h: { intakeMl: 1200, outputMl: 800, balanceMl: 400 }, openTasks: 2, activeCarePlans: 1, carePlansOverdue: 0, handoffsForMe: 1,
        }],
      });
    });
    render(<MemoryRouter><NursingCensusPage /></MemoryRouter>);
    expect(await screen.findByText("Amina Nakato")).toBeTruthy();
    expect(screen.getByText("NEWS2 7 · High")).toBeTruthy();
    expect(screen.getByText("Overdue 45 min")).toBeTruthy();
    expect(screen.getByText("1 to acknowledge")).toBeTruthy();
  });
});

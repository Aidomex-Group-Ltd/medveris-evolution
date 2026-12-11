import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

import { ApiError } from "../../lib/api";
import * as queryModule from "../../lib/useQuery";
import { choosePickerPurpose, EncounterPicker, PatientPicker, patientLabel } from "../Pickers";

type Responses = Record<string, { data?: unknown; error?: unknown }>;

function mockQueries(responses: Responses) {
  return vi.spyOn(queryModule, "useQuery").mockImplementation(((path: string | null) => {
    const match = path ? Object.entries(responses).find(([prefix]) => path.startsWith(prefix)) : undefined;
    const response = match?.[1];
    return {
      data: (response?.data ?? null) as never,
      loading: false,
      error: response?.error ? "denied" : null,
      cause: response?.error ?? null,
      reload: () => undefined,
    };
  }) as typeof queryModule.useQuery);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("choosePickerPurpose", () => {
  it("keeps an allowed preferred purpose and otherwise falls back in order", () => {
    expect(choosePickerPurpose("billing", ["billing"])).toBe("billing");
    expect(choosePickerPurpose("care", ["billing"])).toBe("billing");
    expect(choosePickerPurpose("care", ["registration", "department-request"])).toBe("department-request");
    expect(choosePickerPurpose("care", [])).toBeNull();
  });
});

describe("patientLabel", () => {
  const patient = { id: "p1", publicId: "MV-AAAA-BBBB-CCCC-DDDD", patientNumber: "MVS-KCC-007", givenName: "Synthetic", familyName: "Patient" };

  it("names the patient by number and shows the open visit's state, never its reason", () => {
    expect(patientLabel(patient)).toBe("Patient, Synthetic — MVS-KCC-007");
    expect(patientLabel({ ...patient, activeEncounter: { id: "e1", state: "triaged", openedAt: "2026-12-11T08:00:00Z" } }))
      .toBe("Patient, Synthetic — MVS-KCC-007 · triaged");
    expect(patientLabel({ ...patient, patientNumber: null, activeEncounter: { id: "e1", state: "in-progress", openedAt: "2026-12-11T08:00:00Z" } }))
      .toBe("Patient, Synthetic — MV-AAAA-BBBB-CCCC-DDDD · with clinician");
  });
});

describe("PatientPicker", () => {
  it("lets a role refused the recent list search for a patient instead of showing a permission error", async () => {
    vi.useFakeTimers();
    const spy = mockQueries({
      "/patients/recent": { error: new ApiError(403, "forbidden", "You do not have permission to do that.") },
      "/patients/discover/purposes": { data: { purposes: ["care"] } },
      "/patients/discover?": { data: { patients: [{ id: "p-1", publicId: "MV-1", patientNumber: "MVS-0001", givenName: "Ada", familyName: "Synthetic" }] } },
    });
    render(<PatientPicker value="" onChange={() => undefined} />);
    expect(screen.queryByText("denied")).toBeNull();
    expect(screen.getByText(/Type at least two characters/)).toBeTruthy();

    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Synth" } });
    await act(async () => { vi.advanceTimersByTime(300); });

    const paths = spy.mock.calls.map(([path]) => path);
    expect(paths).toContain("/patients/discover?q=Synth&purpose=care&limit=25");
    expect(screen.getByRole("option", { name: /Synthetic, Ada — MVS-0001/ })).toBeTruthy();
  });

  it("searches with the billing purpose when asked", async () => {
    vi.useFakeTimers();
    const spy = mockQueries({
      "/patients/recent": { error: new ApiError(403, "forbidden", "denied") },
      "/patients/discover/purposes": { data: { purposes: ["billing"] } },
      "/patients/discover?": { data: { patients: [] } },
    });
    render(<PatientPicker value="" onChange={() => undefined} purpose="billing" />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Ok" } });
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(spy.mock.calls.map(([path]) => path)).toContain("/patients/discover?q=Ok&purpose=billing&limit=25");
  });
});

describe("EncounterPicker", () => {
  const encounters = [
    { id: "e-done", patientId: "p-1", type: "walk-in", state: "completed", reason: "Finished visit", openedAt: "2026-12-01T08:00:00Z", closedAt: "2026-12-01T10:00:00Z" },
    { id: "e-open", patientId: "p-1", type: "walk-in", state: "in-progress", reason: "Current visit", openedAt: "2026-12-06T08:00:00Z", closedAt: null },
  ];

  it("is optional and lists completed encounters for billing", () => {
    const spy = mockQueries({ "/patients/p-1/encounters": { data: { encounters } } });
    render(<EncounterPicker value="" onChange={() => undefined} patientId="p-1" required={false} includeClosed label="Encounter (optional)" />);
    const select = screen.getByLabelText("Encounter (optional)") as HTMLSelectElement;
    expect(select.required).toBe(false);
    expect(screen.getByRole("option", { name: /completed/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /in-progress/ })).toBeTruthy();
    expect(spy.mock.calls.map(([path]) => path)).toContain("/patients/p-1/encounters");
  });

  it("stays required and lists only active encounters by default", () => {
    mockQueries({ "/patients/p-1/encounters": { data: { encounters } } });
    render(<EncounterPicker value="" onChange={() => undefined} patientId="p-1" />);
    const select = screen.getByLabelText("Active encounter") as HTMLSelectElement;
    expect(select.required).toBe(true);
    expect(screen.queryByRole("option", { name: /completed/ })).toBeNull();
    expect(screen.getByRole("option", { name: /in-progress/ })).toBeTruthy();
  });

  it("waits for a patient before loading encounters", () => {
    const spy = mockQueries({});
    render(<EncounterPicker value="" onChange={() => undefined} />);
    expect(spy.mock.calls.every(([path]) => path === null)).toBe(true);
    expect(screen.getByRole("option", { name: "Select a patient first…" })).toBeTruthy();
  });
});

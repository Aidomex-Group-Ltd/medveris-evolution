import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { TriagePanel } from "../TriagePanel";
import { AllergyConflictPanel, allergyConflictsOf } from "../AllergyConflictPanel";
import * as apiModule from "../../lib/api";

vi.mock("../CodingPicker", () => ({ CodingPicker: () => null }));
vi.mock("../../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../../lib/api")>("../../lib/api");
  return { ...actual, api: vi.fn() };
});

const api = vi.mocked(apiModule.api);

function setVital(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

describe("triage vital signs", () => {
  beforeEach(() => api.mockReset());

  it("shows BMI and the suggested priority, and warns when the chosen urgency is lower", () => {
    render(<TriagePanel encounterId="enc-1" onSaved={() => undefined} />);
    setVital("Weight (kg)", "70");
    setVital("Height (cm)", "175");
    expect(screen.getByText("BMI 22.9")).toBeTruthy();
    setVital("SpO₂ (%)", "86");
    expect(screen.getByText(/Suggested priority: Emergency/)).toBeTruthy();
    expect(screen.getByText("The chosen urgency is lower than the danger signs suggest.")).toBeTruthy();
  });

  it("blocks saving implausible values and sends vitals with the triage", async () => {
    api.mockResolvedValue({ ok: true });
    render(<TriagePanel encounterId="enc-1" onSaved={() => undefined} />);
    fireEvent.change(screen.getByLabelText("Presenting complaint"), { target: { value: "Fever" } });
    setVital("Systolic BP (mmHg)", "120");
    expect(screen.getByText("Record both blood pressure values.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save triage" }) as HTMLButtonElement).disabled).toBe(true);
    setVital("Diastolic BP (mmHg)", "80");
    fireEvent.click(screen.getByRole("button", { name: "Save triage" }));
    await waitFor(() => expect(api).toHaveBeenCalled());
    const body = (api.mock.calls[0]![1] as { body: { vitals: Record<string, number> } }).body;
    expect(body.vitals).toEqual({ bpSystolic: 120, bpDiastolic: 80 });
  });
});

describe("allergy conflict", () => {
  it("reads conflicts only from an allergy_conflict error", () => {
    const conflicts = [{ allergy: "penicillin", reason: "Ampicillin is in the same class (penicillin)", drugClass: "penicillin" }];
    expect(allergyConflictsOf(new apiModule.ApiError(409, "allergy_conflict", "conflict", undefined, { conflicts }))).toEqual(conflicts);
    expect(allergyConflictsOf(new apiModule.ApiError(409, "conflict", "conflict"))).toBeNull();
    render(<AllergyConflictPanel conflicts={conflicts} reason="" onReasonChange={() => undefined} />);
    expect(screen.getByText("Ampicillin is in the same class (penicillin)")).toBeTruthy();
    expect(screen.getByLabelText("Reason to prescribe despite the allergy")).toBeTruthy();
  });
});

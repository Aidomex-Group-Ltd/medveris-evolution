import { describe, expect, it } from "vitest";
import {
  JOURNEY_EVENTS,
  discoveryEncounterKey,
  discoveryPhoneDigits,
  encounterTransitionJourneyEvents,
  isJourneyEvent,
  journeyEventKey,
  journeyPayload,
  projectDiscoveryRow,
} from "@medveris/domain";

const PATIENT = "6f1c1d1e-3b1a-4c2d-9e8f-0a1b2c3d4e5f";
const ENCOUNTER = "7a2b3c4d-5e6f-4a1b-8c9d-0e1f2a3b4c5d";

describe("journey event catalogue", () => {
  it("names every event the patient-journey specification requires", () => {
    expect([...JOURNEY_EVENTS].sort()).toEqual([
      "consultation.completed", "consultation.started", "encounter.checked_in", "encounter.created", "encounter.discharged",
      "invoice.created", "lab.order.created", "lab.result.verified", "patient.registered", "patient.updated", "payment.received",
      "prescription.created", "prescription.dispensed", "radiology.order.created", "radiology.report.verified", "triage.completed",
    ]);
    expect(isJourneyEvent("triage.completed")).toBe(true);
    expect(isJourneyEvent("encounter.triaged")).toBe(false);
  });

  it("keeps only UUIDs and short tokens in a payload, so names, phones and notes never reach the outbox", () => {
    const payload = journeyPayload({
      patientId: PATIENT.toUpperCase(),
      encounterId: "MV-ABCD-EFGH-JKMN-PQRS",
      source: "reception",
      state: "Free text with a Name",
      ...({ givenName: "Synthetic", phone: "+256700000000", complaint: "chest pain" } as object),
    });
    expect(payload).toEqual({ patientId: PATIENT, source: "reception" });
  });

  it("derives a deterministic de-duplication key per event, aggregate and occurrence", () => {
    expect(journeyEventKey("consultation.started", ENCOUNTER, 3)).toBe(`journey:consultation.started:${ENCOUNTER}:3`);
    expect(journeyEventKey("patient.registered", PATIENT.toUpperCase())).toBe(`journey:patient.registered:${PATIENT}:1`);
    expect(journeyEventKey("triage.completed", ENCOUNTER, 2)).not.toBe(journeyEventKey("triage.completed", ENCOUNTER, 3));
  });

  it("maps encounter transitions to check-in, consultation and discharge events", () => {
    expect(encounterTransitionJourneyEvents("planned", "arrived")).toEqual(["encounter.checked_in"]);
    expect(encounterTransitionJourneyEvents("triaged", "in-progress")).toEqual(["consultation.started"]);
    expect(encounterTransitionJourneyEvents("in-progress", "completed")).toEqual(["consultation.completed", "encounter.discharged"]);
    expect(encounterTransitionJourneyEvents("triaged", "completed")).toEqual(["encounter.discharged"]);
    expect(encounterTransitionJourneyEvents("arrived", "cancelled")).toEqual([]);
    expect(encounterTransitionJourneyEvents("in-progress", "in-progress")).toEqual([]);
  });
});

describe("discovery search helpers", () => {
  it("reads telephone numbers with separators and a leading plus, and nothing else", () => {
    expect(discoveryPhoneDigits("+256 772 123-456")).toBe("256772123456");
    expect(discoveryPhoneDigits("0772123456")).toBe("0772123456");
    expect(discoveryPhoneDigits("(0772) 123456")).toBeNull();
    expect(discoveryPhoneDigits("12345")).toBeNull();
    expect(discoveryPhoneDigits("MVS-KCC-001")).toBeNull();
    expect(discoveryPhoneDigits("Nakato")).toBeNull();
    expect(discoveryPhoneDigits("1234567890123456")).toBeNull();
  });

  it("treats only a UUID as an encounter key", () => {
    expect(discoveryEncounterKey(` ${ENCOUNTER.toUpperCase()} `)).toBe(ENCOUNTER);
    expect(discoveryEncounterKey("MV-ABCD-EFGH-JKMN-PQRS")).toBeNull();
  });

  it("returns the open visit's ID, state and time for every purpose, never its reason", () => {
    const row = {
      id: PATIENT, publicId: "MV-ABCD-EFGH-JKMN-PQRS", patientNumber: "MVS-KCC-001", givenName: "Synthetic", familyName: "Patient",
      activeEncounter: { id: ENCOUNTER, state: "triaged", openedAt: "2026-12-11T08:00:00.000Z", reason: "chest pain" } as never,
    };
    for (const purpose of ["care", "billing", "registration", "records", "department-request"] as const) {
      expect(projectDiscoveryRow(row, purpose).activeEncounter).toEqual({ id: ENCOUNTER, state: "triaged", openedAt: "2026-12-11T08:00:00.000Z" });
    }
    expect(projectDiscoveryRow({ ...row, activeEncounter: null }, "care").activeEncounter).toBeNull();
  });
});

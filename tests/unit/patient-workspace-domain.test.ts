import { describe, expect, it } from "vitest";
import {
  discoveryPurposeAllowed,
  discoveryPurposesFor,
  patientWorkspaceKey,
  projectDiscoveryRow,
  workspaceSectionsFor,
} from "@medveris/domain";

const row = {
  id: "00000000-0000-4000-8000-000000000001",
  publicId: "MV-ABC123",
  patientNumber: "MVS-KMC-001",
  givenName: "Synthetic",
  familyName: "Patient",
  dateOfBirth: "1990-01-01",
  sex: "female",
  localMrn: "LOCAL-1",
  identityConfidence: "confirmed-verbal",
};

describe("patient discovery purposes", () => {
  it("lets front desk register and look up records but not search for care", () => {
    expect(discoveryPurposeAllowed(["receptionist"], "registration")).toBe(true);
    expect(discoveryPurposeAllowed(["receptionist"], "care")).toBe(false);
  });

  it("gives finance only the billing purpose", () => {
    expect(discoveryPurposesFor(["finance"])).toEqual(["billing"]);
  });

  it("denies every purpose to roles without patient work", () => {
    for (const role of ["housekeeping", "porter", "content_editor", "hr"]) expect(discoveryPurposesFor([role])).toEqual([]);
  });

  it("projects billing results without sex, local MRN or identity confidence", () => {
    const projected = projectDiscoveryRow(row, "billing");
    expect(projected).toEqual({ id: row.id, publicId: row.publicId, patientNumber: row.patientNumber, givenName: "Synthetic", familyName: "Patient", dateOfBirth: "1990-01-01", activeEncounter: null });
  });

  it("projects registration results with identity confidence for read-back", () => {
    expect(projectDiscoveryRow(row, "registration").identityConfidence).toBe("confirmed-verbal");
  });
});

describe("patient workspace visibility matrix", () => {
  it("shows finance demographics and invoices but no clinical sections", () => {
    expect(workspaceSectionsFor(["finance"])).toEqual(["demographics", "invoices"]);
  });

  it("shows a clinician encounters, requests and consents but not invoices", () => {
    const sections = workspaceSectionsFor(["clinician"]);
    expect(sections).toEqual(expect.arrayContaining(["encounters", "departmentRequests", "consents"]));
    expect(sections).not.toContain("invoices");
  });

  it("shows nothing to a role without patient access", () => {
    expect(workspaceSectionsFor(["porter"])).toEqual([]);
  });
});

describe("patient workspace keys", () => {
  it("accepts a UUID and normalises its case", () => {
    expect(patientWorkspaceKey("AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA")).toEqual({ kind: "uuid", value: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" });
  });

  it("accepts a public ID", () => {
    expect(patientWorkspaceKey("MV-ABC123")).toEqual({ kind: "public-id", value: "MV-ABC123" });
  });

  it("rejects empty, oversized and punctuated keys", () => {
    expect(patientWorkspaceKey("")).toBeNull();
    expect(patientWorkspaceKey("x".repeat(65))).toBeNull();
    expect(patientWorkspaceKey("MV' or 1=1")).toBeNull();
  });
});

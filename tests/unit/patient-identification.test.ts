import { describe, expect, it } from "vitest";
import {
  PATIENT_NUMBER_PATTERN,
  formatPatientNumber,
  isPatientNumber,
  normalizePatientNumber,
} from "@medveris/domain";

describe("MVS patient number", () => {
  it("formats the first and second registration with three digits", () => {
    expect(formatPatientNumber("FMC", 1)).toBe("MVS-FMC-001");
    expect(formatPatientNumber("FMC", 2)).toBe("MVS-FMC-002");
    expect(formatPatientNumber("KMC", 1)).toBe("MVS-KMC-001");
  });

  it("grows past three digits without truncation", () => {
    expect(formatPatientNumber("FMC", 999)).toBe("MVS-FMC-999");
    expect(formatPatientNumber("FMC", 1000)).toBe("MVS-FMC-1000");
    expect(formatPatientNumber("FMC", 1_000_000)).toBe("MVS-FMC-1000000");
    expect(PATIENT_NUMBER_PATTERN.test(formatPatientNumber("EHC", 1001))).toBe(true);
  });

  it("normalizes copy/pasted identifiers without inventing a facility", () => {
    expect(normalizePatientNumber("mvs-fmc-001")).toBe("MVS-FMC-001");
    expect(normalizePatientNumber("MVS FMC 1")).toBe("MVS-FMC-001");
    expect(normalizePatientNumber("MVSFMC002")).toBe("MVS-FMC-002");
    expect(normalizePatientNumber("not a patient id")).toBe("not a patient id");
  });

  it("rejects invalid facility prefixes and non-positive sequences", () => {
    expect(() => formatPatientNumber("FM", 1)).toThrow();
    expect(() => formatPatientNumber("F1C", 1)).toThrow();
    expect(() => formatPatientNumber("FMC", 0)).toThrow();
    expect(isPatientNumber("MVS-FMC-1")).toBe(false);
    expect(isPatientNumber("MV-FMC-001")).toBe(false);
  });
});

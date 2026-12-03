import { describe, expect, it } from "vitest";
import {
  RESPONSIBILITIES,
  RESPONSIBILITY_CODES,
  assertResponsibilityCatalogIntegrity,
  isResponsibilityCode,
} from "@medveris/authz";

describe("responsibility catalog", () => {
  it("has a valid definition for every unique catalog code", () => {
    expect(() => assertResponsibilityCatalogIntegrity()).not.toThrow();
    expect(new Set(RESPONSIBILITY_CODES).size).toBe(RESPONSIBILITY_CODES.length);
    expect(Object.keys(RESPONSIBILITIES).sort()).toEqual([...RESPONSIBILITY_CODES].sort());
    expect(RESPONSIBILITY_CODES.every((code) => RESPONSIBILITIES[code].code === code)).toBe(true);
  });

  it("rejects unknown responsibility codes", () => {
    expect(isResponsibilityCode("nursing")).toBe(true);
    expect(isResponsibilityCode("unknown_responsibility")).toBe(false);
  });
});

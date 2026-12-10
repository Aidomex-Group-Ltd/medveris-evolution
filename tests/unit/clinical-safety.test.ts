import { describe, expect, it } from "vitest";
import {
  allergyConflicts,
  computeBmi,
  implausibleVital,
  parseAllergies,
  suggestPriority,
  triagePriorityRank,
  validateAllergyOverride,
} from "@medveris/domain";

// Cases carried over from the HMS clinical_rules tests, thresholds unchanged.
describe("allergy check", () => {
  it("parses recorded allergies and ignores 'no known allergies' entries", () => {
    expect(parseAllergies('["Penicillin","NKDA"]')).toEqual(["penicillin"]);
    expect(parseAllergies("sulfa; ibuprofen")).toEqual(["sulfa", "ibuprofen"]);
    expect(parseAllergies(["None", "No known drug allergies"])).toEqual([]);
    expect(parseAllergies([{ name: "Aspirin" }])).toEqual(["aspirin"]);
  });

  it("matches the drug itself and members of the allergen's class", () => {
    expect(allergyConflicts('["Penicillin"]', "Amoxicillin 500mg capsule")).toHaveLength(1);
    expect(allergyConflicts('["Penicillin"]', "Amoxicillin 500mg")[0]!.reason).toMatch(/penicillin/);
    expect(allergyConflicts('["Sulfa drugs"]', "Co-trimoxazole 480mg")).toHaveLength(1);
    expect(allergyConflicts('["Aspirin"]', "Diclofenac 50mg")).toHaveLength(1);
    expect(allergyConflicts('["Metronidazole"]', "Metronidazole 400mg")).toHaveLength(1);
    expect(allergyConflicts(["Penicillin"], "Amoxicillin")[0]!.drugClass).toBe("penicillin");
  });

  it("finds nothing for unrelated drugs or when no allergy is recorded", () => {
    expect(allergyConflicts('["Penicillin"]', "Paracetamol 500mg")).toHaveLength(0);
    expect(allergyConflicts(null, "Amoxicillin")).toHaveLength(0);
    expect(allergyConflicts('["None"]', "Amoxicillin")).toHaveLength(0);
  });

  it("requires a documented override reason of at least ten characters", () => {
    expect(validateAllergyOverride("ok")).toBeTruthy();
    expect(validateAllergyOverride("Mild rash only, benefit outweighs risk")).toBeNull();
  });
});

describe("triage", () => {
  it("computes BMI", () => {
    expect(computeBmi(70, 175)).toBe(22.9);
    expect(computeBmi("", 175)).toBeNull();
  });

  it("suggests a priority from danger signs", () => {
    expect(suggestPriority({ spo2: 86 }).priority).toBe("emergency");
    expect(suggestPriority({ pulseBpm: 125, temperatureC: 38.5 }).priority).toBe("very_urgent");
    expect(suggestPriority({ temperatureC: 38.2 }).priority).toBe("urgent");
    expect(suggestPriority({ bpSystolic: 120, spo2: 98 }).priority).toBe("routine");
    expect(suggestPriority({ spo2: 86, pulseBpm: 125 }).reasons).toHaveLength(2);
  });

  it("rejects implausible and unpaired vital signs", () => {
    expect(implausibleVital({ spo2: 120 })?.field).toBe("spo2");
    expect(implausibleVital({ bpSystolic: 120 })?.field).toBe("bpDiastolic");
    expect(implausibleVital({ bpSystolic: 80, bpDiastolic: 90 })?.field).toBe("bpDiastolic");
    expect(implausibleVital({ bpSystolic: 120, bpDiastolic: 80, temperatureC: 38.4 })).toBeNull();
  });

  it("orders the queue most urgent first", () => {
    const queue = ["routine", "emergency", null, "urgent", "very_urgent"].sort((a, b) => triagePriorityRank(a) - triagePriorityRank(b));
    expect(queue).toEqual(["emergency", "very_urgent", "urgent", "routine", null]);
  });
});

import { describe, expect, it } from "vitest";
import { carePlanStatusAfterReview, fluidTotals, news2, news2Parts, obsDue, shiftFor, validateObservation } from "@medveris/domain";

// Cases carried over from the HMS nursing_rules tests (RCP 2017 NEWS2 chart), thresholds unchanged.
const normal = { respiratoryRate: 16, spo2: 97, onOxygen: false, bpSystolic: 120, pulseBpm: 75, consciousness: "A", temperatureC: 37 };

describe("NEWS2", () => {
  it("scores all-normal observations 0, low risk, 12-hourly", () => {
    const result = news2(normal);
    expect(result).toMatchObject({ total: 0, risk: "low", complete: true, intervalMinutes: 720 });
  });

  it("matches the RCP 2017 chart boundaries", () => {
    const part = (key: string, value: unknown, extra: Record<string, unknown> = {}) =>
      (news2Parts({ ...normal, ...extra, [key]: value }) as unknown as Record<string, number | null>)[key === "onOxygen" ? "oxygen" : key];
    for (const [v, s] of [[8, 3], [9, 1], [11, 1], [12, 0], [20, 0], [21, 2], [24, 2], [25, 3]]) expect(part("respiratoryRate", v), `RR ${v}`).toBe(s);
    for (const [v, s] of [[91, 3], [92, 2], [93, 2], [94, 1], [95, 1], [96, 0]]) expect(part("spo2", v), `SpO2 ${v}`).toBe(s);
    for (const [v, s] of [[90, 3], [91, 2], [100, 2], [101, 1], [110, 1], [111, 0], [219, 0], [220, 3]]) expect(part("bpSystolic", v), `SBP ${v}`).toBe(s);
    for (const [v, s] of [[40, 3], [41, 1], [50, 1], [51, 0], [90, 0], [91, 1], [110, 1], [111, 2], [130, 2], [131, 3]]) expect(part("pulseBpm", v), `HR ${v}`).toBe(s);
    for (const [v, s] of [[35.0, 3], [35.1, 1], [36.0, 1], [36.1, 0], [38.0, 0], [38.1, 1], [39.0, 1], [39.1, 2]]) expect(part("temperatureC", v), `T ${v}`).toBe(s);
    expect(part("consciousness", "C")).toBe(3);
    expect(part("onOxygen", true)).toBe(2);
  });

  it("scores SpO2 scale 2 (hypercapnic respiratory failure)", () => {
    const scale2 = (spo2: number, onOxygen: boolean) => news2Parts({ ...normal, spo2, onOxygen, spo2Scale: 2 }).spo2;
    expect([scale2(83, true), scale2(84, true), scale2(86, false)]).toEqual([3, 2, 1]);
    expect([scale2(88, true), scale2(92, true), scale2(97, false)]).toEqual([0, 0, 0]);
    expect([scale2(93, true), scale2(95, true), scale2(97, true)]).toEqual([1, 2, 3]);
  });

  it("bands risk and sets the monitoring frequency", () => {
    expect(news2({ ...normal, respiratoryRate: 26 })).toMatchObject({ total: 3, risk: "low_medium", intervalMinutes: 60 });
    expect(news2({ ...normal, respiratoryRate: 22, spo2: 94, bpSystolic: 100 })).toMatchObject({ total: 5, risk: "medium" });
    expect(news2({ respiratoryRate: 22, spo2: 95, onOxygen: true, bpSystolic: 105, pulseBpm: 105, consciousness: "A", temperatureC: 38.5 }))
      .toMatchObject({ total: 8, risk: "high", intervalMinutes: 15 });
    expect(news2({ pulseBpm: 80 }).complete).toBe(false);
    expect(news2({ ...normal, pulseBpm: 95 }).intervalMinutes).toBe(240);
  });
});

describe("observations", () => {
  it("knows when observations are due and overdue", () => {
    const now = new Date("2026-12-05T12:00:00Z");
    expect(obsDue("2026-12-05 09:00:00", 240, now).overdue).toBe(false);
    expect(obsDue("2026-12-05 07:00:00", 240, now)).toMatchObject({ overdue: true, minutesOverdue: 60 });
    expect(obsDue(null, 240, now).overdue).toBe(true);
  });

  it("validates ranges, paired blood pressure and consciousness", () => {
    expect(validateObservation({}).ok).toBe(false);
    expect(validateObservation({ spo2: 120 })).toMatchObject({ ok: false, field: "spo2" });
    expect(validateObservation({ bpSystolic: 120 })).toMatchObject({ ok: false, field: "bpDiastolic" });
    expect(validateObservation({ bpSystolic: 80, bpDiastolic: 90 })).toMatchObject({ ok: false, field: "bpDiastolic" });
    expect(validateObservation({ consciousness: "X" })).toMatchObject({ ok: false, field: "consciousness" });
    const ok = validateObservation({ ...normal, bpDiastolic: 80, onOxygen: "false" });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.score.total).toBe(0);
      expect(ok.value.onOxygen).toBe(false);
    }
  });
});

describe("fluid, shifts and care plans", () => {
  it("totals fluid without entries marked in error", () => {
    expect(fluidTotals([{ intakeMl: 1000 }, { outputMl: 600 }, { intakeMl: 500, status: "entered-in-error" }])).toEqual({ intake: 1000, output: 600, balance: 400 });
  });

  it("maps the hour to a shift", () => {
    expect([shiftFor(7), shiftFor(14), shiftFor(15), shiftFor(23), shiftFor(3)]).toEqual(["day", "day", "evening", "night", "night"]);
  });

  it("resolves a care plan when the goal is met", () => {
    expect(carePlanStatusAfterReview("goal_met")).toBe("resolved");
    expect(carePlanStatusAfterReview("improving")).toBe("active");
    expect(carePlanStatusAfterReview("goal_met", "active")).toBe("active");
  });
});

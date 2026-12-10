import { describe, expect, it } from "vitest";
import {
  ancAlerts, eddFromLmp, gestationOn, newbornFlags, nextContactWeek, obstetricHistoryProblem, partographEntryFromObservation,
  partographStatus, pncAlerts, pncStatus, raisedRiskLevel, registrationRisks, trimester,
} from "@medveris/domain";

// Cases carried over from the HMS maternity_rules tests, thresholds unchanged.
describe("dating and registration", () => {
  it("dates the pregnancy by Naegele's rule and schedules WHO contacts", () => {
    expect(eddFromLmp("2026-03-01")).toBe("2026-12-06");
    expect(gestationOn("2026-12-06", new Date("2026-12-05T10:00:00Z"))).toMatchObject({ weeks: 39, days: 6, label: "39+6 weeks" });
    expect(gestationOn("2027-06-01", new Date("2026-08-01T00:00:00Z"))).toBeNull();
    expect([trimester(13), trimester(14), trimester(30)]).toEqual([1, 2, 3]);
    expect([nextContactWeek(10), nextContactWeek(26), nextContactWeek(40)]).toEqual([12, 30, null]);
  });

  it("finds registration risk factors and inconsistent obstetric history", () => {
    const risks = registrationRisks({ para: 5, previousCaesareans: 1, rhesus: "negative", hivStatus: "positive", hbGdl: 6.5 }, 16);
    expect(risks).toContain("Adolescent pregnancy (under 18)");
    expect(risks.some((risk) => risk.startsWith("Severe anaemia"))).toBe(true);
    expect(risks).toHaveLength(6);
    expect(obstetricHistoryProblem(2, 1, 1)).toMatch(/gravida/);
    expect(obstetricHistoryProblem(3, 1, 1)).toBeNull();
  });
});

describe("antenatal contacts", () => {
  it("flags danger signs", () => {
    const alerts = ancAlerts({ bpSystolic: 150, bpDiastolic: 95, urineProtein: "++", fetalHeartRate: 100, fundalHeightCm: 24, presentation: "breech" }, 37);
    for (const pattern of [/pre-eclampsia/, /Fetal heart rate 100/, /Fundal height/, /Malpresentation/]) expect(alerts.some((alert) => pattern.test(alert.text))).toBe(true);
    expect(ancAlerts({ bpSystolic: 165, bpDiastolic: 100 }, 30)[0]!.level).toBe("red");
    expect(ancAlerts({ bpSystolic: 118, bpDiastolic: 72, fetalHeartRate: 140, fundalHeightCm: 30 }, 30)).toEqual([]);
  });

  it("raises episode risk on red flags and never lowers it", () => {
    expect(raisedRiskLevel("low", [{ level: "red", text: "x" }])).toBe("high");
    expect(raisedRiskLevel("low", [{ level: "amber", text: "x" }])).toBe("moderate");
    expect(raisedRiskLevel("high", [])).toBe("high");
    expect(raisedRiskLevel("high", [{ level: "amber", text: "x" }])).toBe("high");
  });
});

describe("labour", () => {
  const at = (hours: number) => new Date(Date.UTC(2026, 11, 5, 8) + hours * 3_600_000).toISOString();

  it("plots progress against the alert and action lines", () => {
    expect(partographStatus([{ observedAt: at(0), cervicalDilationCm: 4, fetalHeartRate: 140 }, { observedAt: at(4), cervicalDilationCm: 8, fetalHeartRate: 140 }]).status).toBe("on_track");
    expect(partographStatus([{ observedAt: at(0), cervicalDilationCm: 4, fetalHeartRate: 140 }, { observedAt: at(4), cervicalDilationCm: 6, fetalHeartRate: 140 }]).status).toBe("alert");
    const action = partographStatus([{ observedAt: at(0), cervicalDilationCm: 4, fetalHeartRate: 140 }, { observedAt: at(8), cervicalDilationCm: 5, fetalHeartRate: 100, liquor: "M" }]);
    expect(action.status).toBe("action");
    expect(action.observations[1]!.flags.some((flag) => flag.text === "FHR 100")).toBe(true);
    expect(action.observations[1]!.flags.some((flag) => /Meconium/.test(flag.text))).toBe(true);
    expect(partographStatus([{ observedAt: at(0), cervicalDilationCm: 2, fetalHeartRate: 140 }]).status).toBe("latent");
  });

  it("does not treat full dilation as arrested labour", () => {
    expect(partographStatus([{ observedAt: at(0), cervicalDilationCm: 4, fetalHeartRate: 140 }, { observedAt: at(6), cervicalDilationCm: 10, fetalHeartRate: 140 }]).status).toBe("on_track");
  });

  it("reads stored labour observations whatever key spelling they used", () => {
    expect(partographEntryFromObservation(at(0), { dilation: 6, pulse: 90 }, { fhr: 150 })).toMatchObject({ cervicalDilationCm: 6, pulseBpm: 90, fetalHeartRate: 150 });
  });

  it("flags low birth weight and a low Apgar score", () => {
    const flags = newbornFlags({ birthWeightG: 1400, apgar5: 5 });
    expect(flags).toHaveLength(2);
    expect(flags[0]!.level).toBe("red");
  });
});

describe("postnatal care", () => {
  it("tracks the WHO contacts and flags danger signs", () => {
    const born = "2026-12-01T08:00:00Z";
    expect(pncStatus(born, ["within_24h"], new Date("2026-12-04T10:00:00Z")).map((contact) => contact.state)).toEqual(["done", "overdue", "upcoming", "upcoming"]);
    expect(pncStatus(born, [], new Date("2026-12-03T20:00:00Z"))[1]!.state).toBe("due");
    const alerts = pncAlerts({ bpSystolic: 120, bpDiastolic: 80, lochia: "heavy", temperatureC: 38.4, babyTemperatureC: 35.2, cord: "infected" });
    expect(alerts.filter((alert) => alert.level === "red")).toHaveLength(4);
  });
});

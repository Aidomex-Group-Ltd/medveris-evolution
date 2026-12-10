/**
 * Triage rules ported from the HMS clinical rules: plausible vital-sign ranges, BMI and an advisory
 * priority from danger signs. The triaging professional decides the priority; this only flags.
 */
export const TRIAGE_PRIORITIES = [
  { id: "emergency", label: "Emergency", target: "Immediately" },
  { id: "very_urgent", label: "Very urgent", target: "Within 10 minutes" },
  { id: "urgent", label: "Urgent", target: "Within 60 minutes" },
  { id: "routine", label: "Routine", target: "Within 4 hours" },
] as const;

export type TriagePriority = (typeof TRIAGE_PRIORITIES)[number]["id"];

export interface TriageVitals {
  bpSystolic?: number | string | null;
  bpDiastolic?: number | string | null;
  temperatureC?: number | string | null;
  pulseBpm?: number | string | null;
  respiratoryRate?: number | string | null;
  spo2?: number | string | null;
  weightKg?: number | string | null;
  heightCm?: number | string | null;
  painScore?: number | string | null;
}

/** Plausible physiological ranges: values outside them are typing errors. */
export const VITAL_RANGES: Readonly<Record<keyof TriageVitals, readonly [number, number, string]>> = Object.freeze({
  bpSystolic: [40, 300, "Systolic blood pressure"],
  bpDiastolic: [20, 200, "Diastolic blood pressure"],
  temperatureC: [25, 45, "Temperature"],
  pulseBpm: [20, 260, "Pulse"],
  respiratoryRate: [2, 90, "Respiratory rate"],
  spo2: [40, 100, "Oxygen saturation"],
  weightKg: [0.3, 400, "Weight"],
  heightCm: [20, 260, "Height"],
  painScore: [0, 10, "Pain score"],
});

function num(value: unknown): number | null {
  if (value === "" || value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** BMI to one decimal place, or null when weight or height is missing. */
export function computeBmi(weightKg: unknown, heightCm: unknown): number | null {
  const weight = num(weightKg);
  const height = num(heightCm);
  if (weight === null || height === null || weight <= 0 || height <= 0) return null;
  return Math.round((weight / (height / 100) ** 2) * 10) / 10;
}

/** The first vital sign outside its plausible range, or null when all recorded values are plausible. */
export function implausibleVital(vitals: TriageVitals): { field: keyof TriageVitals; error: string } | null {
  for (const [field, [min, max, label]] of Object.entries(VITAL_RANGES) as Array<[keyof TriageVitals, readonly [number, number, string]]>) {
    const value = num(vitals[field]);
    if (value === null) continue;
    if (value < min || value > max) return { field, error: `${label} must be between ${min} and ${max}.` };
  }
  const systolic = num(vitals.bpSystolic);
  const diastolic = num(vitals.bpDiastolic);
  if ((systolic === null) !== (diastolic === null)) return { field: "bpDiastolic", error: "Record both blood pressure values." };
  if (systolic !== null && diastolic !== null && diastolic >= systolic) return { field: "bpDiastolic", error: "Diastolic pressure must be lower than systolic." };
  return null;
}

export interface PrioritySuggestion {
  priority: TriagePriority;
  reasons: Array<{ level: TriagePriority; why: string }>;
}

/** Advisory priority from the vital signs (a simplified early-warning screen). */
export function suggestPriority(vitals: TriageVitals): PrioritySuggestion {
  const flags: Array<[TriagePriority, string]> = [];
  const systolic = num(vitals.bpSystolic);
  const pulse = num(vitals.pulseBpm);
  const respiratory = num(vitals.respiratoryRate);
  const spo2 = num(vitals.spo2);
  const temperature = num(vitals.temperatureC);
  const pain = num(vitals.painScore);
  if (spo2 !== null && spo2 < 90) flags.push(["emergency", `SpO₂ ${spo2}%`]);
  if (systolic !== null && systolic < 80) flags.push(["emergency", `Systolic ${systolic} mmHg`]);
  if (respiratory !== null && (respiratory >= 35 || respiratory <= 8)) flags.push(["emergency", `Respiratory rate ${respiratory}`]);
  if (pulse !== null && (pulse >= 140 || pulse <= 40)) flags.push(["emergency", `Pulse ${pulse}`]);
  if (spo2 !== null && spo2 >= 90 && spo2 < 94) flags.push(["very_urgent", `SpO₂ ${spo2}%`]);
  if (systolic !== null && (systolic >= 180 || (systolic >= 80 && systolic < 90))) flags.push(["very_urgent", `Systolic ${systolic} mmHg`]);
  if (respiratory !== null && respiratory >= 25 && respiratory < 35) flags.push(["very_urgent", `Respiratory rate ${respiratory}`]);
  if (pulse !== null && pulse >= 120 && pulse < 140) flags.push(["very_urgent", `Pulse ${pulse}`]);
  if (temperature !== null && (temperature >= 39.5 || temperature < 35)) flags.push(["very_urgent", `Temperature ${temperature} °C`]);
  if (temperature !== null && temperature >= 38 && temperature < 39.5) flags.push(["urgent", `Temperature ${temperature} °C`]);
  if (pain !== null && pain >= 7) flags.push(["urgent", `Pain ${pain}/10`]);
  const order = TRIAGE_PRIORITIES.map((priority) => priority.id) as TriagePriority[];
  const priority = flags.reduce<TriagePriority>((worst, [level]) => (order.indexOf(level) < order.indexOf(worst) ? level : worst), "routine");
  return { priority, reasons: flags.map(([level, why]) => ({ level, why })) };
}

/** Sort rank for a triage queue: most urgent first. Unknown priorities sort last. */
export function triagePriorityRank(priority: string | null | undefined): number {
  const index = TRIAGE_PRIORITIES.findIndex((entry) => entry.id === priority);
  return index === -1 ? TRIAGE_PRIORITIES.length : index;
}

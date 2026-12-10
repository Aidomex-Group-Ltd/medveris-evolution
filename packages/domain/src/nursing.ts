/**
 * Ward nursing rules ported from the HMS nursing rules: observations with the National Early Warning
 * Score 2 (Royal College of Physicians, 2017), monitoring frequency, fluid totals, nursing notes,
 * shifts, SBAR handover and care plans. Thresholds are unchanged from HMS.
 */

// ---------------------------------------------------------------- observations and NEWS2
export const CONSCIOUSNESS_LEVELS = [
  { id: "A", label: "Alert" },
  { id: "C", label: "New confusion" },
  { id: "V", label: "Responds to voice" },
  { id: "P", label: "Responds to pain" },
  { id: "U", label: "Unresponsive" },
] as const;

export type Consciousness = (typeof CONSCIOUSNESS_LEVELS)[number]["id"];

export interface NursingObservationInput {
  respiratoryRate?: number | string | null;
  spo2?: number | string | null;
  spo2Scale?: number | string | null;
  onOxygen?: boolean | string | number | null;
  oxygenFlow?: number | string | null;
  oxygenDevice?: string | null;
  bpSystolic?: number | string | null;
  bpDiastolic?: number | string | null;
  pulseBpm?: number | string | null;
  consciousness?: string | null;
  temperatureC?: number | string | null;
  painScore?: number | string | null;
  bloodGlucose?: number | string | null;
}

export const OBSERVATION_RANGES = Object.freeze({
  respiratoryRate: [2, 90, "Respiratory rate"],
  spo2: [40, 100, "SpO₂"],
  oxygenFlow: [0, 60, "Oxygen flow"],
  bpSystolic: [40, 300, "Systolic BP"],
  bpDiastolic: [20, 200, "Diastolic BP"],
  pulseBpm: [20, 260, "Pulse"],
  temperatureC: [25, 45, "Temperature"],
  painScore: [0, 10, "Pain score"],
  bloodGlucose: [0.5, 40, "Blood glucose"],
} as const);

type RangedField = keyof typeof OBSERVATION_RANGES;

function num(value: unknown): number | null {
  if (value === "" || value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function isOnOxygen(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "true";
}

function band(value: number, rules: Array<[(v: number) => boolean, number]>): number {
  for (const [test, score] of rules) if (test(value)) return score;
  return 0;
}

export interface News2Parts {
  respiratoryRate: number | null;
  spo2: number | null;
  oxygen: number | null;
  bpSystolic: number | null;
  pulseBpm: number | null;
  consciousness: number | null;
  temperatureC: number | null;
}

/** Per-parameter NEWS2 sub-scores; null where the value was not recorded. */
export function news2Parts(o: NursingObservationInput): News2Parts {
  const rr = num(o.respiratoryRate);
  const sp = num(o.spo2);
  const sys = num(o.bpSystolic);
  const hr = num(o.pulseBpm);
  const t = num(o.temperatureC);
  const onO2 = isOnOxygen(o.onOxygen);
  const scale2 = Number(o.spo2Scale) === 2;
  const parts: News2Parts = {
    respiratoryRate: rr === null ? null : band(rr, [[(v) => v <= 8, 3], [(v) => v <= 11, 1], [(v) => v <= 20, 0], [(v) => v <= 24, 2], [() => true, 3]]),
    spo2: null,
    oxygen: o.onOxygen === null || o.onOxygen === undefined || o.onOxygen === "" ? null : onO2 ? 2 : 0,
    bpSystolic: sys === null ? null : band(sys, [[(v) => v <= 90, 3], [(v) => v <= 100, 2], [(v) => v <= 110, 1], [(v) => v <= 219, 0], [() => true, 3]]),
    pulseBpm: hr === null ? null : band(hr, [[(v) => v <= 40, 3], [(v) => v <= 50, 1], [(v) => v <= 90, 0], [(v) => v <= 110, 1], [(v) => v <= 130, 2], [() => true, 3]]),
    consciousness: !o.consciousness ? null : o.consciousness === "A" ? 0 : 3,
    temperatureC: t === null ? null : band(t, [[(v) => v <= 35.0, 3], [(v) => v <= 36.0, 1], [(v) => v <= 38.0, 0], [(v) => v <= 39.0, 1], [() => true, 2]]),
  };
  if (sp !== null) {
    if (!scale2) {
      parts.spo2 = band(sp, [[(v) => v <= 91, 3], [(v) => v <= 93, 2], [(v) => v <= 95, 1], [() => true, 0]]);
    } else if (sp <= 87 || !onO2 || sp <= 92) {
      // Scale 2 (confirmed hypercapnic respiratory failure): 88–92 is the target; on air anything ≥ 88 scores 0.
      parts.spo2 = band(sp, [[(v) => v <= 83, 3], [(v) => v <= 85, 2], [(v) => v <= 87, 1], [() => true, 0]]);
    } else {
      parts.spo2 = band(sp, [[(v) => v <= 94, 1], [(v) => v <= 96, 2], [() => true, 3]]);
    }
  }
  return parts;
}

export type News2Risk = "low" | "low_medium" | "medium" | "high";

export const NEWS2_RISK: Readonly<Record<News2Risk, { label: string; response: string }>> = Object.freeze({
  low: { label: "Low", response: "Continue routine monitoring; inform the nurse in charge." },
  low_medium: { label: "Low–medium", response: "Urgent ward-based review by a clinician (a single parameter scores 3)." },
  medium: { label: "Medium", response: "Urgent response: inform the clinician now; consider escalation to critical care." },
  high: { label: "High", response: "Emergency response: immediate assessment by a clinician with critical care skills; continuous monitoring." },
});

export interface News2Result {
  total: number;
  parts: News2Parts;
  /** False when a parameter is missing: the total then under-estimates risk. */
  complete: boolean;
  /** A single parameter scored 3. */
  red: boolean;
  risk: News2Risk;
  label: string;
  response: string;
  /** Minimum monitoring interval: 720 (12-hourly), 240, 60 or 15 (continuous). */
  intervalMinutes: 15 | 60 | 240 | 720;
}

/** NEWS2 total, risk band, recommended response and minimum monitoring interval (RCP 2017). */
export function news2(o: NursingObservationInput): News2Result {
  const parts = news2Parts(o);
  const values = Object.values(parts) as Array<number | null>;
  const complete = values.every((value) => value !== null);
  const total = values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  const red = values.some((value) => value === 3);
  const risk: News2Risk = total >= 7 ? "high" : total >= 5 ? "medium" : red ? "low_medium" : "low";
  const intervalMinutes = total >= 7 ? 15 : total >= 5 || red ? 60 : total >= 1 ? 240 : 720;
  return { total, parts, complete, red, risk, ...NEWS2_RISK[risk], intervalMinutes };
}

/** When the next observations are due and whether they are overdue. */
export function obsDue(lastTakenAt: string | Date | null | undefined, intervalMinutes: number, now: Date = new Date()): { dueAt: string | null; overdue: boolean; minutesOverdue: number | null } {
  if (!lastTakenAt) return { dueAt: null, overdue: true, minutesOverdue: null };
  const last = lastTakenAt instanceof Date
    ? lastTakenAt
    : new Date(String(lastTakenAt).includes("T") ? String(lastTakenAt) : `${String(lastTakenAt).replace(" ", "T")}Z`);
  const dueAt = new Date(last.getTime() + intervalMinutes * 60_000);
  const diff = Math.round((now.getTime() - dueAt.getTime()) / 60_000);
  return { dueAt: dueAt.toISOString(), overdue: diff > 0, minutesOverdue: diff > 0 ? diff : 0 };
}

export interface ValidObservation {
  respiratoryRate: number | null;
  spo2: number | null;
  spo2Scale: 1 | 2;
  onOxygen: boolean | null;
  oxygenFlow: number | null;
  oxygenDevice: string | null;
  bpSystolic: number | null;
  bpDiastolic: number | null;
  pulseBpm: number | null;
  consciousness: Consciousness | null;
  temperatureC: number | null;
  painScore: number | null;
  bloodGlucose: number | null;
}

export type ObservationValidation =
  | { ok: true; value: ValidObservation; score: News2Result }
  | { ok: false; field: string; error: string };

/** Validates one set of observations and scores it. */
export function validateObservation(input: NursingObservationInput): ObservationValidation {
  const ranged: Partial<Record<RangedField, number | null>> = {};
  for (const [field, [min, max, label]] of Object.entries(OBSERVATION_RANGES) as Array<[RangedField, readonly [number, number, string]]>) {
    const raw = input[field];
    const value = num(raw);
    if (raw !== "" && raw !== null && raw !== undefined && value === null) return { ok: false, field, error: `${label} must be a number.` };
    if (value !== null && (value < min || value > max)) return { ok: false, field, error: `${label} must be between ${min} and ${max}.` };
    ranged[field] = value;
  }
  const systolic = ranged.bpSystolic ?? null;
  const diastolic = ranged.bpDiastolic ?? null;
  if (systolic !== null && diastolic !== null && diastolic >= systolic) return { ok: false, field: "bpDiastolic", error: "Diastolic must be lower than systolic." };
  if ((systolic === null) !== (diastolic === null)) return { ok: false, field: "bpDiastolic", error: "Record both systolic and diastolic, or neither." };
  if (input.consciousness && !CONSCIOUSNESS_LEVELS.some((level) => level.id === input.consciousness)) {
    return { ok: false, field: "consciousness", error: "Choose A, C, V, P or U." };
  }
  const onOxygen = input.onOxygen === "" || input.onOxygen === null || input.onOxygen === undefined ? null : isOnOxygen(input.onOxygen);
  const value: ValidObservation = {
    respiratoryRate: ranged.respiratoryRate ?? null,
    spo2: ranged.spo2 ?? null,
    spo2Scale: Number(input.spo2Scale) === 2 ? 2 : 1,
    onOxygen,
    oxygenFlow: onOxygen === false ? null : ranged.oxygenFlow ?? null,
    oxygenDevice: onOxygen === false ? null : String(input.oxygenDevice ?? "").trim().slice(0, 60) || null,
    bpSystolic: systolic,
    bpDiastolic: diastolic,
    pulseBpm: ranged.pulseBpm ?? null,
    consciousness: (input.consciousness || null) as Consciousness | null,
    temperatureC: ranged.temperatureC ?? null,
    painScore: ranged.painScore ?? null,
    bloodGlucose: ranged.bloodGlucose ?? null,
  };
  const recorded = (["respiratoryRate", "spo2", "bpSystolic", "pulseBpm", "temperatureC", "consciousness", "bloodGlucose", "painScore"] as const)
    .filter((field) => value[field] !== null);
  if (!recorded.length) return { ok: false, field: "respiratoryRate", error: "Record at least one observation." };
  return { ok: true, value, score: news2(value) };
}

// ---------------------------------------------------------------- fluid balance
/** Totals for fluid entries, excluding entries marked entered-in-error. */
export function fluidTotals(entries: ReadonlyArray<{ intakeMl?: number | string | null; outputMl?: number | string | null; status?: string | null }>): { intake: number; output: number; balance: number } {
  let intake = 0;
  let output = 0;
  for (const entry of entries) {
    if (entry.status === "entered-in-error") continue;
    intake += Number(entry.intakeMl ?? 0);
    output += Number(entry.outputMl ?? 0);
  }
  return { intake, output, balance: intake - output };
}

// ---------------------------------------------------------------- shifts and notes
export const NURSING_SHIFTS = [
  { id: "day", label: "Day (07:00–15:00)", start: 7 },
  { id: "evening", label: "Evening (15:00–23:00)", start: 15 },
  { id: "night", label: "Night (23:00–07:00)", start: 23 },
] as const;

export type NursingShift = (typeof NURSING_SHIFTS)[number]["id"];

/** Shift for a local hour (0–23). */
export function shiftFor(hour: number): NursingShift {
  if (hour >= 7 && hour < 15) return "day";
  if (hour >= 15 && hour < 23) return "evening";
  return "night";
}

export const NURSING_NOTE_TYPES = [
  { id: "progress", label: "Progress note" },
  { id: "assessment", label: "Nursing assessment" },
  { id: "procedure", label: "Procedure / intervention" },
  { id: "communication", label: "Communication with family / team" },
  { id: "incident", label: "Incident / fall / adverse event" },
  { id: "admission", label: "Admission note" },
  { id: "discharge", label: "Discharge note" },
] as const;

// ---------------------------------------------------------------- care plans
export const CARE_PLAN_PRIORITIES = ["high", "medium", "low"] as const;

export const CARE_PLAN_PROGRESS = [
  { id: "improving", label: "Improving" },
  { id: "unchanged", label: "No change" },
  { id: "deteriorating", label: "Deteriorating" },
  { id: "goal_met", label: "Goal met" },
] as const;

export type CarePlanProgress = (typeof CARE_PLAN_PROGRESS)[number]["id"];

/** Common nursing problems offered as starting points (free text allowed). */
export const CARE_PLAN_TEMPLATES = [
  { problem: "Risk of falls", goal: "Patient remains free from falls during admission.", interventions: "Falls risk assessment on admission and daily; bed at lowest height; call bell within reach; non-slip footwear; assist with mobilising." },
  { problem: "Risk of pressure injury", goal: "Skin remains intact.", interventions: "Skin assessment each shift; reposition 2–4 hourly; pressure-relieving mattress; keep skin clean and dry; nutrition review." },
  { problem: "Acute pain", goal: "Pain score 3/10 or less within 24 hours.", interventions: "Assess pain 4-hourly and after analgesia; give prescribed analgesia; non-drug comfort measures; escalate uncontrolled pain." },
  { problem: "Risk of infection (IV cannula / wound)", goal: "No signs of infection.", interventions: "Hand hygiene; inspect site each shift (VIP score); aseptic dressing changes; monitor temperature; remove devices when no longer needed." },
  { problem: "Impaired nutrition / hydration", goal: "Adequate intake; stable weight; balanced fluids.", interventions: "Fluid balance chart; weigh twice weekly; assist with meals; dietitian referral if intake poor." },
  { problem: "Hyperthermia / fever", goal: "Temperature returns to 36.1–38.0 °C.", interventions: "Temperature 4-hourly; antipyretics as prescribed; tepid sponging; encourage fluids; blood cultures if ordered." },
] as const;

/** The plan status a review leaves: goal met resolves the plan unless the reviewer chose otherwise. */
export function carePlanStatusAfterReview(progress: CarePlanProgress, requested?: "active" | "resolved" | "discontinued" | null): "active" | "resolved" | "discontinued" {
  if (requested) return requested;
  return progress === "goal_met" ? "resolved" : "active";
}

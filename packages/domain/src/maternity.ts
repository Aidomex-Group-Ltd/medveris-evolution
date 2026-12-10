/**
 * Maternity decision support ported from the HMS maternity rules: pregnancy dating (Naegele), the WHO
 * 2016 antenatal contact schedule, registration risk factors, ANC danger signs, the partograph alert
 * and action lines, newborn flags and the WHO postnatal schedule. Flags support the midwife or doctor;
 * they never decide. Thresholds are unchanged from HMS.
 */

const DAY = 86_400_000;
const num = (value: unknown): number | null => (value === "" || value === null || value === undefined || Number.isNaN(Number(value)) ? null : Number(value));
const text = (value: unknown, max = 2000) => String(value ?? "").trim().slice(0, max);
const isoDate = (value: Date | number) => new Date(value).toISOString().slice(0, 10);
const parseDate = (value: string | null | undefined) => (value ? new Date(`${String(value).slice(0, 10)}T00:00:00Z`) : null);

export interface MaternityFlag { level: "red" | "amber"; text: string }

// ---------------------------------------------------------------- dating

/** Estimated date of delivery from the first day of the last menstrual period (LMP + 280 days). */
export function eddFromLmp(lmp: string | null | undefined): string | null {
  const date = parseDate(lmp);
  if (!date || Number.isNaN(date.getTime())) return null;
  return isoDate(date.getTime() + 280 * DAY);
}

/** Gestational age on a date, from the EDD (works for LMP- and scan-dated pregnancies). */
export function gestationOn(edd: string | null | undefined, on: Date = new Date()): { weeks: number; days: number; totalDays: number; label: string } | null {
  const due = parseDate(edd);
  if (!due || Number.isNaN(due.getTime())) return null;
  const day = parseDate(isoDate(on))!;
  const totalDays = 280 - Math.round((due.getTime() - day.getTime()) / DAY);
  if (totalDays < 0) return null;
  const weeks = Math.floor(totalDays / 7);
  return { weeks, days: totalDays % 7, totalDays, label: `${weeks}+${totalDays % 7} weeks` };
}

export function trimester(weeks: number | null | undefined): 1 | 2 | 3 | null {
  if (weeks === null || weeks === undefined) return null;
  return weeks < 14 ? 1 : weeks < 28 ? 2 : 3;
}

/** WHO 2016: eight antenatal contacts. */
export const ANC_SCHEDULE: readonly number[] = Object.freeze([12, 20, 26, 30, 34, 36, 38, 40]);

/** The next scheduled contact (week) after the given gestation, or null after 40 weeks. */
export function nextContactWeek(weeks: number | null | undefined): number | null {
  if (weeks === null || weeks === undefined) return null;
  return ANC_SCHEDULE.find((week) => week > weeks) ?? null;
}

// ---------------------------------------------------------------- registration

export interface PregnancyRegister {
  para?: number | null;
  abortions?: number | null;
  previousCaesareans?: number | null;
  rhesus?: string | null;
  hivStatus?: string | null;
  syphilisStatus?: string | null;
  hbGdl?: number | null;
}

/** Risk factors from the pregnancy register (decision support; the midwife may add others). */
export function registrationRisks(register: PregnancyRegister, ageYears: number | null): string[] {
  const risks: string[] = [];
  if (ageYears !== null && ageYears < 18) risks.push("Adolescent pregnancy (under 18)");
  if (ageYears !== null && ageYears >= 35) risks.push("Maternal age 35 or older");
  if ((num(register.para) ?? 0) >= 5) risks.push("Grand multiparity (para 5 or more)");
  if ((num(register.previousCaesareans) ?? 0) >= 1) risks.push("Previous caesarean section");
  if (register.rhesus === "negative") risks.push("Rhesus negative");
  if (register.hivStatus === "positive") risks.push("HIV positive (PMTCT care)");
  if (register.syphilisStatus === "positive") risks.push("Syphilis positive (treat; partner notification)");
  const hb = num(register.hbGdl);
  if (hb !== null && hb < 11) risks.push(hb < 7 ? `Severe anaemia (Hb ${hb})` : `Anaemia (Hb ${hb})`);
  if ((num(register.abortions) ?? 0) >= 3) risks.push("Recurrent pregnancy loss");
  return risks;
}

/** Gravida/para consistency: para plus abortions cannot exceed previous pregnancies (gravida − 1). */
export function obstetricHistoryProblem(gravida: number | null | undefined, para: number | null | undefined, abortions: number | null | undefined): string | null {
  if (gravida === null || gravida === undefined) return null;
  if ((para ?? 0) + (abortions ?? 0) > gravida - 1) return "Para plus abortions cannot exceed previous pregnancies (gravida − 1).";
  return null;
}

// ---------------------------------------------------------------- antenatal contacts

export interface AncContact {
  bpSystolic?: number | null;
  bpDiastolic?: number | null;
  urineProtein?: string | null;
  fetalHeartRate?: number | null;
  hbGdl?: number | null;
  fundalHeightCm?: number | null;
  presentation?: string | null;
  fetalMovements?: string | null;
  dangerSigns?: string | null;
}

/** Danger signs at an antenatal contact. */
export function ancAlerts(visit: AncContact, gestationWeeks: number | null): MaternityFlag[] {
  const alerts: MaternityFlag[] = [];
  const systolic = num(visit.bpSystolic);
  const diastolic = num(visit.bpDiastolic);
  const proteinuria = Boolean(visit.urineProtein) && !["nil", "trace", "negative"].includes(String(visit.urineProtein));
  if ((systolic ?? 0) >= 160 || (diastolic ?? 0) >= 110) alerts.push({ level: "red", text: `Severe hypertension (${systolic}/${diastolic}): urgent review` });
  else if ((systolic ?? 0) >= 140 || (diastolic ?? 0) >= 90) alerts.push({ level: "amber", text: `Hypertension (${systolic}/${diastolic})${proteinuria ? " with proteinuria: assess for pre-eclampsia" : ""}` });
  const fhr = num(visit.fetalHeartRate);
  if (fhr !== null && (fhr < 110 || fhr > 160)) alerts.push({ level: "red", text: `Fetal heart rate ${fhr} bpm (normal 110–160)` });
  const hb = num(visit.hbGdl);
  if (hb !== null && hb < 11) alerts.push({ level: hb < 7 ? "red" : "amber", text: `Anaemia (Hb ${hb} g/dl)` });
  const fundal = num(visit.fundalHeightCm);
  if (fundal !== null && gestationWeeks !== null && gestationWeeks >= 24 && Math.abs(fundal - gestationWeeks) > 3) {
    alerts.push({ level: "amber", text: `Fundal height ${fundal} cm differs from gestation (${gestationWeeks} weeks) by more than 3 cm` });
  }
  if (gestationWeeks !== null && gestationWeeks >= 36 && visit.presentation && ["breech", "transverse", "oblique"].includes(visit.presentation)) {
    alerts.push({ level: "amber", text: `Malpresentation (${visit.presentation}) at ${gestationWeeks} weeks: plan delivery` });
  }
  if (visit.fetalMovements === "reduced") alerts.push({ level: "red", text: "Reduced fetal movements" });
  if (text(visit.dangerSigns)) alerts.push({ level: "red", text: `Danger signs reported: ${text(visit.dangerSigns, 200)}` });
  return alerts;
}

/** Episode risk after a contact: a red flag raises it to high; nothing lowers it automatically. */
export function raisedRiskLevel(current: string | null | undefined, flags: readonly MaternityFlag[]): string {
  const order = ["not-assessed", "low", "moderate", "high"];
  const now = order.includes(String(current)) ? String(current) : "not-assessed";
  const wanted = flags.some((flag) => flag.level === "red") ? "high" : flags.length ? "moderate" : now;
  return order.indexOf(wanted) > order.indexOf(now) ? wanted : now;
}

// ---------------------------------------------------------------- partograph

export const ACTIVE_PHASE_CM = 4;

export interface PartographEntry {
  observedAt: string;
  cervicalDilationCm?: number | string | null;
  fetalHeartRate?: number | string | null;
  liquor?: string | null;
  bpSystolic?: number | string | null;
  bpDiastolic?: number | string | null;
  temperatureC?: number | string | null;
  pulseBpm?: number | string | null;
  moulding?: string | null;
}

export type PartographStatus = "latent" | "on_track" | "alert" | "action";

/**
 * Plots each observation against the alert line (1 cm an hour from the first active-phase dilation,
 * 4 cm or more) and the action line (4 hours to its right), and flags maternal and fetal findings.
 */
export function partographStatus(entries: readonly PartographEntry[]): { status: PartographStatus; activeFrom: string | null; observations: Array<PartographEntry & { flags: MaternityFlag[] }> } {
  const ordered = [...entries].sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
  const dilation = (entry: PartographEntry) => num(entry.cervicalDilationCm);
  const start = ordered.find((entry) => (dilation(entry) ?? -1) >= ACTIVE_PHASE_CM);
  let status: PartographStatus = start ? "on_track" : "latent";
  const startTime = start ? Date.parse(start.observedAt) : null;
  const observations = ordered.map((entry) => {
    const flags: MaternityFlag[] = [];
    const time = Date.parse(entry.observedAt);
    const cm = dilation(entry);
    if (start && startTime !== null && cm !== null && time >= startTime) {
      const hours = (time - startTime) / 3_600_000;
      const alertExpected = Math.min(10, dilation(start)! + hours);
      const actionExpected = Math.min(10, dilation(start)! + Math.max(0, hours - 4));
      if (cm < 10 && cm < actionExpected) {
        flags.push({ level: "red", text: "Action line crossed: obstetric review now" });
        status = "action";
      } else if (cm < 10 && cm < alertExpected) {
        flags.push({ level: "amber", text: "Alert line crossed: slow progress" });
        if (status !== "action") status = "alert";
      }
    }
    const fhr = num(entry.fetalHeartRate);
    if (fhr !== null && (fhr < 110 || fhr > 160)) flags.push({ level: "red", text: `FHR ${fhr}` });
    if (entry.liquor === "M" || entry.liquor === "B") flags.push({ level: "amber", text: entry.liquor === "M" ? "Meconium-stained liquor" : "Blood-stained liquor" });
    const systolic = num(entry.bpSystolic);
    const diastolic = num(entry.bpDiastolic);
    if ((systolic ?? 0) >= 160 || (diastolic ?? 0) >= 110) flags.push({ level: "red", text: `BP ${systolic}/${diastolic}` });
    else if ((systolic ?? 0) >= 140 || (diastolic ?? 0) >= 90) flags.push({ level: "amber", text: `BP ${systolic}/${diastolic}` });
    const temperature = num(entry.temperatureC);
    if (temperature !== null && temperature >= 38) flags.push({ level: "amber", text: `Temperature ${temperature} °C` });
    const pulse = num(entry.pulseBpm);
    if (pulse !== null && pulse > 120) flags.push({ level: "amber", text: `Maternal pulse ${pulse}` });
    if (entry.moulding === "+++") flags.push({ level: "red", text: "Severe moulding (+++)" });
    return { ...entry, flags };
  });
  return { status, activeFrom: start?.observedAt ?? null, observations };
}

/** Reads a stored labour observation (maternal/fetal JSON, any of the known key spellings) as a partograph entry. */
export function partographEntryFromObservation(observedAt: string, maternal: Record<string, unknown>, fetal: Record<string, unknown>): PartographEntry {
  const pick = (source: Record<string, unknown>, ...keys: string[]) => {
    for (const key of keys) if (source[key] !== undefined && source[key] !== null && source[key] !== "") return source[key] as number | string;
    return null;
  };
  return {
    observedAt,
    cervicalDilationCm: pick(maternal, "cervicalDilationCm", "dilation", "cervixDilatationCm", "cervixCm"),
    fetalHeartRate: pick(fetal, "fetalHeartRate", "fhr", "heartRate"),
    liquor: pick(fetal, "liquor", "amnioticFluid") as string | null,
    bpSystolic: pick(maternal, "bpSystolic", "bloodPressureSystolic", "systolic"),
    bpDiastolic: pick(maternal, "bpDiastolic", "bloodPressureDiastolic", "diastolic"),
    temperatureC: pick(maternal, "temperatureC", "temperature"),
    pulseBpm: pick(maternal, "pulseBpm", "pulse"),
    moulding: pick(fetal, "moulding") as string | null,
  };
}

// ---------------------------------------------------------------- newborn

export function newbornFlags(baby: { birthWeightG?: number | null; apgar5?: number | null; outcome?: string | null }): MaternityFlag[] {
  const flags: MaternityFlag[] = [];
  const weight = num(baby.birthWeightG);
  if (weight !== null && weight < 1500) flags.push({ level: "red", text: `Very low birth weight (${weight} g)` });
  else if (weight !== null && weight < 2500) flags.push({ level: "amber", text: `Low birth weight (${weight} g)` });
  if (weight !== null && weight >= 4000) flags.push({ level: "amber", text: `Macrosomia (${weight} g)` });
  const apgar5 = num(baby.apgar5);
  if (apgar5 !== null && apgar5 < 7) flags.push({ level: apgar5 < 4 ? "red" : "amber", text: `Apgar at 5 minutes ${apgar5}` });
  if (baby.outcome && !["live", "live-birth", "alive"].includes(baby.outcome)) flags.push({ level: "red", text: "Stillbirth: perinatal death review" });
  return flags;
}

// ---------------------------------------------------------------- postnatal care

/** WHO: within 24 hours, day 3 (48–72 h), days 7–14 and 6 weeks. */
export const PNC_SCHEDULE = Object.freeze([
  { id: "within_24h", label: "Within 24 hours", fromHours: 0, dueHours: 24 },
  { id: "day_3", label: "Day 3", fromHours: 48, dueHours: 72 },
  { id: "day_7_14", label: "Days 7–14", fromHours: 7 * 24, dueHours: 14 * 24 },
  { id: "week_6", label: "6 weeks", fromHours: 42 * 24, dueHours: 49 * 24 },
] as const);

export type PncContact = (typeof PNC_SCHEDULE)[number]["id"];

/** Which postnatal contacts are done, due now, overdue or upcoming. */
export function pncStatus(deliveredAt: string | Date, contactsDone: readonly string[], now: Date = new Date()) {
  const born = new Date(deliveredAt).getTime();
  const done = new Set(contactsDone);
  const hours = (now.getTime() - born) / 3_600_000;
  return PNC_SCHEDULE.map((contact) => ({
    ...contact,
    done: done.has(contact.id),
    state: done.has(contact.id) ? "done" as const : hours > contact.dueHours ? "overdue" as const : hours >= contact.fromHours ? "due" as const : "upcoming" as const,
    dueAt: new Date(born + contact.dueHours * 3_600_000).toISOString(),
  }));
}

export interface PncVisit {
  bpSystolic?: number | null;
  bpDiastolic?: number | null;
  temperatureC?: number | null;
  lochia?: string | null;
  uterus?: string | null;
  mood?: string | null;
  babyTemperatureC?: number | null;
  babyFeeding?: string | null;
  cord?: string | null;
  jaundice?: string | null;
  dangerSigns?: string | null;
}

export function pncAlerts(visit: PncVisit): MaternityFlag[] {
  const alerts: MaternityFlag[] = [];
  const systolic = num(visit.bpSystolic);
  const diastolic = num(visit.bpDiastolic);
  if ((systolic ?? 0) >= 160 || (diastolic ?? 0) >= 110) alerts.push({ level: "red", text: `Severe hypertension (${systolic}/${diastolic})` });
  else if ((systolic ?? 0) >= 140 || (diastolic ?? 0) >= 90) alerts.push({ level: "amber", text: `Hypertension (${systolic}/${diastolic})` });
  const temperature = num(visit.temperatureC);
  if (temperature !== null && temperature >= 38) alerts.push({ level: "red", text: `Maternal fever ${temperature} °C (sepsis?)` });
  if (visit.lochia === "heavy") alerts.push({ level: "red", text: "Heavy bleeding (postpartum haemorrhage?)" });
  if (visit.lochia === "offensive") alerts.push({ level: "amber", text: "Offensive lochia (infection?)" });
  if (visit.uterus === "boggy") alerts.push({ level: "red", text: "Uterus not contracted" });
  if (visit.mood === "concern") alerts.push({ level: "amber", text: "Low mood / postnatal depression screen positive" });
  const babyTemperature = num(visit.babyTemperatureC);
  if (babyTemperature !== null && (babyTemperature < 36.5 || babyTemperature >= 37.5)) {
    alerts.push({ level: babyTemperature < 35.5 || babyTemperature >= 38 ? "red" : "amber", text: `Baby temperature ${babyTemperature} °C` });
  }
  if (visit.babyFeeding === "poor") alerts.push({ level: "red", text: "Baby not feeding well" });
  if (visit.cord === "infected") alerts.push({ level: "red", text: "Umbilical cord infection" });
  if (visit.jaundice === "yes") alerts.push({ level: "amber", text: "Neonatal jaundice" });
  if (text(visit.dangerSigns)) alerts.push({ level: "red", text: `Danger signs: ${text(visit.dangerSigns, 200)}` });
  return alerts;
}

/**
 * Allergy check for prescribing and dispensing, ported from the HMS clinical rules.
 * It matches a medicine against the patient's recorded allergies: the allergen named in the
 * medicine itself, or the medicine belonging to the allergen's drug class. It is a safety net,
 * not an interaction database: drug-drug interaction checking needs a licensed knowledge source.
 */
export const ALLERGY_CLASSES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  penicillin: ["penicillin", "amoxicillin", "ampicillin", "amoxiclav", "co-amoxiclav", "augmentin", "cloxacillin", "flucloxacillin", "benzylpenicillin", "benzathine", "phenoxymethylpenicillin", "piperacillin"],
  cephalosporin: ["cef", "ceph"],
  sulfonamide: ["sulfa", "sulpha", "sulfamethoxazole", "cotrimoxazole", "co-trimoxazole", "septrin", "bactrim", "sulfadoxine", "fansidar", "sulfasalazine"],
  nsaid: ["nsaid", "ibuprofen", "diclofenac", "aspirin", "naproxen", "indomethacin", "piroxicam", "meloxicam", "ketoprofen", "mefenamic"],
  macrolide: ["erythromycin", "azithromycin", "clarithromycin"],
  quinolone: ["ciprofloxacin", "levofloxacin", "ofloxacin", "norfloxacin", "moxifloxacin"],
  tetracycline: ["tetracycline", "doxycycline", "minocycline"],
  opioid: ["morphine", "codeine", "tramadol", "pethidine", "fentanyl", "oxycodone"],
  artemisinin: ["artemether", "artesunate", "artemisinin", "coartem", "lumefantrine", "dihydroartemisinin"],
  quinine: ["quinine"],
  metronidazole: ["metronidazole", "flagyl", "tinidazole"],
});

/** The minimum length of a documented reason to give a medicine despite a recorded allergy. */
export const ALLERGY_OVERRIDE_MIN_LENGTH = 10;

export interface AllergyConflict {
  allergy: string;
  reason: string;
  drugClass: string | null;
}

const NO_ALLERGY = /^(none|nil|nkda|no known( drug)? allergies?|n\/?a)$/;

function normalise(value: unknown): string {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9 -]/g, " ").replace(/\s+/g, " ").trim();
}

/** Recorded allergies (a list, JSON array text, or comma/semicolon text) as a clean list of names. */
export function parseAllergies(value: unknown): string[] {
  if (value === null || value === undefined || value === "") return [];
  let list: unknown = value;
  if (typeof value === "string") {
    try {
      list = JSON.parse(value);
    } catch {
      list = value.split(/[,;\n]/);
    }
  }
  return (Array.isArray(list) ? list : [list])
    .map((entry) => (entry && typeof entry === "object" ? (entry as { name?: unknown; substance?: unknown }).name ?? (entry as { substance?: unknown }).substance ?? "" : entry))
    .map(normalise)
    .filter((entry) => entry.length > 0 && !NO_ALLERGY.test(entry));
}

/** Allergies the medication conflicts with, each with a plain-language reason. */
export function allergyConflicts(allergies: unknown, medication: string): AllergyConflict[] {
  const medicine = normalise(medication);
  if (!medicine) return [];
  const conflicts: AllergyConflict[] = [];
  for (const allergy of parseAllergies(allergies)) {
    if (allergy.length >= 3 && (medicine.includes(allergy) || allergy.includes(medicine))) {
      conflicts.push({ allergy, reason: `Recorded allergy: ${allergy}`, drugClass: null });
      continue;
    }
    for (const [drugClass, members] of Object.entries(ALLERGY_CLASSES)) {
      const allergyInClass = allergy.includes(drugClass) || members.some((member) => allergy.includes(member));
      const drugInClass = members.some((member) => medicine.includes(member));
      if (allergyInClass && drugInClass) {
        conflicts.push({ allergy, reason: `${medication} is in the same class (${drugClass}) as the recorded allergy "${allergy}"`, drugClass });
        break;
      }
    }
  }
  return conflicts;
}

/** An allergy override needs a documented clinical reason; returns the problem, or null when valid. */
export function validateAllergyOverride(reason: unknown): string | null {
  return String(reason ?? "").trim().length >= ALLERGY_OVERRIDE_MIN_LENGTH
    ? null
    : `Document why this medicine is given despite the allergy (at least ${ALLERGY_OVERRIDE_MIN_LENGTH} characters).`;
}

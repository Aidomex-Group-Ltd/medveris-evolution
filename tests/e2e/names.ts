/**
 * Facility names for specs that register a new facility. Migration 161 derives the three-letter patient-number
 * prefix from the initials of the first three words and varies only the third letter on collision, so a fixed
 * name ("Synthetic MFA Clinic" -> SM?) exhausts its 26 slots after ~26 runs on one database. Two random leading
 * words spread runs over 676 starts. Same rule as tests/integration/support.ts; migration 161 is unchanged.
 */
export function uniqueFacilityName(label: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  const word = (a: number, b: number) => String.fromCharCode(65 + (a % 26)) + String.fromCharCode(97 + (b % 26));
  return `${word(bytes[0]!, bytes[1]!)} ${word(bytes[2]!, bytes[3]!)} ${label}`;
}

import { CLINICAL_REGISTER_DISPENSE_ROLES } from "@medveris/authz";
import type { Tx } from "@medveris/db";

export type ActivityNotificationKind = "patient-registered" | "medication-dispensed";

/** Roles whose patient registrations and dispenses are announced to facility oversight. */
export function isClinicalRegisterDispenseActor(roles: readonly string[]): boolean {
  return roles.some((role) => (CLINICAL_REGISTER_DISPENSE_ROLES as readonly string[]).includes(role));
}

/**
 * Notifies the facility's administrators and owner (and, for dispenses, its pharmacists) inside the
 * caller's transaction, so the notification commits or rolls back with the event it reports. The
 * database helper takes the tenant and actor from the session and refuses resources outside it.
 * Bodies carry no clinical detail beyond what the recipients may already read.
 */
export async function notifyActivity(tx: Tx, input: {
  kind: ActivityNotificationKind;
  resourceType: "Patient" | "Dispense";
  resourceId: string;
  title: string;
  body: string;
}): Promise<number> {
  const [row] = await tx`
    select app.enqueue_activity_notification(${input.kind}, ${input.resourceType}, ${input.resourceId}::uuid, ${input.title}, ${input.body}) as inserted
  `;
  return Number(row?.inserted ?? 0);
}

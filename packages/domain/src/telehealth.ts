/**
 * Video consultations on Jitsi (HMS parity). One unguessable room per session; the join link is
 * given to staff while the session is open, and to the session's own patient only inside the join
 * window. The display name and subject travel in the URL fragment, which the browser never sends
 * to the Jitsi server in the request line, and the pre-join page stays on so people can check
 * their camera and microphone first.
 */

export const SANDBOX_JITSI_BASE_URL = "https://meet.jit.si";
/** Patients may join from this long before the scheduled time… */
export const JOIN_OPENS_BEFORE_MS = 15 * 60_000;
/** …until this long after it, or at any time while the call is live. */
export const JOIN_CLOSES_AFTER_MS = 3 * 3_600_000;

/** Room name from at least 16 random bytes (128 bits), hex encoded. */
export function telehealthRoomName(bytes: Uint8Array): string {
  if (bytes.length < 16) throw new Error("A room name needs at least 16 random bytes");
  return `MedverisConsult${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

export function isTelehealthRoomName(value: string): boolean {
  return /^MedverisConsult[0-9a-f]{32,}$/.test(value);
}

/** Join link on the configured Jitsi server (an https origin). */
export function jitsiJoinUrl(baseUrl: string, roomName: string, options: { displayName?: string | null; subject?: string | null } = {}): string {
  const origin = new URL(baseUrl).origin;
  const fragment = [
    "config.prejoinPageEnabled=true",
    "config.disableDeepLinking=false",
    options.displayName ? `userInfo.displayName=${encodeURIComponent(JSON.stringify(options.displayName.slice(0, 80)))}` : null,
    options.subject ? `config.subject=${encodeURIComponent(JSON.stringify(options.subject.slice(0, 80)))}` : null,
  ].filter(Boolean).join("&");
  return `${origin}/${encodeURIComponent(roomName)}#${fragment}`;
}

export type TelehealthStatus = "scheduled" | "consented" | "in-progress" | "completed" | "failed" | "cancelled";
export type JoinDecision = { ok: true } | { ok: false; code: "consent_required" | "ended" | "too_early" | "too_late"; reason: string };

/** Whether a participant may join now. Staff are not bound by the window; patients are. */
export function telehealthMayJoin(scheduledAt: string | Date, status: string, as: "staff" | "patient", now: number = Date.now()): JoinDecision {
  if (["completed", "failed", "cancelled"].includes(status)) return { ok: false, code: "ended", reason: "This video consultation has ended." };
  if (status === "in-progress") return { ok: true };
  if (status !== "consented") return { ok: false, code: "consent_required", reason: "Patient consent is required before joining." };
  if (as === "staff") return { ok: true };
  const at = new Date(scheduledAt).getTime();
  if (!Number.isFinite(at)) return { ok: false, code: "too_early", reason: "The consultation has no time set." };
  if (now < at - JOIN_OPENS_BEFORE_MS) return { ok: false, code: "too_early", reason: "You can join from 15 minutes before your appointment." };
  if (now > at + JOIN_CLOSES_AFTER_MS) return { ok: false, code: "too_late", reason: "The time for this video consultation has passed." };
  return { ok: true };
}

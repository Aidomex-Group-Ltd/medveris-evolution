import { describe, expect, it } from "vitest";
import { isTelehealthRoomName, jitsiJoinUrl, telehealthMayJoin, telehealthMediaRole, telehealthRoomName } from "@medveris/domain";

describe("telehealth rooms and links", () => {
  it("names rooms from at least 128 random bits", () => {
    const room = telehealthRoomName(new Uint8Array(16).fill(171));
    expect(room).toBe(`MedverisConsult${"ab".repeat(16)}`);
    expect(isTelehealthRoomName(room)).toBe(true);
    expect(() => telehealthRoomName(new Uint8Array(8))).toThrow();
  });

  it("keeps the display name and subject in the fragment, on the configured origin", () => {
    const room = telehealthRoomName(new Uint8Array(16).fill(1));
    const url = jitsiJoinUrl("https://video.example.org/some/path", room, { displayName: 'Dr "A" Okello', subject: "Medveris consultation" });
    const [base, fragment] = url.split("#");
    expect(base).toBe(`https://video.example.org/${room}`);
    expect(fragment).toMatch(/config\.prejoinPageEnabled=true/);
    expect(decodeURIComponent(fragment!)).toContain('userInfo.displayName="Dr \\"A\\" Okello"');
  });
});

describe("join window", () => {
  const at = Date.parse("2026-12-05T10:00:00Z");
  const slot = "2026-12-05T10:00:00Z";

  it("lets patients join from 15 minutes before until 3 hours after, or while live", () => {
    expect(telehealthMayJoin(slot, "consented", "patient", at - 20 * 60_000)).toMatchObject({ ok: false, code: "too_early" });
    expect(telehealthMayJoin(slot, "consented", "patient", at - 10 * 60_000).ok).toBe(true);
    expect(telehealthMayJoin(slot, "consented", "patient", at + 4 * 3_600_000)).toMatchObject({ ok: false, code: "too_late" });
    expect(telehealthMayJoin(slot, "in-progress", "patient", at + 4 * 3_600_000).ok).toBe(true);
  });

  it("lets staff open the room early but never without consent or after it ends", () => {
    expect(telehealthMayJoin(slot, "consented", "staff", at - 24 * 3_600_000).ok).toBe(true);
    expect(telehealthMayJoin(slot, "scheduled", "staff", at)).toMatchObject({ ok: false, code: "consent_required" });
    expect(telehealthMayJoin(slot, "completed", "staff", at)).toMatchObject({ ok: false, code: "ended" });
    expect(telehealthMayJoin(slot, "cancelled", "patient", at)).toMatchObject({ ok: false, code: "ended" });
  });
});

describe("media role", () => {
  it("makes the assigned clinician and clinical staff moderators, everyone else a participant", () => {
    expect(telehealthMediaRole({ kind: "staff", isAssignedClinician: true, roles: [] })).toBe("moderator");
    expect(telehealthMediaRole({ kind: "staff", isAssignedClinician: false, roles: ["clinician"] })).toBe("moderator");
    expect(telehealthMediaRole({ kind: "staff", isAssignedClinician: false, roles: ["ward_manager", "nurse"] })).toBe("moderator");
    expect(telehealthMediaRole({ kind: "staff", isAssignedClinician: false, roles: ["ward_manager"] })).toBe("participant");
    expect(telehealthMediaRole({ kind: "patient" })).toBe("participant");
  });
});

import { describe, expect, it } from "vitest";
import { b64url, fromB64url } from "@medveris/auth";
import { jitsiJoinUrl, SANDBOX_JITSI_BASE_URL, telehealthRoomName } from "@medveris/domain";
import { loadConfig, type JitsiJwtConfig } from "../../apps/api/src/config.js";
import { integrationStatus } from "../../apps/api/src/integrations/registry.js";
import { JITSI_TOKEN_CLOCK_SKEW_SECONDS, JitsiTokenError, signJitsiToken, verifyJitsiToken } from "../../apps/api/src/integrations/jitsi-token.js";

const secret = "s".repeat(40);
const jwt: JitsiJwtConfig = { appId: "medveris", secret, audience: "jitsi", subject: "meet.jitsi", ttlSeconds: 600 };
const room = telehealthRoomName(new Uint8Array(16).fill(0xab));
const otherRoom = telehealthRoomName(new Uint8Array(16).fill(0xcd));
const now = 1_800_000_000;

async function rejected(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof JitsiTokenError) return error.code;
    throw error;
  }
  throw new Error("expected the token to be rejected");
}

function tamper(token: string, change: (claims: Record<string, any>) => void): string {
  const [header, payload, signature] = token.split(".");
  const claims = JSON.parse(new TextDecoder().decode(fromB64url(payload!)));
  change(claims);
  return `${header}.${b64url(new TextEncoder().encode(JSON.stringify(claims)))}.${signature}`;
}

describe("Jitsi room tokens", () => {
  it("binds a short-lived HS256 token to one room and the holder's role", async () => {
    const issued = await signJitsiToken(jwt, { room, role: "moderator", user: { id: "user-1", name: "Dr Okello" }, now });
    const [header] = issued.token.split(".");
    expect(JSON.parse(new TextDecoder().decode(fromB64url(header!)))).toEqual({ alg: "HS256", typ: "JWT" });
    const claims = await verifyJitsiToken(jwt, issued.token, { room, now });
    expect(claims).toMatchObject({ iss: "medveris", aud: "jitsi", sub: "meet.jitsi", room: room.toLowerCase(), iat: now, exp: now + 600 });
    expect(claims.context.user).toEqual({ id: "user-1", name: "Dr Okello", moderator: true, affiliation: "owner" });
    expect(claims.context.features).toEqual({ recording: false, livestreaming: false, transcription: false, "outbound-call": false });
    expect(issued.expiresAt.getTime()).toBe((now + 600) * 1000);
    expect(issued.moderator).toBe(true);
  });

  it("makes participants members, never moderators", async () => {
    const issued = await signJitsiToken(jwt, { room, role: "participant", user: { id: "patient-1" }, now });
    const claims = await verifyJitsiToken(jwt, issued.token, { room, now });
    expect(claims.context.user).toEqual({ id: "patient-1", moderator: false, affiliation: "member" });
  });

  it("gives every token its own id", async () => {
    const a = await signJitsiToken(jwt, { room, role: "participant", user: { id: "u" }, now });
    const b = await signJitsiToken(jwt, { room, role: "participant", user: { id: "u" }, now });
    expect(a.jti).not.toBe(b.jti);
  });

  it("refuses to sign for a room the API did not allocate, or with a weak secret", async () => {
    expect(await rejected(signJitsiToken(jwt, { room: "*", role: "moderator", user: { id: "u" } }))).toBe("invalid_room");
    expect(await rejected(signJitsiToken(jwt, { room: "AnyRoomIWant", role: "moderator", user: { id: "u" } }))).toBe("invalid_room");
    expect(await rejected(signJitsiToken({ ...jwt, secret: "short" }, { room, role: "moderator", user: { id: "u" } }))).toBe("weak_secret");
  });

  it("rejects another room, expiry, early use, a wrong issuer, audience or subject", async () => {
    const { token } = await signJitsiToken(jwt, { room, role: "moderator", user: { id: "u" }, now });
    expect(await rejected(verifyJitsiToken(jwt, token, { room: otherRoom, now }))).toBe("bad_room");
    expect(await rejected(verifyJitsiToken(jwt, token, { room, now: now + 600 + JITSI_TOKEN_CLOCK_SKEW_SECONDS + 1 }))).toBe("expired");
    expect((await verifyJitsiToken(jwt, token, { room, now: now + 600 })).exp).toBe(now + 600);
    expect(await rejected(verifyJitsiToken(jwt, token, { room, now: now - 2 * JITSI_TOKEN_CLOCK_SKEW_SECONDS - 1 }))).toBe("not_yet_valid");
    expect(await rejected(verifyJitsiToken({ ...jwt, appId: "other" }, token, { room, now }))).toBe("bad_issuer");
    expect(await rejected(verifyJitsiToken({ ...jwt, audience: "other" }, token, { room, now }))).toBe("bad_audience");
    expect(await rejected(verifyJitsiToken({ ...jwt, subject: "other.domain" }, token, { room, now }))).toBe("bad_subject");
  });

  it("rejects tampered claims, another secret, alg none and malformed tokens", async () => {
    const { token } = await signJitsiToken(jwt, { room, role: "participant", user: { id: "u" }, now });
    expect(await rejected(verifyJitsiToken(jwt, tamper(token, (claims) => { claims.context.user.moderator = true; }), { room, now }))).toBe("bad_signature");
    expect(await rejected(verifyJitsiToken(jwt, tamper(token, (claims) => { claims.room = "*"; }), { room, now }))).toBe("bad_signature");
    expect(await rejected(verifyJitsiToken({ ...jwt, secret: "t".repeat(40) }, token, { room, now }))).toBe("bad_signature");
    const [, payload] = token.split(".");
    const none = `${b64url(new TextEncoder().encode(JSON.stringify({ alg: "none", typ: "JWT" })))}.${payload}.x`;
    expect(await rejected(verifyJitsiToken(jwt, none, { room, now }))).toBe("bad_algorithm");
    expect(await rejected(verifyJitsiToken(jwt, `${token}.extra`, { room, now }))).toBe("malformed");
    expect(await rejected(verifyJitsiToken(jwt, "not-a-token", { room, now }))).toBe("malformed");
  });
});

describe("join links with tokens", () => {
  it("puts the token in the jwt query parameter and keeps the name in the fragment", () => {
    const url = new URL(jitsiJoinUrl("https://video.example.org", room, { displayName: "Dr A", jwt: "a.b.c" }));
    expect(url.origin + url.pathname).toBe(`https://video.example.org/${room}`);
    expect(url.searchParams.get("jwt")).toBe("a.b.c");
    expect(url.hash).toContain("config.prejoinPageEnabled=true");
  });

  it("never sends a token to the public meet.jit.si, and adds none without one", () => {
    expect(() => jitsiJoinUrl(SANDBOX_JITSI_BASE_URL, room, { jwt: "a.b.c" })).toThrow();
    expect(jitsiJoinUrl(SANDBOX_JITSI_BASE_URL, room)).toMatch(/^https:\/\/meet\.jit\.si\/MedverisConsult[0-9a-f]{32}#/);
  });
});

describe("Jitsi token configuration", () => {
  const base = { APP_ENV: "test", APP_ORIGIN: "http://localhost:5173", FEATURE_TELEMEDICINE: "true" };
  const live = { ...base, TELEMEDICINE_MODE: "live", JITSI_BASE_URL: "https://video.example.org" };

  it("reads the app id, secret, audience, subject and a clamped lifetime", () => {
    const config = loadConfig({ ...live, JITSI_APP_ID: "medveris", JITSI_APP_SECRET: secret, JITSI_JWT_TTL_SECONDS: "999999" });
    expect(config.telemedicine.jwt).toEqual({ appId: "medveris", secret, audience: "jitsi", subject: "*", ttlSeconds: 3600 });
    expect(loadConfig({ ...live, JITSI_APP_ID: "m", JITSI_APP_SECRET: secret, JITSI_JWT_TTL_SECONDS: "5" }).telemedicine.jwt!.ttlSeconds).toBe(60);
    expect(loadConfig({ ...live, JITSI_APP_ID: "m", JITSI_APP_SECRET: secret, JITSI_JWT_TTL_SECONDS: "" }).telemedicine.jwt!.ttlSeconds).toBe(600);
    expect(loadConfig({ ...live, JITSI_APP_ID: "m", JITSI_APP_SECRET: secret, JITSI_JWT_AUDIENCE: "aud", JITSI_JWT_SUBJECT: "meet.jitsi" }).telemedicine.jwt)
      .toMatchObject({ audience: "aud", subject: "meet.jitsi" });
  });

  it("keeps live mode unavailable until token signing is configured", () => {
    expect(integrationStatus(loadConfig(live), "telemedicine")).toMatchObject({ state: "misconfigured" });
    expect(integrationStatus(loadConfig({ ...live, JITSI_APP_ID: "m", JITSI_APP_SECRET: "too-short" }), "telemedicine").reason).toMatch(/shorter than 32/);
    expect(integrationStatus(loadConfig({ ...live, JITSI_APP_ID: "m", JITSI_APP_SECRET: secret }), "telemedicine").state).toBe("available");
  });

  it("never treats the public meet.jit.si as a live server", () => {
    const config = loadConfig({ ...live, JITSI_BASE_URL: SANDBOX_JITSI_BASE_URL, JITSI_APP_ID: "m", JITSI_APP_SECRET: secret });
    expect(integrationStatus(config, "telemedicine")).toMatchObject({ state: "misconfigured" });
  });

  it("leaves sandbox mode on the public server working without any token settings", () => {
    const config = loadConfig({ ...base, TELEMEDICINE_MODE: "sandbox" });
    expect(config.telemedicine.jwt).toBeNull();
    expect(integrationStatus(config, "telemedicine").state).toBe("sandbox");
  });
});

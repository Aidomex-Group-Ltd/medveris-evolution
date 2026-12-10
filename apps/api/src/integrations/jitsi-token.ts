/**
 * Server-signed Jitsi room tokens (HS256), for a self-hosted Jitsi server running Prosody's token
 * authentication (`authentication = "token"`, `allow_empty_token = false`; docker-jitsi-meet:
 * ENABLE_AUTH=1, AUTH_TYPE=jwt, JWT_ALLOW_EMPTY=0, ENABLE_GUESTS=0).
 *
 * Each token is bound to exactly one room (never "*"), lives for minutes, and carries the holder's
 * role: clinical staff are moderators (`affiliation: "owner"`), patients are plain participants.
 * Because the server refuses anyone without a valid token, and the API only signs tokens for rooms
 * it allocated to a session, nobody can create an arbitrary room on the Medveris Jitsi server.
 *
 * `verifyJitsiToken` mirrors the checks the Jitsi server makes (algorithm, signature, issuer,
 * audience, subject, room, validity window). It runs on the Workers runtime and in Node: WebCrypto only.
 */
import { b64url, fromB64url } from "@medveris/auth";
import { isTelehealthRoomName } from "@medveris/domain";
import type { JitsiJwtConfig } from "../config.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Tolerated clock difference between the API and the Jitsi server. */
export const JITSI_TOKEN_CLOCK_SKEW_SECONDS = 30;

export type JitsiRole = "moderator" | "participant";

export interface JitsiTokenRequest {
  room: string;
  role: JitsiRole;
  user: { id: string; name?: string | null };
  /** Seconds since the epoch; defaults to now. */
  now?: number;
}

export interface JitsiTokenClaims {
  iss: string;
  aud: string;
  sub: string;
  room: string;
  iat: number;
  nbf: number;
  exp: number;
  jti: string;
  context: {
    user: { id: string; name?: string; moderator: boolean; affiliation: "owner" | "member" };
    features: { recording: boolean; livestreaming: boolean; transcription: boolean; "outbound-call": boolean };
  };
}

export interface IssuedJitsiToken {
  token: string;
  jti: string;
  expiresAt: Date;
  moderator: boolean;
}

export class JitsiTokenError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "JitsiTokenError";
  }
}

async function hmacKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

function encodeJson(value: unknown): string {
  return b64url(encoder.encode(JSON.stringify(value)));
}

/** Signs a short-lived token for one room. Refuses anything that is not a Medveris-allocated room name. */
export async function signJitsiToken(config: JitsiJwtConfig, request: JitsiTokenRequest): Promise<IssuedJitsiToken> {
  if (!isTelehealthRoomName(request.room)) throw new JitsiTokenError("invalid_room", "Tokens are only issued for rooms allocated to a telehealth session");
  if (config.secret.length < 32) throw new JitsiTokenError("weak_secret", "The Jitsi signing secret is too short");
  const now = Math.floor(request.now ?? Date.now() / 1000);
  const moderator = request.role === "moderator";
  const jti = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const name = request.user.name?.trim().slice(0, 80);
  const claims: JitsiTokenClaims = {
    iss: config.appId,
    aud: config.audience,
    sub: config.subject,
    // Prosody lower-cases MUC room nodes, so the claim is lower-cased to match.
    room: request.room.toLowerCase(),
    iat: now,
    nbf: now - JITSI_TOKEN_CLOCK_SKEW_SECONDS,
    exp: now + config.ttlSeconds,
    jti,
    context: {
      user: { id: request.user.id, ...(name ? { name } : {}), moderator, affiliation: moderator ? "owner" : "member" },
      // Consultations are never recorded, streamed, transcribed or dialled out from the media server.
      features: { recording: false, livestreaming: false, transcription: false, "outbound-call": false },
    },
  };
  const signingInput = `${encodeJson({ alg: "HS256", typ: "JWT" })}.${encodeJson(claims)}`;
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(config.secret, "sign"), encoder.encode(signingInput)));
  return { token: `${signingInput}.${b64url(signature)}`, jti, expiresAt: new Date(claims.exp * 1000), moderator };
}

function decodeJson(part: string, what: string): Record<string, unknown> {
  try {
    const value = JSON.parse(decoder.decode(fromB64url(part)));
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new JitsiTokenError("malformed", `The token ${what} is not valid JSON`);
}

/**
 * Validates a token the way the Jitsi server does. Throws JitsiTokenError with a stable code on the
 * first failed check; returns the claims otherwise. `room` is the room being entered.
 */
export async function verifyJitsiToken(config: JitsiJwtConfig, token: string, expected: { room: string; now?: number }): Promise<JitsiTokenClaims> {
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) throw new JitsiTokenError("malformed", "The token is not a compact JWT");
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = decodeJson(headerPart, "header");
  // Only HS256: never "none", and never an algorithm chosen by the token.
  if (header.alg !== "HS256") throw new JitsiTokenError("bad_algorithm", "The token is not signed with HS256");
  let signature: Uint8Array;
  try {
    signature = fromB64url(signaturePart);
  } catch {
    throw new JitsiTokenError("malformed", "The token signature is not base64url");
  }
  const valid = await crypto.subtle.verify("HMAC", await hmacKey(config.secret, "verify"), signature as BufferSource, encoder.encode(`${headerPart}.${payloadPart}`));
  if (!valid) throw new JitsiTokenError("bad_signature", "The token signature does not match");
  const claims = decodeJson(payloadPart, "payload") as unknown as JitsiTokenClaims;
  const now = Math.floor(expected.now ?? Date.now() / 1000);
  if (claims.iss !== config.appId) throw new JitsiTokenError("bad_issuer", "The token was not issued by this application");
  if (claims.aud !== config.audience) throw new JitsiTokenError("bad_audience", "The token is not meant for this Jitsi server");
  if (config.subject !== "*" && claims.sub !== config.subject && claims.sub !== "*") throw new JitsiTokenError("bad_subject", "The token is for another Jitsi domain");
  if (typeof claims.exp !== "number" || now > claims.exp + JITSI_TOKEN_CLOCK_SKEW_SECONDS) throw new JitsiTokenError("expired", "The token has expired");
  if (typeof claims.nbf === "number" && now + JITSI_TOKEN_CLOCK_SKEW_SECONDS < claims.nbf) throw new JitsiTokenError("not_yet_valid", "The token is not valid yet");
  if (typeof claims.room !== "string" || claims.room === "*" || claims.room.toLowerCase() !== expected.room.toLowerCase()) {
    throw new JitsiTokenError("bad_room", "The token is not valid for this room");
  }
  return claims;
}

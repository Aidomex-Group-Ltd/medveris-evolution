/**
 * Checks a self-hosted Jitsi server's token enforcement with tokens signed by the API's own signer:
 * no token and a forged token are refused, a valid token enters only its own room, a patient who joins
 * first stays a member and the clinician becomes owner. Reads only the env file; prints no secrets.
 *
 *   npx tsx scripts/jitsi-probe.ts [~/.config/medveris/staging/jitsi.env]
 *
 * The env file holds JITSI_BASE_URL, JITSI_APP_ID and JITSI_APP_SECRET (see docs/operations/JITSI_SERVER_RUNBOOK.md).
 * XMPP_DOMAIN defaults to docker-jitsi-meet's meet.jitsi.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { signJitsiToken } from "../apps/api/src/integrations/jitsi-token.js";
import { telehealthRoomName } from "../packages/domain/src/telehealth.js";

const file = process.argv[2] ?? `${homedir()}/.config/medveris/staging/jitsi.env`;
const env = Object.fromEntries(readFileSync(file, "utf8").split("\n").filter((line) => /^[A-Z_]+=/.test(line)).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).trim()]));
const HOST = new URL(env.JITSI_BASE_URL ?? "").host;
const XMPP_DOMAIN = process.env.XMPP_DOMAIN ?? "meet.jitsi";
const MUC = `muc.${XMPP_DOMAIN}`;
const secret = env.JITSI_APP_SECRET ?? "";
if (secret.length < 32 || !env.JITSI_APP_ID) throw new Error(`${file} needs JITSI_BASE_URL, JITSI_APP_ID and JITSI_APP_SECRET`);
const config = { appId: env.JITSI_APP_ID, secret, audience: env.JITSI_JWT_AUDIENCE || "jitsi", subject: "*", ttlSeconds: 120 };

function open(token: string | null, room: string): Promise<WebSocket> {
  const q = new URLSearchParams({ room: room.toLowerCase(), ...(token ? { token } : {}) });
  const ws = new WebSocket(`wss://${HOST}/xmpp-websocket?${q}`, "xmpp");
  return new Promise((resolve, reject) => { ws.onopen = () => resolve(ws); ws.onerror = () => reject(new Error("websocket failed")); });
}

function exchange(ws: WebSocket, send: string, until: RegExp, ms = 8000): Promise<string> {
  return new Promise((resolve) => {
    let buffer = "";
    const timer = setTimeout(() => resolve(buffer || "<timeout/>"), ms);
    ws.onmessage = (event) => { buffer += String(event.data); if (until.test(buffer)) { clearTimeout(timer); resolve(buffer); } };
    ws.onclose = () => { clearTimeout(timer); resolve(buffer || "<closed/>"); };
    ws.send(send);
  });
}

const openStream = `<open xmlns="urn:ietf:params:xml:ns:xmpp-framing" to="${XMPP_DOMAIN}" version="1.0"/>`;

/** SASL ANONYMOUS with the token from the URL; then bind and, optionally, join a room. */
async function attempt(token: string | null, tokenRoom: string, joinRoom?: string): Promise<{ auth: string; join?: string }> {
  const ws = await open(token, tokenRoom);
  try {
    await exchange(ws, openStream, /<\/stream:features>|<features[\s\S]*<\/features>/);
    const sasl = await exchange(ws, `<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl" mechanism="ANONYMOUS"/>`, /<success|<failure[\s\S]*<\/failure>/);
    if (!/<success/.test(sasl)) return { auth: `refused (${/<failure[^>]*>\s*<([a-z-]+)/.exec(sasl)?.[1] ?? sasl.slice(0, 80)})` };
    await exchange(ws, openStream, /<\/stream:features>|<features[\s\S]*<\/features>/);
    const bind = await exchange(ws, `<iq type="set" id="b1" xmlns="jabber:client"><bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"/></iq>`, /id=['"]b1['"]/);
    if (!/<jid>/.test(bind)) return { auth: "accepted", join: "bind failed" };
    if (!joinRoom) return { auth: "accepted" };
    // As the Jitsi client does: ask the focus (Jicofo) to set up the conference before joining.
    const focus = await exchange(ws,
      `<iq type="set" id="c1" to="focus.${XMPP_DOMAIN}" xmlns="jabber:client"><conference xmlns="http://jitsi.org/protocol/focus" room="${joinRoom.toLowerCase()}@${MUC}" machine-uid="probe"/></iq>`,
      /id=['"]c1['"][\s\S]*?<\/iq>|id=['"]c1['"][^>]*\/>/, 15000);
    const focusResult = /type=['"]result['"]/.test(focus) ? "ready" : `refused (${/<error[^>]*>\s*<([a-z-]+)/.exec(focus)?.[1] ?? focus.slice(0, 80)})`;
    if (focusResult !== "ready") return { auth: "accepted", join: `focus ${focusResult}` };
    await new Promise((r) => setTimeout(r, 1500));
    const presence = await exchange(ws,
      `<presence xmlns="jabber:client" to="${joinRoom.toLowerCase()}@${MUC}/probe"><x xmlns="http://jabber.org/protocol/muc"/></presence>`,
      /<presence[^>]*type=['"]error['"][\s\S]*?<\/presence>|<status code=['"]110['"]/);
    const error = /type=['"]error['"][\s\S]*?<error[^>]*>\s*<([a-z-]+)/.exec(presence)?.[1];
    const self = /<presence[^>]*>(?:(?!<\/presence>)[\s\S])*code=['"]110['"][\s\S]*?<\/presence>/.exec(presence)?.[0] ?? presence;
    const affiliation = /<item[^>]*affiliation=['"]([a-z]+)['"]/.exec(self)?.[1];
    return { auth: "accepted", join: error ? `refused (${error})` : /code=['"]110['"]/.test(presence) ? `entered as ${affiliation ?? "?"}` : `unclear: ${presence.slice(0, 120)}` };
  } finally {
    ws.close();
  }
}

const room = telehealthRoomName(crypto.getRandomValues(new Uint8Array(16)));
const otherRoom = telehealthRoomName(crypto.getRandomValues(new Uint8Array(16)));
const good = (await signJitsiToken(config, { room, role: "moderator", user: { id: "probe-clinician", name: "Probe" } })).token;
const forged = (await signJitsiToken({ ...config, secret: "f".repeat(64) }, { room, role: "moderator", user: { id: "x" } })).token;

const roleRoom = telehealthRoomName(crypto.getRandomValues(new Uint8Array(16)));
const patient = (await signJitsiToken(config, { room: roleRoom, role: "participant", user: { id: "probe-patient" } })).token;
const clinician = (await signJitsiToken(config, { room: roleRoom, role: "moderator", user: { id: "probe-clinician-2" } })).token;
const results: Record<string, unknown> = {
  "patient joins first": await attempt(patient, roleRoom, roleRoom),
  "clinician joins": await attempt(clinician, roleRoom, roleRoom),
  "no token": await attempt(null, room),
  "forged token (wrong secret)": await attempt(forged, room),
  "valid token, its own room": await attempt(good, room, room),
  "valid token, another room": await attempt(good, otherRoom, otherRoom),
};
for (const [name, result] of Object.entries(results)) console.log(`${name.padEnd(30)} ${JSON.stringify(result)}`);

const expected = {
  "patient joins first": "entered as member", "clinician joins": "entered as owner",
  "no token": "refused", "forged token (wrong secret)": "refused",
  "valid token, its own room": "entered as owner", "valid token, another room": "refused",
};
const failures = Object.entries(expected).filter(([name, want]) => !JSON.stringify(results[name]).includes(want));
if (failures.length) {
  console.error(`FAILED: ${failures.map(([name]) => name).join(", ")}`);
  process.exitCode = 1;
}

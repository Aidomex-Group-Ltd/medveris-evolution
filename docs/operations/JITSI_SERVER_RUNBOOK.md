# Jitsi server for live telehealth (meet.medveris.online)

Live telehealth needs a self-hosted Jitsi server that admits only people holding a room token signed by
the Medveris API. Medveris has no such server yet. This runbook installs docker-jitsi-meet with
JWT authentication so that it matches the tokens from `apps/api/src/integrations/jitsi-token.ts`.

## Current state (installed 2026-12-11)

| Item | State |
|---|---|
| Host | Contabo VPS `medveris-contabo` (77.216.192.200, Ubuntu 26.04), shared with n8n, Ollama, Orthanc and HAPI FHIR |
| Jitsi | docker-jitsi-meet `stable-11509-2` in `/opt/medveris-telemedicine/docker-jitsi-meet`, compose project `medveris-jitsi` (web, prosody, jicofo, jvb; restart `unless-stopped`) |
| Server config | `.env` in that folder (root, mode 600); runtime state in `/opt/medveris-telemedicine/jitsi-meet-cfg` (owned by uid 1000, which the images run as) |
| Public entry | nginx site `meet.medveris.online`: HTTP→HTTPS redirect, TLS with the Let's Encrypt certificate (auto-renewed by `certbot.timer`), proxy to `127.0.0.1:8000`, WebSockets on `/xmpp-websocket` and `/colibri-ws/`, `Referrer-Policy: no-referrer`, access log off (the join URL carries the token) |
| Media | UDP 10000 open in ufw; the bridge advertises 77.216.192.200 |
| Backups | nginx files from before the change in `/opt/medveris-telemedicine/backups/` |
| `JITSI_APP_SECRET` | One signing secret shared by both Workers (`medveris-staging`, `medveris-production`) and the server's `JWT_APP_SECRET`: the server accepts a single secret (owner decision 2026-12-11, rotated that day). Local copies, mode 600: `~/.config/medveris/staging/jitsi.env` and `JITSI_APP_SECRET` in `~/.config/medveris/production/secrets.env` (the production deploy uploads it if the Worker lacks it) |
| Staging vars (`wrangler.jsonc`) | `JITSI_BASE_URL=https://meet.medveris.online`, `JITSI_APP_ID=medveris-staging`, `TELEMEDICINE_MODE=live`, `FEATURE_TELEMEDICINE=true` |
| Production vars (`wrangler.jsonc`) | `JITSI_BASE_URL=https://meet.medveris.online`, `JITSI_APP_ID=medveris-production`, `TELEMEDICINE_MODE=live`, `FEATURE_TELEMEDICINE=true` (on from 2026-12-11) |
| Issuers | Each environment signs with its own app id as the token issuer; the server accepts exactly `medveris-staging` and `medveris-production` |

Verified with `npx tsx scripts/jitsi-probe.ts`, which signs tokens with the API's own signer:

| Attempt | Result |
|---|---|
| No token | refused (`token required`) |
| Token signed with another secret | refused (`Invalid signature`) |
| Valid token, its own room | entered as owner |
| Valid token, any other room | refused (token room mismatch) |
| Patient token joins an empty room first | member (no moderator rights) |
| Clinician token joins | owner |

Prosody runs `restrict_room_creation = true`: only Jicofo creates rooms, and only for an authenticated token holder.
UDP media has not yet been tested with a real two-party call.

## Host requirements

- 4 vCPU and 8 GB RAM free for a handful of concurrent consultations. Ollama on the same VPS competes
  for memory, so check `free -h` first, or use a separate VPS.
- Inbound TCP 443 (web and signalling) and **UDP 10000** (media). Without UDP 10000 calls connect
  but carry no audio or video.
- A TLS certificate that covers `meet.medveris.online`.

## docker-jitsi-meet `.env`

Clone the stable release of `jitsi/docker-jitsi-meet`, run `./gen-passwords.sh`, then set the values
below. `JWT_APP_SECRET` must equal `JITSI_APP_SECRET` from the local `jitsi.env`. Copy it with
`scp` or a password manager, never through chat, tickets or the repository.

```
CONFIG=/opt/medveris-telemedicine/jitsi-meet-cfg
TZ=Africa/Kampala
PUBLIC_URL=https://meet.medveris.online
JVB_ADVERTISE_IPS=77.216.192.200
ENABLE_WELCOME_PAGE=0

# Only token holders may enter or create rooms.
ENABLE_AUTH=1
AUTH_TYPE=jwt
ENABLE_GUESTS=0
JWT_ALLOW_EMPTY=0
JWT_APP_ID=medveris-staging
JWT_APP_SECRET=<JITSI_APP_SECRET from jitsi.env>
JWT_ACCEPTED_ISSUERS=medveris-staging,medveris-production
JWT_ACCEPTED_AUDIENCES=jitsi

# Moderator rights come from the token (clinicians), not from whoever joins first (could be the patient).
XMPP_MUC_MODULES=token_affiliation
ENABLE_AUTO_OWNER=false

# Consultations are never recorded, streamed or transcribed (the tokens also switch these off).
ENABLE_RECORDING=0
ENABLE_LIVESTREAMING=0
ENABLE_TRANSCRIPTIONS=0

# Port 443 is already taken by the existing reverse proxy on this host: serve plain HTTP locally and
# let that proxy terminate TLS for meet.medveris.online.
# Bound to localhost: Docker-published ports bypass ufw.
DISABLE_HTTPS=1
ENABLE_HTTP_REDIRECT=0
ENABLE_LETSENCRYPT=0
HTTP_PORT=127.0.0.1:8000
HTTPS_PORT=127.0.0.1:8443
```

After `cp env.example .env && ./gen-passwords.sh`, create the folders under `CONFIG` and give them to
uid 1000 (`chown -R 1000:1000`, mode 700). Prosody refuses to start if `/var/lib/prosody` is not
writable by that user. Start the stack with `docker compose -p medveris-jitsi up -d`.

The reverse proxy must forward `meet.medveris.online` to `http://127.0.0.1:8000`, with WebSocket
upgrade on `/xmpp-websocket` and `/colibri-ws/`, and must serve a certificate that covers the name.

## Switch-on checklist (staging)

1. Done: Jitsi is served on `https://meet.medveris.online/` with a valid certificate.
2. Done: `npx tsx scripts/jitsi-probe.ts` passes. Rerun it after any server or secret change.
3. Turn on `FEATURE_TELEMEDICINE` (separate approval required): set `FEATURE_TELEMEDICINE` to `"true"`
   in `env.staging.vars` and add `JITSI_APP_SECRET` to `env.staging.secrets.required`. The staging
   gate refuses live telehealth until the secret is declared. Then deploy staging through the normal gate.
4. Schedule a consultation, record consent, and join as the clinician and then the patient. The
   clinician has moderator controls, the patient does not, and both land in the same room.
5. A join link reused after 10 minutes, or edited to point at another room, is refused by the server.

## Rotating the secret

Generate a new value with `openssl rand -hex 32`, and update `jitsi.env`, the server's
`JWT_APP_SECRET` and the Worker secret together (`wrangler secret put JITSI_APP_SECRET --env staging`),
then `docker compose -p medveris-jitsi up -d --force-recreate prosody` on the server and rerun the probe.
Tokens signed with the old secret stop working at once, so rotate between consultations. Both
environments share the secret, so also update `JITSI_APP_SECRET` in `~/.config/medveris/production/secrets.env`
and run `wrangler secret put JITSI_APP_SECRET --env production`.

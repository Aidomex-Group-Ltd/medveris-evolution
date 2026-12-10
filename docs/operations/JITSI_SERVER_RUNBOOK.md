# Jitsi server for live telehealth (meet.medveris.online)

Live telehealth needs a self-hosted Jitsi server that admits only people holding a room token signed by
the Medveris API. Medveris has no such server yet. This runbook installs docker-jitsi-meet with
JWT authentication so that it matches the tokens from `apps/api/src/integrations/jitsi-token.ts`.

## Current state (2026-12-10)

| Item | State |
|---|---|
| `JITSI_APP_SECRET` on Worker `medveris-staging` | Set with `wrangler secret put`: 64 hex characters from `openssl rand -hex 32` |
| Local copy of the staging values | `~/.config/medveris/staging/jitsi.env` (mode 600) on the release workstation: `JITSI_BASE_URL`, `JITSI_APP_ID`, `JITSI_APP_SECRET` |
| Staging vars (`wrangler.jsonc`) | `JITSI_BASE_URL=https://meet.medveris.online`, `JITSI_APP_ID=medveris-staging`, `TELEMEDICINE_MODE=live`, `FEATURE_TELEMEDICINE=false` |
| DNS `meet.medveris.online` | Resolves to 77.216.192.200 (Contabo VPS that also runs n8n and Ollama) |
| Jitsi on that host | **Not installed.** HTTPS for the name currently serves the n8n certificate and page |
| Production | Nothing configured; telehealth stays off |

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
PUBLIC_URL=https://meet.medveris.online
JVB_ADVERTISE_IPS=77.216.192.200

# Only token holders may enter or create rooms.
ENABLE_AUTH=1
AUTH_TYPE=jwt
ENABLE_GUESTS=0
JWT_ALLOW_EMPTY=0
JWT_APP_ID=medveris-staging
JWT_APP_SECRET=<JITSI_APP_SECRET from jitsi.env>
JWT_ACCEPTED_ISSUERS=medveris-staging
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
DISABLE_HTTPS=1
ENABLE_LETSENCRYPT=0
HTTP_PORT=8000
```

The reverse proxy must forward `meet.medveris.online` to `http://127.0.0.1:8000`, with WebSocket
upgrade on `/xmpp-websocket` and `/colibri-ws/`, and must serve a certificate that covers the name.

## Switch-on checklist (staging)

1. Install, then check that `https://meet.medveris.online/` serves Jitsi with a valid certificate.
2. Without a token, opening `https://meet.medveris.online/AnyRoom` must ask for authentication and
   must not open a room.
3. Turn on `FEATURE_TELEMEDICINE` (separate approval required): set `FEATURE_TELEMEDICINE` to `"true"`
   in `env.staging.vars` and add `JITSI_APP_SECRET` to `env.staging.secrets.required`. The staging
   gate refuses live telehealth until the secret is declared. Then deploy staging through the normal gate.
4. Schedule a consultation, record consent, and join as the clinician and then the patient. The
   clinician has moderator controls, the patient does not, and both land in the same room.
5. A join link reused after 10 minutes, or edited to point at another room, is refused by the server.

## Rotating the secret

Generate a new value with `openssl rand -hex 32`, and update `jitsi.env`, the server's
`JWT_APP_SECRET` and the Worker secret together (`wrangler secret put JITSI_APP_SECRET --env staging`).
Tokens signed with the old secret stop working at once, so rotate between consultations.
Production gets its own app id and secret, never the staging ones.

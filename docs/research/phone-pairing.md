# Easier phone pairing: design proposal

**Historical.** The web app it describes was removed (D124); the iPhone app lives in cadrePhone. The pairing, relay
and security reasoning still explains today's flow.

Proposal only, nothing built. 2026-12-18. Answers the owner's question: "How could we make a more easily configured solution for connecting the phone?"

## 1. What a user has to do today

Facts, with the file each one comes from.

- The daemon binds `127.0.0.1` only (`packages/daemon/src/core/config.ts`, `daemon.ts`). Nothing listens on the Wi-Fi interface.
- There is no discovery in the code: no mDNS, no Bonjour, no UDP.
- Remote access is a pluggable provider: Tailscale Serve or a Cloudflare named tunnel (`modules/remote/provider.ts`, `service.ts`). Both proxy public HTTPS to loopback.
- Pairing is an 8-digit one-time code (`modules/remote/devices.ts`): 5 minutes, single use, 5 wrong tries burn it. The desktop then compares three words with the phone (`pairing.confirm`).
- The QR carries only the install URL, never the code (`PairPanel.tsx`, `devices.ts`). The phone types the code inside the installed app.
- The phone keeps a device token in its own storage; the daemon keeps only its SHA-256 (`devices.json`, mode 0600).

### Steps, Tailscale route (the one the owner uses, D21)

1. Install Tailscale on the computer and sign in.
2. In the Tailscale admin console, turn on MagicDNS and HTTPS certificates. This publishes the machine and tailnet names in public certificate logs.
3. In the app: Settings, Remote access & devices, Tailscale, Turn on Tailscale. The first time, Tailscale may ask for Serve consent; on Linux it needs `sudo tailscale set --operator=$USER` once.
4. On the phone: install Tailscale, sign in to the same tailnet, connect.
5. On the computer: Pair a device. The panel starts the code.
6. The phone camera scans the QR. It opens `/install` in the browser.
7. Add to Home Screen. On iOS: Share, Add to Home Screen, leave "Open as Web App" on.
8. Open the installed app and type the 8 digits.
9. Both screens show three words. On the computer, click "Words match, pair".
10. On the phone, tap "Allow notifications".

### Steps, Cloudflare route

Needs a domain whose DNS is on Cloudflare, `cloudflared` installed, a browser sign-in, and an Access application in Zero Trust that allows one email. The app keeps the tunnel closed to the app until a request without sign-in is refused.

### Where it fails, and what is fiddly

- Same Wi-Fi does nothing. There is no LAN path.
- With remote access off, the QR points at `http://127.0.0.1:<port>/install`, which a phone cannot open. The panel only shows a warning chip.
- Three apps and two accounts come before the QR: Tailscale on the computer, the admin console, Tailscale on the phone.
- The code is typed by hand. Closing the panel cancels it.
- The phone needs Tailscale connected every time. The offline page lists that as a cause.
- The code dies after 5 minutes, or after 5 wrong tries. The word check has 3 minutes.
- Tailscale failure modes: not installed, stopped, signed out, HTTPS certificates off, port 443 already served.
- Push needs a public HTTPS origin and the installed app. An iOS browser tab cannot subscribe.
- Renaming the machine or switching provider changes the origin: install, pair and subscribe again.
- Cloudflare Access sessions expire (24 h by default) and the phone signs in again.
- Node keys expire after 180 days by default.

## 2. Options

| Option | User setup | Off-LAN | Security | Infra we run | Fit with code |
|---|---|---|---|---|---|
| A. QR with URL + one-time secret | scan once | only with a tunnel | same as typing; keep TTL and single use | none | small |
| B. LAN discovery (mDNS) | none on the same Wi-Fi | no | weak: plaintext HTTP on a shared network | none | large: LAN bind, TLS, origin policy |
| C. Tailscale, detected and guided | install on both devices, admin console once | yes | strong: tailnet plus device token | none | already there, polish only |
| D. Cloudflare quick tunnel | install `cloudflared`, no domain | yes | weak: internet-facing, device token only, URL changes every start | none | medium: new provider branch |
| E. Relay we host, end-to-end encrypted | scan once | yes | strong if keys come from the pairing secret | a small server, TLS, abuse handling | medium: new provider plus transport change |
| F. Native wrapper (Capacitor) | install from the store | yes | same as PWA | store accounts, signing | medium, later |

### Notes

**A. One QR that pairs.** Today the QR carries no code, because the iOS camera opens the link in the browser and the installed app has separate storage. A pairing QR therefore needs one of: a camera scan inside the installed app, or a link that opens the installed app. The first is a small UI addition. The second is unverified on iOS. The secret can be longer than 8 digits once nobody types it.

**B. LAN discovery.** It only helps on the same Wi-Fi, and it breaks on guest networks and client isolation. Worse, it means binding the daemon to a LAN interface, which the code deliberately does not do, and plain HTTP gives no service worker and no push. Useful as a secondary mode only if we accept a LAN bind with TLS. Not recommended as the main path.

**C. Tailscale, guided.** The provider already exists and is solid. The friction is outside our code: the admin console, HTTPS certificates, and the phone app. We can guide it, not remove it.

**D. Cloudflare quick tunnels.** No domain and no login, but the URL changes on every start, so the phone would have to pair again each time. That is worse than today for a persistent pairing. Rejected.

**E. Relay we host.** The desktop dials out to a relay over a WebSocket; the phone connects to the same relay; the relay forwards bytes it cannot read. The pairing secret exchanged through the QR derives the session keys, so the relay never sees them. This gives a stable HTTPS hostname, so the PWA and push work, with nothing installed on either device. Cost: we host and operate a service, which D17 currently rules out ("we host no server"). A Cloudflare Worker with Durable Objects is the cheapest form: no server to patch, TLS included, a stable `*.workers.dev` name.

**F. Native wrapper.** Unlocks in-app QR scanning for certain, links that open the app, native push with approve and deny buttons, and a background connection. Costs an Apple developer account, store review and a second release track. The same UI bundle is reused.

## 3. Recommendation

Two stages, then an optional third.

### Stage 1: one guided card plus in-app scan (quick win)

No new infrastructure and no decision changes. Everything fits the current code.

1. A single "Connect your phone" card that runs the whole path in order: check Tailscale, link the download if missing, check HTTPS certificates and link the DNS settings if off, turn on Serve, then show the QR. Today these live in three places (Settings, Remote setup, Pair).
2. Put the phone-side step next to the QR, as a checkable line: "Tailscale installed on the phone and connected to the same network".
3. Add a "Scan the code" button to the phone's pair page, using the camera inside the installed app. The desktop shows a second QR that carries a longer one-time secret. Manual typing stays as the fallback.
4. Keep the word check. It is what catches a QR photographed by someone else, or the wrong computer.
5. Clearer failures: say which side is wrong (computer, tunnel, phone) on the offline page and in the card.

What stage 1 does not fix: the phone still needs Tailscale, and the admin console is still visited once.

### Stage 2: a relay, so nothing is installed on either side

A `relay` provider behind the existing `RemoteProvider` interface, backed by a Worker with Durable Objects (or a small Node service if we prefer to own it). The desktop opens an outbound WebSocket to the relay and keeps it up while the app is open (D14 unchanged). The QR carries the relay address and the one-time secret; the secret derives the end-to-end keys. The relay must never serve the phone's app code: code it serves could read the scanned secret and defeat the encryption. So the phone app comes from a channel the relay cannot change (the native app, or a PWA shell installed from the desktop's own origin and pinned), and only the encrypted WebSocket goes through the relay.

This needs an owner decision, because it reverses "we host no server" (D17): a new decision entry, a cost line, and an abuse policy.

### Stage 3 (optional): native wrapper

Only if stage 2 works and the owner wants approve and deny from the lock screen and reliable background push.

## 4. Screens

### Desktop: "Connect your phone" card (replaces the pair panel's step list)

- Title: Connect your phone. One line: "Works while Cadre is open on this computer."
- Left: a checklist that ticks itself.
  - Tailscale on this computer: found, version. If missing: a Download button.
  - Signed in and connected. If not: "Open Tailscale and connect".
  - HTTPS certificates. If off: an "Open Tailscale DNS settings" button and one sentence about public certificate logs.
  - Remote access: Starting, then On, with the `https://…ts.net` address.
  - On your phone: "Install Tailscale, sign in to the same network, connect." A tick box the user sets.
- Right: the QR, with a caption "Scan with the phone camera, then Add to Home Screen". Below it the 8-digit code and a countdown, for typing.
- After the phone installs: a second QR, "Scan this inside the app", carrying the one-time secret. Or the same QR plus a Scan button on the phone.
- When the phone has sent a valid secret: three words, the device name, and two buttons, "Words match, pair" and "They don't match".
- Done: "iPhone is paired. Revoke it any time in Settings, Remote access & devices."
- Errors appear in the checklist next to the step that failed, with one action each.

### Phone: first run

- Not installed, opened from the QR: the install page as today, with the four iOS steps.
- Installed, not paired: "Pair this phone". Primary button "Scan the code" (camera). Secondary: the 8-digit field, as today. A line: "The computer shows the code in Connect your phone."
- Waiting: "Check your computer" with the three words and the computer's name.
- Paired: "Paired with <computer>" and "Allow notifications" (from a tap), then the sessions list.
- Offline: as today, plus which side is down when the daemon can tell.

## 5. What changes

Stage 1:

- `packages/shared/src/domain/system.ts`: `PairingCode` gains `pairUrl` (a URL carrying the one-time secret, for the in-app scan).
- `packages/shared/src/methods/remote.ts`: `pairing.start` returns it. No new RPC.
- `packages/shared/src/protocol.ts`: `ClientHello.pairing` accepts `secret` as an alternative to `code`.
- `packages/daemon/src/modules/remote/devices.ts`: `start()` mints the longer secret and `pairUrl`; `pair()` accepts either; same TTL, single use and burn rules.
- `packages/daemon/src/server/ws.ts`: passes the secret through; nothing else.
- `packages/daemon/src/modules/remote/index.ts`: `installBase` unchanged; no new route needed, since a fragment never reaches the server.
- `packages/ui/src/features/remote/PairPanel.tsx`: the guided card and the second QR.
- `packages/ui/src/features/remote/RemoteSetup.tsx`, `RemoteSettings.tsx`, `logic.ts`: entry into the card; the checklist rules move to `logic.ts` and get tests.
- `packages/ui/src/features/remote/QrCode.tsx`: unchanged.
- `packages/ui/src/domains/remote/data.ts`: hooks for the checklist.
- The phone screens (in the removed web app at the time; now cadrePhone): Scan button and secret pairing.
- `packages/ui/src/api/client.ts`: `pair()` takes a secret or a code.
- `docs/DECISIONS.md`: append a decision; do not edit D17.

Stage 2:

- `packages/daemon/src/modules/remote/relay.ts` (new) plus `provider.ts`, `service.ts`, `index.ts`: the relay provider and its status.
- `packages/daemon/src/server/auth.ts`: origin and host allow-list for the relay origin; all phones share one peer address, so the limiter keys on the pairing secret and the device id.
- `packages/ui/src/api/client.ts`: the socket URL is no longer always `location.host`.
- Relay service: a separate repository or `apps/relay`, with its own deploy.

Stage 3: `apps/phone` (Capacitor), native push replacing `push.ts`.

## 6. Security model

**Pairing secret.**
- Today: 8 digits (about 26 bits), 5 minutes, single use, 5 wrong tries burn it, plus the per-peer and global hello limiters.
- Stage 1: the scanned secret can be 128 bits, since nobody types it. Keep 5 minutes, single use, burn on failure, and the word check.
- The secret never goes in the install URL or `start_url`, only in the scan QR shown while the panel is open.

**Device tokens.** Unchanged: 256 bits, shown once, stored hashed on the computer, one per device. `devices.revoke` deletes the hash, closes live sockets with 4410 and drops the push subscription. The phone can unpair itself.

**What an attacker on the network can do.**
- On the tailnet, or on the internet in front of the tunnel: load the app shell and `/api/health`, and try pairing codes. They cannot open `/ws` as a device without a token, and the desktop token is refused from anything but loopback.
- With a relay: on the WebSocket it sees connection metadata and ciphertext; keys derived from the pairing secret keep it from reading that traffic or pairing a device of its own. That covers the WebSocket only: anything fetched over plain HTTP through the relay (today chat images load from signed `session.imageUrl` URLs) would be readable, so attachments must move onto the encrypted channel or get their own application-layer encryption before a relay ships. The app code itself must not come from the relay (see stage 2). It can still drop or delay connections, so the phone must treat the relay as untrusted.
- With a LAN bind (option B, not recommended): anyone on the Wi-Fi gets the same reach over plain HTTP, including a readable pairing code in transit.

**What the word check is for.** It proves a human at the computer agrees with the phone in front of them. Keep it in both stages.

## 7. Test before building

1. Camera inside an installed iOS Home Screen app: does `getUserMedia` work in standalone mode, and is `BarcodeDetector` available? The existing research file marks this untested.
2. Can a scanned link open the installed app on iOS, instead of the browser? If yes, one QR is enough.
3. A relay spike: a Worker with one Durable Object forwarding two WebSockets, with a key derived from a pairing secret. Measure latency and reconnection behaviour through sleep and network changes.
4. Cost of the relay at the owner's own usage, and what abuse handling it needs.

## Sources

- Code in this checkout: `packages/daemon/src/modules/remote/`, `packages/daemon/src/server/`, `packages/shared/src/methods/remote.ts`, `packages/shared/src/protocol.ts`, `packages/ui/src/features/remote/`, `packages/ui/src/api/client.ts`.
- `docs/ARCHITECTURE.md` sections 4.1 and 4.7.
- `docs/DECISIONS.md`: D1, D2, D6, D7, D14, D17, D21, D27, D47, D63, D78, D105.
- `docs/research/phone-push-tailscale.md` for the iOS and Tailscale caveats.

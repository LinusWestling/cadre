# Web Push to an iOS Home Screen PWA over Tailscale

**Historical.** The web app and web push were removed (D124); the iPhone app uses native push (`docs/ARCHITECTURE.md`
§4.7). Kept for the Tailscale and Cloudflare caveats, which still apply to remote access.

Checked 2026-12-08 (D6, D7, D11, D14, D17, D21, D27). Desk research only; nothing was run on a device. Source URLs are defined at the bottom of the file.

## Answer

**Yes, it should work, and it is free for personal use.** No official Apple or Tailscale page found says "Web Push works on `*.ts.net`" (**UNVERIFIED** officially). It follows from the requirements: a Home Screen web app, the W3C APIs and a server that can reach `*.push.apple.com` ([WK-push], [Apple]), plus a public Let's Encrypt certificate for the `ts.net` name ([TS-https]). Apple lists no domain registration or developer membership ([Apple]). One third-party report (2026-10-08) has it working on an iPad over `tailscale serve` ([report]). Run the device test below.

## iOS caveats

**Install and permission**
- Needs iOS/iPadOS 16.4+ and the app added to the Home Screen; a Safari tab cannot subscribe ([WK-push]).
- Ship a manifest with `display: standalone`, plus `id`, name and icons ([WK-push]). iOS 26+ opens any added site as a web app by default, but the user can switch "Open as Web App" off ([WK-26]); onboarding should say to leave it on.
- The permission request must come directly from a tap; call `subscribe()` in that handler, with `userVisibleOnly: true` ([Apple], [WK-decl]).
- Permissions and badge are then managed per web app in Settings > Notifications ([WK-push]).

**Delivery versus opening**
- Delivery goes through Apple Push Notification service ([WK-decl]), so it does not need the tailnet (inference). **Opening** the app to load data or answer does need Tailscale connected, since the `ts.net` service is tailnet-only ([TS-serve]).
- Tailscale's iOS app keeps the VPN up while enabled; VPN On Demand rules can customise this. `*.ts.net` hostname matching works only with the interface rule set to "Do Nothing", and iOS allows one On Demand VPN at a time ([TS-vod]).
- If the phone is offline, Apple stores a limited number of messages for at most 30 days, per `TTL` ([Apple]).

**Server side (daemon)**
- Outbound HTTPS to `*.push.apple.com` only; nothing inbound ([Apple]). With the app closed (D14) nothing is sent (inference).
- VAPID: `sub` must be a URL or `mailto:`, `aud` the push service origin, `exp` at most 1 day ahead; do not refresh the JWT more than once an hour ([Apple]). Use a real address or public `https:` URL, no spaces or `<>` ([forum]); `localhost`/`.local` values are reported rejected (**UNVERIFIED**).
- Payload limit 4 KB; `TTL` required; `Urgency` and `Topic` supported; repeated sends can get 429; delete subscriptions on 410 ([Apple]).
- Payloads are end-to-end encrypted ([RFC8291]), but show on the Lock Screen and a paired Watch ([WK-push]). Do not put secrets or full commands in them (recommendation).
- Per install, generate its own VAPID key pair (recommendation, D13). A changed key breaks existing subscriptions (`VapidPkHashMismatch`, [Apple]).

**Silent push and Declarative Web Push**
- No silent push: a service worker that fails to show a notification loses permission/subscription ([Apple], [WK-decl]). So a stale approval cannot be silently withdrawn (inference); use a short `TTL` and `Topic`.
- **Use Declarative Web Push** (iOS 18.4+): JSON with `"web_push": 8030` and `notification.title` + `navigate` (URL opened on tap). Works without a service worker, has no silent-push penalty, can set `app_badge`, and older browsers can handle the same JSON in a service worker ([WK-decl], [Push-spec]).

**Approve/deny from the notification: no**
- iOS Safari supports neither `actions` nor `NotificationEvent.action` ([BCD]). The user taps, the app opens, then approves. This needs the tailnet (D6, D7).

**Subscription lifetime**
- The spec defines `pushsubscriptionchange` ([Push-spec]), but iOS Safari does not support it ([BCD]). On every launch call `getSubscription()`, re-subscribe if missing (needs a tap if permission is gone) and send it to the daemon.
- A service-worker-based subscription dies if the registration is removed; one made via `window.pushManager` survives ([WK-decl]). Home Screen apps are exempt from the 7-day storage cap ([ITP]).

**QR pairing and storage (affects D2/D17 pairing design)**
- The Home Screen app has cookies and storage separate from Safari ([WWDC23]). The Camera app opens a link in the browser, not the installed app (**UNVERIFIED**, no official statement found). Cookie copying at install is documented for Mac only ([WWDC23]); do not rely on it on iOS.
- So: QR opens an "Add to Home Screen" page; **pair inside the installed app**, with a typed one-time code or an in-app camera scan (camera in standalone mode: test it). Keep tokens out of the install URL and `start_url`.
- Each installation is a separate app with its own storage ([web.dev]), so a re-install means pairing again.

**Focus, EU, Lockdown Mode**
- Web app notifications obey Focus, synced across devices by manifest `id` + name ([WK-push]). A Focus can therefore hide approval requests.
- EU/DMA: Apple announced removal, then reversed it in iOS 17.4 and kept Home Screen web apps ([DMA-2024], archived; the current page no longer mentions it).
- Lockdown Mode blocks "certain complex web technologies" and allows per-site/app exclusions ([Lockdown]). Whether Web Push or the service worker is affected is **UNVERIFIED**.

## Tailscale caveats

- Admin console: enable MagicDNS and HTTPS Certificates ([TS-https]). `tailscale serve` can prompt a consent page for this ([TS-serve]).
- **Machine and tailnet DNS names are published in Certificate Transparency logs** ([TS-https]). Show this in onboarding.
- Use `serve`, not `cert`: it provisions HTTPS and proxies to `127.0.0.1` ([TS-servecli]). With `cert` files you renew the 90-day certificate yourself ([TS-https]); automatic renewal under `serve` is inferred from the same page. Re-requesting often can hit Let's Encrypt limits ([TS-https]).
- Foreground `serve` ends with its process; `--bg` survives reboots ([TS-servecli]). For D14, run it in the foreground as a child of the daemon (recommendation). Do not use Funnel (public) ([TS-serve]).
- macOS: the CLI is inside the app, `/Applications/Tailscale.app/Contents/MacOS/Tailscale` ([TS-cli]). App Store and Standalone builds can serve ports but not files ([TS-servecli]), which is enough. Tailscale recommends Standalone ([TS-mac]).
- Linux: a non-root user needs `sudo tailscale set --operator=$USER` to manage serve ports ([TS-cli]). Windows: serving files needs an Administrator console; ports are not stated to ([TS-serve]), **UNVERIFIED**, test.
- Node keys expire after 180 days by default; desktop or phone then needs re-login ([TS-key]).
- The push origin is the hostname + port. Renaming the machine changes the name ([TS-https]) and so the origin ([SOP]): re-install, re-pair, re-subscribe. The same applies when switching provider (D21, Tailscale to code.fitzapapps.com).
- Optional second check: serve adds `Tailscale-User-Login` headers; trust them only with the daemon bound to localhost ([TS-serve]).
- D11: give the dev-server preview a different origin (e.g. another serve port) from the PWA, or its scripts run with the app's storage and pairing token ([SOP], recommendation). Applies to Cloudflare too (use another hostname).

## Cloudflare Tunnel + Access route (brief)

- Push itself is the same and unaffected: the daemon sends directly to Apple (inference). The tunnel is outbound-only ([CF-tunnel]).
- Access does interfere with fetches. The manifest link needs `crossorigin="use-credentials"` when it sits behind auth ([MDN-manifest]; see also [CF-cors] on credentialed requests).
- Sessions default to 24 h, maximum one month ([CF-session]). After expiry, API calls hit a login redirect; send `X-Requested-With: XMLHttpRequest` to get a 401 and then do a top-level reload ([CF-session]). Service worker script updates cannot follow redirects ([SW-spec]).
- Do not let the service worker intercept `/cdn-cgi/*` (field report, [grappa]). Login completing inside the iOS standalone window is **UNVERIFIED** ([WWDC23] says third-party OAuth stays in the app by heuristics).

## Android (brief)

- Chrome supports action buttons, so approve/deny from the notification is possible there, and `pushsubscriptionchange` from Chrome 138 ([BCD]).
- Install is not listed as a push requirement ([BCD]). Tailscale VPN On Demand is iOS/macOS only ([TS-vod]).

## Cost

| Item | Cost |
|---|---|
| Web Push via Apple, VAPID | Free, no developer program ([Apple]) |
| Tailscale Personal | $0: up to 6 users, unlimited user devices, **non-commercial only** ([TS-price]) |
| Tailscale for work/commercial use | Paid: Standard $8, Premium $18 per user/month ([TS-price]) |
| Cloudflare Zero Trust | Free under 50 users ([CF-price]); needs a domain on Cloudflare (D2), and domains cost money |

A custom-domain sign-up used personally can still pick the free plan ([TS-price]). Product docs must not promise "free" to people using it for work (D13, D17).

## Device test checklist (real iPhone, current iOS)

1. `serve` URL loads in Safari with a valid certificate; Add to Home Screen; launches standalone.
2. Tap "Enable notifications", allow; daemon gets a `web.push.apple.com` endpoint; send returns 201.
3. App closed, **Tailscale off, on cellular**: declarative push arrives.
4. Tap it with Tailscale off, then on, then with On Demand: note what the user sees; confirm `navigate` lands on the right screen.
5. Pairing: QR to Safari to install to in-app pairing; in-app camera scan.
6. Reboot phone and desktop; wait over a day; push still arrives, subscription unchanged.
7. Focus on; Lockdown Mode on.
8. Quit desktop app: serve is gone, offline screen is understandable.

<!-- Sources -->

[Apple]: https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers
[WK-push]: https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/
[WK-decl]: https://webkit.org/blog/16535/meet-declarative-web-push/
[WK-26]: https://webkit.org/blog/17333/webkit-features-in-safari-26-0/
[WWDC23]: https://developer.apple.com/videos/play/wwdc2023/10120/
[ITP]: https://webkit.org/tracking-prevention/
[BCD]: https://github.com/mdn/browser-compat-data (v8.1.12, 2026-12-03)
[Push-spec]: https://www.w3.org/TR/push-api/
[SW-spec]: https://www.w3.org/TR/service-workers/
[RFC8291]: https://www.rfc-editor.org/rfc/rfc8291
[SOP]: https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Same-origin_policy
[web.dev]: https://web.dev/learn/pwa/installation
[forum]: https://developer.apple.com/forums/thread/725473
[report]: https://github.com/nesquena/hermes-webui/pull/8101
[DMA-2024]: https://web.archive.org/web/20240315000000/https://developer.apple.com/support/dma-and-apps-in-the-eu/
[Lockdown]: https://support.apple.com/en-us/105120
[TS-https]: https://tailscale.com/docs/how-to/set-up-https-certificates
[TS-serve]: https://tailscale.com/docs/features/tailscale-serve
[TS-servecli]: https://tailscale.com/kb/1242/tailscale-serve
[TS-cli]: https://tailscale.com/docs/reference/tailscale-cli
[TS-mac]: https://tailscale.com/docs/concepts/macos-variants
[TS-vod]: https://tailscale.com/docs/features/client/ios-vpn-on-demand
[TS-key]: https://tailscale.com/docs/features/access-control/key-expiry
[TS-price]: https://tailscale.com/pricing
[CF-tunnel]: https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/
[CF-cors]: https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/cors/
[CF-session]: https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/
[CF-price]: https://www.cloudflare.com/plans/sase-zero-trust.md
[MDN-manifest]: https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest
[grappa]: https://github.com/vjt/grappa-irc/issues/2530

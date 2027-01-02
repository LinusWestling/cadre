# Electron desktop shell

Thin Electron wrapper: start the daemon, load its UI in a sandboxed window, expose the small preload bridge, and stop
everything on quit or update. Product behavior belongs in `packages/daemon` and `packages/ui`.

## Entry points

| Entry | Purpose |
|---|---|
| `src/main.ts` | Composition root: single instance, legacy-data migration, token, daemon, window, menu, updater and quit wiring. |
| `src/preload.cts` | CommonJS sandboxed preload exposing `window.desktopBridge`; its contract is `DesktopBridge` in `packages/shared/src/domain/desktop.ts`. |
| `electron-builder.config.mjs` | Packaging/update-feed configuration generated from shared app constants and `scripts/package/builder-config.mjs`. |
| `package.json` | Declares the built Electron main entry; `npm start` launches the built shell. |

## Main-process files

| File | Owns / key exports |
|---|---|
| `src/daemon.ts` | The one daemon utility process: `startDaemon`, env, whether it may keep the account on disk (installed app only), `requestDaemonShutdown`, `stopDaemon`. |
| `src/preview.ts`, `src/previewPage.ts`, `src/previewFeedback.ts` | `dev_preview` on the visible dev-server iframe. The main process checks the frame against daemon-approved proxy origins and captures its viewport. The child page receives only individual selector steps. Navigation status and temporary target markers live in the parent. Markers are removed before the action is checked again or the viewport is captured. |
| `src/crashIpc.ts` | Crash report messages from the window, accepted only from the app's own page; `registerCrashIpc`. |
| `src/supervisor.ts` | Ready handshake, restart after a crash (same port, at most 3 in 10 minutes) and the exit line in `daemon.log`; `DaemonSupervisor`. |
| `src/window.ts` | The one `BrowserWindow`, navigation/context menus, renderer readiness, `createWindow`, `send`, `showWindow`, `setOverlayColors`. |
| `src/windowRecovery.ts` | Whether to load the UI again after its process ended (at most 3 times in a minute); `createWindowRecovery`. |
| `src/chrome.ts` | Pure window chrome per platform: `windowChrome` (macOS hidden-inset title bar; Windows/Linux no title bar, native buttons as an overlay on the UI's top bar), `parseOverlayColors` for the renderer's colours. |
| `src/navigation.ts` | `isSameOrigin` for the window navigation policy, `isHttps` for what may open in the browser. |
| `src/forward.ts` | `bringForward`: the window to the front when something arrives that the person waits for elsewhere. Kept back by the system, its icon asks once. |
| `src/ipc.ts` | Main side of every `desktop:*` channel; `registerIpc` connects the preload bridge to native operations. |
| `src/appearance.ts` | Per-user appearance storage in Electron's `userData` directory. |
| `src/menu.ts` | Native application menu; `installMenu` sends settings/update/quit actions. Not drawn on Windows/Linux (no title bar): installed there for its accelerators only. |
| `src/quit.ts` | Quit confirmation state and renderer/native fallback prompts; `requestQuit`, `confirmQuit`, `quitNow`. |
| `src/shutdown.ts` | Bounded child-process shutdown handshake; `shutdownProcess`. |
| `src/updater.ts` | Update support/feed policy, polling and `electron-updater` events; `createUpdater`. |
| `src/storeUpdate.ts`, `store/Program.cs` | Microsoft Store checks and user-requested installation via Windows.Services.Store. |
| `src/install.ts` | Ordered update installation/recovery and macOS Squirrel staging; `createInstaller`, `squirrelStage`. |
| `src/updateReplay.ts` | Prevents a replayed update state from overtaking a live event; `createUpdateReplayGate`. |
| `src/connectVault.ts` | Seals and opens the daemon’s Connect record (account and phone keys) and its account session with Electron safeStorage over private utility IPC. Each kind has its own prefix inside the seal, so one never opens as the other. Refuses when the system has no protected storage (some Linux desktops). |
| `src/keepAwake.ts` | The idle-sleep blocker while remote access is on or a Connect phone is paired; `createKeepAwake`. |
| `src/loginItem.ts` | Opens the installed app at login while remote access is on (D78); `createOpenAtLogin`. |
| `src/legacyData.ts` | One-time pre-rename user-data directory adoption; `adoptLegacyData`. |
| `src/preload.cts` | Minimal renderer bridge: app/folder/file actions, appearance, update and menu subscriptions, confirmed quit. |
| `src/main.ts` | Only place that composes the modules above; no feature implementation. |

Tests are colocated as `src/*.test.ts` for lifecycle, navigation, migration, appearance, updates and window chrome.

The UI's top bar is the title bar on every platform (`packages/ui/src/design/app.css`: drag region, room for the
traffic lights or the overlay buttons). The UI sends the overlay's colours for its theme through
`desktopBridge.setTitleBarOverlay` (`packages/ui/src/state/windowControls.ts`).

## Appearance

Electron loads `<userData>/appearance.json` before opening the window. The cached value is available synchronously
through `desktopBridge.readAppearance()` on every renderer load, regardless of the daemon port. Missing, unreadable
or invalid files return `null`. Before creating the window, Electron applies the saved theme to native chrome.
For a profile with no saved appearance, a durable default keeps fresh installations dark and retains **System**
for profiles with settings or a daemon log from a previous launch (D143).

The UI validates its appearance schema and calls `desktopBridge.saveAppearance(json)` when the user applies
changes. Electron accepts JSON objects up to 4 KiB in UTF-8. Saves run in order and atomically replace the file.
A failed save rejects and leaves the last successful value available to new renderers.

## Other files

| Path | Purpose |
|---|---|
| `resources/icon.png` | Packaged application icon. Edit `scripts/alloy.svg` and run `npx electron scripts/make-icons.mjs` to regenerate the app icons and window favicon. |
| `resources/icon-beta.png` | The beta's icon: the same logo with a badge, from the same script. |
| `tsconfig.json` | Main/preload TypeScript build configuration. |
| `.gitignore` | Excludes local build output. |

UI changes to update/quit behavior usually touch `packages/ui/src/shell/Prompts.tsx` and `packages/ui/src/state/update.ts`
as well as this shell. Daemon lifecycle changes belong in `packages/daemon/src/main.ts` plus `src/daemon.ts` here.

Run the offline browser test from the repository root with `npm run build -w @aieditor/desktop && npx electron scripts/test-dev-preview.mjs`. It uses a hidden window and two local fixture origins.

## Updates

The launch, six-hour, throttled focus/wake and manual checks continue with a ready update. A newer full build
downloads in the background. The ready version and its notes stay on offer until the replacement finishes,
unless the updater invalidates the old installer. GitHub's full changelog collects the release notes in its
feed between the installed and offered versions. A generic feed supplies its own notes.

Restart checks the feed for up to five seconds and gives a newer download up to two minutes before requesting
cancellation. Installation waits for the transfer to settle and uses the ready build if its file and cache
pointer are still valid. Electron-updater can clear the pending cache on failure or cancellation. In that case
Cadre keeps running and can retry the update. On macOS, Squirrel stages the selected zip before daemon
shutdown. If native staging times out, Cadre waits for its outstanding result before replacing the zip.
Ordinary quit never installs an update.

**Two channels (D140).** A version `X.Y.Z-beta.N` packages **Cadre Beta**: `releaseName`/`releaseId` in
`packages/shared/src/app.ts` and `scripts/package/builder-config.mjs` derive its name, id, data folder, icon and
feed from the version, so it installs beside the official app. Cadre reads GitHub's latest release, which is never
a pre-release. Cadre Beta reads `beta*.yml` in the fixed release `beta-feed`, which `release.yml` and
`scripts/package/beta-feed.mjs` point at the newest beta and nothing else. Both on one computer cannot share
Tailscale's port 443: turn remote access on in one of them.

## Crash reports

The Electron main process owns the choice in `crash-reports` under its app data folder and reads it before
starting the daemon. The first-run Sharing step shows the saved crash choice or starts with the switch on.
It saves on Next. The prompt for existing users still saves on Continue. Settings → Privacy can change the
choice. The analytics switch saves a separate preference through the daemon settings store. Opt-out takes effect at once,
including cancellation of in-flight requests. Nothing is queued on disk, retried or flushed on quit.

Main sends the allowlisted error envelopes directly to Sentry. The renderer and daemon forward bounded
local error data only while allowed. The one sender deduplicates and caps reports at 12 per app launch.
It includes the beta or official channel, the release, OS version, CPU architecture, process and known
app locations. Unrecognized functions, error text and paths are dropped. Terminated renderer and daemon
processes can report a reason and code. Native crashes of main itself cannot run the sender.

The release workflow injects the repository variable `CADRE_SENTRY_DSN` for official and beta tags. Enable
**Prevent Storing of IP Addresses** in the project’s Security & Privacy settings before shipping. The envelope
also disables IP inference and does not include stable account, device or installation identifiers.
The receiving server still sees the network connection’s source IP, which may be a proxy or VPN address.
No DSN is read from the installed app’s environment.

For readable stacks, optionally create an organization auth token with the `org:ci` scope and put it in the
GitHub Actions secret `SENTRY_AUTH_TOKEN`. Tagged builds then upload the main, daemon and renderer source maps
to the EU project under the app release. The maps stay out of packages. Absence of the secret skips the upload.

## Release signing

Test the **release** workflow on a **branch** to keep the installers as artifacts. A v-prefixed
tag publishes a release, even on a manual run. Partial signing credentials fail the build.
Set the repository variable `REQUIRE_MACOS_SIGNING=true` or `REQUIRE_WINDOWS_SIGNING=true`
after verifying that platform. `REQUIRE_SIGNING=true` requires both direct downloads to be signed.
Linux and the separate Microsoft Store workflow need none of these credentials.

### Apple

Use a [Developer ID Application certificate](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/)
with its private key. Export just that identity from Keychain Access to a password-protected
PKCS#12 outside the checkout. Configure these GitHub Actions secrets in the release repository.
Never commit certificates or put passwords in shell history.

- `MAC_CSC_LINK` holds the base64 PKCS#12. Pipe it with `base64 < /path/to/identity.p12 | tr -d '\n' | gh secret set MAC_CSC_LINK`.
- `MAC_CSC_KEY_PASSWORD` holds the export password.
- `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` authorize notarization.

The release job verifies the notarized app in the actual update ZIP, then submits the separately
signed DMG to Apple and staples its ticket. Both must pass Gatekeeper for the expected team.
Signed releases use only the ZIP in the update feed because stapling changes the DMG bytes.

### Windows

For direct downloads, supply an exportable Authenticode certificate as `WIN_CSC_LINK` (base64
PKCS#12) and `WIN_CSC_KEY_PASSWORD`. Hardware-backed keys require a separate signing service.

For [Microsoft Store distribution](https://learn.microsoft.com/en-us/windows/apps/publish/store-readiness-checklist),
reserve the app in Partner Center and copy the title and Product identity values into GitHub Actions **variables**.

| Partner Center | Repository variable |
| --- | --- |
| Reserved app name | `CADRE_WIN_STORE_DISPLAY_NAME` |
| Package/Identity/Name | `CADRE_WIN_STORE_IDENTITY_NAME` |
| Package/Identity/Publisher | `CADRE_WIN_STORE_PUBLISHER` |
| Package/Properties/PublisherDisplayName | `CADRE_WIN_STORE_PUBLISHER_DISPLAY_NAME` |

The AppX build uses the .NET SDK (8+) to compile a .NET Framework 4.8 helper. It runs under
the installed package identity and associates Store prompts with the desktop window. Automatic
updates remain managed by Windows. The in-app Update button checks Store availability again
before requesting download and installation. The Store controls consent and restart. Store builds
never read a GitHub update feed. Submit each Store version separately.

Verify with two versions in a private Store flight. Start on the older one, check for updates,
cancel the Windows dialog, then try again and accept. Confirm the new version after relaunch.
A locally sideloaded package cannot verify Store entitlement or rollout.

Pull requests check the manifest against the configured identity, using test values for missing settings.
Run **Windows Store package** on a vX.Y.Z tag containing that workflow. Download the artifact,
extract its .appx and submit it in Partner Center for certification. The workflow never publishes.
Microsoft signs the Store package. This does not sign the standalone GitHub installer.

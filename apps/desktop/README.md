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
| `src/daemon.ts` | The one daemon utility process: `startDaemon`, env, `requestDaemonShutdown`, `stopDaemon`. |
| `src/preview.ts`, `src/previewPage.ts`, `src/previewFeedback.ts` | `dev_preview` on the visible dev-server iframe. The main process checks the frame against daemon-approved proxy origins and captures its viewport. The child page receives only individual selector steps. Navigation status and temporary target markers live in the parent. Markers are removed before the action is checked again or the viewport is captured. |
| `src/supervisor.ts` | Ready handshake, restart after a crash (same port, at most 3 in 10 minutes) and the exit line in `daemon.log`; `DaemonSupervisor`. |
| `src/window.ts` | The one `BrowserWindow`, navigation/context menus, renderer readiness, `createWindow`, `send`, `showWindow`, `setOverlayColors`. |
| `src/chrome.ts` | Pure window chrome per platform: `windowChrome` (macOS hidden-inset title bar; Windows/Linux no title bar, native buttons as an overlay on the UI's top bar), `parseOverlayColors` for the renderer's colours. |
| `src/navigation.ts` | `isSameOrigin` for the window navigation policy. |
| `src/ipc.ts` | Main side of every `desktop:*` channel; `registerIpc` connects the preload bridge to native operations. |
| `src/appearance.ts` | Per-user appearance storage in Electron's `userData` directory. |
| `src/menu.ts` | Native application menu; `installMenu` sends settings/update/quit actions. Not drawn on Windows/Linux (no title bar): installed there for its accelerators only. |
| `src/quit.ts` | Quit confirmation state and renderer/native fallback prompts; `requestQuit`, `confirmQuit`, `quitNow`. |
| `src/shutdown.ts` | Bounded child-process shutdown handshake; `shutdownProcess`. |
| `src/updater.ts` | Update support/feed policy, polling and `electron-updater` events; `createUpdater`. |
| `src/install.ts` | Ordered update installation/recovery and macOS Squirrel staging; `createInstaller`, `squirrelStage`. |
| `src/updateReplay.ts` | Prevents a replayed update state from overtaking a live event; `createUpdateReplayGate`. |
| `src/connectVault.ts` | Development only. Seal and open the daemon’s Connect account and pairing records with Electron safeStorage over private utility IPC. Requires protected storage. |
| `src/keepAwake.ts` | The remote-access idle-sleep blocker; `createKeepAwake`. |
| `src/loginItem.ts` | Opens the installed app at login while remote access is on (D78); `createOpenAtLogin`. |
| `src/legacyData.ts` | One-time pre-rename user-data directory adoption; `adoptLegacyData`. |
| `src/preload.cts` | Minimal renderer bridge: app/folder/file actions, appearance, update and menu subscriptions, confirmed quit. |
| `src/main.ts` | Only place that composes the modules above; no feature implementation. |

Tests are colocated as `src/*.test.ts` for lifecycle, navigation, migration, appearance, updates and window chrome.

The UI's top bar is the title bar on every platform (`packages/ui/src/design/app.css`: drag region, room for the
traffic lights or the overlay buttons). The UI sends the overlay's colours for its theme through
`desktopBridge.setTitleBarOverlay` (`packages/ui/src/state/windowControls.ts`).

## Private Connect beta

After approval for live activation, set `CADRE_CONNECT_PRIVATE_BETA=1` when starting unpackaged Electron. This flag
is off by default. The operator supplies a one-use desktop code in Electron’s user-data directory at
`connect-beta-inbox/desktop-invite`. On macOS and Linux, use a directory owned by the current user with mode `0700`
and a regular file owned by the current user with mode `0600`. The daemon checks the vault and unlinks the file
before attempting redemption. Keep the invite out of shell arguments, environment variables, the renderer and
backups. Windows invite-file provisioning needs an ACL-aware implementation.

The operator can omit the file on subsequent launches. Electron safeStorage protects the account session and
pairing key. A consumed code receives one attempt. A failed redemption requires a fresh code. Pairing is confirmed
in the existing Connect settings by comparing words with the phone. For local verification, use the mocked account
and Electron port tests linked from the daemon module guide.

## Appearance

Electron loads `<userData>/appearance.json` before opening the window. The cached value is available synchronously
through `desktopBridge.readAppearance()` on every renderer load, regardless of the daemon port. Missing, unreadable
or invalid files return `null`.

The UI validates its appearance schema and calls `desktopBridge.saveAppearance(json)` when the user applies
changes. Electron accepts JSON objects up to 4 KiB in UTF-8. Saves run in order and atomically replace the file.
A failed save rejects and leaves the last successful value available to new renderers.

## Other files

| Path | Purpose |
|---|---|
| `resources/icon.png` | Packaged application icon. Drawn, with the phone and browser icons, by `npx electron scripts/make-icons.mjs`: change the logo there. |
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

Pull requests check the manifest against the configured identity, using test values for missing settings.
Run **Windows Store package** on a vX.Y.Z tag containing that workflow. Download the artifact,
extract its .appx and submit it in Partner Center for certification. The workflow never publishes.
Microsoft signs the Store package. This does not sign the standalone GitHub installer.

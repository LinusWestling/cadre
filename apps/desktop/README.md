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
| `src/daemon.ts` | The one daemon utility process: `startDaemon`, ready handshake, env, `requestDaemonShutdown`, `stopDaemon`. |
| `src/window.ts` | The one `BrowserWindow`, navigation/context menus, renderer readiness, `createWindow`, `send`, `showWindow`. |
| `src/navigation.ts` | `isSameOrigin` for the window navigation policy. |
| `src/ipc.ts` | Main side of every `desktop:*` channel; `registerIpc` connects the preload bridge to native operations. |
| `src/menu.ts` | Native application menu; `installMenu` sends settings/update/quit actions. |
| `src/quit.ts` | Quit confirmation state and renderer/native fallback prompts; `requestQuit`, `confirmQuit`, `quitNow`. |
| `src/shutdown.ts` | Bounded child-process shutdown handshake; `shutdownProcess`. |
| `src/updater.ts` | Update support/feed policy, polling and `electron-updater` events; `createUpdater`. |
| `src/install.ts` | Ordered update installation/recovery and macOS Squirrel staging; `createInstaller`, `squirrelStage`. |
| `src/updateReplay.ts` | Prevents a replayed update state from overtaking a live event; `createUpdateReplayGate`. |
| `src/keepAwake.ts` | The remote-access idle-sleep blocker; `createKeepAwake`. |
| `src/legacyData.ts` | One-time pre-rename user-data directory adoption; `adoptLegacyData`. |
| `src/preload.cts` | Minimal renderer bridge: app/folder/file actions, update and menu subscriptions, confirmed quit. |
| `src/main.ts` | Only place that composes the modules above; no feature implementation. |

Tests are colocated as `src/*.test.ts` for the pure lifecycle, navigation, migration and update logic.

## Other files

| Path | Purpose |
|---|---|
| `resources/icon.png` | Packaged application icon source. |
| `tsconfig.json` | Main/preload TypeScript build configuration. |
| `.gitignore` | Excludes local build output. |

UI changes to update/quit behavior usually touch `packages/ui/src/shell/Prompts.tsx` and `packages/ui/src/state/update.ts`
as well as this shell. Daemon lifecycle changes belong in `packages/daemon/src/main.ts` plus `src/daemon.ts` here.

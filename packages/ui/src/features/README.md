# UI features

Desktop panels, overlays and the phone application. Features are screens: they may use `design/`, `api/`, `domains/`
and `state/`, but not another screen or `tabs/`. There is no barrel; import a listed entry point from its exact file.
Shared behavior belongs in a domain, not in a feature.

| Area | Public entry points |
|---|---|
| `onboarding/Onboarding.tsx` | `Onboarding`: first-run and replayed setup flow. |
| `palette/Palette.tsx` | `CommandPalette`, `PaletteButton`, `useGlobalShortcuts`. |
| `settings/SettingsPage.tsx` | `SettingsPage`: full-window settings host mounted by `shell/Shell.tsx`. |
| `remote/RemoteOverlay.tsx` | `RemoteOverlay`, `openRemote`; `RemotePill` opens it from the top bar. |
| `terminal/Terminal.tsx` | `TerminalDrawer`, `TerminalButton`; listens for `state/terminalLink.ts` requests. |
| `worktrees/WorktreeSection.tsx` | `WorktreeSection` inside the repository switcher. |
| `phone/PhoneApp.tsx` | `PhoneApp`: entire companion PWA; see `phone/README.md`. |

## File map

| Path | Purpose / entry points |
|---|---|
| `onboarding/Onboarding.tsx` | Project choice (repository or plain folder), agent sign-in, remote/pairing and getting-started composition. |
| `palette/Palette.tsx` | Command definitions, fuzzy filtering UI, keyboard shortcuts and palette host. |
| `palette/fuzzy.ts` | Pure `fuzzy` scorer; `fuzzy.test.ts` covers matching/ranking. |
| `palette/palette.css` | Palette layout and result styling. |
| `settings/SettingsPage.tsx` | Settings navigation, URL/overlay state and section mounting. |
| `settings/AgentsSettings.tsx` | Backend commands, defaults, model discovery, provider settings and when chat follow-ups interrupt. |
| `settings/ApprovalsSettings.tsx` | Default approval mode and per-backend mode capability table. |
| `settings/LimitsSettings.tsx` | Hub/provider concurrency, usage warning and Kimi delegation approval. |
| `settings/NotificationsSettings.tsx` | Desktop notification guidance and phone push status/actions. |
| `settings/KnowledgeSettings.tsx` | Shared skills/instructions entry points and onboarding replay. |
| `settings/ConnectorsSettings.tsx` | Connectors: MCP servers every agent gets (list, on/off, add, edit, remove). |
| `settings/modeTable.ts` | Static approval-mode labels/mappings used by the settings table. |
| `remote/RemoteOverlay.tsx` | Modal host for settings, provider setup and pairing; global `openRemote` request. |
| `remote/RemoteSettings.tsx` | Detailed remote provider, pairing and paired-device management. |
| `remote/settings.tsx` | Settings-page adapter for remote/device management. |
| `remote/RemoteSetup.tsx` | Tailscale/Cloudflare detection, login, tunnel, DNS and access-test wizard. |
| `remote/RemotePill.tsx` | Top-bar connection status and overlay trigger. |
| `remote/PairPanel.tsx` | Pairing-code display, word confirmation and pending-pairing resolution. |
| `remote/QrCode.tsx` | SVG QR renderer. |
| `remote/qr.ts` | Dependency-free QR matrix encoding and SVG path generation. |
| `remote/logic.ts` | Pure provider-choice/setup URL helpers; `logic.test.ts` covers them. |
| `remote/remote.css` | Remote setup, pairing and device styles. |
| `terminal/Terminal.tsx` | Desktop terminal list/drawer, xterm lifecycle, run requests and shell command display. |
| `terminal/shellLine.test.ts` | Tests exported `shellLine` quoting/display behavior. |
| `terminal/terminal.css` | Drawer, tabs and terminal layout. |
| `worktrees/WorktreeSection.tsx` | List/create/remove worktrees and request Code review comparison. |
| `phone/` | Complete phone flow and phone-only adapters; file-by-file map in `phone/README.md`. |

The shell mounts features; features never mount each other. Cross-screen requests go through `state/` channels or the
small exported request functions above.

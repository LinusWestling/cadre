# UI features

Desktop panels and overlays. Features are screens: they may use `design/`, `api/`, `domains/`
and `state/`, but not another screen or `tabs/`. There is no barrel; import a listed entry point from its exact file.
Shared behavior belongs in a domain, not in a feature.

| Area | Public entry points |
|---|---|
| `onboarding/Onboarding.tsx` | `Onboarding`: first-run setup flow. |
| `settings/SettingsPage.tsx` | `SettingsPage`: owns the centered panel, scrolling, section heading and path for every page. Add metadata to `state/settingsSections.ts`. Pages supply content and actions using `SettingsGroup` and `Segmented`. |
| `remote/RemoteOverlay.tsx` | `RemoteOverlay`, `openRemote`; `RemotePill` opens it from the top bar. |
| `terminal/Terminal.tsx` | `TerminalDrawer`, `TerminalButton`; listens for `state/terminalLink.ts` requests. |
| `worktrees/WorktreeSection.tsx` | `WorktreeSection` inside the repository switcher. |

## File map

| Path | Purpose / entry points |
|---|---|
| `onboarding/ProjectStep.tsx` | Project discovery, folder picker and path fallback, preview and explicit open. |
| `onboarding/AgentSetup.tsx` | Account-led agent choice, installation and sign-in progress, and focused recovery over the task draft. |
| `settings/SettingsPage.tsx` | Grouped desktop navigation, compact section picker, URL/overlay state and section mounting. |
| `settings/AgentsSettings.tsx` | Backend commands, defaults, model discovery, provider settings and when chat follow-ups interrupt. |
| `settings/PromptSettings.tsx` | `PromptSettings` edits, disables and restores guidance. `PromptFaq` shows the current prompts in Help. `PromptReviews` shows pending revisions in Skills & guidance and the desktop shell. |
| `settings/ApprovalsSettings.tsx` | Session default, effective backend modes, native capability table and Kimi delegation approval. |
| `settings/LimitsSettings.tsx` | Usage warnings, recovery, process memory and hub/provider concurrency. |
| `settings/NotificationsSettings.tsx` | Desktop notification guidance and each paired phone's push status. |
| `settings/KnowledgeSettings.tsx` | Repository skills, instructions and memory, installed skills and Cadre prompts. |
| `settings/AutomationsSettings.tsx` | GitHub CLI setup, access check, polling interval and repository subscriptions. |
| `settings/PluginDialog.tsx` and `settings/PluginForms.tsx` | Manifest editor, plugin review, credential test, updates and removal. `SettingsPage` carries a public review to Skills & guidance and back. |
| `settings/IntegrationsSettings.tsx` and `IntegrationDetails.tsx` | Installed and Discover, manual testing, separate chat and automation grants for standalone servers, and an editable agent setup draft. `IssueAccess.tsx` manages GitHub CLI access and the Sentry read token. |
| `settings/IntegrationImport.tsx` | Review discovered user and project MCP configs, resolve duplicates, and test a standalone copy. |
| `settings/modeTable.ts` | Static approval-mode labels/mappings used by the settings table. |
| `remote/RemoteOverlay.tsx` | Modal host for settings, provider setup and pairing; global `openRemote` request. |
| `remote/ConnectSettings.tsx` | The managed relay after pairing: state, recovery, subscription, turning off, and what each Connect phone may do. |
| `remote/PairPhone.tsx` | The one way to pair: pick a method, set up what is missing, then `PairPanel`. |
| `remote/PairWords.tsx` | The word check and the paired note. |
| `remote/RemoteSettings.tsx` | Detailed remote provider, pairing and paired-device management. |
| `remote/settings.tsx` | Settings-page adapter for remote/device management. |
| `remote/RemoteSetup.tsx` | What Tailscale or Cloudflare still needs on this computer: detection, login, tunnel, DNS and access test. |
| `remote/RemotePill.tsx` | Top-bar connection status and overlay trigger. |
| `remote/PairPanel.tsx` | QR (or typed code) and then the word check, for all three methods. |
| `remote/QrCode.tsx` | SVG QR renderer. |
| `remote/qr.ts` | Dependency-free QR matrix encoding and SVG path generation. |
| `remote/logic.ts` | Pure provider-choice/setup URL helpers; `logic.test.ts` covers them. |
| `remote/remote.css` | Remote setup, pairing and device styles. |
| `terminal/Terminal.tsx` | Desktop terminal list and drawer, xterm lifecycle and acknowledged command launch requests. |
| `terminal/terminal.css` | Drawer, tabs and terminal layout. |
| `worktrees/WorktreeSection.tsx` | List/create/remove worktrees and request Code review comparison. |

The shell mounts features; features never mount each other. Cross-screen requests go through `state/` channels or the
small exported request functions above.

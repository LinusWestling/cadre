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

The desktop first run goes from Get started to Project, Agents and Sharing. On the final Next,
the shell saves the native crash choice when available, then saves the analytics preference and completes onboarding
in one settings write. Settings → Privacy can change both choices. Guided setup still returns directly from Agents.

## File map

| Path | Purpose / entry points |
|---|---|
| `onboarding/ProjectStep.tsx` | First-run multi-select and single-project picking during setup replay. Discovery and the folder picker share the list, with a path fallback. |
| `onboarding/AgentSetup.tsx` | Provider rows shared by first-run and Guided setup. Installation and subscription sign-in open the terminal, while API setup opens a key form in the row. |
| `onboarding/SetupSteps.tsx` | The numbered markers for Project, Agents and Sharing. |
| `onboarding/SharingStep.tsx` | The first-run crash and analytics choices, with inline save feedback. |
| `onboarding/WorkspaceEntrance.tsx` | The one-time overlay that reveals the laid-out workspace, measured in the DOM. It shares the welcome mark’s geometry and camera in `design/markGeometry.ts`. |
| `settings/SettingsPage.tsx` | Grouped desktop navigation, compact section picker, URL/overlay state and section mounting. |
| `settings/AccountSettings.tsx` | The optional account: one row, and the link to delete the account. The section exists only where `useAccount` has something to show. Each opening of Settings, and each visit to this page, asks the daemon to look (`account.refresh`). That is the only place that asks. A link to the page waits for that answer before it is dropped, at most 10 seconds and not after an error. Somebody who saw the section when it goes stays in Settings, on Agents. Nothing of an earlier visit counts. |
| `settings/AccountSubscription.tsx` | Under the account: its subscription to Connect and its devices. Nothing while nothing is sold. |
| `signedIn/SignedInMoment.tsx` | Mounted in the shell. Plays the film when a sign-in that began in this window arrives, and tells a screen reader. |
| `signedIn/moment.ts` | Runs and ends the film, and keeps the input that ended it from the app. It measures the screen. Its key listener is there before every other one, so keep the import static. |
| `signedIn/film.ts` | The drawing, loaded when it is needed: the points come in from the left, are the mark and open into the screen. |
| `settings/AgentsSettings.tsx` | Agent connections, defaults, model visibility and follow-up behaviour. |
| `settings/Connection.tsx` | Provider disclosure with account and API key actions and each agent’s settings. `connections.ts` derives connection state from the agent probe. |
| `settings/PromptSettings.tsx` | `PromptSettings` edits, disables and restores guidance. `PromptReviews` shows pending revisions in Skills & guidance and the desktop shell. |
| `settings/ApprovalsSettings.tsx` | Session defaults, per-agent overrides and fallback warnings, legacy provider default clearing, Yolo confirmation, Accept edits exceptions and Kimi delegation approval. |
| `settings/LimitsSettings.tsx` | Recovery, process memory, new worktree location, sub-agent archiving and hub/provider concurrency. |
| `settings/KnowledgeSettings.tsx` | Installed skills, selected repository memory and Cadre prompts. |
| `settings/IntegrationsSettings.tsx` | The connected servers with one switch each, the services that can be connected, and the setup dialog (test enabled connections, save disabled ones off). A server whose key was turned away asks for a new key. |
| `settings/SettingsReadStatus.tsx` | Shared loading and Retry for settings reads. |
| `settings/IntegrationImport.tsx` | Review discovered user and project MCP configs, resolve duplicates, and test a standalone copy. |
| `settings/modeTable.ts` | Builds approval pickers and fallbacks from reported agent modes and saved defaults. |
| `remote/RemoteOverlay.tsx` | Top-bar phone status and pairing dialog, opened with `openRemote`. |
| `remote/Phones.tsx` | Paired device status, notification switches and unpairing. Settings also shows Connect access controls. |
| `remote/ConnectSettings.tsx` | The managed relay after pairing: state, recovery, subscription, turning off, and what each Connect phone may do. |
| `remote/PairPhone.tsx` | The one way to pair: pick a method, set up what is missing, then `PairPanel`. |
| `remote/PairSubscribe.tsx` | What stands between a phone and its code when Connect needs the account's subscription. It goes on by itself. |
| `remote/PairWords.tsx` | The word check and the paired note. |
| `remote/RemoteSettings.tsx` | Provider switch, pairing and paired phones. Advanced saves the push relay on blur and resets it to the shared default. |
| `remote/settings.tsx` | Settings-page adapter for remote/device management. |
| `remote/RemoteSetup.tsx` | What Tailscale or Cloudflare still needs on this computer: detection, login, tunnel, DNS and access test. |
| `remote/RemotePill.tsx` | Top-bar connection status and overlay trigger. Both unmount on the Remote & devices page so only one panel can pair. |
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

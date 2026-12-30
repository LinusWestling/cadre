# App-wide UI state

State shared across screens, plus request channels for an action in one screen to open UI in another. Domain data stays
in `domains/`; component-local state stays with the component. Import directly from these files.

| File | Public entry points / owns |
|---|---|
| `app.tsx` | `AppProvider`, `useApp`, `useAppOptional`, `RepoOverride`; one `ApiClient`, connection, active repo/tab/theme, workspace labels and toasts (`toast(text, level?, action?)`: `action` adds one button, e.g. "Open chat"). |
| `repositories.ts` | `watchRepositories` shares one list between startup and the switcher. Connection cleanup cancels stale replies. An explicit selection takes precedence over startup. |
| `integrationDraft.ts` | One-shot requests from Integrations to the desktop Agent tab. A pending or active setup survives the onboarding return to chat. |
| `settingsSections.ts` | Settings navigation groups, section IDs and URL round trips used by overlays, the profile menu and Settings. |
| `toast.ts` | `Toast`, `ToastAction`, pure `toastMs` (how long one stays) and `afterExpiry` (a toast's timer removes that toast only); `toast.test.ts`. |
| `overlays.ts` | `overlays`, `useOverlays`: settings/pairing/palette/quit/update/onboarding visibility and URL history; `runCommand` for app commands. |
| `desktop.ts` | `desktop` preload bridge, `isMac`, `hint`; re-exports `DesktopBridge` and `UpdateEvent`. |
| `update.ts` | `useUpdate`: live Electron update state and loopback-only QA simulation. |
| `updateChip.ts` | Pure `updateChip` view model; `updateChip.test.ts` covers update states. |
| `idleRestart.ts` | "Restart when idle": the plan the update chip shows, its cancel, and the check that restarts. |
| `updateNotes.ts` | `parseUpdateNotes`, `updateCompareUrl`, `updateSummary`: per-version release notes for the update popover; `updateNotes.test.ts`. |
| `theme.ts` | Legacy theme lookup, DOM application, system-theme watching and shared appearance observation for native and canvas views. |
| `appearance.ts` | Validates and loads one appearance per device. The Electron user data directory survives port changes. Browser and phone merge changes with local storage under a same-origin Web Lock where available. AppProvider commits in order and publishes only successful writes. |
| `accentHue.ts` | Accent hue (the slider's HSL hue, default 179) and the "No accent" flag (`data-accent="none"`): legacy lookup and shared preview properties, tested in `accentHue.test.ts`. |
| `accentTone.ts` | Pure: the slider hue as an OKLCH hue plus the strongest lightness/chroma each theme can show (`--accent-h`, `--ac-l-*`, `--ac-c-*`); `accentTone.test.ts`. |
| `windowControls.ts` | `watchWindowControls`: sends the theme's colours for the native window buttons over the top bar (Windows, Linux) through the desktop bridge; pure `overlayColors`; the page and bridge can be passed in (`WindowControlsEnv`), which is how `windowControls.test.ts` covers the live path. |
| `unsaved.ts` | `setUnsaved`, `useUnsaved`, `hasUnsavedWork`; stale-build reload and quit safety. |
| `checkout.ts` | Pure: which checkout Code review and Preview show (`followPath`, `showIn`, `viewOf`); `app.tsx` holds it (`checkout`, `followChat`, `showCheckout`, `useView`). They follow the open chat into its own worktree; `checkout.test.ts`. |
| `previewLink.ts` | `requestPreview`, `takePreview`, `pendingPreview`, `peekPreview`, `onPreviewRequest`, path/location helpers for chat → Preview. |
| `reviewLink.ts` | `openInReview`, `takeReviewOpen`, `REVIEW_OPEN` for chat/worktree → Code review; `selectSession`, `takeSessionSelect`, `SELECT_SESSION` for any screen → a session on the Agent tab (kept until the tab reads it, so it works while that tab is hidden). |
| `terminalLink.ts` | `runInTerminal`: acknowledged launch with the terminal ID or a launch failure. `showTerminal` and `hideTerminal` change drawer visibility. |
| `repoLabel.ts` | `repoLabel`: unique workspace display names; `repoLabel.test.ts` covers collisions. |
| `repoPill.ts` | `repoPill`, `ALL_REPOS`: top-bar repository pill text/lock state; `repoPill.test.ts` covers tab variants. |
| `previewLink.test.ts` | Preview path parsing and repository-location decision tests. |
| `reviewLink.test.ts` | The retained session request: kept until taken, taken once, the latest wins. |

Request flow: caller uses `openInReview`, `requestPreview` or `runInTerminal` → channel retains/dispatches the request →
`tabs/review/ReviewTab.tsx`, `tabs/preview/PreviewTab.tsx` or `features/terminal/Terminal.tsx` consumes it. This avoids
screen-to-screen imports.

`plan.ts` keeps the last Plan section across desktop navigation, shared by Plan and the workspace switcher. It also retains the latest Board destination from Agent until Plan becomes visible, including the repository to return to.

# App-wide UI state

State shared across screens, plus request channels for an action in one screen to open UI in another. Domain data stays
in `domains/`; component-local state stays with the component. Import directly from these files.

| File | Public entry points / owns |
|---|---|
| `app.tsx` | `AppProvider`, `useApp`, `useAppOptional`, `RepoOverride`; one `ApiClient`, connection, active repo/tab/theme, workspace labels and toasts. |
| `overlays.ts` | `overlays`, `useOverlays`: settings/pairing/palette/quit/update/onboarding visibility and URL history; `runCommand` for app commands. |
| `desktop.ts` | `desktop` preload bridge, `isMac`, `hint`; re-exports `DesktopBridge` and `UpdateEvent`. |
| `update.ts` | `useUpdate`: live Electron update state and loopback-only QA simulation. |
| `updateChip.ts` | Pure `updateChip` view model; `updateChip.test.ts` covers update states. |
| `updateNotes.ts` | `parseUpdateNotes`, `updateCompareUrl`: per-version release notes for the update popover; `updateNotes.test.ts`. |
| `theme.ts` | Theme preference persistence, DOM application and system-theme watching. |
| `accentHue.ts` | Accent hue (the slider's HSL hue, default 179) and the "No accent" flag (`data-accent="none"`): persistence and DOM application; `accentHue.test.ts`. |
| `accentTone.ts` | Pure: the slider hue as an OKLCH hue plus the strongest lightness/chroma each theme can show (`--accent-h`, `--ac-l-*`, `--ac-c-*`); `accentTone.test.ts`. |
| `unsaved.ts` | `setUnsaved`, `useUnsaved`, `hasUnsavedWork`; stale-build reload and quit safety. |
| `previewLink.ts` | `requestPreview`, `takePreview`, `peekPreview`, `onPreviewRequest`, path/location helpers for chat → Preview. |
| `reviewLink.ts` | `openInReview`, `takeReviewOpen`, `REVIEW_OPEN`, `SELECT_SESSION` for chat/worktree → Code review/Agent. |
| `terminalLink.ts` | `runInTerminal`: acknowledged request to open a command in the terminal drawer. |
| `repoLabel.ts` | `repoLabel`: unique workspace display names; `repoLabel.test.ts` covers collisions. |
| `repoPill.ts` | `repoPill`, `ALL_REPOS`: top-bar repository pill text/lock state; `repoPill.test.ts` covers tab variants. |
| `previewLink.test.ts` | Preview path parsing and repository-location decision tests. |

Request flow: caller uses `openInReview`, `requestPreview` or `runInTerminal` → channel retains/dispatches the request →
`tabs/review/ReviewTab.tsx`, `tabs/preview/PreviewTab.tsx` or `features/terminal/Terminal.tsx` consumes it. This avoids
screen-to-screen imports.

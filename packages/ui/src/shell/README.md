# Desktop shell

The app frame that mounts tabs and features. `main.tsx` chooses `Shell` for a desktop-token window and
`OpenDesktopApp.tsx` (a page saying to open the desktop app) otherwise. Shell components may compose screens; screens do not import the shell.

| File | Public entry points / owns |
|---|---|
| `startup.ts` | First-run decision after settings load, workspace restoration gate and connection notice timing. |
| `Shell.tsx` | `Shell`: the tabs (a visited tab stays mounted in a hidden `Activity`, so it keeps its state) or settings, provider login notices, first-run onboarding, global shortcuts/dialog focus, terminal, remote, update and quit hosts. |
| `tabMotion.ts` | Moves only the selected tab indicator unless reduced motion is enabled. Workspace panels stay stationary. |
| `useGlobalShortcuts.ts` | ⌘, opens Settings and ⌘N a new session, from every screen. |
| `TopBar.tsx` | `TopBar`: repository/branch, four equal-width workspace tabs, update/terminal/remote actions and profile menu. |
| `StatusIsland.tsx` | `StatusIsland`: off the Agent tab, one pill for all repositories: needs you (Allow/Deny in its panel), finished, or working. `island.ts` decides what it says (tested). Shares `.top-live` with `UpdateChip`; which of the two shrinks first is container-query CSS in `design/components.css`. |
| `RepoSwitcher.tsx` | `RepoSwitcher`: searchable recent workspaces, per-repo status, open-folder action and worktree section. |
| `ProfileMenu.tsx` | `ProfileMenu`: version and update check, quick appearance, the optional account, pairing or devices, Settings, quit and a link to report an issue on GitHub. Settings sections are not listed here. |
| `Prompts.tsx` | `UpdateChip`, `UpdatePrompt`, `QuitModal`; update installation timing, restart download progress and shutdown consequences. |
| `StaleBuild.tsx` | `StaleBuild`: detects stale hashed chunks/protocol, reloads when safe and otherwise shows a reload banner. |

State and native flow: `state/app.tsx` owns active repo/tab → `Shell` mounts `tabs/agent/AgentTab.tsx`,
`tabs/review/ReviewTab.tsx` or `tabs/preview/PreviewTab.tsx`. Update UI uses `state/update.ts` →
`state/desktop.ts` → `apps/desktop/src/preload.cts` → `apps/desktop/src/updater.ts`.

The desktop crash-report prompt in `Prompts.tsx` asks existing users once per launch until they answer.
First-run choices go through Sharing before the shell saves completion. The shell mounts the workspace under
the first-run entrance overlay. Normal starts and Guided setup use the workspace directly.

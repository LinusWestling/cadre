# Desktop shell

The app frame that mounts tabs and features. `main.tsx` chooses `Shell` for a desktop-token window and
`features/phone/PhoneApp.tsx` otherwise. Shell components may compose screens; screens do not import the shell.

| File | Public entry points / owns |
|---|---|
| `Shell.tsx` | `Shell`: the tabs (a visited tab stays mounted in a hidden `Activity`, so it keeps its state) or settings, provider login notices, first-run onboarding, global shortcuts/dialog focus, terminal, remote, palette, update and quit hosts. |
| `tabMotion.ts` | Moves the destination and selected tab together on a workspace switch. A pending checkout waits for the destination and reduced motion skips both effects. |
| `TopBar.tsx` | `TopBar`: repository/branch, three tabs, update/palette/terminal/remote actions and profile menu. |
| `StatusIsland.tsx` | `StatusIsland`: off the Agent tab, one pill for all repositories: needs you (Allow/Deny in its panel), finished, or working. `island.ts` decides what it says (tested). Shares `.top-live` with `UpdateChip`; which of the two shrinks first is container-query CSS in `design/components.css`. |
| `RepoSwitcher.tsx` | `RepoSwitcher`: searchable recent workspaces, per-repo status, open-folder action and worktree section. |
| `ProfileMenu.tsx` | `ProfileMenu`: settings sections, pairing, update check, theme, quit and a link to report an issue on GitHub. |
| `Prompts.tsx` | `UpdateChip`, `UpdatePrompt`, `QuitModal`; update installation timing, restart download progress and shutdown consequences. |
| `StaleBuild.tsx` | `StaleBuild`: detects stale hashed chunks/protocol, reloads when safe and otherwise shows a reload banner. |

State and native flow: `state/app.tsx` owns active repo/tab → `Shell` mounts `tabs/agent/AgentTab.tsx`,
`tabs/review/ReviewTab.tsx` or `tabs/preview/PreviewTab.tsx`. Update UI uses `state/update.ts` →
`state/desktop.ts` → `apps/desktop/src/preload.cts` → `apps/desktop/src/updater.ts`.

Plan stays mounted across tab changes. Personal lists span repositories. Board uses the main workspace without a branch picker.

# Working in this repo (agents and humans)

Read this before writing code. Then read the README of the area you touch. Architecture: `docs/ARCHITECTURE.md`
(§2 module map, §9 known gaps). Decisions: `docs/DECISIONS.md`. Background research: `docs/research/`.

## Website

Edit and deploy `cadre.norrbits.com`, including its docs, from the Cadre app in
[LinusWestling/norrbits-web](https://github.com/LinusWestling/norrbits-web) under apps/cadre.
Keep installer names and release links in sync there when changing release packaging.

## Phone UI lives only in cadrePhone

**This repo has no phone UI. Do not add any.** It holds the desktop UI, the daemon and the shared contracts the
iPhone app uses. Make phone changes in `LinusWestling/cadrePhone` (`packages/ui` there); they reach phones through
TestFlight. A change here to the daemon or `packages/shared` must keep installed iPhone builds working.

## Start with the owner

- Trace the failing path through the table below. Identify the state that changes, its writer, the event or
  return value that confirms the change, and the readers that can still be active. Check recent fixes and
  existing tests for that path. Reproduce the failure before changing behaviour.
- Fix the first incorrect transition in its owner. A screen can change presentation. Shared policy, retries,
  deduplication and recovery belong beside the state they govern. Check desktop, native view and iPhone (cadrePhone) consumers
  before changing a shared contract. Keep unrelated cleanup separate.
- For async work, decide who cancels it and which result wins. Cover both the successful path and the relevant
  interruption (switching chats or repos, reconnect, late reply, duplicate event, archive or shutdown).
  A view may disappear before the operation finishes. A process handle may disappear before its close finishes.
- AI responses for tests, scripts, benchmarks, QA and debugging are always mocked or recorded. This includes
  indirect requests through servers and app builds. Never automate live requests. Only an explicit owner request
  in this conversation permits one live request, with no retry. Report what remains unverified with mocks and
  pass this rule to every agent working near AI code.

## Find it fast

| Task | Open these paths |
|---|---|
| Add an RPC | `packages/shared/src/methods/` → owning module in `packages/daemon/src/modules/`; wiring in `packages/daemon/src/modules/index.ts` |
| Add an event | `packages/shared/src/events.ts`, `packages/daemon/src/core/events.ts`, `packages/ui/src/api/live.ts` |
| Session card / sidebar | `packages/ui/src/tabs/agent/sidebar/SessionRow.tsx`, `packages/ui/src/tabs/agent/sidebar/SessionRail.tsx`, `packages/ui/src/domains/sessions/list.ts` |
| Agent chat / composer | `packages/ui/src/tabs/agent/Chat.tsx`, `packages/ui/src/tabs/agent/Composer.tsx`, `packages/ui/src/domains/sessions/data.ts` |
| Send, retry, missing messages | `packages/ui/src/domains/sessions/sends.ts`, `packages/daemon/src/modules/sessions/promptDelivery.ts`, `packages/daemon/src/modules/sessions/timeline.ts`, `packages/ui/src/domains/sessions/timeline.ts` |
| Session startup / shutdown | `packages/daemon/src/modules/sessions/live.ts`, `packages/daemon/src/modules/sessions/registry.ts`, `packages/daemon/test/sessions-lifecycle.test.ts` |
| The user's tasks, suggestions, archive | `packages/daemon/src/modules/sessions/sessionTasks.ts`, `packages/daemon/src/modules/sessions/taskRecords.ts`, `packages/ui/src/domains/sessions/taskEdits.ts`, `packages/ui/src/tabs/agent/sidebar/TaskNavigation.tsx` |
| Connectors | `packages/daemon/src/modules/connectors/index.ts`, `packages/daemon/src/modules/connectors/file.ts`, `packages/ui/src/domains/connectors/data.ts` |
| Notifications / live activity | `packages/daemon/src/modules/remote/notify.ts`, `packages/daemon/src/modules/remote/activity.ts`, `packages/shared/src/domain/notificationPreferences.ts` |
| Preview source navigation | `packages/ui/src/domains/git/navigation.ts`, `packages/ui/src/domains/git/importDefinition.ts`, `packages/ui/src/domains/preview/viewers/TextViewer.tsx` |
| Update chip / popover | `packages/ui/src/shell/Prompts.tsx`, `packages/ui/src/state/updateNotes.ts`, `apps/desktop/src/updater.ts` |
| Agent launch / model list | `packages/daemon/src/modules/agents/launch.ts`, `packages/daemon/src/modules/sessions/backendCatalog.ts`, `packages/ui/src/domains/agents/data.ts` |
| Hub tools (`spawn_session`, `list_agents`) | `packages/shared/src/hubTools.ts`, `packages/daemon/src/modules/hub/service.ts`, `packages/daemon/src/modules/hub/mcp.ts` |
| Usage limits | `packages/daemon/src/modules/usage/index.ts`, `packages/ui/src/domains/usage/data.ts`, `packages/ui/src/domains/usage/UsageStrip.tsx` |
| Restart / limit recovery | `packages/daemon/src/modules/hub/restartResumes.ts`, `packages/daemon/src/modules/hub/limitResumes.ts`, `packages/daemon/src/modules/sessions/store.ts` |
| Git / Code review tab | `packages/ui/src/tabs/review/ReviewTab.tsx`, `packages/ui/src/tabs/review/useGit.ts`, `packages/daemon/src/modules/git/index.ts` |
| Terminal drawer / PTY | `packages/ui/src/features/terminal/Terminal.tsx`, `packages/ui/src/domains/terminal/XtermView.tsx`, `packages/daemon/src/modules/terminal/index.ts` |
| Preview / dev server | `packages/ui/src/tabs/preview/PreviewTab.tsx`, `packages/ui/src/domains/preview/DevServerPane.tsx`, `packages/daemon/src/modules/devserver/index.ts` |
| Settings | `packages/ui/src/features/settings/SettingsPage.tsx`, `packages/ui/src/domains/settings/data.ts`, `packages/daemon/src/modules/settings/index.ts` |
| Theme / accent colour | `packages/ui/src/design/tokens.css` (`--accent-h`), `packages/ui/src/state/accentHue.ts`, `packages/ui/src/domains/settings/ThemeControl.tsx` |
| iPhone app: pairing, access, push (screens are in cadrePhone) | `packages/daemon/src/modules/remote/index.ts`, `packages/shared/src/methods/remote.ts`, `packages/shared/src/connectAccess.ts` |
| Optional account | `packages/ui/src/features/settings/AccountSettings.tsx`, `packages/ui/src/domains/account/flow.ts`, `packages/daemon/src/modules/account/index.ts` |
| Remote access / devices | `packages/ui/src/features/remote/RemoteOverlay.tsx`, `packages/ui/src/domains/remote/data.ts`, `packages/daemon/src/modules/remote/index.ts` |
| Electron shell / updater | `apps/desktop/src/main.ts`, `apps/desktop/src/daemon.ts`, `apps/desktop/src/updater.ts` |
| Mock agent / scenarios | `packages/mock-agent/src/cli.ts`, `packages/mock-agent/src/personas.ts`, `packages/mock-agent/scenarios/README.md` |
| App-wide state / cross-screen requests | `packages/ui/src/state/app.tsx`, `packages/ui/src/state/overlays.ts`, `packages/ui/src/state/README.md` |

**Context rules**
- Start with the nearest area README: `packages/shared/src/README.md`, `packages/daemon/src/modules/README.md`,
  `packages/ui/src/api/README.md`, `packages/ui/src/domains/README.md`, `packages/ui/src/design/README.md`,
  `packages/ui/src/tabs/README.md`, `packages/ui/src/features/README.md`, `packages/ui/src/shell/README.md`,
  `packages/ui/src/state/README.md`, `apps/desktop/README.md`, or `packages/mock-agent/README.md`.
- Search for the exact RPC (`session.prompt`), event (`session.item`), component, or CSS class. Follow imports from
  the entry point instead of scanning the repository.
- Do not read `node_modules/`, `dist/`, build/release output, coverage, lockfiles, `.tsbuildinfo`, or generated files.
  Read `docs/research/` only when the task needs historical or protocol evidence.
- Trace a feature end to end: `packages/shared/src/methods/<domain>.ts` → the owning daemon module's `index.ts` →
  `packages/ui/src/domains/<domain>/data.ts` → the screen component. For events, use `packages/shared/src/events.ts`
  and search the topic to find its publisher and live-store reducer.
- Example: `session.prompt` is defined in `packages/shared/src/methods/sessions.ts`, handled in
  `packages/daemon/src/modules/sessions/index.ts`, sent by `packages/ui/src/domains/sessions/sends.ts`
  through `useSend` in `packages/ui/src/domains/sessions/data.ts`. Track its `clientSendId` to the matching
  user item. An RPC response alone does not confirm that the transcript has caught up.

## What's where
| Package | Role | Imports from the workspace |
|---|---|---|
| `packages/shared` | zod contracts: domain types, RPC tables (`src/methods/<domain>.ts`), events, protocol | nothing |
| `packages/daemon` | Node process with all product logic | `shared` |
| `packages/ui` | React app for the desktop window (no phone UI) | `shared` only |
| `packages/mock-agent` | fake ACP agent + fake Claude TUI for dev/QA | `shared` |
| `apps/desktop` | Electron shell: starts the daemon, opens the window. No product logic | `shared` |

**Daemon** (`packages/daemon/src`): `main.ts` → `daemon.ts` (builds `DaemonContext`) → `modules/index.ts` (registers
every module once, passes cross-module services explicitly). `core/` = config, router, bus, log, paths, jsonFile,
signing. `server/` = HTTP + WS + auth. `modules/<domain>/index.ts` is the module's entry point (`register<Domain>`);
the other files listed in `modules/README.md` as contracts (`agents/backend.ts`, `agents/launch.ts`,
`sessions/registry.ts`, `git/runner.ts` …) are the only things other modules may import.

## Dependency direction

- Source code crosses a workspace boundary through the public `@aieditor/shared` exports only. Keep Node built-ins and
  `@aieditor/shared/version` out of browser code. Desktop packages the daemon as a separate process.
- UI code imports down this list. Each layer may use the lower ones. `main.tsx` selects the app at startup.

  | Layer, highest first | Owns |
  |---|---|
  | `shell/` | Mounts tabs and features, including app prompts |
  | `tabs/<tab>/`, `features/<feature>/` | One screen each. No imports between screens. Use a request channel in state for cross-screen actions. |
  | `domains/<domain>/` | Data hooks, shared behaviour and presentation. Put logic that two screens need here. |
  | `state/` | App context, workspace selection, navigation, theme and cross-screen requests. No domain imports. |
  | `api/` | Connection, live stores, hooks and actions. `AppProvider` injects the client, connection status and error toast through `ApiContext`. |
  | `design/` | Kit and hooks. Only React, React DOM and shared types. |

- Daemon modules communicate through `DaemonContext`, events and declared exports. Wire cross-module services
  in `daemon.ts` or `modules/index.ts`. The module README names the public contracts. Keep
  `DAEMON_CONTRACTS` in `scripts/check-boundaries.mjs` aligned. Prefer a small export from the owner’s index.
- Keep test helpers in `test/support/`. Production code cannot import tests or fixtures. Dev and QA use the
  dedicated mock agent through the launcher.
- `npm run check:boundaries` checks source imports. `scripts/architecture.test.ts` checks paths, ownership
  entries and the empty allowlist. Neither check proves runtime ownership. Review event, cache and cleanup
  paths in the diff.

## Before writing UI
- Workspace surfaces are `Pane` (`packages/ui/src/design/Pane.tsx`), never `className="panel"`. Animate what is in a pane, not
  the pane. A surface that fades, moves or remounts can expose the wallpaper. Keep one unkeyed `WorkspacePane` above
  the Agent view switch. Use `PaneContent` for each view and `PaneSibling` for its rail or overlay. Key only the content.
  Cover new switches in `scripts/test-panes.mjs` alongside the checks in `scripts/panes.test.ts`.
- Check `design/README.md` and `domains/*` first. Modal/ConfirmModal, Popover/PortalPopover/Menu, Toggle,
  Checkbox, Segmented, IconButton, PanelHeader, Disclosure, Empty, Glyph, Meter, Dot, Icon/Avatar and the hooks in
  `design/hooks/` (useEscape, usePopover, useMedia, useNow, usePref, useDragResize …) already exist.
- Missing a building block? Extend the kit in `design/` (and its README), don't inline markup in a screen.
- Data: domain hooks (`domains/<domain>/data.ts`, built on `api/live.ts`), never ad-hoc `api.call` in a `useEffect`.
  New domain data → add a store/hook to that domain's `data.ts`.
- Mutations: `useAction` from `api/action.ts` (busy flag + error toast).
- Pure logic: `domains/<domain>/logic.ts` (or a screen-local `*.ts`) with a colocated `*.test.ts`.
- Styles: tokens and classes from `design/*.css`. Inline `style` only for dynamic values (positions, `--v`, `--pc`).

## Before adding daemon code
- Find the owning module (`modules/README.md`). Add there; don't create a module for one screen's needs.
- One owner per piece of state: a collection, process or file has exactly one module that creates, changes and cleans
  it up. Others ask that owner through its entry point or an event.
- Every child process is stopped on shutdown: register cleanup on `ctx.onStop` (D14); an async start must not outlive it.
- Persist through `core/jsonFile.ts` (atomic, serialized writes); one writer per file.
- Agent CLIs launch only via `modules/agents/launch.ts` `resolveLaunch`, so mock and real share code.
- New RPC: add it to `packages/shared/src/methods/<domain>.ts` (params, result, `access: 'device' | 'desktop'`), then
  the handler in the module's `register<Domain>`. New event: `packages/shared/src/events.ts`.
- New cross-module dependency: pass it explicitly from `modules/index.ts`; don't look it up at run time.

## No speculative abstractions
Add a helper, interface or layer only when it removes more code or decisions than it adds. Prefer a plain function in
the owning domain. What not to do (the first and last were removed in the refactor):
- **Service locators.** `WeakMap<DaemonContext, Service>` lookups so module A could find module B's service. Now one
  `WorktreeService` is built in `modules/index.ts` and passed to sessions and hub as an argument.
- **Base classes across transports.** A shared agent base class for ACP (stdio JSON-RPC) and Claude native (PTY)
  needs `if (transport === …)` branches everywhere. They share the `AgentBackend` contract in `agents/backend.ts`
  and small functions (`agentEnv`, `resolveLaunch`), not a class hierarchy.
- **Hand-written modal markup.** Screens used to build their own `.veil > .modal` with Escape and focus handling.
  Use `Modal`/`ConfirmModal` from `design/`.
Also: no DI containers, no one-interface-per-file, no layer folders.

## Size
Aim for fewer than 400 lines. Biome warns above 600. When touching a large file, keep new policy with the
state it owns. Extract a coherent responsibility with its tests when possible. A bug fix can stay local.
For example, task edits go in `sessionTasks.ts` and task rules in `taskRecords.ts`. Starting and closing a CLI
belong to `live.ts`.

## Tests
- Every behaviour change and every bug fix comes with a test (a fix gets a regression test that failed before it).
- Pure moves keep existing tests green without editing their assertions.
- Daemon: use `packages/daemon/test/support/` — `context.ts` (typed test `DaemonContext`), `ws.ts` (WS test client),
  `git.ts` (git fixture with cleanup), `tmp.ts`, `eventually.ts`, `fakeSessions.ts`. Don't write a new rig.
- UI logic belongs in colocated `*.test.ts` tests. Use `packages/ui/test/support/fakeApi.ts` to exercise the
  real store with delayed replies and events. Test re-entry and cleanup if a view can disappear mid-operation.

## Show your work in Preview
When you make something to look at (a wireframe, mockup, report, screenshot, PDF, Markdown document), make it viewable
in the app's Preview tab before anything else:
- Save it inside the checkout you work in, in a folder git does not ignore, as a type Preview shows
  (`packages/daemon/src/modules/preview/kinds.ts`). Not in a temp folder. Leave it out of the commit unless it belongs there.
- Link it in your reply with its absolute path: `[Open the wireframe](preview:/abs/path/wireframe.html)`.
- HTML files run in an isolated frame (no storage, no network, no access to the app). Scripts, styles, images and
  fonts load by relative path from the page's folder and below, also at runtime. Preview names what did not load.
  A page that uses `fetch`, a CDN, workers or a server goes through a dev server: start it from inside the checkout as
  a background task that keeps running, and say it is under Preview → Dev server. Use `dev_preview` on the visible page.
  On Windows use a loopback listener in this checkout. If Windows blocks discovery, stop your own background
  server, add a run configuration to `.cadre/run.json` and ask the user to press Start there.
- The link also opens on the owner's phone, where an HTML page loads no other files: keep it to one file. Do not publish
  it to claude.ai or another website unless asked.
- Do not open a browser window or send the user to a `localhost` address when Preview can show it.

## Commands and workflow
`npm run typecheck` · `npm test` (vitest) · `npm run lint` (Biome; warnings don't fail) · `npm run format` ·
`npm run check:boundaries` (Boundaries: import rules above, `scripts/check-boundaries.mjs`).
`npm run app` builds the packaged app for this computer (OS + CPU) when the checkout changed, then opens it.
- Hardware-friendly: while iterating run `npm run typecheck` and the targeted tests (`npx vitest run <path>`) plus
  `npx biome check <files>`. Run the full `npm test` once at the end, not after every edit.
- Run `npm run check:boundaries` before finishing. Never add to `scripts/boundaries-allowlist.json`; fix the import
  instead (the list only shrinks: stale entries fail too).
- Branch from `origin/beta` and open the pull request against `beta` (D140). Every merge there releases the next
  `X.Y.Z-beta.N` of Cadre Beta. Both branches refuse direct pushes and need the owner's approval: never approve,
  bypass or merge for them. Never open or merge a pull request into `main` unless the owner asks for exactly
  that in this conversation: it releases the official app. It accepts only `beta`, or `hotfix/...` for an urgent fix,
  which is then merged back into `beta`. `Version: X.Y.Z` in the description sets the version (D43).
- CI (`.github/workflows/ci.yml`) builds shared first, then requires lint (including formatting), typecheck,
  tests and boundary checks. It also runs PTY tests on Windows. Use `npm run format` for automatic fixes and
  review its diff. The PR should name the affected owner, regression coverage and any unverified paths.
- Do not edit `docs/DECISIONS.md` decisions without being asked; append new ones.
- When you add a module, domain or kit component, update the matching README in the same change.

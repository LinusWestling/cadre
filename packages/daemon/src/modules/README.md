# Daemon modules

One folder per domain. `<module>/index.ts` is the entry point: it exports `register<Module>(router, ctx, opts?)`,
which adds the RPC handlers (tables in `packages/shared/src/methods/<domain>.ts`), subscribes to events and pushes
cleanup onto `ctx.onStop`. Everything else in the folder is internal unless listed under "Contract files".

Composition: `daemon.ts` builds `DaemonContext` (config, bus, log, `repos`, `settings`, `sessions`, `auth`, `remote`,
`httpRoutes`, `onStart`/`onStop`). `modules/index.ts` registers every module once, in order, and constructs the
cross-module services (one `WorktreeService`, the `TerminalService` from `registerTerminal`) and passes them as
arguments. Those two files are the only places that construct module implementations; there are no service lookups.

| Module | Owns | Entry point (`index.ts`) | Contract files other modules may import |
|---|---|---|---|
| `repos` | repo registry, recent list, repo ids | `registerRepos`; re-exports `RepoRegistry`, `repoIdFor` | — |
| `git` | git commands, status, diff, refs, history, merge, watcher | `registerGit`; `readHead` | `runner.ts` (`runGit`, `git`, `GitError`) |
| `fs` | light-editor file reads/writes (confined to the repo) | `registerFs` | — |
| `worktrees` | worktree create/list/remove, the one `git worktree list` read | `createWorktreeService`, `registerWorktrees`, `listCheckouts`/`Checkout` | — |
| `sessions` | session registry and provider concurrency enforcement, chat timeline, approvals queue, prompt delivery, revert, chat file authorization and streaming, deleting archived sessions (`deleteArchived.ts`), timed parent resume after a usage limit (`autoResume.ts`) | `registerSessions({ newWorktree })` | `registry.ts` (SessionRegistry; single publisher of `session.*` events) |
| `agents` | agent backends: `acp/` (generic ACP client + per-CLI profiles, including MiniMax Code), `claude-native/` (PTY + hooks) | `registerAgents({ terminals })` (installs backends, native hook route, `native.attention`); `subagentHistory` (Claude's sub-agent files) | `backend.ts` (AgentBackend), `launch.ts` (`resolveLaunch`, `launcherFor`), `env.ts` (`agentEnv`), `editPatch.ts` |
| `hub` | hub MCP server + stdio shim, spawn approval and concurrency queues, session limit questions and overrides, agent-to-agent messages, child resume after a fresh quota reading (`limitResumes.ts`), first-turn verification of spawned children (`firstTurn.ts`: one relaunch, failed-to-start marking, stall notices), the built-in app guide (`guide.ts`, `app_guide` tool) | `registerHub({ worktrees })` → `HubRuntime`; `SHIM_PATH`, `HUB_TOKEN_ENV` | — |
| `usage` | per-provider usage readers and store, Claude status-line shim | `registerUsage`, `stopUsage`; `UsageStore`, `readAcpUsage`, `claudeStatusLineSetting`, `ensureShim` | — |
| `preview` | outputs feed, signed file URLs | `registerPreview`, `walkFiles` | — |
| `devserver` | run configs, dev-server processes, detected servers, isolated preview proxy | `registerDevServer`, `childEnv` | — |
| `terminal` | node-pty terminals (desktop only) | `registerTerminal` → TerminalService; `spawnPty`, `ptyEnv`, `Pty`, `TerminalHost` | — |
| `remote` | tailscale/cloudflared tunnel, pairing, device tokens, push on turn completion and approval requests | `registerRemote` | — |
| `skills` | shared skills, instructions, Claude plugins | `registerSkills`; `claudePlugins`, `pluginMcpServers` | — |
| `knowledge` | agent knowledge view: skills, instructions, memory | `registerKnowledge` | — |
| `settings` | `settings.json` (validated, one writer) | `registerSettings`; `SettingsStore` | — |

Shared infrastructure lives in `../core/`: `config.ts` (`isPackaged`), `paths.ts` (`resolveInside`, `homeDir`,
`claudeConfigDir`), `jsonFile.ts` (atomic serialized writes), `signing.ts`, `events.ts` (bus), `router.ts`, `log.ts`, `shellPath.ts` (the user's PATH in an installed app).

Run-time edges that are not imports: hub → `sessions.setHubLauncher` and `sessions.setHubLimitReader`, usage → `sessions.setUsageListener`,
remote → `auth.devices`.

Sessions persists top-level usage pauses and their resume times in the session store. Parents resume two minutes
after reset while the app is open (`settings.autoResumeParents`, on by default). The hub resumes its children once
a new usage reading shows room.

No cross-module internal imports are left: expose what another module needs from the owner's `index.ts` or a
contract file. Example: sessions' sub-agent backfill reads Claude's files through `SubagentHistory`, which
`agents/index.ts` exports and `daemon.ts` passes into the session registry (`LiveRegistryDeps.subagentHistory`).

`sessions/live.ts` (~990 lines) stays one file: the waiters (`waiters.ts`) were its last piece with its own state.
The rest (lifecycle, backend sink, sub-agent children, approval routing) shares the entries through `#update`/`#item`,
so splitting it would only add a callback host.

Adding a module: create `<name>/index.ts` with `register<Name>`, add its RPC table in shared, call it from
`modules/index.ts`, stop its children in `ctx.onStop`, and add a row here.

## Env policy for child processes

The daemon's own `CADRE_*` vars configure the app, not the agents it starts: `CADRE_PACKAGED=1` makes the
app refuse the mock agents, and `CADRE_DESKTOP_TOKEN` lets a holder talk to the daemon as the desktop.
So no agent or terminal child inherits them. `agents/env.ts` (`agentEnv`) drops every `CADRE_*` var except the
two an agent needs (`CADRE_HUB_TOKEN`, `CADRE_HOOK_TOKEN`, listed in `AGENT_APP_ENV_VARS` in `@aieditor/shared`);
`terminal/pty.ts` (`ptyEnv`) drops all of them. Dev-server children have their own `childEnv`, which drops them too.

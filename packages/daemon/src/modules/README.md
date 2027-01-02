# Daemon modules

One folder per domain. `<module>/index.ts` is the entry point: `register<Module>(router, ctx, opts?)` installs RPC
handlers, event subscriptions and `ctx.onStop` cleanup. Everything else is internal unless named **Public** below.

`daemon.ts` builds `DaemonContext`; `index.ts` here registers every module once and constructs the one
`WorktreeService` and `TerminalService`. Those are the only composition roots. Cross-module services are passed as
arguments, never looked up. RPC tables live in `packages/shared/src/methods/`; event payloads live in
`packages/shared/src/events.ts`.

## Module ownership

### `repos`
- **Owns:** persisted recent repo/folder registry, repo ids and nested-repository children.
- **Entry / public:** `repos/index.ts` → `registerRepos`; `RepoRegistry`, `repoIdFor`. Use `requireLocation` for validated checkout paths and `require` when the caller also needs fresh branch information.
- **Files:** `registry.ts` persistence/open/require/head; `children.ts` nested repo discovery.
- **RPCs:** `repo.recent/open/get/children/forget`. First-run `repo.discover/init` belongs to **settings**.
- **Events:** `repo.updated` on open; `repo.forgotten` when a project is taken off the lists (kept as `hidden`).
- **Talks to:** **git** (`readHead`, runner); exposes `ctx.repos` to all modules.

### `git`
- **Owns:** Git argv execution, status/diff/refs/history/stash/merge/conflicts, serialized index writes and watchers.
- **Entry / public:** `git/index.ts` → `registerGit`, `readHead`, `recentIssues`; contract `runner.ts` → `runGit`, `git`, `GitError`.
- **Files:** `ops.ts` RPC operations; `status.ts` HEAD/status; `diff.ts` diffs; `refs.ts` branches; `history.ts`
  log/show/stash; `merge.ts` merge/conflicts; `mergeBack.ts` guarded commits and merges;
  `action.ts` operation results; `changes.ts`, `checkoutStatus.ts`
  status/checkout helpers; `watcher.ts` external and write-triggered changes.
- **Definition navigation** uses desktop-only `git.reviewSource` to read bounded text blobs from a commit, merge base, index, conflict base or stash without opening the working copy. `git.reviewTypePaths` lists paths matching the source language in the selected revision or checkout. The shared `reviewTypeExtensions` table limits lookups to known source and header extensions.
- **Comparisons:** `git.diffList` and `git.diff` accept exact commit pairs; a null starting commit requires a root commit and compares against the empty tree.
- **Task results:** `task.ts` compares the checkout with its base. `taskChecks.ts` owns check runs and checkout trust,
  `pullRequest.ts` owns GitHub operations, and `taskProcess.ts` runs their bounded commands.
- **RPCs:** `git.task/taskChecks/pullRequest/createPullRequest`, `git.status/diffList/diff/stage/unstage/discard/commit/fetch/pull/push/branches/checkout/branch.create/branch.delete/activity/log/show/stash.list/stash.push/stash.pop/stash.apply/stash.drop/merge/merge.preview/merge.abort/conflicts/resolve`.
- **Events:** `git.changed`, `fs.changed` (watcher).
- **Talks to:** `ctx.repos`; its runner is used by repos, worktrees, sessions, preview, terminal, skills and settings.

### `fs`
- **Owns:** confined light-editor file listing, reads and optimistic-concurrency writes; `.git` is inaccessible.
- **Entry / public:** `fs/index.ts` → `registerFs`; no contract exports.
- **Files:** `index.ts` contains path checks, size/binary handling and all handlers.
- **RPCs:** `fs.list/read/write`.
- **Events:** none; **git** watchers publish `fs.changed`.
- **Talks to:** `ctx.repos`, `core/paths.ts`.

### `worktrees`
- **Owns:** the one worktree service and the one `git worktree list` reader; create/list/remove and session checkouts. A saved chat does not pin a finished worktree. `chatCheckouts.ts` releases legacy locks and creates a fresh checkout on explicit follow-up if Git cleanup removed the previous one.
- **Entry / public:** `worktrees/index.ts` → `createWorktreeService`, `registerWorktrees`, `listCheckouts`, `Checkout`,
  `WorktreeService` type.
- **Files:** `service.ts` lifecycle and persisted ownership; `checkouts.ts` checkout discovery.
- **RPCs:** `worktree.list/create/remove`.
- **Events:** `repo.updated` after remove.
- **Talks to:** **git**, **repos**, `ctx.sessions` checkout recovery and titles, and `ctx.settings`; the same instance is passed to sessions/hub.

### `sessions`
- **Owns:** all live/archived sessions and provider slots, interruption/limit markers, chat timelines, prompt
  delivery, approvals, model/backend catalog, retries/relaunch, revert, unsent messages, signed chat files/images
  and archived deletion.
- **Entry / public:** `sessions/index.ts` → `registerSessions({ newWorktree })` returning `SessionsRuntime`
  (`agentProcesses`: the processes a workspace's agents hold); contract `registry.ts` →
  `SessionRegistry` (sole publisher of session/tool/permission events), hub envelopes and provider-slot helpers.
- **Files:** `live.ts` registry lifecycle/backend sink, including when a wait starts; `store.ts` persisted sessions; `timeline.ts` chat items
  and their in-memory revisions (`SessionRegistry.transcript`: `session.get` with `since` answers only what changed);
  `approvals.ts` permission queue; `promptDelivery.ts`, `guidance.ts`, `longPrompt.ts` prompt paths;
  `sessionTasks.ts` owns the user's task lists: edits, archive, restoration, an agent's one suggestion per chat and publication, through the single write queue in `store.ts`. Agents can only suggest.
  `taskRecords.ts` owns the saved record and its archive and revision rules. Chat links from earlier versions are kept in the file and no longer used. `taskMigration.ts` owns the file shape and earlier formats. `repoTasks.ts` owns repository identity. `backendCatalog.ts` probes/models;
  `revertEdit.ts` edit reversal; `subagentBackfill.ts` CLI child backfill; `waiters.ts` hub waits;
  `autoResume.ts` top-level usage-limit timers;
  `deleteArchived.ts` deletion; `chatFiles.ts`, `localFiles.ts`, `images.ts` signed file/image access.
  `memoryGuard.ts` memory policy (sleep idle, stop leftovers, restart over the stop limit); `agentProcesses.ts`
  what each agent holds and stopping what a closed CLI left (`agent-processes.json` survives a crash);
  `processLedger.ts` pure attribution of processes to an agent by parent id and process group (D77).
- **RPCs:** `agents.list/models`; `session.imageUrl/fileUrl/list/get/create/listTasks/saveTask/archiveTask/restoreTask/deleteArchivedTasks/dismissTaskOffer/prompt/cancel/close/retry/archive/delete/setEffort/setModel/setMode/revertEdit/external.list/resume/unsent`;
  `permission.list/respond/answer`.
- **Follow-ups (D113):** Desktop and device prompts use `settings.whileWorking` (defaults to `interrupt`).
  For ACP that is a cancel that keeps the queue; steering (Codex), which waits for the running command, serves `queue`. Claude checks its hook-derived state
  and PTY screen before Esc, then waits for the turn to end. In queue mode Claude takes plain text at a step boundary
  and slash commands at a turn boundary. ACP follow-ups that cannot steer wait for the turn. `session.unsent send` advances the
  existing queue in order, and explicit Stop drops queued prompts.
- **Chat lifetime:** `session.close` archives. Only the confirmed desktop `session.delete` action permanently removes a fully archived chat tree.
- **Process lifecycle (D14):** The registry tracks CLI starts and closes through shutdown, including work whose
  session was removed or whose CLI handle was detached. It rechecks for shutdown, closure or cancellation after
  reading connector settings, before issuing hub credentials or invoking the backend.
- **Usage recovery (D55):** The session registry persists top-level usage pauses and their resume times. Parents resume two
  minutes after reset while the app is open (`settings.autoResumeParents`, on by default).
- **Events:** `session.created/updated/removed/item/tasksChanged`, `toolcall.updated`, `permission.requested/resolved`;
  publishes `hub.message` for hub delivery.
- **Talks to:** **agents** contracts/env/edit patch/subagent history, **worktrees**, **git**, **settings**, **usage**
  parsers; **hub** installs launch/limit hooks and **usage** installs its report listener.

### `agents`
- **Owns:** backend implementations and launch resolution, not session state: generic ACP profiles and Claude native
  PTY/hooks/input gate.
- **Entry / public:** `agents/index.ts` → `registerAgents({ terminals })`, `subagentHistory`; contracts
  `backend.ts` (`AgentBackend`, launch types), `launch.ts` (`resolveLaunch`, `resolveArgv`, `launcherFor`, account launch),
  `env.ts` (`agentEnv`), `editPatch.ts` (reverse patches).
- **Files:** `acp/` generic JSON-RPC process/session/permissions/options plus per-CLI profiles;
  `acp/codexHistory.ts` and `claude-native/deleteHistory.ts` erase a deleted chat from the CLI's own history (D112);
  `claude-native/` PTY session, hooks, transcripts, sub-agents, background tasks (what holds "finished" back, D126), screen gate, relaunch and attention, the guard against a `pkill` that hits every agent (D137).
  `apiKeys.ts` keeps API keys (D132): in the CLI's own store where it has one, else in `agent-keys.json` (0600), set in
  the CLI's environment at launch. What each CLI takes is `apiKey` in `packages/shared/src/domain/harnesses.ts`.
- **RPCs:** `agents.setApiKey` (desktop only; a key is never sent back), `native.attention`, `native.answer` (current
  dialog only); session/model RPCs remain in **sessions**.
- **ACP permissions:** Outside explicitly enabled Yolo, every ACP permission request goes through the approval
  queue, including requests named after Cadre hub tools. ACP provides no authenticated binding between the request
  and a specific hub operation. A Connect phone with limited access may view the request and must use the desktop to answer it.
  An adapter that asks for a real hub call can show an ACP card before the hub applies its own policy, including any
  separate spawn approval. The authenticated loopback hub route still authorizes each operation independently.
- **Events:** `native.attention`.
- **Talks to:** **terminal** (`TerminalHost`), `ctx.settings`; registers backends into `ctx.sessions`.

### `hub`
- **Owns:** hub MCP HTTP/stdio transports and per-session tokens, same-repo queries, spawn policy/queues, first-turn
  verification, delegation/handoff, reports/waits, child permission notices and all-child permission waits,
  session-limit raises/overrides, interrupted session recovery after restart and the built-in app guide.
- **Entry / public:** `hub/index.ts` → `registerHub({ worktrees, usage, devPreview })` returning `HubRuntime`; `SHIM_PATH`,
  `HUB_TOKEN_ENV`. Tool schemas are public from `packages/shared/src/hubTools.ts`.
- **Files:** `service.ts` tool dispatch (including `offer_task`, the only task tool: a suggestion the user may add, owned by sessions); `mcp.ts` MCP protocol; `http.ts`, `shim.ts`, `connections.ts`, `tokens.ts`
  transports/identity; `queries.ts`, `transcript.ts` reads; `spawns.ts`, `policy.ts` spawn queues and admission;
  `firstTurn.ts` verifies the first turn and coordinates one relaunch, failure marking and stall notices;
  `reports.ts`, `wait.ts` coordination; `limitOverrides.ts`, `limitResumes.ts` limits; `recoveryGate.ts` (one recovery dispatch at a time); `restartResumes.ts`
  interrupted standalone sessions and hub trees; `loginResumes.ts` sessions waiting for a login (D101); `inactivity.ts` children without work for 15 minutes (D102); `usageNotices.ts` account notices; `guide.ts` `app_guide`; `error.ts` tool errors.
- **Usage recovery (D50, D75):** The hub resumes paused children after a fresh usage reading shows room, or
  three minutes past the reset when no reading can come and no usage report shows the limit is still active.
- **RPCs:** `hub.spawn.list/respond`, `hub.loginDone`, `hub.autoDelegate.set`, `hub.handoff`, `hub.limitRaise.respond`,
  `hub.limitOverride.list/reset`.
- **Events:** `hub.spawnRequested/spawnResolved`, `hub.limitOverride.updated/removed`; **sessions** publishes
  `hub.message`.
- **Talks to:** **sessions**, **worktrees**, **usage** snapshot, **agents** launch contract, `ctx.settings`.

### `usage`
- **Owns:** per-provider usage store/readers, Claude status-line watcher/shim and account-limit probes.
- **Entry / public:** `usage/index.ts` → `registerUsage`, `stopUsage`; `UsageStore`, `readAcpUsage`,
  `parseUsageLimit`, `parseClaudeStatusLine`, `claudeStatusLineSetting`, `ensureShim`, usage envelope types.
- **Files:** `store.ts` aggregation/throttling; `acp.ts`, `report.ts`, `envelope.ts` report parsing;
  `claude-statusline.ts`, `claude-watcher.ts`, `statuslineShim.ts` Claude input; `account.ts` Codex/Kimi/MiniMax
  account reads; `minimax.ts` private PTY reader; `limit.ts` error-limit parsing.
- **RPCs:** `usage.snapshot/refresh`.
- **Events:** `usage.updated`.
- **Talks to:** **sessions** registry/listener, **agents** account launch, **terminal** for MiniMax PTY.

### `preview`
- **Owns:** previewable-file catalog, persisted agent-output feed, signed, sandboxed `/api/files/` responses and the
  isolated origin HTML pages run on.
- **Entry / public:** `preview/index.ts` → `registerPreview`, `walkFiles`, `linkedKind` (source text for direct links).
- **Files:** `files.ts` signed route; `pages.ts` HTML page server (one folder per opened page); `kinds.ts` preview type/safety classification.
- **RPCs:** `preview.list/locate/url/page`.
- **Events:** `preview.output` when a file is recorded, `preview.changed` when the list changes,
  `preview.missing` with the files an open page did not get; consumes
  `toolcall.updated`, `session.updated` and `session.removed`. Completed commands use a bounded checkout scan.
- **Talks to:** **git**, **sessions** `chatFile` (the file behind a chat link), `ctx.repos`, `ctx.sessions`.

### `devserver`
- **Owns:** `.cadre/run.json` configs, explicitly started processes/logs, detected external servers and isolated
  ticketed preview proxies. Running servers follow the selected folder and its direct ancestors up to three levels.
- **Entry / public:** `devserver/index.ts` → `registerDevServer({ agentProcesses, preview })` returns `interact` for the hub. Only live proxies for servers running inside the calling checkout qualify. `../previewPort.ts` carries a bounded request to the desktop and cancels it on disconnect. Also exports `childEnv`.
- **Files:** `runconfig.ts` config IO; `detect.ts` external server discovery with `windows.ts` for Windows listener directories; `proxy.ts` isolated origin/cookie proxy.
- **RPCs:** `devserver.configs/saveConfigs/state/start/stop/logs/logTail/takeOver`.
- **Events:** `devserver.state/log` and desktop-only `devserver.activity` (request identity and phase, never typed text). Managed snapshots and known-proxy tickets skip external discovery. Agent ownership and stop still require a fresh external check.
- **Talks to:** **worktrees** checkout roots, **sessions** `agentProcesses` (a server an agent started outside the workspace
  is listed too), `ctx.repos`.

### `terminal`
- **Owns:** desktop-only node-pty shell terminals, scrollback snapshots and Claude-native terminal adoption.
- **Entry / public:** `terminal/index.ts` → `registerTerminal` returning `TerminalService`; `TerminalHost`,
  `spawnPty`, `ptyEnv`, `Pty`, `AdoptOptions`.
- **Files:** `service.ts` terminal registry/lifecycle; `pty.ts` sanitized PTY launch; `command.ts` foreground command launch with exit status. Completed commands retain scrollback, and retries replace the previous command tab.
- **RPCs:** `terminal.list/open/run/write/resize/close/snapshot`.
- **Events:** `terminal.opened/data/exit` (desktop only).
- **Talks to:** **git** for initial branch/status, `ctx.repos`; **agents** adopts native PTYs; **usage** spawns a
  private MiniMax PTY.

### `remote`
- **Owns:** Tailscale/Cloudflare processes, pairing/device tokens, desktop-only notification consent per device (off until granted, including legacy pairings), per-device notification preferences,
  native APNs registrations and push notifications. Tunnels retry with backoff; the daemon
  opens and connects Tailscale once per run when it is down (D78).
  Native sends use the current `remote.pushRelayUrl`. A 403 drops the registration so the phone can renew it on reconnect.
- **Entry / public:** `remote/index.ts` → `registerRemote` (returns its stop, and `room`: Connect on this computer for **account**), `ConnectRoom`, `ConnectPhone`, `mockRunner`.
- **Files:** `service.ts` remote state; `provider.ts`, `proc.ts` provider/process contracts;
  `tailscale.ts`, `cloudflare.ts`, `serve-supervisor.ts` tunnels; `devices.ts`, `words.ts` pairing;
  `connect*.ts`, `network.ts` the managed relay (see Connect below);
  `notify.ts` what calls the user; `apns.ts` relay signing and AES-256-GCM alerts; `activity.ts` minimal ActivityKit pushes (one card per session tree, D121); `gather.ts` waits for more news before either sends (D123); `fake.ts` dev/QA provider double.
- **RPCs:** `remote.status/providers/enable/disable`; `connect.*` (desktop only); `pairing.start/list/confirm/cancel` (desktop only);
  `devices.list/revoke/unpairSelf/setAccess`; `devices.access.get/set`; `devices.identify` (a phone says what it is called among the devices of a subscription); `devices.notificationPreferences.get/set`; `push.status`; `push.native.registration/register/summary/activity`.
- **Events:** `remote.status`, `settings.changed` after saving the provider, `connect.changed`, `pairing.pending/resolved`, `devices.changed`.
- **Talks to:** `ctx.auth.devices`, `ctx.repos`, `ctx.sessions` and session/permission/spawn events for push (when it
  calls the user: D104), **hub** for which requests a parent agent may answer.

### `account`
- **Owns:** the optional account on this computer: one sign-in at a time, its loopback port, the session in
  `<dataDir>/account.json`, and when the account service is asked about it. Also the account's subscription to Connect: its
  devices, and the proof that Connect gets (`<dataDir>/subscription.json`). Nothing else in the app may need an account.
- **Entry / public:** `account/index.ts` → `registerAccount` (returns its stop), `accountDeps`, `AccountDeps`.
- **Files:** `service.ts` states, sign-in and sign-out; `questions.ts` when the service is asked and what its answers
  change; `listener.ts` the port that waits for the browser, and
  for how long; `api.ts` the HTTPS calls and what each answer means; `store.ts` the only writer of `account.json`;
  `subscription.ts` what the window sees and does about the subscription; `proof.ts` (`Places`) who has a place, the proof and when
  to ask for it, the only writer of `subscription.json`; `subscriptionApi.ts` what those answers mean; `device.ts` what a
  device, a room and an account are called.
- **RPCs:** `account.status/refresh/signIn/signOut`, `account.subscription`, `account.subscription.check`, `account.subscribe`,
  `account.subscribe.cancel`, `account.devices.add/remove` (all desktop only). `signOut` is also Cancel. Without the desktop app
  what reads answers null and what acts fails with `unsupported`.
- **Events:** `account.changed` (desktop only, carries nothing: read `account.status`).
- **Talks to:** **remote** for the sealer and for `ConnectRoom`, which `modules/index.ts` passes on. `daemon.ts` stops it beside remote access, before it waits
  for the agents. See Account below.

### `skills`
- **Owns:** shared skill discovery/linking, instruction import inspection/fixes and Claude plugin reads.
- **Entry / public:** `skills/index.ts` → `registerSkills`; `claudePlugins`, `pluginMcpServers`, `ClaudePlugin` type.
- **Files:** `scan.ts`, `paths.ts` skill roots/discovery; `link.ts` Claude links/git excludes;
  `instructions.ts`, `frontmatter.ts` instruction/skill parsing; `plugins.ts` installed plugin reads.
- **RPCs:** `skills.list/link/unlink/instructions/instructions.fix`.
- **Events:** none.
- **Talks to:** **git**, `ctx.repos`; **knowledge** reads its plugin exports.

### `knowledge`
- **Owns:** read-only agent tool/harness capabilities, sanitized CLI import drafts and Claude project memory CRUD/share.
- **Entry / public:** `knowledge/index.ts` → `registerKnowledge`; no contract exports.
- **Files:** `tools.ts` built-in/MCP/plugin tools, `configSources.ts` CLI configuration readers, `import.ts` sanitized discovery; `memory.ts` memory files and appending a summary to AGENTS.md. A read error leaves AGENTS.md untouched.
- **RPCs:** `agents.tools`, desktop-only `agents.mcpImport`, `memory.list/save/delete/share`.
- **Events:** none.
- **Talks to:** **skills** plugins, `ctx.repos`; the connector list is passed in from `modules/index.ts`.

### `automations`
- **Owns** local schedules, the saved automations and the latest 100 runs in `automations.json` (mode 0600).
- **Entry** `automations/index.ts` registers desktop-only `automations.list/save/remove/run/proposals/respond` and publishes
  `automations.changed` and `automations.notice` to desktops. A notice is sent only for a run that started no session.
- **Timing** Interval schedules use elapsed hours. Daily, weekly and monthly schedules follow the local calendar.
  An overdue schedule runs once on startup. `automations.run` (Run now) starts a session at once and leaves the schedule as it is.
  Edits, removal and shutdown invalidate a run under way.
- **Input** An automation has one optional `integration`: the exact name of an MCP server in Integrations. The daemon reads no
  issues itself. A run gets every integration that is on, and the picked one is where the agent starts
  (`automationPrompt` in shared). A server that is not connected or is off stops the run with a `problem`, and so does a
  key that was turned away.
- **Agent drafts** `proposals.ts` keeps one unsaved draft per chat in memory. The hub reaches it through the returned
  `AutomationAgentAccess` (`overview`, `propose`), never `automations.save`. A new draft from the same chat replaces the
  old one, whose id then conflicts. `automations.proposals/respond` are desktop-only: `respond` with an input saves
  through the same checks as the editor, without one it dismisses. `overview` names connections and missing access,
  never a credential.
- **Sessions** `startSession.ts` turns a due run into a normal session through `SessionsRuntime.create`: the job's
  repository, agent and name, in its own worktree while the repository is busy. The run and its next time are saved first,
  so a crash never repeats it. The job's own approval mode applies, else the default from Settings. A run is
  `starting`, `started` (with the session id; the session's own state says the rest) or `failed` (with a `problem`).
- **Old files** `stored.ts` upgrades a file from before D130 when it is read: a source and its project become a line in the
  prompt and, where a matching server is connected, the integration of today; a preview run is dropped; a run that was
  starting when the app closed becomes a failed run.

### `connectors`
- **Owns:** `connectors.json` (mode 0600, one writer): the MCP servers the user connected in the app or locally by CLI, with their
  env/header values. One switch per server: it is on for chats and automations alike. Explicit selections restrict a session to its chosen servers. A server whose key was turned away is marked `keyRejected`. Never writes a CLI's own config.
- **Entry / public:** `connectors/index.ts` → `registerConnectors` → `Connectors` (`list()`, values left out, `keyWorks()` for one server, and `propose()` for agent drafts).
- **Files:** `store.ts` validation, save/merge rules (a value sent as `null` is kept), public and launch shapes, and
  the shared `canLaunchConnector` check.
  `file.ts` owns reads and atomic writes for both the daemon and `cli.ts` (`npm run connectors`). Writers hold
  `connectors.json.lock` across the read and update. Each agent launch reads the current file directly.
  Manual edits, draft tests and removals verify the reviewed revision under the lock. The daemon watches
  atomic replacements and publishes a new opaque revision when a connector or its credentials change.
  `legacy.ts` upgrades a file from before D130 when it is read: a second switch for automations becomes `enabled`, and a
  server that came with a plugin becomes an ordinary connector with its key.
- **RPCs:** `connectors.list` (device sees summary metadata), `connectors.save/setEnabled/remove/test/proposals/respond` (desktop). `setEnabled` is the one switch. `test` connects to one
  server on explicit request (`probe.ts`: MCP handshake and tool list; a command is started, then stopped, and any
  still running is killed on `ctx.onStop`) and answers with a `ConnectorCheck` in plain words (D69). A setup line
  (`setupCommandProblem` in shared: chained or installing commands) is refused on save and never launched (D72).
- **Events:** `connectors.changed` (public connector configuration, with summaries for phones),
  `connectors.proposals` (desktop only, in-memory chat reviews).
- **Talks to:** `sessions.setIntegrations` (read at each start; backends map `McpServerLaunch` from
  `agents/backend.ts`: `agents/acp/mcpServers.ts`, `claude-native/settings.ts` `buildMcpConfig`); **knowledge**
  gets `list` from `modules/index.ts` for the tool list.

### `settings`
- **Owns:** validated `settings.json` (one writer), first-run repository discovery. Desktop onboarding completion and the reserved analytics preference are saved here. Crash-report consent belongs to the Electron main process.
- **Entry / public:** `settings/index.ts` → `registerSettings`, `SettingsStore`.
- **Files:** `store.ts` atomic settings state; `validate.ts` patch validation; `discover.ts` first-run scan/init.
- **RPCs:** `settings.get/set`, desktop-only `settings.prompt.list/respond`, `hub.kimiAgentApproval.set`, `repo.discover/init`.
- **Events:** `settings.changed`, desktop-only `settings.prompt.changed`, `repo.updated` after init.
- **Prompt review:** The hub's `propose_prompt` creates a pending revision in memory. Each revision has a fresh
  request ID. Only a desktop Apply writes the proposed text, preserving the enabled flag. The settings write
  queue expires competing proposals when a prompt changes. Restart clears pending requests.
- **Talks to:** **git**, `ctx.repos`; every module may read `ctx.settings` but only this module writes it.

## Infrastructure and runtime edges

`../core/`: `config.ts` packaged/env config; `context.ts` `DaemonContext`; `router.ts` access + zod dispatch;
`events.ts` bus; `errors.ts` typed RPC failures; `log.ts` logging; `paths.ts` confinement/home/Claude paths;
`jsonFile.ts` atomic serialized writes; `signing.ts` signed URLs/secret comparison; `shellPath.ts` installed-app PATH;
`fileMime.ts` HTTP content types.

`../server/`: `http.ts` static UI/CSP/host checks/module routes; `ws.ts` hello/auth/RPC/event fan-out and
`events.subscribe` (topics, and which sessions' items to send); `eventQueue.ts` holds back streaming
updates for phones; `auth.ts` Origin policy, device authority and pairing hello.

Runtime edges without construction imports: hub → `sessions.setHubLauncher` / `setHubLimitReader`; usage →
`sessions.setUsageListener`; connectors → `sessions.setIntegrations`; remote → `auth.devices`. Sessions' sub-agent
backfill reads Claude files through `SubagentHistory`, passed by `daemon.ts` as `LiveRegistryDeps.subagentHistory`.

Adding a module: create `<name>/index.ts` with `register<Name>`, add its RPC table in shared, call it from
`modules/index.ts`, stop children in `ctx.onStop`, and add a section above.

## Env policy for child processes

The daemon's own `CADRE_*` vars configure the app, not the agents it starts: `CADRE_PACKAGED=1` makes the app refuse
mock agents, and `CADRE_DESKTOP_TOKEN` lets a holder talk to the daemon as the desktop. No agent or terminal child
inherits them. `agents/env.ts` (`agentEnv`) drops every `CADRE_*` var except `CADRE_HUB_TOKEN` and
`CADRE_HOOK_TOKEN` (`AGENT_APP_ENV_VARS` in shared); `terminal/pty.ts` (`ptyEnv`) drops all of them. Dev-server
children use `devserver/index.ts` `childEnv`, which drops them too.

## Connect (the managed relay)

Connect is off until the user turns it on. Until then nothing is sent to our servers. The contract with the relay is
`apps/connect/PROTOCOL.md` in the backend repository. The relay is not trusted: it can delay, drop and repeat, but
no reply of its can pair a phone, widen its access or read a message.

`main.ts` passes `DaemonHost.connect` only when Electron started the daemon, because only Electron can seal the
account ([`connectVault.ts`](../../../../apps/desktop/src/connectVault.ts)). Without it `connect.status` is `null` and
the UI shows nothing. There is no environment switch and no plaintext fallback.

| File | Owns |
|---|---|
| `remote/connect.ts` | `ConnectService`: the account, the sealed record (`<dataDir>/connect.json`) and one link per phone |
| `remote/connectPairing.ts` | The open QR, from drawing it until both screens showed the same words |
| `remote/connectPlan.ts` | Whether Connect asks for a subscription, and whose: its own, or that of the account |
| `remote/connectRelay.ts` | The HTTPS calls. Checks and bounds every reply. Errors carry a status and nothing else |
| `remote/connectVault.ts` | The daemon's side of the private vault port |
| `remote/network.ts` | Notices another address or a resumed computer, so links are dialed again at once |
| `server/connect.ts` | One phone's socket: grant, Noise channel, renewal in place, text ping, redial and backoff |

**Rules**
- 401 ends the account on this computer, 410 ends one phone, 402 waits for a subscription. Then Connect is asked once
  what it needs, because one phone without a place gets a 402 too. After any other failure the
  pairing stays and the link tries again. A 410 is followed by one account request, because a recovery on another
  computer also ends the routes.
- Removing a phone ends its authority here first. The relay is told afterwards and again until it answers. Other
  phones notice nothing. Turning off works the same way for the whole account.
- A phone is pinned only after its proof was checked with the secret in the QR. The code it sends is derived from that
  secret and valid for that peer alone. The word comparison is still required. A pairing nobody confirmed is dropped at
  the next start.
- Never put a session, recovery code, QR secret, grant, route or key in a log, error, event or status. `connect.pair`
  returns the QR text for the open panel and `connect.recoveryCode` answers the explicit copy action.

**Access.** A Connect phone has `full` access (what the same phone may do over Tailscale) or `limited` (the lists in
`shared/connectAccess.ts`: read, reply and stop). `remote/devices.ts` stores it on the device record. The desktop changes
it with `devices.setAccess`, the phone with `devices.access.set` unless the desktop locked it. The router, `server/ws.ts`
and `session.prompt` read it again for every request, event and waiting message. Restrictions apply immediately.
A grant or unlock takes effect only after a successful write.
Desktop-only methods and topics stay closed in both. A message sent with `limited` access goes only to a reviewed ACP
backend in a confirmed Ask, Plan or Accept edits mode, and a mode change cancels it. One sent with `full` access follows
the rules of every paired device. Either is dropped when the phone was removed. A Connect message that still waits when
the app closes becomes `not-sent`.

**Content.** One encrypted message holds up to 16 MiB. `core/connectPolicy.ts` keeps the newest 12 MiB of a transcript
and replaces a single item above 8 MiB. Live events and snapshots share one ordered lane, so an event never overtakes the
transcript it follows. Files, diffs and messages with images take the bulk lane and do not hold up the chat. Connect has
no HTTP: `session.fileData` returns a signed session image or file in pieces of 4 MiB, with the checks of the HTTP routes.
`git.trackedDiff` returns up to 4 MiB for a literal path. `session.listPage` returns 512 KiB of summaries at a time.
Native alerts for Connect phones have no answer buttons, because those answer over a direct connection.

Test with `packages/daemon/test/support/connectRelay.ts` (a relay and a phone on loopback) and
`connectComputer.ts`. Never test against a deployed relay.

## Account

Optional. Nothing is read, sent or written before the window calls one of its methods, unless this computer uses the
account's subscription or Connect says that it needs one (see below). The UI says nothing about accounts
until `available`, unless something of a sign-in is on this computer.

1. `account.refresh` (Settings or its Account page was opened) reads the public list of open apps, at most once an hour.
   `available` says whether this app is in it. `account.signIn` refuses otherwise, with `conflict`: `unsupported` says that
   this computer can't keep a session safely.
2. `account.signIn` checks the protected storage, listens on a free port of 127.0.0.1 and then returns the link.
   The UI opens it in the browser. A new sign-in ends the one before, also while that is being saved. Somebody who is
   `in` stays, and the new one is refused.
3. The page posts `code` and `state` to `/signed-in` and gets a 204, so the browser stays on that page, which says what
   comes next. Every other call gets a 404 and changes nothing. The wait ends
   after an hour, on `account.signOut` with its number and when the app closes. The hour is measured on a clock that nobody can set and that
   goes on during sleep. Whoever notices first that it is over, a call to the port, the status or the timer, ends the wait
   once and tells the window.
4. The daemon exchanges the code together with its verifier, seals the session and writes it. Only then is the state
   `in`. A session that arrives and cannot be kept is ended at the service, once. Nothing is sent a second time.

**Rules**
- Each press of Sign in takes a number before it waits for anything, and that ends the sign-in before it, as Cancel
  would. The sign-in has that number while it waits, is saved, is `in` and is removed (`leaving`). What the file already
  had when the daemon started gets one too. The number lives in this process only, begins anywhere and says nothing about the account.
- `account.signIn` returns the number, `account.status` shows it, and `account.signOut` names it. One that is over is refused
  with `conflict`, so a button, a question or a retry about one sign-in never ends the next one, even if the window has not
  heard of that yet. A window counts an arrival only when the number that is `in` is the one it started. If the connection
  goes before the number comes, no window counts that sign-in: it arrives without the film, and no window comes forward.
- The last press about a sign-in wins. Before its save begins, nothing of it is on disk and what was saved stays. During the
  save the service is told at once, the save is finished and removed again, and the state goes from `finishing` to `leaving`
  without an `in`. What that save replaced, something `locked`, is gone then.
- What is saved is opened, replaced and removed in turns (`#inTurn`). Closing finishes a save and a sign-out that have begun
  and throws away everything else.
- Never put the session, verifier, code or account ID in a log, error, event, status or argument. Only the link goes to
  the window. The account ID is sealed with the session and stays in the daemon: devices are named with it.
- Signing out tells the service once, at once if the session is known, and removes the session here. Meanwhile the status is
  `leaving`. If the disk refuses, the call fails and the status stays `leaving` and `stuck`, for every window, until a later
  write removed it. The next refresh, sign-in or sign-out tries that without opening it, and a sign-in is refused if the
  disk still refuses. One that waits or is being saved already, over something `locked`, does not hide it before it is on
  the disk in its place. A restart before that finds it again. Without a network the session stays in the person's list on
  the website.
- When the service ended the session and the disk keeps it, the next write removes it too. After a restart the service says
  401 again at the next question, and that is enough, so the window is not told about it.
- Closing waits for the disk at most 3 seconds altogether, and then at most 1.5 seconds for the service to hear of a
  sign-out. The desktop app gives the daemon 5.
- The service is asked about a session only from `account.refresh` (and once by a version that did not keep the account ID), when the last good answer is a day old. Failures in a
  row pause it for 1, 5 and 30 minutes, then a day, also across restarts. Each pause begins when the answer came, however
  long the disk then takes, or with the question if none came before the app closed. A clock that went back starts it
  anew. Only its own 401 with `session` signs out. Questions at once share the one for the list, and the one about the account if it is about the same session.
- New details and the time of their answer are saved in one write. If that fails, the window shows them until the app
  closes, `stale` and with the time of the last saved answer, and the service is asked again after a day.
  A disk that refuses that note too does not keep the pause, so after a restart the service can be asked sooner.
- In `account.json` the session, the address (masked by the service), the way and the account ID are sealed together. Not sealed: the times
  of the last questions and answers, the failures in a row, and whether the public list names this app (`list.open`, so
  that `available` is known without asking) and that something is sold (`list.selling`, only if so).
- `account.changed` comes after the state it is about, and once when `available` changes, whatever changed it.
- Whether the list has to be asked for is decided in the turn that notes the question, after the file was read if that is
  possible at all. What a disk gives late counts for that and for the account in the same look.
- Every write of the file takes its turn in the store (`#write`), with the read it needs if nothing was read yet. A plain
  read (`load`) goes beside the turns, so one that hangs holds up none of them. Of two reads at once the first counts.
- Once a removal is owed, whatever read succeeds later writes that removal, whatever it was for, also after closing and
  after the 3 seconds. A plain read takes one turn for that. Closing waits for the reads too.
- Once the app closes, the store (`close`) starts no read and no note any more, also none that waits for its turn. What
  still reads the file by then writes nothing but a removal that is owed, with what had counted before. Only a sign-in
  that is being saved and a removal still go on, also when a disk that hangs lets go after the 3 seconds. A removal reads
  the file first if nothing could before.
- Only a missing file is an empty one. One that can't be read blocks writing and is tried again by the next action. What is
  known by then is added to it, and a guess never replaces what it says. One that is not ours, or does not open, stays
  until a new session is saved or somebody signs out (`locked`, which goes before `unfinished`, so that its number and
  Sign out are always there). A bad time or count never costs the session.
- Only the installed desktop app keeps the file: it starts the daemon with `--keep-account`. An unpackaged Electron shell
  shares its folder, so that daemon keeps everything in memory. A daemon on plain Node (`npm run dev`) has no account.

### The subscription

Connect can need a subscription of the account, for three devices, computers and phones together. Nothing is asked, kept or
shown about one while the public list does not say that something is sold. Everything about money happens on the website:
`account.subscribe` returns the page, with a mark that tells it which account this computer has.

- The daemon asks the account service for a proof and brings it to Connect. Connect keeps it until it ends, so nobody is cut
  off because a service is silent. Only the service's own word says that nothing is paid. Everything else is a pause that grows
  to an hour, and the window hears `silent` and until when Connect works.
- Every change of the phones that Connect gets is a new proof. What belongs to one proof never changes, also when it is sent
  again. One request at a time.
- The list is saved with the room that took its proof (`brought`). Without one, after a restart or once Connect was turned off
  and on, a new proof is asked for and brought at once. Connect's own no is not asked about again in the same run.
- Only a person adds a device: somebody subscribes or wants Connect here, pairs a phone, or says which device goes. When the
  answer to an addition is lost, or there was no place for it, the list is read, and the addition is never sent again by itself.
- A phone gets a place by itself once, when it is paired. For another account, the phones that are here already are not new.
  If somebody removes one of them while the free places are still being given after subscribing, the rest wait to be added.
- A phone that has not said what it is called has a name that is made from its key. When it says it, the new name takes the
  place of the other one, and only while the list still has that. A list without it is accepted.
- A proof is replaced after about a day, and a shorter one half an hour before its end, counted by how long it lasts and not by
  this computer's clock. The same end is not asked for again until it is over. Nothing is polled: a timer looks at the clock
  every five minutes, because it stands still during sleep.
- The window asks when somebody opens Settings (at most once an hour), has just signed in, presses Retry or comes back from
  the browser.
- `<data folder's parent>/Cadre Device/device.json` names this computer, once for Cadre and Cadre Beta. It says nothing by itself.

Test with `packages/daemon/test/support/soldService.ts` (the service in the process, on a made-up clock) and
`account-connect.test.ts` (with the real Connect module).

Test with `packages/daemon/test/support/accountService.ts` (the service and a browser on loopback). Never test against
the deployed service. `accountExamples.ts` holds the agreed examples. With the service's own example files at hand, set
`CADRE_ACCOUNT_CONTRACT` to their folder and run `account-contract.test.ts` to compare them. `account-pairs.test.ts` runs
every two things that can happen at once in every state, also on a disk that refuses once, twice or always. Add a new state
or action there.

The daemon entry point forwards bounded errors through the Electron utility-process port while the shell
allows crash reporting. The existing handlers still log locally and keep the daemon running.

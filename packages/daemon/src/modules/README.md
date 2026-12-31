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

### `plan`
- **Owns** versioned personal notes, to-dos, import identities and agent access in the desktop data directory.
- **Public** `plan/index.ts` exports registerPlan, PlanStore and pollImports. See [automatic imports](plan/README.md) for the read and commit contract, trust boundary and recovery. Paired devices can read and edit notes and to-dos, promote items and edit Board cards. Access management, column changes and issue imports stay on desktop. Missing repository links preserve existing assignments on edit. An explicit null unlinks them. Sessions owns the personal Board and transfers between boards within one revision-checked write.
- **Writes** validate revisions inside a queue and publish only after atomic persistence. Promotion records its target before requesting an idempotent card from sessions. Git owns read-only issue lookup.
- **Access** defaults to none per section, with a separate board level for each repository. Hub checks the daemon policy for each call. The grants govern Cadre tools. They do not sandbox processes with arbitrary filesystem access.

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
  `sessionTasks.ts` coordinates task offers, edits, archive, restoration, chat links and publication through the single write queue in `store.ts`.
  `repoTasks.ts` owns repository identity, revision and merge rules, file shape and migration. `backendCatalog.ts` probes/models;
  `revertEdit.ts` edit reversal; `subagentBackfill.ts` CLI child backfill; `waiters.ts` hub waits;
  `autoResume.ts` top-level usage-limit timers;
  `deleteArchived.ts` deletion; `chatFiles.ts`, `localFiles.ts`, `images.ts` signed file/image access.
  `memoryGuard.ts` memory policy (sleep idle, stop leftovers, restart over the stop limit); `agentProcesses.ts`
  what each agent holds and stopping what a closed CLI left (`agent-processes.json` survives a crash);
  `processLedger.ts` pure attribution of processes to an agent by parent id and process group (D77).
- **RPCs:** `agents.list/models`; `session.imageUrl/fileUrl/list/get/create/listTasks/setTask/archiveTask/restoreTask/deleteArchivedTasks/dismissTaskOffer/deleteTask/prompt/cancel/close/retry/archive/delete/setEffort/setModel/setMode/revertEdit/external.list/resume/unsent`;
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
  `backend.ts` (`AgentBackend`, launch types), `launch.ts` (`resolveLaunch`, `launcherFor`, account launch),
  `env.ts` (`agentEnv`), `editPatch.ts` (reverse patches).
- **Files:** `acp/` generic JSON-RPC process/session/permissions/options plus per-CLI profiles;
  `acp/codexHistory.ts` and `claude-native/deleteHistory.ts` erase a deleted chat from the CLI's own history (D112);
  `claude-native/` PTY session, hooks, transcripts, sub-agents, screen gate, relaunch and attention.
- **RPCs:** `native.attention`, `native.answer` (current dialog only); session/model RPCs remain in **sessions**.
- **ACP permissions:** Outside explicitly enabled Yolo, every ACP permission request goes through the approval
  queue, including requests named after Cadre hub tools. ACP provides no authenticated binding between the request
  and a specific hub operation. Connect clients may view the request and must use the desktop to answer it.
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
- **Files:** `service.ts` tool dispatch (including `offer_task`, nonblocking creation or scope suggestions owned by sessions); `taskTools.ts` revision-checked task updates; `mcp.ts` MCP protocol; `http.ts`, `shim.ts`, `connections.ts`, `tokens.ts`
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
- **Owns:** previewable-file catalog, persisted agent-output feed and signed, sandboxed `/api/files/` responses.
- **Entry / public:** `preview/index.ts` → `registerPreview`, `walkFiles`, `linkedKind` (source text for direct links).
- **Files:** `files.ts` signed route; `kinds.ts` preview type/safety classification.
- **RPCs:** `preview.list/locate/url`.
- **Events:** `preview.output` when a file is recorded, `preview.changed` when the list changes; consumes
  `toolcall.updated`, `session.updated` and `session.removed`. Completed commands use a bounded checkout scan.
- **Talks to:** **git**, `ctx.repos`, `ctx.sessions`.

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
- **Owns:** Tailscale/Cloudflare processes, pairing/device tokens, desktop-only notification consent per device (off until granted, including legacy pairings), per-device notification preferences, VAPID
  keys/subscriptions, native APNs registrations and push notifications. Tunnels retry with backoff; the daemon
  opens and connects Tailscale once per run when it is down (D78).
- **Entry / public:** `remote/index.ts` → `registerRemote`, `mockRunner`, `manifest`, `isPushEndpoint`.
- **Files:** `service.ts` remote state; `provider.ts`, `proc.ts` provider/process contracts;
  `tailscale.ts`, `cloudflare.ts`, `serve-supervisor.ts` tunnels; `devices.ts`, `words.ts` pairing;
  `notify.ts`, `webpush.ts` Web Push; `apns.ts` relay signing and AES-256-GCM alerts; `activity.ts` minimal ActivityKit pushes (one card per session tree, D121); `fake.ts` dev/QA provider double.
- **RPCs:** `remote.status/providers/enable/disable`; `pairing.start/confirm/cancel`;
  `devices.list/revoke/unpairSelf`; `devices.notificationPreferences.get/set`; `push.vapidKey/subscribe/unsubscribe/status`; `push.native.registration/register/summary/activity`.
- **Events:** `remote.status`, `pairing.pending/resolved`, `devices.changed`.
- **Talks to:** `ctx.auth.devices`, `ctx.repos`, `ctx.sessions` and session/permission/spawn events for push (when it
  calls the user: D104), **hub** for which requests a parent agent may answer; installs the PWA manifest route.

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
- **Files:** `tools.ts` built-in/MCP/plugin tools, `configSources.ts` CLI configuration readers, `import.ts` sanitized discovery; `memory.ts` memory files and sharing.
- **RPCs:** `agents.tools`, desktop-only `agents.mcpImport`, `memory.list/save/delete/share`.
- **Events:** none.
- **Talks to:** **skills** plugins, `ctx.repos`; the connector list is passed in from `modules/index.ts`.

### `automations`
- **Owns** local schedules, the latest 100 prepared inputs and issue-read credentials in `automations.json` (mode 0600).
- **Entry** `automations/index.ts` registers desktop-only `automations.list/save/remove/preview/access` and publishes
  `automations.changed` and `automations.notice` to desktops. Only access flags leave the daemon for credentials.
- **Timing** Interval schedules use elapsed hours. Daily, weekly and monthly schedules follow the local calendar.
  An overdue schedule runs once on startup. A preview leaves the next scheduled time intact.
  Edits, removal, credential replacement and shutdown invalidate in-flight reads.
- **Input** `issues.ts` uses the existing GitHub CLI reader or reads up to ten pages from Sentry, stopping when a
  page link points at a page already read. Each issue list is clipped at 24,000 characters, never inside a character.
  MCP access uses the shared `automationConnectorNames` and `canLaunchConnector` checks.
- **Sessions** `startSession.ts` turns a due run into a normal session through `SessionsRuntime.create`: the job's
  repository, agent, name and connector scope, in its own worktree while the repository is busy. The run and its
  next time are saved first, so a crash never repeats it. Issue sources do not inherit Yolo. A preview starts
  nothing: Continue in chat opens a draft for the user to review and send.

### `connectors`
- [Cadre plugins](connectors/README.md) use the same lock and file. `plugins.ts` owns the installed packages,
  revision checks, bundled server projections and prompt text. Desktop RPCs `plugins.list/save/test/remove` and
  `plugins.changed` expose public manifests. Session delivery takes guidance from the same launch snapshot.
- **Owns:** `connectors.json` (mode 0600, one writer): the MCP servers the user connected in the app or locally by CLI, with their
  env/header values. Checks chat and automation grants independently on each launch. Explicit selections restrict a session to its chosen servers. Plugin servers are chat-only. Never writes a CLI's own config.
- **Entry / public:** `connectors/index.ts` → `registerConnectors` → `Connectors` (`list()`, values left out, and `propose()` for agent drafts).
- **Files:** `store.ts` validation, save/merge rules (a value sent as `null` is kept), public and launch shapes, and
  the shared `canLaunchConnector` check for both chat and automation scopes.
  `file.ts` owns reads and atomic writes for both the daemon and `cli.ts` (`npm run connectors`). Writers hold
  `connectors.json.lock` across the read and update. Each agent launch reads the current file directly.
  Manual edits, draft tests and removals verify the reviewed revision under the lock. The daemon watches
  atomic replacements and publishes a new opaque revision when a connector or its credentials change.
- **RPCs:** `connectors.list` (device sees summary metadata), `connectors.save/setEnabled/remove/test/proposals/respond` (desktop). `test` connects to one
  server on explicit request (`probe.ts`: MCP handshake and tool list; a command is started, then stopped, and any
  still running is killed on `ctx.onStop`) and answers with a `ConnectorCheck` in plain words (D69). A setup line
  (`setupCommandProblem` in shared: chained or installing commands) is refused on save and never launched (D72).
- **Events:** `connectors.changed` (public connector configuration, with summaries for phones),
  `connectors.proposals` (desktop only, in-memory chat reviews).
- **Talks to:** `sessions.setIntegrations` (read at each start; backends map `McpServerLaunch` from
  `agents/backend.ts`: `agents/acp/mcpServers.ts`, `claude-native/settings.ts` `buildMcpConfig`); **knowledge**
  gets `list` from `modules/index.ts` for the tool list.

### `settings`
- **Owns:** validated `settings.json` (one writer), first-run repository discovery.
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

## Optional Connect transport (unreleased)

`DaemonHost.connect` accepts a previously provisioned host. For **local simulation only**, an unpackaged
Electron harness can call `installLocalBeta({ desktop, open })` before importing daemon main. Supply the
operator-approved desktop session and a loopback dialer. Main supplies the encrypted vault over the
private utility port. In-process tests can inject `DaemonHost.beta` with a fake vault instead.

Unpackaged Electron can opt in to the complimentary managed relay with `CADRE_CONNECT_PRIVATE_BETA=1`.
[`connectBeta.ts`](../connectBeta.ts) consumes the operator's one-use desktop code through the
[private invite file](../../../../apps/desktop/README.md#private-connect-beta) and seals the account and session
in `connect-beta-account.json` using Electron safeStorage. A boot with no account and no valid invite sends no
request. [`betaAccount.ts`](../betaAccount.ts) authenticates desktop redemption, claim, grant and revoke at the fixed
HTTPS beta API. A validated grant opens the existing WSS transport. Self-managed access works independently.

`remote/enrollment.ts` owns the desktop link. Only the desktop can call `connect.enrollment` and subscribe
to `connect.changed`. Copy the one-use invitation directly from the phone and check it before linking.
The desktop generates its own Ed25519 key. Its QR shows only the public computer ID for the phone owner
to verify in person. `pairing.start` with `connect: true` scopes the short-lived code to the invited peer.
Local word confirmation is mandatory. Restart restores only a paired and still enrolled device. Removal
withdraws local device authority first. A transient revoke failure keeps the sealed route for retry. An invalid
account session still permits local removal, though the relay may retain the route. An authenticated HTTP 410
retires the pairing. Grant denial or timeout preserves local pairing. Reconnect after restoring beta access.
Start with a new phone invitation to rotate pairing keys.

Verify locally with `packages/daemon/test/beta-account.test.ts`, `packages/daemon/test/connect-beta-boot.test.ts`
and `packages/daemon/test/connect-enrollment.test.ts`. Live activation, native platform QA and independent
review remain pending.

`server/connect.ts` owns the outbound socket, handshake, retry and shutdown. `server/ws.ts` admits a
Connect caller only as a paired device. The device registry binds a separate token hash to the verified
phone peer ID. The normal desktop word comparison is required for every enrollment. Device revocation
disconnects the phone and aborts its pending authorization. The relay can interrupt a socket but cannot
assert an authenticated revocation. Self-unpair invalidates the device and
cancels its queued work immediately. The initiating socket can receive only the final removal result,
sent after writing the registry. Shutdown waits for that write and any retry. A broken socket may lose
the final response and revocation notice.

`shared/connectAccess.ts` restricts methods, events and sessions. The router and handlers enforce those
limits independently of the phone's presentation. Session delivery rechecks authority after asynchronous
startup and before a queued ACP turn can interrupt, steer or dispatch. Only a live ACP handle with a
confirmed mode matching the safe session summary can receive a Connect prompt. The ACP configuration
checks the advertised mode, its acknowledgement and any separate permission control. Missing or
conflicting evidence and mode drift block delivery until a new confirmation. The registry serializes
mode changes, blocks admission before the first wait and cancels older Connect turns even if the user
switches back. A rejected queued prompt becomes `not-sent`. Pending Connect sends do not resume from disk.
A turn already handed to an agent stays under the desktop's control. The desktop retains its normal session history.
Native alerts for Connect are informational. Self-managed devices keep their existing APNs actions.

`core/connectEntitlement.ts` holds the local, manually issued beta entitlements that widen a Connect caller to
`parity`: each record must name both the enrolled desktop account and one paired device. It expires within a day.
Only an unpackaged desktop with the beta switch (`envVar('CONNECT_BETA')`) set can use it. The enabled beta host refreshes the local record every second.
A missing record or a snapshot two seconds old returns the device to restricted access. RPC dispatch,
event delivery and queued prompts check current access and expiry even on an open socket. Everything
that applies to every device stays enforced: desktop-only methods and topics, device verification, revocation and
the ACP mode-confirmation checks. Attachments and oversized prompts stay refused on the route in both scopes,
because that is transport capacity rather than authority: an entitled caller is answered `unsupported`, while a
restricted caller keeps the reviewed `forbidden` answer the phone and the relay tests already expect.

`git.status` uses a read without a new watcher. `git.trackedDiff` returns a staged or unstaged diff up to
256 KiB for a literal path, with external diff and text conversion disabled. No arbitrary revisions or untracked
contents. `core/connectPolicy.ts` keeps a 512 KiB history tail and marks individual items above 256 KiB for
desktop viewing. A large user message with a `clientSendId` retains its ID and delivery status. A sender
without an ID must fit the escaped message and envelope in the item budget. A delta that cannot fit falls
back to a bounded full snapshot. `session.listPage` returns up to 512 KiB of summaries in stable ID order.
A session-scoped Git read checks the project and resolves the registry's current checkout. It fails if
that checkout is missing or changed. Other responses over 768 KiB
return a size error. Optional isolated Git status compression is off by default.

Use `packages/daemon/test/connect*.test.ts` with fake agents and `packages/shared/src/connect.test.ts`
for transport and traffic checks. The backend Connect guide covers the loopback integration across checkouts.
Do not enable the transport before independent security, interoperability and privacy review.

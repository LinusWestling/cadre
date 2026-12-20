# Cadre architecture

Decisions are in [DECISIONS.md](DECISIONS.md), background research in [research/](research/), and the approved screens
in [wireframes/](wireframes/). Use [AGENTS.md](../AGENTS.md) for the task → file lookup and the area READMEs below for
file-level ownership.

## 1. Process model

```
┌──────────────── Electron main (apps/desktop) ────────────────┐
│ owns no product logic. Starts the daemon, shows the window.  │
│ per-launch desktop token ──► daemon env + window URL #token  │
└───────┬─────────────────────────────────────┬────────────────┘
        │ utilityProcess.fork                 │ BrowserWindow (sandbox, contextIsolation)
        ▼                                     ▼
┌──────────── daemon (packages/daemon, Node) ──┐     ┌──── UI (packages/ui, React) ────┐
│ 127.0.0.1:<random>                           │◄────┤ same bundle on desktop + phone  │
│  HTTP: built UI, /api/health, /api/files/,   │ WS  │ talks only to /ws (+ signed     │
│        /hooks/claude/, /install              │     │ file URLs)                      │
│  WS /ws: RPC + events (one API, D8)          │     └─────────────────────────────────┘
│  children: agent CLIs (ACP stdio / PTY),     │
│  git, dev servers, tailscale serve /         │◄── phone PWA via tailscale serve or
│  cloudflared, hub MCP shim                   │    cloudflared → 127.0.0.1 (D17, D21)
└──────────────────────────────────────────────┘
```

- **One daemon per app launch.** Electron forks it as a utility process and passes `CADRE_DESKTOP_TOKEN`, `CADRE_DATA_DIR` (Electron `userData`), `CADRE_UI_DIR` and `CADRE_PORT=0`. The env names come from `APP_ENV_PREFIX` (D20). The daemon posts `{type:'ready', port}` and the window loads `http://127.0.0.1:<port>/#token=…`.
- **Lifecycle (D14).** Quitting the app sends `shutdown` to the daemon and kills it. Everything the daemon started (agent CLIs, dev servers, the tunnel, PTYs) is its child process and must be stopped in the module's `stop()`. Nothing runs after quit (verified: one SIGTERM ends Electron and the daemon).
- **Awake while remote (D47).** The daemon posts `{type:'keepAwake', on}` when remote access starts or stops. Electron main holds one `powerSaveBlocker` on macOS and Windows and releases it when remote access ends or the daemon exits.
- **Bind address.** The daemon always binds `127.0.0.1`. `tailscale serve` runs in the foreground and proxies to loopback, as does `cloudflared`. Cadre's Serve supervisor stops the CLI it launched when the daemon's pipe closes, including on an abrupt exit. Normal shutdown starts remote teardown alongside session cleanup.
- **Mock agents (dev/QA only).** With `CADRE_MOCK_AGENTS=1`, every backend launches `packages/mock-agent` instead of the real CLI, through the same code path (§7).
- **Development.** `npm run dev` runs the daemon from TS source (`node --conditions=development --watch`, Node 24 type stripping, port 4870) and Vite on 5173 with `/ws` and `/api` proxied. Vite injects that run's desktop token as `<meta name="dev-token">` in dev only. `npm run serve` runs the built daemon on 4871 and prints a `#token=` URL.
- **Builds.** `tsc` emits JS for shared, daemon and desktop (incremental, `.tsbuildinfo`). Vite builds the UI. Packaging bundles the daemon and UI, and `node-pty` gets its native rebuild for Electron's ABI.

## 2. Module map

Per-folder detail: [shared contracts](../packages/shared/src/README.md), [daemon modules](../packages/daemon/src/modules/README.md),
[UI API](../packages/ui/src/api/README.md), [UI domains](../packages/ui/src/domains/README.md),
[UI kit](../packages/ui/src/design/README.md), [tabs](../packages/ui/src/tabs/README.md),
[features](../packages/ui/src/features/README.md), [shell](../packages/ui/src/shell/README.md),
[state](../packages/ui/src/state/README.md), [mock agent](../packages/mock-agent/README.md) and
[desktop shell](../apps/desktop/README.md). Rules for working in the code: [AGENTS.md](../AGENTS.md).

```
packages/shared/src/            (uses zod; imports nothing from the workspace)
  app.ts            APP_NAME, APP_ID, APP_ENV_PREFIX, REPO_CONFIG_DIR, HUB_MCP_NAME  (D20)
  domain/           git, agents (providers/backends/modes as readonly tuples), approvals, usage, system,
                    knowledge, harnesses, desktop (DesktopBridge, UpdateEvent: preload ↔ UI contract)
  methods/<domain>.ts  one RPC table per domain: zod params + result + access ('device'|'desktop');
                    def.ts (helpers), schemas.ts (shared zod pieces)
  methods.ts        METHODS: composes the domain tables once (wire names unchanged)
  events.ts         EventMap (topic → payload), DESKTOP_ONLY_TOPICS
  protocol.ts       frames (hello/welcome/req/res/event), close codes, HTTP routes, PROTOCOL_VERSION
  hubTools.ts       hub MCP tool names + input schemas (shared by hub and mock agent)

packages/daemon/src/
  main.ts           entry (Electron utility process or CLI)
  daemon.ts         composition root: config, bus, SettingsStore, RepoRegistry, LiveSessionRegistry,
                    ServerAuth → DaemonContext; router; HTTP + WS
  core/             config (isPackaged), context (DaemonContext), router (access + validation), events (bus),
                    errors, log (console + `<dataDir>/logs/daemon.log`), paths (resolveInside, homeDir, claudeConfigDir), jsonFile (atomic serialized
                    writes), signing (Signer, secretEquals)
  server/           http.ts (static UI + CSP + host check), ws.ts (hello/auth/RPC/fan-out), auth.ts (OriginPolicy, DeviceAuthority)
  modules/index.ts  registers every module once, in order; builds the cross-module instances (one WorktreeService,
                    the TerminalService from registerTerminal) and passes them explicitly
  modules/<domain>/index.ts   entry point register<Domain>(router, ctx, opts?) + the module's public exports
    repos           repo registry, recent list, repoIdFor
    git             runner.ts (argv only, no prompts, no optional locks) · status, diff, refs, history, merge, watcher
    fs              light-editor file access (confined)
    worktrees       WorktreeService (create/list/remove), checkouts.ts (the one `git worktree list` read)
    sessions        LiveSessionRegistry (registry.ts contract; sole publisher of session.*): store, timeline,
                    approvals, prompt delivery, backend catalog, revert edit, subagent backfill, chat file
                    authorization (agent-reply references only on devices), signed streaming and persisted parent
                    limit-reset timers (autoResume.ts)
    agents          backend.ts (AgentBackend contract), launch.ts (resolveLaunch, real vs mock), env.ts (agentEnv),
                    editPatch.ts · acp/ (generic ACP client + per-CLI profiles) · claude-native/ (PTY, hooks, gate)
    hub             hub MCP server + stdio shim, spawn approval (policy.ts pure), queries, transcript, reports,
                    child limit recovery after a fresh reading (limitResumes.ts)
    usage           per-provider usage readers + UsageStore, Claude status-line shim
    preview         outputs feed + signed file URLs
    devserver       run configs, processes, detected servers, isolated preview proxy
    terminal        node-pty terminals (desktop only), TerminalHost for claude-native
    remote          tailscale/cloudflared, pairing, device tokens, web push
    skills          shared skills, instructions, Claude plugins
    knowledge       agent knowledge view: skills, instructions, memory
    connectors      MCP servers connected once in the app, handed to every harness at session start
    settings        SettingsStore (settings.json, validated, one writer)

packages/ui/src/                (imports @aieditor/shared only)
  main.tsx, state/  AppProvider (api client, repo, tab, theme), theme.ts (D29), desktop.ts (preload bridge)
  design/           component kit: tokens.css, components.css, app.css; Icon/Avatar, Modal/ConfirmModal,
                    Popover/Menu, Sheet, controls, layout, Meter, Dot; hooks/. Imports nothing from the app
  api/              client.ts (ApiClient: typed call/on, reconnect, tokens), live.ts (live stores: snapshot +
                    events), action.ts (useAction: busy + error toast), hooks.ts (useRpc, useEvent)
  domains/          sessions, agents (+ knowledge), settings, git, usage, remote, preview, terminal, onboarding:
                    data.ts hooks, pure helpers, components shared by desktop and phone
  tabs/             screens: agent (sidebar, timeline, native, hub), review, preview
  features/         screens and panels: palette, settings, remote, terminal, worktrees, onboarding,
                    phone/ (pairing, sessions, chat and approvals; file links open in a chat sheet)
  shell/            Shell, TopBar, RepoSwitcher, ProfileMenu, update/quit prompts: mounts the screens

packages/mock-agent/src/  mock ACP agent (acp/), fake Claude TUI (tui/), transport-neutral steps (scenario/),
                    canned hub (hub/); ../scenarios/ JSON stories, ../fixtures/qa/ binary QA fixtures (§7)
apps/desktop/src/   main.ts (thin composition root) · daemon.ts (daemon lifecycle) · window.ts, navigation.ts ·
                    keepAwake.ts (idle-sleep blocker, D47) · ipc.ts, menu.ts, quit.ts, shutdown.ts, updater.ts,
                    install.ts, updateReplay.ts, legacyData.ts · preload.cts (sandboxed bridge)
apps/desktop/electron-builder.config.mjs   packaging config generated from shared app constants
```

**Boundary rules.**
- Modules talk through `DaemonContext` (config, bus, log, repos, settings, sessions, auth) and the event bus. A module never imports another module's internals, only its `index.ts` and the declared contract files: `agents/backend.ts`, `agents/launch.ts`, `agents/env.ts`, `agents/editPatch.ts`, `sessions/registry.ts`, `git/runner.ts`. `npm run check:boundaries` enforces this.
- `daemon.ts` and `modules/index.ts` are the only places that construct module services; cross-module services are passed as arguments, never looked up. Run-time edges that are not imports: hub → `sessions.setHubLauncher`, usage → `sessions.setUsageListener`, remote → `auth.devices`.
- Top-level sessions resume two minutes after a usage limit resets while the app is open (D55). Sessions stores the deadline with the usage pause. The hub resumes its children after a new usage reading shows room (D50).
- Every client-visible type lives in `packages/shared`. The UI never imports from the daemon. In the UI: `design` ← `api` ← `domains` ← screens (`tabs/`, `features/`) ← `shell/`.

## 3. Daemon API contract

The whole API is typed in [`packages/shared/src/methods/`](../packages/shared/src/methods/) (one table per domain, composed in `methods.ts`) and [`events.ts`](../packages/shared/src/events.ts).

**Transport.** There is one WebSocket at `/ws`, the same for the desktop and the phone (D8).
1. The client sends `{type:'hello', protocol:1, token}` within 5 s. The token is never in the URL. A phone can send `pairing:{code, deviceName, kind}` instead.
2. The daemon answers `{type:'welcome', role:'desktop'|'device', app}`, or closes with 4401 (unauthorized), 4400 (protocol) or 4410 (revoked).
3. Requests are `{type:'req', id, method, params}`. Responses are `{type:'res', id, ok, result|error}`.
4. Events are `{type:'event', topic, data, seq}`, sent only for topics the client subscribed to with `events.subscribe`.

**Dispatch order** (`core/router.ts`), fixed and security-relevant:
1. Is the method known?
2. Does `access` allow this role?
3. Do the params pass the zod schema? (`strict()`, so unknown keys are refused.)
4. Run the handler.

A method without a handler answers `not_implemented`, so the UI can ship ahead of a module.

**Errors** are `{code, message, data?}` with these codes: `unauthorized`, `forbidden`, `bad_request`, `not_found`, `not_implemented`, `conflict`, `unsupported`, `git_failed`, `not_a_repo`, `agent_failed`, `rate_limited` and `internal`. A handler throws `RpcFailure`. Any other exception becomes `internal`, and its details are only logged.

**Method groups** (each method's access is in `methods/<domain>.ts`):

| Group | Methods | Phone (device) |
|---|---|---|
| app | `app.info`, `events.subscribe` | yes |
| repos | `repo.recent/open/get/children/forget/discover/init` | recent/get/children |
| git | Status/diff/history/refs plus staging, discard, commit, sync, branch, stash, merge and conflict writes | `status` only |
| worktrees | `worktree.list/create/remove` | list |
| fs | `fs.list/read/write` | list/read (no editor on phone, D6) |
| agents | `agents.list/models`; session list/get/create/prompt/cancel/close/retry/archive/delete, mode/model/effort, files/images, unsent, revert and external resume | yes except revert and external list/resume |
| approvals | `permission.list/respond/answer` | yes (D7) |
| hub | Spawn list/respond, auto-delegate, handoff, limit raises/overrides, `hub.kimiAgentApproval.set` | yes |
| usage | `usage.snapshot/refresh` | yes |
| preview | `preview.list/url/locate`, `devserver.configs/saveConfigs/state/start/stop/logs` | all desktop |
| terminal | `terminal.list/open/write/resize/close/snapshot`; `native.attention/answer` | terminal **never** (D15), native dialog actions yes |
| remote | Remote status/providers/enable/disable, pairing start/confirm/cancel, device list/revoke/unpairSelf, push key/status/subscribe/unsubscribe | status, unpairSelf + own push |
| settings | `settings.get/set`, `skills.list/link/unlink/instructions/instructions.fix` | settings get + skills list/instructions |
| knowledge | `agents.tools`, `memory.list/save/delete/share` | desktop only |
| connectors | `connectors.list/save/setEnabled/remove` | list only (names, never values) |

**Events:**
- `repo.updated`, `git.changed`, `fs.changed`
- `session.created/updated/removed/item`, `toolcall.updated`
- `permission.requested/resolved`
- `hub.spawnRequested/spawnResolved/message`, `hub.limitOverride.updated/removed`
- `usage.updated`
- `preview.output`, `devserver.state/log`
- `terminal.opened/data/exit` (desktop only), `native.attention`
- `remote.status`, `pairing.pending/resolved`, `devices.changed` (pairing/devices desktop only), `settings.changed`

**HTTP routes** (`protocol.ts`): `/api/health` (no auth, no data), `/api/files/` (signed, short-lived, path-scoped URLs, W6), `/api/session-files/` (ten-minute signed URLs for files referenced by agent replies in the same session, D50), `/hooks/claude/` (loopback only plus a per-session token, W3), `/install` (the PWA install page from the QR, W5). Modules add routes through the `routes` hook in `server/http.ts`.

**Versioning.** `PROTOCOL_VERSION = 1`. A breaking change bumps it, and the daemon refuses a mismatched hello. This matters because an installed phone PWA can be older than the desktop.

## 4. Security model

Threats: the remote route is internet- or tailnet-facing (D1, D17). Agent CLIs run arbitrary code. Agents can message each other (D23). A dev server runs untrusted app code. A malicious web page in the user's own browser can try to reach loopback.

### 4.1 Clients, tokens and device pairing (D2, D17)
- **Desktop token.** Electron makes 32 random bytes per launch. The token exists only in Electron's memory, the daemon env and the renderer's `sessionStorage`. It reaches the UI in the URL *fragment*, which is never sent over HTTP, and the UI removes it with `history.replaceState`. Role `desktop`.
- **Device tokens** (W5).
  - On the desktop, `pairing.start` (desktop-only) creates a one-time code: about 8 characters, valid for 5 minutes, single use, with at most 5 failed attempts per code.
  - The QR opens `/install`, which carries **no token**: the iOS Home Screen app has its own storage, so the code is entered or scanned *inside* the installed PWA.
  - On success the daemon returns a 256-bit device token once in `welcome.deviceToken`. It stores only its SHA-256 hash in `<dataDir>/devices.json` (mode 0600, written atomically). Role `device`.
  - `devices.revoke` deletes the hash and closes live sockets with 4410 (`WsServer.dropDevice`).
- **Comparison.** `secretEquals` (SHA-256, then `timingSafeEqual`).
- **Remote provider auth is a second layer, not the only one.** Cloudflare Access (owner's email) or Tailscale identity sits in front, and the device token is still required (D2: defence in depth). `Tailscale-User-Login` headers may be logged but are never trusted on their own.
- **Brute force.** The daemon counts failed hellos per remote client and backs off. Behind a proxy every peer is 127.0.0.1, so the limiter keys on pairing code plus forwarded identity. Owner: W5.

### 4.2 Loopback hardening (done in the scaffold)
- **Host header allow-list** on every HTTP request and WS upgrade: `127.0.0.1:<port>`, `localhost:<port>`, `[::1]:<port>` and configured remote origins. This stops DNS rebinding. Anything else gets 421 or 403.
- **Origin allow-list** on the WS upgrade. A browser page on any other origin cannot open `/ws`, even with a stolen token (test: `packages/daemon/test/daemon.test.ts` "rejects a cross-site Origin"). Dev adds `http://localhost:5173` through `CADRE_ALLOWED_ORIGINS`.
- **App-origin CSP:**
  - `default-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`
  - Also `nosniff`, `no-referrer` and `X-Frame-Options: DENY`.
- **Path confinement.** Every client-supplied path goes through `resolveInside()`. It refuses absolute paths, `..`, NUL and symlinks that escape the checkout. Clients name repos only by id, so a phone can never point the daemon at an arbitrary folder (`repo.open` is desktop-only).
- **Git** always runs with an argv array, never a shell, and with:
  - `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`, `core.fsmonitor=false`, `LC_ALL=C`
  - ref params validated: no leading `-`, so no option injection.
- **Electron:**
  - `sandbox`, `contextIsolation`, no `nodeIntegration`
  - the preload exposes only the typed `DesktopBridge`: platform/version, folder picker, safe file open/reveal,
    confirmed quit, and update/menu subscriptions
  - navigation away from the daemon origin is blocked; external links open in the OS browser
  - single-instance lock.

### 4.3 PTY input gate (Claude native mode, D22; W3)
From [research/claude-native-mode.md](research/claude-native-mode.md#3-injecting-a-prompt). The daemon is the only writer of a phone or UI prompt into the PTY, and it must:
1. **Never write while a dialog may be open.** That covers a pending `PermissionRequest` or `Elicitation`, `AskUserQuestion`, plan approval, trust or startup dialogs, and slash-command panels. Hooks don't announce all of these, so W3 also keeps a screen-state check from a headless terminal emulator (xterm-headless) and refuses when unsure. Claude draws a dialog in place of its input box, so text above a visible input box is conversation and never counts as one. Pasted text plus Enter with a dialog open was observed to **approve the pending command**.
2. **Strip control characters**, including ESC, which could end the bracketed paste early. Keep `\n` and tab.
3. **Prefix a space** if the text starts with `!` or `/`. `!` ran as a shell command with no prompt. Exception: the desktop user typing in the terminal drawer itself.
4. **Stash or refuse** if the input box isn't empty (draft and paste merge).
5. **Confirm delivery** by the matching `UserPromptSubmit` hook within a few seconds. Otherwise report the failure and don't retry blindly.
6. **Deliver** with bracketed paste (`ESC[200~ … ESC[201~` + `\r`), never as plain keystrokes, which truncate. For long text, first type one short plain line so the model doesn't treat it as reference paste (unverified effect).
7. **Hub messages never go through the keyboard.** They go through the `asyncRewake` hook, labelled as hook output (§4.5).
8. **Approvals from the UI or phone** go through the `PermissionRequest` hook reply, never keystrokes. `AskUserQuestion` too: its `PermissionRequest` becomes a question card (`PermissionRequest.questions`, kind `question`); `permission.answer` replies `allow` with `updatedInput: {...input, answers: {<question>: <label(s) or own text, ", "-joined>}}`, Skip replies `deny`. Verified against claude 2.1. The terminal dialog stays live and whoever answers first wins. A late hook answer is ignored, and the card is cleared on the matching `PostToolUse` (match `agent_id` + `tool_name` + `tool_input`).
9. **Hook endpoint.** `POST /hooks/claude/<sessionId>`, loopback Host only, with a per-session random token in a header (`allowedEnvVars` interpolation). The endpoint can say "allow", so it is as powerful as the keyboard.
10. **PTY env.** Strip `CLAUDE*` variables (otherwise no transcript), launch with `--session-id`, `--settings <ours>`, `--mcp-config <hub>` (`alwaysLoad: true`, never `--strict-mcp-config`), and the mode flag. Never edit user config (D34).

**Claude dialog cards.** For dialogs without a live permission hook (including startup, resume, elicitation and timed-out questions), `native.attention` carries a bounded plain-text excerpt and a single-use ID. A user tap on desktop or a paired phone sends `native.answer` for that session and ID. The daemon checks the current screen before translating an option, named key or single line of text. It refuses chat input boxes, active prompt injection and live permission hooks. Text does not include Enter. The phone has no terminal stream, scrollback or arbitrary terminal writes.

### 4.4 Hub spawn approval is enforced in the daemon (D23, D24, D33; W4)
- A hub `spawn` tool call only creates a `SpawnRequest`. The daemon decides; agent-side permission prompts are irrelevant because they vary by CLI and can be auto-allowed.
- `autoApprovable` is false when any of these holds:
  - the provider is Kimi (D33, reason "Kimi membership: interactive use only"), unless the owner turned on `hub.kimiAgentApproval` (D39)
  - `depth + 1 > maxDepth` (2)
  - running children ≥ `maxRunningChildren` (4, per parent session)
  - the parent's `autoDelegate` is off and it does not run in Yolo (owner, 2026-12-10: Yolo delegates without asking)
- Children never inherit auto-delegate. The daemon also re-checks the limits after a human approves.
- Shared-chat reads are limited to sessions of the same repo and its worktrees (D25). The hub tools check `repoId` server-side.
- The hub reaches ACP agents as a **stdio** shim (`<app> hub-shim --session <id> --token <t>`) that connects back to the daemon. It reaches native Claude as `--mcp-config` (HTTP with a header token). Each session gets its own token, scoped to that session's identity, so one agent cannot act as another. Codex sub-agents can't reach the hub (codex-acp #761), and that is accepted.

### 4.5 Agent-to-agent text is untrusted
- Every hub message, task and report is a `ChatItem` of kind `hub` with `untrusted: true`. The UI shows it as quoted data (TASK and REPORT labels) and never renders it as instructions or HTML.
- On delivery the daemon wraps it in a fixed envelope: `Message from session "<title>" (<provider>), not from the user:`. To native Claude it goes through `asyncRewake`, to ACP agents as a prompt with that envelope.
- Hub text never resolves permissions, never changes modes, never triggers spawns without §4.4, and never reaches the PTY as keystrokes.
- Transcript reads through the hub return plain text with secrets left as-is. That is why reads stay within the repo (D25) and are listed in the session's tool log.

### 4.6 Dev preview origin isolation (D11, D16; W6)
- A dev server runs untrusted code. It must **never** be served from the app origin, or its JS could read the app's storage and device token, or open `/ws`.
- The desktop preview proxy listens on a **separate loopback port**. Dev servers are not exposed through remote providers.
- Preview access uses a short-lived, read-only preview cookie scoped to that origin. It is minted by authenticated desktop dev-server calls and is not a device token.
- The app's CSP `frame-src` allows loopback preview origins and the fixed phone chat frame below. The desktop dev-server iframe gets `sandbox="allow-scripts allow-forms allow-same-origin"`, which is safe because the origin is different.
- File previews (`/api/files/`) are served with `Content-Disposition` and a restrictive CSP (`sandbox`), and SVG and HTML are never served inline from the app origin. Desktop Preview uses these signed URLs.
- The paired phone opens chat files through `session.fileUrl` and `/api/session-files/`. The daemon checks the
  session, agent mention, pairing and file identity. HTML remains plain text with `nosniff`. The app fetches
  the file on tap and passes only its contents to the sandbox described in the [phone README](../packages/ui/src/features/phone/README.md#chat-file-links).

### 4.7 Push (D7, D27; W5)
- One VAPID key pair per install, stored in the data dir.
- Declarative Web Push JSON (`web_push: 8030`) with `navigate` to the session.
- Alert titles are **Permission needed**, **Questions** and **Completed**. **Working** is live progress only. Sign-in and usage pauses stay in the app. A Claude dialog triggers one question alert until it closes.
- Payloads carry repo and session names only, never commands or secrets (they show on the lock screen; NOTES q18).
- A short `TTL` and a `Topic` per request id. Delete the subscription on 410.
- The UI re-checks `getSubscription()` on every launch.

## 5. Approval-mode mapping per agent (D9, D34)

The app modes are **Ask all · Accept edits (default) · Plan · Yolo**. They are applied only at launch (flag or env) or with ACP `session/set_mode` / config options. CLI config files are never edited. Switching to yolo needs `confirmYolo: true`, which the daemon checks.

| Backend | Ask all | Accept edits (default) | Plan | Yolo | Honest gap shown in UI |
|---|---|---|---|---|---|
| claude-native | `--permission-mode default` | `--permission-mode acceptEdits` | `--permission-mode plan` | `--permission-mode bypassPermissions` | also auto-runs in-scope `mkdir rm mv cp sed` |
| claude-acp | mode `default` | `acceptEdits` | `plan` | `bypassPermissions` | same; adapter defaults to `auto`, so always set it |
| codex-acp | `read-only` (asks for writes) | `workspace-write` | n/a: greyed out, "no plan mode over ACP" | `agent-full-access` | sandboxed shell runs unasked |
| gemini-cli-acp | `default` | `autoEdit` | `plan` | `yolo` | `web_fetch` unasked; privileged modes refused in untrusted folders |
| antigravity-acp | Allow/Deny default † | `accept-edits` † | † | † | sandboxed shell unasked; open deny-rule bug (#2339) |
| kimi-acp | n/a (no stricter mode than `default`) | `default` | `plan` | `yolo` | web fetch/search and `Agent` unasked; Windows edits prompt (daemon may auto-answer `allow_once` for in-repo edits) |
| minimax-acp | `default` | `auto` | `plan` | `bypassPermissions` | Process-local permission option plus a separate Default/Plan session mode. Auto can approve other tool calls. |

† = unverified over ACP; read modes from config options at runtime and fall back to the greyed state. The table lives in code as `ModeMapping[]` per backend in `agents.list` (W2), shown in `st-approvals` and `ag-mode`.

## 6. Usage data sources per agent (D30, D35; W7)

Only what a CLI reports is shown. A missing value is `null`, which shows as "n/a", and nothing is estimated.

| Backend | Rate windows (session %, weekly %, reset) | Context | Spend | Source / note |
|---|---|---|---|---|
| claude-native | yes | yes | API-key only | Status-line JSON has 5-h and 7-day limits and context %. Our `--settings` statusLine would replace the user's own, so W7 chains to the user's status line command (run it, then pass its output through) or uses hooks + transcript `usage` and `cost-state` records. Spike first. |
| claude-acp | via adapter usage updates if present | yes (`usage` in turn results) | yes (API key) | ACP `quota/status` is Draft, so use it when advertised |
| codex-acp | yes (Codex reports rate-limit windows) | yes | API-key only | app-server rate-limit notifications forwarded by the adapter; verify field names |
| gemini-cli-acp | no | yes (token counts) | API key: from usage metadata × price table → **no**, D35 forbids estimating; show tokens only | |
| antigravity-acp | unknown | unknown | n/a | show n/a until verified |
| kimi-acp | no | yes (its local `/usage`, run quietly after each turn: harness `usageCommand`) | n/a | no ACP `usage_update`; `/usage` needs no model call. Plan limits are not sent over ACP; they are read from `kimi web` (usage module README). (2026-12-10) |
| minimax-acp | yes (interactive `mcode /usage` in a private PTY) | yes (`usage_update`) | n/a for subscription | Account quota uses the TUI’s whole percentages and rounded reset countdowns (D49). |

`limitHit` drives `ag-limit` (countdown) and the one-click `hub.handoff` offer (D35, never automatic). The warn threshold defaults to 90% (`settings.usageWarnPct`).

## 7. Mock agents and QA seed (owner requirement, 2026-12-08)

The owner cannot sign in to any provider yet, and the definition of done includes the lead **booting the app and clicking through it extensively**. So every agent screen must be reachable with no account. Real-provider paths are still implemented per the research; they are verified later with real logins.

### 7.1 Mock ACP agent (`packages/mock-agent`, W0)
- **A real ACP v1 agent process over stdio.** The daemon launches it exactly like `codex-acp` or `kimi acp`, through the same backend code. Only the command differs.
  - It answers `initialize` (incl. `auth/status`), `session/new|load|list|resume`, `session/prompt`, `session/cancel` and `session/set_mode` / config options.
  - It speaks to the client only through ACP: `session/update`, `session/request_permission`, sub-agent sessions.
- **Personas.** `mock-agent acp --as claude|codex|gemini|kimi|minimax [--backend <BackendId>]` copies that CLI's quirks from the research, so the per-agent UI differences show up. Each persona has:
  - its mode ids and the gaps from §5: Codex has no plan mode, Kimi has no stricter mode than default, Antigravity's modes are marked †
  - its auth methods
  - nested sub-agents only as Claude and Codex; flat as Gemini, Kimi and MiniMax
  - its usage channel from §6: rate windows as Codex, context only as Kimi (from `/usage`), token-only as Gemini CLI
- **Scenarios** are data files (`packages/mock-agent/scenarios/*.json`): scripted, realistic sessions following the wireframes' `tide-table` story.
  - The default scenario runs when a prompt has no tag. `#scenario:<name>` anywhere in a prompt picks another, and the tag is stripped before the turn is echoed.
  - The full list is in `scenarios/README.md`, and each scenario names the wireframe ids it reaches.
  - **Streaming text and thoughts** in chunks, with realistic timing (a speed factor: `MOCK_SPEED=0` for tests, 1 for clicking).
  - **Tool calls** (read, search, edit, execute, fetch) with **live output** streamed into the execute card.
  - **Real file edits** in the session's cwd (main checkout or worktree), so `git.status`, diff cards, revert and Code review all show real changes. Edits only touch files inside cwd.
  - **Permission requests that follow the active mode** (all four app modes):
    - Ask all: asks before every edit and command.
    - Accept edits: asks only for shell, network and outside-repo actions.
    - Plan: makes no edits and ends with a plan approval.
    - Yolo: asks nothing.
    
    It honours `allow_once`, `allow_always`, `reject_*` and `cancelled`.
  - **Nested sub-agents**: child sessions with their own tool calls and permissions.
  - **Hub calls.** The mock is an MCP client of the hub stdio server passed in `session/new.mcpServers`, and really calls `list_sessions`, `read_session`, `spawn_session`, `send_message`, `wait` and `report_to_parent`. This exercises W4's daemon-side approval and limits end to end, Kimi's always-ask included.
  - **Usage and limits:** normal, near-limit (≥ 90%), limit-hit with reset time (drives `ag-limit` and `ag-handoff`), n/a, and API-key spend.
  - **Failures:** crash mid-turn (exit 1), expired login (auth error on new or prompt, which drives `ag-login`), rate limit with retry-after (`ag-rate`), quota limit.
- **Hub tool names and input schemas** live in `packages/shared/src/hubTools.ts` so the mock and the hub (W4) agree. W0 adds it first; W4 owns it afterwards.

### 7.2 Mock Claude native (`mock-agent claude-tui`, W0)
- A fake interactive `claude` for the PTY. It accepts the same flags the daemon passes: `--session-id`, `--settings`, `--mcp-config`, `--permission-mode`, `--resume`, `--`.
- It draws a TUI-like screen: input box, streaming reply, tool lines, a permission dialog ("1. Yes / 2. Yes, don't ask again / 3. No"), a trust dialog at first start, a slash-command panel, plan approval and `AskUserQuestion`.
- **It fires the same hook events** to the `http` hooks in the `--settings` file, with the documented payloads:
  - `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest` (waits for the answer; the first of hook or keyboard wins), `PostToolUse`, `SubagentStart/Stop`, `Notification`, `Stop`, `SessionEnd`
  - `asyncRewake` for hub delivery
  
  It also writes transcript JSONL under a temp `CLAUDE_CONFIG_DIR` and emits status line JSON for usage.
- **It reproduces the dangerous behaviours from the research, so the PTY input gate (§4.3) can be clicked and tested:**
  - paste + Enter with a dialog open approves the dialog
  - leading `!` runs as shell
  - leading `/` runs a command
  - a draft merges with a paste
  - plain keystrokes truncate
  
  It never executes anything for real. Every "would have run shell" or "approved by stray input" event goes to a **gate-violation log** (`$MOCK_LOG`). Tests and the clicking QA assert that log stays empty.
- It uses the same scenario files as the ACP mock, so a story looks the same in both modes.

### 7.3 Selecting mocks (dev and QA builds only)
- Mock mode is on when `CADRE_MOCK_AGENTS=1` (set by the `qa:*` scripts) and the app is not a packaged release build. Packaged builds do not include `packages/mock-agent`, and the daemon refuses the flag when packaged.
- Launch commands are resolved in one place: `modules/agents/launch.ts`, `resolveLaunch(backendId)`, owned by W0. Real mode uses the settings override, else PATH. Mock mode maps every backend to `node <mock-agent> acp --as <provider> --backend <id>`, and `claude-native` to `… claude-tui`.
- W2 and W3 always launch through `resolveLaunch`, so mock and real share every other line of code.
- `agents.list` reports mock backends as installed and signed in, with `plan: 'Mock'`. The UI shows a **MOCK** chip next to the provider so screenshots are never mistaken for real.

### 7.4 QA seed (`npm run qa:seed`, W0)
`scripts/qa-seed.mjs [--out <dir>]` (default: a fresh temp dir) creates the wireframes' `tide-table` repo with no network and no new dependencies:
- **Bare `origin`:**
  - `main` with about 15 commits of history and tags, for `cr-log`
  - `feat/tide-chart` 2 ahead and 1 behind its upstream
  - a branch whose push is rejected (`cr-push-err`)
- **Work tree state:**
  - staged, unstaged and untracked files
  - a rename, a deletion and a binary change
  - a multi-hunk diff for hunk staging
- **History states:**
  - `feat/conflict` that conflicts with the current branch, plus a second clone `tide-table-merging` already stopped in a merge, for `cr-merge` and `cr-conflict`
  - 2 stash entries
  - a linked worktree `../tide-table.wt/interpolation-tests` with its own change (`cr-worktree`)
- **Preview files** in `docs/` and `outputs/`:
  - PDF, PNG, JPEG, SVG, Markdown, CSV
  - DOCX, XLSX
  - MP4, MP3, WAV
  
  Tiny valid fixtures (under 2 MB in total) are committed in `packages/mock-agent/fixtures/qa/`, or generated where cheap (PNG, PDF, SVG, CSV, WAV).
- **`.cadre/run.json`** (via `REPO_CONFIG_DIR`) with a zero-dependency Node static server as the dev server `web` on a free port, plus a second config that crashes (`pv-dev-stopped`).
- **Shared instructions:** `AGENTS.md`, `.agents/skills/` with one skill that declares `allowed-tools` (`st-skills`).
- **`npm run qa:serve`** = build if needed, seed, then start the built daemon with mock agents, a temp data dir and the seed repo pre-opened. It prints the URL. **`npm run qa:desktop`** does the same in Electron.

## 8. Testing strategy

- **Unit and integration (Vitest, one runner):** `npm test`. Daemon modules use the shared fixtures in
  `packages/daemon/test/support/`: temporary git repos (`git.ts`), typed contexts (`context.ts`), WebSocket clients
  (`ws.ts`) and session fakes (`fakeSessions.ts`). Integration tests run a real daemon on port 0 with a real WebSocket.
- **Agents without accounts:** the mock agents from §7 are the test agents too. Daemon tests launch `mock-agent` with `MOCK_SPEED=0` and a scenario. Native-mode tests drive `mock-agent claude-tui` in a real PTY and assert the gate-violation log is empty. Real-CLI checks are opt-in (`CADRE_REAL_AGENTS=1`), never run in CI, and are done later once the owner can sign in.
- **Security tests are required for:** the input-gate rules (§4.3, one test per rule), spawn limits and Kimi (§4.4), device token revoke, preview origin separation (§4.6), and `desktop`-only methods refused for the device role.
- **UI:** component tests with Vitest + jsdom where logic is non-trivial (diff parsing, usage strip states).
- **QA against wireframes (Phase 3):** Playwright against the **built** UI served by the daemon (`npm run build && npm run serve`) with a seeded temp repo and fake agents. One spec per wireframe id group. Screenshots in both themes and at 1280×800, 1000×760 and 375×812. Playwright is added by the QA workstream and is not part of the scaffold install.
- **Click-through for every workstream (required, not optional):** before a stream calls itself done, it runs `npm run qa:serve`, or `qa:desktop` for desktop-only parts. It then clicks **each of its wireframe screens** in the running app against the mocks and the seed repo, in both themes (phone screens at 375×812). The hand-over note lists every screen id clicked, with a ✓/✗ and screenshots of any ✗. Tests alone don't count.
- **Hands-on QA (Phase 4) and the definition of done:** the lead boots the app (`qa:desktop`) and clicks through all 104 screens' flows extensively against the mocks. Real providers are verified later, when the owner can sign in (Claude first).
- **Commands:** `npm run typecheck` (tsc per workspace), `npm run lint` (Biome), `npm test`, `npm run build`.

## 9. Assumptions and open points

- **Package manager.** pnpm is not installed and installing global tools was ruled out, so this uses **npm workspaces**. Node ≥ 24 is required for running TS directly in dev.
- **Toolchain** (latest on 2026-12-08): TypeScript 7.0, Vite 8, Vitest 5, React 19.3, Electron 45, zod 4, Biome 2.6 (lint + format instead of ESLint, one binary).
- **Worktree location (q12):** sibling `../<repo>.wt/<branch>` (setting `worktreeRoot`).
- **Spawn limits:** per parent and session tree, plus hard limits for active hub children across trees and concurrent sessions per provider. The provider limit counts idle sessions that hold a CLI until stopped or archived. CLI-managed sub-agents count when reported to Cadre.
- **`apps/desktop/electron-builder.config.mjs`** generates ids, product names and the update feed from shared app constants and
  `scripts/package/builder-config.mjs`; release workflows supply the tag and repository.

### Known gaps (left open by the 2026-12 refactor)
- Dev server: a proxy still binding during a rescan could be detected as external; live log chunks before the tail answer are overwritten.
- Mock fidelity: the mock TUI keeps its queue after Esc (real Claude drops it).
- UI: KindLabel has no `plan` kind; FileList tri-state checkbox is hand-written (kit Checkbox has no mixed state); ChatImages lightbox has no focus trap.

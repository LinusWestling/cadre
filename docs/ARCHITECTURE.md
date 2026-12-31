# Cadre architecture

Use [AGENTS.md](../AGENTS.md) to find the owner of a change and §2 to trace how it crosses processes.
[Decisions](DECISIONS.md) explain the tradeoffs. The [December architecture review](architecture-review.md)
records the observed failures, changes and remaining risks. The [UI kit](../packages/ui/src/design/README.md)
documents the current components and design tokens.

## 1. Process model

```
┌──────────────── Electron main (apps/desktop) ────────────────┐
│ owns no product logic. Starts the daemon, shows the window.  │
│ per-launch desktop token ──► daemon env + window URL #token  │
└───────┬─────────────────────────────────────┬────────────────┘
        │ utilityProcess.fork                 │ BrowserWindow (sandbox, contextIsolation)
        ▼                                     ▼
┌──────────── daemon (packages/daemon, Node) ──┐     ┌──── UI (packages/ui, React) ────┐
│ 127.0.0.1:<random>                           │◄────┤ the desktop window only         │
│  HTTP: built UI, /api/health, /api/files/,   │ WS  │ talks only to /ws (+ signed     │
│        /hooks/claude/                        │     │ file URLs)                      │
│  WS /ws: RPC + events (one API, D8)          │     └─────────────────────────────────┘
│  children: agent CLIs (ACP stdio / PTY),     │
│  git, dev servers, tailscale serve /         │◄── iPhone app via tailscale serve or
│  cloudflared, hub MCP shim                   │    cloudflared → 127.0.0.1 (D17, D21)
└──────────────────────────────────────────────┘
```

- **One daemon per app launch.** Electron forks it as a utility process and passes `CADRE_DESKTOP_TOKEN`, `CADRE_DATA_DIR` (Electron `userData`), `CADRE_UI_DIR` and `CADRE_PORT=0`. The env names come from `APP_ENV_PREFIX` (D20). The daemon posts `{type:'ready', port}` and the window loads `http://127.0.0.1:<port>/#token=…`.
- **Lifecycle (D14).** Electron requests shutdown. Each daemon owner registers cleanup through `ctx.onStop`.
  Once shutdown starts, reject fresh work, recheck after awaits and drain operations even when a handle has
  left its registry. Session shutdown covers outstanding starts, live backends and detached closes.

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

### Where a change belongs

| Owner | Responsibility | Boundary |
|---|---|---|
| Shared | Domain types, Zod request schemas, roles, events, protocol and hub tool inputs | No workspace imports. Other packages use public exports. The version helper needs Node. |
| Daemon | Persistent data, sessions, tools and child processes | `daemon.ts` creates the context and server. `modules/index.ts` registers modules and connects services. |
| Desktop | Window lifecycle, menu, preload, daemon startup and updates | Uses the shared bridge and starts the daemon as a separate process. |
| UI | Renders the desktop window from the API. Phone UI lives in cadrePhone | `main.tsx` picks the host. The shell mounts screens. Screens use domains, state, API and design. |
| Mock agent | Scripted ACP, native PTY and hub scenarios | The daemon selects it at launch in development and QA. |

### How to trace a regression

| Symptom | Follow the transition | Check the other end |
|---|---|---|
| A message disappeared or appeared twice | `domains/sessions/sends.ts` tracks the client send ID. `sessions/promptDelivery.ts` owns daemon delivery. Each backend translates its own acknowledgements. | Follow `session.item` into the transcript store, then `domains/sessions/timeline.ts`. Check a view switch, a delayed confirmation and a reconnect. |
| An agent survives closing a chat | `sessions/live.ts` tracks starts and closes through shutdown. `agents/backend.ts` defines the process contract. | Check close during connector loading, removal during start and archive during close. |
| A task edit or suggestion is lost | `sessions/sessionTasks.ts` owns edits and suggestions, `taskRecords.ts` the revision rules. In the UI `domains/sessions/taskEdits.ts` shows and retries edits. | `sessions/store.ts` serializes writes. `session.tasksChanged` carries the lists, `session.updated` a chat's suggestion. A linked checkout shows its main checkout's list. |
| A chat cannot restart | Sessions own provider admission and parent resume. Hub owns spawn policy, first-turn verification and child recovery. Usage supplies readings. | Check provider caps and fresh readings, including the clock fallback in `hub/limitResumes.ts`. |
| The wrong checkout opens | `state/repositories.ts` shares a list between startup and the switcher. `state/app.tsx` owns explicit selection and `state/checkout.ts` follows a chat into its checkout. | Change projects during startup and compare Code review with Preview. |

### Import and runtime boundaries

- In the UI, the import order from lowest to highest is **design → API → state → domains → screens → shell**.
  An upper layer may import any lower layer. Screens never import each other. Cross-screen requests live
  in state. API hooks receive a narrow context from the host. A domain store owns work that outlives a view.
- Daemon modules expose their index and the contracts named in the [module map](../packages/daemon/src/modules/README.md).
  The map also records runtime callbacks, which an import checker cannot see. Share a service by passing it
  at startup. Publish state changes from the owner.
- [Boundary checks](../scripts/check-boundaries.mjs) parse literal JS and TS dependencies under the five source
  roots. [Map tests](../scripts/architecture.test.ts) compare module and domain entries with the tree and check
  concrete paths in the agent guide. Neither detects every dynamic dependency, CSS coupling or event ordering bug.
  Use the tests in §8 for those behaviours.

## 3. Daemon API contract

The whole API is typed in [`packages/shared/src/methods/`](../packages/shared/src/methods/) (one table per domain, composed in `methods.ts`) and [`events.ts`](../packages/shared/src/events.ts).

**Transport.** There is one WebSocket at `/ws`, the same for the desktop and the phone (D8).
1. The client sends `{type:'hello', protocol:1, token}` within 5 s. The token travels in the hello frame, outside the WebSocket URL. A phone can send `pairing:{secret or code, deviceName, kind}` instead.
2. Pairing requires a word comparison and desktop confirmation before welcome. See `ServerPairing`, `ServerWelcome` and `CLOSE` in `protocol.ts` for all fields and rejection codes.
3. Requests are `{type:'req', id, method, params}`. Responses are `{type:'res', id, ok, result|error}`.
4. Events are `{type:'event', topic, data, seq}`, sent only for topics the client subscribed to with `events.subscribe`.

**Dispatch order** (`core/router.ts`), fixed and security-relevant:
1. Is the method known?
2. Does `access` allow this role?
3. Do the params pass the zod schema? (`strict()`, so unknown keys are refused.)
4. Run the handler.

A method without a handler answers `not_implemented`, so the UI can ship ahead of a module.

**Errors** are `{code, message, data?}` with these codes: `unauthorized`, `forbidden`, `bad_request`, `not_found`, `not_implemented`, `conflict`, `unsupported`, `git_failed`, `not_a_repo`, `agent_failed`, `rate_limited` and `internal`. A handler throws `RpcFailure`. Any other exception becomes `internal`, and its details are only logged.

**Access and event routing.** Use the [method tables](../packages/shared/src/methods/) for current access
and the [event map](../packages/shared/src/events.ts) for payloads and desktop-only topics. The
[shared README](../packages/shared/src/README.md) indexes the tables. The daemon checks access before
parsing parameters. A paired phone can respond to a permission request but cannot write to a terminal.
`server/ws.ts` handles subscriptions and device session filtering. The UI subscribes before loading a
snapshot and reconciles events that overtake it. See [live stores](../packages/ui/src/api/README.md).

**HTTP routes.** [Protocol constants](../packages/shared/src/protocol.ts) distinguish health, signed Preview,
session files and images, and native hooks. Modules install
routes through the daemon context. HTTP authorization must be checked independently of RPC access. The UI is
served to loopback hosts only: a remote host gets these routes and `/ws`, never the app bundle (`server/http.ts`).

**Versioning.** A breaking change bumps `PROTOCOL_VERSION` (`protocol.ts`), and the daemon refuses a mismatched hello.
This matters because an installed iPhone app can be older than the desktop.

## 4. Security model

Threats: the remote route is internet- or tailnet-facing (D1, D17). Agent CLIs run arbitrary code. Agents can message each other (D23). A dev server runs untrusted app code. A malicious web page in the user's own browser can try to reach loopback.

### 4.1 Clients, tokens and device pairing (D2, D17)
- **Desktop token.** Electron makes 32 random bytes per launch. The token exists only in Electron's memory, the daemon env and the renderer's `sessionStorage`. It reaches the UI in the URL *fragment*, which is never sent over HTTP, and the UI removes it with `history.replaceState`. Role `desktop`.
- **Device tokens**.
  - On the desktop, `pairing.start` (desktop-only) creates an invitation: valid for 5 minutes, single use, with at most 5 failed attempts. A new one replaces it.
  - The QR is `cadre://pair` with this computer's address and 16 random bytes, and **no device token**. It is wire format (`PAIRING_QR`). The UI draws it and never logs, copies or stores it.
  - A phone that cannot scan types the address and eight digits. They exist only when the user asks for them, and that ends the QR.
  - Either way both screens show the same three words, and only the desktop can confirm them. This is what stops someone who photographed the QR.
  - On success the daemon returns a 256-bit device token once in `welcome.deviceToken`. It stores only its SHA-256 hash in `<dataDir>/devices.json` (mode 0600, written atomically). Role `device`.
  - `devices.revoke` deletes the hash and closes live sockets with 4410 (`WsServer.dropDevice`).
- **Comparison.** `secretEquals` (SHA-256, then `timingSafeEqual`).
- **Remote provider auth is a second layer, not the only one.** Cloudflare Access (owner's email) or Tailscale identity sits in front, and the device token is still required (D2: defence in depth). `Tailscale-User-Login` headers may be logged but are never trusted on their own.
- **Brute force.** The WebSocket server applies peer and global remote limits. Device pairing separately caps failed code attempts.

### 4.2 Loopback hardening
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

### 4.3 PTY input gate (Claude native mode, D22)
From [research/claude-native-mode.md](research/claude-native-mode.md#3-injecting-a-prompt). The daemon is the only writer of a phone or UI prompt into the PTY, and it must:
1. **Never write while a dialog may be open.** That covers a pending `PermissionRequest` or `Elicitation`, `AskUserQuestion`, plan approval, trust or startup dialogs, and slash-command panels. Hooks don't announce all of these, so the native adapter also keeps a screen-state check from a headless terminal emulator (xterm-headless) and refuses when unsure. Claude draws a dialog in place of its input box, so text above a visible input box is conversation and never counts as one. Pasted text plus Enter with a dialog open was observed to **approve the pending command**.
2. **Strip control characters**, including ESC, which could end the bracketed paste early. Keep `\n` and tab.
3. **Prefix a space** before `!` or `/` except for short `/btw` questions accepted by `claude-native/gate.ts`. Direct desktop terminal input uses its own path.
4. **Stash or refuse** if the input box isn't empty (draft and paste merge).
5. **Confirm delivery** by the matching `UserPromptSubmit` hook within a few seconds. Otherwise report the failure and don't retry blindly.
6. **Deliver** with bracketed paste (`ESC[200~ … ESC[201~` + `\r`), never as plain keystrokes, which truncate. For long text, first type one short plain line so the model doesn't treat it as reference paste (unverified effect).
7. **Hub messages never go through the keyboard.** They go through the `asyncRewake` hook, labelled as hook output (§4.5).
8. **Approvals from the UI or phone** go through the `PermissionRequest` hook reply, never keystrokes. `AskUserQuestion` too: its `PermissionRequest` becomes a question card (`PermissionRequest.questions`, kind `question`); `permission.answer` replies `allow` with `updatedInput: {...input, answers: {<question>: <label(s) or own text, ", "-joined>}}`, Skip replies `deny`. Verified against claude 2.1. The terminal dialog stays live and whoever answers first wins. A late hook answer is ignored, and the card is cleared on the matching `PostToolUse` (match `agent_id` + `tool_name` + `tool_input`).
9. **Hook endpoint.** `POST /hooks/claude/<sessionId>`, loopback Host only, with a per-session random token in a header (`allowedEnvVars` interpolation). The endpoint can say "allow", so it is as powerful as the keyboard.
10. **PTY env.** Strip `CLAUDE*` variables (otherwise no transcript), launch with `--session-id`, `--settings <ours>`, `--mcp-config <hub>` (`alwaysLoad: true`, never `--strict-mcp-config`), and the mode flag. Never edit user config (D34).

**Claude dialog cards.** For dialogs without a live permission hook (including startup, resume, elicitation and timed-out questions), `native.attention` carries a bounded plain-text excerpt and a single-use ID. A user tap on desktop or a paired phone sends `native.answer` for that session and ID. The daemon checks the current screen before translating an option, named key or single line of text. It refuses chat input boxes, active prompt injection and live permission hooks. Text does not include Enter. The phone has no terminal stream, scrollback or arbitrary terminal writes.

### 4.4 Hub spawn approval is enforced in the daemon (D23, D24, D33)
- The daemon decides whether `spawn_session` can start, wait for a slot, request approval or fail.
  [Hub policy](../packages/daemon/src/modules/hub/policy.ts) applies the [shared ceilings](../packages/shared/src/domain/approvals.ts),
  settings, parent and tree counts, active sessions, provider caps and the Kimi approval preference.
  Auto-delegate and Yolo still obey limits. Children do not inherit auto-delegate. Approval rechecks admission.
- Reads stay within the caller's repository and worktrees (D25). The daemon scopes each hub token to a session.
  The stdio shim reads its bearer token from the environment. The `--token-env` argument carries the variable
  name only. See `hub/index.ts`, `hub/shim.ts` and `hub/http.ts`.

### 4.5 Agent-to-agent text is untrusted
- Every hub message, task and report is a `ChatItem` of kind `hub` with `untrusted: true`. The UI shows it as quoted data (TASK and REPORT labels) and never renders it as instructions or HTML.
- `sessions/registry.ts` distinguishes the authorized initial assignment (`taskEnvelope`) from later peer
  text (`hubEnvelope`). Native messages use `asyncRewake`. ACP receives an enveloped prompt.

- Hub text never resolves permissions, never changes modes, never triggers spawns without §4.4, and never reaches the PTY as keystrokes.
- Transcript reads through the hub return plain text with secrets left as-is. That is why reads stay within the repo (D25) and are listed in the session's tool log.

### 4.6 Dev preview origin isolation (D11, D16)
- A dev server runs untrusted code. It must **never** be served from the app origin, or its JS could read the app's storage and device token, or open `/ws`.
- The desktop preview proxy listens on a **separate loopback port**. Dev servers are not exposed through remote providers.
- Preview access uses a short-lived, read-only preview cookie scoped to that origin. It is minted by authenticated desktop dev-server calls and is not a device token.
- The app's CSP `frame-src` allows loopback origins only: preview servers and the HTML page server. The desktop dev-server iframe gets `sandbox="allow-scripts allow-forms allow-same-origin"`, which is safe because the origin is different.
- File previews (`/api/files/`) are served with `Content-Disposition` and a restrictive CSP (`sandbox`), and SVG and HTML are never served inline from the app origin. Desktop Preview uses these signed URLs.
- An HTML file runs on another loopback port of its own (`preview.page`, `modules/preview/pages.ts`), sandboxed into an
  opaque origin, with a CSP that allows only its own random address. That address reaches the page's folder and below,
  plus images and styles elsewhere in the checkout that the HTML names. A page outside any checkout gets only itself.
  The frame around it stops it from navigating away. Refused and missing files are reported as `preview.missing`.
- The iPhone app opens chat files through `session.fileUrl` and `/api/session-files/`. The daemon checks the
  session, agent mention, pairing and file identity. HTML remains plain text with `nosniff`.

### 4.7 Push (D7)
- Native push to the iPhone app only (D118, D120). The phone registers its APNs token and a relay capability
  (`push.native.*`); the daemon encrypts each alert for that phone.
- Alert titles are **Permission needed**, **Questions** and **Completed**. **Working** is live progress only. Sign-in and usage pauses stay in the app. A Claude dialog triggers one question alert until it closes.
- Payloads carry repo and session names only, never commands or secrets (they show on the lock screen; NOTES q18).
- Each alert has a short TTL and a topic. A registration the relay reports gone or revoked is dropped.

## 5. Approval-mode mapping per agent (D9, D34)

Ask all, Accept edits, Plan and Yolo are shared modes. Look up ACP mappings in
[profiles.ts](../packages/daemon/src/modules/agents/acp/profiles.ts) and native modes in
[backend.ts](../packages/daemon/src/modules/agents/claude-native/backend.ts). An advertised capability can
narrow the available choices. The selected backend determines readiness and support. A signed-in sibling
cannot authorize a different backend. Check existing sessions as well as new drafts when changing modes.
Switching a session into Yolo requires explicit confirmation. Agent launch flags and session configuration
leave the user's CLI configuration intact.

## 6. Usage data sources per agent (D30, D35)

The [usage module](../packages/daemon/src/modules/usage/README.md) owns account probes, status-line input,
ACP reports and quota expiry. Keep missing readings unknown. Never infer spend from a token price table.
`usage.updated` feeds the UI and hub. Sessions record a parent's usage pause and deadline. Child recovery
belongs to the hub. A stale report and a fresh report showing available quota must produce different outcomes.

## 7. Mock agents and QA seed

Use mocked or recorded AI responses for all verification. See the [owner rule](../AGENTS.md#start-with-the-owner).
`vitest.config.ts` selects mock mode. `npm run qa:serve` and `npm run qa:desktop` start a seeded checkout with
a separate data directory and mock agents. Packaged releases refuse mock mode. A normal app launch can use
real accounts.

- [Launch resolution](../packages/daemon/src/modules/agents/launch.ts) selects the backend. Mock ACP and
  native sessions follow the same adapter paths as installed agents. Mock mode disables live account probes.
- The [mock agent](../packages/mock-agent/README.md) implements scripted backends. Pick an existing
  [scenario](../packages/mock-agent/scenarios/README.md) or add a deterministic reproduction. Check the
  native input gate violation log for PTY changes.
- `scripts/qa-seed.mjs` creates a disposable repository with local remotes, worktrees, conflicts, staged and
  unstaged changes, preview fixtures and run configurations. Keep mock file operations inside that checkout.

## 8. Testing strategy

- **Unit and integration (Vitest, one runner):** `npm test`. Daemon modules use the shared fixtures in
  `packages/daemon/test/support/`: temporary git repos (`git.ts`), typed contexts (`context.ts`), WebSocket clients
  (`ws.ts`) and session fakes (`fakeSessions.ts`). Integration tests run a real daemon on port 0 with a real WebSocket.
- **UI.** Test pure behaviour beside its owner. Drive the real store through `FakeApi` with controlled
  answers and events. Check unsubscribe, re-entry and stale responses when changing asynchronous flows.
- **Access and isolation.** Test role rejection, pairing and revocation, terminal input gates, spawn admission
  and preview origin separation when touching those paths. Include denied operations as well as successful ones.
- **Interaction checks.** Use the seeded QA app for affected flows. Verify the relevant desktop
  layouts (including a narrow window), themes, focus and recovery paths. Record what you exercised and any gaps in the PR.
- **CI.** [.github/workflows/ci.yml](../.github/workflows/ci.yml) builds shared and runs lint, typecheck,
  Vitest and import checks on macOS, with a separate Windows PTY job. See the [local commands](../README.md#develop).

## 9. Assumptions and open points

- Use npm workspaces with Node 24 or newer. The root and workspace manifests specify tool versions.
- Worktrees normally live under the sibling `<repo>.wt` directory. Check `worktreeRoot` before assuming a path.
- Release builds use shared app constants and `scripts/package/builder-config.mjs`. The release workflows
  supply the tag and repository.

### Known gaps

- Session lifecycle, backend callbacks and provider admission still share mutable entries in `sessions/live.ts`.
  Keep their transitions covered by lifecycle tests. Shutdown depends on backend start and close calls settling.
- Some domain components depend on CSS loaded by screens. See the [UI domain inventory](../packages/ui/src/domains/README.md).
- Recheck dev-server detection while a proxy is binding and log-tail loading during live output when
  changing Preview. The earlier refactor also flagged mixed checkbox support and lightbox focus management.

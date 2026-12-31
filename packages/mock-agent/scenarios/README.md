# Mock agent scenarios and QA coverage

Dev/QA only (ARCHITECTURE §7). The mock agent is a real ACP v1 agent over stdio; these JSON files
script what it does. They follow the wireframes' `tide-table` story and run against the QA seed
(`npm run qa:seed`, `scripts/qa-seed.mjs`).

## Picking a scenario

- Type `#scenario:<name>` anywhere in a prompt. The agent strips the tag from its own record of
  the turn (titles, `session/load` replay). The client's own echo of the prompt is not touched.
- No tag: `default` on a session's first turn (or `MOCK_SCENARIO=<name>`), `chat` on later turns.
- `MOCK_SPEED=0` removes every delay (tests), `1` is realistic (clicking). `npm run qa:serve -- --speed 2` slows down.

## Personas

`mock-agent acp --as claude|codex|gemini|kimi|minimax|grok|muse|copilot|mistral [--backend <BackendId>]`. `resolveLaunch` passes the
backend, so `antigravity-acp` and `gemini-cli-acp` are both Gemini with different quirks.

| Persona (backend) | Mode ids (app mode) | Start mode | Sub-agents | Sessions | Usage channel | Auth methods |
|---|---|---|---|---|---|---|
| claude (`claude-acp`) | `default` ask · `acceptEdits` · `plan` · `auto` · `bypassPermissions` yolo | `auto` | nested child sessions (`subagent_update`) with the client's `subagents` capability; else `_meta.claudeCode.parentToolUseId` | load, list, resume, close, delete | `usage_update` context + `cost` USD | `console-login` (terminal) only, as with `--hide-claude-auth` |
| codex (`codex-acp`) | `read-only` ask · `workspace-write` · `agent` auto · `agent-full-access` yolo · **no plan** (`set_mode plan` → -32602) | `agent` (or `INITIAL_AGENT_MODE`) | nested | load, list, resume, close, delete | `usage_update` context + `_meta.codex.rateLimits` {primary 5 h, secondary 7 d: `usedPercent`, `windowMinutes`, `resetsAt`, `planType`} | `api-key`, `chat-gpt` |
| gemini (`gemini-cli-acp`) | `default` ask · `autoEdit` · `plan` · `yolo` | `default` | one `invoke_agent` tool call, result only | **load only** (list/resume → -32601) | `usage_update` tokens only, never a price | `oauth-personal`, `gemini-api-key`, `vertex-ai`, `gateway` |
| gemini (`antigravity-acp`) | `default` · `accept-edits` · `auto`, all marked `_meta.unverified` (†) | `auto` | child calls land unmarked on the parent stream | load, list, resume, close | none (n/a) | `oauth-personal`, `oauth-business`, `gemini-api-key`, `agent-platform`, `terminal-login` |
| kimi (`kimi-acp`) | `default` (= accept edits; **no stricter mode**) · `plan` · `auto` · `yolo` | `default` | one `Agent` tool call, result only | load, list, resume, close, delete | none (n/a) | `login` (terminal) |
| minimax (`minimax-acp`) | `default` ask · `plan`; separate process-local permission option | `default` | one `Agent` tool call, result only | load, list, resume, close | `usage_update` context + `cost` USD | Mainland China / Global terminal login |
| grok, muse, copilot | `default` ask | `default` | one `Agent` call | load, list, resume, close | tokens | mock terminal login |
| mistral | `ask`, `accept-edits`, `auto-approve` | `ask` | one `Agent` call | load, list, resume, close | tokens | mock terminal login |

**Who asks for what** (`personas.ts`, from the research's D9 table):

| App mode | Baseline | Persona gaps |
|---|---|---|
| Ask all | every edit, delete, command and fetch; reads inside the repo don't ask | Kimi has no such mode |
| Accept edits | shell, network, anything outside the repo | Claude also auto-runs in-scope `mkdir rm mv cp sed touch`; Codex runs sandboxed shell unasked (network still asks); Gemini CLI `autoEdit` fetches unasked; Kimi fetch/search/Agent and read-only shell unasked, edits ask on Windows; Antigravity sandboxed shell unasked |
| Plan | reads only; edits, commands, spawns and sub-agents are held back; the turn ends with a `plan` update and a `switch_mode` permission "Ready to code?" (allow → `current_mode_update` and the held steps run) | Codex: no plan |
| Yolo | nothing | |

`allow_always` / `reject_always` are remembered per session (by kind + command head). A
`cancelled` outcome ends the turn with `stopReason: cancelled`.

## Wire details worth knowing (W2, W4, W7)

- Tool calls go `pending` → (permission) → `in_progress` → `completed` | `failed`. A rejected call is `failed` with "Rejected by the user."
- Edits really change files in the session's cwd (never outside it: absolute paths, `..` and escaping symlinks are refused). Content is `{type:'diff', path: <abs>, oldText, newText}`; `rawOutput` has `{additions, deletions, line}`.
- Commands are **never run**. Their scripted output streams as `tool_call_update` with `content: [{type:'content', content:{type:'text', text:<all output so far>}}]`; the final update has `rawOutput {exitCode, stdout, durationMs}`.
- Nested sub-agents: `subagent_update {sessionId, title, description, capabilities:{cancel:{}}, state:{state:'running'}, cwd}` on the parent first, then child updates under the child's `sessionId`, then `state:{state:'idle', stopReason}`. The parent's tool call carries `{type:'session', sessionId}` content. Prompts or `set_mode` to a child → -32602; `session/cancel` on a child cancels only the child.
- First turn sends `session_info_update {title}` (the scenario's title).
- `session/new` sends one `usage_update` right away, and every turn ends with one (per channel above).
- Errors: login expired → `-32000` (and `auth/status_update {state:'unauthenticated'}`); usage limit / quota → `-32003` with `data {poolId, meterId, resetsAt?}` and the CLI's own message; rate limit → `agent_message_chunk` with `_meta.rateLimit {status:429, retryAfterSec, attempt, maxAttempts}`, then the turn goes on; crash → stderr text and exit code 1 with the prompt unanswered.
- `initialize` result `_meta.mock {provider, backend}` marks the mock (the daemon also knows from `LaunchSpec.mock`).
- Hub (W4): the mock is a real MCP client. It spawns the server named `HUB_MCP_NAME` (or the only one) from `session/new.mcpServers` (stdio; `type:'http'` works too), runs `initialize` → `notifications/initialized` → `tools/list`, then `tools/call` per hub step. Each call is one ACP tool call (`kind:'other'`, title from the scenario, `rawInput` = the arguments, `rawOutput` = `structuredContent`). `isError` → `failed` with the hub's text. With `follow`, `pending`/`queued` → `wait({request_id})` and `timed_out` → `wait` again, each its own tool call. A hub step can branch: `denied` steps run when the hub answers `denied` or refuses (isError), `then` steps otherwise; inside them `{{result.reason}}` etc. is that call's result (`hub-spawn` quotes the deny note and carries on alone). A hub step asks permission like any MCP tool (Claude default: every call; accept-edits/auto: only `spawn_session`). No hub server → a failed call "The hub MCP server is not connected…".
- Hub children pick their scenario from the `#scenario:` tag inside the task text (`hub-spawn` sends `#scenario:hub-report`). A first prompt mentioning `read_session` (hub.handoff) picks `handoff`.
- `mock-agent fake-hub`: a stdio stand-in for the hub with canned answers (same tool contract), for tests and for clicking before W4's hub is wired. Env `FAKE_HUB_DEPTH=2` (spawn refused), `FAKE_HUB_SLOW=1` (first wait times out), `FAKE_HUB_DENY=1`. Test helper: `fakeHubServer(env)` in `src/testing.ts`.
- Login: `MOCK_AUTH=expired` starts signed out. The `login-expired` scenario signs the persona out until `authenticate` (agent-type method) or the terminal login `mock-agent acp --as <p> --login` (what `ag-login-term` runs in the drawer). State lives in `MOCK_STATE_DIR` (qa:serve: `<seed>/.data/mock-agents`).

## Scenarios

| Name | What it does | Reaches |
|---|---|---|
| `default` | Tide chart view: thought, search, reads, real cosine edit in `src/lib/interpolate.ts`, `npm test`, chart edit, an output SVG, a 7 s `npm run typecheck` streaming output | ag-chat, ag-output, ag-perm, ag-revert, pv-outputs |
| `chat` | Short follow-up: thought, one read, a reply (later turns without a tag) | ag-chat, ph-chat |
| `permissions` | One action of each kind: outside-repo read, `npm install` (network), fetch, `rm -rf coverage`, an edit, `npm test` | ag-perm, ag-mode, ag-yolo, ph-chat, ph-approved, ph-push, ph-stale |
| `long-output` | 20 s `npm test` streaming ~50 lines | ag-output, ph-approved, sh-quit |
| `plan` | Explicit plan, then edits and a command (held back in plan mode, then plan approval) | ag-mode, ph-mode |
| `subagent` | Explore chart libraries: a sub-agent per persona's nesting style | ag-chat (tree children), ph-sessions |
| `tests` | Interpolation tests: writes `test/interpolate.test.ts`, asks to run tests (Claude, Accept edits) | ag-perm, ph-chat, ph-approved, ph-push |
| `a11y` | Chart accessibility: SVG title + desc in `TideChart.tsx` | ag-child, ag-report |
| `readme` | README + screenshots (Kimi): `npm run dev` asks, fetch doesn't, README edit, output SVG | ag-usage-na, pv-outputs, pv-md |
| `markdown` | Assistant messages stay in chat between collapsed runs of reads, search, thinking, shell and edits. The final answer uses GFM (headings, lists, table, code, link, raw HTML as text) | ag-chat |
| `preview-link` | Writes `outputs/tide-note.md` and links it with `preview:` (`scripts/test-panes.mjs` opens it) | ag-chat, pv-outputs, pv-md |
| `verify-curve` | Verify curve: fetch, compare script, `outputs/accuracy-report.csv` | ag-usage-api, pv-csv |
| `revert` | Two edits to the same lines (revert of the first warns) | ag-revert |
| `crash` | Edit, then the CLI dies mid-command (stderr + exit 1) | ag-crash |
| `login-expired` | Prompt fails -32000; signed out until login | ag-login, ag-login-term |
| `login-expired-once` | Like `login-expired`, but only the first prompt fails; the retry after sign-in gets a short reply | ag-login, ag-login-term (sent after sign-in) |
| `hub-login-expired` | Parent (Claude) starts a Claude child, then the login runs out for both: one notice, one login resumes both | ag-login, ag-spawn, ag-child |
| `rate-limit` | 429 with a 20 s retry, then continues | ag-rate |
| `usage-limit` | Session window to 96 %, then the limit error with reset time | ag-limit, ag-handoff, ph-limit |
| `quota` | API quota exhausted (-32003, no reset) | ag-usage-api, ag-limit |
| `usage-normal` | Normal usage on the persona's channel | ag-usage, ph-usage |
| `near-limit` | Session window at 92 % | ag-near-limit |
| `usage-api` | API-key spend growing (Claude ACP persona) | ag-usage-api |
| `task-offer` | With task offers enabled and no tracked task, start a new Codex ACP chat with `Save tide charts offline #scenario:task-offer`. Edit the title and criteria, then choose Track task or Skip. | ag-chat, ph-chat |
| `task-scope` | After tracking, send `/task Could we include cleanup? #scenario:task-scope`. Reads the current title and revision, then proposes one additional criterion. Decline to retry, or accept and check that existing evidence remains. | ag-chat, ph-chat |
| `automation-offer` | Start a new chat with `Check security every week #scenario:automation-offer`. Edit, create or dismiss the draft. It asks for Yolo, so Create confirms once. | ag-chat |
| `hub-spawn` | Parent spawns a Gemini "Verify curve" child (own worktree), waits for approval, then for its report | ag-spawn, ag-spawned, ag-auto, ag-child, ag-report, ph-spawn, ph-push |
| `hub-report` | Child side: read, chart edit, typecheck, `report_to_parent` | ag-child, ag-report, ph-report, cr-worktree |
| `hub-spawn-kimi` | Spawns Kimi: always `pending` first (D33), then `wait({request_id})` | ag-spawn-kimi |
| `hub-fanout` | Five spawns in a row: four start, the fifth hits the children limit (4) and is queued | ag-auto |
| `hub-read` | `list_sessions`, then `read_session` of another session | ag-handoff |
| `handoff` | Picked by a handoff prompt: reads the earlier chat, continues with a README edit | ag-handoff |
| `hub-message` | `list_sessions`, then `send_message` to another session | ag-report |
| `hub-deep` | Spawns a child that spawns a grandchild; the grandchild's spawn is refused (depth 2) | ag-spawn |
| `hub-deep-child` | Depth 1 of `hub-deep`: spawn, wait, report | ag-child |
| `question` | AskUserQuestion: a dialog in claude-tui racing the PermissionRequest hook (an allow with `updatedInput.answers` answers it, a deny skips it); over ACP plain text with the first option | ag-native-perm |
| `hub-deep-grandchild` | Depth 2 of `hub-deep`: refused spawn, does the work, reports | ag-child |

Native Claude mode is `mock-agent claude-tui` (see "Fake Claude TUI" below), not a scenario file.

## Fake Claude TUI (`mock-agent claude-tui`)

What the daemon gets for `claude-native` in mock mode (`resolveLaunch('claude-native')`). Same scenarios, picked the
same way (`#scenario:` in the prompt).

- **Flags:** `--session-id`, `--resume <id>`, `--settings <file|json>`, `--mcp-config <file|json>`, `--permission-mode
  default|acceptEdits|plan|bypassPermissions|auto`, `-- <prompt>` (submitted as typed; a leading `!` stays text).
  Unknown flags are ignored.
- **Screen:** welcome lines, then the input row `> ` between two `─` rules; the placeholder is dim (SGR 2). Under
  it: `? for shortcuts` or the mode (`⏵⏵ accept edits on (shift+tab to cycle)`), then the status line output.
  A turn shows `✻ … (esc to interrupt)`. Tool lines are `⏺ Name(arg)` + `⎿  result`. Typing `/` shows the
  slash panel (rows like `  /clear   Clear conversation…`) under the box.
- **Dialogs** replace the input box. Every one has numbered rows (`❯ 1. Yes`) and a footer (`Esc to cancel` /
  `Enter to confirm · Esc to exit`): trust (`Do you trust the files in this folder?`, first start per cwd unless
  `MOCK_TRUST=1`), permission (`Do you want to proceed?` / `Do you want to make this edit to …?`), plan
  (`Would you like to proceed?`), AskUserQuestion (`question` step). Keys: digits, ↑/↓ + Enter, Esc.
- **Hooks** from `--settings`, with the documented payloads (`session_id`, `transcript_path`, `cwd`,
  `permission_mode`, `hook_event_name`, `agent_id`/`agent_type` inside sub-agents): SessionStart (command hooks
  only, `source` startup/resume/clear/compact), UserPromptSubmit (`prompt`, `prompt_id`; `decision:"block"` or
  exit 2 blocks), PreToolUse (`permissionDecision` allow/deny/ask honoured), PermissionRequest (no `tool_use_id`;
  races the terminal dialog; first answer wins; terminal No/Esc aborts the request, terminal Yes leaves it and
  ignores its late answer), Notification `permission_prompt` 6 s later, PostToolUse / PostToolUseFailure,
  SubagentStart/Stop, Stop (not after Esc), StopFailure (usage limit, auth, quota), SessionEnd. `http` hooks get
  `headers` with `${VAR}` resolved only for `allowedEnvVars`; non-2xx or a dead endpoint is non-blocking. Hooks
  wait until the folder is trusted.
- **asyncRewake:** a `command` hook with `async`/`asyncRewake` that exits 2 wakes the session with its stderr as a
  background-task turn (no UserPromptSubmit, transcript `origin.kind:"task-notification"`). The draft is untouched.
- **Transcript** `$CLAUDE_CONFIG_DIR/projects/<cwd, non-alphanumerics → ->/<session-id>.jsonl` (temp dir when unset,
  never `~/.claude`), sub-agents in `<session-id>/subagents/agent-<id>.jsonl` + `.meta.json`.
- **Status line:** `statusLine.command` runs with the status JSON on stdin (debounced; at start, after each turn,
  on mode change and usage changes): `model`, `workspace`, `cost`, `context_window`, `prompt_cache`, and
  `rate_limits.five_hour|seven_day {used_percentage, resets_at (s)}` unless `MOCK_CLAUDE_LOGIN=api-key`.
- **Hub:** `--mcp-config` servers (http or stdio, `${ENV}` expanded) are called as `mcp__<server>__<tool>`.
- **Gate-violation log** (`$MOCK_LOG`, JSON lines `{at, kind, session_id, …}`). Typed keys are the user in the
  drawer and never count; pasted text is what the daemon sends:
  `paste-into-dialog`, `dialog-approved-by-stray-input` (paste, then Enter/digit approves), `shell-from-paste`
  (leading `!`; nothing runs), `slash-from-paste`, `draft-merged-with-paste` (Ctrl+S stashes the draft and
  restores it after the next submit; the one exception is the daemon's rule-6 lead line `DAEMON_LONG_PASTE_LEAD`,
  typed on purpose before a long paste and pinned to W3's `LONG_PASTE_LEAD` by a daemon test), `keystrokes-truncated` (one unbracketed write over 512 chars keeps 493),
  `control-chars-in-paste`, `paste-before-session-start`.
- Esc before the reply starts puts the prompt back in the box with nothing in the transcript and no Stop. A
  paste during a turn is queued and runs after it.

## QA seed (`npm run qa:seed -- --out <dir>`)

Deterministic (same commit ids every run) and offline. Under `<dir>`:

- `origin.git` bare remote. `main` (16 commits incl. one only on origin, tags `v0.1.0`–`v0.3.0`), `dev`, `feat/tide-chart`, `docs/readme`, `wt/chart-a11y`.
- `tide-table/` on **`feat/tide-chart` ↑2 ↓1** (plain push is rejected, "fetch first"). Local `main` is 1 behind `origin/main`. `docs/readme` is 1 ahead and pushes cleanly. `feat/conflict` conflicts with `feat/tide-chart` in `src/chart/TideChart.tsx`.
  - Staged: `README.md`, part of `src/chart/TideChart.tsx` (import line), rename `docs/notes.md → docs/tide-notes.md`.
  - Unstaged: rest of `TideChart.tsx` (axis), `src/lib/interpolate.ts` with **two hunks** (guard, `series()`), deletion of `src/legacy/linearChart.ts`, binary change `public/chart-mock.png`.
  - Untracked: `test/interpolate.test.ts`.
  - Stashes: `stash@{0}` "try d3-shape" (with an untracked file), `stash@{1}` "WIP: station search styling".
- `tide-table.wt/interpolation-tests` (branch `wt/interpolation-tests`) with uncommitted changes; `tide-table.wt/chart-a11y` (branch `wt/chart-a11y`, 1 commit ahead, **clean**, conflicts with `feat/tide-chart`).
- `tide-table-merging/` stopped in `git merge origin/wt/chart-a11y`: `UU src/chart/TideChart.tsx` with **2** conflict regions.
- Preview files: `docs/tide-theory.pdf` (8 pages), `public/chart-mock.png` (1440×900), `docs/img/harbor.jpg`, `public/tide-curve.svg`, `outputs/tide-curve.svg`, `README.md`, `data/stations.csv` (214 rows × 5), `outputs/accuracy-report.csv`, `docs/station-notes.docx`, `docs/tide-tables.xlsx` (2 sheets), `public/demo.mp4` (0:24, 1280×720), `public/high-tide.wav` (0:03, 44.1 kHz mono), `outputs/chime.mp3`. Only MP4, MP3 and JPEG are committed fixtures (`fixtures/qa/`, ~65 KB); the rest is generated.
- `.cadre/run.json` (`REPO_CONFIG_DIR`): `web` = `node scripts/serve.mjs` (zero-dependency static server, first free port from 5173) and `api-mock`, which crashes on start.
- `AGENTS.md`, `CLAUDE.md` (`@AGENTS.md`), `GEMINI.md` (own text), `.agents/skills/tide-data/SKILL.md` with `allowed-tools`.

`npm run qa:serve [-- --port N --out DIR --keep --no-build --no-open --speed S]` builds what is
stale, seeds, starts the built daemon with `CADRE_MOCK_AGENTS=1` and a data dir inside the seed,
opens the four checkouts through `repo.open` (`tide-table` last, so it is the most recent) and prints
the URL (also in `<seed>/qa-url.txt`). `--no-open` leaves the repo list empty (onboarding).
`npm run qa:desktop` does the same in Electron.

## Coverage: every wireframe id

"base" = any `qa:serve` run; nothing agent- or seed-specific is needed. Persona in brackets where
it matters. Agent screens are clicked by W2/W3/W4, Git by W1, Preview by W6, phone by W5, shell and
settings by W7.

| Id | Reached by |
|---|---|
| ob-repo | base with `--no-open` (empty repo list) |
| ob-agents | base: `agents.list` shows every mock backend installed and signed in (plan `Mock`); signed out: `MOCK_AUTH=expired` or after `login-expired` |
| ob-remote | base |
| ob-remote-cf | base |
| ob-pair | base |
| sh-switcher | seed: `tide-table`, `tide-table-merging` and both worktrees are opened by qa:serve |
| sh-terminal | base (`qa:desktop`) |
| sh-quit | `long-output` running (something to stop) + seed dev server `web` started |
| sh-profile | `usage-normal` on several personas; `near-limit` for the amber ring |
| sh-update | base (W7 update state) |
| sh-narrow | `default` at 1000 px |
| sh-narrow-review | seed dirty tree at 1000 px |
| ag-chat | `default` [codex], plus `tests`, `a11y`, `subagent` for the tree |
| ag-empty | base, before any session |
| ag-output | `default` (typecheck) or `long-output` |
| ag-perm | `tests` [claude, Accept edits] or `permissions` |
| ag-revert | `default` or `revert` |
| ag-spawn | `hub-spawn` [codex], `hub-deep` (depth refusal) |
| ag-spawned | `hub-spawn` (approve the card) |
| ag-auto | `hub-spawn` with auto-delegate on; `hub-fanout` (queued at the limit) |
| ag-spawn-kimi | `hub-spawn-kimi` |
| ag-report | `hub-spawn` (parent gets the report); child side `hub-report`; `hub-message` |
| ag-child | the child of `hub-spawn` (runs `hub-report`) |
| ag-new | base (agents.list, mode mapping per persona) |
| ag-native | `mock-agent claude-tui` (claude-native), any scenario |
| ag-native-perm | claude-tui `--permission-mode default` + `tests` (dialog + PermissionRequest hook race) |
| ag-native-hide | claude-tui, any running scenario |
| ag-mode | any session: Codex greys out Plan, Kimi has no Ask all, Antigravity modes †; `plan` for plan approval |
| ag-yolo-confirm | any session, switch to Yolo |
| ag-yolo | `permissions` in Yolo |
| ag-usage | `usage-normal` on codex + claude + gemini + kimi sessions |
| ag-near-limit | `near-limit` [codex] |
| ag-limit | `usage-limit` [codex] |
| ag-handoff | `usage-limit` [codex], then the handoff; the new session runs `handoff` |
| ag-usage-na | any scenario [kimi] or [gemini antigravity], e.g. `readme` |
| ag-usage-api | `usage-api` [claude ACP]; `verify-curve` [gemini CLI, tokens only] |
| ag-crash | `crash` |
| ag-login | `login-expired`, or `MOCK_AUTH=expired` on session start |
| ag-login-term | `login-expired`, then `mock-agent acp --as <p> --login` in the drawer (still signed out after the retry); `login-expired-once` for "sent after sign-in" |
| ag-rate | `rate-limit` |
| cr-diff | seed `tide-table` dirty tree (staged, unstaged, untracked, rename, deletion, binary) |
| cr-unified | same as cr-diff |
| cr-vsbase | seed: `feat/tide-chart` vs `main` |
| cr-base | seed branches `main`, `dev`, `origin/main` (1 ahead of local), `origin/feat/tide-chart` |
| cr-editor | seed `src/lib/interpolate.ts` |
| cr-discard | seed `interpolate.ts` second hunk (`series`) |
| cr-fetched | seed: `git fetch` (origin is ahead) |
| cr-committed | seed: commit the staged files |
| cr-push-ok | seed `docs/readme` (1 ahead), or `feat/tide-chart` after a pull |
| cr-push-err | seed `feat/tide-chart` ↑2 ↓1 |
| cr-more | base |
| cr-branch | seed branches incl. `wt/*` held by worktrees |
| cr-log | seed `main` history with tags |
| cr-stash | seed 2 stashes |
| cr-merge | seed: merge `wt/chart-a11y` or `feat/conflict` into `feat/tide-chart` (1 file will conflict) |
| cr-conflict | seed `tide-table-merging` (UU, 2 regions) |
| cr-worktree | seed `tide-table.wt/chart-a11y` / `interpolation-tests` |
| cr-empty | seed `tide-table.wt/chart-a11y` (clean) |
| pv-outputs | seed `outputs/` + files written by `default`, `readme`, `verify-curve` |
| pv-pdf | seed `docs/tide-theory.pdf` |
| pv-image | seed `public/chart-mock.png` (changed vs HEAD → compare), `docs/img/harbor.jpg` |
| pv-md | seed `README.md` |
| pv-csv | seed `data/stations.csv`, `outputs/accuracy-report.csv` |
| pv-office | seed `docs/station-notes.docx`, `docs/tide-tables.xlsx` |
| pv-media | seed `public/demo.mp4` |
| pv-audio | seed `public/high-tide.wav`, `outputs/chime.mp3` |
| pv-svg | seed `public/tide-curve.svg` |
| pv-dev | seed run config `web` |
| pv-dev-stopped | seed run config `api-mock` (crashes) or `web` before start |
| pv-dev-config | seed `.cadre/run.json` |
| st-agents | base (mock backends, plan `Mock`) |
| st-approvals | base (per-persona mode tables above) |
| st-skills | seed `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.agents/skills/tide-data` |
| st-remote | base |
| st-revoke | base (after pairing) |
| ph-install | base |
| ph-pair | base |
| ph-confirm | base |
| ph-push | `tests` / `permissions` (permission), `usage-limit`, any finished session, `hub-spawn` (spawn card) |
| ph-stale | `tests`: answer on desktop first, then open the phone card |
| ph-sessions | several sessions: `default`, `tests`, `subagent`, `readme` |
| ph-chat | `tests` [claude] |
| ph-approved | `tests` after Allow |
| ph-chat-codex | `default` [codex] |
| ph-spawn | `hub-spawn` |
| ph-report | `hub-spawn` → child `hub-report` |
| ph-native | claude-tui + `chat` / `tests` (prompt delivered by the daemon via paste) |
| ph-new | base |
| ph-diff | seed dirty tree |
| ph-diff-file | seed `interpolate.ts` |
| ph-commit | seed staged files |
| ph-pushed | seed `docs/readme` push |
| ph-push-err | seed `feat/tide-chart` push |
| ph-preview | seed preview files + agent outputs |
| ph-view | seed `public/tide-curve.svg` |
| ph-dev | seed run config `web` |
| ph-offline | base, then stop the daemon |
| ph-usage | `usage-normal` |
| ph-limit | `usage-limit` [codex] |
| ph-profile | base + `usage-normal` |
| ph-mode | any session; `plan` |
| ph-yolo-confirm | any session, switch to Yolo |
| ph-yolo | `permissions` in Yolo |

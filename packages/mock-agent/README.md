# Mock agent

Dev/QA stand-ins for real agent CLIs. The daemon reaches this package only through
`packages/daemon/src/modules/agents/launch.ts`; packaged releases do not include it. Scenario behavior and wire details
are documented in `scenarios/README.md`.

## Entry points

| Entry | Purpose |
|---|---|
| `bin/mock-agent.mjs` | Executable launcher; runs TypeScript directly with Node ≥24 and the `development` condition. |
| `src/cli.ts` | Commands: `acp --as <provider> [--backend <id>]`, `claude-tui`, `fake-hub`, `scenarios`. |
| `src/testing.ts` | Test-only ACP drivers: `startInProcess`, `startProcess`, `fakeHubServer`, `MOCK_AGENT_CLI`. |

Common environment: `MOCK_SPEED=0` removes delays, `MOCK_SCENARIO` picks the first-turn scenario, `MOCK_STATE_DIR`
stores sessions/auth, `MOCK_AUTH=expired` starts signed out, and `MOCK_LOG` records native-input gate violations.

## Root implementation files

| File | Purpose / key exports |
|---|---|
| `src/personas.ts` | Provider/backend quirks, modes, permissions, auth and usage channels; `PERSONAS`, `personaFor`. |
| `src/scenarios.ts` | Scenario/step schema, JSON loading, `#scenario:` parsing and default selection. |
| `src/files.ts` | Confined real reads/edits/deletes inside the session cwd. |
| `src/jsonrpc.ts` | Newline-delimited JSON-RPC peer and protocol constants. |
| `src/cli.ts` | Dispatches the executable commands without duplicating launch logic. |
| `src/testing.ts` | In-process/child-process mock clients used by daemon and mock tests. |
| `src/scenarios.test.ts`, `src/files.test.ts` | Root scenario-selection and file-confinement tests. |

## `src/acp/` — real ACP v1 over stdio

| File | Purpose |
|---|---|
| `agent.ts` | `MockAcpAgent`: ACP requests, sessions, auth, cancellation, child registry and hub clients. |
| `runner.ts` | `Turn`: executes scenario steps, streams updates, holds plan-mode mutations and handles cancellation. |
| `session.ts` | Persisted `SessionRecord` store and session list/load/resume support. |
| `turnTypes.ts` | Runner host/target contracts, updates and cancellation error. |
| `toolCall.ts` | Shared tool-call lifecycle, permission requests and outcomes. |
| `toolSteps.ts` | Read/search/edit/delete/execute/fetch step handlers; commands only emit scripted output. |
| `subagent.ts` | Nested child-session simulation and updates. |
| `planApproval.ts` | Plan approval and deferred-step release. |
| `usage.ts` | Converts scenario usage to each persona's ACP updates/metadata. |
| `extensions.ts` | Extra scenario handlers for hub calls and failures. |
| `agent.test.ts`, `hub.test.ts` | ACP protocol and hub integration tests. |

## `src/scenario/` — transport-neutral steps

| File | Purpose |
|---|---|
| `mcpClient.ts` | Stdio/HTTP MCP client and hub-server discovery. |
| `hub.ts` | Hub-step templating, result saving, polling and outcome branches. |
| `policy.ts` | Classifies mutations/outside-repo actions for persona permission policy. |
| `usage.ts` | Per-turn usage state and limits. |
| `policy.test.ts` | Permission-classification tests. |

## `src/tui/` — fake interactive Claude

| File | Purpose |
|---|---|
| `claude-tui.ts` | `runClaudeTui` / `ClaudeTui`: PTY screen, prompts, turns, hooks, transcript, usage and hub wiring. |
| `host.ts` | `TuiHost`/`TuiIo` contracts, modes and turn errors. |
| `args.ts` | Claude-compatible flag/settings/MCP parsing. |
| `dialog.ts` | Trust, permission, plan and question dialog models/rendering. |
| `hooks.ts` | Command/HTTP hooks, permission replies and status-line execution. |
| `keys.ts` | Key/paste parsing and intentional dangerous-input reproduction. |
| `prompt.ts` | Input buffer, drafts, paste and submission behavior. |
| `screen.ts` | ANSI screen and visible-text helpers. |
| `status.ts` | Status-line JSON matching Claude's shape. |
| `steps.ts` | Scenario execution for the TUI host. |
| `toolCall.ts` | Tool dialogs, hook races, output and permission outcomes. |
| `transcript.ts` | Claude-compatible JSONL transcripts and sub-agent files. |
| `trust.ts` | Per-cwd mock trust state. |
| `claude-tui.test.ts` | Native TUI behavior tests. |

## Data and test doubles

| Path | Purpose |
|---|---|
| `scenarios/*.json` | Scripted sessions; one file per named scenario. |
| `scenarios/README.md` | Scenario catalog, personas, wire behavior, native TUI and QA-seed coverage. |
| `fixtures/qa/` | Binary preview fixtures consumed by `scripts/qa-seed.mjs`. |
| `src/hub/fakeHub.ts` | Canned stdio hub MCP server for isolated mock tests; `runFakeHub`. |

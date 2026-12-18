# Shared contracts

`@aieditor/shared` is the only workspace package the UI, daemon, desktop shell and mock agent share. It imports no
workspace code. Domain data and wire contracts live here; product behavior stays in the owning package.

## Public entry points

| Import | Use |
|---|---|
| `@aieditor/shared` → `index.ts` | Re-exports app constants, domain types, `METHODS`, events, protocol and hub-tool contracts. |
| `@aieditor/shared/version` → `version.ts` | Node-only `versionFromGit(cwd)`; never import this from browser code. |

## Root files

| File | Purpose / key exports |
|---|---|
| `index.ts` | Package barrel listed above; add a new root contract here. |
| `assistantPrompts.ts`, `promptCopy.ts` | Prompt keys, enabled defaults, built-in text and the desktop review contract (`PromptProposal`). |
| `app.ts` | `APP_NAME`, ids, legacy names, `APP_ENV_PREFIX`, `REPO_CONFIG_DIR`, `HUB_MCP_NAME`, token env names. |
| `events.ts` | `EventMap`, `EventTopic`, `DESKTOP_ONLY_TOPICS`; every daemon → client event payload. |
| `protocol.ts` | WebSocket frames, close codes, HTTP route constants, `PROTOCOL_VERSION`. |
| `methods.ts` | Composes all RPC tables into `METHODS`; derives `MethodName`, params and result types. |
| `hubTools.ts` | `HUB_TOOLS`, input/result schemas and JSON-Schema conversion shared by the daemon hub and mock agent. |
| `version.ts` | Release-tag lookup for Node entry points and packaging; separate package export. |
| `methods.test.ts` | Checks RPC composition, validation and access contracts. |
| `hubTools.test.ts` | Checks hub tool names and schemas. |

## `domain/`

| File | Purpose / key exports |
|---|---|
| `agents.ts` | Provider/backend ids, approval modes, backend/model metadata, sessions (including wait and completion timestamps), chat items, tool formatting. |
| `approvals.ts` | Permissions, AskUserQuestion answers, spawn requests, hub messages and session-limit overrides. |
| `desktop.ts` | `DesktopBridge`, `UpdateEvent` (including a newer version being fetched before restarting), `MenuEvent`, keep-awake IPC contract between Electron and the UI. |
| `git.ts` | Repositories, branches, status, diffs, history, stashes, conflicts, worktrees and editor file types. |
| `harnesses.ts` | `HARNESSES` CLI capabilities plus install/login command helpers. |
| `knowledge.ts` | Agent tools/MCP capabilities and memory entries/types. |
| `connectors.ts` | Connectors: the MCP servers the app adds to every session (names only, never stored values). |
| `system.ts` | Preview, dev server, terminal, native attention, remote/pairing, skills and settings contracts. |
| `usage.ts` | Provider/session usage, rate windows, spend and source metadata. |
| `summarize.test.ts` | Tests command summarization helpers in `agents.ts`. |

## `methods/`

One table per domain: zod `params`, a phantom result type and `access: 'device' | 'desktop'`. Add a method to the
owning table, then register its handler in the matching daemon module. `methods.ts` must compose any new table.

| File | RPC table / purpose |
|---|---|
| `def.ts` | `MethodDef`, `Access` and the `def` helper. |
| `schemas.ts` | Shared strict schemas for ids, paths, refs, providers, backends and modes. |
| `app.ts` | `appMethods`: app information and event subscription. |
| `repos.ts` | `repoMethods`: recent/open/get/children/forget and first-run discovery/init. |
| `git.ts` | `gitMethods`: status, diff, staging, commits, refs, sync, stash, merge and conflicts. |
| `worktrees.ts` | `worktreeMethods`: list/create/remove. |
| `fs.ts` | `fsMethods`: confined list/read/write. |
| `sessions.ts` | `sessionMethods`: agent/model catalogs, session lifecycle, repository task edits and deletion, prompts, images, modes and resume. |
| `approvals.ts` | `approvalMethods`: permission list/respond/answer. |
| `hub.ts` | `hubMethods`: spawn approval, delegation, handoff, limit overrides and the phone-safe Kimi approval switch. |
| `usage.ts` | `usageMethods`: snapshot/refresh. |
| `preview.ts` | `previewMethods`: list/locate/signed URL. |
| `devserver.ts` | `devserverMethods`: configs, state, start/stop and logs. |
| `terminal.ts` | `terminalMethods`: list/open/write/resize/close/snapshot. |
| `remote.ts` | `remoteMethods`: remote providers, pairing, devices and push. |
| `settings.ts` | `settingsMethods`: settings get/set and desktop prompt proposal review. |
| `skills.ts` | `skillMethods`: skills, links and instruction fixes. |
| `knowledge.ts` | `knowledgeMethods`: agent tools and memory CRUD/share. |
| `connectors.ts` | `connectorMethods`: list, save, enable and remove connectors. |

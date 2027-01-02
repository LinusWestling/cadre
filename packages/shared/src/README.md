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
| `hubTools.ts` | `HUB_TOOLS`, input/result schemas and JSON-Schema conversion shared by the daemon hub and mock agent. Also defines the private desktop preview command and reply. |
| `version.ts` | Release-tag lookup for Node entry points and packaging; separate package export. |
| `methods.test.ts` | Checks RPC composition, validation and access contracts. |
| `hubTools.test.ts` | Checks hub tool names and schemas. |

## `domain/`

| File | Purpose / key exports |
|---|---|
| `account.ts` | The optional account as the desktop window sees it: `AccountStatus`, `ACCOUNT_WAYS`, and the website (`ACCOUNT_ORIGIN`, `ACCOUNT_DELETE_URL`, `ACCOUNT_PAGE_URL`). Its subscription and devices: `AccountSubscription`. |
| `agents.ts` | Provider/backend ids, approval modes, backend/model metadata, sessions (including wait and completion timestamps), chat items, tool formatting. |
| `approvals.ts` | Permissions, AskUserQuestion answers, spawn requests, hub messages and session-limit overrides. |
| `desktop.ts` | Electron bridge contracts for appearance, updates and menu events, plus daemon-to-Electron keep-awake and login messages. |
| `crashReport.ts` | Bounded local error data for the desktop preload and utility process. Main owns the Sentry payload. |
| `git.ts` | Repositories, branches, status, diffs, history, stashes, conflicts, worktrees and editor file types. |
| `harnesses.ts` | `HARNESSES` CLI capabilities, key removal effects and install/login command helpers. |
| `knowledge.ts` | Agent tools/MCP capabilities, sanitized discovery drafts and memory entries/types. |
| `mcpToml.ts` | Reads Codex-style MCP tables for discovery and manual paste. |
| `connectors.ts` | The MCP servers a user connected, their one switch and their launch eligibility. Shared checks require no credential values. |
| `automations.ts` | Automation inputs, the optional integration a run starts with, local schedule calculation, runs and desktop state. |
| `liveSummary.ts` | One inbox activity key and session counts for the native phone and desktop sender. |
| `notificationPreferences.ts` | Validated standard and visual notification preferences for a paired device. |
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
| `account.ts` | `accountMethods`: status, refresh, sign-in link, and the end of one sign-in by its number (cancel and sign-out). The subscription: read, check, the page to subscribe, add and remove a device. Desktop only. |
| `repos.ts` | `repoMethods`: recent/open/get/children/forget and first-run discovery/init. |
| `git.ts` | `gitMethods`: status, diff, review sources and type paths, staging, commits, refs, sync, stash, merge and conflicts. |
| `worktrees.ts` | `worktreeMethods`: list/create/remove. |
| `fs.ts` | `fsMethods`: confined list/read/write. |
| `sessions.ts` | `sessionMethods`: agent/model catalogs, session lifecycle, repository task snapshots, revision-checked edits, manual archive, restore and confirmed deletion of archived task versions, offer responses by ID and confirmed deletion, prompts, images, modes and resume. |
| `approvals.ts` | `approvalMethods`: permission list/respond/answer. |
| `hub.ts` | `hubMethods`: spawn approval, delegation, handoff, limit overrides and the phone-safe Kimi approval switch. |
| `usage.ts` | `usageMethods`: snapshot/refresh. |
| `preview.ts` | `previewMethods`: list/locate/signed URL. |
| `devserver.ts` | `devserverMethods`: configs, scoped state, start/stop, desktop takeover and logs. |
| `terminal.ts` | `terminalMethods`: desktop terminals and device-safe `native.attention` / `native.answer` for Claude dialogs. |
| `remote.ts` | `remoteMethods`: remote providers, pairing, devices and push. |
| `settings.ts` | `settingsMethods`: settings get/set and desktop prompt proposal review. |
| `skills.ts` | `skillMethods`: skills, links and instruction fixes. |
| `knowledge.ts` | `knowledgeMethods`: agent tools, desktop-only MCP import discovery and memory CRUD/share. |
| `connectors.ts` | `connectorMethods`: list, save, test, enable and remove connectors, review chat proposals. |
| `automations.ts` | `automationMethods` for desktop schedules, `automations.run` (Run now) and agent drafts. |

### Device notification preferences

`devices.notificationPreferences.get` takes empty params. `devices.notificationPreferences.set` takes the
preferences object directly and replaces the caller's stored preferences. Both return the complete object for the
authenticated paired device. Omitted fields use their defaults. All `standard` toggles default to true,
the `visual` toggles default to false, and `visual.followedSessions` defaults to an empty list.

### Native APNs registration

`push.native.registration` takes the APNs token and returns the HTTPS relay, the daemon public key and
`registered` (this daemon already holds a capability for that token). Otherwise the phone registers at the relay
itself, proven with App Attest (D120), then `push.native.register` sends the APNs token, stateless relay capability, sandbox/production
choice, optional ActivityKit push-to-start token, and a separate 32-byte AES key over its authenticated device
connection. `push.native.activity` sets the push-to-start token when key is omitted, or adds or removes the update token for one activity key. These are device-only
methods; alert plaintext never goes to the relay (D118).

`domain/text.ts` owns line breaks in text people write. Its copy in the other repository (desktop, iPhone) must match.

## Connect channel (v2)

The contract is `apps/connect/PROTOCOL.md` in the backend repository. Desktop and phone run the same `connect*.ts`
files. `connectProtocol()` lazy-loads `connect.ts`, which also exports the pairing helpers and the pacer.

| File | What it does |
|---|---|
| `connect.ts` | `channel()`: noise-libp2p XX with prologue `cadre-connect/v2` over one binary socket. `generateIdentity`, `identityId`, `validPin`. An authenticated `close` frame ends a session, its 4xxx code can carry a `reason`. An outer close conveys no authority. |
| `connectPairing.ts` | The QR text, the join, pin and code values derived from it, and the proof (`mac`) that binds both peer IDs. WebCrypto only. |
| `connectFrames.ts` | Packets. The ordered lane is a queue, bulk travels as 32 KiB fragments, and waiting ordered packets go before the next fragment. 16 MiB per message, four open streams, bounded queues. |
| `connectContent.ts` | The one table that decides lane and compression by RPC method and content. A request with the same `after` key as an unsent bulk request follows it. |
| `connectPace.ts` | `ConnectPacer`: 3 MiB/s with a 4 MiB burst and 256 messages/s, below what the relay ends a pair for. Keep one per route across redials. |
| `connectText.ts` | Sends the growing text of the last agent item as a prefix length plus the rest. Starts empty on every channel. |
| `connectAccess.ts` | `ConnectScope`: `full` is what a self-managed phone may do, `limited` is the reviewed list of methods, topics and sessions. |

`channel.send` returns false when it refuses one frame (over 16 MiB, or too much bulk waiting). The channel stays
open. New methods are ordered and uncompressed until they are listed in `connectContent.ts`, and unavailable in
`limited` access until they are listed in `connectAccess.ts`. Never compress a reply that can carry a credential.

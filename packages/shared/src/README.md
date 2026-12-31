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
| `agents.ts` | Provider/backend ids, approval modes, backend/model metadata, sessions (including wait and completion timestamps), chat items, tool formatting. |
| `approvals.ts` | Permissions, AskUserQuestion answers, spawn requests, hub messages and session-limit overrides. |
| `desktop.ts` | Electron bridge contracts for appearance, updates and menu events, plus daemon-to-Electron keep-awake and login messages. |
| `git.ts` | Repositories, branches, status, diffs, history, stashes, conflicts, worktrees and editor file types. |
| `harnesses.ts` | `HARNESSES` CLI capabilities plus install/login command helpers. |
| `knowledge.ts` | Agent tools/MCP capabilities, sanitized discovery drafts and memory entries/types. |
| `mcpToml.ts` | Reads Codex-style MCP tables for discovery and manual paste. |
| `connectors.ts` | Per-chat and automation MCP access and launch eligibility. Shared checks require no credential values. |
| `plugins.ts` | Portable v1 Cadre plugin manifests, setup validation and installed revisions. |
| `automations.ts` | Automation inputs, source grant checks, local schedule calculation, prepared runs and desktop state. |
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
| `connectors.ts` | `connectorMethods`: list, save, test, enable and remove connectors, review chat proposals. Desktop-only Cadre plugin list, test, save and removal. |
| `automations.ts` | `automationMethods` for desktop schedules, previews and issue access. |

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

Plan contracts live in `domain/plan.ts` and `methods/plan.ts`. Protocol 2 requires task identities for the new board writer.

## Optional Connect channel (unreleased)

`connectProtocol()` lazy-loads the same endpoint module on desktop and iPhone. The host supplies the
local Ed25519 identity (libp2p private key protobuf), a trusted remote peer ID and separate WSS credentials.
Exchange pins independently of the relay. Reject substitution, self-pairing, replay and unauthenticated
application traffic. The relay transports ordered binary messages of up to 65,537 bytes. Each connection
runs fresh noise-libp2p XX with prologue `cadre-connect/v1`. There is no plaintext fallback.

`connectFrames.ts` carries a four-byte big-endian size followed by a flag and a UTF-8 array of up to 32
protocol 2 frames (4 MiB limit, 8 ms batch, 8 MiB queue). Flag 1 is standalone gzip for an explicitly eligible
large Git status result. Requests, credentials, chat, approval and mixed batches use 0. No shared compression
state. `connectText.ts` optionally replaces the last matching agent item's text prefix by its UTF-16
length in a top-level `prefix` field. A new channel starts empty. An authenticated `close` ends a session. Its 4xxx
code can include an optional `reason` for hello timeouts and retry delays. A self-unpair receipt precedes
the close in the same batch. Older peers can omit or ignore the reason. Outer closes convey no authority.
The ordinary device hello, subscription, cursor, prompt and cancellation contracts run inside this stream.
No customer setup or grant issuer is enabled.

`connectAccess.ts` defines the closed set of methods, event topics and prompt-capable sessions. The desktop
enforces it on every request. The phone also uses it to avoid unsupported requests and subscriptions.
New methods, modes, topics and agent backends need explicit review to become available on Connect.

A `ConnectScope` selects between `restricted` (that closed set) and `parity`, which is the authorization a
self-managed paired device already has. The desktop decides the scope per request from a local entitlement and
reports it in `AppInfo.connect`, which is presentation only. Desktop-only methods and topics, capability checks,
explicit consent, trusted pairing and revocation apply in both scopes.

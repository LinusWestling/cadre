# Cadre architecture review

26 December 2026 · Baseline `3e58fee` on main

## Assessment

The most useful changes are at the points where work outlives a view, a connection or a session.
For example, the daemon could lose track of a closing process once its session disappeared. The UI could
lose track of a pending send when its composer disappeared. Both failures require a test that deliberately
changes the lifetime of a participant while work is pending.

This review compared the root rules with all five source trees, the CI checks and the area guides.
The runtime review concentrated on session and task flows, desktop and phone chat, agent selection
and workspace restoration. Seven of the last 25 non-merge commits at the baseline touched
`sessions/live.ts`. That makes it a useful place to look for overlap. Commit frequency alone cannot
measure the rate of regressions or establish why a particular feature failed.

## Findings and changes

| Priority | What we found | Change and evidence |
|---|---|---|
| High | Removing a session or detaching its handle could hide a pending start or close from shutdown. Connector loading could finish after quit and start a backend. | The registry tracks process operations independently of the visible entries and checks shutdown again after loading connectors. [Lifecycle regressions](../packages/daemon/test/sessions-lifecycle.test.ts) exercise all three races and the detached close after sign-out with fake backends. |
| High | Chat and terminal presentations owned separate pending messages. Unmounting could abandon a confirmation and its deadline. | One [send store](../packages/ui/src/domains/sessions/sends.ts) per transcript stays subscribed through settlement. [Store tests](../packages/ui/src/domains/sessions/data.test.ts) cover switching, timeout, failure, pause and catch-up. [Draft tests](../packages/ui/src/tabs/agent/composerDraft.test.ts) cover edits during recovery, including a failed storage write. |
| High | The switcher and startup each fetched the same list. A stale list or checkout answer could win. | [One subscription](../packages/ui/src/state/repositories.ts) owns the snapshot and cancels outdated loads. The host gives explicit selection precedence. [Tests](../packages/ui/src/state/repositories.test.ts) cover refresh order, missing checkouts, hidden repos and disconnect. |
| Medium | Phone readiness could describe a different backend of the same provider. A command shown in a permission card also appeared as a tool row. | Use the selected [backend's readiness](../packages/ui/src/domains/agents/providerStatus.test.ts) and the [shared timeline filter](../packages/ui/src/tabs/agent/timeline/timeline.test.ts) for the visible approval. Keep queued commands and edit diffs visible. |
| Medium | The session registry had grown to 1,812 lines. Repository task offers and revision changes were mixed with backend lifecycle. | [SessionTasks](../packages/daemon/src/modules/sessions/sessionTasks.ts) owns task operations and event order. The existing session store remains the sole writer. The [task](../packages/daemon/test/sessions-task.test.ts) and [archive](../packages/daemon/test/sessions-task-archive.test.ts) tests run unchanged. |
| Medium | Four imports ran counter to the intended UI order. The checker only scanned UI and daemon modules, and patterns could miss imports or match quoted examples. | Inject API context and keep navigation in state. [Boundary tests](../scripts/check-boundaries.test.ts) cover parsed JS and TS dependencies, package direction, daemon contracts and UI layers. CI requires the command. |
| Medium | The daemon README maintained two overlapping maps. Architecture guidance repeated changing access and provider tables and described obsolete QA steps. | Keep one ownership inventory per area and link to executable policy. [Map tests](../scripts/architecture.test.ts) flag missing paths, unlisted domains and modules, missing contract files and additions to the empty allowlist. |

## How to verify

Run the [repository checks](../README.md#develop). For a fast reproduction run
`npx vitest run scripts/architecture.test.ts scripts/check-boundaries.test.ts packages/daemon/test/sessions-lifecycle.test.ts packages/ui/src/domains/sessions/data.test.ts packages/ui/src/state/repositories.test.ts`.
Use mocked or recorded agent responses throughout.

## Remaining risks

- A backend that never resolves a start or close can still delay shutdown. Test that case with a controlled
  backend before changing shutdown deadlines or kill policy.
- Session lifecycle and backend callbacks still share mutable entries. Keep new task policy outside the
  registry. Further splits need a concrete independent owner and tests for interleavings.
- The import checker cannot establish event order, CSS ownership or behaviour of computed module paths.
  The UI domains README lists styles that are still coupled to screens.
- Store and policy tests cannot establish focus, keyboard or scroll behaviour in a live renderer. Pending
  send state lasts for the in-memory transcript cache. It does not survive process loss.

# UI API layer

Typed WebSocket access and live client state. This layer sits above `design/` and below `domains/`; it contains no
screen markup. Domain hooks in `domains/<domain>/data.ts` are the normal consumer. It serves the desktop window only;
the iPhone app has its own client in cadrePhone.

| File | Public entry points / purpose |
|---|---|
| `client.ts` | `ApiClient` (`call`, `on`, `onState`, `wake`, reconnect), `ApiError`, desktop token helpers and connection timing. |
| `context.ts` | `AppProvider` supplies the client, connection status and error toast through `ApiContext`. API hooks use `useApiContext` and stay independent of app state. |
| `foreground.ts` | `watchForeground`: page visibility and network events → `wake()`; mounted by `state/app.tsx`. |
| `live.ts` | `LiveStore` (including `refreshAfterWrite` for missed mutation events), `liveFamily`, `useLiveStore`; `createLiveStore`/`useLiveList` and `createLiveValue`/`useLiveValue` for snapshot + event state (`reloadOn`: an event that carries nothing, so the value is loaded again). |
| `action.ts` | `useAction`: busy state and error toast for screen mutations; `attempt`, `toastError`; `Attempt` result type. |
| `savedSwitch.ts` | `useSavedSwitch`: a switch that moves at once, saves one choice at a time per setting (also when it is closed and opened again) and goes back when the save fails (`SwitchFailed` in the kit says so). |
| `switches.ts` | `useSwitches` / `createSwitches`: the same for a switch in a list (a row of integrations, of automations). It moves at once, settles quick taps with one more save on top of what the last one returned, and goes back when a save fails. |
| `hooks.ts` | `useRpc` for request/reload state (passing null disables it and drops its last result), `useEvent` for subscriptions, `isNotImplemented`. |
| `latest.ts` | `latest()` request gate: only the newest overlapping request may publish its result. |
| `live.test.ts`, `client.test.ts`, `foreground.test.ts`, `action.test.ts`, `latest.test.ts` | Connection, race, live-reducer and mutation tests. |

Data flow: domain store calls an RPC from `packages/shared/src/methods/` → `ApiClient` sends it → daemon handler
answers → domain store applies the snapshot → daemon events update the same store → a screen reads the domain hook.

**Kept lists** (`keep` in a `createLiveStore` spec, used by transcripts). When the last reader leaves, the store stops
listening but keeps its data and the answer's cursor, in memory only. The next reader sees that data in its first
render while the store loads what changed `since` the cursor; a reconnect takes the same path. The answer is folded into
the data as it was when the store stopped following, not into what is shown: an event that arrives before the answer may
be newer than items still missing. At most `max` unread stores stay, `dropOn` names events that drop one, and
`unauthorized` (unpaired, revoked) drops all. `whenCurrent()` resolves when a store has caught up.

**Subscription.** `events.subscribe` is sent once per tick, before the calls made in that tick, and only when it changed.

Do not add ad-hoc `api.call` effects to screens; add or extend the owning domain's `data.ts` instead.

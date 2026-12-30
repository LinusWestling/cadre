# UI API layer

Typed WebSocket access and live client state. This layer sits above `design/` and below `domains/`; it contains no
screen markup. Domain hooks in `domains/<domain>/data.ts` are the normal consumer.

| File | Public entry points / purpose |
|---|---|
| `client.ts` | `ApiClient` (`call`, `on`, `onState`, `follow`, `pause`/`wake`, reconnect/pairing), `ApiError`, `PausedError`, token helpers and connection timing. |
| `context.ts` | `AppProvider` supplies the client, connection status and error toast through `ApiContext`. API hooks use `useApiContext` and stay independent of app state. |
| `foreground.ts` | `watchForeground`: page visibility and network events → `pause()`/`wake()`; mounted by `state/app.tsx`. |
| `live.ts` | `LiveStore` (including `refreshAfterWrite` for missed mutation events), `liveFamily`, `useLiveStore`; `createLiveStore`/`useLiveList` and `createLiveValue`/`useLiveValue` for snapshot + event state. |
| `action.ts` | `useAction`: busy state and error toast for screen mutations; `attempt`, `toastError` (silent for `PausedError`); `Attempt` result type. |
| `savedSwitch.ts` | `useSavedSwitch`: a switch that moves at once, saves one choice at a time per setting (also when it is closed and opened again) and goes back when the save fails (`SwitchFailed` in the kit says so). |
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

**Large device requests.** A welcome advertising `requestParts` lets the phone split large requests into
ordered parts. One authenticated socket holds at most one incomplete request. Disconnect discards it.
The complete request still passes through the usual size limit and method validation.

**Subscription.** `events.subscribe` is sent once per tick, before the calls made in that tick, and only when it changed. A
phone also sends `sessions`: the ones with a reader (`follow`, done by stores with `ofSession`). The desktop gets all.

**Pause.** A phone (a client with a device token) has no socket while its app is hidden: state `paused`, not `offline`.
The socket closes at once, or when the calls in flight are answered (at most `PAUSE_GRACE_MS`); a call cut off by it
rejects with `PausedError`, which is never shown. `wake()` connects at once and calls made meanwhile wait for it. The
desktop and a phone that is pairing never pause.

Do not add ad-hoc `api.call` effects to screens; add or extend the owning domain's `data.ts` instead.

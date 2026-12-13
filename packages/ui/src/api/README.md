# UI API layer

Typed WebSocket access and live client state. This layer sits above `design/` and below `domains/`; it contains no
screen markup. Domain hooks in `domains/<domain>/data.ts` are the normal consumer.

| File | Public entry points / purpose |
|---|---|
| `client.ts` | `ApiClient` (`call`, `on`, `onState`, reconnect/pairing), `ApiError`, token helpers and connection timing. |
| `live.ts` | `LiveStore`, `liveFamily`, `useLiveStore`; `createLiveStore`/`useLiveList` and `createLiveValue`/`useLiveValue` for snapshot + event state. |
| `action.ts` | `useAction`: busy state and error toast for screen mutations; `Attempt` result type. |
| `hooks.ts` | `useRpc` for request/reload state, `useEvent` for subscriptions, `isNotImplemented`. |
| `latest.ts` | `latest()` request gate: only the newest overlapping request may publish its result. |
| `live.test.ts`, `client.test.ts`, `action.test.ts`, `latest.test.ts` | Connection, race, live-reducer and mutation tests. |

Data flow: domain store calls an RPC from `packages/shared/src/methods/` → `ApiClient` sends it → daemon handler
answers → domain store applies the snapshot → daemon events update the same store → a screen reads the domain hook.
Do not add ad-hoc `api.call` effects to screens; add or extend the owning domain's `data.ts` instead.

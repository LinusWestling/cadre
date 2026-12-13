# Phone companion

Phone-only navigation and adapters around the same domain data/components used on desktop. `main.tsx` mounts
`PhoneApp` whenever the window has no desktop token. Device-capable RPCs and event restrictions are defined in
`packages/shared/src/methods/` and `packages/shared/src/events.ts`.

| File/folder | Purpose / entry points |
|---|---|
| `PhoneApp.tsx` | `PhoneApp`: install → pair → confirm → main flow, reconnect/offline/revoked gates, viewport and push setup. |
| `PhoneMain.tsx` | `PhoneMain`, `PhoneNav`: session-list/chat/new-session/profile navigation. |
| `PhoneGate.tsx` | Install, pairing, word confirmation, offline and revoked pages; device/host helpers. |
| `SessionList.tsx` | Repository session list, status summaries and navigation to chat. |
| `NewSession.tsx` | Provider/backend/model/effort/mode choices and first-prompt composition. |
| `ProfilePage.tsx` | Usage, settings allowed on device, notifications and unpair action. |
| `PhoneHeader.tsx` | Shared phone `BackButton`. |
| `sheets.tsx` | `UsageSheet`, `ModeSheet`, `YoloSheet` built on the design `Sheet`. |
| `data.ts` | `useRepoSessions`: phone-specific selection over the sessions domain store. |
| `logic.ts` | Pure status labels, gate decisions and keyboard layout checks; `logic.test.ts` covers them. |
| `push.ts` | Service-worker registration and push resynchronization (`registerSw`, `resyncPush`). |
| `phone.css` | Phone layout, navigation and gate styles. |
| `chat/PhoneChat.tsx` | `PhoneChat`: transcript, composer, pending sends and native/session attention. |
| `chat/items.tsx` | Phone chat item, permission/question and stale-message renderers. |
| `chat/useTranscriptScroll.ts` | `useTranscriptScroll`: preserves bottom-following behavior. |
| `chat/chat.css` | Phone transcript/composer styles. |

Trace phone chat data through `domains/sessions/data.ts`, provider choices through `domains/agents/data.ts`, usage through
`domains/usage/data.ts`, and pairing/push through `domains/remote/data.ts` → `features/remote/` where a desktop
confirmation is required.

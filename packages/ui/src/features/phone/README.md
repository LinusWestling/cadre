# Phone companion

Phone-only navigation and adapters around the same domain data/components used on desktop. `main.tsx` mounts
`PhoneApp` whenever the window has no desktop token. Device-capable RPCs and event restrictions are defined in
`packages/shared/src/methods/` and `packages/shared/src/events.ts`.

| File/folder | Purpose / entry points |
|---|---|
| `PhoneApp.tsx` | `PhoneApp`: install → pair → confirm → main flow, reconnect/offline/revoked gates, viewport and push setup. |
| `PhoneMain.tsx` | `PhoneMain`: the sessions page with the open page (chat, new session, account) on top of it. |
| `nav.ts` | `usePages`, `PhoneNav`: the stack of pages, in step with the browser's history and with notification links. |
| `PhoneGate.tsx` | Install, pairing, word confirmation, offline and revoked pages; device/host helpers. |
| `SessionList.tsx` | The sessions page: provider login notices, Needs you, Working, Finished, Archived; project and usage in its header. |
| `NeedsYou.tsx` | Requests at the top of the sessions page, answered there or opened (questions, plans, spawn requests). |
| `NewSession.tsx` | Message first; chips for the project and workspace, agent and model, and approval mode. |
| `Attachments.tsx` | `useAttachments`, `AttachButton`, `AttachedImages`: images for a message (rules in `domains/sessions/images.ts`). |
| `ProfilePage.tsx` | Settings allowed on device, notifications and unpair action. |
| `PhoneHeader.tsx` | Shared phone `BackButton`. |
| `sheets.tsx` | `UsageSheet`, `ModeSheet`, `YoloSheet`, `RepoSheet` (projects with active/total agents), `SessionSheet` (a chat's menu) on the design `Sheet`. |
| `data.ts` | `useRepoSessions`: phone-specific selection over the sessions domain store. |
| `logic.ts` | Pure rules: page sections, row and request texts, gate decisions, keyboard; `logic.test.ts` covers them. |
| `push.ts` | Service-worker registration and push resynchronization (`registerSw`, `resyncPush`). |
| `useFloatSpace.ts` | `useFloatSpace`: measures a page's floating bottom stack and writes `--ph-float-h`, so what scrolls under it stays clear of it. |
| `phone.css` | Phone tokens (`--ph-*`, type sizes), pages, controls, sheets and gate styles. Touch targets are 44 px. The headers own the top inset (`--ph-top`) and float on glass; `phone.test.ts` guards that contract. |
| `chat/PhoneChat.tsx` | `PhoneChat`: header, transcript, provider login notice while waiting, and the composer or the request it waits for. |
| `chat/AskPanel.tsx` | The open permission request or question, in the composer's place. |
| `chat/Agents.tsx` | The agents at work for this chat, over the message box, with a short time line each; a tap opens an agent's chat. |
| `chat/Composer.tsx` | Message box with attach, send/stop, and the model and mode chips. |
| `chat/items.tsx` | Transcript items: messages, `Steps` (finished work in one line), reports, notes, stale card. |
| `chat/useTranscriptScroll.ts` | `useTranscriptScroll`: preserves bottom-following behavior. |
| `chat/chat.css` | Phone transcript, request panel and composer styles. The composer, the agents board and their chips float over the transcript in `.pfloat`, on `--ph-glass`. |

While the app is not on screen it has no connection (`conn === 'paused'`, `api/README.md`): the pages stay mounted with
what they show, and the grace before the offline page starts on return. `Item` is memoised: give it stable props.

Trace phone chat data through `domains/sessions/data.ts`, provider choices through `domains/agents/data.ts`, usage through
`domains/usage/data.ts`, and pairing/push through `domains/remote/data.ts` → `features/remote/` where a desktop
confirmation is required.

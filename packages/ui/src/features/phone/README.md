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
| `SessionList.tsx` | The sessions page: provider login notices, Needs you, Working, Finished, Archived; project and usage in its header. Repository tasks stay visible without chats. Active pins open a linked live parent or task details. Archived tasks have their own section with restore and confirmed permanent deletion. |
| `NeedsYou.tsx` | Requests at the top of the sessions page, answered there or opened (questions, plans, spawn requests). |
| `NewSession.tsx` | Checks the selected backend with `backendReady` before launch, including a remembered backend. Offers project, workspace, agent, model and approval mode choices. |
| `Attachments.tsx` | `useAttachments`, `AttachButton`, `AttachedImages`: images for a message (rules in `domains/sessions/images.ts`). |
| `ProfilePage.tsx` | Settings allowed on device, local appearance controls, notifications, a read-only Integrations summary, and unpair action. |
| `PhoneHeader.tsx` | Shared phone `BackButton`. |
| `sheets.tsx` | `UsageSheet`, `ModeSheet`, `YoloSheet`, `RepoSheet` (projects with active/total agents), `SessionSheet` (a chat's menu with separate Archive task and Archive chat actions) on the design `Sheet`. |
| `data.ts` | `useRepoSessions`: phone-specific selection over the sessions domain store. |
| `logic.ts` | Pure rules: page sections, row and request texts, gate decisions, keyboard; `logic.test.ts` covers them. |
| `push.ts` | Service-worker registration and push resynchronization (`registerSw`, `resyncPush`). |
| `useFloatSpace.ts` | `useFloatSpace`: measures a page's floating bottom stack and writes `--ph-float-h`, so what scrolls under it stays clear of it. |
| `phone.css` | Phone tokens (`--ph-*`, type sizes), pages, controls, sheets and gate styles. Touch targets are 44 px. The headers own the top inset (`--ph-top`) and float on glass; `phone.test.ts` guards that contract. |
| `chat/PhoneChat.tsx` | `PhoneChat`: header, transcript, provider login notice while waiting, and the composer or the request it waits for. |
| Claude prompts | `NativeAsk` in the sessions domain shows Claude’s choices and a bounded prompt with keys and a text field for unrecognized dialogs. `native.answer` targets the current prompt only. |
| `chat/AskPanel.tsx` | The open permission request or question, in the composer's place. |
| `chat/Agents.tsx` | The agents at work for this chat, over the message box, with a short time line each; a tap opens an agent's chat. |
| `chat/Composer.tsx` | Message box with attach, send/stop, contextual `/task` suggestions, verification drafts and the model and mode chips. Failed sends restore text from the current stored draft, including after a permission panel replaced the composer. |
| `chat/items.tsx` | Transcript items: messages, `Steps` (finished work in one line), reports, notes, stale card. |
| `chat/useTranscriptScroll.ts` | `useTranscriptScroll`: preserves bottom-following behavior. |
| `chat/chat.css` | Phone transcript, request panel and composer styles. The composer, the agents board and their chips float over the transcript in `.pfloat`, on `--ph-glass`. |

While the app is not on screen it has no connection (`conn === 'paused'`, `api/README.md`): the pages stay mounted with
what they show, and the grace before the offline page starts on return. `Item` is memoised: give it stable props.

Trace phone chat data through `domains/sessions/data.ts`, provider choices through `domains/agents/data.ts`, usage through
`domains/usage/data.ts`, and pairing/push through `domains/remote/data.ts` → `features/remote/` where a desktop
confirmation is required.

## Chat file links

The phone keeps assistant messages with local file references visible after a turn finishes. Markdown links,
file URLs and explicit `./file.ext` mentions use `ChatFileLink` and the session's signed file grant. The daemon
and UI copies of `chatFiles.ts` must recognize the same references. D52 still applies. There is no phone
Preview tab, dev server, workspace browser or `preview:` handler.

For a single UTF-8 HTML file up to 16 MiB, `ChatHtml` opens a sheet in the current chat. The app fetches the
signed text without redirects. `/api/chat-html-frame` serves only a constant, scriptless document. Its
`frame-src 'none'` blocks its child from navigating to network URLs. The child inherits the document's CSP
and gets `sandbox="allow-scripts"` and the file text as `srcdoc`. Never add `allow-same-origin`, place
file markup in the wrapper or pass the grant to the frame. The demo can run inline scripts and styles and
use data images, media and fonts. Desktop Preview shows HTML files through the same frame. It cannot depend on companion files, app storage, forms, popups or remote APIs.

This relies on browser enforcement. The page can still draw misleading controls or exhaust CPU and memory.
DNS hints and WebRTC vary by engine. The viewer disables DNS prefetch and the page's peer connection
constructors as extra precautions. Browsers without CSP WebRTC support provide no hard network isolation
guarantee. Keep the sheet title and close button outside the demo.

Ship the UI and daemon together and reload the connected phone PWA to pick up the new shell and CSP.
Smoke test over the paired HTTPS origin by tapping a PDF in an earlier assistant message, then a linked
HTML file in the final reply. Switch views in the demo and close the sheet to return to the same chat.

Sessions opens Notes on the phone stack. List and editor use `domains/plan/NotesView.tsx` and share the desktop draft and revision policy.

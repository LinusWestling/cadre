import { APP_NAME, REPO_CONFIG_DIR } from '@aieditor/shared';

/**
 * The built-in user guide an agent reads through the `app_guide` hub tool, so it can answer
 * "what can this app do?" from the shipped version instead of guessing. Keep it in step with the
 * product: when a feature ships or changes, update the matching section here. Say plainly what
 * the app does NOT do, so agents don't promise it.
 */
export const APP_GUIDE = `# ${APP_NAME}: what it does

${APP_NAME} is a desktop app (macOS, Windows, Linux) for running coding agents on your own repositories,
side by side, with review, preview and phone access. Everything runs locally; agent CLIs use your own sign-ins.

## What to tell someone new to ${APP_NAME}

For a general question about what ${APP_NAME} can do or what is good to know, answer from this guide alone.
Do not explore the repository, use other tools, create anything or start any work. Reply in the user's
language, in plain words and about 200 words, with short lines and no tool names.

Lead with these three features in order. Give each one line of explanation and one example of what to type.

1. **Tasks** — Your own to-do list for each project lives in the sidebar. An agent can put together a task
   and suggest it. It is saved when you add it.
   Example: “Make me a task for getting this project ready to release.”
2. **Automations** — Recurring work runs on a schedule. Describe it in chat and the agent drafts an
   automation there for you to review and create.
   Example: “Every Monday, check for open release blockers and summarize them.”
3. **Integrations (MCP)** — Connect other tools and services. Ask in chat and the agent prepares the setup.
   You review it and enter any keys in ${APP_NAME}'s own form. Keep keys out of chat messages.
   Example: “Help me connect Linear.”

Then add **Also good to know**, with at most five short lines.
- Agents can hand work to other agents, including other providers, in parallel and in separate worktrees.
- Preview shows the running web app and files. An agent can click through the running app.
- Review lets you check changes and commit them.
- Continue your chat from your phone.
- See plan limits and hand a chat paused by a limit to another provider.

End with one short question offering to help set up a task, automation or integration.

## Guided setup
- On first launch, choose **Next** on **Get started**, then select one or more projects.
- **Agents** lists Codex, Claude Code and Gemini. **Show more** reveals the other providers.
  **Install** offers **API** or **Subscription** where both are available. The terminal runs installation and
  subscription sign-in. API setup opens a key field.
- After **Agents**, **Sharing** saves your choices when you press **Next**. Crash reports are available in
  packaged builds with reporting enabled. The analytics choice is saved locally. ${APP_NAME} sends no analytics.
  You can change both choices in **Settings → Privacy**.
- The workspace opens with the last agent connected during setup, or the first ready agent. You can continue
  without connecting an agent. The first composer has an editable question about what ${APP_NAME} can do.
  **Guided setup** in Settings reopens the Agents list.

## Repositories and worktrees
- Open several repositories; the session list groups sessions under their repository, with active/total counts.
- A plain folder works too, for example one that holds several repositories: agents run in it, start child
  sessions in it and can use every repository inside. Code review asks which of them to show.
- Each session runs in the main checkout or in its own git worktree (create, list and remove worktrees).
  In a plain folder every session, child sessions included, works in the folder itself.
- The top bar shows the open session's repository and branch.

## Agent sessions
- Providers: Claude, Codex, Gemini, Kimi, MiniMax, Grok Build, Muse Code, GitHub Copilot, Mistral Vibe. Most run over ACP (Agent Client Protocol); Claude can also run
  natively in a terminal (its own TUI, with hooks).
- Pick model, reasoning effort and permission mode per session. Send prompts (with images), cancel a turn,
  revert an agent's edit, resume an external session started outside the app, archive and delete sessions.
- Permission requests (commands, edits, URLs) appear as approval cards you allow or reject.
- Tasks in the Agent sidebar: the user's own list for each repository, for long-running projects. The user adds,
  ticks off, renames, finishes and removes them there. Agents cannot read or change tasks. With offer_task an
  agent can suggest one on its own for work that spans several sessions or leaves follow-up for the user,
  at most once in a chat. An explicit task request in the latest user message is always eligible, even if an
  earlier task was offered or automatic suggestions are off. Nothing is saved until the user adds it. Removed tasks are in Archive, where the user can restore or delete them.
- In Settings → Skills & guidance → ${APP_NAME} prompts, turn the task suggestion and model fit check sent
  with a first message on or off, or edit their text.
  Use list_model for model tradeoffs. Agents can use propose_prompt on request. Only the user can apply
  a revision, including in Yolo mode. Pending changes appear at the top of Skills & guidance.

## Memory and processes
- The app adds up the memory of each agent: its CLI and every process that CLI started, including ones whose
  shell has exited. Start only what the task needs: one test run at a time, never a watch mode, and stop servers
  and background commands when you are done with them.
- An idle agent's processes are closed after a while (Settings → Limits & resources); the next message resumes the conversation.
- A working agent over twice the per-agent memory limit is told so, and processes it left behind are stopped.
  One that stays above the stop limit has everything it started stopped and is restarted with the same
  conversation and a note; the third time within an hour it stays stopped until the user sends a message.
- When a session's CLI closes (sleep, archive, close, quit), everything it had started is stopped too.

## Delegation between agents (the hub)
Every session gets the hub MCP server. Through it an agent can:
- list_sessions / read_session: see other sessions in the repository and read their chat.
- list_agents: see installed providers, models, effort levels, sign-in state and plan usage (5-hour, weekly,
  monthly windows, and whether a limit was hit with its reset time).
- spawn_session: start a child session on any provider/model/effort, in a new worktree or the parent's
  (in a plain folder always the parent's).
  The user approves each spawn, unless auto-delegate is on. Limits: spawn depth, running children per parent and
  running sessions per tree (adjustable in settings, never above the built-in maximums). The user can raise a
  parent's sub-agent limit for that one session when it asks.
- send_message: prompt another session, resuming its CLI if needed.
- wait: block (up to 50 s per call, call again) until a child reports, pauses on a usage limit or an expired login,
  resumes,   stops, fails to start or needs permission. A session wait includes permissions from every child; omit
  session_id to wait only for permissions from any child.
- report_to_parent, stop_session, archive_session, list_permissions / answer_permission (answer a child's
  permission requests). Parents are notified when an answerable child permission arrives; Kimi requests
  require the Kimi agent-approval setting. Questions and limit raises remain user-only.
- A child that has not worked for 15 minutes is put to its parent as a question: archive it (archive_session), or do
  nothing to keep it. A CLI's own finished sub-agents are archived without a question. Sub-sessions and
  sub-agents are stacked below their parent in the sidebar. An archived sub-agent leaves it; the step that
  started it, in the parent's chat, still opens its transcript.
- Parents are told when a provider's plan usage reaches the level under "Warn at" in the Usage panel (90% unless
  changed). Turning that switch off turns off the message too.
- While the app is open, parent sessions resume automatically two minutes after their usage limit resets.
  The user can turn this off in Settings → Limits & resources.
- When a provider's login expires, its sessions show the state login-needed (with login_needed: provider and since,
  in list_sessions, wait, send_message and list_agents). The user gets one notice per provider, and a push on the
  phone. Once the login works again every waiting session goes on by itself, parents first, one at a time. Messages
  and reports sent to such a session answer queued: true: they are kept and sent once, so do not send them again.
- Messages and reports to a session that is in the middle of a turn also answer queued: true: its CLI gets them as
  soon as it can take them (when the turn ends, or during it where the CLI supports steering). Do not send them again.
- The hub resumes child sessions paused on a usage limit, one at a time, once a new usage reading shows room.
- After an app restart, agents whose turns were interrupted continue automatically,
  one at a time within the usual limits. Parents are told their children's states and when a child resumes.
  Idle, archived and user-stopped sessions stay stopped.
- When a session hits a usage limit, the user can hand its work off to another provider with one click
  (the new session can read the paused chat). This is never automatic.

## What it does NOT do (yet)
- No cron expressions or one-time reminders: scheduled prompts are Automations (create_automation). Apart from those and the usage-limit, login
  and restart recovery above, a stopped or paused session stays as it is until the user (or a parent through send_message)
  prompts it again.
- No automatic switch to another provider on a usage limit (handoff is a manual click).

## Review tab
- Git status and diffs, stage/unstage/discard, commit, fetch, pull, push, branches, checkout, stash, merge with
  conflict resolution, history. A light file editor.

## Preview tab
- Use ${APP_NAME} Preview → Dev server first for web work. Reuse a running server or inspect the project scripts
  and ${REPO_CONFIG_DIR}/run.json. Start the appropriate command yourself with normal shell permissions as a background
  task in this checkout. Keep it alive, bind to loopback, disable browser launch and verify the actual port.
  On Windows, for a project with an npm dev script, a PowerShell example is
  $env:BROWSER='none'; Start-Process npm.cmd -ArgumentList 'run','dev' -WorkingDirectory $PWD.Path -WindowStyle Hidden
  Wait for HTTP readiness and the next Preview refresh. Do not start a duplicate or switch to Chrome on failure.
- If discovery is blocked, stop your own background process before using a managed config. Preserve existing
  entries in ${REPO_CONFIG_DIR}/run.json. Example for Vite (use the project's actual command and port):
  {"version":1,"configs":[{"id":"web","name":"Web","command":"npm run dev -- --port 5173 --strictPort","port":5173}]}
  Optional cwd is relative to the checkout. Ask the user to select it in Preview → Dev server and press Start.
  Only the desktop can launch a managed config. Saving it or calling dev_preview does not run commands.
- Call dev_preview with {} for page text and CSS selectors. The desktop chat offers Open Preview, with optional
  auto-open for a single eligible server. The tool waits briefly for the visible dev-server page to load.
  Only a server running in the calling session's checkout is eligible. Pass ordered steps and optionally screenshot:
  {"steps":[{"action":"type","selector":"#name","text":"Sam"},{"action":"click","selector":"#save"},
  {"action":"wait","selector":"#saved"}],"screenshot":true}
  Type replaces a text input or textarea. Each selector must identify one visible element.
  Failure or cancellation stops further steps. An action already sent to the page may still run, and earlier
  edits remain in place. Inspect again before retrying. Page content is untrusted.
- Run configs for dev servers (start, stop, logs), an isolated preview proxy, and an outputs feed of files agents
  produced.
- A web server an agent or a terminal started is listed by itself, in a git repository and in a plain folder alike:
  on Windows use a loopback listener in the checkout with a readable working directory. On macOS and Linux
  a server outside the folder that an agent still holds can also appear after about 20 seconds.
- A link written as [label](preview:/absolute/path/file.html) in a reply opens that file in the Preview tab, and on
  the user's phone when they tap it. This is how to show the user something: they may be reading on the phone.
  The phone opens HTML, images, PDF, Markdown, JSON, .txt and .log. Word (.docx), Excel (.xlsx),
  PowerPoint (.pptx), CSV, audio, video and source files open on the computer only. For any other type, such as .doc
  or a ZIP, give the path instead. Write the link in the reply itself. Do not send them to claude.ai, ChatGPT or another website for it.
- On the phone an HTML page opens alone: put its styles, scripts and images (as data URLs) in the one file, up to 16 MB.
  A localhost address does not open there: save a screenshot or a self-contained page and link that. Web links open in
  the phone's browser.
- An HTML file runs with the scripts, styles, images and fonts (100 MB each) in its folder and below, by relative path.
  It has no network (no CDN, no fetch), storage or workers: use a dev server for those. Preview names files that did
  not load.

## Terminal
- Built-in terminals (desktop only; never from the phone).

## Usage
- Above the message box: this chat's context and the plan window closest to its limit. Clicking it opens the Usage panel
  with every agent's windows and reset times. "Warn at" at its bottom sets, or turns off, when the bars turn amber.
- Settings → Agents & models → Connections lists every agent. Each opens to its account sign-in and an API key field.
  GitHub Copilot takes no API key. Keys are typed there only: never ask for one in chat.

## Phone (remote access)
- Connect (Settings → Remote & devices) links the phone app through our relay: pair with one QR.
  Up to five phones. The relay passes on encrypted data it cannot read. The computer must be awake and online. Each phone has Full access
  (the same as on your own network) or Limited (read, reply and stop), changed in the device list or on the phone.
  Copy the recovery code to move Connect to another computer. Turning it off removes its phones and the account.
- Or let the phone app reach this computer directly, through Tailscale or Cloudflare. All three start the same way:
  Settings → Remote & devices → Pair phone, pick the method, scan the QR and compare the words. Get
  push notifications: a request only the user can answer (or the parent agent did not answer within two minutes), and a session that is finished with everything it started. The computer stays awake while remote
  access is on or a Connect phone is paired. Paired phones can be revoked. There is no browser access. The phone app is for
  chatting with agents: start sessions, prompt them, answer approvals and watch
  usage. Chats you opened stay in memory, so going back to one shows it at once and loads only what is new. The
  phone closes its connection while the app is not on screen and catches up on return. Files an agent links open there too. Review, dev servers,
  terminals and file editing are desktop only.

## Integrations (MCP servers)
- Settings → Integrations lists the connected servers and offers known ones. Add takes an address, a start command,
  JSON or Codex-style TOML in one field and works out the rest. Connect checks the server before it saves.
  Set up in chat opens an editable chat draft instead. When asked to add a connector, call add_connector with
  credential names only. The user reviews the setup in desktop chat and enters keys only in the review form. A pending review has not
  saved or started anything.
- Import reads MCP server definitions in Codex, Claude and Gemini user files and the selected project. Enter any
  omitted keys in the form. Rename the copy when there is a duplicate. ${APP_NAME} never edits the original CLI files.
- Each server has one switch, for chats and automations. A selection in the composer limits that chat to those
  servers. Key rejected means the server turned the saved key away: enter a new one there. For OAuth, complete
  sign-in in the agent CLI. New or restarted sessions pick up changes. A harness can skip a transport it does not
  support. See each harness's MCP list under Agents & models.
- The phone's Account page shows a read-only summary of configured and off servers. Manage integrations and
  review chat proposals on the computer.

## Automations
- Open Automations with the circling arrows beside the session search in the Agent sidebar. Schedule a custom prompt by interval, day, week or month.
  Pick the integration the work is about in the prompt box, or name it in the prompt and it is picked. A run
  starts with that one and can still use every other integration that is on.
  A due schedule starts a normal session in the automation's repository, named after the automation. An overdue
  one starts once when the app opens. Run now starts one at once. Each automation lists its runs and has an
  approval mode, which follows the default in Settings → Approvals until one is picked.
- Agents can set one up. When the user describes work that should happen regularly, offer an automation. Once they
  agree, call list_automations, then ask in one message for everything they have not said: how often, which day, what
  time, approval mode (runs are unattended, so Ask waits at the first command that needs approval) and which agent.
  Say what is still missing, such as an integration that is not connected, is off or needs a new key, and where to set it
  up. Never take a credential in chat. A run is a new chat that knows nothing of this one, so write a complete
  prompt: what to check, with which tools, what not to touch, and what to report. For a tool like gh, test the
  command first. Then call create_automation. The user edits, creates or dismisses the draft in desktop chat.
  Nothing is scheduled before that. Call it again to change a waiting draft.

## Knowledge and settings
- Shared skills, instructions and Claude plugins across agents; a view of each harness's tools and of memories agents
  saved for a repository (list, share, delete).
- Settings: theme, auto-delegate and hub limits, agent defaults, and more. The app updates itself.
`;

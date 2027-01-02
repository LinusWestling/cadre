# Main tabs

The four desktop workspaces mounted by `shell/Shell.tsx`. Tabs are screens: they use domains and state, never import
another tab or feature. Shared components move to `domains/<domain>/`.

## Public entry points

| Screen | Entry | Domain backend |
|---|---|---|
| Agent | `agent/AgentTab.tsx` → `AgentTab` | `domains/sessions/`, `domains/agents/`; daemon `sessions`, `agents`, `hub`. |
| Code review | `review/ReviewTab.tsx` → `ReviewTab`; `review/FolderReview.tsx` for folder workspaces | `domains/git/`; daemon `git`, `fs`, `worktrees`. |
| Preview | `preview/PreviewTab.tsx` → `PreviewTab` | `domains/preview/`; daemon `preview`, `devserver`. |

All other exports below are internal to their tab.

## `agent/`

| Path | Purpose |
|---|---|
| `automations/` | The list of automations and their runs, and one page to view and edit an automation. `PromptBox.tsx` holds the prompt and picks the integration, by the name in the text or from the pill; `When.tsx` the schedule; `AutomationAgent.tsx` the agent and the approval mode. `model.ts` owns the draft, the calendar labels and the state of a run: a run is starting, started (its session says the rest) or failed. The first automation ends in `Opening.tsx`: the prompt becomes the orb, the orb crosses the days to the first run, and the integration, the agent and the repository meet. It plays once per person (`unsaved.ts`) and starts after the automation is saved. `horizon.ts` and `horizonTime.ts` draw the line of time behind it. `AutomationOffer.tsx` shows an agent’s draft in its chat. |
| `AgentTab.tsx` | One mounted `WorkspacePane` across session and repository switches, drafts, loading, Automations and native views. Owns selection, archive, close and resume. |
| `SwitchingChat.tsx`, `TranscriptStatus.tsx` | Read-only destination messages and composer while a repository opens, and shared transcript loading, empty and error states. |
| `FinishBar.tsx`, `finishBarState.ts`, `TaskActions.tsx` | Checkout review button and actions in the chat status row, including local checks, file previews, merge and GitHub pull requests. |
| `Chat.tsx` | Existing-session transcript, approvals, failures, composer with handoff and auto-delegation, live Preview shortcut, and shared task inspector (dialog when narrow). |
| `AgentMap.tsx`, `MapFeed.tsx`, `MapArt.tsx`, `mapActivity.ts`, `mapMotion.ts` | Desktop Chat and Agent map share a composer. `mapParticles.ts` defines the lead and branch shapes, and `mapPaint.ts` draws them while visible. Only confirmed running tools change the working animation. `feedMotion.ts` keeps a visible row anchored as activity arrives and marks new entries. The map shows direct branches and one level of workers under each, with a shared budget of eight transcript readers. Archived agents leave it at once. The lead, branches and workers show their own model and reasoning effort. Activity shows the newest updates first, groups consecutive tool calls by agent, exposes pending decisions and links to the source turn or individual call. |
| `Composer.tsx` | Single toolbar for attachments, skills, model, effort, approval mode and send/stop. The text area reflows when an inspector opens. The session domain tracks sends across desktop chat and native terminal views. |
| `DraftChat.tsx` | New-session UI before the first prompt creates a session. |
| `DraftRepoPicker.tsx` | Repository/worktree choice for a draft. |
| `SessionTree.tsx` | Repository-grouped session sidebar, one Tasks button per group, a shared archive with confirmed single and bulk deletion and narrow rail host; re-exports `SessionRail`. |
| `SessionBranch.tsx` | Worktree/branch label and review link for a session. |
| `ToolCard.tsx` | Tool-call details, edit diff and revert affordance. |
| `PermissionCard.tsx` | Permission/question card host and response routing. |
| `Modes.tsx` | Approval-mode menu, mode capabilities, Yolo confirmation and the shortcut to approval settings. |
| `SlashMenu.tsx` | Skill slash-command menu; reuses domain slash helpers. |
| `Failures.tsx` | Crash, sign-in and rate-limit recovery cards. |
| `Resume.tsx` | External CLI session discovery/resume dialog. |
| `RevertModal.tsx` | Edit-revert confirmation and conflict explanation. |
| `RelaunchNotice.tsx`, `relaunchNotice.ts` | Pending backend relaunch display and pure message text; `relaunchNotice.test.ts` covers it. |
| `scope.ts` | Which sidebar repository groups are folded, and keeping that (the groups: `domains/sessions/repoGroups.ts`); `scope.test.ts` covers it. |
| `sendLift.ts` | Moves a desktop submission from its measured composer position to the pending or confirmed transcript bubble, including a new session’s opening prompt. |
| `draftRepo.ts` | Pure draft repository choices/busy ids; `draftRepo.test.ts` covers them. |
| `composerDraft.ts` | Per-session draft storage, switching and recovery. MCP setup requests use a separate draft key per service. Failed text merges into the current composer, including text that has yet to reach storage. |
| `draftSends.ts` | `useDraftSends`: a failed message together with its copy in the composer. Retry takes the untouched copy out of the box; sending from the box clears the failed row of the text that was in it. |
| `useSessions.ts` | Session-list hook adapter. |
| `useStickToBottom.ts` | Transcript scroll pinning. |
| `agent.css` | Agent tab, chat, composer and sidebar styles. |
| `timeline/Timeline.tsx` | Ordered/grouped chat item rendering and tool actions; `timeline.test.ts` covers grouping behavior. |
| `native/NativeSessionView.tsx` | Claude-native chat/terminal composition and native attention. |
| `native/NativeSwitch.tsx` | Claude chat prompts, including returned drafts. Desktop recovery for broken transcripts or other blocked drafts. |
| `native/ActivityRail.tsx` | Compact native activity/tool history rail. |
| `native/native.css` | Native session and terminal styles. |
| `hub/index.ts` | Agent-local hub barrel; this is not a cross-tab API. |
| `hub/useHub.ts` | Hub child/session selectors and spawn-store adapter. |
| `hub/ReportActions.tsx` | Untrusted task/message/report rendering; `untrusted.test.ts` covers safety behavior. |
| `hub/HandoffHost.tsx`, `HandoffDialog.tsx`, `handoff.ts` | Global handoff request host and provider/model confirmation dialog. |
| `hub/AutoDelegate.tsx` | Auto-delegate control and spawn-limit interactions. |
| `hub/ChildBreadcrumb.tsx` | Parent/child session navigation. |
| `sidebar/SessionRail.tsx` | Full session tree/rail composition and row actions. |
| `sidebar/RepositoryGroup.tsx` | Framed repository with a sticky header, approval shortcut, draft and Tasks shortcut. |
| `sidebar/TaskNavigation.tsx` | The Tasks button in every group header, and the user's list in the sidebar's place: focus, Escape and requests from a chat. `TaskList.tsx` and `TaskDetail.tsx` are its two levels, `TaskParts.tsx` their fields. |
| `sidebar/ArchiveDock.tsx` | One chat and task archive with a count and bulk selection scoped to the current search. `sidebar/archiveList.ts` pairs tasks with matching chats and resolves selected rows. |
| `sidebar/SessionRow.tsx` | One session card: title, status, children, limits, permission and context actions. |
| `sidebar/SidebarHead.tsx` | Search, Automations and new session. Right-click or press Down on + for per-repository creation and CLI resume. |
| `sidebar/RowParts.tsx` | Recent command, inline approval, child history and finished-fold rows. |
| `sidebar/ArchiveActions.tsx` | Archive/unarchive/delete actions for session rows/groups. |
| `sidebar/useAttentionOrder.ts` | Shared desktop tree and rail ordering: repositories by name, parent sessions by importance, with pointer stability. |
| `sidebar/useSidebarState.ts` | Repository and child folds, temporary search folds, archive and deletion selection. Children start collapsed and explicit expansions persist. |
| `sidebar/layout.ts` | Width/collapse parsing and bounds; `layout.test.ts` covers them. |

## `review/`

| Path | Purpose |
|---|---|
| `ReviewTab.tsx` | Coordinates changes, base, commits and files, sidebar sizing, selection, editor, actions and modals. |
| `FolderReview.tsx` | Chooses a nested repository when the active workspace is a plain folder. |
| `ReviewSidebar.tsx` | Changed files, branch comparisons and file browsing with filtering. |
| `ReviewMain.tsx` | Diff/editor/conflict/history body plus `ReviewNotReady` loading/error states; marked text in the diff opens Ask AI (`domains/sessions/components/AskAi.tsx`). |
| `ReviewBar.tsx` | Workspace commands and sync operations. FileBar owns per-file view and wrapping controls. |
| `ReviewModals.tsx` | Modal dispatcher for stash, merge, shortcuts, branch creation and discard. |
| `FileList.tsx` | `ChangesList` and `BaseList`, stage/discard rows and tri-state selection; `FileList.test.ts` covers behavior. |
| `FileBrowser.tsx` | Repository file tree and file-open selection. |
| `FilePill.tsx` | Current file/path pill and navigation. |
| `DirPanel.tsx` | Directory listing for the light file browser. |
| `EditorPane.tsx` | File loading, draft/save/discard state, definition navigation with in-memory drafts and editor/conflict selection. |
| `ConflictView.tsx`, `ConflictParts.tsx` | Conflict resolver: one editable result with both sides coloured and Keep buttons per conflict; the original (base) column on demand. Conflicts without text (deleted on one side, binary) are settled by keeping one side's file or deleting it; `ConflictView.test.ts` covers the states without an editor. |
| `conflictMarks.ts` | CodeMirror extension for the resolver: line colours per side and the Keep buttons above each conflict. |
| `LogView.tsx` | Read-only comparison, file selection, patch loading, swap animation and recovery. |
| `CommitRail.tsx`, `CommitRange.tsx` | Commit history, search and endpoint selection by click, keyboard or drag. |
| `useHistory.ts`, `comparison.ts` | Commit scope and selection, first-parent defaults, root comparisons and reversing a loaded patch without a new Git read. |
| `CommitBar.tsx` | Commit/amend and commit+push progress/actions; `CommitBar.test.ts` covers it. |
| `BranchPill.tsx` | Current branch/ahead-behind status and branch picker host. |
| `BasePicker.tsx` | Base-branch comparison picker and default selection. |
| `MergeModal.tsx` | Merge preview, merge and abort actions. |
| `StashModal.tsx` | Stash list/create/apply/pop/drop. |
| `DiscardModal.tsx` | Typed file/hunk/all discard confirmation. |
| `PromptModal.tsx` | Small named-input confirmation (for example branch creation). |
| `ShortcutsModal.tsx` | Review keyboard shortcut reference. |
| `EmptyState.tsx` | Clean/no-selection/no-repository empty states. |
| `useGit.ts` | Typed Git RPC facade and operation result handling. `remoteOps`: the one fetch, pull or push under way per repository, whoever started it. |
| `useReviewFiles.ts` | Derives selected diff/file queries and refreshes after filesystem changes. |
| `reviewWrites.ts` | Optimistic staging, commit drafts and ordered commit/push work per checkout. Reconciles Git replies with watcher updates. |
| `useReviewActions.ts` | Stage/unstage/discard, commit/sync, branch, stash and merge actions. |
| `useReviewKeys.ts` | Keyboard navigation/actions and commands from the ⋯ menu, branch pill and toasts. |
| `useReviewPrefs.ts` | Per-repo/branch view, wrap and base preferences. |
| `useDiffSet.ts` | Prioritizes the selected patch, keeps the remaining batches loading through `domains/git/reviewDiffs.ts`, and owns narrow/compact media queries. |
| `selection.ts` | Pure selection/navigation model; `selection.test.ts` covers it. |
| `changes.ts` | Changed-file filtering/grouping and staged path handling. |
| `branchPicker.ts` | Pure branch picker rows/validation; `branchPicker.test.ts` covers it. |
| `conflict.ts` | Conflict parsing/resolution text transforms, line endings (CRLF files; a file that mixes LF and CRLF keeps each line's own, `withFileEols`) and when the result is loaded from disk; `conflict.test.ts` covers them. |
| `gitignore.ts` | Safe ignore-rule insertion; `gitignore.test.ts` covers it. |
| `gitToast.tsx` | Global Git operation toast queue and host. |
| `util.ts` | Review commands/events, time/state formatting and remote-name helper. |
| `review.css` | Review, diff, editor and conflict styles. `workspace.css` covers the responsive layout, history and motion. |

## `preview/`

| Path | Purpose |
|---|---|
| `PreviewTab.tsx` | One mounted `Pane` whose content is the outputs, a file or the dev server. A file opened from the lists loads hidden behind the current one (`useHandover`). Resizable sources sidebar, output return focus, cross-repo `preview:` links and viewer composition. `navigation.ts` keeps the current page while browsing Files and computes card return geometry. |
| `OutputsFeed.tsx` | Output cards, signed thumbnails, Peek and retry. `outputMeta.ts` limits source excerpts and invalidates changed revisions. |
| `preview.css` | Preview file tree, outputs, viewer and dev-server styles. |

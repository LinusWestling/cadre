# UI domains

A domain folder holds what more than one screen needs about one subject:
- `data.ts`: live stores and hooks built on `api/live.ts` (snapshot + events, one store per ApiClient). Screens read
  data here, never with ad-hoc `api.call` in an effect. Mutations in screens go through `useAction` (`api/action.ts`).
- `logic.ts`: pure functions, tested in a colocated `logic.test.ts`.
- `components/` (or top-level `.tsx`): domain components that desktop (`tabs/`, `features/`) and phone
  (`features/phone/`) both render.

A domain imports `design/`, `api/`, `state/` and other domains, never `tabs/`, `features/` or `shell/`. That
includes CSS imports: a stylesheet a domain component imports lives in the domain (`sessions/components/hub.css`).
Known debt: several domain components (`Markdown`, `NativeAttention`, `DiffView`, `FileTree`, `FileViewer`,
`XtermView` …) are still styled by screen stylesheets (`agent.css`, `native.css`, `review.css`, `preview.css`,
`terminal.css`); the app ships one CSS bundle, so they always load.
Before writing a hook, a helper or a component in a screen, look here; when a second screen needs something that
lives in a screen, move it into its domain.

| Domain | Data hooks | Logic | Components |
|---|---|---|---|
| `sessions` | `useSessions`, `useAutoResumeLabels`, `useTranscript`, `usePermissions`, `useSpawnRequests`, `useSessionLimitOverrides`, `useSessionActions`, `useSend` (optimistic send: pending → confirmed by the transcript item → failed on RPC error / 15 s / lost socket); `useNewSessionDefaults` (`newSession.ts`: agent, backend, model, effort and mode of an untouched draft, for a session started outside the Agent tab) | `logic.ts`: `stateDot`, `isBusy`, `treeOrder`, `MODES`/`MODE_ORDER`, `resolveDraftMode`, `worktreeLabel`, `sessionChangedFiles`, `changedFilesTotals`, `failedPrompt`, `kindInfo`, `toolMeta`, `limitCountdown`, `permissionActions`, `chatFileParts`, `sendReducer`/`restoreDraft` (`SEND_TIMEOUT_MS`, `PendingSend`, `FailedSend`); `chatFiles.ts`: local-path and Markdown reference parsing; `composer.ts`: shared send/stop and locked-control states; `list.ts`: session tree and row text (`buildTree`, `subCounts`, `childKind`, `formatAgo`, `statusText`, `autoResumeText`, `agentLabel` …); `archive.ts` (`isLive`, `groupArchived`, `descendants`, `deletionSet` …); `timeline.ts` (`orderItems`, `groupTimeline`, `makeRel` …); `slash.ts` (skill tokens, slash menu edits); `questions.ts` (AskUserQuestion drafts: `pickOption`, `typeOther`, `answerOf`, `buildAnswers`, `nextOpen` …); `askAi.ts` ("Ask AI" about marked text: `buildAskPrompt`, `quotePreview`, `askTitle`, `linesOfRange`, `askTarget`: which workspace and checkout the new session starts in) | `components/`: `KindLabel`, `PermissionButtons` (+`usePermissionAnswer`), `QuestionCard` (+`useQuestionAnswer`, `questions.css`), `SessionLimits` (limit question and reset), `HubReport`, `UserMessageStatus` (+`useUnsent`), `PendingSends` (messages still on their way / "Message not sent" + Retry), `LimitCard`, `Markdown`, `ChatFileLink`, `ChatImages`, `UserMessageText`, `NativeAttention` (`useAttention`, `NativeAsk`), `SpawnCard`/`SpawnCards`/`TaskQuote` (+`hub.css`), `AskAi.tsx` (`useAskAi`: right-click on marked text → Ask AI / Copy menu → question box → new session; mounted by Code review and Preview, +`askAi.css`) |
| `agents` | `useAgents` (raw store), `useAgentList` (agent tab shape, re-checks on focus), `useAgentStatus` (onboarding shape), `useModels` / `useModelDiscovery` (`data.ts`); `recheckOnFocus` (`agentsSync.ts`) | `launch.ts`: `backendsFor`, `pickBackend`, `modelChoices`, `initialEffort`; `effort.ts`: labels and supported-level clamping; `providerStatus.ts`; `picks.ts`: remembered draft picks (`lastPickFor`, `rememberPick`, `rememberMode`, `rememberBackend`, `draftProvider`, `draftBackend`, `draftDefaults`) | `AgentConnect.tsx` (`useConnect`, `ConnectButtons`, `connectState`, install/login lines); `ModelPicker`/`ModelControl` (+`ModelPicker.css`): model·effort chip as a desktop popover or phone sheet |
| `agents/knowledge` | `useSkills`, `useInstructions`, `useMemory`, `useAgentTools` | Pure helpers in `data.ts`: `skillKey`, `callName` | `HarnessCapabilities`, `SkillsView`, `InstructionsView`, `MemoryView`, `MemoryForm` |
| `connectors` | `useConnectors` (list, save, turn on/off, remove), `useConnectorChecks` (test a saved connector or a form; results per name) | `logic.ts`: `draftOf`, `draftProblem`, `toSaveParams` (stored values kept as `null`), `parseSnippet` (pasted JSON config, command or address), `splitCommand`/`joinCommand`, `connectorDetail`, `PRESETS` (known services), `draftWarning`, `checkSummary` | `ConnectorForm` (add/edit in three steps: pick or paste, details, test), `CheckResult` |
| `settings` | `useSettings` (patch with validation toast), `useDefaultMode` | — | `KimiAgentApproval`, `ThemeControl` (theme and accent hue); `sections.ts` defines Settings navigation |
| `git` | `useBranches`, `useRepoBranches` (`data.ts`), `useOpenRepository` (`open.ts`), `useWorktrees`, `useWorktreeActions` (`worktrees.ts`) | `logic.ts`: `canOpenFolder`, `baseName`, `dirName`, `checkoutBranch`, `branchRows`; `tree.ts` (file tree rows); `mergeBack.ts`; `diffSelection.ts` (marked text in a `DiffView` as lines: pure `diffSelection`, DOM reader `readDiffSelection`) | `DiffView`, `highlight.tsx`, `FileTree` (+`indent`, `onTreeKeys`), `WorktreeBanner` |
| `usage` | `useUsage` (`data.ts`) | `logic.ts` (provider/window selection, installed rows, urgency, plan progress), `format.ts` (`fmtTokens`, `orderWindows`, `resetLabel` …), `statusbar.ts` (meter/cache/activity text) | `UsageStrip`, `UsagePanel`, `ActivityView`, `stripParts`, `ProviderUsageRows`, `handoff.tsx` (`useHandoff`, `HandoffConfirm`) |
| `remote` | `useRemoteStatus`, `useDevices`, `useProviders`, `usePendingPairings`, `ago` (`data.ts`) | — | `NotificationTriggers` |
| `preview` | `useSignedUrl`, `useFetched` (`useSignedUrl.ts`) | `runConfigRows.ts` | `DevServerPane` (+`RunConfigModal`), `FileViewer` (+`viewers/`) |
| `terminal` | — | `logic.ts`: `ptyGrid`, `FALLBACK_GRID` (the size a shell is opened at) | `XtermView`, `measureGrid` (the grid a view will have, measured before its PTY exists) |
| `onboarding` | `useChecklist` (`data.ts`: live facts + dismiss) | `logic.ts`: `checklist` (steps done, next), `STARTER_TASKS` | `GettingStarted` (+`onboarding.css`) |

Agent settings, onboarding and the composer use the shared provider and harness registry, including MiniMax Code.

Adding a domain: create `domains/<name>/` with `data.ts` and/or `logic.ts` (+ test), add a row here.

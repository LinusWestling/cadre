import {
  type AgentBackendInfo,
  type ApprovalMode,
  type ChatItem,
  changedFilesTotals,
  type FileChange,
  type PermissionRequest,
  PROVIDERS,
  type SessionSummary,
  sessionChangedFiles,
  type ToolCall,
} from '@aieditor/shared';
import { type ReactNode, useMemo, useRef, useState } from 'react';
import { attempt } from '../../api/action.ts';
import { IconButton } from '../../design/controls.tsx';
import { useNow } from '../../design/hooks/useNow.ts';
import { Icon } from '../../design/Icon.tsx';
import type { Origin } from '../../design/motion.ts';
import { Menu, type MenuItem } from '../../design/Popover.tsx';
import { ProviderDot } from '../../design/ProviderDot.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { useModels } from '../../domains/agents/data.ts';
import { ModelControl } from '../../domains/agents/ModelControl.tsx';
import { type DraftPreset, rememberMode } from '../../domains/agents/picks.ts';
import { ConnectorOffer } from '../../domains/connectors/ConnectorOffer.tsx';
import { useFirstTask } from '../../domains/onboarding/data.ts';
import { firstTaskResult } from '../../domains/onboarding/logic.ts';
import { PreviewCard } from '../../domains/preview/PreviewCard.tsx';
import { AgentLanes, type LaneReveal } from '../../domains/sessions/components/AgentLanes.tsx';
import { QuestionCard } from '../../domains/sessions/components/QuestionCard.tsx';
import { SessionLimits } from '../../domains/sessions/components/SessionLimits.tsx';
import { SpawnCards } from '../../domains/sessions/components/SpawnCard.tsx';
import { TaskHeader } from '../../domains/sessions/components/TaskHeader.tsx';
import { TaskOffer, TaskUpdates } from '../../domains/sessions/components/TaskOffer.tsx';
import { sessionControlLock } from '../../domains/sessions/composer.ts';
import {
  useLanes,
  useSend,
  useSessionActions,
  useSpawnRequests,
  useTaskArchive,
  useTranscript,
} from '../../domains/sessions/data.ts';
import { claimPermissions, laneBoard, linkAgentCalls, ownSubagents } from '../../domains/sessions/lanes.ts';
import { agentParts } from '../../domains/sessions/list.ts';
import { isBusy, isQuestionRequest, toolCalls, worktreeLabel } from '../../domains/sessions/logic.ts';
import { useStopping } from '../../domains/sessions/stopping.ts';
import { canTrack, checkEvidence, taskFor, taskRepo, taskUpdateKey } from '../../domains/sessions/task.ts';
import { makeRel, withoutAsked } from '../../domains/sessions/timeline.ts';
import { useMarkSessionOpened } from '../../domains/sessions/visits.ts';
import { UsageStrip } from '../../domains/usage/UsageStrip.tsx';
import { useUsageInspector } from '../../domains/usage/useUsageInspector.ts';
import { useApp } from '../../state/app.tsx';
import { openInReview } from '../../state/reviewLink.ts';
import { AgentMap, useAgentView } from './AgentMap.tsx';
import { Composer, type ComposerHandle, type ComposerImage } from './Composer.tsx';
import { useDraftSends } from './draftSends.ts';
import { CrashCard, LoginCard, RateCard } from './Failures.tsx';
import { FinishBar, useFinishBar } from './FinishBar.tsx';
import { readyTaskResult, reviewTarget, taskCheckout, taskContext } from './finishBarState.ts';
import { AutoDelegateControl, ReportActions, reportedChildren, requestHandoff } from './hub/index.ts';
import { InlineReview, type Inspection } from './InlineReview.tsx';
import { MapNotices } from './MapFeed.tsx';
import { YoloConfirm } from './Modes.tsx';
import { useMapJump } from './mapMotion.ts';
import { OpeningBubble } from './OpeningBubble.tsx';
import { PermissionCard } from './PermissionCard.tsx';
import { RelaunchNotice } from './RelaunchNotice.tsx';
import { RevertModal } from './RevertModal.tsx';
import { SessionBranch } from './SessionBranch.tsx';
import { YoloTag } from './SessionTree.tsx';
import { type OpeningSend, useOpeningSend, useSendLift } from './sendLift.ts';
import { TranscriptStatus } from './TranscriptStatus.tsx';
import { Timeline } from './timeline/Timeline.tsx';
import { useStickToBottom } from './useStickToBottom.ts';

const wtLabel = (s: SessionSummary, repoPath: string | undefined) => worktreeLabel(s.worktreePath, repoPath);

/** Edits a session made, for the header's files pill. */
const changedFiles = (items: ChatItem[]) => changedFilesTotals(sessionChangedFiles(toolCalls(items)));

export function Chat({
  s,
  parent,
  sessions,
  taskSessions,
  taskView,
  info,
  perms,
  repoPath,
  narrow,
  onSelect,
  onArchive,
  onUnarchive,
  onDelete,
  back,
  reveal,
  headerExtra,
  aboveComposer,
  onSent,
  onStartNew,
  initialItem,
  onMapOpen,
  initialOpening,
}: {
  s: SessionSummary;
  parent: SessionSummary | undefined;
  sessions: SessionSummary[];
  /** Includes linked worktrees opened separately in the sidebar. */
  taskSessions: SessionSummary[];
  taskView: { expanded: boolean; setExpanded: (open: boolean) => void };
  info: AgentBackendInfo | undefined;
  perms: PermissionRequest[];
  repoPath: string | undefined;
  narrow: boolean;
  onSelect: (id: string) => void;
  onArchive: (s: SessionSummary) => void;
  onUnarchive: (s: SessionSummary) => void;
  /** Delete archived chats for good (asks first). */
  onDelete: (ids: string[]) => void;
  /** A sub-agent's transcript: the way back to where the user opened it. */
  back?: { id: string; title: string; run: () => void } | undefined;
  /** Back from a sub-agent's transcript: its lane is brought into view. */
  reveal?: LaneReveal | undefined;
  /** Claude native (W3): the Terminal toggle in the header. */
  headerExtra?: ReactNode;
  /** Claude native (W3): "Claude is asking you something" + the queued-message banner. */
  aboveComposer?: ReactNode;
  /** Claude native (W3): a slash command opens the TUI, where its output is. */
  onSent?: (text: string) => void;
  onStartNew: (preset: DraftPreset) => void;
  initialItem?: string | undefined;
  onMapOpen: (id: string, item?: string) => void;
  initialOpening?: OpeningSend | undefined;
}) {
  const { api, toast, setTab, repo } = useApp();
  const { items, loaded, error } = useTranscript(s.id);
  const { result } = useFirstTask();
  useMarkSessionOpened(s.id, s.inactiveAt);
  const [yoloAsk, setYoloAsk] = useState(false);
  const [modePending, setModePending] = useState(false);
  const [revert, setRevert] = useState<{ call: ToolCall; change: FileChange } | null>(null);
  const [menuAt, setMenuAt] = useState<HTMLElement | null>(null);
  const [tracking, setTracking] = useState(false);
  const usage = useUsageInspector(taskView, true);
  const task = taskFor(s, taskSessions);
  const taskArchive = useTaskArchive();
  const actions = useSessionActions(s.id);
  const sends = useSend(s.id);
  const draftSends = useDraftSends(s.id, sends);
  const [previewCard, showPreviewCard] = useState(false);
  const composer = useRef<ComposerHandle>(null);
  const label = PROVIDERS[s.provider].label;
  const [inspection, inspect] = useState<Inspection | null>(null);
  const files = useMemo(() => changedFiles(items), [items]);
  // The agent's own change is in the working tree: open that side, not a staged change of the same file.
  const review = (paths: string[]) => {
    openInReview({ paths, side: 'unstaged' });
    setTab('review');
  };
  // Sub-agents have no row in the sidebar: their lanes are under the chat they run in, their requests in it.
  const lanes = useLanes(sessions, s.id);
  // A sub-agent's requests are answered here; a sub-session's in its own chat.
  const agentTitle = useMemo(
    () => new Map(ownSubagents(lanes, s.id).map((x) => [x.id, x.title])),
    [lanes, s.id],
  );
  const ownPerms = useMemo(
    () => (s.origin === 'subagent' ? claimPermissions(perms, s.id, items) : perms),
    [s.origin, s.id, perms, items],
  );
  const linked = useMemo(() => linkAgentCalls(items, lanes), [items, lanes]);
  const [shown, setShown] = useState<LaneReveal | undefined>(reveal);
  const now = useNow(60_000, lanes.length > 0);
  // Not before the chat is there: which agents are the newest depends on its turns.
  const board = useMemo(
    () =>
      loaded ? laneBoard(items, lanes, new Set(ownPerms.map((p) => p.sessionId)), shown, now) : undefined,
    [loaded, items, lanes, ownPerms, shown, now],
  );
  const map = useAgentView(s, sessions, ownPerms, board);
  const myPerms = ownPerms.filter((p) => p.sessionId === s.id || agentTitle.has(p.sessionId));
  const rows = useMemo(() => withoutAsked(linked, myPerms), [linked, myPerms]);
  const showLane = (lane: string) => setShown({ lane, n: Date.now() });
  const spawnReqs = useSpawnRequests(s.id);
  const { finish, worktrees } = useFinishBar(s, sessions, items, loaded && !sends.pending.length);
  const taskResult = readyTaskResult(finish?.task);
  const taskReview =
    finish?.wt?.repoId && taskResult ? reviewTarget(finish.wt.repoId, taskResult) : undefined;
  const reported = useMemo(() => reportedChildren(items, s.id), [items, s.id]);
  const inFolder = repo?.kind === 'folder';
  const inWt = !inFolder && wtLabel(s, repoPath) !== 'main checkout';
  const firstFiles = files.n || s.changes?.files || 0;
  const firstResult =
    result?.id === s.id &&
    (inFolder || finish?.outcome === 'Finished') &&
    firstTaskResult(
      s.state,
      items.some((item) => item.kind === 'agent' && !item.shortened && !item.streaming && !!item.text.trim()),
      firstFiles,
      result.readOnly,
    );

  // Stick to the bottom while new items stream in, unless the user scrolled up.
  const pinned = useStickToBottom(s.id, [items, myPerms.length, sends.pending]);
  const { target, openActivity } = useMapJump(s.id, initialItem, onMapOpen, map, pinned, loaded);
  const lift = useSendLift(pinned.scroller, sends.failed, s.archived || map.active);
  const { opening, startedHere } = useOpeningSend(
    pinned.scroller,
    items.find((item) => item.kind === 'user'),
    loaded,
    s.archived || map.active,
    initialOpening,
  );

  const setMode = async (m: ApprovalMode, confirmYolo = false) => {
    if (modePending) return;
    if (m === 'yolo' && !confirmYolo) {
      setYoloAsk(true);
      return;
    }
    setModePending(true);
    if (await actions.setMode(m, { confirmYolo })) rememberMode(s.provider, m);
    setModePending(false);
  };
  // Optimistic: the message is in the chat at once and `send` only resolves false when it did not go out.
  const send = async (text: string, images?: ComposerImage[], origin?: Origin) => {
    pinned.pin();
    const ok = await draftSends.send(text, images, map.active ? map.sending : lift(origin));
    if (ok) onSent?.(text);
    return ok;
  };
  const { stopping, stop } = useStopping(s.id, isBusy(s.state), actions.cancel);

  const isChild = s.origin === 'subagent';
  const loginNeeded = s.state === 'login-needed';
  const crashed = s.state === 'error';
  const controlLock = sessionControlLock(s);
  const working = isBusy(s.state);
  const starting = s.state === 'starting' ? label : undefined;
  const placeholder = isChild
    ? `${label}’s own sub-agent: message its parent instead`
    : loginNeeded
      ? 'Sent once you have logged in…'
      : crashed
        ? 'Send a message to continue…'
        : working
          ? s.backend === 'claude-native'
            ? 'Message Claude… /btw for a side question'
            : s.backend === 'codex-acp'
              ? `Message ${label} while it works…`
              : `Message ${label}… it reads this when the current step ends`
          : `Reply to ${label}…`;

  // Only the newest failure card of each kind is actionable.
  const lastOf = (code: string) => {
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it?.kind === 'system' && it.code === code) return it.id;
    }
    return null;
  };
  const activeCrash = crashed ? lastOf('crashed') : null;
  const activeLogin = loginNeeded ? lastOf('auth-expired') : null;
  const activeRate =
    s.state === 'waiting' && s.statusLine?.startsWith('retrying') ? lastOf('rate-limited') : null;

  // Items the shared timeline does not draw itself: failure cards and hub (W4) cards.
  const renderItem = (it: ChatItem): ReactNode | undefined => {
    if (it.kind === 'hub')
      return <ReportActions key={it.id} child={sessions.find((other) => other.id === it.fromSessionId)} />;
    if (it.kind !== 'system') return undefined;
    if (it.code === 'crashed')
      return (
        <CrashCard
          key={it.id}
          s={s}
          text={it.text}
          at={it.at}
          changedFiles={files.n}
          active={it.id === activeCrash}
        />
      );
    if (it.code === 'auth-expired')
      return (
        <LoginCard
          key={`${it.id}:${it.at}`}
          s={s}
          text={it.text}
          info={info}
          active={it.id === activeLogin}
        />
      );
    if (it.code === 'rate-limited')
      return <RateCard key={it.id} s={s} text={it.text} active={it.id === activeRate} />;
    // The mode lives in the composer's mode control only: no banner when it changes.
    if (it.code === 'yolo-on' || it.code === 'yolo-off') return null;
    return undefined;
  };
  const rel = useMemo(() => makeRel([s.worktreePath, repoPath]), [s.worktreePath, repoPath]);
  const models = useModels(info);

  const menu: MenuItem[] = [
    ...(task
      ? [
          {
            label: 'Archive task',
            icon: 'archive',
            testid: 'menu-archive-task',
            disabled: taskArchive.busy,
            run: () => void taskArchive.archive(taskRepo(s), task.revision),
          },
        ]
      : []),
    ...(canTrack(s) && !task
      ? [
          {
            label: 'Create task manually',
            hint: '/task',
            icon: 'check',
            testid: 'menu-track-task',
            run: () => setTracking(true),
          },
        ]
      : []),
    ...(working && !isChild ? [{ label: 'Stop current step', icon: 'stop', run: stop }] : []),
    ...(!working && !isChild && s.state !== 'idle' && s.state !== 'login-needed'
      ? [{ label: 'Resume session', icon: 'refresh', run: () => void actions.retry() }]
      : []),
    ...(isChild
      ? []
      : [
          {
            label: s.autoDelegate ? 'Turn off auto-delegate' : 'Auto-delegate sub-sessions',
            icon: 'hub',
            testid: 'menu-autodelegate',
            run: () =>
              void attempt(
                () => api.call('hub.autoDelegate.set', { sessionId: s.id, enabled: !s.autoDelegate }),
                toast,
              ),
          },
          {
            label: 'Hand off to another agent…',
            icon: 'hub',
            testid: 'menu-handoff',
            run: () => requestHandoff({ sessionId: s.id }),
          },
        ]),
    ...(s.archived
      ? [
          { label: 'Unarchive', icon: 'undo', run: () => onUnarchive(s), testid: 'menu-unarchive' },
          {
            label: 'Delete permanently',
            icon: 'trash',
            danger: true,
            run: () => onDelete([s.id]),
            testid: 'menu-delete',
          },
        ]
      : [{ label: 'Archive chat', icon: 'archive', run: () => onArchive(s), testid: 'menu-archive' }]),
  ];

  // The agent and model are shown once, in the composer; the header only says where the session works.
  // A worktree is named after its branch, which the branch button next to it says.
  const meta = [inFolder ? 'folder' : inWt ? 'separate worktree' : 'main checkout'];
  const chat = (
    <section ref={usage.panel} className="panel grow rel" data-testid="chat">
      <div className="col grow ag-main rel task-thread">
        <div className="ph ag-ph">
          {back && (
            <button
              type="button"
              className="btn sm ag-back"
              onClick={back.run}
              title={`Back to ${back.title}`}
              data-testid="subagent-back"
            >
              <Icon name="cl" size="s" />
              <span className="ell">Back to {back.title}</span>
            </button>
          )}
          <ProviderDot provider={s.provider} />
          <span className="ttl" title={s.title}>
            {s.title}
          </span>
          <span className="t3 sm ell ag-ph-meta" title={meta.join(' · ')}>
            {parent && back?.id !== parent.id && (
              <button type="button" className="ag-link acc" onClick={() => onSelect(parent.id)}>
                ↑ {parent.title}
              </button>
            )}
            {parent && back?.id !== parent.id ? ' · ' : ''}
            {meta.join(' · ')}
          </span>
          {headerExtra}
          {info?.mock && (
            <span className="t3 xs ag-mock" title="Dev/QA mock agent, not the real CLI">
              MOCK
            </span>
          )}
          {map.controls}
          <div className="ag-ph-act">
            {!isChild && <AutoDelegateControl session={s} sessions={sessions} reported={reported} />}
            {!inFolder && <SessionBranch s={s} worktrees={worktrees} />}
            {!finish && !firstResult && files.n > 0 && (
              <button
                type="button"
                className="chip ag-chipbtn"
                onClick={() => review(files.paths)}
                data-testid="files-pill"
              >
                <Icon name="file" size="s" />
                <RollingNumber value={narrow ? files.n : `${files.n} file${files.n === 1 ? '' : 's'}`} />{' '}
                <span className="add-t">
                  <RollingNumber value={`+${files.a}`} />
                </span>
                {files.d > 0 && (
                  <span className="del-t">
                    <RollingNumber value={`−${files.d}`} />
                  </span>
                )}
              </button>
            )}
            <IconButton
              ghost
              icon="globe"
              label="Development preview"
              size="s"
              aria-pressed={previewCard}
              onClick={() => showPreviewCard((v) => !v)}
            />
            <IconButton
              icon="more"
              label="Session menu"
              ghost
              className="sm"
              onClick={(e) => setMenuAt(menuAt ? null : e.currentTarget)}
            />
            {menuAt && (
              <Menu anchor={menuAt} align="right" width={220} items={menu} onClose={() => setMenuAt(null)} />
            )}
          </div>
        </div>
        <TaskHeader
          {...taskView}
          key={s.id}
          session={s}
          sessions={taskSessions}
          task={task}
          creating={tracking}
          onCancel={() => setTracking(false)}
          onOpen={onSelect}
          onContinue={() => composer.current?.focus()}
          onAsk={(text) => composer.current?.verify(text)}
          onReview={
            taskReview
              ? () => {
                  openInReview(taskReview);
                  setTab('review');
                }
              : () => review(files.paths)
          }
          checks={checkEvidence(s, taskResult)}
          checkout={taskContext(
            taskCheckout(worktrees, s.worktreePath),
            finish?.previews.filter((p) => p.sessionId === s.id).length,
          )}
        />
        <AgentMap
          view={map}
          items={items}
          open={openActivity}
          extra={
            <MapNotices
              pending={sends.pending}
              failed={!!sends.failed.length}
              review={!!s.taskOffer || !!spawnReqs.length || myPerms.some((p) => !map.requests.includes(p))}
              chat={() => {
                map.chat();
                pinned.pin();
              }}
            />
          }
        >
          <div className="fill rel">
            <div className="ag-scroll" ref={pinned.scroller} onScroll={pinned.onScroll}>
              <div
                className="stream ag-stream"
                data-started-here={startedHere || undefined}
                ref={pinned.content}
              >
                {opening && (
                  <div className="ag-tl">
                    <OpeningBubble opening={opening} />
                  </div>
                )}
                {(error || (!items.length && !opening && !sends.pending.length && !sends.failed.length)) && (
                  <TranscriptStatus loaded={loaded} error={error} starting={starting} />
                )}
                <Timeline
                  items={rows}
                  target={target}
                  locate={map.branches.length ? map.locate : undefined}
                  sessions={sessions}
                  sessionId={s.id}
                  onUnsent={(itemId, action) => {
                    if (action === 'send') pinned.pin();
                    void actions.unsent(itemId, action);
                  }}
                  agent={{
                    provider: s.provider,
                    label,
                    model: s.model
                      ? agentParts({ provider: s.provider, model: s.model }, models ?? undefined).model
                      : undefined,
                    modelLabel: (id) =>
                      agentParts({ provider: s.provider, model: id }, models ?? undefined).model,
                  }}
                  rel={rel}
                  working={working && myPerms.length === 0 && spawnReqs.length === 0}
                  renderItem={renderItem}
                  sends={{
                    pending: sends.pending,
                    failed: sends.failed,
                    onRetry: (id) => {
                      const origin =
                        draftSends.draftOf(id) === 'back' ? composer.current?.sendOrigin() : undefined;
                      pinned.pin();
                      draftSends.retry(id, lift(origin));
                    },
                    measuredLift: true,
                    draftOf: draftSends.draftOf,
                    onDismiss: sends.dismiss,
                  }}
                  tools={{
                    inWorktree: inWt,
                    onInspect: inspect,
                    onRevert: (call, change) => setRevert({ call, change }),
                    onOpenReview: (call) => review((call.changes ?? []).map((c) => c.path)),
                    onOpenChild: onSelect,
                  }}
                >
                  {myPerms.map((p, i) =>
                    isQuestionRequest(p) ? (
                      <QuestionCard key={p.id} req={p} provider={s.provider} keys={!map.active && i === 0} />
                    ) : (
                      <PermissionCard
                        key={p.id}
                        req={p}
                        provider={s.provider}
                        cwdLabel={wtLabel(s, repoPath)}
                        subagent={p.sessionId === s.id ? undefined : agentTitle.get(p.sessionId)}
                        keys={!map.active && i === 0}
                        onDenyWithNote={
                          isChild ? undefined : () => composer.current?.focus(`Tell ${label} why…`)
                        }
                      />
                    ),
                  )}
                  <TaskUpdates key={s.id} updateKey={taskUpdateKey(items, sends.pending)} task={task} />
                  <ConnectorOffer sessionId={s.id} />
                  <TaskOffer session={s} task={task} />
                  <SpawnCards requests={spawnReqs} />
                </Timeline>
              </div>
            </div>
            {!pinned.following && (
              <button type="button" className="btn sm ag-latest" onClick={pinned.pin}>
                <Icon name="cd" size="s" />
                Jump to latest
              </button>
            )}
          </div>
          {board && (
            <AgentLanes
              key={board.id}
              compact={map.branches.length > 0}
              board={board}
              lead={s.model ? agentParts(s, models ?? undefined).model : label}
              leadEffort={s.effort}
              leadItems={items}
              perms={ownPerms}
              reveal={shown}
              onOpen={onSelect}
            />
          )}
        </AgentMap>
        <SessionLimits sessionId={s.id} />
        {aboveComposer}
        {firstResult && !finish && (
          <div className="ag-finish" role="status" data-testid="first-task-result">
            <div>
              <div className="ag-finish-title">{firstResult}</div>
              {firstFiles > 0 && (
                <div className="ag-finish-context">
                  {firstFiles} {firstFiles === 1 ? 'file' : 'files'} changed
                  {inWt
                    ? ' in the separate worktree'
                    : inFolder
                      ? ' in the project folder'
                      : ' in the real checkout'}
                  .
                </div>
              )}
            </div>
            {firstFiles > 0 && (
              <button type="button" className="btn pri" onClick={() => review(files.paths)}>
                {inFolder ? 'Open Code review' : 'Review changes'}
              </button>
            )}
          </div>
        )}
        <PreviewCard session={s} expanded={previewCard} onClose={() => showPreviewCard(false)} />
        {finish && <FinishBar bar={finish} firstResult={firstResult} />}
        <UsageStrip
          session={s}
          inspector={usage}
          items={items}
          files={finish ? 0 : files.n}
          perms={ownPerms}
          onSelect={onSelect}
          onLanes={(id) => {
            map.chat();
            showLane(id);
          }}
        />
        {isChild && (
          <div className="t3 sm ag-subnote" data-testid="subagent-note">
            {label}’s own sub-agent: read-only
            {parent ? (
              <>
                {' · '}
                <button
                  type="button"
                  className="ag-link acc"
                  onClick={() => (back?.id === parent.id ? back.run() : onSelect(parent.id))}
                >
                  message its parent ↑
                </button>
              </>
            ) : null}
          </div>
        )}
        <RelaunchNotice s={s} />
        <Composer
          ref={composer}
          draftKey={s.id}
          task={task}
          onTask={canTrack(s) ? () => (task ? taskView.setExpanded(true) : setTracking(true)) : undefined}
          placeholder={
            map.active && !isChild && !loginNeeded && !crashed ? 'Message the lead agent…' : placeholder
          }
          mode={s.mode}
          modePending={modePending}
          info={info}
          provider={s.provider}
          working={working && !isChild}
          stopping={stopping}
          disabled={!!controlLock}
          controlsLocked={controlLock}
          picker={<ModelControl s={s} info={info} lockedReason={controlLock} onStartNew={onStartNew} />}
          attach
          measureSend
          onSend={send}
          onStop={stop}
          onMode={(m) => void setMode(m)}
        />
        {yoloAsk && (
          <YoloConfirm
            title={s.title}
            provider={s.provider}
            native={info?.modes.find((m) => m.mode === 'yolo')?.native}
            onCancel={() => setYoloAsk(false)}
            onConfirm={() => {
              setYoloAsk(false);
              void setMode('yolo', true);
            }}
          />
        )}
        {inspection?.call.sessionId === s.id && (
          <InlineReview
            inspection={inspection}
            items={items}
            rel={rel}
            onReview={review}
            onClose={() => inspect(null)}
          />
        )}
        {revert && (
          <RevertModal
            s={s}
            call={revert.call}
            change={revert.change}
            onDone={() => setRevert(null)}
            label={label}
          />
        )}
      </div>
    </section>
  );
  return (
    <>
      {chat}
      <div ref={usage.overlayHost} className="usage-overlay-host" />
    </>
  );
}

export { YoloTag };
